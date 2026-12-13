#!/usr/bin/env node
// The ordinary review must return a fresh response without creating task state or changing Git.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-simple-review-"));
const project = path.join(root, "project with spaces");
const mock = path.join(repo, "tests", "fixtures", "mock-simple-codex.mjs");
const probe = path.join(root, "codex-invocation.json");
const env = {
  ...process.env,
  WEB_KIT_DISABLE_CONTEXT_SUPERVISOR: "1",
  WEB_KIT_DISABLE_SHELL_PROFILE: "1",
  WEB_KIT_STANDALONE_CODEX_BIN: mock,
  WEB_KIT_REVIEW_TEST_CAPTURE: probe,
};
// This suite owns a disposable fixture workflow, even when a verifier runs
// the suite. Keep the production recursion guard and exercise it explicitly.
delete env.WEB_KIT_SIMPLE_REVIEW_ACTIVE;
delete env.WEB_KIT_REVIEW_PHASE;
const run = (command, args, options = {}) => spawnSync(command, args, {
  cwd: options.cwd ?? project, env: { ...env, ...options.env }, encoding: "utf8",
  windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
});
function runningLinuxProcess(pid) {
  try {
    process.kill(pid, 0);
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch (error) {
    if (["ESRCH", "ENOENT"].includes(error.code)) return false;
    throw error;
  }
}
const git = args => {
  const result = run("git", args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
function snapshot() {
  const files = new Map();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = path.relative(project, path.join(dir, entry.name));
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else files.set(relative, fs.readFileSync(path.join(dir, entry.name)).toString("hex"));
    }
  }
  walk(project);
  return { files, git: git(["status", "--porcelain=v1"]) };
}
function unchanged(before) {
  const after = snapshot();
  assert.deepEqual(after, before, "The review changed project files or Git status");
  assert(!fs.existsSync(path.join(project, ".agent-core", "state", "reviews")), "Review task directory was created");
}

try {
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(project, "src"));
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"review-fixture","private":true}\n');
  fs.writeFileSync(path.join(project, "src", "feature.js"), "export const value = 'staged A';\n");
  const setup = run(process.execPath, [path.join(repo, "scripts", "agent-kit.mjs"), "install", project]);
  assert.equal(setup.status, 0, setup.stderr);
  git(["init", "-q"]);
  git(["add", "src/feature.js"]);
  fs.writeFileSync(path.join(project, "src", "feature.js"), "export const value = 'unstaged B';\n");
  fs.writeFileSync(path.join(project, "src", "untracked.js"), "export const secret = false;\n");
  const before = snapshot();

  const command = path.join(project, ".agent-core", "bin", "changes-review.mjs");
  const success = run(process.execPath, [command, "--request", "Review just the uncommitted code", "--selection", "src/feature.js"]);
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /^# Changes review/m);
  assert.match(success.stderr, /fresh Codex review session/);
  const invoked = JSON.parse(fs.readFileSync(probe, "utf8"));
  const execIndex = invoked.args.indexOf("exec");
  assert(execIndex > 0, "Codex must receive shell credential exclusions before exec");
  assert.deepEqual(invoked.args.slice(execIndex, execIndex + 7), ["exec", "--json", "--ephemeral", "--sandbox", "read-only", "-C", project]);
  assert(invoked.args.includes("shell_environment_policy.ignore_default_excludes=false"));
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "AZURE_OPENAI_API_KEY"]) {
    assert(invoked.args.includes(`shell_environment_policy.filters.${key}=\"exclude\"`), `${key} must be excluded from model shell commands`);
  }
  assert.match(invoked.prompt, /Review just the uncommitted code/);
  assert.match(invoked.prompt, /src\/feature\.js/);
  assert.match(invoked.prompt, /Review ONLY the current staged, unstaged and relevant untracked changes/);
  assert.match(invoked.prompt, /authorization\/access control, injection, secrets/);
  assert.match(invoked.prompt, /security 25%, architecture 20%, correctness 20%/);
  assert.match(invoked.prompt, /Assigned Web Kit worker phase: review/);
  assert.match(invoked.prompt, /Do not start another changes-review, code-review, task-handoff review/);
  assert.match(invoked.prompt, /For this source-review phase, do not run project code or tests, including regression fixtures/);
  assert.doesNotMatch(invoked.prompt, /relevant regression tests may launch their own disposable review fixtures/);
  unchanged(before);

  const invocationBeforeNested = fs.readFileSync(probe);
  const nestedReview = run(process.execPath, [command, "--request", "review these changes @autofix"], {
    env: { WEB_KIT_SIMPLE_REVIEW_ACTIVE: "1", WEB_KIT_REVIEW_PHASE: "verify" },
  });
  assert.notEqual(nestedReview.status, 0, "An active worker must not recursively start another workflow.");
  assert.match(nestedReview.stderr, /A fresh review cannot start another review/);
  assert.deepEqual(fs.readFileSync(probe), invocationBeforeNested, "Recursive workflow rejection must happen before launching a provider.");
  unchanged(before);

  const throughCli = run(process.execPath, [path.join(repo, "bin", "web-kit-entry.js"), "review", "--project", project]);
  assert.equal(throughCli.status, 0, throughCli.stderr);
  assert.match(throughCli.stdout, /Findings: no confirmed defects/);
  unchanged(before);

  for (const projectArgs of [["--project", path.relative(root, project)],
    [`--project=${path.relative(root, project)}`]]) {
    const relativeReview = run(process.execPath,
      [path.join(repo, "bin", "web-kit-entry.js"), "review", ...projectArgs], { cwd: root });
    assert.equal(relativeReview.status, 0, `Relative --project failed: ${relativeReview.stderr}`);
    assert.match(relativeReview.stdout, /Findings: no confirmed defects/);
    const relativeInvocation = JSON.parse(fs.readFileSync(probe, "utf8"));
    assert.equal(relativeInvocation.project, project, "Runtime must receive the canonical absolute project path");
    unchanged(before);
  }
  for (const projectArgs of [["--project="], ["--project", ""], ["--project"]]) {
    const emptyProject = run(process.execPath,
      [path.join(repo, "bin", "web-kit-entry.js"), "review", ...projectArgs]);
    assert.equal(emptyProject.status, 2, "An empty --project must be rejected by the launcher");
    assert.match(emptyProject.stderr, /--project requires a value/);
    unchanged(before);
  }

  const explicitReviewOnly = run(process.execPath, [command, "--auto-fix=false"]);
  assert.equal(explicitReviewOnly.status, 0, explicitReviewOnly.stderr);
  assert.match(explicitReviewOnly.stdout, /Changes review/);
  unchanged(before);

  for (const request of [
    "review these changes --auto-fix=false", "review these changes --auto-fix false",
    "review these changes auto fix false",
  ]) {
    const originalReadOnly = run(process.execPath, [command, "--request", request, "--auto-fix=true"]);
    assert.equal(originalReadOnly.status, 0, `Original read-only intent was lost: ${originalReadOnly.stderr}`);
    assert.match(originalReadOnly.stdout, /Changes review/);
    assert.doesNotMatch(originalReadOnly.stderr, /fresh Codex (?:fix|verify|re-review) session/);
    const readOnlyInvocation = JSON.parse(fs.readFileSync(probe, "utf8"));
    assert.match(readOnlyInvocation.prompt, /Assigned Web Kit worker phase: review\./);
    assert.equal(readOnlyInvocation.args[readOnlyInvocation.args.indexOf("--sandbox") + 1], "read-only");
    unchanged(before);
  }

  const linger = run(process.execPath, [command], { env: { WEB_KIT_REVIEW_TEST_MODE: "linger" } });
  assert.equal(linger.status, 0, `Completed review should survive a lingering CLI: ${linger.stderr}`);
  assert.match(linger.stdout, /Findings: no confirmed defects/);
  unchanged(before);

  const incomplete = run(process.execPath, [command], { env: { WEB_KIT_REVIEW_TEST_MODE: "incomplete" } });
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /did not return a complete response/);
  unchanged(before);

  const stalled = run(process.execPath, [command, "--timeout", "1"], { env: { WEB_KIT_REVIEW_TEST_MODE: "stall" } });
  assert.notEqual(stalled.status, 0, "Unresponsive Codex must be terminated by the deadline");
  assert.match(stalled.stderr, /timed out after 1 seconds/);
  unchanged(before);

  const grandchildPidFile = path.join(root, "descendant.pid");
  const descendantStall = run(process.execPath, [command, "--timeout", "1"], { env: {
    WEB_KIT_REVIEW_TEST_MODE: "descendant-stall",
    WEB_KIT_REVIEW_TEST_DESCENDANT_PID_CAPTURE: grandchildPidFile,
  } });
  assert.notEqual(descendantStall.status, 0, "A stalled provider and descendant must fail");
  assert.match(descendantStall.stderr, /timed out after 1 seconds/);
  assert(fs.existsSync(grandchildPidFile), "Mock must create its hanging descendant");
  if (process.platform === "linux") {
    const descendantPid = Number(fs.readFileSync(grandchildPidFile, "utf8"));
    assert.equal(runningLinuxProcess(descendantPid), false, "Timed-out Codex descendant must not remain running");
  }
  unchanged(before);

  const orphanPidFile = path.join(root, "descendant-exit.pid");
  const cleanExit = run(process.execPath, [command], { env: {
    WEB_KIT_REVIEW_TEST_MODE: "descendant-exit",
    WEB_KIT_REVIEW_TEST_DESCENDANT_PID_CAPTURE: orphanPidFile,
  } });
  assert.equal(cleanExit.status, 0, `A completed provider must return its review: ${cleanExit.stderr}`);
  assert.match(cleanExit.stdout, /Findings: no confirmed defects/);
  assert(fs.existsSync(orphanPidFile), "Mock must record its detached-lifetime descendant");
  if (process.platform === "linux") {
    const orphanPid = Number(fs.readFileSync(orphanPidFile, "utf8"));
    const survived = runningLinuxProcess(orphanPid);
    // Even when the regression is broken, do not leave the test's orphan alive.
    if (survived) process.kill(orphanPid, "SIGKILL");
    assert.equal(survived, false, "Provider exit must clean descendants even with no inherited stdout");
  }
  unchanged(before);

  const failed = run(process.execPath, [command], { env: { WEB_KIT_REVIEW_TEST_MODE: "error" } });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /exit 7/);
  unchanged(before);

  const localFake = path.join(project, "node_modules", ".bin", "codex.mjs");
  fs.mkdirSync(path.dirname(localFake), { recursive: true });
  fs.writeFileSync(localFake, "throw new Error('project-controlled CLI was executed');\n");
  const withFake = snapshot();
  const rejected = run(process.execPath, [command], { env: { WEB_KIT_STANDALONE_CODEX_BIN: localFake } });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /No trusted Codex CLI/);
  unchanged(withFake);
  console.log("Simple changes review: PASS (fresh process, direct report, failures, preserved Git and source)");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
