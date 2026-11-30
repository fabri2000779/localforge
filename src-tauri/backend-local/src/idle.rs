//! Optional per-server idle auto-stop (hibernation).
//!
//! Disabled by default (`server.idle_stop_minutes == None`). Only acts on running servers
//! whose `idle_stop_minutes` is explicitly set to `Some(m)` (with `m > 0`) and whose game
//! supports player roster queries (`players::supports`). Sends an in-game 1-minute warning
//! before gracefully stopping the container.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use localforge_core::backend::NodeBackend;
use localforge_core::types::ServerStatus;

const TICK_SECS: u64 = 60;
const WARNING_LEAD_SECS: u64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IdleDecision {
    Continue,
    Warn,
    Stop,
}

fn evaluate_idle_action(elapsed_secs: u64, limit_mins: u32, warned: bool) -> IdleDecision {
    if limit_mins == 0 {
        return IdleDecision::Continue;
    }
    let limit_secs = u64::from(limit_mins) * 60;
    if elapsed_secs >= limit_secs {
        IdleDecision::Stop
    } else if !warned && limit_mins >= 2 && elapsed_secs + WARNING_LEAD_SECS >= limit_secs {
        IdleDecision::Warn
    } else {
        IdleDecision::Continue
    }
}

struct IdleTracker {
    empty_since: Instant,
    warned: bool,
    configured_minutes: u32,
}

static IDLE_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);

/// Spawn the optional idle-stop watcher once per process.
pub fn spawn_idle_watcher(backend: Arc<dyn NodeBackend>) {
    if IDLE_WATCHER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let mut trackers: HashMap<String, IdleTracker> = HashMap::new();
        loop {
            tokio::time::sleep(Duration::from_secs(TICK_SECS)).await;

            let Ok(servers) = backend.list_servers().await else {
                continue;
            };

            let active_ids: std::collections::HashSet<String> = servers
                .iter()
                .filter(|s| {
                    s.status == ServerStatus::Running
                        && s.idle_stop_minutes.is_some_and(|m| m > 0)
                        && crate::players::supports(&s.game_type.0)
                })
                .map(|s| s.id.clone())
                .collect();
            trackers.retain(|id, _| active_ids.contains(id));

            let now = Instant::now();
            for s in servers {
                let Some(limit_mins) = s.idle_stop_minutes.filter(|&m| m > 0) else {
                    continue;
                };
                if s.status != ServerStatus::Running || !crate::players::supports(&s.game_type.0) {
                    continue;
                }

                // Never stop on a transient probe error — only count confirmed 0-player readings.
                let Ok(players) = backend.list_players(&s.id).await else {
                    continue;
                };

                if !players.is_empty() {
                    trackers.remove(&s.id);
                    continue;
                }

                let entry = trackers.entry(s.id.clone()).or_insert_with(|| IdleTracker {
                    empty_since: now,
                    warned: false,
                    configured_minutes: limit_mins,
                });
                if entry.configured_minutes != limit_mins {
                    entry.empty_since = now;
                    entry.warned = false;
                    entry.configured_minutes = limit_mins;
                }

                let elapsed_secs = now.saturating_duration_since(entry.empty_since).as_secs();
                match evaluate_idle_action(elapsed_secs, limit_mins, entry.warned) {
                    IdleDecision::Continue => {}
                    IdleDecision::Warn => {
                        entry.warned = true;
                        let _ = backend
                            .send_command(
                                &s.id,
                                "say [LocalForge] No players online — auto-stopping in 1 minute to save resources.",
                            )
                            .await;
                    }
                    IdleDecision::Stop => {
                        tracing::info!(
                            "[idle] stopping server '{}' ({}) after {}m with 0 players",
                            s.name,
                            s.id,
                            limit_mins
                        );
                        let _ = backend
                            .send_command(
                                &s.id,
                                "say [LocalForge] Auto-stopping idle server now.",
                            )
                            .await;
                        if let Err(e) = backend.stop_server(&s.id).await {
                            tracing::warn!("[idle] failed to stop {}: {e}", s.id);
                        } else {
                            trackers.remove(&s.id);
                        }
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_zero_never_triggers() {
        assert_eq!(evaluate_idle_action(9999, 0, false), IdleDecision::Continue);
    }

    #[test]
    fn warns_one_minute_before_stop_then_stops() {
        // 15-minute limit = 900s.
        assert_eq!(evaluate_idle_action(600, 15, false), IdleDecision::Continue);
        assert_eq!(evaluate_idle_action(840, 15, false), IdleDecision::Warn);
        assert_eq!(evaluate_idle_action(840, 15, true), IdleDecision::Continue);
        assert_eq!(evaluate_idle_action(900, 15, true), IdleDecision::Stop);
    }

    #[test]
    fn one_minute_limit_stops_directly_without_separate_warning() {
        assert_eq!(evaluate_idle_action(30, 1, false), IdleDecision::Continue);
        assert_eq!(evaluate_idle_action(60, 1, false), IdleDecision::Stop);
    }
}
