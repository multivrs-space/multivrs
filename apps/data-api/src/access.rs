//! Who is asking, for which database, and a transaction that runs as them.

use std::sync::Arc;

use serde_json::Value;
use sqlx::pool::PoolConnection;
use sqlx::postgres::PgArguments;
use sqlx::query::Query;
use sqlx::{Connection, PgConnection, Postgres, Transaction};

use crate::State;
use crate::databases::{Access, Database};
use crate::error::{ApiError, ApiResult};

pub struct Caller {
    pub access: Access,
    pub database: Arc<Database>,
    /// What their sign-in says about them, or null.
    pub claims: Value,
}

impl Caller {
    pub async fn find(state: &State, key: &str, token: Option<&str>) -> ApiResult<Self> {
        let (access, database) = state.databases.find(key).await?;
        let login = &database.login;
        let claims = match (access, token, &login.issuer, &login.audience) {
            (Access::Secret, ..) | (_, None, ..) => Value::Null,
            (_, Some(token), Some(issuer), Some(audience)) => {
                state.tokens.claims(token, issuer, audience).await?
            }
            // Better than quietly treating a signed-in person as a stranger.
            _ => {
                return Err(ApiError::Unauthorized(
                    "This database doesn't know which sign-ins to trust. Choose that on its API page.",
                ));
            }
        };
        Ok(Self {
            access,
            database,
            claims,
        })
    }

    /// The signed-in person's id.
    pub fn person(&self) -> Option<&str> {
        self.claims.get("sub")?.as_str()
    }

    pub fn is_owner(&self) -> bool {
        self.access == Access::Secret
    }

    pub async fn connect(&self) -> ApiResult<PoolConnection<Postgres>> {
        Ok(self.database.pool.acquire().await?)
    }

    /// A transaction in which tables' access rules apply to this person.
    pub async fn begin<'c>(
        &self,
        connection: &'c mut PgConnection,
        read_only: bool,
    ) -> ApiResult<Transaction<'c, Postgres>> {
        // All in one message, as each trip to the database takes its time.
        let mut begin = String::from(if read_only {
            "BEGIN READ ONLY"
        } else {
            "BEGIN"
        });
        if self.access == Access::Public {
            // From here until the transaction ends this is somebody else, whom
            // every table's access rules apply to.
            let claims = match &self.claims {
                Value::Null => String::new(),
                claims => claims.to_string(),
            };
            begin.push_str(&format!(
                "; SELECT set_config('multivrs.claims', {}, true), set_config('role', {}, true)",
                in_hex(&claims),
                in_hex(&self.database.login.api_role)
            ));
        }
        Ok(connection.begin_with(begin).await?)
    }
}

/// Text inside SQL that nothing in it can end, whatever it holds.
fn in_hex(text: &str) -> String {
    let hex: String = text.bytes().map(|byte| format!("{byte:02x}")).collect();
    format!("pg_catalog.convert_from(pg_catalog.decode('{hex}', 'hex'), 'UTF8')")
}

pub fn bind<'q>(sql: &'q str, values: &'q [String]) -> Query<'q, Postgres, PgArguments> {
    values
        .iter()
        .fold(sqlx::query(sql), |query, value| query.bind(value))
}

pub fn bind_scalar<'q, T>(
    sql: &'q str,
    values: &'q [String],
) -> sqlx::query::QueryScalar<'q, Postgres, T, PgArguments>
where
    (T,): for<'r> sqlx::FromRow<'r, sqlx::postgres::PgRow>,
{
    values
        .iter()
        .fold(sqlx::query_scalar(sql), |query, value| query.bind(value))
}
