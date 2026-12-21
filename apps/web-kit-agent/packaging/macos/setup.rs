//! Finder entry point. The installer never reads a shell profile, runs an
//! elevated command, copies a project path or modifies Codex settings.
use std::env;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Error, ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread::sleep;
use std::time::Duration;

const LABEL: &str = "dev.ihgen.web-kit-agent";
const DIALOG: &str = r#"
on run argv
  set setupMode to item 1 of argv
  set setupMessage to item 2 of argv
  set setupButtons to {"OK"}
  if setupMode is "retry" then set setupButtons to {"Cancel", "Open Chat"}
  if setupMode is "install" then set setupButtons to {"Cancel", "Install"}
  if setupMode is "manage" then set setupButtons to {"Remove", "Cancel", "Update"}
  try
    activate
    if setupMode is "manage" or setupMode is "retry" then
      set setupReply to display dialog setupMessage with title "Web Kit Agent" buttons setupButtons default button "Cancel" cancel button "Cancel"
    else
      set setupReply to display dialog setupMessage with title "Web Kit Agent" buttons setupButtons default button (count setupButtons)
    end if
    return button returned of setupReply
  on error number -128
    return "Cancel"
  end try
end run
"#;
fn dialog(kind: &str, text: &str) -> io::Result<String> {
    let result = Command::new("/usr/bin/osascript")
        .args(["-e", DIALOG, kind, text])
        .output()?;
    if !result.status.success() {
        return Err(Error::other(
            String::from_utf8_lossy(&result.stderr).trim().to_owned(),
        ));
    }
    Ok(String::from_utf8_lossy(&result.stdout).trim().to_owned())
}
struct Setup {
    home: PathBuf,
    source: PathBuf,
    launchctl: PathBuf,
    domain: String,
}
fn xml(path: &Path) -> io::Result<String> {
    let s = path
        .to_str()
        .filter(|p| !p.chars().any(char::is_control))
        .ok_or_else(|| Error::other("Unsupported home path"))?;
    Ok(s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;"))
}
fn ensure_dir(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)?;
    if path.canonicalize()? != path {
        return Err(Error::other(format!("Linked folder at {}", path.display())));
    }
    Ok(())
}
fn existing(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match path.symlink_metadata() {
        Ok(data) if data.is_file() && data.nlink() == 1 => fs::read(path).map(Some),
        Ok(_) => Err(Error::other(format!(
            "Unexpected file at {}",
            path.display()
        ))),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
// A new inode also prevents macOS from reusing an old executable signature.
fn replace(path: &Path, data: Option<&[u8]>, mode: u32) -> io::Result<()> {
    let Some(bytes) = data else {
        return match fs::remove_file(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            r => r,
        };
    };
    let temp = path.with_extension(format!("{}.new", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(&temp)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
impl Setup {
    fn binary(&self) -> PathBuf {
        self.home
            .join("Library/Application Support/Web Kit Agent/web-kit-agent")
    }
    fn plist(&self) -> PathBuf {
        self.home
            .join(format!("Library/LaunchAgents/{LABEL}.plist"))
    }
    fn job(&self) -> String {
        format!("{}/{LABEL}", self.domain)
    }
    fn definition(&self) -> io::Result<String> {
        let bin = xml(&self.binary())?;
        let state = xml(&self.home.join(".web-kit-agent"))?;
        Ok(format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{bin}</string><string>auto</string></array>
<key>WorkingDirectory</key><string>{state}</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
<key>ProcessType</key><string>Background</string>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>{state}/agent.log</string>
<key>StandardErrorPath</key><string>{state}/agent.log</string>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Applications/Codex.app/Contents/Resources</string>
</dict>
</dict></plist>
"#
        ))
    }
    fn loaded(&self) -> io::Result<bool> {
        Ok(Command::new(&self.launchctl)
            .args(["print", &self.job()])
            .output()?
            .status
            .success())
    }
    fn ctl(&self, action: &str) -> io::Result<()> {
        let mut cmd = Command::new(&self.launchctl);
        cmd.arg(action);
        if action == "bootstrap" {
            cmd.arg(&self.domain).arg(self.plist());
        } else {
            cmd.arg(self.job());
        }
        let output = cmd.output()?;
        if output.status.success() {
            Ok(())
        } else {
            Err(Error::other(format!("macOS could not {action} the login item. {} Check System Settings → General → Login Items & Extensions.",String::from_utf8_lossy(&output.stderr).trim())))
        }
    }
    fn agent(&self, verb: &str) -> io::Result<String> {
        self.invoke(&[verb])
    }
    fn invoke(&self, args: &[&str]) -> io::Result<String> {
        let out = Command::new(&self.source)
            .env("HOME", &self.home)
            .args(args)
            .output()?;
        if !out.status.success() {
            return Err(Error::other(
                String::from_utf8_lossy(&out.stderr).trim().to_owned(),
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
    fn change(&self, remove: bool) -> io::Result<()> {
        let bin = self.binary();
        let plist = self.plist();
        let state = self.home.join(".web-kit-agent");
        for dir in [bin.parent().unwrap(), plist.parent().unwrap(), &state] {
            ensure_dir(dir)?;
        }
        let old_bin = existing(&bin)?;
        let old_plist = existing(&plist)?;
        let contents = self.definition()?;
        let loaded = self.loaded()?;
        if old_plist
            .as_deref()
            .is_some_and(|p| p != contents.as_bytes())
            || (old_plist.is_none() && (old_bin.is_some() || loaded))
        {
            return Err(Error::other("A different installation already uses the Web Kit Agent location. Its files were left untouched."));
        }
        // Never unload or replace the worker while a continuation is active.
        if !self.agent("status")?.starts_with("stopped") {
            self.agent("stop")?;
            for _ in 0..40 {
                if self.agent("status")?.starts_with("stopped") {
                    break;
                }
                sleep(Duration::from_millis(250));
            }
            if !self.agent("status")?.starts_with("stopped") {
                return Err(Error::other("Waiting for an active task to finish. Reopen the installer when the task ends."));
            }
        }
        if loaded {
            self.ctl("bootout")?;
        }
        if remove {
            replace(&bin, None, 0)?;
            replace(&plist, None, 0)?;
            let _ = fs::remove_dir(bin.parent().unwrap());
            return Ok(());
        }
        let result = (|| {
            replace(&bin, Some(&fs::read(&self.source)?), 0o700)?;
            replace(&plist, Some(contents.as_bytes()), 0o600)?;
            self.ctl("bootstrap")
        })();
        if result.is_err() {
            replace(&bin, old_bin.as_deref(), 0o700)?;
            replace(&plist, old_plist.as_deref(), 0o600)?;
            if loaded {
                self.ctl("bootstrap")?;
            }
        }
        result
    }
    fn run(&self) -> io::Result<()> {
        let action = if self.plist().try_exists()? {
            if let Ok(link) = self.agent("pending-link") {
                if let Some((id, details)) = link.split_once('\n') {
                    let message = format!("Codex finished a continuation but the desktop link failed. Open the existing chat again? This will not send another prompt.\n\n{details}");
                    if dialog("retry", &message)? == "Open Chat" {
                        if let Err(e) = self.invoke(&["open-link", id]) {
                            dialog("info", &format!("Codex could not open this link. You can try again later.\n\n{details}\n{e}"))?;
                        }
                        return Ok(());
                    }
                }
            }
            let status = self.agent("status")?;
            let preview = status.lines().take(11).collect::<Vec<_>>().join("\n");
            dialog("manage",&format!("{preview}\n\nUpdate installs this version and restarts monitoring. Remove stops the agent and removes its login item. Both preserve checkpoints."))?
        } else {
            dialog("install","Start Web Kit Agent now and at login?\n\nIt watches local Codex desktop activity in projects with Web Kit installed. At 50% context it saves a checkpoint and submits it in a fresh chat. This can use model credits and edit files.\n\nInstallation stops any earlier Web Kit Agent after its current task finishes. Open this app again to view status or remove the agent.")?
        };
        match action.as_str() {
            "Install" | "Update" => {
                self.change(false)?;
                let mut running = false;
                for _ in 0..20 {
                    sleep(Duration::from_millis(250));
                    if self.agent("status")?.starts_with("running") {
                        running = true;
                        break;
                    }
                }
                dialog(
                    "info",
                    if running {
                        "Web Kit Agent is running and starts at login. Use Codex normally. Reopen this installer to check status or remove it."
                    } else {
                        "The login item was installed. Startup is unconfirmed. Check System Settings → General → Login Items & Extensions and reopen this app for status."
                    },
                )?;
            }
            "Remove" => {
                self.change(true)?;
                dialog("info","Web Kit Agent and its login item were removed. Your checkpoints and logs are still in your home folder under .web-kit-agent.")?;
            }
            _ => {}
        }
        Ok(())
    }
}
fn run() -> io::Result<()> {
    let home =
        PathBuf::from(env::var_os("HOME").ok_or_else(|| Error::other("Missing home directory"))?)
            .canonicalize()?;
    let source = env::current_exe()?
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| Error::other("Invalid app bundle"))?
        .join("Helpers/web-kit-agent");
    let uid = Command::new("/usr/bin/id").arg("-u").output()?;
    let user = String::from_utf8_lossy(&uid.stdout)
        .trim()
        .parse::<u32>()
        .map_err(Error::other)?;
    if user == 0 {
        return Err(Error::other(
            "Run the installer from Finder as your regular user.",
        ));
    }
    Setup {
        home,
        source,
        launchctl: "/bin/launchctl".into(),
        domain: format!("gui/{user}"),
    }
    .run()
}
fn main() {
    if let Err(e) = run() {
        let _ = dialog(
            "info",
            &format!("Web Kit Agent setup could not finish.\n\n{e}"),
        );
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests;
