//! Collections of JSON documents, kept in the customer's own database beside
//! their tables. Nobody but us writes the SQL here, so a collection's rules
//! are applied by us too, on every read and every change.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};

use crate::access::{Caller, bind, bind_scalar};
use crate::error::{ApiError, ApiResult};

const MOST_DOCUMENTS: i64 = 1000;
const USUAL_DOCUMENTS: i64 = 100;
const MOST_WRITES: usize = 100;
/// Beyond this many, a question no index can answer is refused.
const MOST_UNINDEXED: i64 = 5_000;
const TRIES: usize = 3;

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest(message.into())
}

/// Letters, digits, - and _, so a name can sit in SQL as it is.
pub fn check_collection(name: &str) -> ApiResult<()> {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
    if name.is_empty()
        || name.len() > 63
        || !name.as_bytes()[0].is_ascii_alphabetic()
        || !name.bytes().all(plain)
    {
        return Err(bad(format!("{name} isn't a collection's name")));
    }
    Ok(())
}

fn check_id(id: &str) -> ApiResult<()> {
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err(bad("An _id is 1 to 200 characters"));
    }
    Ok(())
}

/// One of a document's fields: `title`, or `author.name` inside another.
#[derive(Clone, Debug, PartialEq)]
pub enum Field {
    Id,
    CreatedAt,
    UpdatedAt,
    Body(Vec<String>),
}

impl Field {
    pub fn parse(name: &str) -> ApiResult<Self> {
        Ok(match name {
            "_id" => Self::Id,
            "_createdAt" => Self::CreatedAt,
            "_updatedAt" => Self::UpdatedAt,
            _ => Self::Body(path(name)?),
        })
    }

    /// As the dashboard's indexes have it, letter for letter: Postgres only
    /// uses an index for the very expression it was made on.
    fn sql(&self) -> String {
        match self {
            Self::Id => "d.id".into(),
            Self::CreatedAt => "d.created_at".into(),
            Self::UpdatedAt => "d.updated_at".into(),
            Self::Body(path) => format!(
                "COALESCE(d.body #> '{{{}}}'::text[], 'null'::jsonb)",
                path.join(",")
            ),
        }
    }

    /// The same for making an index.
    pub fn index_sql(&self) -> String {
        format!("({})", self.sql().replace("d.", ""))
    }

    /// The SQL type a value has to be to compare with it.
    fn kind(&self) -> &'static str {
        match self {
            Self::Id => "text",
            Self::CreatedAt | Self::UpdatedAt => "timestamptz",
            Self::Body(_) => "jsonb",
        }
    }

    /// A value as text for Postgres to turn into that type.
    fn value(&self, value: &Value) -> ApiResult<String> {
        match (self, value) {
            (Self::Body(_), value) => Ok(value.to_string()),
            (_, Value::String(text)) => Ok(text.clone()),
            _ => Err(bad("_id and the dates compare with text")),
        }
    }

    pub fn in_body<'v>(&self, body: &'v Value) -> Option<&'v Value> {
        let Self::Body(path) = self else { return None };
        Some(
            path.iter()
                .try_fold(body, |value, part| value.get(part))
                .unwrap_or(&Value::Null),
        )
    }
}

fn path(name: &str) -> ApiResult<Vec<String>> {
    let parts: Vec<String> = name.split('.').map(str::to_string).collect();
    let fine = |part: &String| {
        !part.is_empty()
            && part.len() <= 63
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    };
    if parts.len() > 5 || !parts.iter().all(fine) || parts[0].starts_with('_') {
        return Err(bad(format!(
            "{name} isn't a field's name: use letters, digits and _, not starting with _"
        )));
    }
    Ok(parts)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Filter {
    pub field: Field,
    pub operator: String,
    pub value: Value,
}

/// A question about one collection.
#[derive(Clone, Debug)]
pub struct Find {
    pub collection: String,
    pub filters: Vec<Filter>,
    order: Field,
    descending: bool,
    limit: i64,
    /// Where the page before ended: its last value of `order`, and its id. For
    /// a search, how many came before.
    after: Option<(Value, String)>,
    /// Words to look for, best match first.
    words: Option<String>,
    /// A field with a vector, and what its value has to be close to.
    near: Option<(Field, String)>,
}

/// What a collection can be searched by.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Search {
    /// The fields whose words count, the most important first.
    pub text: Vec<String>,
    /// Fields that hold a vector, and how many numbers it has.
    pub vectors: BTreeMap<String, u32>,
}

/// More numbers than this only fit an index at half the precision.
const FULL_PRECISION: u32 = 2_000;
const MOST_NUMBERS: u32 = 4_000;

impl Search {
    pub fn check(&self) -> ApiResult<()> {
        if self.text.len() > 4 {
            return Err(bad("Search at most 4 fields of a collection"));
        }
        for name in self.text.iter().chain(self.vectors.keys()) {
            if !matches!(Field::parse(name)?, Field::Body(_)) {
                return Err(bad(format!("{name} can't be searched")));
            }
        }
        match self
            .vectors
            .values()
            .find(|n| !(1..=MOST_NUMBERS).contains(n))
        {
            Some(n) => Err(bad(format!(
                "A vector has 1 to {MOST_NUMBERS} numbers, not {n}"
            ))),
            None if self.vectors.len() > 4 => Err(bad("At most 4 vectors in a collection")),
            None => Ok(()),
        }
    }

    fn plain(name: &str) -> ApiResult<String> {
        Ok(format!(
            "coalesce(d.body #>> '{{{}}}', '')",
            path(name)?.join(",")
        ))
    }

    /// The words of the fields, those of the first worth the most.
    pub fn words_sql(&self) -> ApiResult<String> {
        let mut parts = Vec::new();
        for (name, weight) in self.text.iter().zip(["A", "B", "C", "D"]) {
            let text = Self::plain(name)?;
            parts.push(format!(
                "setweight(to_tsvector('simple'::regconfig, {text}), '{weight}')"
            ));
        }
        Ok(format!("({})", parts.join(" || ")))
    }

    /// The fields as one text, for words that are spelled wrong.
    pub fn letters_sql(&self) -> ApiResult<String> {
        let parts: Vec<String> = self
            .text
            .iter()
            .map(|name| Self::plain(name))
            .collect::<ApiResult<_>>()?;
        Ok(format!("lower({})", parts.join(" || ' ' || ")))
    }

    /// A vector's field as Postgres compares it, and its type.
    pub fn vector_sql(&self, name: &str, schema: &str) -> ApiResult<(String, String)> {
        let numbers = self.vectors.get(name).ok_or_else(|| {
            bad(format!(
                "{name} isn't a vector here. Add .vector(\"{name}\", 1536) to its collection."
            ))
        })?;
        let kind = if *numbers > FULL_PRECISION {
            "halfvec"
        } else {
            "vector"
        };
        let kind = format!("{schema}.{kind}({numbers})");
        let field = path(name)?.join(",");
        Ok((format!("((d.body #>> '{{{field}}}')::{kind})"), kind))
    }
}

/// Where an extension's own things are, if it's there.
pub async fn extension(connection: &mut PgConnection, name: &str) -> ApiResult<Option<String>> {
    Ok(sqlx::query_scalar(
        "SELECT quote_ident(n.nspname) FROM pg_extension e \
         JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = $1",
    )
    .bind(name)
    .fetch_optional(connection)
    .await?)
}

/// What somebody typed, as a question: every word, and the last perhaps not
/// finished yet.
pub fn typed(words: &str) -> Option<String> {
    let words: Vec<String> = words
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(16)
        .map(|word| format!("'{word}'"))
        .collect();
    (!words.is_empty()).then(|| format!("{}:*", words.join(" & ")))
}

impl Find {
    pub fn parse(collection: &str, query: &str) -> ApiResult<Self> {
        check_collection(collection)?;
        let mut find = Self {
            collection: collection.to_string(),
            filters: Vec::new(),
            order: Field::CreatedAt,
            descending: false,
            limit: USUAL_DOCUMENTS,
            after: None,
            words: None,
            near: None,
        };
        for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match &*name {
                "filter" => {
                    let (field, operator, value): (String, String, Value) =
                        serde_json::from_str(&value).map_err(|_| {
                            bad(r#"Write a filter as JSON: ["field", "eq", value]"#)
                        })?;
                    find.filters.push(Filter {
                        field: Field::parse(&field)?,
                        operator,
                        value,
                    });
                }
                "order" => {
                    let (field, descending) = match value.rsplit_once('.') {
                        Some((field, "asc")) => (field, false),
                        Some((field, "desc")) => (field, true),
                        _ => (&*value, false),
                    };
                    find.order = Field::parse(field)?;
                    find.descending = descending;
                }
                "limit" => {
                    find.limit = value
                        .parse::<i64>()
                        .map_err(|_| bad("limit takes a number"))?
                        .clamp(1, MOST_DOCUMENTS);
                }
                "after" => {
                    find.after = Some(
                        serde_json::from_str(&value)
                            .map_err(|_| bad("after takes the next of the page before"))?,
                    );
                }
                "search" => {
                    if value.len() > 1_000 {
                        return Err(bad("Search for at most 1,000 letters"));
                    }
                    find.words = Some(value.into_owned());
                }
                "near" => {
                    let (field, numbers): (String, Vec<f64>) = serde_json::from_str(&value)
                        .map_err(|_| bad("near takes a field and a list of numbers"))?;
                    let numbers = serde_json::to_string(&numbers).map_err(anyhow::Error::from)?;
                    find.near = Some((Field::parse(&field)?, numbers));
                }
                _ => return Err(bad(format!("There's no option called {name}"))),
            }
        }
        if find.filters.len() > 20 {
            return Err(bad("Use at most 20 filters"));
        }
        Ok(find)
    }
}

/// Who may do one thing with a collection's documents.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(tag = "who", rename_all = "snake_case")]
enum Rule {
    #[default]
    Nobody,
    Everyone,
    SignedIn,
    /// The person whose id is in this field.
    Owner {
        column: String,
    },
    /// Made by something newer than this service: closed is the safe reading.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Rules {
    select: Rule,
    insert: Rule,
    update: Rule,
    delete: Rule,
}

struct Collection {
    name: String,
    rules: Rules,
    /// The fields of each index, in order.
    indexes: Vec<Vec<String>>,
    schema: Option<Value>,
    search: Search,
}

const REFUSED: &str = "This collection's rules don't allow that.";

/// The field that has to hold the person's id, if the rule asks for one.
fn allowed(rule: &Rule, caller: &Caller) -> ApiResult<Option<Filter>> {
    if caller.is_owner() {
        return Ok(None);
    }
    let refused = || ApiError::Forbidden(REFUSED.into());
    match rule {
        Rule::Everyone => Ok(None),
        Rule::SignedIn => caller.person().map(|_| None).ok_or_else(refused),
        Rule::Owner { column } => Ok(Some(Filter {
            field: Field::parse(column)?,
            operator: "eq".into(),
            value: json!(caller.person().ok_or_else(refused)?),
        })),
        Rule::Nobody | Rule::Unknown => Err(refused()),
    }
}

/// Whether the rule lets this person do it to a document with this body.
fn check(rule: &Rule, caller: &Caller, body: &Value) -> ApiResult<()> {
    match allowed(rule, caller)? {
        Some(owner) if owner.field.in_body(body) != Some(&owner.value) => {
            Err(ApiError::Forbidden(REFUSED.into()))
        }
        _ => Ok(()),
    }
}

/// A collection's schema, ready to hold documents against.
pub fn check_schema(name: &str, schema: &Value) -> ApiResult<jsonschema::Validator> {
    jsonschema::validator_for(schema)
        .map_err(|error| bad(format!("{name}'s schema doesn't work: {error}")))
}

/// What a document has wrong, and where.
pub fn said(error: &jsonschema::ValidationError) -> String {
    let at = error.instance_path.to_string();
    let at = at.trim_start_matches('/').replace('/', ".");
    if at.is_empty() {
        error.to_string()
    } else {
        format!("{at}: {error}")
    }
}

impl Collection {
    async fn load(connection: &mut PgConnection, name: &str) -> ApiResult<Self> {
        check_collection(name)?;
        let missing = || ApiError::NotFound(format!("There's no collection called {name}."));
        // Those made before there was search don't have the column.
        let row = sqlx::query(
            "SELECT rules, indexes, schema, to_jsonb(c) -> 'search' AS search \
             FROM _mv.collections c WHERE name = $1",
        )
        .bind(name)
        .fetch_optional(connection)
        .await
        .map_err(
            |error| match error.as_database_error().and_then(|e| e.code()) {
                // No schema or table yet: nobody made a collection here.
                Some(code) if code == "42P01" || code == "3F000" => missing(),
                _ => error.into(),
            },
        )?
        .ok_or_else(missing)?;
        Ok(Self {
            name: name.to_string(),
            rules: serde_json::from_value(row.try_get("rules")?).unwrap_or_default(),
            indexes: serde_json::from_value(row.try_get("indexes")?).unwrap_or_default(),
            schema: row.try_get("schema")?,
            search: row
                .try_get::<Option<Value>, _>("search")?
                .and_then(|one| serde_json::from_value(one).ok())
                .unwrap_or_default(),
        })
    }

    fn validate(&self, body: &Value) -> ApiResult<()> {
        let fields = body
            .as_object()
            .ok_or_else(|| bad("A document is an object"))?;
        if let Some(name) = fields.keys().find(|name| name.starts_with('_')) {
            return Err(bad(format!(
                "{name} can't be set: names starting with _ are ours"
            )));
        }
        let Some(schema) = &self.schema else {
            return Ok(());
        };
        check_schema(&self.name, schema)?
            .validate(body)
            .map_err(|error| bad(said(&error)))
    }

    /// Whether an index narrows the search down or gives the order.
    fn covers(&self, filters: &[Filter], order: &Field) -> bool {
        let narrows = |name: &str| {
            filters.iter().any(|filter| {
                matches!(&*filter.operator, "eq" | "in" | "gt" | "gte" | "lt" | "lte")
                    && matches!(&filter.field, Field::Body(path) if path.join(".") == name)
            })
        };
        let by_id = filters
            .iter()
            .any(|one| one.field == Field::Id && matches!(&*one.operator, "eq" | "in"));
        let ordered = |name: &str| matches!(order, Field::Body(path) if path.join(".") == name);
        let kept_in_order = matches!(order, Field::Id | Field::CreatedAt) && filters.is_empty();
        by_id
            || kept_in_order
            || self
                .indexes
                .iter()
                .filter_map(|fields| fields.first())
                .any(|first| narrows(first) || ordered(first))
    }
}

fn test(filter: &Filter, values: &mut Vec<String>) -> ApiResult<String> {
    let Filter {
        field,
        operator,
        value,
    } = filter;
    let left = field.sql();
    let kind = field.kind();
    let compare = |sign: &str, values: &mut Vec<String>| -> ApiResult<String> {
        values.push(field.value(value)?);
        Ok(format!("{left} {sign} ${}::text::{kind}", values.len()))
    };
    Ok(match &**operator {
        "eq" => compare("=", values)?,
        "neq" => compare("<>", values)?,
        "gt" | "gte" | "lt" | "lte" => {
            let sign = match &**operator {
                "gt" => ">",
                "gte" => ">=",
                "lt" => "<",
                _ => "<=",
            };
            let same_kind = match (field, value) {
                (Field::Body(_), Value::Number(_)) => {
                    format!("jsonb_typeof({left}) = 'number' AND ")
                }
                (Field::Body(_), Value::String(_)) => {
                    format!("jsonb_typeof({left}) = 'string' AND ")
                }
                (Field::Body(_), _) => {
                    return Err(bad(format!("{operator} takes a number or text")));
                }
                _ => String::new(),
            };
            format!("({same_kind}{})", compare(sign, values)?)
        }
        "in" => {
            let list = value.as_array().ok_or_else(|| bad("in takes a list"))?;
            if list.is_empty() {
                return Ok("false".into());
            }
            let mut places = Vec::new();
            for one in list.iter().take(500) {
                values.push(field.value(one)?);
                places.push(format!("${}::text::{kind}", values.len()));
            }
            if list.len() > 500 {
                return Err(bad("in takes at most 500 values"));
            }
            format!("{left} IN ({})", places.join(", "))
        }
        "contains" if matches!(field, Field::Body(_)) => {
            values.push(json!([value]).to_string());
            format!(
                "(jsonb_typeof({left}) = 'array' AND {left} @> ${}::text::jsonb)",
                values.len()
            )
        }
        _ => {
            return Err(bad(format!(
                "There's no filter called {operator} for that field"
            )));
        }
    })
}

/// A document as people get it: its own fields, and ours.
const DOCUMENT: &str = "(d.body || jsonb_build_object('_id', d.id, '_version', d.version, \
     '_createdAt', d.created_at, '_updatedAt', d.updated_at))::text";

/// What the reader has to hold a change against, besides the question's own
/// filters: the person's id in this field, when the rule asks for one.
pub async fn find_with_rule(
    caller: &Caller,
    connection: &mut PgConnection,
    find: &Find,
) -> ApiResult<(Vec<String>, Option<String>, Option<Filter>)> {
    let collection = Collection::load(connection, &find.collection).await?;
    let owner = allowed(&collection.rules.select, caller)?;
    let filters: Vec<Filter> = find.filters.iter().cloned().chain(owner.clone()).collect();
    if find.words.is_some() || find.near.is_some() {
        let (documents, next) = search(connection, &collection, find, &filters).await?;
        return Ok((documents, next, owner));
    }
    if !collection.covers(&filters, &find.order) {
        let many: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM (SELECT 1 FROM _mv.documents WHERE collection = $1 LIMIT $2) d",
        )
        .bind(&find.collection)
        .bind(MOST_UNINDEXED + 1)
        .fetch_one(&mut *connection)
        .await?;
        if many > MOST_UNINDEXED {
            let field = match (&filters.first().map(|one| &one.field), &find.order) {
                (Some(Field::Body(path)), _) | (_, Field::Body(path)) => path.join("."),
                _ => "one of these fields".into(),
            };
            return Err(bad(format!(
                "{} is too big to search without an index. Add one on {field}.",
                find.collection
            )));
        }
    }
    let mut values = Vec::new();
    let mut tests = vec![format!("d.collection = '{}'", collection.name)];
    for filter in &filters {
        tests.push(test(filter, &mut values)?);
    }
    let order = find.order.sql();
    let (direction, sign) = if find.descending {
        ("DESC", "<")
    } else {
        ("ASC", ">")
    };
    if let Some((value, id)) = &find.after {
        values.push(find.order.value(value)?);
        values.push(id.clone());
        tests.push(format!(
            "({order}, d.id) {sign} (${}::text::{}, ${}::text)",
            values.len() - 1,
            find.order.kind(),
            values.len()
        ));
    }
    // One more than asked for tells whether there's another page.
    let sql = format!(
        "SELECT {DOCUMENT} AS document, d.id, to_jsonb({order}) AS place FROM _mv.documents d \
         WHERE {} ORDER BY {order} {direction}, d.id {direction} LIMIT {}",
        tests.join(" AND "),
        find.limit + 1
    );
    let mut rows = bind(&sql, &values).fetch_all(&mut *connection).await?;
    let more = rows.len() as i64 > find.limit;
    rows.truncate(find.limit as usize);
    let next = match rows.last() {
        Some(last) if more => {
            let place: Value = last.try_get("place")?;
            let id: String = last.try_get("id")?;
            Some(json!([place, id]).to_string())
        }
        _ => None,
    };
    let documents = rows
        .iter()
        .map(|row| row.try_get("document"))
        .collect::<Result<_, _>>()?;
    Ok((documents, next, owner))
}

/// Of each way of searching, how many are held against the other's.
const MIXED: i64 = 200;

/// The best matches first, each with its `_score`.
async fn search(
    connection: &mut PgConnection,
    collection: &Collection,
    find: &Find,
    filters: &[Filter],
) -> ApiResult<(Vec<String>, Option<String>)> {
    let before = match &find.after {
        Some((at, _)) => at
            .as_u64()
            .ok_or_else(|| bad("after isn't from this search"))?,
        None => 0,
    };
    let mut values = Vec::new();
    let mut tests = vec![format!("d.collection = '{}'", collection.name)];
    for filter in filters {
        tests.push(test(filter, &mut values)?);
    }
    let tests = tests.join(" AND ");
    let most = if find.words.is_some() && find.near.is_some() {
        MIXED
    } else {
        find.limit + before as i64 + 1
    };

    let mut ways = Vec::new();
    if let Some(words) = &find.words {
        if collection.search.text.is_empty() {
            return Err(bad(format!(
                "{0} can't be searched yet. Add .search(\"title\") to {0} with the fields to look in.",
                collection.name
            )));
        }
        let Some(typed) = typed(words) else {
            return Ok((Vec::new(), None));
        };
        values.push(typed);
        let place = values.len();
        let found = collection.search.words_sql()?;
        let exact = format!(
            "SELECT d.id, ts_rank({found}, ${place}::text::tsquery)::float8 AS score \
             FROM _mv.documents d WHERE {tests} AND {found} @@ ${place}::text::tsquery"
        );
        let any: bool = bind_scalar(&format!("SELECT EXISTS ({exact})"), &values)
            .fetch_one(&mut *connection)
            .await?;
        let letters = if any {
            None
        } else {
            extension(connection, "pg_trgm").await?
        };
        let way = match letters {
            // Nothing has those words, so something close to them.
            Some(schema) => {
                values[place - 1] = words.to_lowercase();
                let text = collection.search.letters_sql()?;
                format!(
                    "SELECT d.id, {schema}.word_similarity(${place}::text, {text})::float8 AS score \
                     FROM _mv.documents d \
                     WHERE {tests} AND ${place}::text OPERATOR({schema}.<%) {text}"
                )
            }
            None => exact,
        };
        ways.push(format!("{way} ORDER BY score DESC, d.id LIMIT {most}"));
    }
    if let Some((field, numbers)) = &find.near {
        let Field::Body(path) = field else {
            return Err(bad("near takes a field that holds a vector"));
        };
        let schema = extension(connection, "vector").await?.ok_or_else(|| {
            bad("This database can't compare vectors yet. Deploy a collection with .vector(…) first.")
        })?;
        let (column, kind) = collection.search.vector_sql(&path.join("."), &schema)?;
        values.push(numbers.clone());
        let far = format!(
            "{column} OPERATOR({schema}.<=>) ${}::text::{kind}",
            values.len()
        );
        // In the very words of the index, which is what makes it fast.
        ways.push(format!(
            "SELECT d.id, 1 - ({far}) AS score FROM _mv.documents d \
             WHERE {tests} AND {column} IS NOT NULL ORDER BY {far} LIMIT {most}"
        ));
    }
    let ranked = match &*ways {
        [words, near] => format!(
            "SELECT id, sum(1.0 / (60 + place))::float8 AS score FROM ( \
               SELECT id, row_number() OVER (ORDER BY score DESC, id) AS place FROM ({words}) a \
               UNION ALL \
               SELECT id, row_number() OVER (ORDER BY score DESC, id) FROM ({near}) b \
             ) both_ways GROUP BY id"
        ),
        ways => ways.concat(),
    };
    let sql = format!(
        "SELECT ({} || jsonb_build_object('_score', r.score))::text AS document \
         FROM ({ranked}) r JOIN _mv.documents d ON d.collection = '{}' AND d.id = r.id \
         ORDER BY r.score DESC, r.id OFFSET {before} LIMIT {}",
        DOCUMENT.trim_end_matches("::text"),
        collection.name,
        find.limit + 1
    );
    let rows = bind(&sql, &values).fetch_all(&mut *connection).await?;
    let mut documents = rows
        .iter()
        .map(|row| row.try_get("document"))
        .collect::<Result<Vec<String>, _>>()?;
    let more = documents.len() as i64 > find.limit;
    documents.truncate(find.limit as usize);
    let next = more.then(|| json!([before + find.limit as u64, ""]).to_string());
    Ok((documents, next))
}

pub async fn find(caller: &Caller, find: &Find) -> ApiResult<(Vec<String>, Option<String>)> {
    let mut connection = caller.connect().await?;
    let (documents, next, _) = find_with_rule(caller, &mut connection, find).await?;
    Ok((documents, next))
}

pub fn no_document(collection: &str, id: &str) -> ApiError {
    ApiError::NotFound(format!("There's no document {id} in {collection}."))
}

impl Find {
    /// The one document with this id.
    pub fn one(collection: &str, id: &str) -> ApiResult<Self> {
        let mut one = Self::parse(collection, "")?;
        one.filters.push(Filter {
            field: Field::Id,
            operator: "eq".into(),
            value: json!(id),
        });
        Ok(one)
    }
}

pub async fn get(caller: &Caller, collection: &str, id: &str) -> ApiResult<String> {
    find(caller, &Find::one(collection, id)?)
        .await?
        .0
        .pop()
        .ok_or_else(|| no_document(collection, id))
}

/// Changes to a document that already has a value there.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Changes {
    set: Map<String, Value>,
    increment: Map<String, Value>,
    push: Map<String, Value>,
    remove: Vec<String>,
}

impl Changes {
    fn apply(&self, body: &mut Value) -> ApiResult<()> {
        for (name, value) in &self.set {
            *place(body, name)? = value.clone();
        }
        for (name, by) in &self.increment {
            let place = place(body, name)?;
            *place =
                add(place, by).ok_or_else(|| bad(format!("{name} isn't a number to add to")))?;
        }
        for (name, value) in &self.push {
            match place(body, name)? {
                Value::Array(list) => list.push(value.clone()),
                empty @ Value::Null => *empty = json!([value]),
                _ => return Err(bad(format!("{name} isn't a list to add to"))),
            }
        }
        for name in &self.remove {
            let mut parts = path(name)?;
            let last = parts.pop().unwrap_or_default();
            let inside = parts
                .iter()
                .try_fold(&mut *body, |value, part| value.get_mut(part));
            if let Some(Value::Object(fields)) = inside {
                fields.remove(&last);
            }
        }
        Ok(())
    }
}

/// Where a field is, making the objects it's inside when they're missing.
fn place<'v>(body: &'v mut Value, name: &str) -> ApiResult<&'v mut Value> {
    let mut at = body;
    for part in path(name)? {
        if at.is_null() {
            *at = json!({});
        }
        at = at
            .as_object_mut()
            .ok_or_else(|| bad(format!("{name} is inside something that isn't an object")))?
            .entry(part)
            .or_insert(Value::Null);
    }
    Ok(at)
}

fn add(now: &Value, by: &Value) -> Option<Value> {
    let now = if now.is_null() { &json!(0) } else { now };
    if let (Some(a), Some(b)) = (now.as_i64(), by.as_i64())
        && let Some(sum) = a.checked_add(b)
    {
        return Some(json!(sum));
    }
    let sum = now.as_f64()? + by.as_f64()?;
    sum.is_finite().then(|| json!(sum))
}

enum Change {
    Create(Value),
    Set(Value),
    Update(Changes),
    Delete,
}

pub struct Write {
    collection: String,
    id: Option<String>,
    /// Only if it's still at this version.
    version: Option<i64>,
    change: Change,
}

/// One of several, as it's written in a request.
#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "lowercase", deny_unknown_fields)]
enum Asked {
    Create {
        collection: String,
        data: Value,
    },
    Set {
        collection: String,
        id: String,
        data: Value,
        version: Option<i64>,
    },
    Update {
        collection: String,
        id: String,
        data: Value,
        version: Option<i64>,
    },
    Delete {
        collection: String,
        id: String,
        version: Option<i64>,
    },
}

impl Write {
    /// The document may bring an `_id` of its own.
    pub fn create(collection: String, mut data: Value) -> ApiResult<Self> {
        let id = match data.as_object_mut().and_then(|fields| fields.remove("_id")) {
            Some(Value::String(id)) => {
                check_id(&id)?;
                Some(id)
            }
            Some(_) => return Err(bad("_id has to be text")),
            None => None,
        };
        let change = Change::Create(data);
        Ok(Self {
            collection,
            id,
            version: None,
            change,
        })
    }

    pub fn set(
        collection: String,
        id: String,
        data: Value,
        version: Option<i64>,
    ) -> ApiResult<Self> {
        check_id(&id)?;
        let change = Change::Set(data);
        Ok(Self {
            collection,
            id: Some(id),
            version,
            change,
        })
    }

    pub fn update(
        collection: String,
        id: String,
        data: Value,
        version: Option<i64>,
    ) -> ApiResult<Self> {
        let changes = serde_json::from_value(data)
            .map_err(|_| bad("Send the changes under set, increment, push and remove"))?;
        let change = Change::Update(changes);
        Ok(Self {
            collection,
            id: Some(id),
            version,
            change,
        })
    }

    pub fn delete(collection: String, id: String, version: Option<i64>) -> Self {
        Self {
            collection,
            id: Some(id),
            version,
            change: Change::Delete,
        }
    }

    pub fn many(body: Value) -> ApiResult<Vec<Self>> {
        let asked: Vec<Asked> = serde_json::from_value(body)
            .map_err(|error| bad(format!("Send a list of changes: {error}")))?;
        if asked.is_empty() || asked.len() > MOST_WRITES {
            return Err(bad(format!("Send between 1 and {MOST_WRITES} changes")));
        }
        asked
            .into_iter()
            .map(|one| match one {
                Asked::Create { collection, data } => Self::create(collection, data),
                Asked::Set {
                    collection,
                    id,
                    data,
                    version,
                } => Self::set(collection, id, data, version),
                Asked::Update {
                    collection,
                    id,
                    data,
                    version,
                } => Self::update(collection, id, data, version),
                Asked::Delete {
                    collection,
                    id,
                    version,
                } => Ok(Self::delete(collection, id, version)),
            })
            .collect()
    }

    pub async fn run(&self, caller: &Caller, connection: &mut PgConnection) -> ApiResult<String> {
        let collection = Collection::load(connection, &self.collection).await?;
        let rules = &collection.rules;
        if let Change::Create(body) = &self.change {
            check(&rules.insert, caller, body)?;
            collection.validate(body)?;
            return self.insert(connection, body).await;
        }
        let id = self.id.as_deref().unwrap_or_default();
        // Held until the end, so whatever we work out from it is still true.
        let found = sqlx::query(
            "SELECT body, version FROM _mv.documents WHERE collection = $1 AND id = $2 FOR UPDATE",
        )
        .bind(&self.collection)
        .bind(id)
        .fetch_optional(&mut *connection)
        .await?;
        let Some(found) = found else {
            return match &self.change {
                Change::Set(body) if self.version.is_none() => {
                    check(&rules.insert, caller, body)?;
                    collection.validate(body)?;
                    // Made by somebody else since we looked: look again.
                    self.insert(connection, body)
                        .await
                        .map_err(|error| match error {
                            ApiError::Conflict(_) => ApiError::Again,
                            other => other,
                        })
                }
                _ => {
                    allowed(&rules.select, caller)?;
                    Err(no_document(&self.collection, id))
                }
            };
        };
        let before: Value = found.try_get("body")?;
        let version: i64 = found.try_get("version")?;
        let rule = match self.change {
            Change::Delete => &rules.delete,
            _ => &rules.update,
        };
        if let Err(refused) = check(rule, caller, &before) {
            // Not theirs to see is the same as not there.
            return Err(match check(&rules.select, caller, &before) {
                Ok(()) => refused,
                Err(_) => no_document(&self.collection, id),
            });
        }
        if self.version.is_some_and(|wanted| wanted != version) {
            return Err(ApiError::Conflict(format!(
                "{id} has changed since: it's at version {version} now."
            )));
        }
        let after = match &self.change {
            Change::Set(body) => body.clone(),
            Change::Update(changes) => {
                let mut body = before;
                changes.apply(&mut body)?;
                body
            }
            _ => {
                sqlx::query("DELETE FROM _mv.documents WHERE collection = $1 AND id = $2")
                    .bind(&self.collection)
                    .bind(id)
                    .execute(connection)
                    .await?;
                return Ok("null".into());
            }
        };
        check(rule, caller, &after)?;
        collection.validate(&after)?;
        let sql = format!(
            "UPDATE _mv.documents d SET body = $3::text::jsonb \
             WHERE d.collection = $1 AND d.id = $2 RETURNING {DOCUMENT}"
        );
        let values = [self.collection.clone(), id.to_string(), after.to_string()];
        Ok(bind_scalar(&sql, &values).fetch_one(connection).await?)
    }

    async fn insert(&self, connection: &mut PgConnection, body: &Value) -> ApiResult<String> {
        let sql = format!(
            "INSERT INTO _mv.documents AS d (collection, id, body) VALUES ($1, \
             COALESCE(NULLIF($2, ''), replace(gen_random_uuid()::text, '-', '')), $3::text::jsonb) \
             RETURNING {DOCUMENT}"
        );
        let id = self.id.clone().unwrap_or_default();
        let values = [self.collection.clone(), id.clone(), body.to_string()];
        bind_scalar(&sql, &values)
            .fetch_one(connection)
            .await
            .map_err(|error| match ApiError::from(error) {
                ApiError::Conflict(_) => ApiError::Conflict(format!(
                    "There's already a document {id} in {}.",
                    self.collection
                )),
                other => other,
            })
    }
}

/// Every change, or none of them. Tried again when it lost to somebody
/// else's change at the same moment.
pub async fn write(caller: &Caller, writes: Vec<Write>) -> ApiResult<Vec<String>> {
    let mut connection = caller.connect().await?;
    for attempt in 1.. {
        match write_once(caller, &mut connection, &writes).await {
            Err(ApiError::Again) if attempt < TRIES => {}
            done => return done,
        }
    }
    Err(ApiError::Again)
}

async fn write_once(
    caller: &Caller,
    connection: &mut PgConnection,
    writes: &[Write],
) -> ApiResult<Vec<String>> {
    use sqlx::Connection;
    let mut transaction = connection.begin().await?;
    let mut answers = Vec::with_capacity(writes.len());
    for write in writes {
        answers.push(write.run(caller, &mut transaction).await?);
    }
    transaction.commit().await?;
    Ok(answers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_in_place() {
        let mut body = json!({ "n": 1, "tags": ["a"], "deep": { "x": 1, "y": 2 } });
        let changes: Changes = serde_json::from_value(json!({
            "set": { "title": "hi", "deep.z.w": true },
            "increment": { "n": 2, "fresh": 1.5 },
            "push": { "tags": "b", "list": 1 },
            "remove": ["deep.x", "nothing.here"],
        }))
        .unwrap();
        changes.apply(&mut body).unwrap();
        assert_eq!(
            body,
            json!({
                "n": 3, "fresh": 1.5, "title": "hi", "tags": ["a", "b"], "list": [1],
                "deep": { "y": 2, "z": { "w": true } },
            })
        );
        let wrong: Changes =
            serde_json::from_value(json!({ "increment": { "title": 1 } })).unwrap();
        assert!(wrong.apply(&mut body).is_err());
    }

    #[test]
    fn only_plain_names() {
        for name in ["a", "a.b", "a1.b_c"] {
            assert!(Field::parse(name).is_ok(), "{name}");
        }
        for name in ["", "_mine", "a..b", "a'b", "a}b", "a,b", "a.b.c.d.e.f", "é"] {
            assert!(Field::parse(name).is_err(), "{name}");
        }
        for name in ["", "1a", "a b", "a'", "~batch"] {
            assert!(check_collection(name).is_err(), "{name}");
        }
    }

    #[test]
    fn a_rule_we_dont_know_is_closed() {
        let rules: Rules =
            serde_json::from_value(json!({ "select": { "who": "friends" } })).unwrap();
        assert_eq!(rules.select, Rule::Unknown);
        assert_eq!(rules.insert, Rule::Nobody);
    }
}
