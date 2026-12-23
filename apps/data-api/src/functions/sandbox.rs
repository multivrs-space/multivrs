//! A process that holds one database's functions, and the line to it. It has
//! no permissions of its own: everything it wants, it asks of us.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::timeout;

use crate::config::Config;
use crate::error::{ApiError, ApiResult};

const MAIN: &str = include_str!("../../sandbox/main.js");
const START_WITHIN: Duration = Duration::from_secs(20);
/// A sandbox that says nothing for this long is stuck in somebody's loop.
const SILENCE: Duration = Duration::from_secs(4);
const PING_EVERY: Duration = Duration::from_secs(1);
/// The longest line a sandbox may send, which holds a whole answer.
const MOST_BYTES: usize = 24 * 1024 * 1024;

/// How much a sandbox is for. Queries and mutations are short and share one;
/// actions can take long, and mustn't hold those up.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Size {
    Quick,
    Actions,
}

impl Size {
    fn megabytes(self) -> u32 {
        match self {
            Self::Quick => 128,
            Self::Actions => 256,
        }
    }
}

/// What starts sandboxes: this machine, or one that does nothing else.
pub enum Runner {
    Here { deno: PathBuf, main: PathBuf },
    There { address: String, token: String },
}

/// What a runner is told before a sandbox starts.
#[derive(serde::Serialize, Deserialize)]
struct Order {
    token: String,
    megabytes: u32,
}

impl Runner {
    pub fn new(config: &Config) -> anyhow::Result<Option<Self>> {
        if let (Some(address), Some(token)) = (&config.runner_address, &config.runner_token) {
            return Ok(Some(Self::There {
                address: address.clone(),
                token: token.clone(),
            }));
        }
        config
            .deno
            .as_ref()
            .map(|deno| Self::here(deno))
            .transpose()
    }

    fn here(deno: &str) -> anyhow::Result<Self> {
        let folder =
            std::env::temp_dir().join(format!("multivrs-functions-{}", std::process::id()));
        std::fs::create_dir_all(&folder)?;
        let main = folder.join("main.js");
        std::fs::write(&main, MAIN)?;
        Ok(Self::Here {
            deno: deno.into(),
            main,
        })
    }

    fn spawn(deno: &PathBuf, main: &PathBuf, megabytes: u32) -> anyhow::Result<Child> {
        let folder = main.parent().context("the sandbox's folder")?;
        Command::new(deno)
            .args(["run", "--quiet", "--no-prompt", "--no-remote", "--no-npm"])
            .args(["--no-config", "--no-lock", "--no-code-cache"])
            .arg(format!("--v8-flags=--max-old-space-size={megabytes}"))
            .arg(main)
            // It must never see a variable of ours.
            .env_clear()
            .env("DENO_DIR", folder.join("cache"))
            .env("DENO_NO_UPDATE_CHECK", "1")
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("the sandbox didn't start")
    }

    async fn open(&self, size: Size) -> anyhow::Result<Pipe> {
        match self {
            Self::Here { deno, main } => {
                let mut child = Self::spawn(deno, main, size.megabytes())?;
                Ok(Pipe {
                    read: Box::new(child.stdout.take().context("its output")?),
                    write: Box::new(child.stdin.take().context("its input")?),
                    _child: Some(child),
                })
            }
            Self::There { address, token } => {
                let stream = timeout(START_WITHIN, TcpStream::connect(address)).await??;
                stream.set_nodelay(true)?;
                let (read, mut write) = stream.into_split();
                let order = Order {
                    token: token.clone(),
                    megabytes: size.megabytes(),
                };
                write
                    .write_all(format!("{}\n", serde_json::to_string(&order)?).as_bytes())
                    .await?;
                Ok(Pipe {
                    read: Box::new(read),
                    write: Box::new(write),
                    _child: None,
                })
            }
        }
    }
}

struct Pipe {
    read: Box<dyn AsyncRead + Send + Unpin>,
    write: Box<dyn AsyncWrite + Send + Unpin>,
    _child: Option<Child>,
}

/// Start sandboxes for a service elsewhere, and nothing else. What runs here
/// holds no login and no secret that a sandbox could find, if it ever got out.
pub async fn serve_runner(listen: &str, token: String, deno: &str) -> anyhow::Result<()> {
    let runner = Arc::new(Runner::here(deno)?);
    let listener = tokio::net::TcpListener::bind(listen).await?;
    tracing::info!(listen, "starting sandboxes");
    loop {
        let (stream, _) = listener.accept().await?;
        let (runner, token) = (runner.clone(), token.clone());
        tokio::spawn(async move {
            if let Err(error) = run_for(stream, &runner, &token).await {
                tracing::warn!(?error, "a sandbox ended");
            }
        });
    }
}

async fn run_for(stream: TcpStream, runner: &Runner, token: &str) -> anyhow::Result<()> {
    use sha2::{Digest, Sha256};
    stream.set_nodelay(true)?;
    let (read, mut write) = stream.into_split();
    let mut read = BufReader::new(read);
    let mut line = String::new();
    timeout(START_WITHIN, read.read_line(&mut line)).await??;
    // A load balancer asking whether we're here.
    if line.starts_with("GET ") {
        write
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok")
            .await?;
        return Ok(());
    }
    let order: Order = serde_json::from_str(&line).context("the order")?;
    anyhow::ensure!(
        Sha256::digest(&order.token) == Sha256::digest(token),
        "somebody else's order"
    );
    let Runner::Here { deno, main } = runner else {
        anyhow::bail!("a runner runs here");
    };
    let mut child = Runner::spawn(deno, main, order.megabytes.min(1024))?;
    let mut input = child.stdin.take().context("its input")?;
    let mut output = child.stdout.take().context("its output")?;
    // Either end closing ends both.
    tokio::select! {
        done = tokio::io::copy(&mut read, &mut input) => { done?; }
        done = tokio::io::copy(&mut output, &mut write) => { done?; }
        () = too_big(child.id(), u64::from(order.megabytes) * 3) => {}
    }
    child.kill().await?;
    Ok(())
}

/// Ends when the process holds more than this. Its own limit is only on what
/// its objects take, not on raw bytes.
async fn too_big(process: Option<u32>, megabytes: u64) {
    let Some(process) = process else {
        return std::future::pending().await;
    };
    loop {
        tokio::time::sleep(Duration::from_millis(500)).await;
        // Only where the system tells us; elsewhere is only for testing.
        let Ok(held) = std::fs::read_to_string(format!("/proc/{process}/statm")) else {
            return std::future::pending().await;
        };
        let pages: u64 = held
            .split(' ')
            .nth(1)
            .and_then(|pages| pages.parse().ok())
            .unwrap_or(0);
        if pages * 4096 > megabytes * 1024 * 1024 {
            tracing::warn!(process, "a sandbox took too much memory");
            return;
        }
    }
}

/// What a function threw.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Problem {
    /// There only when the error was meant for whoever called.
    #[serde(default, deserialize_with = "present")]
    pub data: Option<Value>,
    pub code: Option<String>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub stack: String,
}

/// Null is data as well; only leaving it out isn't.
fn present<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(from).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Said {
    Loaded {
        manifest: Value,
    },
    Failed {
        error: Problem,
    },
    Pong,
    Ask {
        call: u64,
        op: u64,
        does: String,
        #[serde(default)]
        given: Value,
    },
    Log {
        call: u64,
        level: String,
        text: String,
    },
    Done {
        id: u64,
        value: Value,
    },
    Threw {
        id: u64,
        error: Problem,
    },
}

/// What a call hears back while it runs.
pub enum Heard {
    Ask { op: u64, does: String, given: Value },
    Log { level: String, text: String },
    Done(Value),
    Threw(Problem),
}

type Calls = Mutex<HashMap<u64, mpsc::UnboundedSender<Heard>>>;

pub struct Sandbox {
    to: mpsc::UnboundedSender<String>,
    calls: Arc<Calls>,
    last: AtomicU64,
    dead: Arc<AtomicBool>,
    /// Dropping it ends the process.
    _end: watch::Sender<()>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub enum NotStarted {
    /// The code itself is at fault.
    Code(Problem),
    Us(anyhow::Error),
}

impl Sandbox {
    /// A sandbox with this code in it, and what the code says it has.
    pub async fn start(
        runner: &Runner,
        size: Size,
        code: &str,
    ) -> Result<(Arc<Self>, Value), NotStarted> {
        let pipe = runner.open(size).await.map_err(NotStarted::Us)?;
        let (to, sending) = mpsc::unbounded_channel();
        let (end, ended) = watch::channel(());
        let (loaded, loading) = oneshot::channel();
        let sandbox = Arc::new(Self {
            to,
            calls: Arc::default(),
            last: AtomicU64::new(0),
            dead: Arc::default(),
            _end: end,
        });
        let calls = sandbox.calls.clone();
        let dead = sandbox.dead.clone();
        tokio::spawn(async move {
            let ended = carry(pipe, sending, ended, &calls, loaded).await;
            dead.store(true, Ordering::SeqCst);
            // Whoever is waiting hears that nothing more will come.
            lock(&calls).clear();
            if let Err(error) = ended {
                tracing::info!(%error, "a sandbox stopped");
            }
        });
        sandbox.say(json!({ "type": "load", "code": code }));
        match timeout(START_WITHIN, loading).await {
            Ok(Ok(Ok(manifest))) => Ok((sandbox, manifest)),
            Ok(Ok(Err(problem))) => Err(NotStarted::Code(problem)),
            Ok(Err(_)) => Err(NotStarted::Code(Problem {
                message: "Your files took too long to load, or too much memory.".into(),
                ..Problem::default()
            })),
            Err(_) => Err(NotStarted::Us(anyhow::anyhow!(
                "a sandbox didn't load in time"
            ))),
        }
    }

    fn say(&self, message: Value) {
        let _ = self.to.send(format!("{message}\n"));
    }

    pub fn is_dead(&self) -> bool {
        self.dead.load(Ordering::SeqCst)
    }

    pub fn is_idle(&self) -> bool {
        lock(&self.calls).is_empty()
    }

    /// Start a function. `run` is what the sandbox is told, without its id.
    pub fn call(self: &Arc<Self>, mut run: Value) -> Call {
        let id = self.last.fetch_add(1, Ordering::SeqCst) + 1;
        let (sender, heard) = mpsc::unbounded_channel();
        lock(&self.calls).insert(id, sender);
        run["type"] = json!("run");
        run["id"] = json!(id);
        self.say(run);
        Call {
            sandbox: self.clone(),
            id,
            heard,
        }
    }
}

/// A function that's running, until this is dropped.
pub struct Call {
    sandbox: Arc<Sandbox>,
    id: u64,
    heard: mpsc::UnboundedReceiver<Heard>,
}

impl Drop for Call {
    fn drop(&mut self) {
        lock(&self.sandbox.calls).remove(&self.id);
        // If it's still going, nobody will answer it any more.
        self.sandbox.say(json!({ "type": "stop", "id": self.id }));
    }
}

impl Call {
    pub async fn hear(&mut self) -> ApiResult<Heard> {
        // It may have died before we were listening.
        if self.sandbox.is_dead() && self.heard.is_empty() {
            return Err(stuck());
        }
        self.heard.recv().await.ok_or_else(stuck)
    }

    pub fn answerer(&self) -> Answerer {
        Answerer(self.sandbox.clone())
    }
}

fn stuck() -> ApiError {
    ApiError::Unavailable("The function used too much time or memory and was stopped.")
}

#[derive(Clone)]
pub struct Answerer(Arc<Sandbox>);

impl Answerer {
    pub fn answer(&self, op: u64, answer: ApiResult<Value>) {
        self.0.say(match answer {
            Ok(value) => json!({ "type": "answer", "op": op, "value": value }),
            Err(error) => {
                let mut said = error.said();
                said["status"] = json!(error.status().as_u16());
                json!({ "type": "answer", "op": op, "error": said })
            }
        });
    }
}

/// Carry messages both ways until either side is gone or the sandbox stops
/// answering.
async fn carry(
    pipe: Pipe,
    mut sending: mpsc::UnboundedReceiver<String>,
    mut ended: watch::Receiver<()>,
    calls: &Calls,
    loaded: oneshot::Sender<Result<Value, Problem>>,
) -> anyhow::Result<()> {
    let Pipe {
        read,
        mut write,
        _child,
    } = pipe;
    let mut read = BufReader::with_capacity(64 * 1024, read);
    let mut loaded = Some(loaded);
    let mut line = Vec::new();
    let mut ping = tokio::time::interval(PING_EVERY);
    let mut heard = Instant::now();
    let writer = async {
        loop {
            let text = tokio::select! {
                text = sending.recv() => text,
                _ = ping.tick() => Some("{\"type\":\"ping\"}\n".to_string()),
            };
            let Some(text) = text else {
                return anyhow::Ok(());
            };
            write.write_all(text.as_bytes()).await?;
            write.flush().await?;
        }
    };
    let reader = async {
        loop {
            // Starting a process and loading its files can take a while.
            let patience = if loaded.is_some() {
                START_WITHIN
            } else {
                SILENCE
            };
            let more = timeout(patience.saturating_sub(heard.elapsed()), read.fill_buf())
                .await
                .context("it stopped answering")??;
            anyhow::ensure!(!more.is_empty(), "it ended");
            heard = Instant::now();
            let end = more.iter().position(|byte| *byte == b'\n');
            let taken = end.map_or(more.len(), |at| at + 1);
            line.extend_from_slice(&more[..taken]);
            read.consume(taken);
            anyhow::ensure!(line.len() <= MOST_BYTES, "it sent too much");
            if end.is_none() {
                continue;
            }
            let said: Said = serde_json::from_slice(&line).context("what it said")?;
            line.clear();
            let (call, heard) = match said {
                Said::Pong => continue,
                Said::Loaded { manifest } => {
                    if let Some(loaded) = loaded.take() {
                        let _ = loaded.send(Ok(manifest));
                    }
                    continue;
                }
                Said::Failed { error } => {
                    if let Some(loaded) = loaded.take() {
                        let _ = loaded.send(Err(error));
                    }
                    continue;
                }
                Said::Ask {
                    call,
                    op,
                    does,
                    given,
                } => (call, Heard::Ask { op, does, given }),
                Said::Log { call, level, text } => (call, Heard::Log { level, text }),
                Said::Done { id, value } => (id, Heard::Done(value)),
                Said::Threw { id, error } => (id, Heard::Threw(error)),
            };
            if let Some(waiting) = lock(calls).get(&call) {
                let _ = waiting.send(heard);
            }
        }
    };
    tokio::select! {
        done = writer => done,
        done = reader => done,
        _ = ended.changed() => Ok(()),
    }
}
