use std::marker::PhantomData;

use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::error::{Error, Result};
use crate::link::{Link, answer, path};

/// Your database: tables, documents and your functions.
#[derive(Clone)]
pub struct Data {
    link: Link,
    url: String,
    key: String,
    token: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub enum Order {
    Asc,
    Desc,
}

impl Order {
    fn text(self) -> &'static str {
        match self {
            Self::Asc => "asc",
            Self::Desc => "desc",
        }
    }
}

type Steps = Vec<(&'static str, String)>;

#[derive(Deserialize)]
struct Answer<T> {
    data: T,
}

#[derive(Deserialize)]
struct Counted {
    count: u64,
}

impl Data {
    pub(crate) fn new(link: Link, url: &str, key: &str) -> Self {
        Self {
            link,
            url: url.trim_end_matches('/').to_owned(),
            key: key.to_owned(),
            token: None,
        }
    }

    /// The same database as the person whose access token this is, under your
    /// access rules.
    pub fn as_user(&self, token: impl Into<String>) -> Self {
        Self {
            token: Some(token.into()),
            ..self.clone()
        }
    }

    pub fn table(&self, name: &str) -> Table {
        Table(Query(Asking::new(self, path(&[name]))))
    }

    /// Documents that hold `T`.
    pub fn documents<T>(&self, collection: &str) -> Collection<T> {
        Collection(DocumentQuery {
            asking: Asking::new(self, path(&["documents", collection])),
            holds: PhantomData,
        })
    }

    /// Run one of your functions, such as `messages.send`.
    pub async fn run<T: DeserializeOwned>(
        &self,
        function: &str,
        args: impl Serialize,
    ) -> Result<T> {
        let args = match json!(args) {
            Value::Null => json!({}),
            args => args,
        };
        let path = path(&["functions", function]);
        let done: Answer<T> = self.call(Method::POST, &path, &vec![], Some(args)).await?;
        Ok(done.data)
    }

    /// Changes to documents that all happen, or none do. At most 100.
    ///
    /// `[{ "do": "create", "collection": "logs", "data": { "text": "Hi" } }]`
    pub async fn batch(&self, changes: Vec<Value>) -> Result<()> {
        if !changes.is_empty() {
            self.call::<Value>(
                Method::POST,
                "documents/~batch",
                &vec![],
                Some(changes.into()),
            )
            .await?;
        }
        Ok(())
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        steps: &Steps,
        body: Option<Value>,
    ) -> Result<T> {
        let url = format!("{}/v1/{path}", self.url);
        let mut request = self
            .link
            .request(method, &url)
            .query(steps)
            .header("x-api-key", &self.key);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        answer(request).await
    }
}

#[derive(Clone)]
struct Asking {
    data: Data,
    path: String,
    filters: Steps,
    shape: Steps,
}

impl Asking {
    fn new(data: &Data, path: String) -> Self {
        Self {
            data: data.clone(),
            path,
            filters: vec![],
            shape: vec![],
        }
    }

    fn filter(&mut self, filter: String) {
        self.filters.push(("filter", filter));
    }

    fn set(&mut self, name: &'static str, value: impl ToString) {
        self.shape.retain(|(other, _)| *other != name);
        self.shape.push((name, value.to_string()));
    }

    fn steps(&self) -> Steps {
        [&self.filters[..], &self.shape[..]].concat()
    }
}

/// Some rows of a table.
#[derive(Clone)]
pub struct Query(Asking);

/// All of a table's rows. Ask it anything you would a [`Query`].
#[derive(Clone)]
pub struct Table(Query);

impl std::ops::Deref for Table {
    type Target = Query;
    fn deref(&self) -> &Query {
        &self.0
    }
}

/// One of the tests [`Query::filter_any`] takes.
pub struct Test(String);

impl Test {
    /// The operators [`Query::filter`] takes.
    pub fn is(column: &str, operator: &str, value: impl ToString) -> Self {
        Self(format!("{column}.{operator}.{}", value.to_string()))
    }

    pub fn is_in<V: ToString>(column: &str, values: impl IntoIterator<Item = V>) -> Self {
        let values: Vec<_> = values.into_iter().map(|value| value.to_string()).collect();
        Self(format!("{column}.in.{}", json!(values)))
    }

    pub fn is_null(column: &str) -> Self {
        Self(format!("{column}.is.null"))
    }
}

/// How another table goes with this one. All of it can be left out.
#[derive(Clone, Copy, Debug, Default)]
pub struct Joining<'a> {
    /// What to call it in each row; its own name without it.
    pub called: Option<&'a str>,
    /// The foreign key's column, where there are several.
    pub by: Option<&'a str>,
    /// For a table that points at itself: the rows that point at this one.
    pub many: bool,
}

/// What to work out about the rows, each a list of columns.
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Totals<'a> {
    pub by: &'a [&'a str],
    pub count: bool,
    pub sum: &'a [&'a str],
    pub average: &'a [&'a str],
    pub least: &'a [&'a str],
    pub most: &'a [&'a str],
}

impl Query {
    fn step(&self, change: impl FnOnce(&mut Asking)) -> Self {
        let mut next = self.0.clone();
        change(&mut next);
        Self(next)
    }

    /// `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like` or `ilike`.
    pub fn filter(&self, column: &str, operator: &str, value: impl ToString) -> Self {
        self.step(|asking| asking.filter(format!("{column}.{operator}.{}", value.to_string())))
    }

    pub fn filter_in<V: ToString>(
        &self,
        column: &str,
        values: impl IntoIterator<Item = V>,
    ) -> Self {
        let values: Vec<_> = values.into_iter().map(|value| value.to_string()).collect();
        self.step(|asking| asking.filter(format!("{column}.in.{}", json!(values))))
    }

    pub fn filter_null(&self, column: &str) -> Self {
        self.step(|asking| asking.filter(format!("{column}.is.null")))
    }

    pub fn filter_not_null(&self, column: &str) -> Self {
        self.step(|asking| asking.filter(format!("{column}.is.not_null")))
    }

    /// Rows for which at least one of these is so.
    pub fn filter_any(&self, tests: impl IntoIterator<Item = Test>) -> Self {
        let tests: Vec<_> = tests.into_iter().map(|test| test.0).collect();
        self.step(|asking| asking.filters.push(("any", json!(tests).to_string())))
    }

    /// Rows with all these words in these columns, best first unless you
    /// order them. The last word may be half typed.
    pub fn search(&self, words: &str, columns: &[&str]) -> Self {
        let search = json!([words, columns]).to_string();
        self.step(|asking| asking.filters.push(("search", search)))
    }

    /// Closest first to this vector, by a column that holds vectors.
    pub fn near(&self, column: &str, vector: &[f32]) -> Self {
        self.step(|asking| asking.set("near", json!([column, vector])))
    }

    /// Each row with those of another table that a foreign key joins to it:
    /// `orders.with(&data.table("items").order("price", Order::Asc), Joining::default())`.
    pub fn with(&self, other: &Query, how: Joining) -> Self {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.extend_pairs(other.0.steps());
        let table = percent_encoding::percent_decode_str(&other.0.path).decode_utf8_lossy();
        let one = json!([{
            "table": table, "called": how.called, "by": how.by, "many": how.many,
            "query": query.finish(),
        }]);
        self.step(|asking| asking.shape.push(("with", one.to_string())))
    }

    /// Numbers about the rows, one answer for each different `by`.
    pub async fn totals<T: DeserializeOwned>(&self, what: Totals<'_>) -> Result<Vec<T>> {
        let mut steps = self.0.filters.clone();
        steps.push(("totals", json!(what).to_string()));
        let done: Answer<Vec<T>> = self
            .0
            .data
            .call(Method::GET, &self.0.path, &steps, None)
            .await?;
        Ok(done.data)
    }

    /// Again for a second column, for rows where the first is the same.
    pub fn order(&self, column: &str, order: Order) -> Self {
        self.step(|asking| {
            let one = format!("{column}.{}", order.text());
            let before = asking.shape.iter().find(|(name, _)| *name == "order");
            let all = before.map_or(one.clone(), |(_, before)| format!("{before},{one}"));
            asking.set("order", all);
        })
    }

    /// At most 1,000, which is also what you get without it.
    pub fn limit(&self, rows: u32) -> Self {
        self.step(|asking| asking.set("limit", rows))
    }

    pub fn offset(&self, rows: u32) -> Self {
        self.step(|asking| asking.set("offset", rows))
    }

    /// Only these columns.
    pub fn select(&self, columns: &[&str]) -> Self {
        self.step(|asking| asking.set("select", columns.join(",")))
    }

    pub async fn rows<T: DeserializeOwned>(&self) -> Result<Vec<T>> {
        let Asking { data, path, .. } = &self.0;
        let answer: Answer<Vec<T>> = data.call(Method::GET, path, &self.0.steps(), None).await?;
        Ok(answer.data)
    }

    pub async fn first<T: DeserializeOwned>(&self) -> Result<Option<T>> {
        Ok(self.limit(1).rows().await?.into_iter().next())
    }

    pub async fn count(&self) -> Result<u64> {
        let mut steps = self.0.filters.clone();
        steps.extend([("limit", "0".into()), ("count", "true".into())]);
        self.counted(Method::GET, &steps, None).await
    }

    /// Change the rows. Needs a filter. Returns how many changed.
    pub async fn update(&self, changes: impl Serialize) -> Result<u64> {
        self.counted(Method::PATCH, &self.0.filters, Some(json!(changes)))
            .await
    }

    /// Delete the rows. Needs a filter. Returns how many there were.
    pub async fn delete(&self) -> Result<u64> {
        self.counted(Method::DELETE, &self.0.filters, None).await
    }

    async fn counted(&self, method: Method, steps: &Steps, body: Option<Value>) -> Result<u64> {
        let answer: Counted = self.0.data.call(method, &self.0.path, steps, body).await?;
        Ok(answer.count)
    }
}

impl Table {
    /// Add a row, or a list of them. Returns how many.
    pub async fn insert(&self, rows: impl Serialize) -> Result<u64> {
        self.counted(Method::POST, &vec![], Some(json!(rows))).await
    }

    /// Add one row and get it back, with what the database filled in.
    pub async fn create<T: DeserializeOwned>(&self, row: impl Serialize) -> Result<T> {
        let Asking { data, path, .. } = &self.0.0;
        let steps = vec![("select", "*".into())];
        let answer: Answer<Vec<T>> = data
            .call(Method::POST, path, &steps, Some(json!(row)))
            .await?;
        let none = || Error::new(0, "unexpected", "The database didn't give the row back");
        answer.data.into_iter().next().ok_or_else(none)
    }

    /// Add rows, or change those already there by these columns.
    pub async fn upsert(&self, rows: impl Serialize, by: &[&str]) -> Result<u64> {
        let steps = vec![("on_conflict", by.join(","))];
        self.counted(Method::POST, &steps, Some(json!(rows))).await
    }
}

/// Your own type, with what every document has.
#[derive(Clone, Debug, Deserialize)]
pub struct Document<T> {
    #[serde(rename = "_id")]
    pub id: String,
    /// Goes up by one with every change.
    #[serde(rename = "_version")]
    pub version: u64,
    #[serde(rename = "_createdAt")]
    pub created_at: String,
    #[serde(rename = "_updatedAt")]
    pub updated_at: String,
    /// How well it matched, when it was searched for.
    #[serde(rename = "_score")]
    pub score: Option<f64>,
    #[serde(flatten)]
    pub body: T,
}

/// Some documents, and what to pass to `after` for the next. `None` at the end.
#[derive(Clone, Debug, Deserialize)]
pub struct DocumentPage<T> {
    #[serde(rename = "data")]
    pub documents: Vec<Document<T>>,
    pub next: Option<String>,
}

/// Made where the document is, so two people's don't undo each other.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Changes {
    #[serde(skip_serializing_if = "Map::is_empty")]
    set: Map<String, Value>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    increment: Map<String, Value>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    push: Map<String, Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    remove: Vec<String>,
}

impl Changes {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set(mut self, field: &str, value: impl Serialize) -> Self {
        self.set.insert(field.into(), json!(value));
        self
    }

    pub fn increment(mut self, field: &str, by: impl Into<Value>) -> Self {
        self.increment.insert(field.into(), by.into());
        self
    }

    /// Add to the end of a list.
    pub fn push(mut self, field: &str, value: impl Serialize) -> Self {
        self.push.insert(field.into(), json!(value));
        self
    }

    pub fn remove(mut self, field: &str) -> Self {
        self.remove.push(field.into());
        self
    }
}

/// Some of a collection's documents.
pub struct DocumentQuery<T> {
    asking: Asking,
    holds: PhantomData<fn() -> T>,
}

impl<T> Clone for DocumentQuery<T> {
    fn clone(&self) -> Self {
        Self {
            asking: self.asking.clone(),
            holds: PhantomData,
        }
    }
}

/// A collection. Ask it anything you would a [`DocumentQuery`].
pub struct Collection<T>(DocumentQuery<T>);

impl<T> std::ops::Deref for Collection<T> {
    type Target = DocumentQuery<T>;
    fn deref(&self) -> &DocumentQuery<T> {
        &self.0
    }
}

impl<T: DeserializeOwned> DocumentQuery<T> {
    fn with(&self, change: impl FnOnce(&mut Asking)) -> Self {
        let mut next = self.clone();
        change(&mut next.asking);
        next
    }

    /// `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` or `contains`. A field
    /// inside another is `author.name`.
    pub fn filter(&self, field: &str, operator: &str, value: impl Serialize) -> Self {
        self.with(|asking| asking.filter(json!([field, operator, value]).to_string()))
    }

    pub fn order(&self, field: &str, order: Order) -> Self {
        self.with(|asking| asking.set("order", format!("{field}.{}", order.text())))
    }

    /// At most 1,000; 100 without it.
    pub fn limit(&self, documents: u32) -> Self {
        self.with(|asking| asking.set("limit", documents))
    }

    pub fn after(&self, next: &str) -> Self {
        self.with(|asking| asking.set("after", next))
    }

    /// Documents with these words, best first, each with its `score`.
    pub fn search(&self, words: &str) -> Self {
        self.with(|asking| asking.set("search", words))
    }

    /// Those whose vector is closest, closest first. With `search`, both count.
    pub fn near(&self, field: &str, vector: &[f32]) -> Self {
        self.with(|asking| asking.set("near", json!([field, vector])))
    }

    pub async fn page(&self) -> Result<DocumentPage<T>> {
        let Asking { data, path, .. } = &self.asking;
        data.call(Method::GET, path, &self.asking.steps(), None)
            .await
    }

    pub async fn list(&self) -> Result<Vec<Document<T>>> {
        Ok(self.page().await?.documents)
    }

    pub async fn first(&self) -> Result<Option<Document<T>>> {
        Ok(self.limit(1).list().await?.into_iter().next())
    }

    /// Every one, a page at a time, however many there are.
    pub async fn each(&self, mut then: impl FnMut(Document<T>)) -> Result<()> {
        let mut query = self.clone();
        loop {
            let page = query.page().await?;
            page.documents.into_iter().for_each(&mut then);
            match page.next {
                Some(next) => query = query.after(&next),
                None => return Ok(()),
            }
        }
    }
}

/// `version` anywhere: only if the document is still at it, or a "conflict".
impl<T: DeserializeOwned> Collection<T> {
    async fn one<R: DeserializeOwned>(
        &self,
        method: Method,
        id: &str,
        body: Option<Value>,
        version: Option<u64>,
    ) -> Result<R> {
        let Asking {
            data,
            path: collection,
            ..
        } = &self.0.asking;
        let steps = version
            .map(|version| ("version", version.to_string()))
            .into_iter()
            .collect();
        let place = format!("{collection}/{}", path(&[id]));
        Ok(data
            .call::<Answer<R>>(method, &place, &steps, body)
            .await?
            .data)
    }

    /// An error with the code "not_found" if it isn't there.
    pub async fn get(&self, id: &str) -> Result<Document<T>> {
        self.one(Method::GET, id, None, None).await
    }

    /// Add one. Put an `_id` in it to choose its id.
    pub async fn create(&self, body: impl Serialize) -> Result<Document<T>> {
        let Asking { data, path, .. } = &self.0.asking;
        let made: Answer<_> = data
            .call(Method::POST, path, &vec![], Some(json!(body)))
            .await?;
        Ok(made.data)
    }

    /// Replace the whole document, or make it if it isn't there.
    pub async fn set(
        &self,
        id: &str,
        body: impl Serialize,
        version: Option<u64>,
    ) -> Result<Document<T>> {
        self.one(Method::PUT, id, Some(json!(body)), version).await
    }

    pub async fn update(
        &self,
        id: &str,
        changes: Changes,
        version: Option<u64>,
    ) -> Result<Document<T>> {
        self.one(Method::PATCH, id, Some(json!(changes)), version)
            .await
    }

    pub async fn delete(&self, id: &str, version: Option<u64>) -> Result<()> {
        self.one::<Value>(Method::DELETE, id, None, version).await?;
        Ok(())
    }
}
