//! Run with rustc --edition=2021 --test setup.rs -o /tmp/web-kit-setup-tests.
//! All actions use private fixtures and injected test programs. No GUI calls.
use super::*;

struct Fixture(Setup);
impl std::ops::Deref for Fixture {
    type Target = Setup;
    fn deref(&self) -> &Setup {
        &self.0
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.home);
    }
}
fn fixture() -> Fixture {
    let home = env::temp_dir().canonicalize().unwrap().join(format!(
        "web-kit-test & <{}> {}",
        std::process::id(),
        std::thread::current().name().unwrap()
    ));
    fs::create_dir(&home).unwrap();
    let app = Setup {
        source: home.join("helper"),
        launchctl: home.join("launchctl"),
        home,
        domain: "gui/1234".into(),
    };
    let helper = br#"#!/bin/sh
set -eu
case "$1" in
   status) if test -f "$HOME/busy"; then echo running; else echo stopped; fi;;
   stop) rm -f "$HOME/busy"; echo stopping;;
   *) exit 99;;
esac
"#;
    let ctl = br#"#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$1" in
   print) test "$2" = gui/1234/dev.ihgen.web-kit-agent; test -f loaded;;
   bootout) test "$2" = gui/1234/dev.ihgen.web-kit-agent; test ! -f busy; rm loaded;;
   bootstrap) test "$2" = gui/1234
      test -f "$3"
      if test -f fail-once; then rm fail-once; exit 5; fi
      test ! -f loaded
      touch loaded busy;;
   *) exit 98;;
esac
"#;
    replace(&app.source, Some(helper), 0o700).unwrap();
    replace(&app.launchctl, Some(ctl), 0o700).unwrap();
    Fixture(app)
}
#[test]
fn install_update_remove_preserves_checkpoints() {
    let app = fixture();
    let checkpoint = app.home.join(".web-kit-agent/checkpoints/a.json");
    fs::create_dir_all(checkpoint.parent().unwrap()).unwrap();
    fs::write(&checkpoint, b"previous task").unwrap();
    app.change(false).unwrap();
    assert!(app.loaded().unwrap());
    assert_eq!(app.agent("status").unwrap(), "running\n");
    let verify = r#"import plistlib,sys,pathlib,stat
p,exe=map(pathlib.Path,sys.argv[1:])
d=plistlib.loads(p.read_bytes())
assert d["Label"]=="dev.ihgen.web-kit-agent"
assert d["ProgramArguments"]==[str(exe),"auto"]
assert d["RunAtLoad"] and not d["KeepAlive"]["SuccessfulExit"]
assert stat.S_IMODE(p.stat().st_mode)==0o600
assert stat.S_IMODE(exe.stat().st_mode)==0o700
assert pathlib.Path(d["WorkingDirectory"]).is_dir()"#;
    assert!(Command::new("python3")
        .args(["-c", verify])
        .arg(app.plist())
        .arg(app.binary())
        .status()
        .unwrap()
        .success());
    let mut helper = fs::read(&app.source).unwrap();
    helper.extend_from_slice(b"# v2\n");
    replace(&app.source, Some(&helper), 0o700).unwrap();
    app.change(false).unwrap();
    assert_eq!(fs::read(app.binary()).unwrap(), helper);
    assert!(app.loaded().unwrap());
    app.change(true).unwrap();
    assert!(!app.loaded().unwrap() && !app.binary().exists() && !app.plist().exists());
    assert_eq!(fs::read(&checkpoint).unwrap(), b"previous task");
}
#[test]
fn failed_registration_restores_previous_files_and_job() {
    let app = fixture();
    let fail = app.home.join("fail-once");
    fs::write(&fail, b"").unwrap();
    assert!(app.change(false).is_err());
    assert!(!app.plist().exists() && !app.binary().exists());
    app.change(false).unwrap();
    let prior = fs::read(app.binary()).unwrap();
    fs::write(&fail, b"").unwrap();
    let mut helper = prior.clone();
    helper.extend_from_slice(b"# v2\n");
    replace(&app.source, Some(&helper), 0o700).unwrap();
    assert!(app.change(false).is_err());
    assert!(app.loaded().unwrap());
    assert_eq!(fs::read(app.binary()).unwrap(), prior);
}
#[test]
fn refuses_unmanaged_or_linked_files() {
    let app = fixture();
    ensure_dir(app.plist().parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&app.source, app.plist()).unwrap();
    assert!(app.change(false).is_err());
    fs::remove_file(app.plist()).unwrap();
    fs::write(app.plist(), b"unmanaged file").unwrap();
    assert!(app.change(true).is_err());
    assert_eq!(fs::read(app.plist()).unwrap(), b"unmanaged file");
}
