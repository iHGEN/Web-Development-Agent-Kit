// Only create new files. Uninstall removes matching files and leaves all
// unrelated files, including the user's checkpoint directory, alone.
use std::{
    fs,
    io::{self, Write},
    path::Path,
};

pub fn matches_file(path: &Path, image: &[u8]) -> io::Result<bool> {
    let meta = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let mut regular = meta.is_file();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        regular &= meta.file_attributes() & 0x400 == 0;
    }
    #[cfg(not(windows))]
    {
        regular &= !meta.is_symlink();
    }
    if regular && meta.len() == image.len() as u64 && fs::read(path)? == image {
        return Ok(true);
    }
    Err(io::Error::other(format!("This file belongs to another installation or has changed. Use the matching installer to manage it.\n\n{}",path.display())))
}

pub fn remove(path: &Path, image: &[u8]) -> io::Result<()> {
    if matches_file(path, image)? {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn create(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create_new(path)?;
    let result = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

pub fn install(
    agent: &Path,
    agent_image: &[u8],
    startup: &Path,
    launcher_image: &[u8],
) -> io::Result<()> {
    create(agent, agent_image)?;
    if let Err(e) = create(startup, launcher_image) {
        remove(agent, agent_image)?;
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    fn fixture(test: impl FnOnce(PathBuf, PathBuf)) {
        let dir = std::env::temp_dir().join(format!(
            "wk-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        test(dir.join("Web Kit Agent.exe"), dir.join("Sign in.exe"));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn round_trip_preserves_private_data() {
        fixture(|a, b| {
            let saved = a.with_file_name("checkpoint.json");
            fs::write(&saved, b"private").unwrap();
            install(&a, b"agent", &b, b"startup").unwrap();
            assert!(matches_file(&a, b"agent").unwrap());
            assert!(matches_file(&b, b"startup").unwrap());
            assert!(install(&a, b"new", &b, b"new").is_err());
            remove(&b, b"startup").unwrap();
            remove(&a, b"agent").unwrap();
            assert!(!a.exists() && !b.exists());
            assert_eq!(fs::read(saved).unwrap(), b"private");
        });
    }
    #[test]
    fn collision_leaves_other_launcher_untouched() {
        fixture(|a, b| {
            fs::write(&b, b"other").unwrap();
            assert!(install(&a, b"agent", &b, b"startup").is_err());
            assert!(!a.exists());
            assert!(remove(&b, b"startup").is_err());
            assert_eq!(fs::read(&b).unwrap(), b"other");
        });
    }
    #[test]
    fn incomplete_uninstall_can_resume() {
        fixture(|a, b| {
            install(&a, b"agent", &b, b"startup").unwrap();
            remove(&b, b"startup").unwrap();
            remove(&b, b"startup").unwrap();
            remove(&a, b"agent").unwrap();
            assert!(!a.exists() && !b.exists());
        });
    }
}
