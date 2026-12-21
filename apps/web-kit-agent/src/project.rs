//! Read-only admission checks. Never walk up to an enclosing Web Kit install.
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};

const REQUIRED: &[&str] = &[
    "rules/workflow.md",
    "rules/context-rollover.md",
    "bin/work-progress.mjs",
    "bin/context-supervisor.mjs",
    "bin/provider-bridge.mjs",
    "bin/session-controller.mjs",
];

// Check each directory before inspecting any of its children. Missing state is
// normal on a new installation, whereas inaccessible or aliased state is not.
fn present(path: &Path, directory: bool) -> Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e).with_context(|| format!("Inspect {}", path.display())),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT includes junctions.
        ensure!(
            meta.file_attributes() & 0x400 == 0,
            "Reparse point at {}",
            path.display()
        );
    }
    let valid = if directory {
        meta.is_dir()
    } else {
        meta.is_file() && meta.len() > 0
    };
    ensure!(
        valid && !meta.is_symlink(),
        "Invalid or linked Web Kit path {}",
        path.display()
    );
    Ok(true)
}

fn exact_root(root: &Path) -> Result<PathBuf> {
    ensure!(!root.as_os_str().is_empty(), "Select a project root");
    let absolute = std::env::current_dir()?.join(root);
    let mut path = PathBuf::new();
    for part in absolute.components() {
        ensure!(
            part != Component::ParentDir,
            "Use a project path without '..'"
        );
        path.push(part.as_os_str());
        if matches!(part, Component::Normal(_)) {
            ensure!(
                present(&path, true)?,
                "Missing project directory {}",
                path.display()
            );
        }
    }
    Ok(path.canonicalize()?)
}

fn read_record(path: &Path) -> Result<Option<Value>> {
    if !present(path, false)? {
        return Ok(None);
    }
    const LIMIT: u64 = 2 * 1024 * 1024;
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= LIMIT as usize,
        "Oversized Web Kit record {}",
        path.display()
    );
    let record = serde_json::from_slice(&bytes)
        .with_context(|| format!("Invalid JSON in {}", path.display()))?;
    Ok(Some(record))
}

pub fn validate(root: &Path) -> Result<PathBuf> {
    let root = exact_root(root)?;
    let marker = read_record(&root.join(".agent-kit.json"))?
        .context("Missing .agent-kit.json at project root")?;
    ensure!(
        marker["kit"] == "web-dev-agent-kit"
            && marker["runtime"] == "node+npm"
            && marker["version"]
                .as_str()
                .is_some_and(|v| !v.trim().is_empty()),
        "Expected an installed Web Kit project"
    );
    let enabled = |v: &Value| {
        v.as_bool() == Some(true)
            || (v.is_object()
                && v.get("enabled").is_none_or(|b| b.as_bool() == Some(true))
                && v.get("disabled").is_none_or(|b| b.as_bool() == Some(false)))
    };
    ensure!(enabled(&marker), "Web Kit disabled for this project");
    for key in [
        "context_supervisor",
        "context_rollover",
        "supervisor",
        "supervision",
        "rollover",
    ] {
        if let Some(option) = marker.get(key) {
            ensure!(enabled(option), "Web Kit {key} disabled for this project");
        }
    }
    let core = root.join(".agent-core");
    for dir in [&core, &core.join("rules"), &core.join("bin")] {
        ensure!(
            present(dir, true)?,
            "Missing Web Kit directory {}",
            dir.display()
        );
    }
    for name in REQUIRED {
        ensure!(
            present(&core.join(name), false)?,
            "Missing Web Kit runtime file .agent-core/{name}"
        );
    }
    Ok(root)
}

fn inspect_supervisors(root: &Path) -> Result<bool> {
    let core = exact_root(root)?.join(".agent-core");
    let state = core.join("state");
    if !present(&core, true)? || !present(&state, true)? {
        return Ok(false);
    }
    if let Some(record) = read_record(&state.join("session-controller.json"))? {
        if !matches!(
            record["status"].as_str(),
            Some("done" | "blocked" | "provider_error" | "max_cycles_reached")
        ) {
            return Ok(true);
        }
    }
    let rollover = state.join("context-rollover");
    let supervisors = rollover.join("supervisors");
    if !present(&rollover, true)? || !present(&supervisors, true)? {
        return Ok(false);
    }
    for entry in fs::read_dir(supervisors)? {
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == "json") {
            let record = read_record(&path)?.context("Supervisor record disappeared")?;
            if !matches!(record["status"].as_str(), Some("exited" | "failed")) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// A stale running marker or unreadable ownership state requires reconciliation.
/// Neither age nor PID alone establishes that the old writer has stopped.
pub fn has_supervisor(root: &Path) -> bool {
    inspect_supervisors(root).unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::{tempdir, TempDir};

    fn fixture() -> (TempDir, PathBuf, Value) {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap().join("project");
        let marker = json!({"kit":"web-dev-agent-kit","runtime":"node+npm","version":"1.9.0"});
        for file in REQUIRED {
            let path = root.join(".agent-core").join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "fixture").unwrap();
        }
        fs::write(root.join(".agent-kit.json"), marker.to_string()).unwrap();
        (dir, root, marker)
    }

    #[test]
    fn only_an_exact_install_qualifies_and_inspection_creates_no_state() {
        let (_dir, root, _) = fixture();
        assert_eq!(validate(&root).unwrap(), root);
        assert!(!has_supervisor(&root));
        assert!(!root.join(".agent-core/state").exists());
        let nested = root.join("child");
        fs::create_dir_all(nested.join(".git")).unwrap();
        assert!(validate(&nested).is_err());
        fs::remove_file(root.join(".agent-core/bin/provider-bridge.mjs")).unwrap();
        assert!(validate(&root).is_err());
    }

    #[test]
    fn reject_invalid_or_disabled_installs() {
        let (_dir, root, mut marker) = fixture();
        let file = root.join(".agent-kit.json");
        for bad in ["{", "{}", r#"{"kit":"web-dev-agent-kit"}"#] {
            fs::write(&file, bad).unwrap();
            assert!(validate(&root).is_err());
        }
        for key in ["context_rollover", "context_supervisor", "enabled"] {
            for flag in [json!(false), json!({"enabled":false})] {
                let mut disabled = marker.clone();
                disabled[key] = flag;
                fs::write(&file, disabled.to_string()).unwrap();
                assert!(validate(&root).is_err());
            }
        }
        marker["context_rollover"] = json!({"threshold_percent":50});
        fs::write(&file, marker.to_string()).unwrap();
        assert!(validate(&root).is_ok());
    }

    #[test]
    fn both_native_owners_must_be_finished() {
        let (_dir, root, _) = fixture();
        let state = root.join(".agent-core/state");
        let owners = state.join("context-rollover/supervisors");
        fs::create_dir_all(&owners).unwrap();
        fs::write(owners.join("previous.json"), r#"{"status":"exited"}"#).unwrap();
        let file = owners.join("latest.json");
        for record in [r#"{"status":"running","pid":123}"#, "bad", "{}"] {
            fs::write(&file, record).unwrap();
            assert!(has_supervisor(&root));
        }
        fs::write(&file, r#"{"status":"failed"}"#).unwrap();
        assert!(!has_supervisor(&root));
        let controller = state.join("session-controller.json");
        fs::write(&controller, r#"{"status":"running"}"#).unwrap();
        assert!(has_supervisor(&root));
        fs::write(&controller, r#"{"status":"done"}"#).unwrap();
        assert!(!has_supervisor(&root));
    }

    #[cfg(unix)]
    #[test]
    fn aliases_cannot_supply_runtime_or_hide_ownership() {
        use std::os::unix::fs::symlink;
        let (dir, root, _) = fixture();
        let linked = dir.path().join("alias");
        symlink(&root, &linked).unwrap();
        assert!(validate(&linked).is_err());
        symlink(dir.path(), root.join(".agent-core/state")).unwrap();
        assert!(has_supervisor(&root));
        for name in [
            ".agent-kit.json",
            ".agent-core/bin",
            ".agent-core/rules/workflow.md",
        ] {
            let path = root.join(name);
            let outside = dir.path().join(path.file_name().unwrap());
            fs::rename(&path, &outside).unwrap();
            symlink(&outside, &path).unwrap();
            assert!(validate(&root).is_err());
            fs::remove_file(&path).unwrap();
            fs::rename(outside, path).unwrap();
        }
    }
}
