#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
env.WEB_KIT_USER_HOME = path.join(tmp, "home");
env.WEB_KIT_HOME = path.join(tmp, "home", ".web-kit");
env.WEB_KIT_DISABLE_CONTEXT_SUPERVISOR = "1";
env.WEB_KIT_DISABLE_SHELL_PROFILE = "1";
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
  // A portable hint with matching timestamps still needs to agree with
  // the native task before it can be considered current.
  for (const changes of [{ pr_bound: true }, { high_risk: true }, { next_action: "A different request" },
    { evidence: ["Unverified test result"] }]) {
    const result = JSON.parse(run(process.execPath, [adapter, "resume", "--stdin"],
      { input: JSON.stringify({ ...packet, ...changes }) }));
    assert.equal(result.result, "reconcile");
    assert.ok(result.reasons.includes("job_changed"));
  }
  for (const url of ["https://github.com/TEAM/Example.git/", "https://github.com/TEAM/Example/",
    "git@github.com:team/example.git/", "ssh://git@github.com/Team/Example.git/"]) {
    git("remote", "set-url", "origin", url);
    assert.deepEqual(app("resume").checkpoint, packet);
    assert.deepEqual(JSON.parse(run(process.execPath, [adapter, "resume", "--stdin"], { input })).checkpoint, packet);
  }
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
  // Branch switching leaves the ignored native job in the worktree.
  // No app verb may adopt, mutate or close the original task here.
  const originalJob = read(".agent-core/state/jobs/T1.json");
  const checkOtherScope = () => {
    for (const op of [["save", "T1"], ["update", "--task-id", "T1", "--status", "CANCELLED"],
      ["cycle", "--task-id", "T1", "--kind", "testing"]]) {
      assert.match(fail(op), /another repository, project or branch/);
      assert.equal(read(".agent-core/state/jobs/T1.json"), originalJob);
    }
    assert.equal(app("resume", "T1").result, "none");
  };
  checkOtherScope();
  // Upgrade from a version without explicit ownership metadata.
  const owner = path.join(root, ".git", "web-kit-app-owners", createHash("sha256").update("T1").digest("hex"));
  fs.unlinkSync(owner);
  checkOtherScope();
  git("switch", "-q", "main");
  assert.deepEqual(app("save", "T1"), packet);
  assert.ok(fs.existsSync(owner));
  git("remote", "set-url", "origin", "https://github.com/team/different.git");
  checkOtherScope();
  git("remote", "set-url", "origin", "https://github.com/team/example.git");
  assert.deepEqual(app("resume", "T1").checkpoint, packet);
  fail(["update", "--task-id", "T1", "--next", "x".repeat(9000)]);
  assert.equal(read(".agent-core/state/jobs/T1.json"), originalJob);
  for (const patch of [{ prefix: "app/" }, { status: "UNKNOWN" }, { revision: -1 },
    { task_id: "../escape" }, { task_id: 42 }, { pr_bound: "yes" }, { status: ["DONE"] }, { classification: "UNKNOWN" },
    { job_created_at: "not a date" }, { next_action: " " },
    { evidence: Array(7).fill("too many") }, { evidence: ["x".repeat(8192)] }]) {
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
  // The native CLI can close a job without publishing a new app checkpoint.
  app("start", "--task-id", "CLOSED", "--classification", "SMALL");
  run(process.execPath, [native, "update", "--task-id", "CLOSED", "--status", "DONE", "--final-validation", "PASS"]);
  assert.deepEqual(app("resume").tasks.sort(), ["T1", "T2"]);
  assert.equal(app("resume", "CLOSED").result, "closed");
  const findPacket = id => fs.readdirSync(dir).find(x =>
    x.endsWith(".json") && JSON.parse(fs.readFileSync(path.join(dir, x), "utf8")).task_id === id);
  const t2 = findPacket("T2");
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
  fs.unlinkSync(path.join(root, ".agent-core", "state", "jobs", "T2.json"));
  assert.match(fail(["start", "--recover", "--task-id", "T2", "--pr-bound"]), /Closed task/);
  assert.equal(app("resume", "T2").result, "closed");
  app("update", "--task-id", "T1", "--status", "DONE", "--final-validation", "PASS");
  assert.equal(app("resume").result, "none");
  const finished = app("resume", "T1");
  assert.equal(finished.result, "closed");
  const finishedJob = read(".agent-core/state/jobs/T1.json");
  for (const flag of ["--force", "--force=true"]) {
    assert.match(fail(["start", "--task-id", "T1", "--classification", "SMALL", flag]), /cannot force/);
    assert.equal(read(".agent-core/state/jobs/T1.json"), finishedJob);
    assert.deepEqual(app("resume", "T1"), finished);
  }
  run(process.execPath, [native, "update", "--task-id", "T1", "--reopen", "--status", "FIXING"]);
  assert.equal(app("resume").result, "reconcile");
  assert.equal(app("resume").current_status, "FIXING");

  // A private checkpoint can outlive the ignored local job. Begin a fresh
  // job only after reconciliation and keep its own revision counter.
  const lost = "LOST";
  const startLost = ["--task-id=" + lost, "--classification", "MEDIUM", "--pr-bound", "--high-risk"];
  app("start", ...startLost, "--title", "Earlier work", "--evidence", "Earlier result");
  for (let n = 1; n <= 3; n++) app("update", "--task-id", lost, "--next", "Step " + n);
  const previous = app("resume", lost).checkpoint;
  assert.equal(previous.revision, 4);
  const lostFile = path.join(root, ".agent-core", "state", "jobs", lost + ".json");
  const oldJob = fs.readFileSync(lostFile);
  fs.unlinkSync(lostFile);
  assert.deepEqual(app("resume", lost).reasons, ["missing_local_job"]);
  assert.match(fail(["start", ...startLost]), /--recover/);
  fail(["start", "--recover", "--task-id", lost, "--classification", "SMALL", "--local-only"]);
  fail(["start", "--recover", "--task-id", lost, "--classification", "MEDIUM", "--local-only", "--high-risk"]);
  fail(["start", "--recover", "--task-id", lost, "--classification", "MEDIUM", "--pr-bound"]);
  assert.ok(!fs.existsSync(lostFile));
  assert.deepEqual(app("resume", lost).checkpoint, previous);
  const fresh = app("start", "--recover", "--task-id=" + lost, "--classification=MEDIUM",
    "--high-risk=true", "--pr-bound=true", "--title", "Reverified work");
  assert.equal(fresh.revision, 1);
  assert.equal(fresh.status, "QUEUED");
  assert.deepEqual(fresh.evidence, []);
  assert.equal(fresh.pr_bound, true);
  assert.equal(fresh.high_risk, true);
  assert.notEqual(fresh.job_created_at, previous.job_created_at);
  assert.deepEqual(app("resume", lost), { result: "verify", reasons: [], checkpoint: fresh });
  assert.equal(JSON.parse(fs.readFileSync(lostFile)).final_validation.status, "PENDING");
  assert.equal(JSON.parse(fs.readFileSync(lostFile)).review.status, "PENDING");
  fail(["start", "--recover", ...startLost, "--force"]);
  const updated = app("update", "--task-id", lost, "--next", "Recheck the plan");
  const newJob = fs.readFileSync(lostFile);
  fs.writeFileSync(lostFile, oldJob);
  assert.match(fail(["save", lost]), /newer/);
  assert.deepEqual(app("resume", lost).checkpoint, updated);
  fs.writeFileSync(lostFile, newJob);
  assert.equal(app("resume", lost).result, "verify");

  // Reusing a stale backup must not spend a cycle or replace the stricter
  // checkpoint, even if a native write reaches the same revision number.
  app("start", "--task-id", "BACKUP", "--classification", "SMALL");
  const backupFile = path.join(root, ".agent-core", "state", "jobs", "BACKUP.json");
  const backup = fs.readFileSync(backupFile);
  const stricter = app("update", "--task-id", "BACKUP", "--pr-bound", "--next", "Wait for approval");
  fs.writeFileSync(backupFile, backup);
  fail(["update", "--task-id", "BACKUP", "--next", "Continue"]);
  fail(["cycle", "--task-id", "BACKUP", "--kind", "implementation"]);
  assert.deepEqual(fs.readFileSync(backupFile), backup);
  run(process.execPath, [native, "update", "--task-id", "BACKUP", "--next", "Continue"]);
  fail(["save", "BACKUP"]);
  assert.deepEqual(app("resume", "BACKUP").checkpoint, stricter);

  // A legacy checkpoint carries only the job revision. It can still be
  // resumed and reconciled after the local job disappears.
  const latest = findPacket(lost);
  const { job_created_at, ...legacy } = updated;
  const legacyName = latest.split(".")[0] + "." + updated.revision + ".json";
  fs.writeFileSync(path.join(dir, legacyName), JSON.stringify(legacy));
  fs.unlinkSync(path.join(dir, latest));
  assert.equal(app("resume", lost).result, "verify");
  fs.unlinkSync(lostFile);
  const migrated = app("start", "--recover", ...startLost);
  assert.equal(migrated.revision, 1);
  assert.deepEqual(app("resume", lost).checkpoint, migrated);
  assert.ok(!fs.existsSync(path.join(dir, legacyName)));

  // Older adapters could have committed a replacement job before failing
  // to save its first revision. Save alone must complete that recovery.
  app("update", "--task-id", lost, "--next", "Record another milestone");
  fs.unlinkSync(lostFile);
  run(process.execPath, [native, "start", ...startLost]);
  const recreated = fs.readFileSync(lostFile);
  assert.equal(app("resume", lost).result, "reconcile");
  assert.equal(app("save", lost).revision, 1);
  assert.deepEqual(fs.readFileSync(lostFile), recreated);
  assert.equal(app("resume", lost).result, "verify");

  // A task created solely by the CLI has no app branch until an explicit
  // save. The first update must not silently claim or alter that job.
  const cliJob = read(".agent-core/state/jobs/CLI.json");
  assert.match(fail(["update", "--task-id", "CLI", "--next", "Too early"]), /save TASK-ID/);
  assert.equal(read(".agent-core/state/jobs/CLI.json"), cliJob);
  assert.equal(app("save", "CLI").branch, "main");
  const adopted = app("update", "--task-id", "CLI", "--next", "Now verified");
  assert.equal(adopted.next_action, "Now verified");
  fail(["start", "--task-id", "FREE", "--classification", "INVALID"]);
  assert.ok(!fs.existsSync(path.join(root, ".agent-core", "state", "jobs", "FREE.json")));
  fail(["start", "--task-id", "LARGE-TITLE", "--title", "x".repeat(7900)]);
  assert.ok(!fs.existsSync(path.join(root, ".agent-core", "state", "jobs", "LARGE-TITLE.json")));
  // Native start always creates a queued job, even if a caller supplies
  // a closing status. Its next action must still fit before the first write.
  fail(["start", "--task-id", "LARGE-NEXT", "--status", "DONE", "--next", "x".repeat(9000)]);
  assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/jobs/LARGE-NEXT.json")));

  // A queued native job can fit by one byte, but entering DISCOVERING
  // expands the mandatory fields. Rejection must not consume a cycle.
  const limit = app("start", "--task-id", "LIMIT", "--classification", "SMALL", "--next", "x");
  const padding = "x".repeat(8192 - Buffer.byteLength(JSON.stringify(limit)));
  run(process.execPath, [native, "update", "--task-id", "LIMIT", "--next", padding]);
  const nearLimit = app("save", "LIMIT");
  assert.equal(Buffer.byteLength(JSON.stringify(nearLimit)), 8191);
  const beforeCycle = read(".agent-core/state/jobs/LIMIT.json");
  fail(["cycle", "--task-id", "LIMIT", "--kind", "discovery"]);
  assert.equal(read(".agent-core/state/jobs/LIMIT.json"), beforeCycle);
  assert.deepEqual(app("resume", "LIMIT").checkpoint, nearLimit);

  git("switch", "-q", "other-branch");
  fail(["save", "CLI"]);
  assert.equal(app("start", "--task-id", "FREE", "--classification", "SMALL").branch, "other-branch");
  // A replacement native job cannot inherit the original job's adoption
  // just because its ID survived the branch switch in Git metadata.
  fs.unlinkSync(path.join(root, ".agent-core/state/jobs/CLI.json"));
  run(process.execPath, [native, "start", "--task-id", "CLI", "--classification", "SMALL",
    "--pr-bound", "--title", "Other branch work"]);
  const replacement = read(".agent-core/state/jobs/CLI.json");
  git("switch", "-q", "main");
  fail(["update", "--task-id", "CLI", "--next", "Continue"]);
  fail(["cycle", "--task-id", "CLI", "--kind", "discovery"]);
  assert.equal(read(".agent-core/state/jobs/CLI.json"), replacement);
  assert.deepEqual(app("resume", "CLI").checkpoint, adopted);

  assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/context-handoff.json")));
  assert.ok(!fs.existsSync(path.join(root, ".agent-core/state/context-rollover")));
  console.log("ChatGPT checkpoint smoke passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
