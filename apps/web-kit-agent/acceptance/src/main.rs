//! Optional two-project Mac acceptance test. Only the installed agent may
//! start a continuation. This executable reads back the result independently.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod flow;
#[cfg(target_os = "macos")]
mod gui;
#[path = "../../src/history.rs"]
mod history;
#[allow(dead_code)]
#[path = "../../src/project.rs"]
mod project;
#[allow(dead_code)]
#[path = "../../src/rpc.rs"]
mod rpc;
mod verify;
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

fn create_dir(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(path)?;
    Ok(())
}
fn home() -> Result<PathBuf> {
    Ok(fs::canonicalize(
        env::var_os("HOME").context("Home unavailable")?,
    )?)
}
fn state() -> Result<PathBuf> {
    Ok(home()?.join(".web-kit-agent"))
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn file_json(path: &Path) -> Result<Value> {
    let m = path.symlink_metadata()?;
    ensure!(
        m.is_file() && m.len() < 2_000_000,
        "Unexpected record format"
    );
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
fn save(path: &Path, data: &[u8]) -> Result<()> {
    let mut out = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    out.write_all(data)?;
    out.as_file().sync_all()?;
    out.persist(path)?;
    Ok(())
}
fn copy_dir(from: &Path, to: &Path) -> Result<()> {
    create_dir(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let dest = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &dest)?
        } else {
            ensure!(e.file_type()?.is_file(), "Unexpected linked fixture");
            fs::copy(e.path(), dest)?;
        }
    }
    Ok(())
}
fn preflight() -> Result<i64> {
    let version = env!("CARGO_PKG_VERSION");
    let path = state()?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path.join("agent.lock"))
        .with_context(|| {
            format!("Please install Web Kit Agent {version} first and wait for it to start.")
        })?;
    ensure!(
        matches!(lock.try_lock(), Err(std::fs::TryLockError::WouldBlock))
            && !path.join("stop").exists(),
        "The agent is stopped. Reopen its installer and start it before testing."
    );
    let cfg = file_json(&path.join("watching.json"))?;
    ensure!(
        cfg["version"] == version,
        "Use the matching Web Kit Agent {version} installer before running this test."
    );
    ensure!(
        cfg["discovery"] == true && cfg["preview"] == false && cfg["no_open"] == false,
        "The running agent must have automatic discovery, submission and desktop links enabled."
    );
    ensure!(
        cfg["connection"]
            .as_str()
            .is_some_and(|s| s.starts_with("listening")),
        "Agent is waiting for local Codex. Open the desktop app, sign in and retry."
    );
    cfg["start_ms"].as_i64().context("Missing launch time")
}
#[derive(Serialize, Deserialize)]
struct Run {
    base: PathBuf,
    alpha: PathBuf,
    beta: PathBuf,
    prompt_a: String,
    prompt_b: String,
    answer_a: String,
    answer_b: String,
    ready_a: String,
    id: String,
    since: i64,
    agent_started: i64,
    quick: bool,
}
impl Run {
    fn prepare(template: &Path, quick: bool) -> Result<Self> {
        let agent_started = preflight()?;
        project::validate(template)?;
        let parent = home()?.join("Web Kit Rollover Tests");
        if !parent.try_exists()? {
            create_dir(&parent)?;
        }
        ensure!(
            parent.symlink_metadata()?.is_dir() && parent.canonicalize()? == parent,
            "Choose an unlinked test directory"
        );
        let base = tempfile::Builder::new()
            .prefix("Run-")
            .rand_bytes(9)
            .tempdir_in(&parent)?
            .keep();
        let id = base
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .trim_start_matches("Run-")
            .to_owned();
        let alpha = base.join(format!("Project A {id}"));
        let beta = base.join(format!("Project B {id}"));
        copy_dir(template, &alpha)?;
        copy_dir(template, &beta)?;
        if quick {
            fs::create_dir(alpha.join(".codex"))?;
            fs::write(alpha.join(".codex/config.toml"),"# Only this disposable project. No changes to global settings.\nmodel_context_window = 48000\n")?;
        }
        project::validate(&alpha)?;
        project::validate(&beta)?;
        let answer_a = format!("AUTO_OK_{id}");
        let answer_b = format!("CONTROL_{id} WEB_KIT_STOP");
        let ready_a = format!("ORIGINAL_{id}");
        let prompt_b=format!("Read-only control test for Project B. Do not run tools, change files or start other chats. Respond with exactly this single line and nothing else\n{answer_b}");
        let prompt_a=format!("Read-only two-phase test for Project A. No tools, file edits or manual handoff. The agent handles the transition. In the original chat reply with exactly {ready_a} and wait. The second phase is authorized only when the first message of a fresh chat begins with 'Continue the same Web Kit project' and contains the Web Kit checkpoint JSON. In that fresh chat complete the test by replying with exactly {answer_a} and nothing else.");
        let run = Self {
            base,
            alpha,
            beta,
            prompt_a,
            prompt_b,
            answer_a,
            answer_b,
            ready_a,
            id,
            since: now(),
            agent_started,
            quick,
        };
        save(
            &run.base.join("run.json"),
            &serde_json::to_vec_pretty(&run)?,
        )?;
        Ok(run)
    }
    fn monitor(&self) -> Result<rpc::Server> {
        ensure!(
            preflight()? == self.agent_started,
            "The agent restarted during this test. Start a new test."
        );
        rpc::Server::launch(&rpc::binary()?, &self.base)
    }
    fn root_key(&self, folder: &Path) -> String {
        format!(
            "{:x}",
            Sha256::digest(folder.as_os_str().as_encoded_bytes())
        )
    }
    fn receipts(&self, folder: &Path) -> Result<Vec<PathBuf>> {
        let dir = state()?.join("checkpoints").join(self.root_key(folder));
        if !dir.try_exists()? {
            return Ok(vec![]);
        }
        ensure!(dir.canonicalize()? == dir, "Unexpected checkpoint folder");
        let mut out = vec![];
        for item in fs::read_dir(dir)? {
            let p = item?.path();
            if p.extension().is_some_and(|v| v == "json") {
                out.push(p);
            }
        }
        Ok(out)
    }
}
fn waiting(msg: &str) -> Value {
    json!({"status":"waiting","detail":msg})
}
fn failure(e: &anyhow::Error) -> Value {
    json!({"status":"fail","detail":format!("{e:#}")})
}
#[cfg(not(target_os = "macos"))]
fn command() -> Result<Value> {
    let args: Vec<_> = env::args_os().collect();
    ensure!(args.len() == 3, "Expected a test action and folder");
    let path = PathBuf::from(&args[2]).canonicalize()?;
    let op = args[1].to_str().unwrap_or_default();
    if op == "prepare" || op == "quick" {
        return Ok(serde_json::to_value(Run::prepare(&path, op == "quick")?)?);
    }
    let run: Run = serde_json::from_value(file_json(&path.join("run.json"))?)?;
    ensure!(
        run.base == path
            && path.parent() == Some(home()?.join("Web Kit Rollover Tests").as_path())
            && run.alpha.parent() == Some(&path)
            && run.beta.parent() == Some(&path),
        "Unexpected test scope"
    );
    let mut monitor = run.monitor()?;
    match op {
        "baseline" => run.baseline(&mut monitor),
        "check" => run.check(&mut monitor),
        _ => bail!("Unexpected test action"),
    }
}
#[cfg(not(target_os = "macos"))]
fn main() {
    println!("{}", command().unwrap_or_else(|e| failure(&e)))
}
#[cfg(target_os = "macos")]
fn main() {
    gui::start()
}
