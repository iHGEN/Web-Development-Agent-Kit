#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const installer = fileURLToPath(new URL("../scripts/agent-kit.mjs", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-chatgpt-"));
const root = path.join(tmp, "project");
const clone = path.join(tmp, "fresh");
const adapter = ".agent-core/bin/chatgpt.mjs";
const native = ".agent-core/bin/work-progress.mjs";
const env = { ...process.env };
delete env.WEB_KIT_CONTEXT_SUPERVISOR_ACTIVE;
delete env.WEB_KIT_SESSION_CONTROLLER;
function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { cwd: root, env, encoding: "utf8", windowsHide: true, ...options });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result.stdout.trim();
}
const git = (...args) => run("git", args);
const app = (...args) => JSON.parse(run(process.execPath, [adapter, ...args]));
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const job = () => JSON.parse(read(".agent-core/state/jobs/T1.json"));
function fail(args, options = {}) {
  const result = spawnSync(process.execPath, [adapter, ...args], { cwd: root, env, encoding: "utf8", ...options });
  assert.equal(result.status, 1, `Expected rejection of ${args}: ${result.stdout.slice(0, 100)}`);
  return result.stderr;
}

try {
  fs.mkdirSync(root);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("remote", "add", "origin", "https://fixture@github.com/Team/Example.git");
  fs.writeFileSync(path.join(root, "AGENTS.md"), "Preserve this line.\n");
  for (const action of ["install", "update"]) {
    run(process.execPath, [installer, action, root]);
    assert.match(read("AGENTS.md"), /Preserve this line/);
    assert.match(read(".agent-core/rules/chatgpt.md"), /chatgpt\.mjs resume/);
    assert.equal(read("AGENTS.md").split(".agent-core/rules/chatgpt.md").length, 2);
    for (const file of ["CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md", ".cursor/rules/ihgen-web-kit.mdc"]) {
      assert.doesNotMatch(read(file), /rules\/chatgpt\.md/);
    }
  }
  git("add", ".");
  git("commit", "-qm", "Installed project");

  // Ordinary CLI tracking must never create an app checkpoint.
  run(process.execPath, [native, "start", "--task-id", "CLI", "--classification", "SMALL"]);
  assert.equal(app("resume").result, "none");
  for (const key of ["WEB_KIT_CONTEXT_SUPERVISOR_ACTIVE", "WEB_KIT_SESSION_CONTROLLER"]) {
    fail(["start", "--task-id", "NATIVE"], { env: { ...env, [key]: "1" } });
    assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/jobs/NATIVE.json")));
  }
  fail(["start", "--task-id", "T1", "--project", ".."]);
  app("start", "--task-id", "T1", "--classification", "SMALL", "--title", "First task");
  app("cycle", "--task-id", "T1", "--kind", "implementation", "--evidence", "Added parser");
  const packet = app("update", "--task-id", "T1", "--status", "TESTING", "--next", "Check invalid input");
  assert.equal(packet.repository, "team/example");
  assert.equal(packet.dirty, false);
  assert.equal(packet.pr_bound, false);
  assert.equal(packet.next_action, "Check invalid input");
  assert.ok(packet.evidence.includes("Added parser"));
  assert.equal(packet.revision, job().revision);
  const input = JSON.stringify(packet);
  assert.doesNotMatch(input, /fixture@|context_percent|context-handoff/);
  assert.ok(Buffer.byteLength(input) <= 8192);
  assert.deepEqual(app("resume"), { result: "verify", reasons: [], checkpoint: packet });
  assert.equal(app("resume", "OTHER").result, "none");
  fail(["update", "--task-id", "T1", "--status", "DONE"]);
  assert.deepEqual(app("resume").checkpoint, packet);
  assert.equal(job().revision, packet.revision);

  // Cloning does not carry local state. A portable checkpoint is read-only.
  git("clone", "-q", "--local", root, clone);
  run("git", ["remote", "set-url", "origin", "git@github.com:team/example.git"], { cwd: clone });
  const portable = JSON.parse(run(process.execPath, [adapter, "resume", "--stdin"], { cwd: clone, input }));
  assert.equal(portable.result, "reconcile");
  assert.ok(portable.reasons.includes("missing_local_job"));
  assert.deepEqual(portable.checkpoint, packet);
  assert.equal(JSON.parse(run(process.execPath, [adapter, "resume"], { cwd: clone })).result, "none");
  assert.ok(!fs.existsSync(path.join(clone, ".agent-core/state/jobs/T1.json")));
  run("git", ["remote", "set-url", "origin", "git@github.com:team/other.git"], { cwd: clone });
  fail(["resume", "--stdin"], { cwd: clone, input });
  git("switch", "-qc", "other-branch");
  assert.equal(app("resume").result, "none");
  fail(["resume", "--stdin"], { input });
  git("switch", "-q", "main");
  for (const patch of [{ prefix: "app/" }, { status: "UNKNOWN" }, { revision: -1 },
    { task_id: "../escape" }, { task_id: 42 }, { pr_bound: "yes" }, { status: ["DONE"] }, { classification: "UNKNOWN" },
    { next_action: " " }, { evidence: Array(7).fill("too many") }, { evidence: ["x".repeat(8192)] }]) {
    fail(["resume", "--stdin"], { input: JSON.stringify({ ...packet, ...patch }) });
  }

  fs.writeFileSync(path.join(root, "untracked.js"), "private code\n");
  assert.ok(app("resume").reasons.includes("verify_worktree"));
  git("add", "untracked.js");
  git("commit", "-qm", "Change HEAD");
  assert.ok(app("resume").reasons.includes("head_changed"));
  run(process.execPath, [native, "update", "--task-id", "T1", "--next", "Recheck"]);
  assert.ok(app("resume").reasons.includes("job_changed"));
  app("save", "T1");
  assert.equal(app("resume").result, "verify");

  // A checkpoint failure after a successful progress update must be retryable
  // without charging the job a second cycle or overwriting the last good packet.
  const dir = path.join(root, ".git", fs.readdirSync(path.join(root, ".git")).find(x => x.startsWith("web-kit-chatgpt-")));
  const file = path.join(dir, fs.readdirSync(dir).find(x => x.endsWith(".json")));
  const before = job().revision;
  const nextFile = file.replace(/\.\d+\.json$/, "." + (before + 1) + ".json");
  fs.mkdirSync(nextFile);
  assert.match(fail(["cycle", "--task-id", "T1", "--kind", "testing"]), /save only/i);
  fs.rmdirSync(nextFile);
  fs.writeFileSync(nextFile + ".interrupted", "{");
  assert.equal(app("resume").checkpoint.revision, before);
  assert.equal(app("save", "T1").revision, before + 1);
  assert.equal(job().revision, before + 1);

  const compact = app("update", "--task-id", "T1", "--evidence", "x".repeat(9000), "--evidence", "Latest check");
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 8192);
  assert.equal(compact.evidence.at(-1), "Latest check");
  assert.equal(compact.next_action, "Recheck");
  assert.equal(app("start", "--task-id", "T2", "--classification", "SMALL", "--pr-bound").pr_bound, true);
  const choices = app("resume");
  assert.equal(choices.result, "select_task");
  assert.deepEqual(choices.tasks.sort(), ["T1", "T2"]);
  const t2 = fs.readdirSync(dir).find(x => x.endsWith(".1.json"));
  fs.writeFileSync(path.join(dir, t2), "{");
  fail(["resume", "T2"]);
  assert.equal(app("resume").checkpoint.task_id, "T1");
  app("save", "T2");
  app("update", "--task-id", "T2", "--status", "BLOCKED", "--next", "Wait for fixture");
  assert.equal(app("resume", "T2").result, "paused");
  app("update", "--task-id", "T2", "--status", "CANCELLED");
  assert.equal(app("resume").checkpoint.task_id, "T1");
  const closed = app("resume", "T2");
  assert.equal(closed.result, "closed");
  assert.equal(closed.checkpoint.next_action, null);
  app("update", "--task-id", "T1", "--status", "DONE", "--final-validation", "PASS");
  assert.equal(app("resume").result, "none");
  assert.equal(app("resume", "T1").result, "closed");
  run(process.execPath, [native, "update", "--task-id", "T1", "--reopen", "--status", "FIXING"]);
  assert.equal(app("resume").result, "reconcile");
  assert.equal(app("resume").current_status, "FIXING");
  assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/context-handoff.json")));
  assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/context-rollover")));
  console.log("ChatGPT checkpoint smoke passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
