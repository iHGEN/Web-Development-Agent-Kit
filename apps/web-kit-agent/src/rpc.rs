//! Minimal stdio client. The observer never resumes or steers the user's thread.
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{sync_channel, Receiver},
    thread,
    time::{Duration, Instant},
};

pub const NAME: &str = "web_kit_agent";
pub fn binary() -> Result<PathBuf> {
    if let Some(v) = env::var_os("WEB_KIT_CODEX_BIN") {
        let p = PathBuf::from(v);
        ensure!(
            p.is_absolute() && p.is_file(),
            "Set WEB_KIT_CODEX_BIN to an absolute executable path"
        );
        return Ok(p);
    }
    let mut dirs: Vec<PathBuf> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|d| d.is_absolute())
        .collect();
    if cfg!(target_os = "macos") {
        dirs.extend(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/Applications/Codex.app/Contents/Resources",
            ]
            .map(PathBuf::from),
        );
    }
    for dir in dirs {
        let exe = dir.join(if cfg!(windows) { "codex.exe" } else { "codex" });
        if exe.is_file() {
            return Ok(exe);
        }
        if cfg!(windows) {
            let triple = if cfg!(target_arch = "aarch64") {
                "aarch64-pc-windows-msvc"
            } else {
                "x86_64-pc-windows-msvc"
            };
            for variant in [
                "codex",
                "codex/node_modules/@openai/codex-win32-x64",
                "codex-win32-x64",
            ] {
                let native = dir
                    .join("node_modules/@openai")
                    .join(variant)
                    .join("vendor")
                    .join(triple)
                    .join("codex/codex.exe");
                if native.is_file() {
                    return Ok(native);
                }
            }
        }
    }
    bail!("Codex missing. Install Codex or set WEB_KIT_CODEX_BIN to the native executable.")
}
pub struct Server {
    child: Child,
    input: Option<ChildStdin>,
    messages: Receiver<Value>,
    next: u64,
    completed: Vec<Value>,
    pub denied: bool,
}
impl Server {
    pub fn launch(exe: &Path, cwd: &Path) -> Result<Self> {
        let mut cmd = Command::new(exe);
        cmd.arg("app-server")
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().context("start Codex App Server")?;
        let output = child.stdout.take().unwrap();
        let (tx, messages) = sync_channel(64);
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Ok(msg) = serde_json::from_str(&line) {
                    if tx.send(msg).is_err() {
                        break;
                    }
                }
            }
        });
        let mut rpc = Self {
            input: child.stdin.take(),
            child,
            messages,
            next: 0,
            completed: vec![],
            denied: false,
        };
        rpc.ask("initialize",json!({"clientInfo":{"name":NAME,"title":"Web Kit Agent","version":env!("CARGO_PKG_VERSION")}}))?;
        rpc.send(json!({"method":"initialized","params":{}}))?;
        Ok(rpc)
    }
    fn send(&mut self, packet: Value) -> Result<()> {
        let w = self.input.as_mut().context("closed server")?;
        serde_json::to_writer(&mut *w, &packet)?;
        w.write_all(b"\n")?;
        w.flush()?;
        Ok(())
    }
    fn receive(&mut self, end: Instant) -> Result<Value> {
        let msg = self
            .messages
            .recv_timeout(end.saturating_duration_since(Instant::now()))
            .map_err(|e| anyhow!("App Server unavailable: {e}"))?;
        if let Some(method) = msg["method"].as_str() {
            if !msg["id"].is_null() {
                self.denied = true;
                let id = &msg["id"];
                let response = match method {
                    "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                        json!({"id":id,"result":{"decision":"decline"}})
                    }
                    "item/permissions/requestApproval" => {
                        json!({"id":id,"result":{"permissions":{},"scope":"turn"}})
                    }
                    _ => {
                        json!({"id":id,"error":{"code":-32601,"message":"No unattended approvals"}})
                    }
                };
                self.send(response)?;
            } else if method == "turn/completed" {
                self.completed.push(msg["params"].clone());
            }
        }
        Ok(msg)
    }
    pub fn ask(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        let id = self.next;
        self.send(json!({"method":method,"id":id,"params":params}))?;
        let end = Instant::now() + Duration::from_secs(40);
        loop {
            let msg = self.receive(end)?;
            if msg["id"] == id && msg["method"].is_null() {
                if !msg["error"].is_null() {
                    bail!(
                        "{method} failed: {}",
                        msg["error"]["message"]
                            .as_str()
                            .unwrap_or("server error")
                            .chars()
                            .take(200)
                            .collect::<String>()
                    )
                }
                return Ok(msg["result"].clone());
            }
        }
    }
    pub fn listed(&mut self, root: &Path) -> Result<Vec<Value>> {
        let mut data = vec![];
        let mut cursor = Value::Null;
        // Do not request transcripts, archives, or other projects.
        for _ in 0..5 {
            let r=self.ask("thread/list",json!({"cwd":root,"archived":false,
                "sourceKinds":["vscode","appServer"],"useStateDbOnly":true,"currentAccountOnly":true,
                "sortKey":"updated_at","limit":50,"cursor":cursor}))?;
            let entries = r["data"].as_array().context("missing thread list")?;
            data.extend(entries.iter().cloned());
            cursor = r["nextCursor"].clone();
            if cursor.is_null() {
                return Ok(data);
            }
        }
        bail!(
            "More than 250 local chats for this directory. Archive older chats before monitoring."
        )
    }
    pub fn finish(&mut self, id: &str, turn: &str) -> Result<()> {
        let end = Instant::now() + Duration::from_secs(3600);
        loop {
            if let Some(done) = self
                .completed
                .iter()
                .find(|p| p["threadId"] == id && p["turn"]["id"] == turn)
            {
                ensure!(
                    !self.denied && done["turn"]["status"] == "completed",
                    "Continuation needs review, status {}",
                    done["turn"]["status"]
                );
                return Ok(());
            }
            self.receive(end)?;
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.input.take();
        for _ in 0..25 {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(40));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub fn open(id: &str) -> Result<()> {
    ensure!(crate::history::uuid(id), "invalid thread ID");
    let uri = format!("codex://threads/{id}");
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = Command::new("/usr/bin/open");
        c.arg("-g");
        c
    };
    #[cfg(windows)]
    let mut command = Command::new("explorer.exe");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    let mut child = command
        .arg(uri)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
