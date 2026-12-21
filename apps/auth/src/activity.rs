//! An app's numbers over time: who is active, who came back, who stayed.

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum By {
    #[default]
    Day,
    Week,
    Month,
}

impl By {
    fn unit(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
        }
    }

    /// How many periods to show, the one under way included.
    fn periods(self) -> i32 {
        match self {
            Self::Day => 30,
            Self::Week | Self::Month => 12,
        }
    }

    /// How many periods after signing up retention follows people for.
    fn follow(self) -> i32 {
        match self {
            Self::Day => 14,
            Self::Week => 8,
            Self::Month => 6,
        }
    }
}

/// One day, week (from Monday) or month, in UTC.
#[derive(FromRow, Serialize)]
pub struct Period {
    pub start: NaiveDate,
    /// False for the one under way, whose numbers still grow.
    pub complete: bool,
    pub sign_ups: i64,
    /// Everyone who had ever signed up by its end.
    pub sign_ups_total: i64,
    pub sign_ins: i64,
    pub failures: i64,
    /// Active for the first time: they signed up in it.
    pub new: i64,
    /// Active in it and in the one before.
    pub returning: i64,
    /// Active in it, but not in the one before.
    pub back: i64,
    /// Active in the one before, but not in it. Zero until it's complete.
    pub left_count: i64,
}

pub async fn periods(db: &PgPool, app_id: &str, by: By) -> sqlx::Result<Vec<Period>> {
    sqlx::query_as(
        "WITH unit AS (SELECT ('1 ' || $2)::interval AS step, date_trunc($2, now() AT TIME ZONE 'utc') AS current), \
         periods AS (SELECT generate_series(current - step * ($3::int - 1), current, step) AS p FROM unit), \
         since AS (SELECT min(p) AS first FROM periods), \
         active AS (SELECT DISTINCT d.user_id, date_trunc($2, d.day::timestamp) AS p FROM user_days d, since, unit \
            WHERE d.app_id = $1 AND d.day >= (since.first - unit.step)::date), \
         seen AS (SELECT a.p, date_trunc($2, u.created_at AT TIME ZONE 'utc') AS joined, \
               lag(a.p) OVER (PARTITION BY a.user_id ORDER BY a.p) AS before \
            FROM active a JOIN users u ON u.id = a.user_id), \
         people AS (SELECT s.p, count(*) FILTER (WHERE s.joined >= s.p) AS new, \
               count(*) FILTER (WHERE s.joined < s.p AND s.before IS NOT DISTINCT FROM s.p - unit.step) AS returning, \
               count(*) FILTER (WHERE s.joined < s.p AND s.before IS DISTINCT FROM s.p - unit.step) AS back \
            FROM seen s, unit GROUP BY s.p), \
         gone AS (SELECT a.p + unit.step AS p, count(*) AS left_count FROM active a, unit \
            WHERE NOT EXISTS (SELECT 1 FROM active b WHERE b.user_id = a.user_id AND b.p = a.p + unit.step) GROUP BY 1), \
         events AS (SELECT date_trunc($2, at AT TIME ZONE 'utc') AS p, \
               count(*) FILTER (WHERE action = 'user.created') AS sign_ups, \
               count(*) FILTER (WHERE action = 'session.created') AS sign_ins, \
               count(*) FILTER (WHERE action = 'sign_in.failed') AS failures \
            FROM audit_log, since WHERE app_id = $1 AND at >= since.first AT TIME ZONE 'utc' \
            AND action IN ('user.created', 'session.created', 'sign_in.failed') GROUP BY 1), \
         earlier AS (SELECT count(*) AS n FROM audit_log, since WHERE app_id = $1 AND action = 'user.created' \
            AND at < since.first AT TIME ZONE 'utc') \
         SELECT periods.p::date AS start, periods.p < unit.current AS complete, \
            coalesce(e.sign_ups, 0) AS sign_ups, \
            (earlier.n + sum(coalesce(e.sign_ups, 0)) OVER (ORDER BY periods.p))::bigint AS sign_ups_total, \
            coalesce(e.sign_ins, 0) AS sign_ins, coalesce(e.failures, 0) AS failures, \
            coalesce(people.new, 0) AS new, coalesce(people.returning, 0) AS returning, \
            coalesce(people.back, 0) AS back, \
            CASE WHEN periods.p < unit.current THEN coalesce(gone.left_count, 0) ELSE 0 END AS left_count \
         FROM periods CROSS JOIN unit CROSS JOIN earlier \
         LEFT JOIN events e ON e.p = periods.p LEFT JOIN people ON people.p = periods.p \
         LEFT JOIN gone ON gone.p = periods.p ORDER BY periods.p",
    )
    .bind(app_id)
    .bind(by.unit())
    .bind(by.periods())
    .fetch_all(db)
    .await
}

/// Of the people who could have been back `after` periods from the one they
/// signed up in, how many were.
#[derive(FromRow, Serialize)]
pub struct Retention {
    pub after: i32,
    pub people: i64,
    pub stayed: i64,
}

/// Everyone who signed up in the periods shown, counted only once the period
/// being asked about is over, so recent sign-ups never drag it down.
pub async fn retention(db: &PgPool, app_id: &str, by: By) -> sqlx::Result<Vec<Retention>> {
    sqlx::query_as(
        "WITH unit AS (SELECT ('1 ' || $2)::interval AS step, date_trunc($2, now() AT TIME ZONE 'utc') AS current), \
         cohort AS (SELECT u.id, date_trunc($2, u.created_at AT TIME ZONE 'utc') AS p FROM users u, unit \
            WHERE u.app_id = $1 AND u.last_sign_in_at IS NOT NULL \
            AND u.created_at >= (current - step * ($3::int - 1)) AT TIME ZONE 'utc') \
         SELECT k.after, count(*) AS people, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_days d \
            WHERE d.user_id = c.id AND d.day >= (c.p + unit.step * k.after)::date \
            AND d.day < (c.p + unit.step * (k.after + 1))::date)) AS stayed \
         FROM cohort c CROSS JOIN unit CROSS JOIN generate_series(1, $4::int) AS k(after) \
         WHERE c.p + unit.step * (k.after + 1) <= unit.current GROUP BY k.after ORDER BY k.after",
    )
    .bind(app_id)
    .bind(by.unit())
    .bind(by.periods())
    .bind(by.follow())
    .fetch_all(db)
    .await
}
