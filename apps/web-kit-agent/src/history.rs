//! Narrow, read-only parser for desktop rollouts. The format is not a stable API.
//! Only accept a complete user turn from the approved directory and thread.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
pub fn desktop(s: &str) -> bool {
    matches!(s, "Codex Desktop" | "codex_desktop" | "codex-desktop")
}
pub fn crossed(used: u64, window: u64) -> bool {
    window > 0 && used >= window.div_ceil(2)
}
fn bounded(s: &str, limit: usize) -> String {
    if s.len() <= limit {
        return s.to_owned();
    }
    let mut end = limit;
    while !s.is_char_boundary(end) {
        end -= 1
    }
    format!("{}… [truncated]", &s[..end])
}
fn turn_text(item: &Value) -> String {
    item["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "text" || part["type"] == "Text")
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub thread: String,
    pub turn: String,
    pub original_request: String,
    pub latest_request: String,
    pub latest_result: String,
    pub checkpoint_only: bool,
    pub used: u64,
    pub capacity: u64,
    pub completed_ms: i64,
    pub model: String,
    pub provider: String,
    pub sandbox: String,
    pub active: bool,
    pub time_ms: i64,
}
impl Snapshot {
    pub fn eligible(&self, since: i64) -> bool {
        self.completed_ms >= since
            && self.time_ms >= since
            && self.completed_ms > 0
            && !self.active
            && !self.latest_request.trim().is_empty()
            && !self.latest_result.trim().is_empty()
            && !self.model.is_empty()
            && !self.provider.is_empty()
            && !self.sandbox.is_empty()
            && crossed(self.used, self.capacity)
    }
}

fn when(line: &Value) -> Result<i64> {
    let t = OffsetDateTime::parse(
        line["timestamp"].as_str().context("missing time")?,
        &Rfc3339,
    )?;
    Ok((t.unix_timestamp_nanos() / 1_000_000) as i64)
}
pub fn read(path: &Path, id: &str, origin: &str, root: &Path, since: i64) -> Result<Snapshot> {
    let file = File::open(path)?;
    ensure!(
        file.metadata()?.len() <= 128 * 1024 * 1024,
        "Large transcript. Skipping automatic continuation"
    );
    parse(BufReader::new(file), id, origin, root, since)
}
fn parse(mut r: impl BufRead, id: &str, origin: &str, root: &Path, since: i64) -> Result<Snapshot> {
    let mut s = Snapshot::default();
    let mut raw = Vec::new();
    let mut context = false;
    let mut user = String::new();
    let mut finished = false;
    let mut generated = origin == crate::rpc::NAME;
    let mut delegated = false;
    loop {
        raw.clear();
        if r.read_until(b'\n', &mut raw)? == 0 {
            break;
        }
        ensure!(raw.last() == Some(&b'\n'), "incomplete record");
        let v: Value = serde_json::from_slice(&raw)?;
        let p = &v["payload"];
        let t = v["type"].as_str().unwrap_or("");
        if s.thread.is_empty() || t == "session_meta" {
            ensure!(
                t == "session_meta"
                    && uuid(id)
                    && p["id"] == id
                    && p["originator"] == origin
                    && matches!(
                        p["source"].as_str(),
                        Some("vscode" | "appServer" | "app_server")
                    )
                    && p["parent_thread_id"].is_null()
                    && p["forked_from_id"].is_null()
                    && (p["thread_source"].is_null() || p["thread_source"] == "user")
                    && (s.thread.is_empty() || p["model_provider"] == s.provider),
                "unmatched thread metadata"
            );
            verify_cwd(p, root)?;
            s.thread = id.to_string();
            s.provider = p["model_provider"].as_str().unwrap_or_default().into();
            continue;
        }
        if t == "turn_context" && s.active {
            verify_cwd(p, root)?;
            ensure!(p["turn_id"] == s.turn, "mismatched turn context");
            s.model = p["model"].as_str().unwrap_or_default().to_owned();
            // Never carry over unrestricted execution. Unknown modes cannot authorize a write.
            s.sandbox = match p.pointer("/sandbox_policy/type").and_then(Value::as_str) {
                Some("workspace-write") => "workspace-write",
                Some("read-only") => "read-only",
                Some("danger-full-access") => "workspace-write",
                _ => "",
            }
            .into();
            if p.pointer("/collaboration_mode/mode")
                .is_some_and(|v| v == "plan")
            {
                s.sandbox = "read-only".into()
            }
            context = true;
            continue;
        }
        if t != "event_msg" {
            continue;
        }
        match p["type"].as_str().unwrap_or("") {
            "task_started" | "turn_started" => {
                let turn = p["turn_id"].as_str().context("no turn id")?;
                ensure!(uuid(turn), "unknown turn format");
                let attribution = &p["turn_attribution"];
                delegated = !attribution["parent_turn_id"].is_null()
                    || !attribution["initiating_agent_path"].is_null()
                    || !p["parent_turn_id"].is_null();
                s.turn = turn.into();
                s.active = true;
                s.used = 0;
                s.capacity = 0;
                s.completed_ms = 0;
                s.time_ms = when(&v)?;
                s.latest_result.clear();
                s.checkpoint_only = false;
                user.clear();
                context = false;
                finished = false;
            }
            "turn_aborted" | "task_aborted" | "error" | "thread_rolled_back" => {
                s.active = false;
                s.original_request.clear();
                s.completed_ms = 0;
                finished = false;
            }
            _ if !s.active => continue,
            "item_completed" if p["item"]["type"] == "UserMessage" && p["turn_id"] == s.turn => {
                user = turn_text(&p["item"]);
            }
            "user_message" => {
                if p["turn_id"].as_str().is_some_and(|tid| tid != s.turn) {
                    continue;
                }
                if let Some(text) = p["message"].as_str() {
                    user = text.to_owned()
                }
            }
            // Codex can replay old usage and compact context *before* the new
            // request. Those samples belong to startup, not this user turn.
            "token_count" if context && !user.trim().is_empty() => {
                if p["turn_id"].as_str().is_some_and(|tid| tid != s.turn) {
                    continue;
                }
                if let (Some(used), Some(window)) = (
                    p.pointer("/info/last_token_usage/total_tokens")
                        .and_then(Value::as_u64),
                    p.pointer("/info/model_context_window")
                        .and_then(Value::as_u64),
                ) {
                    if window != 0 && !crossed(s.used, s.capacity) {
                        s.used = used;
                        s.capacity = window;
                    }
                }
            }
            "task_complete" | "turn_complete" => {
                ensure!(p["turn_id"] == s.turn, "wrong turn completed");
                s.active = false;
                if generated || delegated {
                    // Never treat a generated or delegated task as a human request.
                    generated = false;
                    continue;
                }
                if s.time_ms < since || !context || user.trim().is_empty() {
                    continue;
                }
                if s.original_request.is_empty() {
                    s.original_request = bounded(&user, 4096)
                }
                s.latest_request = bounded(&user, 6144);
                let result = p["last_agent_message"].as_str().unwrap_or("");
                s.checkpoint_only = ["WEB_KIT_DONE", "WEB_KIT_BLOCKED", "WEB_KIT_STOP"]
                    .iter()
                    .any(|marker| result.trim_end().ends_with(marker));
                s.latest_result = bounded(result, 8192);
                s.completed_ms = when(&v)?;
                finished = true;
            }
            _ => {}
        }
    }
    if !finished {
        s.completed_ms = 0;
    }
    Ok(s)
}
fn verify_cwd(p: &Value, root: &Path) -> Result<()> {
    let cwd = Path::new(p["cwd"].as_str().context("no workspace")?);
    ensure!(
        cwd.is_absolute() && dunce::canonicalize(cwd)? == root,
        "workspace mismatch"
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    const DESKTOP: &str = "Codex Desktop";
    const THREAD: &str = "01a29845-79c3-7611-a8a0-f0c050839330";
    const FIRST: &str = "01a29845-79c3-7611-a8a0-f0c050839331";
    const SECOND: &str = "01a29845-79c3-7611-a8a0-f0c050839332";

    fn root() -> PathBuf {
        dunce::canonicalize(env!("CARGO_MANIFEST_DIR")).unwrap()
    }

    fn transcript(origin: &str, events: &[Value]) -> Vec<u8> {
        let meta = json!({"type":"session_meta","payload":{"id":THREAD,"originator":origin,
            "source":"appServer","cwd":root(),"model_provider":"fixture"}});
        let mut bytes = vec![];
        for record in std::iter::once(&meta).chain(events) {
            serde_json::to_writer(&mut bytes, record).unwrap();
            bytes.push(b'\n');
        }
        bytes
    }

    fn turn(id: &str, text: &str, used: u64) -> Vec<Value> {
        let sec = if id == FIRST { 2 } else { 4 };
        vec![
            json!({"type":"event_msg","timestamp":format!("1970-01-01T00:00:0{sec}Z"),
                "payload":{"type":"task_started","turn_id":id}}),
            json!({"type":"turn_context","payload":{"turn_id":id,"cwd":root(),"model":"fixture",
                "sandbox_policy":{"type":"workspace-write"}}}),
            json!({"type":"event_msg","payload":{"type":"user_message","turn_id":id,"message":text}}),
            json!({"type":"event_msg","payload":{"type":"token_count","turn_id":id,"info":{
                "last_token_usage":{"total_tokens":used},"total_token_usage":{"total_tokens":80000},
                "model_context_window":10000}}}),
            json!({"type":"event_msg","timestamp":format!("1970-01-01T00:00:0{}Z",sec+1),
                "payload":{"type":"task_complete","turn_id":id,"last_agent_message":"Progress"}}),
        ]
    }

    fn snapshot(origin: &str, events: &[Value], since: i64) -> Snapshot {
        let raw = transcript(origin, events);
        parse(&raw[..], THREAD, origin, &root(), since).unwrap()
    }

    #[test]
    fn missing_or_partial_records_cannot_trigger_a_handoff() {
        let events = turn(FIRST, "Build", 5000);
        for i in 0..events.len() {
            let mut missing = events.clone();
            missing.remove(i);
            assert!(!snapshot(DESKTOP, &missing, 0).eligible(0));
        }
        let mut raw = transcript(DESKTOP, &events);
        raw.extend_from_slice(br#"{"type":"event_msg","payload":"#);
        assert!(parse(&raw[..], THREAD, DESKTOP, &root(), 0).is_err());
    }

    #[test]
    fn new_or_aborted_turn_supersedes_previous_completion() {
        let mut events = turn(FIRST, "Build", 6000);
        events.extend(turn(SECOND, "Revise", 7000).into_iter().take(4));
        let running = snapshot(DESKTOP, &events, 0);
        assert!(running.active && !running.eligible(0));
        events.push(json!({"type":"event_msg","payload":{"type":"turn_aborted","turn_id":SECOND}}));
        let aborted = snapshot(DESKTOP, &events, 0);
        assert!(!aborted.active && !aborted.eligible(0));
    }

    #[test]
    fn thread_and_both_workspace_records_must_match() {
        let mut events = turn(FIRST, "Build", 5000);
        let raw = transcript(DESKTOP, &events);
        let other = root().join("src");
        assert!(parse(&raw[..], SECOND, DESKTOP, &root(), 0).is_err());
        assert!(parse(&raw[..], THREAD, DESKTOP, &other, 0).is_err());
        events[1]["payload"]["cwd"] = json!(other);
        let changed = transcript(DESKTOP, &events);
        assert!(parse(&changed[..], THREAD, DESKTOP, &root(), 0).is_err());
    }

    #[test]
    fn pre_activation_and_generated_prompts_never_become_user_scope() {
        // The first turn spans activation at 2500 ms. The agent's own initial
        // prompt must also be ignored even when it began after activation.
        for (origin, since) in [(DESKTOP, 2500), (crate::rpc::NAME, 0)] {
            let mut events = turn(FIRST, "Old request or generated handoff", 8000);
            assert!(!snapshot(origin, &events, since).eligible(since));
            events.extend(turn(SECOND, "User follow-up", 5000));
            let next = snapshot(origin, &events, since);
            assert!(next.eligible(since));
            assert_eq!(next.original_request, "User follow-up");
            assert_eq!(next.latest_request, next.original_request);
        }
    }

    #[test]
    fn ignore_cumulative_usage_and_delayed_events_from_the_previous_turn() {
        let earlier = turn(FIRST, "Old", 6000);
        let mut events = earlier.clone();
        events.extend(turn(SECOND, "Current", 4999));
        let end = events.len() - 1;
        events.splice(end..end, earlier[2..4].iter().cloned());
        let latest = snapshot(DESKTOP, &events, 0);
        assert_eq!(latest.latest_request, "Current");
        assert_eq!(latest.used, 4999);
        assert!(!latest.eligible(0));
    }

    #[test]
    fn plan_mode_stays_read_only_and_preserves_a_mid_turn_crossing() {
        let mut events = turn(FIRST, "Plan only", 5000);
        events[1]["payload"]["collaboration_mode"] = json!({"mode":"plan"});
        events.insert(4, turn(FIRST, "", 1200)[3].clone());
        let plan = snapshot(DESKTOP, &events, 0);
        assert_eq!(plan.sandbox, "read-only");
        assert_eq!(plan.used, 5000);
        assert!(plan.eligible(0));
    }

    #[test]
    fn terminal_markers_survive_truncation_and_do_not_leak_to_later_turns() {
        for marker in ["WEB_KIT_DONE", "WEB_KIT_BLOCKED", "WEB_KIT_STOP"] {
            let mut events = turn(FIRST, "Build", 6000);
            let result = format!("{}\n{marker}\n", "界".repeat(3000));
            events[4]["payload"]["last_agent_message"] = json!(result);
            let first = snapshot(DESKTOP, &events, 0);
            assert!(first.checkpoint_only && first.latest_result.len() < result.len());
            events.extend(turn(SECOND, "Revise", 6000));
            assert!(!snapshot(DESKTOP, &events, 0).checkpoint_only);
        }
    }

    #[test]
    fn prior_usage_and_compaction_before_user_text_do_not_count() {
        let mut events = turn(SECOND, "Fresh", 4999);
        let mut old = turn(FIRST, "Old", 9310)[3].clone();
        old["payload"]["turn_id"] = Value::Null;
        events.insert(2, old.clone());
        events.insert(1, old);
        let actual = snapshot(DESKTOP, &events, 0);
        assert_eq!(actual.used, 4999);
        assert!(!actual.eligible(0));
    }

    #[test]
    fn metadata_refresh_must_describe_the_same_interactive_session() {
        let raw = transcript(DESKTOP, &turn(FIRST, "Build", 5000));
        let mut meta: Value = serde_json::from_slice(&transcript(DESKTOP, &[])).unwrap();
        for kind in ["user", "automation", "guardian_review"] {
            meta["payload"]["thread_source"] = json!(kind);
            let mut updated = raw.clone();
            serde_json::to_writer(&mut updated, &meta).unwrap();
            updated.push(b'\n');
            let snap = parse(&updated[..], THREAD, DESKTOP, &root(), 0);
            assert_eq!(snap.is_ok_and(|s| s.eligible(0)), kind == "user");
        }
    }

    #[test]
    fn delegated_turns_cannot_launch_an_unattended_continuation() {
        for field in ["initiating_agent_path", "parent_turn_id"] {
            let mut events = turn(FIRST, "automated task", 9000);
            events[0]["payload"]["turn_attribution"] = json!({field:FIRST});
            assert!(!snapshot(DESKTOP, &events, 0).eligible(0));
            events.extend(turn(SECOND, "human request", 5100));
            let out = snapshot(DESKTOP, &events, 0);
            assert_eq!(out.original_request, "human request");
            assert!(out.eligible(0));
        }
    }

    #[test]
    fn threshold_math() {
        assert!(!crossed(4999, 10000));
        assert!(crossed(5000, 10000));
        assert!(crossed(5001, 10001));
        assert!(!crossed(5000, 10001));
        assert!(!crossed(999, 0));
        assert!(crossed(u64::MAX, u64::MAX));
    }
    #[test]
    fn uuid_only() {
        assert!(uuid("01a29845-79c3-7611-a8a0-f0c050839331"));
        assert!(!uuid("01a29845-79c3-7611-a8a0-f0c05083933/"));
        assert!(!desktop("codex_cli_rs"));
    }
}
