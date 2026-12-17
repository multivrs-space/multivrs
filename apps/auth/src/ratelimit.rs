use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Fixed-window counters per key, held in memory by each task. The edge rate
/// limits in front of the service are the first line; this one catches what
/// gets through, per account as well as per address.
#[derive(Default)]
pub struct RateLimiter {
    windows: Mutex<HashMap<String, (Instant, u32)>>,
}

impl RateLimiter {
    /// True when the request may go ahead.
    pub fn allow(&self, key: &str, limit: u32, window: Duration) -> bool {
        let now = Instant::now();
        let mut windows = self.windows.lock().expect("rate limiter lock");
        if windows.len() > 100_000 {
            windows.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(3600));
        }
        let entry = windows.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= limit
    }
}

pub const MINUTE: Duration = Duration::from_secs(60);
pub const TEN_MINUTES: Duration = Duration::from_secs(600);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_past_the_limit() {
        let limiter = RateLimiter::default();
        assert!((0..3).all(|_| limiter.allow("k", 3, MINUTE)));
        assert!(!limiter.allow("k", 3, MINUTE));
        assert!(limiter.allow("other", 3, MINUTE));
    }
}
