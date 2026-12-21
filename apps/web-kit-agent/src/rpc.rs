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
    #[cfg(target_os = "macos")]
    {
        // A Finder login item has no interactive Node setup. Prefer the
        // desktop app's own executable and matching protocol version.
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            dirs.insert(0, home.join("Applications/Codex.app/Contents/Resources"));
        }
        dirs.insert(
            0,
            PathBuf::from("/Applications/Codex.app/Contents/Resources"),
        );
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            dirs.extend([home.join(".local/bin"), home.join(".npm-global/bin")]);
        }
        dirs.extend(
            [
                "/opt/Codex/resources",
                "/opt/codex/resources",
                "/opt/codex/bin",
            ]
            .map(PathBuf::from),
        );
    }
    #[cfg(windows)]
    if let Some(home) = env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(home).join("Microsoft/WindowsApps"));
    }
    #[cfg(windows)]
    if let Some(home) = env::var_os("APPDATA") {
        dirs.push(PathBuf::from(home).join("npm"));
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
    pub fn list(&mut self, root: Option<&Path>, from: i64) -> Result<Vec<Value>> {
        let mut data = vec![];
        let mut cursor = Value::Null;
        for _ in 0..20 {
            let mut params = json!({"archived":false,"modelProviders":[],
                "sourceKinds":["vscode","appServer"],"useStateDbOnly":true,"currentAccountOnly":true,
                "sortKey":"updated_at","sortDirection":"desc","limit":50,"cursor":cursor});
            if let Some(root) = root {
                params["cwd"] = json!(root);
            }
            let mut response = self.ask("thread/list", params)?;
            let entries = response["data"]
                .as_array_mut()
                .context("missing thread list")?;
            for mut row in entries.drain(..) {
                {
                    let Some(stamp) = row["updatedAt"].as_i64() else {
                        continue;
                    };
                    if stamp < from {
                        return Ok(data);
                    }
                }
                // Drop free text returned by the index before discovery or storage.
                if let Some(fields) = row.as_object_mut() {
                    fields.retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "id" | "updatedAt"
                                | "cwd"
                                | "path"
                                | "originator"
                                | "source"
                                | "threadSource"
                                | "ephemeral"
                                | "parentThreadId"
                                | "forkedFromId"
                                | "gitInfo"
                                | "status"
                        )
                    });
                    // The checkout check needs branch and commit, never the remote URL.
                    if let Some(info) = fields.get_mut("gitInfo").and_then(Value::as_object_mut) {
                        info.retain(|key, _| matches!(key.as_str(), "branch" | "sha"));
                    }
                }
                data.push(row)
            }
            cursor = response["nextCursor"].take();
            if cursor.is_null() {
                return Ok(data);
            }
        }
        bail!("Too many recent chats for a complete scan. Pausing automatic continuation.")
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
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);

/// An accepted link is not proof that a window became visible.
pub fn open(id: &str) -> Result<()> {
    ensure!(crate::history::uuid(id), "invalid thread ID");
    let uri = format!("codex://threads/{id}");
    #[cfg(windows)]
    return windows_open(uri);
    #[cfg(target_os = "macos")]
    return mac_open(&uri, true);
    #[cfg(not(any(windows, target_os = "macos")))]
    launch_link(Command::new("xdg-open").arg(uri), OPEN_TIMEOUT)
}

#[cfg(target_os = "macos")]
pub fn mac_open(target: &str, background: bool) -> Result<()> {
    let mut command = Command::new("/usr/bin/open");
    if background {
        command.arg("-g");
    }
    launch_link(command.arg(target), OPEN_TIMEOUT)
}

#[cfg(not(windows))]
fn launch_link(command: &mut Command, timeout: Duration) -> Result<()> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not start the desktop link handler")?;
    let deadline = Instant::now() + timeout;
    let failure = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(status.success(), "Desktop link handler returned {status}");
                return Ok(());
            }
            Err(e) => break anyhow!("Could not check the desktop link handler: {e}"),
            Ok(None) => {}
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break anyhow!("Desktop link handler timed out");
        }
        thread::sleep(Duration::from_millis(40).min(remaining));
    };
    // macOS uses a separate launcher. An xdg-open implementation may
    // replace itself with the user's application, so never kill it.
    #[cfg(target_os = "macos")]
    let _ = child.kill();
    thread::spawn(move || {
        let _ = child.wait();
    });
    Err(failure)
}

// Explorer's process exit code does not report URL dispatch. Ask the shell
// directly on its own COM thread. Never terminate Explorer on timeout.
#[cfg(windows)]
fn windows_open(uri: String) -> Result<()> {
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            window: isize,
            action: *const u16,
            file: *const u16,
            args: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut std::ffi::c_void, flags: u32) -> i32;
        fn CoUninitialize();
    }
    let (tx, rx) = sync_channel(1);
    thread::Builder::new().spawn(move || {
        let url: Vec<u16> = uri.encode_utf16().chain([0]).collect();
        let null = std::ptr::null();
        // SAFETY: fresh single-threaded apartment, balanced initialization,
        // validated NUL-terminated URL and no extra arguments.
        let result = unsafe {
            let hr = CoInitializeEx(std::ptr::null_mut(), 2);
            if hr < 0 {
                Err(anyhow!(
                    "Could not initialize Windows desktop links ({hr:#x})"
                ))
            } else {
                let code = ShellExecuteW(0, null, url.as_ptr(), null, null, 1);
                CoUninitialize();
                if code > 32 {
                    Ok(())
                } else {
                    Err(anyhow!("Windows declined the desktop link (code {code})"))
                }
            }
        };
        let _ = tx.send(result);
    })?;
    rx.recv_timeout(OPEN_TIMEOUT)
        .context("No response from the Windows link handler")?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn link_requires_a_successful_exit() {
        launch_link(&mut Command::new("/usr/bin/true"), OPEN_TIMEOUT).unwrap();
        let rejected = launch_link(
            Command::new("/bin/sh").args(["-c", "exit 17"]),
            OPEN_TIMEOUT,
        );
        assert!(rejected.unwrap_err().to_string().contains("17"));
        assert!(launch_link(&mut Command::new("/no-such-launcher"), OPEN_TIMEOUT).is_err());
        assert!(open("invalid thread").is_err());
    }

    #[test]
    fn stalled_handler_has_a_deadline() {
        let start = Instant::now();
        let result = launch_link(
            Command::new("/bin/sh").args(["-c", "exec sleep 12"]),
            Duration::from_millis(100),
        );
        assert!(result.unwrap_err().to_string().contains("timed out"));
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
