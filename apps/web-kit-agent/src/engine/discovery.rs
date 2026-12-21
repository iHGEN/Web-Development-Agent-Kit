//! Observe only local Codex activity. Folder hints may make a project visible
//! before its first prompt. Only a validated desktop turn may start a handoff.
use super::*;
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    thread::{self, JoinHandle},
    time::{Duration, UNIX_EPOCH},
};

#[derive(Default, Deserialize)]
struct Desktop {
    #[serde(default, rename = "active-workspace-roots")]
    roots: Vec<PathBuf>,
    #[serde(default, rename = "selected-remote-host-id")]
    remote: Option<String>,
}

// The optional desktop hint is version-dependent. Never enumerate the saved
// project catalog or infer permission to continue from this file.
fn hints(home: &Path) -> Vec<PathBuf> {
    let path = home.join(".codex-global-state.json");
    let Ok(meta) = path.symlink_metadata() else {
        return vec![];
    };
    const SIZE: u64 = 8 * 1024 * 1024;
    if !meta.is_file() || meta.len() > SIZE {
        return vec![];
    }
    let record = fs::File::open(path)
        .ok()
        .and_then(|f| serde_json::from_reader::<_, Desktop>(f.take(SIZE)).ok());
    match record {
        Some(Desktop { roots, remote })
            if remote
                .as_deref()
                .is_none_or(|x| x.is_empty() || x == "local") =>
        {
            roots
        }
        _ => vec![],
    }
}

fn local(path: &Path) -> bool {
    if !path.is_absolute() || path.parent().is_none() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
        {
            return false;
        }
    }
    // Avoid opening projects on network shares referenced by old metadata.
    !path.to_string_lossy().starts_with("//")
}

fn candidate(row: &Value, state: &Path) -> bool {
    let Some(id) = row["id"].as_str().filter(|id| history::uuid(id)) else {
        return false;
    };
    let origin = row["originator"].as_str().unwrap_or_default();
    (history::desktop(origin) || (origin == rpc::NAME && state.join("links").join(id).is_file()))
        && row["ephemeral"] == false
        && row["parentThreadId"].is_null()
        && row["forkedFromId"].is_null()
        && (row["threadSource"].is_null() || row["threadSource"] == "user")
        && matches!(
            row["source"].as_str(),
            Some("vscode" | "appServer" | "app_server")
        )
}

struct Project {
    watch: Track,
    last_turn: String,
    error: String,
    install_time: SystemTime,
}
impl Project {
    fn poll(&mut self, rows: Vec<Value>, observer: &Observer) -> Result<Option<JoinHandle<()>>> {
        if rows.is_empty() {
            return Ok(None);
        }
        let options = self.watch.scan(rows, true)?;
        ensure!(
            options.len() <= 1,
            "Multiple qualifying chats in the same worktree"
        );
        let Some(s) = options.into_iter().next() else {
            return Ok(None);
        };
        if self.last_turn == s.turn {
            return Ok(None);
        }
        self.last_turn = s.turn.clone();
        let cfg = self.watch.cfg.clone();
        let original = self.watch.original.clone();
        let reader = observer.clone();
        if cfg.preview {
            cfg.progress("preview ready", &s, None)?;
            return Ok(None);
        }
        Ok(Some(thread::spawn(move || {
            if let Err(e) = handoff(&cfg, &original, &reader, &s) {
                eprintln!("Paused {} · {e:#}", cfg.root.display());
            }
        })))
    }
}

struct Live {
    home: PathBuf,
    bin: PathBuf,
    reader: Observer,
}

struct Discovery {
    state: PathBuf,
    since: i64,
    no_open: bool,
    preview: bool,
    /// The last time we saw each project disabled. Reinstalling must never
    /// replay a high-usage task completed while supervision was off.
    disabled: HashMap<PathBuf, i64>,
    // Idle projects keep only the verified checkout and history boundary,
    // never conversation data. Revalidate both before restoring the boundary.
    idle: HashMap<PathBuf, (Checkout, i64)>,
    projects: BTreeMap<PathBuf, Project>,
    writing: BTreeMap<PathBuf, JoinHandle<()>>,
    previous: Value,
}

impl Discovery {
    fn publish(&mut self, connection: &str) -> Result<()> {
        let report = json!({"pid":std::process::id(),"version":env!("CARGO_PKG_VERSION"),"discovery":true,"connection":connection,
          "start_ms":self.since,"preview":self.preview,"no_open":self.no_open,
          "projects":self.projects.keys().collect::<Vec<_>>()});
        if self.previous != report {
            save(&self.state.join("watching.json"), &report, false)?;
            self.previous = report;
        }
        Ok(())
    }
    fn eligible(&self, live: &Live, path: &Path) -> bool {
        local(path)
            && ![&self.state, &live.home, &live.bin]
                .iter()
                .any(|p| path.starts_with(p) || p.starts_with(path))
            && project::validate(path).is_ok_and(|p| dunce::simplified(&p) == path)
    }
    fn tick(&mut self, live: &Live) -> Result<()> {
        let clock = now();
        let cutoff = (clock - 120_000).max(self.since) / 1000 - 1;
        // A long turn can stop updating the local index between tool calls.
        // Keep following it to completion, even after the recent window expires.
        let active: HashMap<_, _> = self
            .projects
            .values()
            .flat_map(|p| p.watch.cache.iter())
            .filter(|(_, entry)| entry.snapshot.active)
            .map(|(id, entry)| (id.as_str(), entry.snapshot.time_ms / 1000 - 1))
            .collect();
        let earliest = active.values().copied().min().unwrap_or(cutoff).min(cutoff);
        let recent = live
            .reader
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("observer stopped"))?
            .list(None, earliest)?;
        let mut groups = BTreeMap::<PathBuf, Vec<Value>>::new();
        for row in recent {
            if row["updatedAt"].as_i64().unwrap_or(0) < cutoff
                && !row["id"].as_str().is_some_and(|id| active.contains_key(id))
            {
                continue;
            }
            if !candidate(&row, &self.state) {
                continue;
            }
            if let Some(path) = row["cwd"].as_str().map(Path::new).filter(|p| local(p)) {
                groups
                    .entry(dunce::simplified(path).to_owned())
                    .or_default()
                    .push(row);
            }
        }
        drop(active);
        for p in hints(&live.home).into_iter().filter(|p| local(p)) {
            groups.entry(dunce::simplified(&p).to_owned()).or_default();
        }
        self.writing.retain(|_, job| !job.is_finished());
        let mut allowed = BTreeSet::new();
        for p in groups.keys() {
            if self.eligible(live, p) {
                allowed.insert(p.clone());
            } else {
                self.disabled.insert(p.clone(), clock);
            }
        }
        // Suspend both nested roots. Neither gets to submit into the other.
        let overlapping: BTreeSet<_> = allowed
            .iter()
            .filter(|r| {
                allowed
                    .iter()
                    .chain(self.writing.keys())
                    .any(|p| p != *r && (p.starts_with(r) || r.starts_with(p)))
            })
            .cloned()
            .collect();
        for p in overlapping {
            allowed.remove(&p);
            self.disabled.insert(p, clock);
        }
        // Inactive trackers are discarded. On return, do not read earlier
        // user requests from a previous branch, disabled interval or task.
        self.disabled.retain(|_, t| *t >= clock - 130_000);
        self.idle.retain(|p, _| !self.disabled.contains_key(p));
        self.projects.retain(|p, item| {
            if allowed.contains(p) || self.writing.contains_key(p) {
                return true;
            }
            if !self.disabled.contains_key(p) && !item.watch.suspended {
                self.idle.insert(
                    p.clone(),
                    (item.watch.original.clone(), item.watch.cfg.since),
                );
            }
            false
        });
        for root in allowed {
            if self.writing.contains_key(&root) {
                continue;
            }
            let Some(install_time) = fs::metadata(root.join(".agent-kit.json"))
                .and_then(|m| m.modified())
                .ok()
            else {
                continue;
            };
            if self
                .projects
                .get(&root)
                .is_some_and(|p| p.install_time != install_time)
            {
                self.projects.remove(&root);
            }
            if !self.projects.contains_key(&root) {
                let Ok(original) = checkout(&root) else {
                    continue;
                };
                let modified = install_time
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let floor = match self.idle.remove(&root) {
                    Some((previous, since)) if previous == original => since,
                    Some(_) => clock, // A checkout change while idle requires a new turn.
                    None => clock - 120_000,
                };
                let since = self
                    .disabled
                    .remove(&root)
                    .unwrap_or(self.since)
                    .max(modified)
                    .max(floor)
                    .max(self.since);
                let cfg = Session {
                    root: root.clone(),
                    codex: live.home.clone(),
                    bin: live.bin.clone(),
                    state: self.state.clone(),
                    since,
                    no_open: self.no_open,
                    preview: self.preview,
                };
                self.projects.insert(
                    root.clone(),
                    Project {
                        watch: Track {
                            cfg,
                            original,
                            cache: HashMap::new(),
                            suspended: false,
                        },
                        last_turn: String::new(),
                        error: String::new(),
                        install_time,
                    },
                );
            }
            let item = self.projects.get_mut(&root).unwrap();
            let rows = groups.remove(&root).unwrap_or_default();
            match item.poll(rows, &live.reader) {
                Ok(job) => {
                    item.error.clear();
                    if let Some(job) = job {
                        self.writing.insert(root, job);
                    }
                }
                Err(e) => {
                    let error = e.to_string();
                    if item.error != error {
                        let _ = save(
                            &self.state.join("progress").join(key(&root)),
                            &json!({"updated":now(),"status":format!("Paused · {error}")}),
                            false,
                        );
                        item.error = error;
                    }
                }
            }
        }
        self.publish("listening for local Codex projects")
    }
}

pub fn run(state: PathBuf, home: PathBuf, since: i64, no_open: bool, preview: bool) -> Result<()> {
    let stop = state.join("stop");
    let mut scheduler = Discovery {
        state,
        since,
        preview,
        no_open,
        disabled: HashMap::new(),
        idle: HashMap::new(),
        projects: BTreeMap::new(),
        writing: BTreeMap::new(),
        previous: Value::Null,
    };
    scheduler.publish("waiting for Codex")?;
    let mut server = None;
    let mut error = String::new();
    while !stop.exists() {
        let result = (|| -> Result<()> {
            if server.is_none() {
                let home = dunce::canonicalize(&home).context("waiting for Codex home")?;
                let bin = rpc::binary()?;
                let reader = Observer::new(&bin, &scheduler.state)?;
                server = Some(Live { home, bin, reader });
            }
            scheduler.tick(server.as_ref().unwrap())
        })();
        match result {
            Ok(()) => error.clear(),
            Err(e) => {
                if error != e.to_string() {
                    error = e.to_string();
                    eprintln!("Discovery · {error}");
                }
                scheduler.publish("waiting for Codex · retrying")?;
                server = None;
            }
        }
        for _ in 0..if server.is_some() { 10 } else { 25 } {
            if stop.exists() {
                break;
            }
            thread::sleep(Duration::from_millis(200));
        }
    }
    for job in scheduler.writing.into_values() {
        let _ = job.join();
    }
    Ok(())
}
