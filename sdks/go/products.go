package multivrs

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/http"
	"net/url"
	stdpath "path"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Storage is your project's files.
type Storage struct {
	link     *link
	url, key string
}

type File struct {
	Pathname    string    `json:"pathname"`
	Size        int64     `json:"size"`
	ContentType string    `json:"contentType"`
	Visibility  string    `json:"visibility"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Files is one page. Cursor is empty at the end.
type Files struct {
	Files  []File `json:"files"`
	Cursor string `json:"cursor"`
}

type ListFiles struct {
	Prefix, Cursor string
	Limit          int
}

type PutOptions struct {
	ContentType string
	// Private files open only with an address from URL. The rest open for anyone.
	Private bool
	// Overwrite replaces a file already at that path.
	Overwrite bool
}

func (s *Storage) call(ctx context.Context, method, path string, query url.Values, body, into any) error {
	if err := need(s.key, "MULTIVRS_PROJECT_KEY"); err != nil {
		return err
	}
	return s.link.send(ctx, request{method: method, url: s.url + path, query: query, body: body, header: bearer(s.key)}, into)
}

func (s *Storage) List(ctx context.Context, options ListFiles) (*Files, error) {
	query := url.Values{}
	if options.Prefix != "" {
		query.Set("prefix", options.Prefix)
	}
	if options.Cursor != "" {
		query.Set("cursor", options.Cursor)
	}
	if options.Limit > 0 {
		query.Set("limit", strconv.Itoa(options.Limit))
	}
	files := &Files{}
	return files, s.call(ctx, "GET", "", query, nil, files)
}

type upload struct {
	UploadURL string            `json:"uploadUrl"`
	Headers   map[string]string `json:"headers"`
	ExpiresIn int               `json:"expiresIn"`
}

func (s *Storage) prepare(ctx context.Context, pathname string, size int64, options PutOptions) (*upload, error) {
	visibility := "public"
	if options.Private {
		visibility = "private"
	}
	kind := options.ContentType
	if kind == "" {
		kind = mime.TypeByExtension(stdpath.Ext(pathname))
	}
	body := Object{"pathname": pathname, "size": size, "visibility": visibility, "overwrite": options.Overwrite}
	if kind != "" {
		body["contentType"] = kind
	}
	prepared := &upload{}
	return prepared, s.call(ctx, "POST", "", nil, body, prepared)
}

func (s *Storage) complete(ctx context.Context, pathname string) (*File, error) {
	file := &File{}
	return file, s.call(ctx, "POST", "/complete", nil, Object{"pathname": pathname}, file)
}

// Put saves a file.
func (s *Storage) Put(ctx context.Context, pathname string, content []byte, options PutOptions) (*File, error) {
	prepared, err := s.prepare(ctx, pathname, int64(len(content)), options)
	if err != nil {
		return nil, err
	}
	send, err := http.NewRequestWithContext(ctx, "PUT", prepared.UploadURL, bytes.NewReader(content))
	if err != nil {
		return nil, err
	}
	for name, value := range prepared.Headers {
		send.Header.Set(name, value)
	}
	if err := s.link.do(send, nil); err != nil {
		return nil, err
	}
	return s.complete(ctx, pathname)
}

// URL is an address for a file. A private one's stops working after expiresIn;
// zero is the usual time.
func (s *Storage) URL(ctx context.Context, pathname string, expiresIn time.Duration) (string, error) {
	body := Object{"pathname": pathname}
	if expiresIn > 0 {
		body["expiresIn"] = int(expiresIn.Seconds())
	}
	var answer struct{ URL string }
	err := s.call(ctx, "POST", "/url", nil, body, &answer)
	return answer.URL, err
}

// Delete deletes files, and returns how many there were.
func (s *Storage) Delete(ctx context.Context, pathnames ...string) (int, error) {
	if len(pathnames) == 0 {
		return 0, nil
	}
	var answer struct{ Deleted int }
	err := s.call(ctx, "DELETE", "", nil, Object{"pathnames": pathnames}, &answer)
	return answer.Deleted, err
}

// UploadRequest is what a browser would like to send.
type UploadRequest struct {
	// Pathname is what the browser asked for. Don't trust it: return your own.
	Pathname    string `json:"pathname"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
}

// AllowedUpload is where it goes. Its ContentType isn't used.
type AllowedUpload struct {
	Pathname string
	PutOptions
}

// UploadHandler answers uploads from the browser. `allow` decides who may
// upload what, and where it goes. Its error is what the browser is told.
func (s *Storage) UploadHandler(allow func(*http.Request, UploadRequest) (*AllowedUpload, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer, err := s.handle(w, r, allow)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			status := http.StatusForbidden
			if refused, ok := err.(*Error); ok && refused.Status != 0 {
				status = refused.Status
			}
			w.WriteHeader(status)
			answer = Object{"error": err.Error()}
		}
		_ = json.NewEncoder(w).Encode(answer)
	})
}

func (s *Storage) handle(w http.ResponseWriter, r *http.Request, allow func(*http.Request, UploadRequest) (*AllowedUpload, error)) (any, error) {
	var asked struct {
		UploadRequest
		Ticket string `json:"ticket"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&asked); err != nil {
		return nil, &Error{Message: "That isn't an upload", Status: http.StatusBadRequest}
	}
	if asked.Ticket != "" {
		pathname := ticketAllows(asked.Ticket, s.key)
		if pathname == "" {
			return nil, &Error{Message: "That upload ran out", Status: http.StatusForbidden}
		}
		return s.complete(r.Context(), pathname)
	}
	if asked.ContentType == "" {
		asked.ContentType = "application/octet-stream"
	}
	allowed, err := allow(r, asked.UploadRequest)
	if err != nil {
		return nil, err
	}
	allowed.ContentType = asked.ContentType
	prepared, err := s.prepare(r.Context(), allowed.Pathname, asked.Size, allowed.PutOptions)
	if err != nil {
		return nil, err
	}
	return Object{
		"headers":   prepared.Headers,
		"ticket":    ticket(allowed.Pathname, time.Duration(prepared.ExpiresIn*2)*time.Second, s.key),
		"uploadUrl": prepared.UploadURL,
	}, nil
}

type ticketBody struct {
	Expires  int64  `json:"expires"`
	Pathname string `json:"pathname"`
}

func ticketSign(body, key string) string {
	made := hmac.New(sha256.New, []byte("upload-ticket:"+key))
	made.Write([]byte(body))
	return base64.RawURLEncoding.EncodeToString(made.Sum(nil))
}

// ticket lets a browser finish the one upload it was allowed to start.
func ticket(pathname string, lasts time.Duration, key string) string {
	text, _ := json.Marshal(ticketBody{time.Now().Add(lasts).UnixMilli(), pathname})
	body := base64.RawURLEncoding.EncodeToString(text)
	return body + "." + ticketSign(body, key)
}

func ticketAllows(given, key string) string {
	body, signature, _ := strings.Cut(given, ".")
	if key == "" || !hmac.Equal([]byte(ticketSign(body, key)), []byte(signature)) {
		return ""
	}
	var says ticketBody
	text, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil || json.Unmarshal(text, &says) != nil || says.Expires < time.Now().UnixMilli() {
		return ""
	}
	return says.Pathname
}

// Realtime sends to people's browsers as it happens.
type Realtime struct {
	link     *link
	url, key string
	mutex    sync.Mutex
	own      *Pass
}

// Pass lets one person into some channels. Give it to the browser as it is.
type Pass struct {
	URL       string    `json:"url"`
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type PassOptions struct {
	User string `json:"user,omitempty"`
	// Listen and Send are channels. "room:*" is every one starting "room:".
	Listen []string `json:"listen,omitempty"`
	Send   []string `json:"send,omitempty"`
	// ExpiresIn is in seconds: a minute to a day, an hour when left out.
	ExpiresIn int `json:"expiresIn,omitempty"`
}

type Message struct {
	Channel string `json:"channel"`
	Event   string `json:"event"`
	Data    any    `json:"data,omitempty"`
}

// CreatePass makes a pass for one person. Check who they are first.
func (r *Realtime) CreatePass(ctx context.Context, options PassOptions) (*Pass, error) {
	if err := need(r.key, "MULTIVRS_PROJECT_KEY"); err != nil {
		return nil, err
	}
	pass := &Pass{}
	return pass, r.link.send(ctx, request{
		method: "POST", url: r.url + "/api/v1/realtime/token", body: options, header: bearer(r.key),
	}, pass)
}

// Send sends to a channel, and returns how many connections got it.
func (r *Realtime) Send(ctx context.Context, channel, event string, data any) (int, error) {
	return r.SendMany(ctx, Message{channel, event, data})
}

// SendMany sends up to 100 messages at once.
func (r *Realtime) SendMany(ctx context.Context, messages ...Message) (int, error) {
	pass, err := r.ownPass(ctx)
	if err != nil {
		return 0, err
	}
	var answer struct{ Delivered int }
	err = r.link.send(ctx, request{
		method: "POST", url: "http" + strings.TrimPrefix(pass.URL, "ws") + "/publish",
		body: Object{"messages": messages}, header: bearer(pass.Token),
	}, &answer)
	return answer.Delivered, err
}

func (r *Realtime) ownPass(ctx context.Context) (*Pass, error) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if r.own != nil && time.Until(r.own.ExpiresAt) > time.Minute {
		return r.own, nil
	}
	pass, err := r.CreatePass(ctx, PassOptions{Send: []string{"*"}})
	if err != nil {
		return nil, err
	}
	r.own = pass
	return pass, nil
}

// Mail sends email.
type Mail struct {
	link     *link
	url, key string
}

type Email struct {
	From        string       `json:"from"`
	To          []string     `json:"to"`
	Subject     string       `json:"subject"`
	HTML        string       `json:"html,omitempty"`
	Text        string       `json:"text,omitempty"`
	CC          []string     `json:"cc,omitempty"`
	BCC         []string     `json:"bcc,omitempty"`
	ReplyTo     []string     `json:"replyTo,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"`
	ScheduledAt *time.Time   `json:"scheduledAt,omitempty"`
}

// Attachment is a file.
type Attachment struct {
	Filename    string `json:"filename"`
	Content     []byte `json:"content"`
	ContentType string `json:"contentType,omitempty"`
}

type Sent struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

func (m *Mail) Send(ctx context.Context, email Email) (*Sent, error) {
	if err := need(m.key, "MULTIVRS_API_KEY"); err != nil {
		return nil, err
	}
	var answer struct{ Data Sent }
	err := m.link.send(ctx, request{method: "POST", url: m.url + "/api/v1/mail/send", body: email, header: bearer(m.key)}, &answer)
	return &answer.Data, err
}

// An older request could be someone sending it again.
const tolerance = 5 * time.Minute

// Event is what happened, from a webhook.
type Event struct {
	// ID is the same on every try, so you can skip one you already handled.
	ID        string          `json:"-"`
	Type      string          `json:"type"`
	Timestamp time.Time       `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

// CheckSignature says whether Multivrs sent this. `body` is the request's own bytes.
func CheckSignature(header http.Header, body []byte, secret string) error {
	wrong := func(message string) error {
		return &Error{Message: message, Status: http.StatusBadRequest, Code: "invalid_webhook"}
	}
	id, at, signatures := header.Get("Webhook-Id"), header.Get("Webhook-Timestamp"), header.Get("Webhook-Signature")
	if id == "" || at == "" || signatures == "" {
		return wrong("This request isn't a signed webhook")
	}
	seconds, err := strconv.ParseInt(at, 10, 64)
	if err != nil || time.Since(time.Unix(seconds, 0)).Abs() > tolerance {
		return wrong("This webhook is too old, or this server's clock is wrong")
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(strings.TrimSpace(secret), "whsec_"))
	if err != nil || len(key) == 0 {
		return &Error{Message: "The webhook's signing secret isn't valid", Code: "config"}
	}
	made := hmac.New(sha256.New, key)
	made.Write([]byte(id + "." + at + "."))
	made.Write(body)
	ours := []byte("v1," + base64.StdEncoding.EncodeToString(made.Sum(nil)))
	// Several while a secret is being replaced; any one will do.
	for _, one := range strings.Split(signatures, " ") {
		if hmac.Equal(ours, []byte(one)) {
			return nil
		}
	}
	return wrong("The webhook's signature doesn't match its secret")
}

// VerifyWebhook is the event in a webhook, or in a question Auth asks before
// someone signs up or in, once it's checked.
func VerifyWebhook(header http.Header, body []byte, secret string) (*Event, error) {
	if err := CheckSignature(header, body, secret); err != nil {
		return nil, err
	}
	event := &Event{}
	if err := json.Unmarshal(body, event); err != nil {
		return nil, err
	}
	event.ID = header.Get("Webhook-Id")
	return event, nil
}
