//! What a request asks of tables and documents, done on a connection that's
//! given: a request's own, or one a function has a transaction open on.

use axum::http::{Method, StatusCode};
use serde_json::Value;
use sqlx::PgConnection;

use crate::access::{Caller, bind, bind_scalar};
use crate::documents::{self, Filter, Find, Write};
use crate::error::{ApiError, ApiResult};
use crate::query::{Exact, Params, Statement, Table};

/// What was read, so a change can be held against it.
#[derive(Clone, Debug)]
pub enum Read {
    /// Rows with these exact values.
    Table { name: String, exact: Vec<Exact> },
    /// Documents that pass these filters, and belong to this person.
    Collection {
        find: Box<Find>,
        owner: Option<Filter>,
    },
    /// We can't tell, so any change could matter.
    Anything,
}

pub struct Done {
    pub status: StatusCode,
    /// The whole answer, as JSON.
    pub answer: String,
    pub reads: Vec<Read>,
}

/// What a question about a table reads.
pub fn reads_of(table: &Table, name: &str, params: &Params) -> Vec<Read> {
    let also = table.also_read().into_iter().map(|name| Read::Table {
        name,
        exact: Vec::new(),
    });
    let own = Read::Table {
        name: name.to_string(),
        exact: table.exact_filters(params),
    };
    std::iter::once(own).chain(also).collect()
}

/// A change to one document, as a request puts it.
pub fn write(
    method: &Method,
    collection: String,
    id: String,
    query: &str,
    body: Value,
) -> ApiResult<Write> {
    let mut version = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match (&*name, value.parse()) {
            ("version", Ok(number)) => version = Some(number),
            _ => {
                return Err(ApiError::BadRequest(format!(
                    "{name}={value} isn't an option"
                )));
            }
        }
    }
    Ok(match *method {
        Method::PUT => Write::set(collection, id, body, version)?,
        Method::PATCH => Write::update(collection, id, body, version)?,
        _ => Write::delete(collection, id, version),
    })
}

pub async fn table(
    caller: &Caller,
    connection: &mut PgConnection,
    method: &Method,
    name: &str,
    query: &str,
    body: &Value,
) -> ApiResult<Done> {
    let params = Params::parse(query)?;
    let table = Table::load_with(connection, name, &params, caller).await?;
    if method == Method::GET {
        let rows = text(connection, &table.select(&params)?).await?;
        let mut answer = format!("{{\"data\":{rows}");
        if params.count {
            let Statement { sql, values } = table.count(&params)?;
            let count: i64 = bind_scalar(&sql, &values).fetch_one(connection).await?;
            answer.push_str(&format!(",\"count\":{count}"));
        }
        answer.push('}');
        return Ok(Done {
            status: StatusCode::OK,
            answer,
            reads: reads_of(&table, name, &params),
        });
    }
    let (status, statement) = match *method {
        Method::POST => (StatusCode::CREATED, table.insert(body, &params)?),
        Method::PATCH => (StatusCode::OK, table.update(body, &params)?),
        _ => (StatusCode::OK, table.delete(&params)?),
    };
    let answer = if params.select.is_empty() {
        let done = bind(&statement.sql, &statement.values)
            .execute(connection)
            .await?;
        format!("{{\"count\":{}}}", done.rows_affected())
    } else {
        format!("{{\"data\":{}}}", text(connection, &statement).await?)
    };
    Ok(Done {
        status,
        answer,
        reads: Vec::new(),
    })
}

async fn text(connection: &mut PgConnection, statement: &Statement) -> ApiResult<String> {
    Ok(bind_scalar(&statement.sql, &statement.values)
        .fetch_one(connection)
        .await?)
}

/// Whatever the SDK can ask for, by the path it would have as a request.
pub async fn any(
    caller: &Caller,
    connection: &mut PgConnection,
    method: &Method,
    path: &str,
    query: &str,
    body: Value,
) -> ApiResult<Done> {
    let decode = |part: &str| {
        url::form_urlencoded::parse(format!("v={}", part.replace('+', "%2B")).as_bytes())
            .next()
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default()
    };
    let parts: Vec<String> = path.split('/').map(decode).collect();
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    let done = |answer: String, reads| Done {
        status: StatusCode::OK,
        answer,
        reads,
    };
    let writes = match (&*parts, method) {
        ([name], _) => return table(caller, connection, method, name, query, &body).await,
        (["documents", name], &Method::GET) => {
            let find = Find::parse(name, query)?;
            let (list, next, owner) = documents::find_with_rule(caller, connection, &find).await?;
            let next = serde_json::to_string(&next).map_err(anyhow::Error::from)?;
            let answer = format!("{{\"data\":[{}],\"next\":{next}}}", list.join(","));
            return Ok(done(
                answer,
                vec![Read::Collection {
                    find: Box::new(find),
                    owner,
                }],
            ));
        }
        (["documents", name, id], &Method::GET) => {
            let find = Find::one(name, id)?;
            let (mut list, _, owner) = documents::find_with_rule(caller, connection, &find).await?;
            let reads = vec![Read::Collection {
                find: Box::new(find),
                owner,
            }];
            // Not there is an answer too: one that changes when it's made.
            return Ok(match list.pop() {
                Some(found) => done(format!("{{\"data\":{found}}}"), reads),
                None => Done {
                    status: StatusCode::NOT_FOUND,
                    answer: documents::no_document(name, id).to_string(),
                    reads,
                },
            });
        }
        (["documents", "~batch"], _) => Write::many(body)?,
        (["documents", name], _) => vec![Write::create(name.to_string(), body)?],
        (["documents", name, id], _) => {
            vec![write(method, (*name).into(), (*id).into(), query, body)?]
        }
        _ => return Err(ApiError::NotFound("Not found.".into())),
    };
    let many = parts[1] == "~batch";
    let mut answers = Vec::with_capacity(writes.len());
    for write in writes {
        answers.push(write.run(caller, connection).await?);
    }
    let answers = answers.join(",");
    Ok(done(
        if many {
            format!("{{\"data\":[{answers}]}}")
        } else {
            format!("{{\"data\":{answers}}}")
        },
        Vec::new(),
    ))
}
