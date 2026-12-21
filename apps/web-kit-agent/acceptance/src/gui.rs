use super::*;
use std::{
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

const SCRIPT: &str = r#"
on run argv
  set msg to item 1 of argv
  set choices to items 2 thru -1 of argv
  activate
  try
    set response to display dialog msg buttons choices default button 1 with title "Web Kit Rollover Test"
    return button returned of response
  on error number -128
    return item 1 of choices
  end try
end run
"#;
fn dialog(msg: &str, choices: &[&str]) -> Result<String> {
    let result = Command::new("/usr/bin/osascript")
        .args(["-e", SCRIPT, msg])
        .args(choices)
        .output()?;
    ensure!(
        result.status.success(),
        "Could not display the test dialog. {}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(String::from_utf8_lossy(&result.stdout).trim().to_owned())
}
fn open(target: &str) -> Result<()> {
    ensure!(Command::new("/usr/bin/open").arg(target).status()?.success(),"macOS could not open this destination. Check that your signed-in desktop app handles Codex links.");
    Ok(())
}
fn copy(text: &str) -> Result<()> {
    let mut c = Command::new("/usr/bin/pbcopy")
        .env("LC_ALL", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .spawn()?;
    c.stdin
        .take()
        .context("No clipboard input")?
        .write_all(text.as_bytes())?;
    ensure!(
        c.wait()?.success(),
        "macOS did not accept the clipboard sample"
    );
    Ok(())
}
fn initial(run: &Run, b: bool) -> Result<bool> {
    let (project, prompt, desc) = if b {
        (&run.beta,&run.prompt_b,
        "1 of 3    •    Control chat\n\nOpen B, choose the local folder if prompted and send the prefilled message once. Keep the chat open and leave it untouched. After its reply, the test records B’s files and conversation.\n\nThis step will not send the message for you.")
    } else {
        (&run.alpha,&run.prompt_a,
        "2 of 3    •    Trigger chat\n\nLeave B open. In A choose the local folder and use the same model. Send the prefilled message once. If below 50%, this helper will offer you a sample to paste into the same A chat.\n\nAfter crossing, do not start a chat, click a link or press Send again. Watch whether the new chat appears on its own.")
    };
    let button = if b { "Open B" } else { "Open A" };
    if dialog(
        &format!("{desc}\n\n{}", project.display()),
        &["Stop", button],
    )? != button
    {
        return Ok(false);
    }
    open(&flow::initial_link(project, prompt)?)?;
    Ok(true)
}
fn stopped() -> Value {
    json!({"status":"stopped","detail":"Test stopped. Stopping the test does not cancel work already submitted to Codex."})
}

fn poll(run: &Run, server: &mut rpc::Server, b: bool) -> Result<Value> {
    let mut deadline = Instant::now() + Duration::from_secs(150);
    let mut last = String::new();
    loop {
        sleep(Duration::from_millis(1500));
        let response = if b {
            run.baseline(server)
        } else {
            run.check(server)
        };
        let v = match response {
            Ok(v) => v,
            Err(e) if e.to_string().contains("incomplete record") && Instant::now() < deadline => {
                continue
            }
            Err(e) => return Err(e),
        };
        let detail = v["detail"].as_str().unwrap_or_default();
        match v["status"].as_str() {
            Some("ok" | "fail") => return Ok(v),
            Some("more") if v["turn"] != last => {
                let used = v["used"].as_u64().unwrap_or_default();
                let cap = v["capacity"].as_u64().unwrap_or_default();
                let size = flow::sample_size(used, cap)?;
                let warning = if run.quick && cap > 48000 {
                    "\n\nThe smaller project window was not applied. Continuing with this larger window may use many more tokens."
                } else {
                    ""
                };
                let choice=dialog(&format!("{detail}{warning}\n\nCopy about {size} tokens of synthetic numeric data and a short instruction? This replaces the clipboard. Paste and send only in the ORIGINAL A chat. It uses your real model quota.\n\nLeave B untouched. Once A reaches 50%, watch for an automatic new chat.",),&["Stop","Wait","Copy sample"])?;
                match choice.as_str() {
                    "Copy sample" => {
                        copy(&flow::sample(run, used, cap)?)?;
                        last = v["turn"].as_str().unwrap().to_owned();
                    }
                    "Wait" => last = v["turn"].as_str().unwrap().to_owned(),
                    _ => return Ok(stopped()),
                }
                deadline = Instant::now() + Duration::from_secs(150);
            }
            _ => {}
        }
        if Instant::now() >= deadline {
            let offer = if b {
                "Copy B prompt"
            } else if v["status"] == "more" {
                "Offer sample"
            } else {
                "Copy A prompt"
            };
            let waiting_for_initial =
                detail.starts_with("Waiting for the original") && last.is_empty();
            let options = if waiting_for_initial || v["status"] == "more" {
                vec!["Stop", "Wait", offer]
            } else {
                vec!["Stop", "Wait"]
            };
            let choice=dialog(&format!("{detail}\n\nIf the message was already sent, wait for local history. Do not create another chat. If your first composer stayed blank, you can copy the original prompt and send it once in that same project."),&options)?;
            if choice == "Stop" {
                return Ok(stopped());
            }
            if choice == offer {
                if v["status"] == "more" {
                    last.clear()
                } else {
                    copy(if b { &run.prompt_b } else { &run.prompt_a })?
                }
            }
            deadline = Instant::now() + Duration::from_secs(150);
        }
    }
}

fn test(run: &Run) -> Result<(Value, String)> {
    let mut server = run.monitor()?;
    if !initial(run, true)? {
        return Ok((stopped(), "not asked".into()));
    }
    let b = poll(run, &mut server, true)?;
    if b["status"] != "ok" {
        return Ok((b, "not asked".into()));
    }
    if !initial(run, false)? {
        return Ok((stopped(), "not asked".into()));
    }
    let a = poll(run, &mut server, false)?;
    if a["status"] != "ok" {
        return Ok((a, "not asked".into()));
    }
    // Give macOS time to route the link before bringing up our own dialog.
    sleep(Duration::from_secs(8));
    let selection=dialog(&format!("3 of 3    •    Visual confirmation\n\nThe submitted prompt and reply are saved in a different A chat. Did Codex automatically display that new chat with this assistant reply?\n\n{}\n\nChoose Yes only if it appeared without you opening a link, selecting a chat or submitting the continuation. A sidebar entry alone is insufficient.",run.answer_a),&["Unsure","No","Yes"])?;
    // Recheck both projects after the visual step. Late duplicate turns fail.
    Ok((run.check(&mut server)?, selection.to_lowercase()))
}

fn execute() -> Result<()> {
    let bundle = env::current_exe()?;
    let template = bundle
        .parent()
        .and_then(Path::parent)
        .context("Missing app resources")?
        .join("Resources/template");
    let parent = home()?.join("Web Kit Rollover Tests");
    if !parent.try_exists()? {
        create_dir(&parent)?
    }
    ensure!(
        parent.symlink_metadata()?.is_dir() && parent.canonicalize()? == parent,
        "The test directory must not be linked"
    );
    let file = parent.join(".test.lock");
    ensure!(
        !file.try_exists()? || file.symlink_metadata()?.is_file(),
        "Invalid test lock file"
    );
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(&file)?;
    lock.try_lock()
        .context("Another test may be running. Close that test first.")?;
    preflight()?;
    let mode=dialog("Test the installed agent in two new Web Kit folders. Sign in to the Codex desktop app first. Leave other Web Kit chats idle. This uses your real model quota and leaves two disposable folders, local chats and a report.\n\nQuick requests a 48,000-token window only in A. Normal uses your usual window and can cost substantially more. Both check the actual reported 50% threshold. Neither changes global settings.",&["Cancel","Normal","Quick"])?;
    if mode == "Cancel" {
        return Ok(());
    }
    let run = Run::prepare(&template, mode == "Quick")?;
    let (machine, visual) = test(&run).unwrap_or_else(|e| (failure(&e), "not confirmed".into()));
    let summary = flow::report(&run, &machine, &visual)?;
    if dialog(&summary, &["Done", "Show report"])? == "Show report" {
        open(
            run.base
                .join("RESULT.txt")
                .to_str()
                .context("Invalid report path")?,
        )?;
    }
    Ok(())
}
pub fn start() {
    if let Err(e) = execute() {
        let _ = dialog(
            &format!("Could not start or finish the test.\n\n{e:#}"),
            &["OK"],
        );
    }
}
