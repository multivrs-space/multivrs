// Run with: bun sdks/conformance/server.ts go test -C sdks/go ./...
package multivrs

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

var (
	ctx    = context.Background()
	client = New(Config{})
)

func TestMain(m *testing.M) {
	if os.Getenv("TEST_TOKEN") == "" {
		os.Stderr.WriteString("run with: bun sdks/conformance/server.ts go test -C sdks/go ./...\n")
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func ok(t *testing.T, fine bool, what string, more ...any) {
	t.Helper()
	if !fine {
		t.Fatal(append([]any{what}, more...)...)
	}
}

func fails(t *testing.T, err error, code string) *Error {
	t.Helper()
	var refused *Error
	if !errors.As(err, &refused) || (code != "" && refused.Code != code) {
		t.Fatalf("wanted %q, got %v", code, err)
	}
	return refused
}

func TestTokens(t *testing.T) {
	claims := must(client.Auth.Verify(ctx, os.Getenv("TEST_TOKEN")))
	ok(t, claims.UserID == "user_ada" && claims.SessionID == "sess_1" && claims.All["sub"] == "user_ada", "claims")
	ok(t, claims.Allows(Needs{"admin", "invoices:write", "design"}), "allowed")
	ok(t, !claims.Allows(Needs{Permission: "invoices:delete"}), "not allowed")
	for _, name := range []string{"FORGED", "OTHER_APP", "OTHER_ISSUER", "UNSIGNED"} {
		_, err := client.Auth.Verify(ctx, os.Getenv("TEST_TOKEN_"+name))
		fails(t, err, "invalid_token")
	}
	for _, text := range []string{"", "a.b", "a.b.c", "W10.W10.W10", "bnVsbA.bnVsbA."} {
		_, err := client.Auth.Verify(ctx, text)
		fails(t, err, "invalid_token")
	}
	_, err := client.Auth.Verify(ctx, os.Getenv("TEST_TOKEN_EXPIRED"))
	fails(t, err, "token_expired")
}

func TestMiddleware(t *testing.T) {
	who := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if user := UserFrom(r.Context()); user != nil {
			w.Write([]byte(user.UserID))
		}
	})
	ask := func(handler http.Handler, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/", nil)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	token := os.Getenv("TEST_TOKEN")
	ok(t, ask(client.Auth.Middleware(who), "").Body.String() == "", "a stranger gets through")
	ok(t, ask(client.Auth.Require(who), "").Code == 401, "a stranger")
	ok(t, ask(client.Auth.Require(who), "nope").Code == 401, "a bad token")
	ok(t, ask(client.Auth.Require(who), token).Body.String() == "user_ada", "signed in")
	ok(t, ask(client.Auth.Require(who, Needs{Role: "owner"}), token).Code == 403, "the wrong role")
}

func TestSignIn(t *testing.T) {
	const back = "https://app.test/callback"
	asked := must(client.Auth.SignIn(back, SignInOptions{Provider: "google"}))
	query := must(url.Parse(asked.URL)).Query()
	made := sha256.Sum256([]byte(asked.CodeVerifier))
	challenge := base64.RawURLEncoding.EncodeToString(made[:])
	ok(t, query.Get("state") == asked.State && query.Get("provider") == "google" && query.Get("code_challenge") == challenge, "url")
	tokens := must(client.Auth.ExchangeCode(ctx, challenge, asked.CodeVerifier, back))
	must(client.Auth.Verify(ctx, tokens.AccessToken))
	ok(t, must(client.Auth.Refresh(ctx, "refresh_1")).RefreshToken == "refresh_2", "refresh")
	_, err := client.Auth.Refresh(ctx, "refresh_0")
	fails(t, err, "")
	ok(t, client.Auth.SignOut(ctx, "refresh_2") == nil, "sign out")
	ok(t, must(client.Auth.Profile(ctx, "x")).Email == "ada@example.com", "profile")
}

func TestUsers(t *testing.T) {
	users := client.Auth.Users
	ok(t, must(users.List(ctx, UserFilter{Email: "ada@example.com"})).Data[0].ID == "user_ada", "list")
	ok(t, must(users.Get(ctx, "user_ada")).PublicMetadata["plan"] == "pro", "get")
	ok(t, *must(users.Update(ctx, "user_ada", Object{"name": "Ada L"})).Name == "Ada L", "update")
	ok(t, must(users.ActAs(ctx, "user_ada", ActAsOptions{Actor: "support@acme.com", SessionMinutes: 30})).Token == "act", "act as")
	ok(t, must(users.CreateSignInToken(ctx, "user_ada", SignInTokenOptions{})).Token == "in", "link")
	ok(t, must(users.Sessions(ctx, "user_ada"))[0].ID == "sess_1", "sessions")
	ok(t, must(users.Organizations(ctx, "user_ada"))[0].Role == "admin", "organizations")
	done := must(users.Import(ctx, make([]Object, 150)))
	ok(t, len(done.Created) == 2 && done.Created[1].Index == 100, "import")
	ok(t, users.Delete(ctx, "user_ada") == nil, "delete")
	_, err := users.Get(ctx, "user_missing")
	ok(t, fails(t, err, "not_found").Status == 404, "missing")
	ok(t, must(client.Auth.Sessions.Get(ctx, "sess_1")).UserID == "user_ada", "session")
	ok(t, client.Auth.Sessions.Revoke(ctx, "sess_1") == nil, "revoke")
}

func TestOrganizations(t *testing.T) {
	orgs := client.Auth.Organizations
	ok(t, must(orgs.Create(ctx, Object{"name": "Acme"})).Slug == "acme", "create")
	ok(t, must(orgs.List(ctx, Page{Limit: 5})).Total == 1 && must(orgs.Get(ctx, "acme")).ID == "org_1", "read")
	ok(t, must(orgs.Update(ctx, "acme", Object{"name": "Acme 2"})).Name == "Acme 2", "update")
	ok(t, must(orgs.Members(ctx, "acme", Page{})).Data[0].UserID == "user_ada", "members")
	ok(t, must(orgs.Invite(ctx, "acme", []string{"bo@acme.com"}, "")).Invited[0] == "bo@acme.com", "invite")
	ok(t, must(orgs.Invitations(ctx, "acme"))[0].ID == "inv_1", "invitations")
	ok(t, must(orgs.AddDomain(ctx, "acme", Object{"domain": "acme.com"})).ID == "dom_1", "domain")
	ok(t, must(orgs.VerifyDomain(ctx, "acme", "dom_1")).Domain == "acme.com", "verify")
	ok(t, must(orgs.UpdateDomain(ctx, "acme", "dom_1", Object{"mode": "suggest"})).Mode == "suggest", "mode")
	ok(t, len(must(orgs.Domains(ctx, "acme"))) == 1, "domains")
	ok(t, must(orgs.CreateTeam(ctx, "acme", "Design", "")).ID == "team_1", "team")
	ok(t, must(orgs.RenameTeam(ctx, "acme", "team_1", "Art")).Name == "Art", "rename")
	ok(t, must(orgs.Teams(ctx, "acme"))[0].Slug == "design", "teams")
	for at, err := range []error{
		orgs.AddMember(ctx, "acme", "user_ada", "admin"), orgs.SetRole(ctx, "acme", "user_ada", "member"),
		orgs.RemoveMember(ctx, "acme", "user_ada"), orgs.RevokeInvitation(ctx, "acme", "inv_1"),
		orgs.RemoveDomain(ctx, "acme", "dom_1"), orgs.AddToTeam(ctx, "acme", "team_1", "user_ada"),
		orgs.RemoveFromTeam(ctx, "acme", "team_1", "user_ada"), orgs.DeleteTeam(ctx, "acme", "team_1"),
		orgs.Delete(ctx, "acme"),
	} {
		ok(t, err == nil, "change", at, err)
	}
}

type order struct {
	ID   int    `json:"id,omitempty"`
	Note string `json:"note"`
	Paid *bool  `json:"paid"`
}

func TestTables(t *testing.T) {
	yes, no := true, false
	orders := client.Data.Table("orders")
	ok(t, must(Create[order](ctx, orders, order{Note: "a.b,c", Paid: &yes})).ID == 1, "create")
	ok(t, must(orders.Insert(ctx, []order{{Note: "two", Paid: &no}, {Note: "three"}})) == 2, "insert")
	ok(t, must(Rows[order](ctx, orders.Where("note", "eq", "a.b,c")))[0].ID == 1, "where")
	ok(t, must(orders.Where("paid", "eq", true).Count(ctx)) == 1, "count")
	ok(t, must(First[order](ctx, orders.WhereNull("paid"))).Note == "three", "null")
	some := must(Rows[order](ctx, orders.WhereIn("id", 1, 3).Order("id", "desc").Select("id")))
	ok(t, len(some) == 2 && some[0].ID == 3 && some[0].Note == "", "in")
	ok(t, must(First[order](ctx, orders.Order("id", "asc").Offset(1))).Note == "two", "offset")
	ok(t, must(orders.Upsert(ctx, order{ID: 2, Note: "2"}, "id")) == 1, "upsert")
	ok(t, must(orders.Where("id", "eq", 2).Update(ctx, Object{"note": "changed"})) == 1, "update")
	_, err := orders.Delete(ctx)
	fails(t, err, "bad_request")
	ok(t, must(orders.Where("id", "gt", 0).Delete(ctx)) == 3, "delete")
	ok(t, must(First[order](ctx, orders)) == nil, "none")
}

func TestMoreOfTables(t *testing.T) {
	type report struct {
		ID        int
		Customers struct{ Name string }
		Lines     []struct{ Title string }
	}
	reports := client.Data.Table("reports")
	lines := client.Data.Table("line items").Where("price", "gt", 5).Order("price", "desc").Limit(2)
	found := must(Rows[report](ctx, reports.
		WhereAny(Is("status", "eq", "open"), In("id", 1, 2), Is("paid", "eq", nil)).
		Search("red shoe", "title", "text").
		With(client.Data.Table("customers"), Joining{}).
		With(lines, Joining{As: "lines", By: "report_id"})))
	ok(t, found[0].Customers.Name == "Ada" && found[0].Lines[0].Title == "Shoe", "with")
	ok(t, must(Rows[report](ctx, reports.Near("looks", []float32{1, 0.5})))[0].ID == 2, "near")
	type total struct {
		Status string
		Sum    struct{ Total float64 }
	}
	totals := must(Totals[total](ctx, reports, TotalsOf{By: []string{"status"}, Count: true, Sum: []string{"total"}}))
	ok(t, totals[0].Status == "open" && totals[0].Sum.Total == 9.5, "totals")
}

type note struct {
	Text  string   `json:"text"`
	Tags  []string `json:"tags"`
	Views int      `json:"views"`
}

func TestDocuments(t *testing.T) {
	notes := Documents[note](client.Data, "notes")
	ids := func(found []Document[note]) string {
		var all []string
		for _, one := range found {
			all = append(all, one.ID)
		}
		return strings.Join(all, " ")
	}
	first := must(notes.Create(ctx, Object{"_id": "a/1", "text": "Hello", "tags": []string{"x"}, "views": 1}))
	ok(t, first.Version == 1 && first.Body.Text == "Hello" && !first.CreatedAt.IsZero(), "create", first)
	changed := must(notes.Update(ctx, "a/1", Changes{
		Set: Object{"text": "Hi"}, Increment: map[string]float64{"views": 2}, Push: Object{"tags": "y"},
	}))
	ok(t, changed.Body.Views == 3 && len(changed.Body.Tags) == 2, "update")
	_, err := notes.Set(ctx, "a/1", note{}, 1)
	fails(t, err, "conflict")
	must(notes.Set(ctx, "b", note{Text: "Second"}))
	must(notes.Set(ctx, "c", note{Text: "Third"}))
	ok(t, ids(must(notes.Where("_id", "in", []string{"b", "c"}).List(ctx))) == "b c", "in")
	page := must(notes.Limit(2).Page(ctx))
	ok(t, len(page.Documents) == 2 && page.Next != "", "page")
	all := 0
	for one, err := range notes.Limit(1).All(ctx) {
		ok(t, err == nil && one != nil, "all", err)
		all++
	}
	ok(t, all == 3, "every one", all)
	ok(t, must(notes.Search("Second").Near("vector", []float32{1, 0.5}).First(ctx)).ID == "b", "search")
	ok(t, client.Data.Batch(ctx, Change{Do: "create", Collection: "logs", Data: note{}}, Change{Do: "delete", Collection: "notes", ID: "c"}) == nil, "batch")
	ok(t, notes.Delete(ctx, "b") == nil, "delete")
	_, err = notes.Get(ctx, "b")
	fails(t, err, "not_found")
}

func TestFunctions(t *testing.T) {
	type said struct {
		Function string
		Args     Object
		SignedIn bool
	}
	one := must(Run[said](ctx, client.Data, "messages.send", Object{"body": "Hi"}))
	ok(t, one.Function == "messages.send" && one.Args["body"] == "Hi" && !one.SignedIn, "run")
	ok(t, must(Run[said](ctx, client.Data.AsUser("token"), "messages.list", nil)).SignedIn, "as user")
	_, err := Run[any](ctx, client.Data, "messages.fail", nil)
	failed := fails(t, err, "app")
	ok(t, failed.Message == "You already voted" && string(failed.Data) == `{"votes":1}`, "its own error")
}

func TestStorage(t *testing.T) {
	storage := client.Storage
	ok(t, must(storage.Put(ctx, "notes/a b.txt", []byte("hello"), PutOptions{Private: true})).Size == 5, "put")
	ok(t, must(storage.List(ctx, ListFiles{Prefix: "notes/"})).Files[0].Pathname == "notes/a b.txt", "list")
	ok(t, strings.HasSuffix(must(storage.URL(ctx, "notes/a b.txt", time.Minute)), "a b.txt"), "url")
	handler := storage.UploadHandler(func(_ *http.Request, asked UploadRequest) (*AllowedUpload, error) {
		if asked.Size > 10 {
			return nil, errors.New("Too big")
		}
		return &AllowedUpload{Pathname: "avatars/ada.png"}, nil
	})
	ask := func(body string) (int, map[string]any) {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("POST", "/", strings.NewReader(body)))
		var answer map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &answer)
		return w.Code, answer
	}
	status, begun := ask(`{"pathname":"../me","size":5}`)
	ok(t, status == 200 && strings.HasSuffix(begun["uploadUrl"].(string), "/avatars/ada.png"), "begin", begun)
	status, refused := ask(`{"size":50}`)
	ok(t, status == 403 && refused["error"] == "Too big", "refuse")
	status, _ = ask(`{"ticket":"` + begun["ticket"].(string) + `"}`)
	ok(t, status == 404, "it was never sent", status)
	status, _ = ask(`{"ticket":"` + begun["ticket"].(string) + `x"}`)
	ok(t, status == 403, "a forged ticket")
	ok(t, must(storage.Delete(ctx, "notes/a b.txt", "nothing")) == 1, "delete")
}

func TestRealtimeAndMail(t *testing.T) {
	pass := must(client.Realtime.CreatePass(ctx, PassOptions{User: "ada", Listen: []string{"room:1"}}))
	ok(t, pass.Token == `{"user":"ada","listen":["room:1"]}`, "pass", pass.Token)
	ok(t, must(client.Realtime.Send(ctx, "room:1", "hello", Object{"n": 1})) == 1, "send")
	sent := must(client.Mail.Send(ctx, Email{From: "a@example.com", To: []string{"bo@example.com"}, Subject: "Hi", Text: "Hi"}))
	ok(t, sent.ID == "mail_1", "mail")
}

func TestWebhooks(t *testing.T) {
	env := func(name string) string { return os.Getenv("TEST_WEBHOOK_" + name) }
	header := func(at, signature string) http.Header {
		return http.Header{"Webhook-Id": {env("ID")}, "Webhook-Timestamp": {at}, "Webhook-Signature": {signature}}
	}
	fresh, body := header(env("TIMESTAMP"), env("SIGNATURE")), []byte(env("BODY"))
	event := must(VerifyWebhook(fresh, body, env("SECRET")))
	ok(t, event.ID == "evt_1" && event.Type == "user.created", "event")
	_, err := VerifyWebhook(fresh, append(body, ' '), env("SECRET"))
	fails(t, err, "invalid_webhook")
	_, err = VerifyWebhook(header(env("OLD_TIMESTAMP"), env("OLD_SIGNATURE")), body, env("SECRET"))
	fails(t, err, "invalid_webhook")
	_, err = VerifyWebhook(http.Header{}, body, env("SECRET"))
	fails(t, err, "invalid_webhook")
}
