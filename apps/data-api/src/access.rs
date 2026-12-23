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
        let mut transaction = connection.begin().await?;
        if read_only {
            sqlx::query("SET TRANSACTION READ ONLY")
                .execute(&mut *transaction)
                .await?;
        }
        if self.access == Access::Public {
            // From here until the transaction ends this is somebody else, whom
            // every table's access rules apply to.
            let claims = match &self.claims {
                Value::Null => String::new(),
                claims => claims.to_string(),
            };
            sqlx::query(
                "SELECT set_config('multivrs.claims', $1, true), set_config('role', $2, true)",
            )
            .bind(claims)
            .bind(&self.database.login.api_role)
            .execute(&mut *transaction)
            .await?;
        }
        Ok(transaction)
    }
}

/// Nothing is remembered between requests: each asks something different.
pub fn bind<'q>(sql: &'q str, values: &'q [String]) -> Query<'q, Postgres, PgArguments> {
    values
        .iter()
        .fold(sqlx::query(sql), |query, value| query.bind(value))
        .persistent(false)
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
        .persistent(false)
}
