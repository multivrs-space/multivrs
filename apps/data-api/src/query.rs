//! Turns a request into SQL. Every name in it is checked against the table
//! itself and every value is sent apart from the SQL.

use std::collections::BTreeSet;
use std::fmt::Write;

use serde_json::{Map, Value};
use sqlx::{PgConnection, Row};

use crate::access::Caller;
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
    columns: Vec<Column>,
    /// Whether its access rules are on.
    guarded: bool,
}

/// What to read, or which rows to change.
#[derive(Default)]
pub struct Params {
    pub select: Vec<String>,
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
            return Ok("t.*".into());
        }
        let columns: ApiResult<Vec<String>> = params
            .select
            .iter()
            .map(|name| Ok(format!("t.{}", quote(&self.column(name)?.name))))
            .collect();
        Ok(columns?.join(", "))
    }

    /// The rows the filters leave, as ` WHERE …`, or nothing without any.
    fn filtered(&self, params: &Params, values: &mut Vec<String>) -> ApiResult<String> {
        let mut sql = String::new();
        for filter in &params.filters {
            let mut parts = filter.splitn(3, '.');
            let (Some(name), Some(operator), value) =
                (parts.next(), parts.next(), parts.next().unwrap_or(""))
            else {
                return Err(bad("Write a filter as column.operator.value"));
            };
            let column = self.column(name)?;
            let left = format!("t.{}", quote(&column.name));
            let kind = &column.kind;
            let next = values.len() + 1;
            let mut bound = |sql: String| {
                values.push(value.to_string());
                sql
            };
            let test = match operator {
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
            };
            let joint = if sql.is_empty() { " WHERE " } else { " AND " };
            sql.push_str(joint);
            sql.push_str(&test);
        }
        Ok(sql)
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
        let mut sql = format!(
            "SELECT {} FROM {} AS t{}",
            self.selected(params)?,
            self.full_name(),
            self.filtered(params, &mut values)?
        );
        let order: ApiResult<Vec<String>> = params
            .order
            .iter()
            .map(|entry| {
                let (name, direction) = match entry.rsplit_once('.') {
                    Some((name, "asc")) => (name, "ASC"),
                    Some((name, "desc")) => (name, "DESC NULLS LAST"),
                    _ => (entry.as_str(), "ASC"),
                };
                Ok(format!("t.{} {direction}", quote(&self.column(name)?.name)))
            })
            .collect();
        let order = order?;
        if !order.is_empty() {
            let _ = write!(sql, " ORDER BY {}", order.join(", "));
        }
        let limit = params.limit.unwrap_or(MOST_ROWS).clamp(0, MOST_ROWS);
        let offset = params.offset.unwrap_or(0).max(0);
        let _ = write!(sql, " LIMIT {limit} OFFSET {offset}");
        Ok(Statement { sql, values })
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
        if params.filters.is_empty() {
            return Err(bad("Say which rows with a filter"));
        }
        Ok(())
    }
}
