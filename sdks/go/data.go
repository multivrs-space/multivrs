package multivrs

import (
	"context"
	"encoding/json"
	"fmt"
	"iter"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Data is your database: tables, documents and your functions.
type Data struct {
	link            *link
	url, key, token string
}

// AsUser is the same database as the person whose access token this is, under
// your access rules.
func (d *Data) AsUser(token string) *Data {
	other := *d
	other.token = token
	return &other
}

func (d *Data) call(ctx context.Context, method, path string, query url.Values, body, into any) error {
	if err := need(d.url, "MULTIVRS_DATABASE_API_URL"); err != nil {
		return err
	}
	if err := need(d.key, "MULTIVRS_DATABASE_SECRET_KEY"); err != nil {
		return err
	}
	header := map[string]string{"X-Api-Key": d.key}
	if d.token != "" {
		header["Authorization"] = "Bearer " + d.token
	}
	return d.link.send(ctx, request{method: method, url: d.url + "/v1/" + path, query: query, body: body, header: header}, into)
}

// Run runs one of your functions, such as "messages.send":
//
//	message, err := multivrs.Run[Message](ctx, client.Data, "messages.send", multivrs.Object{"body": "Hi"})
func Run[T any](ctx context.Context, data *Data, function string, args any) (T, error) {
	var answer struct{ Data T }
	if args == nil {
		args = Object{}
	}
	err := data.call(ctx, "POST", "functions/"+url.PathEscape(function), nil, args, &answer)
	return answer.Data, err
}

// Change is one of several that happen together.
type Change struct {
	// Do is "create", "set", "update" or "delete".
	Do         string `json:"do"`
	Collection string `json:"collection"`
	ID         string `json:"id,omitempty"`
	Data       any    `json:"data,omitempty"`
	Version    int    `json:"version,omitempty"`
}

// Batch makes changes to documents that all happen, or none do. At most 100.
func (d *Data) Batch(ctx context.Context, changes ...Change) error {
	if len(changes) == 0 {
		return nil
	}
	return d.call(ctx, "POST", "documents/~batch", nil, changes, nil)
}

// asking is a question. Each step copies it, so any can be kept.
type asking struct {
	data    *Data
	path    string
	filters []step
	shape   map[string]string
}

type step struct{ name, value string }

func (a asking) filter(filter string) asking { return a.add("filter", filter) }

func (a asking) add(name, value string) asking {
	a.filters = append(a.filters[:len(a.filters):len(a.filters)], step{name, value})
	return a
}

// which is only the rows, not how they look.
func (a asking) which() url.Values {
	query := url.Values{}
	for _, one := range a.filters {
		query.Add(one.name, one.value)
	}
	return query
}

func (a asking) set(name, value string) asking {
	shape := map[string]string{name: value}
	for other, already := range a.shape {
		if other != name {
			shape[other] = already
		}
	}
	a.shape = shape
	return a
}

func (a asking) query() url.Values {
	query := a.which()
	for name, value := range a.shape {
		query.Set(name, value)
	}
	return query
}

func text(value any) string {
	if when, ok := value.(time.Time); ok {
		return when.Format(time.RFC3339Nano)
	}
	return fmt.Sprint(value)
}

// Query is some rows of a table.
type Query struct{ asking }

// Table is all of a table's rows.
type Table struct{ Query }

func (d *Data) Table(name string) Table {
	return Table{Query{asking{data: d, path: url.PathEscape(name)}}}
}

// Where takes eq, neq, gt, gte, lt, lte, like or ilike.
func (q Query) Where(column, operator string, value any) Query {
	return Query{q.filter(column + "." + operator + "." + text(value))}
}

func (q Query) WhereIn(column string, values ...any) Query {
	return Query{q.filter(In(column, values...).text)}
}

func asJSON(value any) string {
	text, _ := json.Marshal(value)
	return string(text)
}

// Test is one of the tests WhereAny takes.
type Test struct{ text string }

// Is takes the operators Where does, and nil with "eq" for an empty column.
func Is(column, operator string, value any) Test {
	if value == nil {
		return Test{column + ".is.null"}
	}
	return Test{column + "." + operator + "." + text(value)}
}

func In(column string, values ...any) Test {
	list := make([]string, len(values))
	for at, value := range values {
		list[at] = text(value)
	}
	return Test{column + ".in." + asJSON(list)}
}

// WhereAny is the rows for which at least one of these is so.
func (q Query) WhereAny(tests ...Test) Query {
	texts := make([]string, len(tests))
	for at, test := range tests {
		texts[at] = test.text
	}
	return Query{q.add("any", asJSON(texts))}
}

// Search finds rows with all these words in these columns, best first unless
// you order them. The last word may be half typed.
func (q Query) Search(words string, columns ...string) Query {
	return Query{q.add("search", asJSON([]any{words, columns}))}
}

// Near is closest first to this vector, by a column that holds vectors.
func (q Query) Near(column string, vector []float32) Query {
	return Query{q.set("near", asJSON([]any{column, vector}))}
}

// Joining says how another table goes with this one. All of it can be left out.
type Joining struct {
	// As is what to call it in each row.
	As string
	// By is the foreign key's column, where there are several.
	By string
	// Many is for a table that points at itself: the rows that point at this one.
	Many bool
}

// With reads each row along with those of another table that a foreign key
// joins to it:
//
//	orders.With(data.Table("items").Order("price", "asc"), multivrs.Joining{})
func (q Query) With(other Asked, how Joining) Query {
	inner := other.ask()
	name, _ := url.PathUnescape(inner.path)
	one := Object{"table": name, "query": inner.query().Encode(), "many": how.Many}
	if how.As != "" {
		one["called"] = how.As
	}
	if how.By != "" {
		one["by"] = how.By
	}
	var all []any
	_ = json.Unmarshal([]byte(q.shape["with"]), &all)
	return Query{q.set("with", asJSON(append(all, one)))}
}

// TotalsOf says what to work out about the rows, each a list of columns.
type TotalsOf struct {
	// By gives one answer for each different value of these.
	By      []string `json:"by,omitempty"`
	Count   bool     `json:"count,omitempty"`
	Sum     []string `json:"sum,omitempty"`
	Average []string `json:"average,omitempty"`
	Least   []string `json:"least,omitempty"`
	Most    []string `json:"most,omitempty"`
}

// Totals reads them into your own type, such as
//
//	struct { Status string; Count int; Sum struct{ Price float64 } }
func Totals[T any](ctx context.Context, asked Asked, what TotalsOf) ([]T, error) {
	query := asked.ask()
	steps := query.which()
	steps.Set("totals", asJSON(what))
	var answer struct{ Data []T }
	err := query.data.call(ctx, "GET", query.path, steps, nil, &answer)
	return answer.Data, err
}

func (q Query) WhereNull(column string) Query    { return Query{q.filter(column + ".is.null")} }
func (q Query) WhereNotNull(column string) Query { return Query{q.filter(column + ".is.not_null")} }

// Order takes "asc" or "desc". Again for a second column, for rows where the
// first is the same.
func (q Query) Order(column, direction string) Query {
	order := column + "." + direction
	if before := q.shape["order"]; before != "" {
		order = before + "," + order
	}
	return Query{q.set("order", order)}
}

// Limit is at most 1,000, which is also what you get without it.
func (q Query) Limit(rows int) Query  { return Query{q.set("limit", strconv.Itoa(rows))} }
func (q Query) Offset(rows int) Query { return Query{q.set("offset", strconv.Itoa(rows))} }

// Select reads only these columns.
func (q Query) Select(columns ...string) Query {
	return Query{q.set("select", strings.Join(columns, ","))}
}

// Asked is a Query or a Table.
type Asked interface{ ask() Query }

func (q Query) ask() Query { return q }

// Rows reads them into your own type, by its json names.
func Rows[T any](ctx context.Context, asked Asked) ([]T, error) {
	query := asked.ask()
	var answer struct{ Data []T }
	err := query.data.call(ctx, "GET", query.path, query.query(), nil, &answer)
	return answer.Data, err
}

// First is the first row, or nil if there are none.
func First[T any](ctx context.Context, asked Asked) (*T, error) {
	rows, err := Rows[T](ctx, asked.ask().Limit(1))
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

type counted struct{ Count int }

func (q Query) Count(ctx context.Context) (int, error) {
	query := q.which()
	query.Set("limit", "0")
	query.Set("count", "true")
	return q.change(ctx, "GET", query, nil)
}

// Update changes the rows, and returns how many. It needs a Where.
func (q Query) Update(ctx context.Context, changes any) (int, error) {
	return q.change(ctx, "PATCH", q.which(), changes)
}

// Delete deletes the rows, and returns how many. It needs a Where.
func (q Query) Delete(ctx context.Context) (int, error) {
	return q.change(ctx, "DELETE", q.which(), nil)
}

// Insert adds a row, or a slice of them, and returns how many.
func (t Table) Insert(ctx context.Context, rows any) (int, error) {
	return t.change(ctx, "POST", nil, rows)
}

// Upsert adds rows, or changes those already there by these columns.
func (t Table) Upsert(ctx context.Context, rows any, by ...string) (int, error) {
	return t.change(ctx, "POST", url.Values{"on_conflict": {strings.Join(by, ",")}}, rows)
}

func (q Query) change(ctx context.Context, method string, query url.Values, body any) (int, error) {
	var answer counted
	err := q.data.call(ctx, method, q.path, query, body, &answer)
	return answer.Count, err
}

// Create adds one row and gives it back, with what the database filled in.
func Create[T any](ctx context.Context, table Table, row any) (*T, error) {
	var answer struct{ Data []T }
	err := table.data.call(ctx, "POST", table.path, url.Values{"select": {"*"}}, row, &answer)
	if err != nil {
		return nil, err
	}
	if len(answer.Data) == 0 {
		return nil, &Error{Message: "The database didn't give the row back", Code: "unknown"}
	}
	return &answer.Data[0], nil
}

// Document is your own type, with what every document has.
type Document[T any] struct {
	ID        string
	Version   int
	CreatedAt time.Time
	UpdatedAt time.Time
	// Score is how well it matched, when it was searched for.
	Score float64
	Body  T
}

func (d *Document[T]) UnmarshalJSON(raw []byte) error {
	var own struct {
		ID        string    `json:"_id"`
		Version   int       `json:"_version"`
		CreatedAt time.Time `json:"_createdAt"`
		UpdatedAt time.Time `json:"_updatedAt"`
		Score     float64   `json:"_score"`
	}
	if err := json.Unmarshal(raw, &own); err != nil {
		return err
	}
	d.ID, d.Version, d.CreatedAt, d.UpdatedAt, d.Score = own.ID, own.Version, own.CreatedAt, own.UpdatedAt, own.Score
	return json.Unmarshal(raw, &d.Body)
}

// Changes are made where the document is, so two people's don't undo each other.
type Changes struct {
	Set       Object             `json:"set,omitempty"`
	Increment map[string]float64 `json:"increment,omitempty"`
	// Push adds to the end of a list.
	Push   Object   `json:"push,omitempty"`
	Remove []string `json:"remove,omitempty"`
}

// Collection is documents that hold T.
type Collection[T any] struct{ DocumentQuery[T] }

// DocumentQuery is some of a collection's documents.
type DocumentQuery[T any] struct{ asking }

// Documents is a collection:
//
//	messages := multivrs.Documents[Message](client.Data, "messages")
func Documents[T any](data *Data, collection string) Collection[T] {
	return Collection[T]{DocumentQuery[T]{asking{data: data, path: "documents/" + url.PathEscape(collection)}}}
}

// Where takes eq, neq, gt, gte, lt, lte, in or contains. A field inside another
// is "author.name".
func (q DocumentQuery[T]) Where(field, operator string, value any) DocumentQuery[T] {
	filter, _ := json.Marshal([]any{field, operator, value})
	return DocumentQuery[T]{q.filter(string(filter))}
}

func (q DocumentQuery[T]) Order(field, direction string) DocumentQuery[T] {
	return DocumentQuery[T]{q.set("order", field+"."+direction)}
}

// Limit is at most 1,000; 100 without it.
func (q DocumentQuery[T]) Limit(documents int) DocumentQuery[T] {
	return DocumentQuery[T]{q.set("limit", strconv.Itoa(documents))}
}

func (q DocumentQuery[T]) After(next string) DocumentQuery[T] {
	return DocumentQuery[T]{q.set("after", next)}
}

// Search finds documents with these words, best first, each with its Score.
func (q DocumentQuery[T]) Search(words string) DocumentQuery[T] {
	return DocumentQuery[T]{q.set("search", words)}
}

// Near finds those whose vector is closest. With Search, both count.
func (q DocumentQuery[T]) Near(field string, vector []float32) DocumentQuery[T] {
	near, _ := json.Marshal([]any{field, vector})
	return DocumentQuery[T]{q.set("near", string(near))}
}

// DocumentPage is some documents, and what to pass to After for the next. Next
// is empty at the end.
type DocumentPage[T any] struct {
	Documents []Document[T] `json:"data"`
	Next      string        `json:"next"`
}

func (q DocumentQuery[T]) Page(ctx context.Context) (*DocumentPage[T], error) {
	page := &DocumentPage[T]{}
	return page, q.data.call(ctx, "GET", q.path, q.query(), nil, page)
}

func (q DocumentQuery[T]) List(ctx context.Context) ([]Document[T], error) {
	page, err := q.Page(ctx)
	return page.Documents, err
}

// First is the first document, or nil if there are none.
func (q DocumentQuery[T]) First(ctx context.Context) (*Document[T], error) {
	found, err := q.Limit(1).List(ctx)
	if err != nil || len(found) == 0 {
		return nil, err
	}
	return &found[0], nil
}

// All is every one, a page at a time, however many there are.
func (q DocumentQuery[T]) All(ctx context.Context) iter.Seq2[*Document[T], error] {
	return func(yield func(*Document[T], error) bool) {
		for {
			page, err := q.Page(ctx)
			if err != nil {
				yield(nil, err)
				return
			}
			for at := range page.Documents {
				if !yield(&page.Documents[at], nil) {
					return
				}
			}
			if page.Next == "" {
				return
			}
			q = q.After(page.Next)
		}
	}
}

func (c Collection[T]) one(ctx context.Context, method, id string, body any, version []int) (*Document[T], error) {
	query := url.Values{}
	if len(version) > 0 {
		query.Set("version", strconv.Itoa(version[0]))
	}
	path := c.path
	if id != "" {
		path += "/" + url.PathEscape(id)
	}
	var answer struct{ Data *Document[T] }
	err := c.data.call(ctx, method, path, query, body, &answer)
	return answer.Data, err
}

// Get fails with the code "not_found" if it isn't there.
func (c Collection[T]) Get(ctx context.Context, id string) (*Document[T], error) {
	return c.one(ctx, "GET", id, nil, nil)
}

// Create adds one. Put an "_id" in the body to choose its id.
func (c Collection[T]) Create(ctx context.Context, body any) (*Document[T], error) {
	return c.one(ctx, "POST", "", body, nil)
}

// Set replaces the whole document, or makes it if it isn't there. With a
// version, only if it's still at that one: a "conflict" otherwise.
func (c Collection[T]) Set(ctx context.Context, id string, body T, version ...int) (*Document[T], error) {
	return c.one(ctx, "PUT", id, body, version)
}

func (c Collection[T]) Update(ctx context.Context, id string, changes Changes, version ...int) (*Document[T], error) {
	return c.one(ctx, "PATCH", id, changes, version)
}

func (c Collection[T]) Delete(ctx context.Context, id string, version ...int) error {
	_, err := c.one(ctx, "DELETE", id, nil, version)
	return err
}
