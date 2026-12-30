#!/usr/bin/env node
// Real local worktrees and checks, with the offline provider fixture used by
// the PR readiness suite. The scheduler itself never invokes a reviewer.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const runtime = path.join(repo, "pack/runtime");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-stack-"));
const main = path.join(temporary, "main");
const file = path.join(temporary, "stack.json");
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("CODEX_EXEC_SERVER_")));
environment.CODEX_HOME = path.join(temporary, "provider");
environment.WEB_KIT_CODE_REVIEW_CODEX_BIN = path.join(repo, "tests/fixtures/mock-code-review-provider.mjs");
environment.WEB_KIT_TEST_CODE_REVIEW_AUDIT = path.join(temporary, "provider.jsonl");
const audit = () => fs.readFileSync(environment.WEB_KIT_TEST_CODE_REVIEW_AUDIT, "utf8").trim().split("\n").map(line => JSON.parse(line));
const stack = Array.from({ length: 6 }, (_, i) => ({
  id: i + 1, project: "./worktree " + i, task_id: "PR-" + (i + 1),
  branch: "fix/" + (i + 1), base: i ? "fix/" + i : "main",
}));
const cwd = row => path.resolve(temporary, row.project);
function run(dir, bin, args, code = 0) {
  const result = spawnSync(bin, args, { cwd: dir, encoding: "utf8", env: environment, timeout: 90000 });
  assert.equal(result.status, code, [args.join(" "), result.error, result.stdout, result.stderr].join("\n"));
  return result.stdout.trim();
}
const git = (dir, ...args) => run(dir, "git", args);
function plan(code = 0, entries = stack) {
  fs.writeFileSync(file, JSON.stringify(entries));
  return JSON.parse(run(main, process.execPath, [path.join(runtime, "review-stack.mjs"), "--file", file], code));
}
const stateFile = (row, kind) => path.join(cwd(row), ".agent-core/state", kind, row.task_id + ".json");
const read = name => JSON.parse(fs.readFileSync(name, "utf8"));
const workFor = row => (command, ...args) => JSON.parse(run(cwd(row), process.execPath,
  [path.join(runtime, "work-progress.mjs"), command, "--task-id", row.task_id, ...args, "--compact"]));

function setup(row) {
  const dir = cwd(row);
  git(main, "worktree", "add", "-q", "-b", row.branch, dir, row.base);
  const rules = path.join(dir, ".agent-core/rules");
  fs.mkdirSync(rules, { recursive: true });
  for (const name of ["scope-guard.mjs", "project-paths.mjs"]) fs.copyFileSync(path.join(repo, "pack/rules", name), path.join(rules, name));
  const work = workFor(row);
  work("start", "--classification", "SMALL", "--pr-bound");
  run(dir, process.execPath, [path.join(rules, "scope-guard.mjs"), "start", "--task-id", row.task_id,
    "--base", row.base, "--allow", "src/feature.js", "--intent", "Check the feature on this branch."]);
  work("requirement-add", "--id", "REQ-001", "--description", "Enable the feature", "--acceptance", "The feature exports true.");
  work("check-require", "--script", "test");
  if (row.id === 2) work("chunk-plan", "--chunks", JSON.stringify([
    { id: "flag", goal: "Enable the feature", files: ["src/feature.js"], check: "test", requirements: ["REQ-001"] },
  ]));
  work("update", "--status", "IMPLEMENTING", "--agent", "builder");
  fs.writeFileSync(path.join(dir, "src/feature.js"), "export const enabled = true; // " + row.id + "\n");
  git(dir, "commit", "-qam", "enable feature " + row.id);
  return () => {
    if (row.id === 2) work("chunk-verify", "--id", "flag");
    work("check-run", "--check", "test");
    work("requirement-verify", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "The direct feature assertion passed.");
    const result = JSON.parse(run(dir, process.execPath, [path.join(runtime, "code-review.mjs"), "--task-id", row.task_id, "--provider", "codex", "--json"]));
    assert.equal(result.verdict, "READY TO OPEN PR");
  };
}

try {
  fs.mkdirSync(environment.CODEX_HOME);
  fs.mkdirSync(path.join(main, "src"), { recursive: true });
  fs.writeFileSync(path.join(main, ".gitignore"), ".agent-core/\n");
  fs.writeFileSync(path.join(main, "src/feature.js"), "export const enabled = false;\n");
  fs.writeFileSync(path.join(main, "test.mjs"), 'import { enabled } from "./src/feature.js"; import assert from "node:assert/strict"; assert.equal(enabled,true); assert(!process.env.WEB_KIT_TEST_STACK_CHECK_FAIL);\n');
  fs.writeFileSync(path.join(main, "package.json"), JSON.stringify({ private: true, type: "module", scripts: { test: "node test.mjs" } }));
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.name", "Stack Test");
  git(main, "config", "user.email", "stack@example.invalid");
  git(main, "add", ".");
  git(main, "commit", "-qm", "baseline");
  const approve = stack.map(setup);
  const [first, second] = stack;
  const original = git(main, "show-ref", "--heads");
  const initial = plan();
  assert.equal(initial.action, "REVIEW");
  assert.equal(initial.next.id, 1);
  assert.equal(initial.next.project, fs.realpathSync(cwd(first)));
  assert(initial.next.argv.includes("--incremental"));
  assert.equal(initial.next.head, git(cwd(first), "rev-parse", "HEAD"));
  assert.equal(initial.next.base_commit, git(main, "rev-parse", "HEAD"));
  assert.equal(plan(2, [second, first]).action, "BLOCKED");
  assert.equal(plan(2, [first, { ...second, id: first.id }]).action, "BLOCKED");
  assert.equal(plan(2, [{ ...first, base: "main~1" }]).action, "BLOCKED");
  assert.match(plan(4, [{ ...first, project: second.project }]).reason, /checked out/);
  const foreign = path.join(temporary, "foreign");
  git(main, "clone", "-q", "--local", main, foreign);
  git(foreign, "branch", first.branch, "origin/" + first.branch);
  git(foreign, "switch", "-q", second.branch);
  assert.match(plan(4, [first, { ...second, project: foreign }]).reason, /one Git repository/);

  const scope = stateFile(first, "scope");
  const lock = read(scope);
  fs.writeFileSync(scope, JSON.stringify({ ...lock, base: second.branch }));
  assert.match(plan(4).reason, /actual scope/);
  fs.writeFileSync(scope, JSON.stringify(lock));
  approve[0]();
  const pending = plan();
  assert.equal(pending.verified, 1);
  assert.equal(pending.next.id, 2);
  // A runtime failure changes only local evidence, not the approved source.
  const work = workFor(first);
  const calls = audit().length;
  environment.WEB_KIT_TEST_STACK_CHECK_FAIL = "1";
  assert.equal(work("check-run", "--check", "test").status, "FAIL");
  delete environment.WEB_KIT_TEST_STACK_CHECK_FAIL;
  for (let retry = 0; retry < 2; retry++) {
    const next = plan().next;
    assert.equal(next.id, 1);
    const [command, ...argv] = next.argv;
    const result = JSON.parse(run(main, command, argv, 4));
    assert.equal(result.action, "REFRESH_CHECKS", JSON.stringify(result));
    assert.equal(result.verdict, "NOT READY");
    assert(result.reasons.some(reason => reason.includes("execution: test")));
    assert.equal(audit().length, calls, "Failed checks must not launch even the provider preflight.");
  }
  assert.equal(work("check-run", "--check", "test").status, "PASS");
  assert.equal(plan().next.id, 2, "Restoring current evidence should release the child.");
  assert.equal(audit().length, calls);

  const job = read(stateFile(first, "jobs"));
  const artifact = path.join(cwd(first), job.quality.code_review.report_path);
  fs.appendFileSync(artifact, "\n");
  for (const status of ["OPEN", "VERIFIED"]) {
    const quality = { ...job.quality, finding_ledger: { entries: [{ id: "FIX-1", status, severity: "P1" }] } };
    fs.writeFileSync(stateFile(first, "jobs"), JSON.stringify({ ...job, quality }));
    assert(plan().next.argv.includes("--incremental"), "A queued repair still needs scoped handling.");
  }
  fs.writeFileSync(stateFile(first, "jobs"), JSON.stringify(job));
  const recovery = plan().next;
  assert.equal(recovery.id, 1, "A modified receipt must invalidate the parent approval.");
  assert(recovery.argv.includes("--reuse-current"), "Invalid full evidence must schedule full revalidation.");
  const [bin, ...args] = recovery.argv;
  const renewed = JSON.parse(run(main, bin, args));
  assert.equal(renewed.verdict, "READY TO OPEN PR");
  assert.notEqual(renewed.run_id, job.quality.review_attempt.run_id);
  assert.equal(audit().slice(calls).filter(event => event.kind === "review").length, 1);
  assert.equal(plan().next.id, 2, "The suggested command must release the child without restoring the old artifact.");
  const source = path.join(cwd(first), "src/feature.js");
  const bytes = fs.readFileSync(source);
  fs.appendFileSync(source, "// changed parent\n");
  assert.equal(plan().next.id, 1, "A modified parent must be reviewed again before its child.");
  fs.writeFileSync(source, bytes);
  approve[1]();
  const afterSecond = audit().length;
  environment.WEB_KIT_TEST_STACK_CHECK_FAIL = "1";
  assert.equal(workFor(second)("check-run", "--check", "test").status, "FAIL");
  delete environment.WEB_KIT_TEST_STACK_CHECK_FAIL;
  const [command, ...argv] = plan().next.argv;
  const refresh = JSON.parse(run(main, command, argv, 4));
  assert.equal(refresh.action, "REFRESH_CHECKS");
  assert(refresh.reasons.some(reason => reason.includes("final integration check")));
  assert.equal(audit().length, afterSecond);
  assert.equal(workFor(second)("check-run", "--check", "test").status, "PASS");
  for (const review of approve.slice(2)) review();
  assert.deepEqual(plan(), { action: "COMPLETE", verified: 6, total: 6 });
  assert.equal(git(main, "show-ref", "--heads"), original, "Scheduling must not change any branch.");

  git(cwd(first), "commit", "-qm", "parent tip advanced", "--allow-empty");
  const stale = plan(4);
  assert.match(stale.reason, /missing the current tip/);
  assert.equal(stale.verified, 1);
  assert.equal(git(cwd(second), "branch", "--show-current"), second.branch);
  console.log("Review stack smoke: PASS (six worktrees, current approvals, stale parent, branch and scope checks)");
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
