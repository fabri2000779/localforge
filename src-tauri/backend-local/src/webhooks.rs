//! Host-side webhooks (Discord / Slack / generic) stored in `<data_root>/webhooks.json`.
//! The host POSTs directly, so the (secret-bearing) URL never reaches the cloud. Best-effort.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use localforge_core::types::{CrashEvent, CrashEventKind, WebhookConfig, WebhookKind};
use serde_json::json;

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn store_path(data_root: &Path) -> PathBuf {
    data_root.join("webhooks.json")
}

pub fn load(data_root: &Path) -> Vec<WebhookConfig> {
    match std::fs::read_to_string(store_path(data_root)) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn save(data_root: &Path, list: &[WebhookConfig]) -> std::io::Result<()> {
    let p = store_path(data_root);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = p.with_extension(format!("json.tmp-{}", uuid::Uuid::new_v4()));
    let body = serde_json::to_string_pretty(list)?;
    if let Err(e) = std::fs::write(&tmp, body) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&tmp, &p) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// Reject non-HTTP(S) schemes and private/loopback/link-local/metadata hosts (SSRF defence).
pub fn validate_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|e| format!("invalid webhook URL: {e}"))?;
    match url.scheme() {
        "https" | "http" => {}
        other => return Err(format!("unsupported webhook scheme '{other}' (use https://)")),
    }
    let host = url
        .host_str()
        .ok_or_else(|| "webhook URL must include a host".to_string())?;
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata.google.internal"
    {
        return Err(format!("refusing private/local webhook host '{host}'"));
    }
    // Strip IPv6 brackets when parsing literal IPs.
    let ip_candidate = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(format!("refusing non-public webhook IP '{ip}'"));
        }
    }
    Ok(url)
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    let is_cgnat = o[0] == 100 && (o[1] & 0b1100_0000) == 64; // 100.64.0.0/10
    !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || is_cgnat
        || o[0] == 0)
}

fn is_public_v6(v6: Ipv6Addr) -> bool {
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_public_v4(mapped);
    }
    let seg0 = v6.segments()[0];
    let is_ula = (seg0 & 0xfe00) == 0xfc00; // fc00::/7
    let is_link_local = (seg0 & 0xffc0) == 0xfe80; // fe80::/10
    !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || is_ula || is_link_local)
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

/// Validate URL syntactically and verify every resolved DNS address is a public IP.
async fn validate_url_and_dns(raw: &str) -> Result<reqwest::Url, String> {
    let url = validate_url(raw)?;
    let host = url.host_str().unwrap_or("");
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("failed to resolve webhook host: {e}"))?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if !is_public_ip(addr.ip()) {
            return Err(format!(
                "webhook host '{host}' resolved to non-public IP {}",
                addr.ip()
            ));
        }
    }
    if !saw_any {
        return Err(format!("webhook host '{host}' resolved to no addresses"));
    }
    Ok(url)
}

pub fn upsert(data_root: &Path, hook: WebhookConfig) -> std::io::Result<()> {
    validate_url(&hook.url)
        .map_err(|msg| std::io::Error::new(std::io::ErrorKind::InvalidInput, msg))?;
    let mut list = load(data_root);
    if let Some(slot) = list.iter_mut().find(|h| h.id == hook.id) {
        *slot = hook;
    } else {
        list.push(hook);
    }
    save(data_root, &list)
}

pub fn remove(data_root: &Path, id: &str) -> std::io::Result<()> {
    let mut list = load(data_root);
    list.retain(|h| h.id != id);
    save(data_root, &list)
}

pub fn set_enabled(data_root: &Path, id: &str, enabled: bool) -> std::io::Result<()> {
    let mut list = load(data_root);
    if let Some(h) = list.iter_mut().find(|h| h.id == id) {
        h.enabled = enabled;
    }
    save(data_root, &list)
}

fn client() -> &'static reqwest::Client {
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("LocalForge")
            // Refuse redirects so a public URL cannot 302 into localhost / cloud metadata.
            .redirect(reqwest::redirect::Policy::none())
            // Explicit rustls config (built with `rustls-no-provider`), as in cloud-client/backend-remote.
            .use_preconfigured_tls(webpki_tls_config())
            .build()
            .expect("reqwest client build")
    })
}

/// rustls config with the bundled Mozilla roots; installs ring first (idempotent).
fn webpki_tls_config() -> rustls::ClientConfig {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth()
}

/// The human-facing line for a crash event.
fn message_for(ev: &CrashEvent) -> String {
    match ev.kind {
        CrashEventKind::Crashed => format!("🔴 **{}** crashed unexpectedly.", ev.server_name),
        CrashEventKind::Restarted => {
            format!("🟢 **{}** was auto-restarted after a crash.", ev.server_name)
        }
        CrashEventKind::Backoff => format!(
            "⛔ **{}** has crashed repeatedly — auto-restart paused. Check the server.",
            ev.server_name
        ),
    }
}

/// Per-kind JSON body for a crash event.
fn payload_for(kind: WebhookKind, msg: &str, ev: &CrashEvent) -> serde_json::Value {
    match kind {
        WebhookKind::Discord => {
            let mut content = msg.to_string();
            if !ev.log_tail.is_empty() {
                let tail: String = ev.log_tail.join("\n").chars().take(1500).collect();
                content.push_str(&format!("\n```\n{tail}\n```"));
            }
            json!({ "username": "LocalForge", "content": content })
        }
        WebhookKind::Slack => json!({ "text": msg }),
        WebhookKind::Generic => json!({ "message": msg, "event": ev }),
    }
}

/// POST `ev` to every enabled webhook (best-effort). Called from the watcher.
pub async fn dispatch_event(data_root: &Path, ev: &CrashEvent) {
    let hooks: Vec<WebhookConfig> = load(data_root).into_iter().filter(|h| h.enabled).collect();
    if hooks.is_empty() {
        return;
    }
    let msg = message_for(ev);
    let client = client();
    for h in hooks {
        if let Err(e) = validate_url_and_dns(&h.url).await {
            tracing::warn!("[webhooks] blocked unsafe URL for '{}': {e}", h.name);
            continue;
        }
        let body = payload_for(h.kind, &msg, ev);
        let res = client
            .post(&h.url)
            .json(&body)
            .send()
            .await
            .and_then(|r| r.error_for_status());
        if let Err(e) = res {
            tracing::warn!("[webhooks] POST to '{}' failed: {e}", h.name);
        }
    }
}

/// Send a test message to verify a webhook (the UI "Test" button).
pub async fn test(url: &str, kind: WebhookKind) -> Result<(), String> {
    let valid_url = validate_url_and_dns(url).await?;
    let msg = "✅ LocalForge test alert — webhooks are working.";
    let body = match kind {
        WebhookKind::Discord => json!({ "username": "LocalForge", "content": msg }),
        WebhookKind::Slack => json!({ "text": msg }),
        WebhookKind::Generic => json!({ "message": msg, "test": true }),
    };
    client()
        .post(valid_url)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_public_https_webhook() {
        assert!(validate_url("https://discord.com/api/webhooks/123/abc").is_ok());
        assert!(validate_url("https://hooks.slack.com/services/T0/B0/XX").is_ok());
    }

    #[test]
    fn rejects_private_and_metadata_urls() {
        assert!(validate_url("http://127.0.0.1:7878/v1/health").is_err());
        assert!(validate_url("http://localhost:8080/hook").is_err());
        assert!(validate_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_url("http://10.0.0.5/internal").is_err());
        assert!(validate_url("http://192.168.1.1/admin").is_err());
        assert!(validate_url("http://[::1]:8080/").is_err());
        assert!(validate_url("http://[::ffff:127.0.0.1]/").is_err());
        assert!(validate_url("file:///etc/passwd").is_err());
    }
}
