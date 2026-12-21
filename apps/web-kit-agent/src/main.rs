mod engine;
mod history;
mod project;
mod rpc;

use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    env,
    fs::{self, File, OpenOptions, TryLockError},
    io::{IsTerminal, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn private(path: &Path) -> Result<()> {
    if !path.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path)?;
    }
    ensure!(
        path.symlink_metadata()?.is_dir() && dunce::canonicalize(path)? == path,
        "Agent state must be a private, non-linked directory"
    );
    Ok(())
}
fn save(path: &Path, v: &Value, create: bool) -> Result<()> {
    let dir = path.parent().context("missing parent")?;
    private(dir)?;
    let mut tmp = NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut tmp, v)?;
    tmp.write_all(b"\n")?;
    tmp.as_file().sync_all()?;
    if create {
        tmp.persist_noclobber(path)?;
    } else {
        tmp.persist(path)?;
    }
    #[cfg(unix)]
    {
        File::open(dir)?.sync_all()?;
    }
    Ok(())
}
// None means a worker owns the lock. Other I/O failures do not establish
// whether it is safe for the installer to stop, update or remove the agent.
fn try_lock_agent(root: &Path) -> Result<Option<File>> {
    let path = root.join("agent.lock");
    let f = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .with_context(|| format!("Cannot open {}", path.display()))?;
    match f.try_lock() {
        Ok(()) => Ok(Some(f)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => {
            Err(e).with_context(|| format!("Cannot lock {}", path.display()))
        }
    }
}

fn status_report(path: &Path) -> Result<Option<Value>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let report: Value = serde_json::from_slice(&bytes)?;
    ensure!(
        report["projects"].is_array() && report["start_ms"].is_i64(),
        "Missing project or startup information"
    );
    Ok(Some(report))
}
// Failed URL dispatches remain independently recoverable even after a project
// leaves discovery. A retry never initializes App Server or submits a turn.
fn pending_link(state: &Path, selected: Option<&str>) -> Result<Option<(String, String)>> {
    let dir = state.join("pending-links");
    if !dir.try_exists()? {
        return Ok(None);
    }
    private(&dir)?;
    let mut newest = None;
    for item in fs::read_dir(dir)? {
        let entry = item?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if !history::uuid(&id)
            || selected.is_some_and(|expected| expected != id)
            || !entry.file_type()?.is_file()
        {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        let Ok(data) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if data["thread"] != id {
            continue;
        }
        let Some(project) = data["project"].as_str() else {
            continue;
        };
        let Some(saved) = data["saved_ms"].as_i64() else {
            continue;
        };
        if newest.as_ref().is_none_or(|(time, _, _)| *time < saved) {
            newest = Some((saved, id, project.replace(['\r', '\n'], " ")));
        }
    }
    Ok(newest.map(|(_, id, project)| (id, project)))
}
fn help() {
    println!("Web Kit Agent {} · background Codex rollover at 50%

  web-kit-agent start [--no-open] [--preview] [PROJECT ...]
  web-kit-agent auto [--no-open] [--preview]
  web-kit-agent watch [--no-open] [--preview] [PROJECT ...]
  web-kit-agent status
  web-kit-agent pending-link
  web-kit-agent open-link THREAD_ID
  web-kit-agent stop

The installer runs auto at login. Without paths, discover Web Kit projects from local Codex desktop activity.
Start detaches. Auto and watch run in the foreground. Explicit paths limit watching to those project roots.
--preview never submits prompts or writes checkpoints. --no-open skips the desktop link.
Only new user turns qualify. Stop lets current submissions finish.",env!("CARGO_PKG_VERSION"))
}
fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("help");
    if matches!(cmd, "-h" | "--help" | "help") {
        help();
        return Ok(());
    }
    let user = dunce::canonicalize(
        env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).context("No user home")?,
    )?;
    let state = user.join(".web-kit-agent");
    private(&state)?;
    let stop = state.join("stop");
    let report = state.join("watching.json");
    let log = state.join("agent.log");
    if cmd == "pending-link" {
        if let Some((id, root)) = pending_link(&state, None)? {
            println!("{id}\n{root}\ncodex://threads/{id}");
        }
        return Ok(());
    }
    if cmd == "open-link" {
        ensure!(
            args.len() == 2 && history::uuid(&args[1]),
            "Expected one thread ID"
        );
        let (id, _) =
            pending_link(&state, Some(&args[1]))?.context("No pending link for that thread")?;
        let path = state.join("pending-links").join(&id);
        let claim = File::open(&path)?;
        claim.try_lock().context("Link already opening")?;
        ensure!(path.try_exists()?, "Link no longer pending");
        #[cfg(target_os = "macos")]
        rpc::mac_open(&format!("codex://threads/{id}"), false)?;
        #[cfg(not(target_os = "macos"))]
        rpc::open(&id)?;
        fs::remove_file(path)?;
        return Ok(());
    }
    if cmd == "status" {
        let rich =
            std::io::stdout().is_terminal() && env::var_os("NO_COLOR").is_none() && !cfg!(windows);
        let style = |color: &str, text: &str| {
            if rich {
                format!("\x1b[{color}m{text}\x1b[0m")
            } else {
                text.to_string()
            }
        };
        let running = try_lock_agent(&state)?.is_none();
        println!(
            "{}",
            if running {
                if stop.try_exists()? {
                    style("33", "stopping")
                } else {
                    style("1;32", "running")
                }
            } else {
                style("33", "stopped")
            }
        );
        // Status is also the installer's lifecycle check. Preserve its first
        // line even if the optional project display cannot be loaded.
        let config = status_report(&report).unwrap_or_else(|error| {
            println!("Project details unavailable · watching.json · {error}");
            None
        });
        if let Ok(Some((id, root))) = pending_link(&state, None) {
            println!("Open failed · {root}\n  codex://threads/{id}");
        }
        if let Some(config) = config {
            let mode = if config["preview"] == true {
                "Preview"
            } else {
                "Automatic"
            };
            println!(
                "{} {}   ·   {mode}   ·   50% rollover",
                style("1", "Web Kit Agent"),
                config["version"].as_str().unwrap_or("0.2.0 or earlier")
            );
            if config["discovery"] == true {
                println!(
                    "Project discovery   ·   {}",
                    config["connection"].as_str().unwrap_or("waiting")
                );
            }
            for path in config["projects"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let dir = Path::new(path);
                println!("\n{}", style("1", path));
                if project::validate(dir).is_err() {
                    println!("  Ignored   Web Kit unavailable");
                    continue;
                }
                if project::has_supervisor(dir) {
                    println!("  Paused   CLI supervisor active");
                    continue;
                }
                let p = state.join("progress").join(engine::key(dir));
                if let Some(row) = fs::read(&p)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                    .filter(|r| r["updated"].as_i64() > config["start_ms"].as_i64())
                {
                    let used = row["used"].as_u64().unwrap_or(0);
                    let capacity = row["capacity"].as_u64().unwrap_or(0);
                    let text = if capacity > 0 {
                        format!(
                            "{:.2}%   {used} / {capacity} tokens",
                            100.0 * used as f64 / capacity as f64
                        )
                    } else {
                        "Usage unknown".into()
                    };
                    let status = row["status"].as_str().unwrap_or("unknown");
                    let color = if status == "continued" {
                        "32"
                    } else if status == "observed" {
                        "36"
                    } else {
                        "33"
                    };
                    if capacity > 0 {
                        let n =
                            (u128::from(used.min(capacity)) * 20 / u128::from(capacity)) as usize;
                        let bar = if rich {
                            format!(
                                "{}{}",
                                style(color, &"━".repeat(n)),
                                style("90", &"━".repeat(20 - n))
                            )
                        } else {
                            format!("[{}{}]", "#".repeat(n), "-".repeat(20 - n))
                        };
                        println!("  {bar}  {text}   ·   {}", style(color, status));
                    } else {
                        println!("  {text}   ·   {}", style(color, status));
                    }
                    if let Some(tid) = row["new_thread"].as_str().filter(|s| history::uuid(s)) {
                        println!("  {}", style("34", &format!("codex://threads/{tid}")))
                    }
                } else {
                    println!("  Waiting for a new Codex desktop turn")
                }
            }
        }
        println!(
            "\nCheckpoints   {}\nLog           {}",
            state.join("checkpoints").display(),
            log.display()
        );
        return Ok(());
    }
    if cmd == "stop" {
        if try_lock_agent(&state)?.is_some() {
            println!("Already stopped");
            return Ok(());
        }
        save(&stop, &json!(now()), false)?;
        println!("Stop requested. In-flight work will finish.");
        return Ok(());
    }
    ensure!(
        matches!(cmd, "watch" | "start" | "auto"),
        "Use --help to list commands"
    );
    let preview = args.iter().any(|s| s == "--preview");
    let no_open = args.iter().any(|s| s == "--no-open");
    let mut explicit = false;
    let mut roots: Vec<PathBuf> = Vec::new();
    for item in args.iter().skip(1) {
        if matches!(item.as_str(), "--no-open" | "--preview") {
            continue;
        }
        ensure!(!item.starts_with('-'), "Unknown option {item}");
        ensure!(
            cmd != "auto",
            "Auto discovers all eligible projects and accepts no paths"
        );
        explicit = true;
        match engine::check(Path::new(item)) {
            Ok(root) if !roots.contains(&root) => {
                ensure!(
                    !state.starts_with(&root) && !root.starts_with(&state),
                    "Project overlaps agent state"
                );
                ensure!(
                    roots
                        .iter()
                        .all(|p| !p.starts_with(&root) && !root.starts_with(p)),
                    "Overlapping project roots are not supported"
                );
                roots.push(root)
            }
            Ok(_) => {}
            Err(e) => eprintln!("Ignored {item} · {e}"),
        }
    }
    // If a user gives invalid paths, never silently expand that scope to every project.
    ensure!(
        !explicit || !roots.is_empty(),
        "No valid Web Kit project selected"
    );
    let codex = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| user.join(".codex"));
    ensure!(codex.is_absolute(), "Use an absolute CODEX_HOME");
    let guard = try_lock_agent(&state)?
        .context("Web Kit Agent is already running. Use status or stop first.")?;
    if cmd == "start" {
        let mut child = Command::new(env::current_exe()?);
        child
            .arg(if explicit { "watch" } else { "auto" })
            .args(&roots)
            .current_dir(&state);
        if preview {
            child.arg("--preview");
        }
        if no_open {
            child.arg("--no-open");
        }
        let out = OpenOptions::new().append(true).create(true).open(&log)?;
        child
            .stdin(Stdio::null())
            .stdout(out.try_clone()?)
            .stderr(out);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            child.creation_flags(0x0800_0000);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            child.process_group(0);
        }
        drop(guard);
        let mut running = child.spawn()?;
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(100));
            ensure!(
                running.try_wait()?.is_none(),
                "Startup failed. See {}",
                log.display()
            );
            if fs::read(&report)
                .ok()
                .and_then(|d| serde_json::from_slice::<Value>(&d).ok())
                .is_some_and(|r| r["pid"] == running.id())
            {
                println!(
                    "Web Kit Agent started · {} · log {}",
                    if explicit {
                        format!("{} project(s)", roots.len())
                    } else {
                        "automatic discovery".into()
                    },
                    log.display()
                );
                return Ok(());
            }
        }
        anyhow::bail!("Startup not confirmed. See {}", log.display());
    }
    if stop.exists() {
        fs::remove_file(&stop)?;
    }
    let since = now();
    if !explicit {
        return engine::discovery::run(state, codex, since, no_open, preview);
    }
    let bin = rpc::binary()?;
    let codex = dunce::canonicalize(&codex)
        .context("Codex home unavailable. Sign into Codex before starting.")?;
    ensure!(
        !roots.iter().any(|r| codex.starts_with(r)
            || r.starts_with(&codex)
            || dunce::canonicalize(&bin).is_ok_and(|b| b.starts_with(r))),
        "Keep Codex and its data outside the monitored repositories"
    );
    let mut handles = vec![];
    let observer = engine::Observer::new(&bin, &state)?;
    save(
        &report,
        &json!({"pid":std::process::id(),"version":env!("CARGO_PKG_VERSION"),"projects":roots,"start_ms":since,"preview":preview,"no_open":no_open}),
        false,
    )?;
    for root in roots {
        let cfg = engine::Session {
            root,
            state: state.clone(),
            codex: codex.clone(),
            bin: bin.clone(),
            since,
            no_open,
            preview,
        };
        let reader = observer.clone();
        handles.push(std::thread::spawn(move || {
            if let Err(e) = engine::watch(cfg, reader) {
                eprintln!("Observer stopped: {e:#}");
                false
            } else {
                true
            }
        }));
    }
    drop(observer);
    let mut ok = true;
    for h in handles {
        ok &= h.join().unwrap_or(false)
    }
    ensure!(ok, "One or more project observers stopped");
    drop(guard);
    Ok(())
}
