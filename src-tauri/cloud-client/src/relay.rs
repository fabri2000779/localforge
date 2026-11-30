//! Shared relay helpers (URL derivation, percent-encoding, jittered reconnect backoff)
//! reused across desktop, mobile, and agent clients.

use rand::RngExt;
use std::time::Duration;

/// Host part of the api origin (scheme stripped); falls back to the production host.
pub fn ws_host(api_origin: &str) -> String {
    api_origin
        .strip_prefix("https://")
        .or_else(|| api_origin.strip_prefix("http://"))
        .unwrap_or("api.localforge.gg")
        .to_string()
}

/// RFC 3986 unreserved percent-encoding for relay query parameters (JWT, device id).
pub fn urlencoded(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Exponential backoff with ±20% jitter: 250ms → 500ms → 1s → 2s → 4s → 8s → 16s → 30s cap.
#[derive(Debug, Default)]
pub struct Backoff {
    attempt: u32,
}

impl Backoff {
    pub fn new() -> Self {
        Self { attempt: 0 }
    }

    pub fn reset(&mut self) {
        self.attempt = 0;
    }

    pub fn next_delay(&mut self) -> Duration {
        let base_ms: u64 = match self.attempt {
            0 => 250,
            1 => 500,
            2 => 1_000,
            3 => 2_000,
            4 => 4_000,
            5 => 8_000,
            6 => 16_000,
            _ => 30_000,
        };
        self.attempt = (self.attempt + 1).min(7);
        let jitter: f64 = rand::rng().random_range(-0.2..0.2);
        let ms = (base_ms as f64 * (1.0 + jitter)).max(100.0);
        Duration::from_millis(ms as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_https() {
        assert_eq!(ws_host("https://api.localforge.gg"), "api.localforge.gg");
    }

    #[test]
    fn strips_http_for_local_dev() {
        assert_eq!(ws_host("http://localhost:8787"), "localhost:8787");
    }

    #[test]
    fn falls_back_when_no_scheme() {
        assert_eq!(ws_host("api.localforge.gg"), "api.localforge.gg");
    }

    #[test]
    fn percent_encodes_query_values() {
        assert_eq!(urlencoded("abc-123_~."), "abc-123_~.");
        assert_eq!(urlencoded("a+b=c/d"), "a%2Bb%3Dc%2Fd");
    }

    #[test]
    fn backoff_clamps_and_resets() {
        let mut b = Backoff::new();
        for _ in 0..10 {
            let d = b.next_delay();
            assert!(d >= Duration::from_millis(100) && d <= Duration::from_millis(36_000));
        }
        b.reset();
        let first = b.next_delay();
        assert!(first <= Duration::from_millis(310));
    }
}
