// Native GTK 3 dialog. Installs for the current desktop user only.
use std::{
    env,
    ffi::{c_char, c_int, c_void, CString},
    fs::{self, OpenOptions},
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    ptr::null_mut,
};

const AGENT: &[u8] = include_bytes!(env!("WEB_KIT_AGENT_PAYLOAD"));
const LABEL: &str = "Web Kit Agent";

#[link(name = "libgtk-3.so.0", kind = "dylib", modifiers = "+verbatim")]
extern "C" {
    fn gtk_init_check(argc: *mut c_int, argv: *mut *mut *mut c_char) -> c_int;
    fn gtk_message_dialog_new(
        parent: *mut c_void,
        flags: c_int,
        kind: c_int,
        buttons: c_int,
        format: *const c_char,
        ...
    ) -> *mut c_void;
    fn gtk_window_set_title(window: *mut c_void, title: *const c_char);
    fn gtk_dialog_add_button(dialog: *mut c_void, text: *const c_char, id: c_int) -> *mut c_void;
    fn gtk_dialog_run(dialog: *mut c_void) -> c_int;
    fn gtk_widget_destroy(widget: *mut c_void);
}

fn dialog(text: &str, action: Option<&str>) -> bool {
    let title = CString::new(LABEL).unwrap();
    let message = CString::new(text.replace('\0', "")).unwrap();
    let label = CString::new(action.unwrap_or("OK")).unwrap();
    // All GTK calls run on the UI thread. Treat any dismissal as cancellation.
    unsafe {
        let d = gtk_message_dialog_new(null_mut(), 1, 0, 0, c"%s".as_ptr(), message.as_ptr());
        gtk_window_set_title(d, title.as_ptr());
        if action.is_some() {
            gtk_dialog_add_button(d, c"Cancel".as_ptr(), 0);
        }
        gtk_dialog_add_button(d, label.as_ptr(), 1);
        let accepted = gtk_dialog_run(d) == 1;
        gtk_widget_destroy(d);
        accepted
    }
}

struct Setup {
    exe: PathBuf,
    entry: PathBuf,
}

fn create(path: &Path, contents: &[u8], mode: u32) -> io::Result<()> {
    fs::create_dir_all(path.parent().unwrap())?;
    let mut out = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(mode)
        .open(path)?;
    if let Err(e) = out.write_all(contents).and_then(|_| out.sync_all()) {
        let _ = fs::remove_file(path);
        return Err(e);
    }
    Ok(())
}

impl Setup {
    fn paths() -> io::Result<Self> {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or_else(|| io::Error::other("Missing user home"))?;
        let config = env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".config"));
        Ok(Self {
            exe: home.join(".local/lib/web-kit-agent/web-kit-agent"),
            entry: config.join("autostart/dev.ihgen.web-kit-agent.desktop"),
        })
    }

    fn desktop(&self) -> io::Result<String> {
        // Desktop Entry parsing removes string escapes, then parses Exec quoting.
        let path = self
            .exe
            .to_str()
            .filter(|s| !s.chars().any(char::is_control))
            .ok_or_else(|| io::Error::other("Unsupported home directory name"))?;
        let mut quoted = String::new();
        for c in path.chars() {
            match c {
                '%' => quoted.push('%'),
                '\\' | '"' | '$' | '`' => quoted.push('\\'),
                _ => {}
            }
            quoted.push(c);
        }
        let quoted = quoted.replace('\\', "\\\\");
        Ok(format!("[Desktop Entry]\nType=Application\nName={LABEL}\nExec=\"{quoted}\" auto\nTerminal=false\n"))
    }

    fn command(&self, arg: &str) -> io::Result<String> {
        let response = Command::new(&self.exe)
            .arg(arg)
            .current_dir(self.exe.parent().unwrap())
            .output()?;
        if !response.status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&response.stderr).trim().to_owned(),
            ));
        }
        Ok(String::from_utf8_lossy(&response.stdout).into_owned())
    }

    fn install(&self) -> io::Result<()> {
        let desktop = self.desktop()?;
        create(&self.exe, AGENT, 0o700)?;
        if let Err(e) = create(&self.entry, desktop.as_bytes(), 0o600) {
            let _ = fs::remove_file(&self.exe);
            return Err(e);
        }
        // start with no project arguments detaches in auto-discovery mode.
        if let Err(e) = self.command("start") {
            let _ = fs::remove_file(&self.entry);
            let _ = fs::remove_file(&self.exe);
            return Err(e);
        }
        Ok(())
    }

    fn owns_registration(&self) -> io::Result<bool> {
        if !self.entry.try_exists()? {
            return Ok(false);
        }
        if !self.entry.symlink_metadata()?.is_file()
            || fs::read_to_string(&self.entry)? != self.desktop()?
        {
            return Err(io::Error::other(
                "The existing login item has been modified. It was left untouched.",
            ));
        }
        if self.exe.try_exists()?
            && (!self.exe.symlink_metadata()?.is_file() || fs::read(&self.exe)? != AGENT)
        {
            return Err(io::Error::other(
                "A different executable is installed. Use its matching installer for removal.",
            ));
        }
        Ok(true)
    }

    fn remove(&self) -> io::Result<()> {
        if !self.owns_registration()? {
            return Ok(());
        }
        if self.exe.try_exists()? {
            let status = self.command("status")?;
            if status.lines().next() == Some("running")
                && status
                    .lines()
                    .nth(2)
                    .is_some_and(|line| line.starts_with("Project discovery "))
            {
                self.command("stop")?;
            }
            fs::remove_file(&self.exe)?;
        }
        fs::remove_file(&self.entry)
    }
}

fn run() -> io::Result<()> {
    let app = Setup::paths()?;
    if app.owns_registration()? {
        let status = app.command("status").unwrap_or_else(|_| "Agent unavailable".to_owned());
        let summary: String = status.chars().take(800).collect();
        if dialog(&format!("Start at sign-in is enabled.\n\n{summary}\n\nRemove the agent and its login item? Checkpoints will be kept."), Some("Remove")) {
            app.remove()?;
            dialog("Login startup removed. Any work already submitted can finish. Your checkpoints remain available.", None);
        }
    } else if dialog("Start Web Kit Agent now and at each desktop sign-in?\n\nIt detects local Codex projects with Web Kit installed. At 50% context usage it saves a checkpoint and submits a new chat that can edit project files and use model credits.\n\nReopen this installer to view status or remove it.", Some("Install and start")) {
        app.install()?;
        dialog("Automatic discovery is running. Open a project in Codex and work as usual.", None);
    }
    Ok(())
}

fn main() {
    if unsafe { gtk_init_check(null_mut(), null_mut()) } == 0 {
        eprintln!("Open this installer from a graphical Linux session with GTK 3.");
        std::process::exit(1);
    }
    if let Err(e) = run() {
        dialog(&format!("Setup could not finish.\n\n{e}"), None);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests;
