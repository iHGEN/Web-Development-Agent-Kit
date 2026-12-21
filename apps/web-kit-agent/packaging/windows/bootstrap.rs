// The installer and sign-in launcher both use the Windows GUI subsystem.
// They never need administrator privileges or cmd.exe.
#![windows_subsystem = "windows"]
#[cfg(not(launch_at_login))]
mod files;

use std::{
    ffi::OsString,
    fs, io,
    os::windows::{ffi::OsStringExt, fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
#[cfg(not(launch_at_login))]
use std::{thread::sleep, time::Duration};

#[link(name = "shell32")]
extern "system" {
    fn SHGetKnownFolderPath(id: *const u128, flags: u32, token: isize, path: *mut *mut u16) -> i32;
}
#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(data: *mut u16);
}
#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, kind: u32) -> i32;
}

// The in-memory layout of a GUID reverses only its first three fields.
const LOCAL_APP_DATA: u128 = u128::from_le_bytes([
    0x85, 0x27, 0xb3, 0xf1, 0xba, 0x6f, 0xcf, 0x4f, 0x9d, 0x55, 0x7b, 0x8e, 0x7f, 0x15, 0x70, 0x91,
]);
#[cfg(not(launch_at_login))]
const STARTUP: u128 = u128::from_le_bytes([
    0xbb, 0x20, 0x7d, 0xb9, 0x6a, 0xf4, 0x97, 0x4c, 0xba, 0x10, 0x5e, 0x36, 0x08, 0x43, 0x08, 0x54,
]);

fn folder(id: u128) -> io::Result<PathBuf> {
    let mut path = std::ptr::null_mut();
    // The shell allocates a NUL-terminated string using CoTaskMemAlloc.
    unsafe {
        let hr = SHGetKnownFolderPath(&id, 0, 0, &mut path);
        if hr < 0 || path.is_null() {
            CoTaskMemFree(path);
            return Err(io::Error::other(format!(
                "Windows folder unavailable (0x{hr:08x})."
            )));
        }
        let mut len = 0;
        while *path.add(len) != 0 {
            len += 1;
        }
        let result = OsString::from_wide(std::slice::from_raw_parts(path, len));
        CoTaskMemFree(path);
        Ok(PathBuf::from(result))
    }
}

fn message(text: &str, flags: u32) -> i32 {
    let title: Vec<_> = "Web Kit Agent\0".encode_utf16().collect();
    let text: Vec<_> = text.encode_utf16().chain([0]).collect();
    unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), flags) }
}

fn own_dir(path: &Path) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err(io::Error::other(format!(
            "Expected a regular local folder.\n\n{}",
            path.display()
        )));
    }
    Ok(())
}

fn command(agent: &Path, action: &str) -> Command {
    let mut c = Command::new(agent);
    c.arg(action)
        .current_dir(agent.parent().unwrap())
        .stdin(Stdio::null())
        .creation_flags(0x08000000);
    c
}

fn start(agent: &Path) -> io::Result<()> {
    own_dir(agent.parent().unwrap())?;
    let image = agent.symlink_metadata()?;
    if !image.is_file() || image.file_attributes() & 0x400 != 0 {
        return Err(io::Error::other(
            "The Web Kit Agent executable is missing or linked.",
        ));
    }
    let mut state = PathBuf::from(
        std::env::var_os("USERPROFILE")
            .ok_or_else(|| io::Error::other("Missing Windows profile."))?,
    );
    state.push(".web-kit-agent");
    fs::create_dir_all(&state)?;
    own_dir(&state)?;
    let log = state.join("agent.log");
    if log.try_exists()? && log.symlink_metadata()?.file_attributes() & 0x400 != 0 {
        return Err(io::Error::other("Unexpected link in the agent log path."));
    }
    let log = fs::OpenOptions::new().create(true).append(true).open(log)?;
    command(agent, "auto")
        .stdout(log.try_clone()?)
        .stderr(log)
        .spawn()?;
    Ok(())
}

#[cfg(launch_at_login)]
fn run(agent: &Path) -> io::Result<()> {
    start(agent)
}

#[cfg(not(launch_at_login))]
fn run(agent: &Path) -> io::Result<()> {
    const BINARY: &[u8] = include_bytes!(env!("WK_AGENT_BINARY"));
    const LAUNCHER: &[u8] = include_bytes!(env!("WK_STARTUP_BINARY"));
    const ASK: u32 = 0x124; // Yes/No, question, default No
    const INFO: u32 = 0x40;
    const YES: i32 = 6;
    let app = agent.parent().unwrap();
    let startup = folder(STARTUP)?.join("Web Kit Agent.exe");
    if app.try_exists()? {
        own_dir(app)?;
    }
    let has_agent = files::matches_file(agent, BINARY)?;
    let has_login = files::matches_file(&startup, LAUNCHER)?;
    let status = || -> io::Result<String> {
        let out = command(agent, "status").output()?;
        if !out.status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&out.stderr).into_owned(),
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    };

    if has_agent || has_login {
        let summary = if has_agent {
            status().unwrap_or_else(|_| "Status unavailable".into())
        } else {
            "Incomplete installation".into()
        };
        let summary = summary.lines().take(12).collect::<Vec<_>>().join("\n");
        if message(&format!("Uninstall Web Kit Agent for this Windows account?\n\nYes removes automatic startup and asks the running agent to stop. Checkpoints are kept. No leaves everything unchanged.\n\n{summary}"),ASK)!=YES {return Ok(());}
        files::remove(&startup, LAUNCHER)?;
        if has_agent {
            let out = command(agent, "stop").output()?;
            if !out.status.success() {
                return Err(io::Error::other("Login startup is disabled. The stop request failed. Reopen this installer after signing in again."));
            }
            for _ in 0..40 {
                if files::remove(agent, BINARY).is_ok() {
                    break;
                }
                sleep(Duration::from_millis(200));
            }
            if agent.try_exists()? {
                return Err(io::Error::other("Login startup is disabled. The agent may be finishing work. Reopen this installer when it finishes to remove the remaining executable."));
            }
        }
        let _ = fs::remove_dir(app); // Only removes an empty directory.
        message(
            "Web Kit Agent has been removed. Your saved checkpoints are unchanged.",
            INFO,
        );
        return Ok(());
    }
    if message("Install Web Kit Agent for this Windows account and run it at sign-in?\n\nIt monitors local Codex activity in projects with Web Kit installed. At 50% context it saves a checkpoint and submits a continuation automatically. This can use your model account and change files.\n\nReopen this installer to see status or uninstall.",ASK)!=YES {return Ok(());}
    fs::create_dir_all(app)?;
    own_dir(app)?;
    fs::create_dir_all(startup.parent().unwrap())?;
    files::install(agent, BINARY, &startup, LAUNCHER)?;
    if status()?.starts_with("running") {
        message("Installed for the next sign-in. An existing Web Kit Agent is already running. Its session was left unchanged.",INFO);
        return Ok(());
    }
    start(agent)?;
    for _ in 0..20 {
        sleep(Duration::from_millis(300));
        if status()?.starts_with("running") {
            message("Web Kit Agent is running. It will start automatically at sign-in. Open Codex and work normally.\n\nReopen this installer for status or removal.",INFO);
            return Ok(());
        }
    }
    Err(io::Error::other("Installed for sign-in, but startup could not be confirmed. Check the agent.log file inside .web-kit-agent in your user profile. Reopen this installer for status or removal."))
}

fn main() {
    let result = folder(LOCAL_APP_DATA)
        .and_then(|d| run(&d.join("Web Kit Agent").join("web-kit-agent.exe")));
    if let Err(e) = result {
        message(
            &format!("Web Kit Agent could not finish this action.\n\n{e}"),
            0x10,
        );
        std::process::exit(1);
    }
}
