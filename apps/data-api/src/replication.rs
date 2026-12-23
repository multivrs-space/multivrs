//! Follows a database's committed changes, in order, by reading Postgres's
//! own log. Whatever made a change (us, the customer's server, a person with
//! psql), it's in there. The place it keeps in the log is temporary: Postgres
//! forgets it the moment we disconnect, so it can never fill a disk.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail, ensure};
use postgres_protocol::authentication::sasl::{ChannelBinding, ScramSha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::{Instant, timeout, timeout_at};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore, crypto::ring};

use crate::databases::Login;

/// The publication the dashboard keeps: the tables whose changes count.
pub const PUBLICATION: &str = "multivrs_live";
/// How often we say we're still here, and how far we've read.
const REPORT_EVERY: Duration = Duration::from_secs(10);
/// Postgres speaks at least this often, or the connection is gone.
const SILENCE: Duration = Duration::from_secs(90);
const MOST_MESSAGE: usize = 1024 * 1024 * 1024;
/// Rows of one table one commit is remembered by; past it, all of the table.
const MOST_ROWS: usize = 500;

trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

pub struct Relation {
    pub schema: String,
    pub name: String,
    pub columns: Vec<String>,
}

/// A row as text, by column. A value that isn't there is null or unknown.
#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Null,
    /// Too big to repeat, and not changed.
    Same,
    Text(String),
}

pub type Values = Vec<Cell>;

pub enum Rows {
    /// Each row before and after, where there was one and we were told.
    Each(Vec<(Option<Values>, Option<Values>)>),
    /// Too many to list, or the table was emptied.
    Any,
}

/// Everything one transaction changed.
#[derive(Default)]
pub struct Commit {
    pub position: u64,
    pub transaction: u32,
    pub tables: HashMap<u32, (Arc<Relation>, Rows)>,
}

pub struct Follower {
    stream: BufReader<Box<dyn Stream>>,
    relations: HashMap<u32, Arc<Relation>>,
    /// As far as we've read, for Postgres to let go of.
    read: u64,
    report_at: Instant,
    current: Commit,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> anyhow::Result<&'a [u8]> {
        ensure!(self.0.len() >= count, "a message ended early");
        let (taken, rest) = self.0.split_at(count);
        self.0 = rest;
        Ok(taken)
    }

    fn u8(&mut self) -> anyhow::Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> anyhow::Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into()?))
    }

    fn u32(&mut self) -> anyhow::Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into()?))
    }

    fn u64(&mut self) -> anyhow::Result<u64> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into()?))
    }

    fn text(&mut self) -> anyhow::Result<String> {
        let end = self
            .0
            .iter()
            .position(|b| *b == 0)
            .context("text without an end")?;
        let text = String::from_utf8_lossy(self.take(end)?).into_owned();
        self.take(1)?;
        Ok(text)
    }

    fn row(&mut self) -> anyhow::Result<Values> {
        (0..self.u16()?)
            .map(|_| {
                Ok(match self.u8()? {
                    b'n' => Cell::Null,
                    b'u' => Cell::Same,
                    _ => {
                        let length = self.u32()? as usize;
                        Cell::Text(String::from_utf8_lossy(self.take(length)?).into_owned())
                    }
                })
            })
            .collect()
    }
}

/// What Postgres said went wrong: its code and its words.
fn failure(body: &[u8]) -> anyhow::Error {
    let field = |wanted: u8| {
        body.split(|b| *b == 0)
            .find(|field| field.first() == Some(&wanted))
            .map(|field| String::from_utf8_lossy(&field[1..]).into_owned())
            .unwrap_or_default()
    };
    anyhow::anyhow!("{} ({})", field(b'M'), field(b'C'))
}

impl Follower {
    /// Connect and start from now. Postgres waits for transactions already
    /// under way before it answers, which can take as long as they do.
    pub async fn start(login: &Login, database_ca: Option<&str>) -> anyhow::Result<Self> {
        let mut follower = timeout(Duration::from_secs(15), Self::connect(login, database_ca))
            .await
            .context("connecting took too long")??;
        let id: i64 = follower
            .query("SELECT pg_backend_pid()")
            .await?
            .and_then(|pid| pid.parse().ok())
            .context("no process id")?;
        let slot = format!("multivrs_live_{id}");
        let make = format!(
            "CREATE_REPLICATION_SLOT \"{slot}\" TEMPORARY LOGICAL pgoutput (SNAPSHOT 'nothing')"
        );
        timeout(Duration::from_secs(600), follower.query(&make))
            .await
            .context("another transaction has been open too long")??;
        let start = format!(
            "START_REPLICATION SLOT \"{slot}\" LOGICAL 0/0 \
             (proto_version '1', publication_names '{PUBLICATION}')"
        );
        follower.send(b'Q', &cstring(&start)).await?;
        loop {
            match follower.receive().await? {
                (b'W', _) => return Ok(follower),
                (b'E', body) => return Err(failure(&body)),
                _ => {}
            }
        }
    }

    async fn connect(login: &Login, database_ca: Option<&str>) -> anyhow::Result<Self> {
        let live = login.live.as_ref().context("no login for live updates")?;
        let mut socket = TcpStream::connect((login.host.as_str(), login.port)).await?;
        socket.set_nodelay(true)?;
        let stream: Box<dyn Stream> = if login.ssl {
            socket.write_all(&[0, 0, 0, 8, 4, 210, 22, 47]).await?;
            ensure!(socket.read_u8().await? == b'S', "the server has no TLS");
            let path = database_ca.context("DATA_API_DATABASE_CA is needed for live updates")?;
            let mut roots = RootCertStore::empty();
            for certificate in CertificateDer::pem_file_iter(path)? {
                roots.add(certificate?)?;
            }
            let tls = ClientConfig::builder_with_provider(Arc::new(ring::default_provider()))
                .with_safe_default_protocol_versions()?
                .with_root_certificates(roots)
                .with_no_client_auth();
            let name = ServerName::try_from(login.host.clone())?;
            Box::new(
                TlsConnector::from(Arc::new(tls))
                    .connect(name, socket)
                    .await?,
            )
        } else {
            Box::new(socket)
        };
        let mut follower = Self {
            stream: BufReader::with_capacity(64 * 1024, stream),
            relations: HashMap::new(),
            read: 0,
            report_at: Instant::now(),
            current: Commit::default(),
        };
        let mut hello = 196_608_u32.to_be_bytes().to_vec();
        for text in [
            "user",
            &live.user,
            "database",
            &login.database,
            "replication",
            "database",
            "application_name",
            "multivrs-live",
        ] {
            hello.extend(cstring(text));
        }
        hello.push(0);
        let length = hello.len() as u32 + 4;
        follower.stream.write_all(&length.to_be_bytes()).await?;
        follower.stream.write_all(&hello).await?;
        follower.sign_in(live.password.as_bytes()).await?;
        Ok(follower)
    }

    async fn sign_in(&mut self, password: &[u8]) -> anyhow::Result<()> {
        let mut scram = ScramSha256::new(password, ChannelBinding::unsupported());
        loop {
            let (kind, body) = self.receive().await?;
            match kind {
                b'E' => return Err(failure(&body)),
                b'Z' => return Ok(()),
                b'R' => {
                    let mut body = Reader(&body);
                    match body.u32()? {
                        0 => {}
                        10 => {
                            let mut answer = cstring("SCRAM-SHA-256");
                            answer.extend((scram.message().len() as u32).to_be_bytes());
                            answer.extend(scram.message());
                            self.send(b'p', &answer).await?;
                        }
                        11 => {
                            scram.update(body.0)?;
                            let answer = scram.message().to_vec();
                            self.send(b'p', &answer).await?;
                        }
                        12 => scram.finish(body.0)?,
                        other => bail!("the server asks for a sign-in we don't do ({other})"),
                    }
                }
                _ => {}
            }
        }
    }

    async fn send(&mut self, kind: u8, body: &[u8]) -> anyhow::Result<()> {
        let mut message = vec![kind];
        message.extend((body.len() as u32 + 4).to_be_bytes());
        message.extend(body);
        self.stream.write_all(&message).await?;
        Ok(self.stream.flush().await?)
    }

    async fn receive(&mut self) -> anyhow::Result<(u8, Vec<u8>)> {
        let kind = self.stream.read_u8().await?;
        let length = self.stream.read_u32().await? as usize;
        ensure!(
            (4..=MOST_MESSAGE).contains(&length),
            "not a Postgres message"
        );
        let mut body = vec![0; length - 4];
        self.stream.read_exact(&mut body).await?;
        Ok((kind, body))
    }

    /// Run a command and get the first value of its first row.
    async fn query(&mut self, sql: &str) -> anyhow::Result<Option<String>> {
        self.send(b'Q', &cstring(sql)).await?;
        let mut first = None;
        let mut wrong = None;
        loop {
            let (kind, body) = self.receive().await?;
            match kind {
                b'D' if first.is_none() => {
                    let mut body = Reader(&body);
                    body.u16()?;
                    let length = body.u32()?;
                    if length != u32::MAX {
                        first =
                            Some(String::from_utf8_lossy(body.take(length as usize)?).into_owned());
                    }
                }
                b'E' => wrong = Some(failure(&body)),
                b'Z' => return wrong.map_or(Ok(first), Err),
                _ => {}
            }
        }
    }

    async fn report(&mut self) -> anyhow::Result<()> {
        let mut body = vec![b'r'];
        for _ in 0..3 {
            body.extend(self.read.to_be_bytes());
        }
        body.extend([0; 9]);
        self.report_at = Instant::now() + REPORT_EVERY;
        self.send(b'd', &body).await
    }

    /// The next transaction that changed something. Not safe to stop halfway:
    /// give it a task of its own.
    pub async fn next(&mut self) -> anyhow::Result<Commit> {
        let mut heard = Instant::now();
        loop {
            // Waiting for a message's first byte can be left and come back to.
            let kind = match timeout_at(self.report_at, self.stream.read_u8()).await {
                Ok(kind) => kind?,
                Err(_) => {
                    ensure!(heard.elapsed() < SILENCE, "the server went quiet");
                    self.report().await?;
                    continue;
                }
            };
            heard = Instant::now();
            let length = self.stream.read_u32().await? as usize;
            ensure!(
                (4..=MOST_MESSAGE).contains(&length),
                "not a Postgres message"
            );
            let mut body = vec![0; length - 4];
            self.stream.read_exact(&mut body).await?;
            match kind {
                b'd' => {}
                b'E' => return Err(failure(&body)),
                b'c' => bail!("the server ended the stream"),
                _ => continue,
            }
            let mut body = Reader(&body);
            match body.u8()? {
                b'k' => {
                    self.read = self.read.max(body.u64()?);
                    body.u64()?;
                    if body.u8()? == 1 || Instant::now() >= self.report_at {
                        self.report().await?;
                    }
                }
                b'w' => {
                    body.take(24)?;
                    if let Some(commit) = self.change(body)? {
                        self.read = self.read.max(commit.position);
                        if Instant::now() >= self.report_at {
                            self.report().await?;
                        }
                        if !commit.tables.is_empty() {
                            return Ok(commit);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn change(&mut self, mut body: Reader) -> anyhow::Result<Option<Commit>> {
        match body.u8()? {
            b'B' => {
                body.take(16)?;
                self.current = Commit {
                    transaction: body.u32()?,
                    ..Commit::default()
                };
            }
            b'C' => {
                body.take(9)?;
                self.current.position = body.u64()?;
                return Ok(Some(std::mem::take(&mut self.current)));
            }
            b'R' => {
                let id = body.u32()?;
                let schema = body.text()?;
                let name = body.text()?;
                body.u8()?;
                let columns = (0..body.u16()?)
                    .map(|_| {
                        body.u8()?;
                        let name = body.text()?;
                        body.take(8)?;
                        Ok(name)
                    })
                    .collect::<anyhow::Result<_>>()?;
                let relation = Relation {
                    schema,
                    name,
                    columns,
                };
                self.relations.insert(id, Arc::new(relation));
            }
            b'I' => {
                let id = body.u32()?;
                body.u8()?;
                let after = body.row()?;
                self.note(id, None, Some(after))?;
            }
            b'U' => {
                let id = body.u32()?;
                let mut before = None;
                let mut kind = body.u8()?;
                if kind != b'N' {
                    // Only a whole old row ('O') says what the row was.
                    let row = body.row()?;
                    before = (kind == b'O').then_some(row);
                    kind = body.u8()?;
                }
                ensure!(kind == b'N', "a change without its new row");
                let mut after = body.row()?;
                let Some(before) = before else {
                    return self.note(id, None, None).map(|()| None);
                };
                for (now, was) in after.iter_mut().zip(&before) {
                    if *now == Cell::Same {
                        now.clone_from(was);
                    }
                }
                self.note(id, Some(before), Some(after))?;
            }
            b'D' => {
                let id = body.u32()?;
                let kind = body.u8()?;
                let before = body.row()?;
                self.note(id, (kind == b'O').then_some(before), None)?;
            }
            b'T' => {
                let count = body.u32()?;
                body.u8()?;
                for _ in 0..count {
                    let id = body.u32()?;
                    let relation = self.relation(id)?;
                    self.current.tables.insert(id, (relation, Rows::Any));
                }
            }
            _ => {}
        }
        Ok(None)
    }

    fn relation(&self, id: u32) -> anyhow::Result<Arc<Relation>> {
        self.relations
            .get(&id)
            .cloned()
            .context("a table we weren't told about")
    }

    fn note(
        &mut self,
        id: u32,
        before: Option<Values>,
        after: Option<Values>,
    ) -> anyhow::Result<()> {
        let relation = self.relation(id)?;
        let (_, rows) = self
            .current
            .tables
            .entry(id)
            .or_insert_with(|| (relation, Rows::Each(Vec::new())));
        if let Rows::Each(list) = rows {
            // An update or delete that doesn't say what was there before
            // could have been about any row.
            if list.len() >= MOST_ROWS || (before.is_none() && after.is_none()) {
                *rows = Rows::Any;
            } else {
                list.push((before, after));
            }
        }
        Ok(())
    }
}

fn cstring(text: &str) -> Vec<u8> {
    let mut bytes: Vec<u8> = text.bytes().filter(|b| *b != 0).collect();
    bytes.push(0);
    bytes
}
