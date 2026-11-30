//! Player administration adapters. Minecraft Java only for now, via the console (`list` +
//! log parsing; kick/ban/pardon/op/deop). Names and reasons may come from a sub-user, so
//! control characters are stripped before they reach the console.

use crate::docker::DockerManager;
use localforge_core::types::{Player, PlayerAction};
use std::time::Duration;

/// Games whose player roster + moderation we currently support.
pub fn supports(game_type: &str) -> bool {
    matches!(game_type, "minecraft-java")
}

/// Send `list` and parse the fresh response from the log (ignoring stale `players online:` lines
/// that were already present before `list` was sent).
pub async fn list_players_mc(docker: &DockerManager, cid: &str) -> Result<Vec<Player>, String> {
    let before = docker.get_logs(cid, 60).await.unwrap_or_default();
    docker
        .send_stdin(cid, "list\n")
        .await
        .map_err(|e| e.to_string())?;
    // Poll: a busy server can take well over 700 ms to answer; give up after ~2 s.
    let mut latest_lines = Vec::new();
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let lines = docker.get_logs(cid, 60).await.map_err(|e| e.to_string())?;
        if let Some(players) = find_fresh_list_output(&before, &lines) {
            return Ok(players);
        }
        latest_lines = lines;
    }
    Ok(parse_list_output_opt(&latest_lines).unwrap_or_default())
}

/// Extract only log lines appended after `before` and parse any `players online:` line among them.
fn find_fresh_list_output(before: &[String], after: &[String]) -> Option<Vec<Player>> {
    let max_overlap = before.len().min(after.len());
    let mut overlap = 0usize;
    for k in (1..=max_overlap).rev() {
        if before[before.len() - k..] == after[..k] {
            overlap = k;
            break;
        }
    }
    parse_list_output_opt(&after[overlap..])
}

/// Apply a moderation action via the Minecraft console.
pub async fn player_action_mc(
    docker: &DockerManager,
    cid: &str,
    action: &PlayerAction,
) -> Result<(), String> {
    let cmd = match action {
        PlayerAction::Kick { name, reason } => with_reason("kick", name, reason.as_deref()),
        PlayerAction::Ban { name, reason } => with_reason("ban", name, reason.as_deref()),
        PlayerAction::Unban { name } => format!("pardon {}", token(name)),
        PlayerAction::Op { name } => format!("op {}", token(name)),
        PlayerAction::Deop { name } => format!("deop {}", token(name)),
    };
    if cmd.trim().is_empty() || token_is_empty(action) {
        return Err("player name is required".into());
    }
    docker
        .send_stdin(cid, &format!("{cmd}\n"))
        .await
        .map_err(|e| e.to_string())
}

fn token_is_empty(action: &PlayerAction) -> bool {
    let name = match action {
        PlayerAction::Kick { name, .. }
        | PlayerAction::Ban { name, .. }
        | PlayerAction::Unban { name }
        | PlayerAction::Op { name }
        | PlayerAction::Deop { name } => name,
    };
    token(name).is_empty()
}

/// `verb <name>` plus a sanitized reason when present.
fn with_reason(verb: &str, name: &str, reason: Option<&str>) -> String {
    match reason {
        Some(r) if !sanitize_reason(r).is_empty() => {
            format!("{verb} {} {}", token(name), sanitize_reason(r))
        }
        _ => format!("{verb} {}", token(name)),
    }
}

/// A single console token: whitespace and control chars dropped so it can't break out.
fn token(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect()
}

/// A free-text reason: keep spaces, but neutralize newlines/control chars.
fn sanitize_reason(s: &str) -> String {
    s.chars()
        .map(|c| if c == '\n' || c == '\r' || c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

/// Most recent `... players online: A, B` line, or `None` when no response is present yet.
fn parse_list_output_opt(lines: &[String]) -> Option<Vec<Player>> {
    const MARKER: &str = "players online:";
    for line in lines.iter().rev() {
        if let Some(idx) = line.find(MARKER) {
            let names = &line[idx + MARKER.len()..];
            return Some(
                names
                    .split(',')
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| Player {
                        name: s.to_string(),
                        id: None,
                    })
                    .collect(),
            );
        }
    }
    None
}

#[cfg(test)]
fn parse_list_output(lines: &[String]) -> Vec<Player> {
    parse_list_output_opt(lines).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_names() {
        let lines = vec![
            "[12:00:00] [Server thread/INFO]: Starting".to_string(),
            "[12:01:00] [Server thread/INFO]: There are 3 of a max of 20 players online: Alice, Bob, Carol".to_string(),
        ];
        let players = parse_list_output(&lines);
        assert_eq!(players.len(), 3);
        assert_eq!(players[0].name, "Alice");
        assert_eq!(players[2].name, "Carol");
    }

    #[test]
    fn empty_when_nobody_online() {
        let lines = vec![
            "[12:01:00] [Server thread/INFO]: There are 0 of a max of 20 players online:".to_string(),
        ];
        assert!(parse_list_output(&lines).is_empty());
    }

    #[test]
    fn takes_the_most_recent_line() {
        let lines = vec![
            "There are 1 of a max of 20 players online: Old".to_string(),
            "There are 2 of a max of 20 players online: New1, New2".to_string(),
        ];
        let players = parse_list_output(&lines);
        assert_eq!(players.len(), 2);
        assert_eq!(players[0].name, "New1");
    }

    #[test]
    fn token_strips_injection() {
        assert_eq!(token("Alice\nop Mallory"), "AliceopMallory".to_string());
        assert!(!token("a\nb").contains('\n'));
        assert!(!token("a\r\nop x").contains(char::is_whitespace));
    }

    #[test]
    fn reason_keeps_spaces_but_not_newlines() {
        assert_eq!(sanitize_reason("being  rude"), "being  rude".to_string());
        assert!(!sanitize_reason("rude\nop Mallory").contains('\n'));
    }

    #[test]
    fn fresh_list_ignores_stale_roster_until_new_line_arrives() {
        let before = vec![
            "[12:00:00] There are 2 of a max of 20 players online: Alice, Bob".to_string(),
            "[12:00:05] Alice left the game".to_string(),
        ];
        // Server hasn't printed the new `list` response yet — must return None, not stale [Alice, Bob].
        assert!(find_fresh_list_output(&before, &before).is_none());

        // New response arrives at the bottom of the window.
        let mut after = before.clone();
        after.push("[12:00:10] There are 1 of a max of 20 players online: Bob".to_string());
        let players = find_fresh_list_output(&before, &after).unwrap();
        assert_eq!(players.len(), 1);
        assert_eq!(players[0].name, "Bob");
    }
}
