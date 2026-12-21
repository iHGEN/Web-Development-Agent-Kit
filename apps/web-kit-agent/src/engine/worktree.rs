//! Compare the staged objects and actual dirty bytes across thread creation.
//! Do not persist the digest, file contents, or Git's expanded untracked list.
use super::git_command;
use anyhow::{bail, ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path},
    process::Stdio,
};

const STATUS_BYTES: u64 = 2 * 1024 * 1024;
const FILE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PATHS: usize = 4096;

fn dirty_entries(root: &Path) -> Result<Vec<u8>> {
    // v2 includes staged object IDs and modes. Disable rename detection so a
    // rename always has two ordinary records, with no quoted path parsing.
    let mut child = git_command(root)
        .args([
            "status",
            "--porcelain=v2",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut entries = Vec::new();
    let read = child
        .stdout
        .take()
        .context("Missing Git output")?
        .take(STATUS_BYTES + 1)
        .read_to_end(&mut entries);
    if read.is_err() || entries.len() as u64 > STATUS_BYTES {
        let _ = child.kill();
    }
    let status = child.wait()?;
    read?;
    ensure!(
        entries.len() as u64 <= STATUS_BYTES,
        "Git status exceeds size limit"
    );
    ensure!(status.success(), "Unable to inspect changes");
    ensure!(
        entries.is_empty() || entries.ends_with(&[0]),
        "Incomplete Git status"
    );
    Ok(entries)
}

fn path_from_bytes(bytes: &[u8]) -> Result<&Path> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        Ok(Path::new(std::ffi::OsStr::from_bytes(bytes)))
    }
    #[cfg(not(unix))]
    {
        Ok(Path::new(std::str::from_utf8(bytes)?))
    }
}

fn regular_entry(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false; // junction or other reparse point
        }
    }
    !meta.file_type().is_symlink()
}

fn dirty_file(root: &Path, name: &[u8], remaining: &mut u64, hash: &mut Sha256) -> Result<()> {
    let mut path = root.to_path_buf();
    let mut parts = path_from_bytes(name)?.components().peekable();
    ensure!(parts.peek().is_some(), "Empty changed path");
    while let Some(part) = parts.next() {
        let Component::Normal(component) = part else {
            bail!("Out-of-scope changed path");
        };
        path.push(component);
        if parts.peek().is_some() {
            let meta = fs::symlink_metadata(&path)?;
            ensure!(
                regular_entry(&meta) && meta.is_dir(),
                "Invalid parent of changed file"
            );
        }
    }
    let before = fs::symlink_metadata(&path)?;
    if before.file_type().is_symlink() {
        // The link text belongs to the checkout, its target might not.
        let link = fs::read_link(&path)?;
        let bytes = link.as_os_str().as_encoded_bytes();
        hash.update(b"L");
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
        return Ok(());
    }
    ensure!(
        regular_entry(&before) && before.is_file(),
        "Unsupported changed entry"
    );
    *remaining = remaining
        .checked_sub(before.len())
        .context("Dirty files exceed size limit")?;
    let file = File::open(&path)?;
    let opened = file.metadata()?;
    ensure!(
        regular_entry(&opened)
            && opened.is_file()
            && before.len() == opened.len()
            && before.modified()? == opened.modified()?,
        "Changed file replaced during inspection"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            (before.dev(), before.ino()) == (opened.dev(), opened.ino()),
            "Changed file replaced during inspection"
        );
        hash.update(opened.mode().to_le_bytes());
    }
    hash.update(b"F");
    hash.update(opened.len().to_le_bytes());
    let mut bytes = file.take(opened.len() + 1);
    let mut buffer = [0u8; 32 * 1024];
    let mut total = 0;
    loop {
        let n = bytes.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        total += n as u64;
    }
    ensure!(
        total == opened.len() && bytes.get_ref().metadata()?.modified()? == opened.modified()?,
        "Changed file modified during inspection"
    );
    Ok(())
}

pub(super) fn fingerprint(root: &Path) -> Result<[u8; 32]> {
    let entries = dirty_entries(root)?;
    let mut hash = Sha256::new();
    hash.update((entries.len() as u64).to_le_bytes());
    hash.update(&entries);
    let mut remaining = FILE_BYTES;
    for (i, entry) in entries.split(|b| *b == 0).enumerate() {
        if entry.is_empty() {
            continue;
        }
        ensure!(i < MAX_PATHS, "Too many changed paths");
        let name = if let Some(name) = entry.strip_prefix(b"? ") {
            name
        } else {
            // 1 XY sub mH mI mW hH hI path. Unmerged paths and dirty
            // submodules do not describe a stable set of ordinary files.
            let mut fields = entry.splitn(9, |b| *b == b' ');
            ensure!(
                fields.next() == Some(b"1") && fields.nth(1) == Some(b"N..."),
                "Ambiguous Git entry"
            );
            let mode = fields.nth(2).context("Missing worktree mode")?;
            let name = fields.nth(2).context("Missing changed path")?;
            if mode == b"000000" {
                continue;
            } // deleted; record already hashed
            name
        };
        dirty_file(root, name, &mut remaining, &mut hash)?;
    }
    Ok(hash.finalize().into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{tempdir, TempDir};

    fn git(root: &Path, args: &[&str]) -> Vec<u8> {
        let out = git_command(root)
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Test",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        out.stdout
    }

    fn repo() -> TempDir {
        let temp = tempdir().unwrap();
        let root = temp.path();
        git(root, &["init", "-q", "-b", "main"]);
        fs::write(root.join("score"), b"base").unwrap();
        git(root, &["add", "score"]);
        git(root, &["commit", "-qm", "base"]);
        temp
    }

    #[test]
    fn same_status_edits_change_the_fingerprint_in_both_layers() {
        let dir = repo();
        let root = dir.path();
        let file = root.join("score");
        let status = || git(root, &["status", "--porcelain=v1"]);
        let staged = |value| {
            fs::write(&file, value).unwrap();
            git(root, &["add", "score"]);
            fs::write(&file, b"work").unwrap();
            assert_eq!(status(), b"MM score\n");
            fingerprint(root).unwrap()
        };
        assert_ne!(staged("rev1"), staged("rev2"));
        let before = fingerprint(root).unwrap();
        fs::write(&file, b"more").unwrap();
        assert_eq!(status(), b"MM score\n");
        assert_ne!(before, fingerprint(root).unwrap());
    }

    #[test]
    fn detects_untracked_content_deletions_and_renames() {
        let dir = repo();
        let root = dir.path();
        let before = fingerprint(root).unwrap();
        git(root, &["mv", "score", "new file"]);
        let renamed = fingerprint(root).unwrap();
        assert_ne!(renamed, before);
        fs::remove_file(root.join("new file")).unwrap();
        assert_ne!(renamed, fingerprint(root).unwrap());
        fs::create_dir(root.join("nested")).unwrap();
        let file = root.join("nested").join("a spaced name");
        fs::write(&file, b"one").unwrap();
        let nested = fingerprint(root).unwrap();
        fs::write(file, b"two").unwrap();
        assert_ne!(nested, fingerprint(root).unwrap());
    }

    #[test]
    fn refuses_over_budget_files_before_reading_contents() {
        let dir = repo();
        File::create(dir.path().join("large"))
            .unwrap()
            .set_len(FILE_BYTES + 1)
            .unwrap();
        assert!(fingerprint(dir.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn hashes_link_text_without_following_the_target() {
        use std::os::unix::fs::symlink;
        let dir = repo();
        let external = tempdir().unwrap();
        let target = external.path().join("target");
        let link = dir.path().join("sym\nlink");
        fs::write(&target, b"first").unwrap();
        symlink(&target, &link).unwrap();
        let before = fingerprint(dir.path()).unwrap();
        fs::write(&target, b"other").unwrap();
        assert_eq!(before, fingerprint(dir.path()).unwrap());
        fs::remove_file(&link).unwrap();
        symlink("missing", &link).unwrap();
        assert_ne!(before, fingerprint(dir.path()).unwrap());
    }
}
