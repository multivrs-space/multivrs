// Package multivrs is Multivrs for Go: Auth, Database, Storage, Realtime and Mail.
//
//	client := multivrs.New(multivrs.Config{}) // reads the MULTIVRS_… variables
//	orders, err := multivrs.Rows[Order](ctx, client.Data.Table("orders").Where("status", "eq", "paid"))
//
// Make one Client and share it: it's safe for many goroutines.
package multivrs

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Config holds the settings. Whatever is left empty is read from the
// environment variable named beside it.
type Config struct {
	AuthIssuer    string // MULTIVRS_AUTH_ISSUER
	AuthClientID  string // MULTIVRS_AUTH_CLIENT_ID
	AuthSecretKey string // MULTIVRS_AUTH_SECRET_KEY
	DatabaseURL   string // MULTIVRS_DATABASE_API_URL
	DatabaseKey   string // MULTIVRS_DATABASE_SECRET_KEY
	ProjectKey    string // MULTIVRS_PROJECT_KEY
	APIKey        string // MULTIVRS_API_KEY
	APIURL        string // MULTIVRS_API_URL
	HTTPClient    *http.Client
}

// Client is every Multivrs product. One whose settings are missing answers
// each call with an error that says which.
type Client struct {
	Auth     *Auth
	Data     *Data
	Storage  *Storage
	Realtime *Realtime
	Mail     *Mail
}

// Error is something Multivrs refused, or couldn't do.
type Error struct {
	Message string
	Status  int
	// Code is such as "forbidden", "conflict" or "not_found".
	Code string
	// Data is what your function's own error came with.
	Data json.RawMessage
}

func (e *Error) Error() string { return e.Message }

// New makes a Client.
func New(config Config) *Client {
	from := func(given, name string) string {
		if given != "" {
			return given
		}
		return os.Getenv(name)
	}
	api := strings.TrimRight(from(config.APIURL, "MULTIVRS_API_URL"), "/")
	if api == "" {
		api = "https://multivrs.space"
	}
	client := config.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	link := &link{client}
	project := from(config.ProjectKey, "MULTIVRS_PROJECT_KEY")
	return &Client{
		Auth: newAuth(link,
			strings.TrimRight(from(config.AuthIssuer, "MULTIVRS_AUTH_ISSUER"), "/"),
			from(config.AuthClientID, "MULTIVRS_AUTH_CLIENT_ID"),
			from(config.AuthSecretKey, "MULTIVRS_AUTH_SECRET_KEY")),
		Data: &Data{link: link,
			url: strings.TrimRight(from(config.DatabaseURL, "MULTIVRS_DATABASE_API_URL"), "/"),
			key: from(config.DatabaseKey, "MULTIVRS_DATABASE_SECRET_KEY")},
		Storage:  &Storage{link: link, url: api + "/api/v1/storage/files", key: project},
		Realtime: &Realtime{link: link, url: api, key: project},
		Mail:     &Mail{link: link, url: api, key: from(config.APIKey, "MULTIVRS_API_KEY")},
	}
}

func need(value, name string) error {
	if value == "" {
		return &Error{Message: "Set " + name + ", or put it in multivrs.Config", Code: "config"}
	}
	return nil
}

type link struct{ http *http.Client }

type request struct {
	method, url string
	query       url.Values
	header      map[string]string
	body        any
	form        url.Values
}

func bearer(key string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + key}
}

// send makes a request and reads its JSON answer into `into`, if there's any.
func (l *link) send(ctx context.Context, r request, into any) error {
	var body io.Reader
	kind := ""
	switch {
	case r.form != nil:
		body, kind = strings.NewReader(r.form.Encode()), "application/x-www-form-urlencoded"
	case r.body != nil:
		text, err := json.Marshal(r.body)
		if err != nil {
			return err
		}
		body, kind = bytes.NewReader(text), "application/json"
	}
	address := r.url
	if len(r.query) > 0 {
		address += "?" + r.query.Encode()
	}
	made, err := http.NewRequestWithContext(ctx, r.method, address, body)
	if err != nil {
		return err
	}
	if kind != "" {
		made.Header.Set("Content-Type", kind)
	}
	for name, value := range r.header {
		made.Header.Set(name, value)
	}
	return l.do(made, into)
}

func (l *link) do(made *http.Request, into any) error {
	response, err := l.http.Do(made)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	text, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		if into == nil || len(text) == 0 {
			return nil
		}
		return json.Unmarshal(text, into)
	}
	return refusal(response.StatusCode, text)
}

func refusal(status int, text []byte) error {
	failed := &Error{Status: status, Code: "unknown", Message: fmt.Sprintf("Multivrs answered %d", status)}
	var body struct {
		Error       json.RawMessage `json:"error"`
		Description string          `json:"error_description"`
	}
	if json.Unmarshal(text, &body) != nil {
		return failed
	}
	var code string
	if json.Unmarshal(body.Error, &code) == nil && code != "" {
		failed.Code, failed.Message = code, code
		if body.Description != "" {
			failed.Message = body.Description
		}
		return failed
	}
	var full struct {
		Code, Message string
		Data          json.RawMessage
		Details       []struct{ Message string }
	}
	if json.Unmarshal(body.Error, &full) != nil {
		return failed
	}
	if full.Code != "" {
		failed.Code = full.Code
	}
	if full.Message != "" {
		failed.Message = full.Message
	}
	if len(full.Details) > 0 && full.Details[0].Message != "" {
		failed.Message = full.Details[0].Message
	}
	failed.Data = full.Data
	return failed
}

func path(parts ...string) string {
	for at, part := range parts {
		parts[at] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
