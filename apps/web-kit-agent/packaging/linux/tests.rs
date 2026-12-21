use super::*;

// Only run with test.sh, which sets up an isolated HOME and fake payload.
#[test]
fn lifecycle() -> io::Result<()> {
    let sandbox = PathBuf::from(env::var_os("WK_DISPOSABLE_HOME").unwrap());
    assert!(sandbox.join("stub").is_file());
    assert_eq!(fs::read(sandbox.join("stub"))?, AGENT);
    let app = Setup::paths()?;
    assert!(app.entry.starts_with(&sandbox) && app.exe.starts_with(&sandbox));
    assert!(!app.owns_registration()?);
    app.install()?;
    assert!(app.owns_registration()?);
    let entry = fs::read_to_string(&app.entry)?;
    if let Ok(check) = Command::new("desktop-file-validate")
        .arg(&app.entry)
        .output()
    {
        assert!(check.status.success(), "{check:?}");
    }
    assert!(entry.contains("User Space 100%%"));
    assert!(entry.contains("web-kit-agent\" auto\nTerminal=false"));
    assert!(app.command("status")?.contains("running"));
    assert!(app.install().is_err());
    fs::write(&app.entry, "unrelated")?;
    assert!(app.remove().is_err());
    assert_eq!(fs::read_to_string(&app.entry)?, "unrelated");
    fs::write(&app.entry, entry)?;
    app.remove()?;
    assert!(!app.exe.exists() && !app.entry.exists());
    assert_eq!(fs::read_to_string(sandbox.join("events"))?, "start\nstop\n");
    assert_eq!(fs::read_to_string(sandbox.join("checkpoints"))?, "keep");
    Ok(())
}
