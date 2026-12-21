use super::*;
fn hash_folder(root: &Path) -> Result<String> {
    fn add(path: &Path, hash: &mut Sha256) -> Result<()> {
        let mut entries = fs::read_dir(path)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let ty = e.file_type()?;
            let name = e.file_name();
            let bytes = name.as_encoded_bytes();
            hash.update(bytes.len().to_be_bytes());
            hash.update(bytes);
            if ty.is_dir() {
                hash.update(b"D");
                add(&e.path(), hash)?;
                hash.update(b"E")
            } else {
                ensure!(
                    ty.is_file() && e.metadata()?.len() < 16_000_000,
                    "Unexpected linked or oversized control file"
                );
                hash.update(b"F");
                hash.update(Sha256::digest(fs::read(e.path())?))
            }
        }
        Ok(())
    }
    let mut hash = Sha256::new();
    add(root, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}
fn read_thread(server: &mut rpc::Server, root: &Path, id: &str) -> Result<Vec<Value>> {
    ensure!(history::uuid(id), "Unexpected chat identifier");
    let t = server.ask("thread/read", json!({"threadId":id,"includeTurns":true}))?;
    let th = &t["thread"];
    ensure!(
        th["id"] == id && th["ephemeral"] == false && th["cwd"] == json!(root),
        "Chat identity or project did not match"
    );
    Ok(th["turns"]
        .as_array()
        .context("Missing persisted turns")?
        .clone())
}
fn read_snapshot(row: &Value, folder: &Path, since: i64) -> Result<history::Snapshot> {
    let id = row["id"].as_str().context("Missing ID")?;
    let origin = row["originator"]
        .as_str()
        .context("No identifying desktop metadata")?;
    ensure!(
        row["cwd"] == json!(folder) && history::desktop(origin) && history::uuid(id),
        "Expected a local desktop chat in the original project"
    );
    let codex = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".codex"))
        .canonicalize()?;
    let log = Path::new(
        row["path"]
            .as_str()
            .context("No local history for this chat")?,
    )
    .canonicalize()?;
    ensure!(
        log.starts_with(codex.join("sessions"))
            && log
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .ends_with(&format!("-{id}.jsonl")),
        "Unexpected history path"
    );
    history::read(&log, id, origin, folder, since)
}
fn input(turn: &Value) -> Result<String> {
    let mut msgs = turn["items"]
        .as_array()
        .context("Missing items")?
        .iter()
        .filter(|it| it["type"] == "userMessage");
    let msg = msgs.next().context("No submitted prompt in the new chat")?;
    ensure!(msgs.next().is_none(), "Extra user prompt detected");
    Ok(msg["content"]
        .as_array()
        .context("No user message content")?
        .iter()
        .filter_map(|i| i["text"].as_str())
        .collect::<Vec<_>>()
        .join(""))
}
fn reply(turn: &Value) -> Result<&str> {
    turn["items"]
        .as_array()
        .context("No turn items")?
        .iter()
        .rev()
        .find(|it| it["type"] == "agentMessage")
        .and_then(|v| v["text"].as_str())
        .map(str::trim)
        .context("No saved assistant reply")
}
impl Run {
    fn control(&self, server: &mut rpc::Server) -> Result<Option<Value>> {
        project::validate(&self.beta)?;
        let rows = server.list(Some(&self.beta), 0)?;
        if rows.is_empty() {
            return Ok(None);
        }
        ensure!(rows.len() == 1, "Project B acquired an extra chat");
        let snap = read_snapshot(&rows[0], &self.beta, self.since)?;
        if snap.active || snap.completed_ms == 0 {
            return Ok(None);
        }
        ensure!(
            snap.capacity > 0 && snap.used > 0,
            "No usage data reported for B"
        );
        ensure!(
            !history::crossed(snap.used, snap.capacity),
            "B reached 50%. Repeat with a fresh control chat in a new run."
        );
        ensure!(
            snap.latest_result.trim() == self.answer_b
                && snap.latest_request.contains(&self.answer_b),
            "B no longer has its expected control message and reply"
        );
        let turns = read_thread(server, &self.beta, &snap.thread)?;
        ensure!(
            turns.len() == 1 && turns[0]["status"] == "completed" && turns[0]["id"] == snap.turn,
            "B did not keep exactly one completed turn"
        );
        ensure!(
            self.receipts(&self.beta)?.is_empty(),
            "Unexpected checkpoint for B"
        );
        let digest = format!("{:x}", Sha256::digest(serde_json::to_vec(&turns)?));
        Ok(Some(
            json!({"thread":snap.thread,"turn":snap.turn,"used":snap.used,"capacity":snap.capacity,"turns_hash":digest,"files_hash":hash_folder(&self.beta)?}),
        ))
    }
    pub fn baseline(&self, server: &mut rpc::Server) -> Result<Value> {
        let Some(b) = self.control(server)? else {
            return Ok(waiting("Waiting for the original B reply."));
        };
        let p = state()?.join("progress").join(self.root_key(&self.beta));
        if !p.try_exists()? || file_json(&p)?["thread"] != b["thread"] {
            return Ok(waiting("Waiting for Web Kit Agent to detect B."));
        }
        ensure!(
            server.list(Some(&self.alpha), 0)?.is_empty(),
            "A was opened before B was recorded. Start a fresh run."
        );
        let baseline = self.base.join("baseline.json");
        ensure!(!baseline.try_exists()?, "B was already recorded.");
        save(&baseline, &serde_json::to_vec_pretty(&b)?)?;
        Ok(json!({"status":"ok","detail":"B recorded below 50%.","control":b}))
    }
    pub fn check(&self, server: &mut rpc::Server) -> Result<Value> {
        ensure!(
            preflight()? == self.agent_started,
            "Agent restarted during the run"
        );
        let b = file_json(&self.base.join("baseline.json"))?;
        ensure!(
            self.control(server)?.as_ref() == Some(&b),
            "Project B changed. The control files, thread or turn no longer match."
        );
        project::validate(&self.alpha)?;
        let rows = server.list(Some(&self.alpha), 0)?;
        if rows.is_empty() {
            return Ok(waiting("Waiting for the original A message."));
        }
        let original = rows
            .iter()
            .find(|r| r["originator"].as_str().is_some_and(history::desktop))
            .context("No original A desktop chat. Check the client and local project.")?;
        ensure!(
            rows.len() <= 2
                && rows
                    .iter()
                    .filter(|r| r["originator"].as_str().is_some_and(history::desktop))
                    .count()
                    == 1,
            "Unexpected extra chat in A"
        );
        let s = read_snapshot(original, &self.alpha, self.since)?;
        if s.active || s.completed_ms == 0 {
            return Ok(waiting("Waiting for the original A turn to finish."));
        }
        ensure!(
            s.original_request.contains(&self.ready_a)
                && s.original_request.contains(&self.answer_a),
            "A did not receive this run's test prompt"
        );
        ensure!(
            s.capacity > 0 && s.used > 0,
            "Missing A context readings. Unable to establish 50%."
        );
        let pct = format!("{:.2}%", 100. * s.used as f64 / s.capacity as f64);
        let files = self.receipts(&self.alpha)?;
        if !history::crossed(s.used, s.capacity) {
            ensure!(
                files.is_empty() && rows.len() == 1,
                "A continued before the threshold"
            );
            return Ok(
                json!({"status":"more","detail":format!("A reached {pct} with {} of {} tokens. No rollover yet.",s.used,s.capacity),"used":s.used,"capacity":s.capacity,"turn":s.turn}),
            );
        }
        ensure!(
            s.eligible(self.since),
            "A reached the threshold but has no complete eligible user turn"
        );
        if files.is_empty() {
            return Ok(waiting(&format!(
                "A reached {pct}. Waiting for its checkpoint."
            )));
        }
        ensure!(files.len() == 1, "More than one A checkpoint");
        let receipt = file_json(&files[0])?;
        let checkpoint = &receipt["checkpoint"];
        // Discovery can legitimately start a new observation period after an
        // idle interval. Reconstruct exactly that period while independently
        // checking the original prompt and latest turn across the entire run.
        let since = checkpoint["history_since_ms"]
            .as_i64()
            .context("Missing checkpoint observation time")?;
        ensure!(
            since >= self.agent_started && since <= s.time_ms,
            "The observation period does not cover A's triggering turn"
        );
        let observed = read_snapshot(original, &self.alpha, since.max(self.since))?;
        ensure!(
            observed.turn == s.turn
                && observed.completed_ms == s.completed_ms
                && observed.used == s.used
                && observed.capacity == s.capacity
                && observed.latest_request == s.latest_request
                && observed.original_request.contains(&self.ready_a)
                && observed.original_request.contains(&self.answer_a)
                && checkpoint["source"] == serde_json::to_value(&observed)?
                && checkpoint["project"] == json!(self.alpha)
                && checkpoint["context_threshold"] == 50,
            "A checkpoint differs from the original thread, turn or context reading"
        );
        match receipt["status"].as_str() {
            Some("continued") => {}
            Some("saved" | "created" | "submitting" | "submitted") => {
                return Ok(waiting(&format!(
                    "A reached {pct}. Waiting for the fresh turn to complete."
                )))
            }
            _ => bail!(
                "Agent result {}. {}",
                receipt["status"],
                receipt["error"].as_str().unwrap_or("No completed handoff.")
            ),
        }
        let id = receipt["new_thread"].as_str().context("No new thread ID")?;
        let turn = receipt["new_turn"].as_str().context("No new turn ID")?;
        ensure!(
            history::uuid(id)
                && history::uuid(turn)
                && id != s.thread
                && b["thread"] != id
                && turn != s.turn,
            "Expected distinct new chat and turn IDs"
        );
        let Some(row) = rows.iter().find(|r| r["id"] == id) else {
            return Ok(waiting(
                "The new chat has not appeared in local history yet.",
            ));
        };
        ensure!(
            row["originator"] == rpc::NAME,
            "The new chat was not created by Web Kit Agent"
        );
        let turns = read_thread(server, &self.alpha, id)?;
        ensure!(
            turns.len() == 1 && turns[0]["id"] == turn && turns[0]["status"] == "completed",
            "Fresh chat does not contain exactly one matching submitted turn"
        );
        let text = input(&turns[0])?;
        let payload = text
            .split_once("\n\nWeb Kit checkpoint\n")
            .context("Missing automatic checkpoint prompt")?
            .1;
        ensure!(
            text.starts_with("Continue the same Web Kit project")
                && serde_json::from_str::<Value>(payload)? == *checkpoint
                && !text.contains(&self.answer_b),
            "The submitted prompt did not match A's checkpoint"
        );
        let received = reply(&turns[0])?;
        let answer_matches = received == self.answer_a;
        let url = format!("codex://threads/{id}");
        let open = receipt["open_requested"] == true
            && receipt["url"] == url
            && receipt["navigation_error"].is_null();
        let navigation = if open {
            String::new()
        } else {
            let reason = receipt["navigation_error"]
                .as_str()
                .unwrap_or("No confirmed desktop link request");
            format!("{reason}. The prompt was already submitted. Open {url} to view it. ")
        };
        Ok(
            json!({"status":if open&&answer_matches {"ok"} else {"fail"},
            "detail":format!("A crossed at {pct} ({} / {}). One matching prompt was submitted and answered in a fresh A chat. B stayed unchanged. {}{}",
               s.used,s.capacity,navigation,if answer_matches {""}else{"The model gave a different reply than requested."}),
            "project_a":{"original":s.thread,"turn":s.turn,"used":s.used,"capacity":s.capacity,"new_chat":id,"new_turn":turn,"automatic_prompt_verified":true,"expected_reply":answer_matches,"open_requested":open,"url":url,"navigation_error":receipt["navigation_error"]},
            "project_b":b,"control_unchanged":true}),
        )
    }
}
