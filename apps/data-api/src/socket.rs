//! One person's live connection: they say who they are and what to watch, and
//! get each answer, then only what's different each time it changes.

use std::collections::HashMap;
use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::State as AxState;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade, close_code};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::Notify;
use tokio::time::{Instant, timeout};

use crate::State;
use crate::access::Caller;
use crate::documents::Find;
use crate::error::{ApiError, ApiResult};
use crate::live::{Found, Live, Question, Seat, Watch};

const MOST_BYTES: usize = 64 * 1024;
const MOST_WATCHED: usize = 100;
/// Also keeps the line open through whatever is in between.
const PING_EVERY: Duration = Duration::from_secs(25);
const SILENCE: Duration = Duration::from_secs(70);
const SEND_WITHIN: Duration = Duration::from_secs(10);
/// How long before a sign-in runs out we ask for the next.
const ASK_BEFORE: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Said {
    Hello {
        key: String,
        token: Option<String>,
    },
    Watch {
        id: u32,
        table: Option<String>,
        collection: Option<String>,
        function: Option<String>,
        #[serde(default)]
        query: String,
        #[serde(default)]
        args: serde_json::Value,
    },
    Stop {
        id: u32,
    },
    Token {
        token: Option<String>,
    },
    /// Pages can't see our pings, so they ask for themselves.
    Ping,
}

struct Watched {
    watch: Watch,
    sent: Sent,
}

/// What they have, by marks of it.
#[derive(PartialEq)]
enum Sent {
    Nothing,
    /// One for each row, in order.
    Rows(Vec<u64>),
    Value(u64),
    Problem(u64),
}

struct Connection {
    socket: WebSocket,
    state: Arc<State>,
    key: String,
    caller: Caller,
    live: Arc<Live>,
    _seat: Seat,
    watched: HashMap<u32, Watched>,
    wake: Arc<Notify>,
    marks: RandomState,
    /// When their sign-in runs out, and whether we've asked for another.
    ends: Option<Instant>,
    asked: bool,
}

/// Why a connection is over.
enum Over {
    Gone,
    Because(ApiError),
    Restarting,
}

impl From<ApiError> for Over {
    fn from(error: ApiError) -> Self {
        Self::Because(error)
    }
}

pub async fn open(AxState(state): AxState<Arc<State>>, upgrade: WebSocketUpgrade) -> Response {
    upgrade
        .max_message_size(MOST_BYTES)
        .on_upgrade(|socket| run(state, socket))
}

async fn send(socket: &mut WebSocket, message: Message) -> Result<(), Over> {
    match timeout(SEND_WITHIN, socket.send(message)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(Over::Gone),
    }
}

fn problem(id: Option<u32>, error: &ApiError) -> Message {
    let mut said = json!({ "type": "error", "error": error.said() });
    if let Some(id) = id {
        said["id"] = json!(id);
    }
    Message::text(said.to_string())
}

fn runs_out(caller: &Caller) -> Option<Instant> {
    let at = caller.claims.get("exp")?.as_f64()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    Some(Instant::now() + Duration::try_from_secs_f64(at).ok()?.saturating_sub(now))
}

async fn run(state: Arc<State>, mut socket: WebSocket) {
    let hello = timeout(Duration::from_secs(10), async {
        while let Some(Ok(message)) = socket.recv().await {
            if let Message::Text(text) = message {
                return serde_json::from_str::<Said>(&text).ok();
            }
        }
        None
    });
    let Ok(Some(Said::Hello { key, token })) = hello.await else {
        let error = ApiError::BadRequest("Say hello first, with your API key.".into());
        let _ = send(&mut socket, problem(None, &error)).await;
        return;
    };
    let joined = async {
        let caller = Caller::find(&state, &key, token.as_deref()).await?;
        caller.database.check_rate()?;
        let live = state
            .lives
            .of(&caller.database, state.databases.database_ca());
        let seat = live.sit()?;
        ApiResult::Ok((caller, live, seat))
    };
    let (caller, live, seat) = match joined.await {
        Ok(joined) => joined,
        Err(error) => {
            let _ = send(&mut socket, problem(None, &error)).await;
            return;
        }
    };
    let mut connection = Connection {
        ends: runs_out(&caller),
        socket,
        state,
        key,
        caller,
        live,
        _seat: seat,
        watched: HashMap::new(),
        wake: Arc::default(),
        marks: RandomState::new(),
        asked: false,
    };
    let over = connection.go().await.err();
    let frame = |code, reason: &'static str| {
        Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        }))
    };
    let socket = &mut connection.socket;
    let _ = match over {
        Some(Over::Because(error)) => {
            let _ = send(socket, problem(None, &error)).await;
            send(socket, frame(close_code::POLICY, "refused")).await
        }
        Some(Over::Restarting) => send(socket, frame(close_code::RESTART, "restarting")).await,
        _ => Ok(()),
    };
}

impl Connection {
    async fn go(&mut self) -> Result<(), Over> {
        self.say(json!({ "type": "ready" }).to_string()).await?;
        let mut stopping = self.state.stopping.subscribe();
        let mut ping = tokio::time::interval(PING_EVERY);
        let mut heard = Instant::now();
        let wake = self.wake.clone();
        loop {
            let ends = self.ends;
            let asked = self.asked;
            let sign_in = async move {
                match ends {
                    None => std::future::pending().await,
                    Some(at) if asked => tokio::time::sleep_until(at).await,
                    Some(at) => {
                        tokio::time::sleep_until(at.checked_sub(ASK_BEFORE).unwrap_or(at)).await;
                    }
                }
            };
            tokio::select! {
                () = async { let _ = stopping.wait_for(|stopping| *stopping).await; } => return Err(Over::Restarting),
                message = self.socket.recv() => {
                    heard = Instant::now();
                    match message {
                        Some(Ok(Message::Text(text))) => self.hear(&text).await?,
                        Some(Ok(Message::Close(_)) | Err(_)) | None => return Err(Over::Gone),
                        Some(Ok(_)) => {}
                    }
                }
                () = wake.notified() => self.answer().await?,
                () = sign_in => {
                    if asked {
                        return Err(ApiError::Unauthorized("The sign-in ran out.").into());
                    }
                    self.asked = true;
                    self.say(json!({ "type": "token" }).to_string()).await?;
                }
                _ = ping.tick() => {
                    if heard.elapsed() > SILENCE {
                        return Err(Over::Gone);
                    }
                    self.check_key().await?;
                    send(&mut self.socket, Message::Ping(Default::default())).await?;
                }
            }
        }
    }

    async fn say(&mut self, text: String) -> Result<(), Over> {
        send(&mut self.socket, Message::text(text)).await
    }

    /// A deleted key ends what it opened, and a new login starts over.
    async fn check_key(&mut self) -> Result<(), Over> {
        match self.state.databases.find(&self.key).await {
            Ok((_, database)) if database.login == *self.live.login() => Ok(()),
            Ok(_) => Err(Over::Restarting),
            Err(error @ ApiError::Unauthorized(_)) => Err(error.into()),
            Err(_) => Ok(()),
        }
    }

    async fn hear(&mut self, text: &str) -> Result<(), Over> {
        let said: Said = serde_json::from_str(text)
            .map_err(|_| ApiError::BadRequest("That isn't something we understand.".into()))?;
        match said {
            Said::Hello { .. } => Ok(()),
            Said::Ping => self.say(json!({ "type": "pong" }).to_string()).await,
            Said::Stop { id } => {
                self.watched.remove(&id);
                Ok(())
            }
            Said::Token { token } => {
                let caller = Caller::find(&self.state, &self.key, token.as_deref()).await?;
                let same = caller.person() == self.caller.person();
                self.ends = runs_out(&caller);
                self.asked = false;
                self.caller = caller;
                if !same {
                    for one in self.watched.values() {
                        one.watch.signal.raise();
                    }
                }
                Ok(())
            }
            Said::Watch {
                id,
                table,
                collection,
                function,
                query,
                args,
            } => match self
                .watch(id, table, collection, function, query, args)
                .await
            {
                Ok(()) => self.answer().await,
                Err(error) => send(&mut self.socket, problem(Some(id), &error)).await,
            },
        }
    }

    async fn watch(
        &mut self,
        id: u32,
        table: Option<String>,
        collection: Option<String>,
        function: Option<String>,
        query: String,
        args: serde_json::Value,
    ) -> ApiResult<()> {
        self.caller.database.check_rate()?;
        if self.watched.len() >= MOST_WATCHED {
            return Err(ApiError::BadRequest(format!(
                "Watch at most {MOST_WATCHED} things at once."
            )));
        }
        let question = match (table, collection, function) {
            (None, None, Some(name)) => Question::Function { name, args },
            (Some(name), None, None) => Question::Table { name, query },
            (None, Some(name), None) => Question::Collection {
                find: Find::parse(&name, &query)?,
                query,
            },
            _ => {
                return Err(ApiError::BadRequest(
                    "Name a table, a collection or a function.".into(),
                ));
            }
        };
        let watch = self.live.watch(question, self.wake.clone()).await?;
        self.watched.insert(
            id,
            Watched {
                watch,
                sent: Sent::Nothing,
            },
        );
        Ok(())
    }

    /// Ask again whatever may have changed, and say what's different.
    async fn answer(&mut self) -> Result<(), Over> {
        let mut stale: Vec<u32> = self
            .watched
            .iter()
            .filter(|(_, one)| one.watch.signal.stale.swap(false, Ordering::SeqCst))
            .map(|(id, _)| *id)
            .collect();
        stale.sort_unstable();
        for id in stale {
            let Some(one) = self.watched.get_mut(&id) else {
                continue;
            };
            let answer = match self
                .live
                .ask(&self.caller, &self.state.engines, &one.watch)
                .await
            {
                Ok(answer) => answer,
                Err(ApiError::Unavailable(_) | ApiError::Again | ApiError::Internal(_)) => {
                    let signal = one.watch.signal.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        signal.raise();
                    });
                    continue;
                }
                Err(error) => {
                    self.watched.remove(&id);
                    send(&mut self.socket, problem(Some(id), &error)).await?;
                    continue;
                }
            };
            let marks = &self.marks;
            let (now, message) = match &answer.found {
                Found::Rows(rows) => {
                    let marks: Vec<u64> = rows.iter().map(|row| marks.hash_one(row)).collect();
                    let (kind, rows) = match &one.sent {
                        Sent::Rows(before) => ("change", different(before, &marks, rows).join(",")),
                        _ => ("rows", rows.join(",")),
                    };
                    let message = format!(r#"{{"type":"{kind}","id":{id},"rows":[{rows}]}}"#);
                    (Sent::Rows(marks), message)
                }
                Found::Value(value) => (
                    Sent::Value(marks.hash_one(value)),
                    format!(r#"{{"type":"value","id":{id},"value":{value}}}"#),
                ),
                // They go on watching: a change may put it right.
                Found::Problem(error) => (
                    Sent::Problem(marks.hash_one(error)),
                    format!(r#"{{"type":"problem","id":{id},"error":{error}}}"#),
                ),
            };
            if now == one.sent {
                continue;
            }
            one.sent = now;
            send(&mut self.socket, Message::text(message)).await?;
        }
        Ok(())
    }
}

/// The new rows in order: one they have already as its place in what they
/// have, and only the others in full.
fn different(before: &[u64], marks: &[u64], rows: &[String]) -> Vec<String> {
    let places: HashMap<u64, usize> = before
        .iter()
        .enumerate()
        .map(|(at, mark)| (*mark, at))
        .collect();
    marks
        .iter()
        .zip(rows)
        .map(|(mark, row)| match places.get(mark) {
            Some(at) => at.to_string(),
            None => row.clone(),
        })
        .collect()
}
