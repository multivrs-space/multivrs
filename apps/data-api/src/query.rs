//! Turns a request into SQL. Every name in it is checked against the table
//! itself and every value is sent apart from the SQL.

use std::collections::BTreeSet;
use std::fmt::Write;

use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::{PgConnection, Row};

use crate::access::Caller;
use crate::documents::typed;
use crate::error::{ApiError, ApiResult};

pub const MOST_ROWS: i64 = 1000;

struct Column {
    name: String,
    kind: String,
    generated: bool,
    /// Two texts are equal only when they're the same, letter for letter.
    exact: bool,
}

pub struct Table {
    name: String,
    /// What it's called inside the statement.
    alias: String,
    columns: Vec<Column>,
    /// Rows of other tables that go with each of these.
    related: Vec<Related>,
    /// Whether its access rules are on.
    guarded: bool,
}

struct Related {
    table: Table,
    params: Params,
    /// What a row has it as.
    called: String,
    many: bool,
    /// Columns that hold the same: theirs, then ours.
    joined: Vec<(String, String)>,
}

/// Tables in one question, the first included.
const MOST_TABLES: usize = 10;
/// How far one table can be from the first.
const MOST_DEPTH: usize = 4;

/// Another table to read along, by the foreign key between the two.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct With {
    table: String,
    /// The table's own name when left out.
    called: Option<String>,
    /// The column with the foreign key, where there are several.
    by: Option<String>,
    /// For a table that points at itself: the ones that point here.
    #[serde(default)]
    many: bool,
    /// Which of them, as another question.
    #[serde(default)]
    query: String,
}

/// Numbers about the rows instead of the rows.
#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Totals {
    by: Vec<String>,
    count: bool,
    sum: Vec<String>,
    average: Vec<String>,
    least: Vec<String>,
    most: Vec<String>,
}

/// What to read, or which rows to change.
#[derive(Clone, Default)]
pub struct Params {
    pub select: Vec<String>,
    pub with: Vec<With>,
    /// Lists of filters of which one is enough.
    pub any: Vec<Vec<String>>,
    /// Words, and the columns to look for them in.
    pub search: Option<(String, Vec<String>)>,
    /// A column of vectors, and one to be close to.
    pub near: Option<(String, Vec<f32>)>,
    pub totals: Option<Totals>,
    /// `column.operator.value`
    pub filters: Vec<String>,
    /// `column.asc` or `column.desc`
    pub order: Vec<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub count: bool,
    /// Columns that tell whether a row is already there.
    pub on_conflict: Vec<String>,
}

impl Params {
    fn has_filter(&self) -> bool {
        !self.filters.is_empty() || !self.any.is_empty() || self.search.is_some()
    }

    pub fn parse(query: &str) -> ApiResult<Self> {
        let mut params = Self::default();
        let list = |value: &str| value.split(',').map(|one| one.trim().to_string()).collect();
        let number = |name: &str, value: &str| {
            value
                .parse::<i64>()
                .map_err(|_| bad(format!("{name} takes a number")))
        };
        for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match &*name {
                "select" => params.select = list(&value),
                "filter" => params.filters.push(value.into_owned()),
                "any" => params.any.push(json(&name, &value)?),
                "with" => params.with.extend(json::<Vec<With>>(&name, &value)?),
                "search" => params.search = Some(json(&name, &value)?),
                "near" => params.near = Some(json(&name, &value)?),
                "totals" => params.totals = Some(json(&name, &value)?),
                "order" => params.order = list(&value),
                "limit" => params.limit = Some(number("limit", &value)?),
                "offset" => params.offset = Some(number("offset", &value)?),
                "count" => params.count = value == "true",
                "on_conflict" => params.on_conflict = list(&value),
                _ => return Err(bad(format!("There's no option called {name}"))),
            }
        }
        Ok(params)
    }
}

fn json<T: serde::de::DeserializeOwned>(name: &str, value: &str) -> ApiResult<T> {
    serde_json::from_str(value).map_err(|error| bad(format!("{name} isn't right: {error}")))
}

/// A column that has to hold this, as Postgres writes it.
#[derive(Clone, Debug)]
pub struct Exact {
    pub column: String,
    pub value: String,
}

pub struct Statement {
    pub sql: String,
    pub values: Vec<String>,
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest(message.into())
}

impl Table {
    /// Read fresh for every request, so a rule or column changed a moment
    /// ago already counts.
    async fn load(connection: &mut PgConnection, name: &str) -> ApiResult<Option<Self>> {
        let rows = sqlx::query(
            "SELECT c.relrowsecurity AS guarded, a.attname::text AS name, \
                    format_type(a.atttypid, -1) AS kind, a.attgenerated <> '' AS generated, \
                    coalesce((SELECT collisdeterministic FROM pg_collation \
                               WHERE oid = a.attcollation), true) AS exact \
             FROM pg_class c \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped \
             WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r', 'p') \
             ORDER BY a.attnum",
        )
        .bind(name)
        .fetch_all(connection)
        .await?;
        let Some(first) = rows.first() else {
            return Ok(None);
        };
        Ok(Some(Self {
            name: name.to_string(),
            alias: "t".into(),
            related: Vec::new(),
            guarded: first.try_get("guarded")?,
            columns: rows
                .iter()
                .map(|row| {
                    Ok(Column {
                        name: row.try_get("name")?,
                        kind: row.try_get("kind")?,
                        generated: row.try_get("generated")?,
                        exact: row.try_get("exact")?,
                    })
                })
                .collect::<Result<_, sqlx::Error>>()?,
        }))
    }

    /// The table, if this caller may reach it at all.
    pub async fn load_open(
        connection: &mut PgConnection,
        name: &str,
        caller: &Caller,
    ) -> ApiResult<Self> {
        Self::load(connection, name)
            .await?
            .filter(|table| table.guarded || caller.is_owner())
            .ok_or_else(|| {
                ApiError::NotFound(format!(
                    "There's no table called {name} that the API may reach."
                ))
            })
    }

    /// The table with everything the question reads along with it.
    pub async fn load_with(
        connection: &mut PgConnection,
        name: &str,
        params: &Params,
        caller: &Caller,
    ) -> ApiResult<Self> {
        let mut table = Self::load_open(connection, name, caller).await?;
        let mut count = 1;
        table
            .relate(connection, &params.with, caller, &mut count, 1)
            .await?;
        Ok(table)
    }

    async fn relate(
        &mut self,
        connection: &mut PgConnection,
        with: &[With],
        caller: &Caller,
        count: &mut usize,
        depth: usize,
    ) -> ApiResult<()> {
        for one in with {
            if *count >= MOST_TABLES || depth > MOST_DEPTH {
                return Err(bad(format!(
                    "Read at most {MOST_TABLES} tables together, {MOST_DEPTH} deep"
                )));
            }
            let params = Params::parse(&one.query)?;
            if params.totals.is_some() || params.near.is_some() {
                return Err(bad("Totals and near are for the first table only"));
            }
            let mut table = Self::load_open(connection, &one.table, caller).await?;
            table.alias = format!("t{count}");
            *count += 1;
            let (many, joined) = self.joined(connection, one).await?;
            Box::pin(table.relate(connection, &params.with, caller, count, depth + 1)).await?;
            let called = one.called.clone().unwrap_or_else(|| one.table.clone());
            if self.columns.iter().any(|column| column.name == called)
                || self.related.iter().any(|other| other.called == called)
            {
                return Err(bad(format!(
                    "{} already has {called}. Give this one another name with as.",
                    self.name
                )));
            }
            self.related.push(Related {
                table,
                params,
                called,
                many,
                joined,
            });
        }
        Ok(())
    }

    /// How another table's rows go with ours: whether there can be many, and
    /// which columns match.
    async fn joined(
        &self,
        connection: &mut PgConnection,
        with: &With,
    ) -> ApiResult<(bool, Vec<(String, String)>)> {
        let keys: Vec<(bool, Vec<String>, Vec<String>)> = sqlx::query_as(
            "WITH k AS (SELECT conrelid::regclass::oid AS has, confrelid::regclass::oid AS gives, \
                    ARRAY(SELECT a.attname::text FROM unnest(conkey) WITH ORDINALITY u(n, i) \
                          JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = u.n ORDER BY i) AS keys, \
                    ARRAY(SELECT a.attname::text FROM unnest(confkey) WITH ORDINALITY u(n, i) \
                          JOIN pg_attribute a ON a.attrelid = confrelid AND a.attnum = u.n ORDER BY i) AS ids \
                 FROM pg_constraint WHERE contype = 'f' AND conparentid = 0), \
               o AS (SELECT format('public.%I', $1::text)::regclass::oid AS ours, \
                            format('public.%I', $2::text)::regclass::oid AS theirs) \
             SELECT false AS many, ids AS theirs, keys AS ours FROM k, o WHERE has = ours AND gives = theirs \
             UNION ALL \
             SELECT true, keys, ids FROM k, o WHERE has = theirs AND gives = ours",
        )
        .bind(&self.name)
        .bind(&with.table)
        .fetch_all(connection)
        .await?;
        let itself = self.name == with.table;
        let mut fitting: Vec<_> = keys
            .into_iter()
            .filter(|(many, theirs, ours)| {
                let key = if *many { theirs } else { ours };
                (!itself || *many == with.many)
                    && with.by.as_ref().is_none_or(|by| key.contains(by))
            })
            .collect();
        match (fitting.pop(), fitting.is_empty()) {
            (Some((many, theirs, ours)), true) => {
                Ok((many, theirs.into_iter().zip(ours).collect()))
            }
            (Some(_), false) => Err(bad(format!(
                "{} and {} are joined in more than one way. Say by which column.",
                self.name, with.table
            ))),
            (None, _) => Err(bad(format!(
                "There's no foreign key between {} and {}",
                self.name, with.table
            ))),
        }
    }

    /// What the answer was made from besides this table.
    pub fn also_read(&self) -> Vec<String> {
        self.related
            .iter()
            .flat_map(|one| {
                let mut names = one.table.also_read();
                names.push(one.table.name.clone());
                names
            })
            .collect()
    }

    fn column(&self, name: &str) -> ApiResult<&Column> {
        self.columns
            .iter()
            .find(|column| column.name == name)
            .ok_or_else(|| bad(format!("{} has no column called {name}", self.name)))
    }

    /// The filters that ask for one exact value, of a kind whose text we can
    /// compare ourselves. A row that fails one can't be in the answer.
    pub fn exact_filters(&self, params: &Params) -> Vec<Exact> {
        let exact = |filter: &String| {
            let mut parts = filter.splitn(3, '.');
            let column = self.column(parts.next()?).ok()?;
            let ("eq", value) = (parts.next()?, parts.next()?) else {
                return None;
            };
            let value = match column.kind.as_str() {
                "text" | "character varying" if column.exact => value.to_string(),
                "smallint" | "integer" | "bigint" => value.trim().parse::<i64>().ok()?.to_string(),
                "uuid" if value.len() == 36 => value.to_ascii_lowercase(),
                _ => return None,
            };
            Some(Exact {
                column: column.name.clone(),
                value,
            })
        };
        params.filters.iter().filter_map(exact).collect()
    }

    fn full_name(&self) -> String {
        format!("public.{}", quote(&self.name))
    }

    fn selected(&self, params: &Params) -> ApiResult<String> {
        if params.select.is_empty() || params.select == ["*"] {
            return Ok(format!("{}.*", self.alias));
        }
        let columns: ApiResult<Vec<String>> =
            params.select.iter().map(|name| self.own(name)).collect();
        Ok(columns?.join(", "))
    }

    fn own(&self, name: &str) -> ApiResult<String> {
        Ok(format!(
            "{}.{}",
            self.alias,
            quote(&self.column(name)?.name)
        ))
    }

    /// The rows the filters leave, as ` WHERE …`, or nothing without any.
    fn filtered(&self, params: &Params, values: &mut Vec<String>) -> ApiResult<String> {
        let mut tests = Vec::new();
        for filter in &params.filters {
            tests.push(self.test(filter, values)?);
        }
        for some in &params.any {
            let some: ApiResult<Vec<String>> =
                some.iter().map(|one| self.test(one, values)).collect();
            let some = some?;
            if some.is_empty() {
                return Err(bad("Give at least one filter of which any is enough"));
            }
            tests.push(format!("({})", some.join(" OR ")));
        }
        if let Some((words, columns)) = &params.search {
            tests.push(match typed(words) {
                Some(words) => {
                    values.push(words);
                    format!(
                        "{} @@ ${}::text::tsquery",
                        self.words(columns)?,
                        values.len()
                    )
                }
                None => "false".into(),
            });
        }
        if tests.is_empty() {
            return Ok(String::new());
        }
        Ok(format!(" WHERE {}", tests.join(" AND ")))
    }

    /// The words in these columns, as an index on them would have it.
    fn words(&self, columns: &[String]) -> ApiResult<String> {
        if columns.is_empty() {
            return Err(bad("Say which columns to search in"));
        }
        let texts: ApiResult<Vec<String>> = columns
            .iter()
            .map(|name| Ok(format!("coalesce({}::text, '')", self.own(name)?)))
            .collect();
        Ok(format!(
            "to_tsvector('simple'::regconfig, {})",
            texts?.join(" || ' ' || ")
        ))
    }

    fn test(&self, filter: &str, values: &mut Vec<String>) -> ApiResult<String> {
        let mut parts = filter.splitn(3, '.');
        let (Some(name), Some(operator), value) =
            (parts.next(), parts.next(), parts.next().unwrap_or(""))
        else {
            return Err(bad("Write a filter as column.operator.value"));
        };
        let column = self.column(name)?;
        let left = self.own(name)?;
        let kind = &column.kind;
        let next = values.len() + 1;
        let mut bound = |sql: String| {
            values.push(value.to_string());
            sql
        };
        Ok(match operator {
            "eq" => bound(format!("{left} = ${next}::text::{kind}")),
            "neq" => bound(format!("{left} <> ${next}::text::{kind}")),
            "gt" => bound(format!("{left} > ${next}::text::{kind}")),
            "gte" => bound(format!("{left} >= ${next}::text::{kind}")),
            "lt" => bound(format!("{left} < ${next}::text::{kind}")),
            "lte" => bound(format!("{left} <= ${next}::text::{kind}")),
            "like" => bound(format!("{left}::text LIKE ${next}::text")),
            "ilike" => bound(format!("{left}::text ILIKE ${next}::text")),
            "in" => {
                if !matches!(serde_json::from_str(value), Ok(Value::Array(_))) {
                    return Err(bad("Write the values of in as a JSON list"));
                }
                bound(format!(
                    "{left} = ANY (ARRAY(SELECT jsonb_array_elements_text(${next}::text::jsonb))::{kind}[])"
                ))
            }
            "is" => match value {
                "null" => format!("{left} IS NULL"),
                "not_null" => format!("{left} IS NOT NULL"),
                "true" => format!("{left} IS TRUE"),
                "false" => format!("{left} IS FALSE"),
                _ => return Err(bad("is takes null, not_null, true or false")),
            },
            _ => return Err(bad(format!("There's no filter called {operator}"))),
        })
    }

    /// Every row that answers, as one JSON list.
    pub fn select(&self, params: &Params) -> ApiResult<Statement> {
        let Statement { sql, values } = self.rows(params)?;
        Ok(Statement {
            sql: format!("SELECT coalesce(json_agg(r), '[]')::text FROM ({sql}) r"),
            values,
        })
    }

    /// The same, each row on its own.
    pub fn select_each(&self, params: &Params) -> ApiResult<Statement> {
        let Statement { sql, values } = self.rows(params)?;
        Ok(Statement {
            sql: format!("SELECT row_to_json(r)::text FROM ({sql}) r"),
            values,
        })
    }

    fn rows(&self, params: &Params) -> ApiResult<Statement> {
        let mut values = Vec::new();
        let sql = self.asking(params, &[], &mut values)?;
        Ok(Statement { sql, values })
    }

    /// The question on its own, or with the columns that tie it to the row
    /// it goes with.
    fn asking(
        &self,
        params: &Params,
        tied: &[String],
        values: &mut Vec<String>,
    ) -> ApiResult<String> {
        if let Some(totals) = &params.totals {
            return self.totals(params, totals, values);
        }
        let mut selected = self.selected(params)?;
        for one in &self.related {
            let ties: ApiResult<Vec<String>> = one
                .joined
                .iter()
                .map(|(theirs, ours)| {
                    Ok(format!("{} = {}", one.table.own(theirs)?, self.own(ours)?))
                })
                .collect();
            let inside = one.table.asking(&one.params, &ties?, values)?;
            let gathered = if one.many {
                "coalesce(json_agg(r), '[]')"
            } else {
                "row_to_json(r)"
            };
            let _ = write!(
                selected,
                ", (SELECT {gathered} FROM ({inside}) r) AS {}",
                quote(&one.called)
            );
        }
        let mut sql = format!(
            "SELECT {selected} FROM {} AS {}{}",
            self.full_name(),
            self.alias,
            self.filtered(params, values)?
        );
        for tie in tied {
            let joint = if !params.has_filter() && tie == &tied[0] {
                "WHERE"
            } else {
                "AND"
            };
            let _ = write!(sql, " {joint} {tie}");
        }
        let order: ApiResult<Vec<String>> = params
            .order
            .iter()
            .map(|entry| {
                let (name, direction) = match entry.rsplit_once('.') {
                    Some((name, "asc")) => (name, "ASC"),
                    Some((name, "desc")) => (name, "DESC NULLS LAST"),
                    _ => (entry.as_str(), "ASC"),
                };
                Ok(format!("{} {direction}", self.own(name)?))
            })
            .collect();
        let mut order = order?;
        if let Some((name, vector)) = &params.near {
            let column = self.column(name)?;
            if !column.kind.ends_with("vector") && !column.kind.ends_with("halfvec") {
                return Err(bad(format!("{name} doesn't hold vectors")));
            }
            values.push(serde_json::to_string(vector).unwrap_or_default());
            // The operator sits beside the type, found as the type was.
            let operator = match column.kind.rsplit_once('.') {
                Some((schema, _)) => format!("OPERATOR({schema}.<=>)"),
                None => "<=>".into(),
            };
            order.push(format!(
                "{} {operator} ${}::text::{}",
                self.own(name)?,
                values.len(),
                column.kind
            ));
        } else if let (true, Some((words, columns))) = (order.is_empty(), &params.search)
            && let Some(words) = typed(words)
        {
            values.push(words);
            order.push(format!(
                "ts_rank({}, ${}::text::tsquery) DESC",
                self.words(columns)?,
                values.len()
            ));
        }
        if !order.is_empty() {
            let _ = write!(sql, " ORDER BY {}", order.join(", "));
        }
        let limit = params.limit.unwrap_or(MOST_ROWS).clamp(0, MOST_ROWS);
        let offset = params.offset.unwrap_or(0).max(0);
        let _ = write!(sql, " LIMIT {limit} OFFSET {offset}");
        Ok(sql)
    }

    /// One row for each different `by`, or one for everything.
    fn totals(
        &self,
        params: &Params,
        totals: &Totals,
        values: &mut Vec<String>,
    ) -> ApiResult<String> {
        let by: ApiResult<Vec<String>> = totals.by.iter().map(|name| self.own(name)).collect();
        let by = by?;
        let mut selected = by.clone();
        if totals.count {
            selected.push("count(*) AS count".into());
        }
        for (called, function, columns) in [
            ("sum", "sum", &totals.sum),
            ("average", "avg", &totals.average),
            ("least", "min", &totals.least),
            ("most", "max", &totals.most),
        ] {
            if columns.is_empty() {
                continue;
            }
            let each: ApiResult<Vec<String>> = columns
                .iter()
                .map(|name| {
                    let text = name.replace('\'', "''");
                    Ok(format!("'{text}', {function}({})", self.own(name)?))
                })
                .collect();
            selected.push(format!(
                "json_build_object({}) AS {called}",
                each?.join(", ")
            ));
        }
        if selected.len() == by.len() {
            return Err(bad(
                "Say what to work out: count, sum, average, least or most",
            ));
        }
        let mut sql = format!(
            "SELECT {} FROM {} AS {}{}",
            selected.join(", "),
            self.full_name(),
            self.alias,
            self.filtered(params, values)?
        );
        if !by.is_empty() {
            let _ = write!(sql, " GROUP BY {0} ORDER BY {0}", by.join(", "));
        }
        let _ = write!(sql, " LIMIT {MOST_ROWS}");
        Ok(sql)
    }

    pub fn count(&self, params: &Params) -> ApiResult<Statement> {
        let mut values = Vec::new();
        let filtered = self.filtered(params, &mut values)?;
        Ok(Statement {
            sql: format!("SELECT count(*) FROM {} AS t{filtered}", self.full_name()),
            values,
        })
    }

    /// The columns a row gives, each one we know and may write.
    fn written(&self, row: &Map<String, Value>) -> ApiResult<BTreeSet<String>> {
        row.keys()
            .map(|name| {
                let column = self.column(name)?;
                if column.generated {
                    return Err(bad(format!("{name} is worked out by the database")));
                }
                Ok(column.name.clone())
            })
            .collect()
    }

    /// The change on its own, or with the rows it made when asked for them.
    fn returning(&self, sql: String, params: &Params) -> ApiResult<String> {
        if params.select.is_empty() {
            return Ok(sql);
        }
        Ok(format!(
            "WITH r AS ({sql} RETURNING {}) SELECT coalesce(json_agg(r), '[]')::text FROM r",
            self.selected(params)?
        ))
    }

    pub fn insert(&self, body: &Value, params: &Params) -> ApiResult<Statement> {
        let rows: Vec<&Value> = match body {
            Value::Array(rows) => rows.iter().collect(),
            one => vec![one],
        };
        if rows.is_empty() || rows.len() as i64 > MOST_ROWS {
            return Err(bad(format!("Send between 1 and {MOST_ROWS} rows")));
        }
        let mut columns: Option<BTreeSet<String>> = None;
        for row in &rows {
            let row = row
                .as_object()
                .ok_or_else(|| bad("Send each row as an object"))?;
            let these = self.written(row)?;
            if columns.get_or_insert_with(|| these.clone()) != &these {
                return Err(bad("Give every row the same columns"));
            }
        }
        let columns: Vec<String> = columns
            .unwrap_or_default()
            .iter()
            .map(|name| quote(name))
            .collect();
        let table = self.full_name();
        if columns.is_empty() {
            if rows.len() > 1 {
                return Err(bad("Give each row at least one column"));
            }
            let sql = format!("INSERT INTO {table} AS t DEFAULT VALUES");
            return Ok(Statement {
                sql: self.returning(sql, params)?,
                values: Vec::new(),
            });
        }
        let list = columns.join(", ");
        let mut sql = format!(
            "INSERT INTO {table} AS t ({list}) SELECT {list} \
             FROM jsonb_populate_recordset(NULL::{table}, $1::text::jsonb)"
        );
        if !params.on_conflict.is_empty() {
            let keys: ApiResult<Vec<String>> = params
                .on_conflict
                .iter()
                .map(|name| Ok(quote(&self.column(name)?.name)))
                .collect();
            let keys = keys?;
            let changes: Vec<String> = columns
                .iter()
                .filter(|column| !keys.contains(column))
                .map(|column| format!("{column} = excluded.{column}"))
                .collect();
            let _ = write!(sql, " ON CONFLICT ({})", keys.join(", "));
            if changes.is_empty() {
                sql.push_str(" DO NOTHING");
            } else {
                let _ = write!(sql, " DO UPDATE SET {}", changes.join(", "));
            }
        }
        Ok(Statement {
            sql: self.returning(sql, params)?,
            values: vec![Value::from_iter(rows.into_iter().cloned()).to_string()],
        })
    }

    pub fn update(&self, body: &Value, params: &Params) -> ApiResult<Statement> {
        let changes = body
            .as_object()
            .ok_or_else(|| bad("Send the changes as an object"))?;
        let columns = self.written(changes)?;
        if columns.is_empty() {
            return Err(bad("Give at least one column to change"));
        }
        self.require_filter(params)?;
        let mut values = vec![body.to_string()];
        let filtered = self.filtered(params, &mut values)?;
        let table = self.full_name();
        let set: Vec<String> = columns
            .iter()
            .map(|name| format!("{0} = v.{0}", quote(name)))
            .collect();
        let sql = format!(
            "UPDATE {table} AS t SET {} \
             FROM jsonb_populate_record(NULL::{table}, $1::text::jsonb) AS v{filtered}",
            set.join(", ")
        );
        Ok(Statement {
            sql: self.returning(sql, params)?,
            values,
        })
    }

    pub fn delete(&self, params: &Params) -> ApiResult<Statement> {
        self.require_filter(params)?;
        let mut values = Vec::new();
        let filtered = self.filtered(params, &mut values)?;
        let sql = format!("DELETE FROM {} AS t{filtered}", self.full_name());
        Ok(Statement {
            sql: self.returning(sql, params)?,
            values,
        })
    }

    /// A filter forgotten by mistake must not reach every row.
    fn require_filter(&self, params: &Params) -> ApiResult<()> {
        if !params.has_filter() {
            return Err(bad("Say which rows with a filter"));
        }
        Ok(())
    }
}
