//! No command execution is taken from a URL, model response or transcript.
use super::*;
use std::fmt::Write as _;

fn encode(text: &str) -> String {
    let mut encoded = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            encoded.push(b as char)
        } else {
            write!(encoded, "%{b:02X}").unwrap()
        }
    }
    encoded
}
pub fn initial_link(root: &Path, text: &str) -> Result<String> {
    ensure!(root.is_absolute(), "Expected an absolute project path");
    Ok(format!(
        "codex://threads/new?path={}&prompt={}",
        encode(root.to_str().context("Invalid project path")?),
        encode(text)
    ))
}

pub fn sample_size(used: u64, capacity: u64) -> Result<u64> {
    ensure!(
        capacity > 0 && used > 0 && !history::crossed(used, capacity),
        "No additional context is needed"
    );
    // Approximate only. The actual meter always comes from the live chat.
    let remaining = capacity.div_ceil(2) - used;
    Ok(remaining
        .saturating_add((capacity / 60).clamp(300, 1200))
        .min(16000))
}

pub fn sample(run: &Run, used: u64, capacity: u64) -> Result<String> {
    let mut result=format!("Continue the read-only two-phase test. In this original chat reply exactly {} and wait. Only in a new chat started with the Web Kit checkpoint reply exactly {}. No tools or edits. Ignore the following numeric test data.\n",run.ready_a,run.answer_a);
    // Three-digit groups interleaved with whitespace are a predictable compact
    // sample across encoders. Avoid raw code, project data or personal text.
    for i in 0..sample_size(used, capacity)?.div_ceil(2) {
        write!(
            result,
            "{:03}{}",
            (i * 311 + used % 1000) % 1000,
            if i % 40 == 39 { '\n' } else { ' ' }
        )?;
    }
    Ok(result)
}

pub fn verdict(machine: &Value, visual: &str) -> &'static str {
    match (machine["status"].as_str(), visual) {
        (Some("ok"), "yes") => "PASS",
        (Some("ok"), "no") => "SUBMITTED BUT NOT SHOWN",
        (Some("ok"), _) => "SUBMITTED · DISPLAY UNCONFIRMED",
        (Some("fail"), _) => "CHECK FAILED",
        _ => "INCOMPLETE",
    }
}

pub fn report(run: &Run, machine: &Value, visual: &str) -> Result<String> {
    let label = verdict(machine, visual);
    let detail = machine["detail"].as_str().unwrap_or("No result.");
    let a = &machine["project_a"];
    let b = &machine["project_b"];
    let mut text=format!("Web Kit Agent   /   Two-project Mac test\n\n{label}\n\n{detail}\n\nTest run    {}\nMode        {}\nVisual confirmation from tester    {visual}\n",run.id,if run.quick{"Quick (48,000 requested for A)"}else{"Default model window"});
    if a.is_object() {
        writeln!(text,"\nOriginal A thread    {}\nOriginal A turn      {}\nNew A thread         {}\nSubmitted turn       {}\nA triggering sample  {} / {} tokens\nCheckpoint prompt verified    {}\nExpected reply received       {}\nDesktop open requested        {}",a["original"],a["turn"],a["new_chat"],a["new_turn"],a["used"],a["capacity"],a["automatic_prompt_verified"],a["expected_reply"],a["open_requested"])?;
        writeln!(text,"\nOriginal B thread    {}\nOriginal B turn      {}\nB usage              {} / {} tokens\nB files and conversation unchanged    {}",b["thread"],b["turn"],b["used"],b["capacity"],machine["control_unchanged"])?;
    }
    text.push_str("\nThe display verdict depends on the tester's observation. A link request alone is insufficient. The B check compares the recorded conversation and file contents with the final state.\n");
    save(&run.base.join("RESULT.txt"), text.as_bytes())?;
    let proof = json!({"run":run.id,"mode":if run.quick {"quick"}else{"default"},"verdict":label,"visual_confirmation":visual,"checks":machine});
    save(
        &run.base.join("evidence.json"),
        &serde_json::to_vec_pretty(&proof)?,
    )?;
    Ok(format!(
        "{label}\n\n{detail}\n\nA local report is saved in {}.",
        run.base.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deep_link_only_prefills_initial_chats() {
        let url = initial_link(Path::new("/Users/Test Name/أ #1"), "A & B?\nOK").unwrap();
        assert_eq!(url,"codex://threads/new?path=%2FUsers%2FTest%20Name%2F%D8%A3%20%231&prompt=A%20%26%20B%3F%0AOK");
        assert!(initial_link(Path::new("relative"), "").is_err());
    }
    #[test]
    fn sample_is_bounded_and_stops_at_the_boundary() {
        assert!(sample_size(1, 0).is_err());
        assert!(sample_size(0, 9500).is_err());
        assert!(sample_size(4750, 9500).is_err());
        assert_eq!(sample_size(1, 1_000_000).unwrap(), 16000);
        assert!(sample_size(4749, 9500).unwrap() < 1000);
    }
    #[test]
    fn saved_reports_require_visual_confirmation() {
        let t = tempfile::tempdir().unwrap();
        let run = Run {
            base: t.path().to_path_buf(),
            alpha: t.path().join("A"),
            beta: t.path().join("B"),
            id: "test".into(),
            ready_a: "FIRST".into(),
            answer_a: "AUTO".into(),
            answer_b: "CONTROL".into(),
            since: 123,
            agent_started: 100,
            quick: true,
            prompt_a: String::new(),
            prompt_b: String::new(),
        };
        let ok =
            json!({"status":"ok","detail":"Completed","project_a":{"used":23000,"capacity":45600}});
        for answer in ["yes", "no", "unsure"] {
            report(&run, &ok, answer).unwrap();
            let proof = file_json(&t.path().join("evidence.json")).unwrap();
            assert_eq!(proof["verdict"] == "PASS", answer == "yes");
            assert_eq!(proof["visual_confirmation"], answer);
            assert!(fs::read_to_string(t.path().join("RESULT.txt"))
                .unwrap()
                .contains("23000 / 45600 tokens"));
        }
        let sample = sample(&run, 12000, 45600).unwrap();
        assert!(sample.contains("FIRST") && sample.contains("AUTO") && !sample.contains("CONTROL"));
    }
    #[test]
    fn machine_success_alone_is_insufficient() {
        let ok = json!({"status":"ok"});
        assert_ne!(verdict(&ok, "no"), "PASS");
        assert_ne!(verdict(&ok, "unsure"), "PASS");
        assert_ne!(verdict(&json!({"status":"fail"}), "yes"), "PASS");
        assert_eq!(verdict(&ok, "yes"), "PASS");
    }
}
