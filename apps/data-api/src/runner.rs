//! Starts the sandboxes that hold people's functions, for the data API. It
//! runs on its own so that nothing worth stealing is on the same machine: no
//! database logins, no keys, only the code itself.

use anyhow::Context;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().init();
    let set = |name: &str| std::env::var(name).with_context(|| format!("{name} is required"));
    multivrs_data_api::serve_runner(
        &set("RUNNER_LISTEN")?,
        set("RUNNER_TOKEN")?,
        &set("RUNNER_DENO")?,
    )
    .await
}
