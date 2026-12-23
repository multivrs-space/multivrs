package multivrs

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	keysLast = 5 * time.Minute
	// After an unknown key, wait this long before asking for them again.
	cooldown = 10 * time.Second
	leeway   = 5 * time.Second
)

// Auth checks who is signed in, signs people in, and manages them.
type Auth struct {
	Users         Users
	Organizations Organizations
	Sessions      Sessions

	link                *link
	issuer, client, key string
	mutex               sync.Mutex
	keys                map[string]*ecdsa.PublicKey
	at                  time.Time
}

func newAuth(link *link, issuer, client, key string) *Auth {
	auth := &Auth{link: link, issuer: issuer, client: client, key: key}
	auth.Users, auth.Organizations, auth.Sessions = Users{auth}, Organizations{auth}, Sessions{auth}
	return auth
}

// ActiveOrganization is where someone is working now, and what they can do there.
type ActiveOrganization struct {
	ID          string   `json:"id"`
	Slug        string   `json:"slug"`
	Role        string   `json:"role"`
	Permissions []string `json:"permissions"`
	Teams       []string `json:"teams"`
}

// Claims is what a token says.
type Claims struct {
	UserID       string              `json:"sub"`
	SessionID    string              `json:"sid"`
	Issuer       string              `json:"iss"`
	Audience     string              `json:"aud"`
	ExpiresAt    float64             `json:"exp"`
	NotBefore    float64             `json:"nbf"`
	Organization *ActiveOrganization `json:"org"`
	// Actor is which of your own people it really is, while they're signed in
	// as this user.
	Actor *struct {
		ID string `json:"sub"`
	} `json:"act"`
	// All is everything the token says, your own claims included.
	All map[string]any `json:"-"`
}

// Needs is what to ask of someone in the organization they're working in.
type Needs struct{ Role, Permission, Team string }

// Allows says whether they may. Without an organization, never.
func (c *Claims) Allows(needs Needs) bool {
	if c == nil || c.Organization == nil {
		return false
	}
	org := c.Organization
	return (needs.Role == "" || org.Role == needs.Role) &&
		(needs.Permission == "" || slices.Contains(org.Permissions, needs.Permission)) &&
		(needs.Team == "" || slices.Contains(org.Teams, needs.Team))
}

func (a *Auth) ready() error {
	if err := need(a.issuer, "MULTIVRS_AUTH_ISSUER"); err != nil {
		return err
	}
	return need(a.client, "MULTIVRS_AUTH_CLIENT_ID")
}

func invalid(message string) error {
	return &Error{Message: message, Status: http.StatusUnauthorized, Code: "invalid_token"}
}

// Verify checks an access token, with nothing sent anywhere.
func (a *Auth) Verify(ctx context.Context, token string) (*Claims, error) {
	if err := a.ready(); err != nil {
		return nil, err
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, invalid("Malformed token.")
	}
	var raw [3][]byte
	for at, part := range parts {
		decoded, err := base64.RawURLEncoding.DecodeString(part)
		if err != nil {
			return nil, invalid("Malformed token.")
		}
		raw[at] = decoded
	}
	var header struct{ Alg, Kid string }
	claims := &Claims{}
	if json.Unmarshal(raw[0], &header) != nil || json.Unmarshal(raw[1], claims) != nil ||
		json.Unmarshal(raw[1], &claims.All) != nil {
		return nil, invalid("Malformed token.")
	}
	if header.Alg != "ES256" || header.Kid == "" || len(raw[2]) != 64 {
		return nil, invalid("Unexpected token type.")
	}
	key, err := a.publicKey(ctx, header.Kid)
	if err != nil {
		return nil, err
	}
	if key == nil {
		return nil, invalid("Token was signed with an unknown key.")
	}
	hash := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	r, s := new(big.Int).SetBytes(raw[2][:32]), new(big.Int).SetBytes(raw[2][32:])
	if !ecdsa.Verify(key, hash[:], r, s) {
		return nil, invalid("Token signature does not match.")
	}
	now := float64(time.Now().Unix())
	switch {
	case claims.Issuer != a.issuer:
		return nil, invalid("Token is from a different issuer.")
	case claims.Audience != a.client:
		return nil, invalid("Token is for a different app.")
	case claims.ExpiresAt+leeway.Seconds() <= now:
		return nil, &Error{Message: "Token has expired.", Status: http.StatusUnauthorized, Code: "token_expired"}
	case claims.NotBefore-leeway.Seconds() > now:
		return nil, invalid("Token is not valid yet.")
	case claims.UserID == "" || claims.SessionID == "":
		return nil, invalid("Token has no subject.")
	}
	return claims, nil
}

func (a *Auth) publicKey(ctx context.Context, kid string) (*ecdsa.PublicKey, error) {
	a.mutex.Lock()
	defer a.mutex.Unlock()
	age := time.Since(a.at)
	if found := a.keys[kid]; age < keysLast && (found != nil || age < cooldown) {
		return found, nil
	}
	var body struct {
		Keys []struct{ Kid, Kty, Crv, X, Y string }
	}
	if err := a.link.send(ctx, request{method: "GET", url: a.issuer + "/.well-known/jwks.json"}, &body); err != nil {
		return nil, err
	}
	keys := map[string]*ecdsa.PublicKey{}
	for _, key := range body.Keys {
		x, errX := base64.RawURLEncoding.DecodeString(key.X)
		y, errY := base64.RawURLEncoding.DecodeString(key.Y)
		if key.Kid == "" || key.Kty != "EC" || key.Crv != "P-256" || errX != nil || errY != nil {
			continue
		}
		keys[key.Kid] = &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}
	}
	a.keys, a.at = keys, time.Now()
	return keys[kid], nil
}

type claimsKey struct{}

// Middleware finds who is signed in from `Authorization: Bearer …`, for
// UserFrom to give your handlers. It lets everyone through.
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		if strings.EqualFold(scheme, "bearer") && token != "" {
			claims, err := a.Verify(r.Context(), strings.TrimSpace(token))
			var refused *Error
			if err != nil && !(errors.As(err, &refused) && refused.Status == http.StatusUnauthorized) {
				http.Error(w, "Sign-in can't be checked right now", http.StatusServiceUnavailable)
				return
			}
			if claims != nil {
				r = r.WithContext(context.WithValue(r.Context(), claimsKey{}, claims))
			}
		}
		next.ServeHTTP(w, r)
	})
}

// UserFrom is whoever is signed in, or nil. It needs Middleware.
func UserFrom(ctx context.Context) *Claims {
	claims, _ := ctx.Value(claimsKey{}).(*Claims)
	return claims
}

// Require is Middleware that answers 401 to whoever isn't signed in, and 403
// to whoever doesn't have all of `needs`.
func (a *Auth) Require(next http.Handler, needs ...Needs) http.Handler {
	return a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims := UserFrom(r.Context())
		if claims == nil {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "Sign in first", http.StatusUnauthorized)
			return
		}
		for _, one := range needs {
			if !claims.Allows(one) {
				http.Error(w, "You can't do that", http.StatusForbidden)
				return
			}
		}
		next.ServeHTTP(w, r)
	}))
}

// SignIn is where to send someone to sign in.
type SignIn struct {
	URL string
	// Keep these two until the callback, in a cookie only your server reads.
	State, CodeVerifier string
}

// SignInOptions changes what they see. Its zero value is the usual page.
type SignInOptions struct {
	SignUp, ForceLogin, Silent bool
	// Provider goes straight to that one, such as "google".
	Provider, Language, Scope string
}

// SignIn begins a sign-in that comes back to redirectURI.
func (a *Auth) SignIn(redirectURI string, options SignInOptions) (*SignIn, error) {
	if err := a.ready(); err != nil {
		return nil, err
	}
	state, verifier := random(24), random(48)
	challenge := sha256.Sum256([]byte(verifier))
	query := url.Values{
		"response_type": {"code"}, "client_id": {a.client}, "redirect_uri": {redirectURI},
		"scope": {"openid email profile"}, "state": {state}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])},
	}
	set := func(name, value string) {
		if value != "" {
			query.Set(name, value)
		}
	}
	set("scope", options.Scope)
	set("provider", options.Provider)
	set("ui_locales", options.Language)
	if options.SignUp {
		set("screen_hint", "sign_up")
	}
	if options.ForceLogin {
		set("prompt", "login")
	}
	if options.Silent {
		set("prompt", "none")
	}
	return &SignIn{a.issuer + "/oauth/authorize?" + query.Encode(), state, verifier}, nil
}

func random(size int) string {
	bytes := make([]byte, size)
	if _, err := rand.Read(bytes); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(bytes)
}

// Tokens is a session: a short access token, and one to get the next with.
type Tokens struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	IDToken      string `json:"id_token"`
	// ExpiresIn is in seconds.
	ExpiresIn int `json:"expires_in"`
}

// ExchangeCode swaps the code your callback got for tokens. Check State first.
func (a *Auth) ExchangeCode(ctx context.Context, code, codeVerifier, redirectURI string) (*Tokens, error) {
	tokens := &Tokens{}
	return tokens, a.oauth(ctx, "token", url.Values{
		"grant_type": {"authorization_code"}, "code": {code},
		"code_verifier": {codeVerifier}, "redirect_uri": {redirectURI},
	}, tokens)
}

// Refresh gets new tokens for a session that's still live. The old refresh
// token stops working.
func (a *Auth) Refresh(ctx context.Context, refreshToken string) (*Tokens, error) {
	tokens := &Tokens{}
	return tokens, a.oauth(ctx, "token", url.Values{
		"grant_type": {"refresh_token"}, "refresh_token": {refreshToken},
	}, tokens)
}

// SignOut ends the session everywhere.
func (a *Auth) SignOut(ctx context.Context, refreshToken string) error {
	return a.oauth(ctx, "revoke", url.Values{"token": {refreshToken}}, nil)
}

// Profile is someone's public details.
type Profile struct {
	ID            string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Username      string `json:"preferred_username"`
	Name          string `json:"name"`
	ImageURL      string `json:"picture"`
}

// Profile reads someone's details with their own access token.
func (a *Auth) Profile(ctx context.Context, accessToken string) (*Profile, error) {
	if err := a.ready(); err != nil {
		return nil, err
	}
	profile := &Profile{}
	return profile, a.link.send(ctx, request{
		method: "GET", url: a.issuer + "/oauth/userinfo", header: bearer(accessToken),
	}, profile)
}

func (a *Auth) oauth(ctx context.Context, name string, form url.Values, into any) error {
	if err := a.ready(); err != nil {
		return err
	}
	form.Set("client_id", a.client)
	header := map[string]string{}
	if a.key != "" {
		header["Authorization"] = "Basic " + base64.StdEncoding.EncodeToString([]byte(a.client+":"+a.key))
	}
	return a.link.send(ctx, request{method: "POST", url: a.issuer + "/oauth/" + name, form: form, header: header}, into)
}

func (a *Auth) call(ctx context.Context, method, path string, query url.Values, body, into any) error {
	if err := a.ready(); err != nil {
		return err
	}
	if err := need(a.key, "MULTIVRS_AUTH_SECRET_KEY"); err != nil {
		return err
	}
	return a.link.send(ctx, request{
		method: method, url: a.issuer + "/v1/" + path, query: query, body: body, header: bearer(a.key),
	}, into)
}

func read[T any](a *Auth, ctx context.Context, method, path string, query url.Values, body any) (*T, error) {
	into := new(T)
	if err := a.call(ctx, method, path, query, body, into); err != nil {
		return nil, err
	}
	return into, nil
}

func readAll[T any](a *Auth, ctx context.Context, path string) ([]T, error) {
	list, err := read[List[T]](a, ctx, "GET", path, nil, nil)
	if err != nil {
		return nil, err
	}
	return list.Data, nil
}

// List is one page, and how many there are in all.
type List[T any] struct {
	Data  []T `json:"data"`
	Total int `json:"total"`
}

// Page is which part of a list to read.
type Page struct{ Limit, Offset int }

func (p Page) query() url.Values {
	query := url.Values{}
	if p.Limit > 0 {
		query.Set("limit", strconv.Itoa(p.Limit))
	}
	if p.Offset > 0 {
		query.Set("offset", strconv.Itoa(p.Offset))
	}
	return query
}

// Object is JSON whose fields are yours to choose.
type Object = map[string]any

// User is someone with an account in your app.
type User struct {
	ID              string  `json:"id"`
	ExternalID      *string `json:"external_id"`
	Email           *string `json:"email"`
	EmailVerified   bool    `json:"email_verified"`
	Username        *string `json:"username"`
	Name            *string `json:"name"`
	ImageURL        *string `json:"image_url"`
	Banned          bool    `json:"banned"`
	Guest           bool    `json:"guest"`
	PublicMetadata  Object  `json:"public_metadata"`
	PrivateMetadata Object  `json:"private_metadata"`
	UnsafeMetadata  Object  `json:"unsafe_metadata"`
	CreatedAt       string  `json:"created_at"`
	LastSignInAt    *string `json:"last_sign_in_at"`
	LastActiveAt    *string `json:"last_active_at"`
}

// Users manages your app's users. It needs the secret key.
type Users struct{ auth *Auth }

// UserFilter finds users.
type UserFilter struct {
	Page
	Email, ExternalID string
}

func (u Users) List(ctx context.Context, filter UserFilter) (*List[User], error) {
	query := filter.query()
	if filter.Email != "" {
		query.Set("email", filter.Email)
	}
	if filter.ExternalID != "" {
		query.Set("external_id", filter.ExternalID)
	}
	return read[List[User]](u.auth, ctx, "GET", "users", query, nil)
}

func (u Users) Get(ctx context.Context, id string) (*User, error) {
	return read[User](u.auth, ctx, "GET", path("users", id), nil, nil)
}

// Update changes some of name, username, image_url, external_id,
// public_metadata, private_metadata and unsafe_metadata.
func (u Users) Update(ctx context.Context, id string, changes Object) (*User, error) {
	return read[User](u.auth, ctx, "PATCH", path("users", id), nil, changes)
}

func (u Users) Delete(ctx context.Context, id string) error {
	return u.auth.call(ctx, "DELETE", path("users", id), nil, nil, nil)
}

// Membership is an organization someone is in, and their role there.
type Membership struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
	Role string `json:"role"`
}

func (u Users) Organizations(ctx context.Context, id string) ([]Membership, error) {
	return readAll[Membership](u.auth, ctx, path("users", id, "organizations"))
}

// Session is one place someone is signed in.
type Session struct {
	ID        string  `json:"id"`
	UserID    string  `json:"user_id"`
	IP        *string `json:"ip"`
	UserAgent *string `json:"user_agent"`
	CreatedAt string  `json:"created_at"`
	EndedAt   *string `json:"ended_at"`
}

func (u Users) Sessions(ctx context.Context, id string) ([]Session, error) {
	return readAll[Session](u.auth, ctx, path("users", id, "sessions"))
}

// Link signs whoever opens it in, once.
type Link struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

// SignInTokenOptions may be left empty.
type SignInTokenOptions struct {
	ExpiresInMinutes int    `json:"expires_in_minutes,omitempty"`
	ReturnTo         string `json:"return_to,omitempty"`
}

// CreateSignInToken makes a link that signs them in, once. Anyone who opens it
// is in, so send it only to them.
func (u Users) CreateSignInToken(ctx context.Context, id string, options SignInTokenOptions) (*Link, error) {
	return read[Link](u.auth, ctx, "POST", path("users", id, "sign-in-tokens"), nil, options)
}

// ActAsOptions says which of your own people it is.
type ActAsOptions struct {
	Actor          string `json:"actor"`
	SessionMinutes int    `json:"session_minutes,omitempty"`
	ReturnTo       string `json:"return_to,omitempty"`
}

// ActAs makes a link that signs one of your own people in as this user.
func (u Users) ActAs(ctx context.Context, id string, options ActAsOptions) (*Link, error) {
	return read[Link](u.auth, ctx, "POST", path("users", id, "act-as"), nil, options)
}

// Imported says who was brought over, and who was left out and why.
type Imported struct {
	Created []struct {
		Index      int     `json:"index"`
		ID         string  `json:"id"`
		ExternalID *string `json:"external_id"`
	} `json:"created"`
	Skipped []struct {
		Index  int    `json:"index"`
		Reason string `json:"reason"`
	} `json:"skipped"`
}

// Import brings people over from another service, with their passwords. Any
// number: they go 100 at a time.
func (u Users) Import(ctx context.Context, people []Object) (*Imported, error) {
	all := &Imported{}
	for start := 0; start < len(people); start += 100 {
		some := people[start:min(start+100, len(people))]
		done, err := read[Imported](u.auth, ctx, "POST", "users/import", nil, Object{"users": some})
		if err != nil {
			return all, err
		}
		for _, one := range done.Created {
			one.Index += start
			all.Created = append(all.Created, one)
		}
		for _, one := range done.Skipped {
			one.Index += start
			all.Skipped = append(all.Skipped, one)
		}
	}
	return all, nil
}

// Sessions looks at and ends sessions.
type Sessions struct{ auth *Auth }

// Get is for when a minute-old token isn't fresh enough.
func (s Sessions) Get(ctx context.Context, id string) (*Session, error) {
	return read[Session](s.auth, ctx, "GET", path("sessions", id), nil, nil)
}

func (s Sessions) Revoke(ctx context.Context, id string) error {
	return s.auth.call(ctx, "POST", path("sessions", id, "revoke"), nil, nil, nil)
}
