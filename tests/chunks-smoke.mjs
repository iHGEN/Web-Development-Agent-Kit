#!/usr/bin/env node
// Installed CLI, one process per invocation so all transitions exercise resume.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const kit = fileURLToPath(new URL("../", import.meta.url));
const project = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-chunks-"));
const write = (file, data) => fs.writeFileSync(path.join(project, file), data);
const job = id => JSON.parse(fs.readFileSync(path.join(project, ".agent-core/state/jobs", id + ".json")));
const runtime = path.join(project, ".agent-core/bin/work-progress.mjs");
function invoke(executable, args, error) {
  const result = spawnSync(process.execPath, [executable, ...args], { cwd: project, encoding: "utf8", timeout: 30000 });
  if (error) {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, error);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  if (executable === runtime) return JSON.parse(result.stdout);
}
const work = (command, ...args) => invoke(runtime, [command, "--task-id", task, "--compact", ...args]);
const fail = (error, command, ...args) => invoke(runtime, [command, "--task-id", task, "--compact", ...args], error);
const plan = chunks => work("chunk-plan", "--chunks", JSON.stringify(chunks));
const verify = id => work("chunk-verify", "--id", id);
const done = ["update", "--status", "DONE", "--final-validation", "PASS"];
let task = "PARTS";
try {
  write("package.json", JSON.stringify({ name: "fixture", scripts: {
    test: "node integration.cjs", a: "node a.cjs", b: "node b.cjs", c: "node c.cjs"
  } }));
  for (const file of ["a", "b", "c"]) write(file + ".cjs", "process.exit(0);\n");
  write("integration.cjs", "process.exit(0);\n");
  invoke(path.join(kit, "scripts/agent-kit.mjs"), ["install", project]);
  work("start", "--classification", "MEDIUM", "--local-only");
  const chunks = ["a", "b", "c"].map(id => ({ id, goal: "Test " + id, files: [id + ".cjs"], check: id }));
  chunks[1].depends_on = ["a"];
  for (const invalid of [[chunks[1]], [chunks[0], chunks[0]], [{...chunks[0], files:["../other"]}]]) {
    fail(/Invalid chunk/, "chunk-plan", "--chunks", JSON.stringify(invalid));
  }
  assert.equal(plan(chunks).id, "a");
  fail(/implementation/i, "chunk-verify", "--id", "a");
  work("update", "--plan-bullets", "3", "--plan-status", "APPROVED", "--status", "IMPLEMENTING");
  fail(/active chunk a/, "chunk-verify", "--id", "b");
  fail(/chunk-verify/, "update", "--implementation-completed", "3");
  fail(/current chunk/, ...done);
  assert.equal(verify("a").next.id, "b");
  const original = job(task).chunks[0].pass;
  write("b.cjs", "process.exit(7);\n");
  fail(/"exit_code":7/, "chunk-verify", "--id", "b");
  fail(/CHANGE_STRATEGY/, "chunk-verify", "--id", "b");
  fail(/unchanged failures/, "chunk-verify", "--id", "b");
  assert.deepEqual(job(task).chunks[0].pass, original);
  write("b.cjs", "process.exit(0);\n");
  assert.equal(verify("b").next.id, "c");
  assert.equal(verify("c").next.action, "INTEGRATE");
  fail(/integration/, ...done);
  write("a.cjs", "process.exit(0); // changed\n");
  assert.equal(work("chunk-next").verified, 1);
  assert.equal(verify("a").next.id, "b");
  assert.equal(verify("b").next.action, "INTEGRATE");
  write("other.js", "const x=1;");
  assert.equal(work("chunk-next").verified, 3);
  assert.equal(work("check-run", "--script", "test").status, "PASS");
  assert.equal(work("chunk-next").action, "VALIDATE");
  write("other.js", "const x=2;");
  assert.equal(work("chunk-next").action, "INTEGRATE");
  fail(/integration/, ...done);
  work("check-run", "--script", "test");
  assert.equal(work(...done).status, "DONE");
  assert.equal(work("chunk-next").action, "DONE");
  fail(/immutable/, "chunk-verify", "--id", "c");
  write("a.cjs", "process.exit(0); // changed after completion\n");
  const fixing = work("update", "--reopen", "--status", "FIXING", "--next", "Inspect a before retesting").next_chunk;
  assert.equal(fixing.verified, 1, "Only the independent chunk remains verified.");
  const custom = work("show").job;
  assert.equal(custom.implementation.completed, fixing.verified);
  assert.equal(custom.implementation.active, "a");
  assert.equal(custom.next_action, "Inspect a before retesting");

  task = "PAUSE";
  work("start", "--classification", "SMALL", "--local-only");
  plan([chunks[0]]);
  work("update", "--status", "IMPLEMENTING");
  for (const status of ["CANCELLED", "FAILED", "BLOCKED", "WAITING_USER", "WAITING_EXTERNAL"]) {
    work("update", "--status", status, "--next", "Pause for " + status);
    const packet = work("chunk-next");
    assert.equal(packet.action, "STOP");
    assert.equal(packet.reason, "Pause for " + status);
    fail(new RegExp(status), "check-run", "--script", "test");
  }
  work("update", "--status", "IMPLEMENTING");
  const resumed = work("chunk-next");
  assert.equal(resumed.action, "WORK");
  assert.equal(work("show").job.next_action, `${resumed.action} ${resumed.id} ${resumed.goal}`);
  work("update", "--status", "WAITING_EXTERNAL");
  assert.equal(work("chunk-next").reason, "WAITING_EXTERNAL");
  work("update", "--status", "IMPLEMENTING", "--next", "Inspect the response first");
  assert.equal(work("show").job.next_action, "Inspect the response first");
  assert.equal(verify("a").next.action, "INTEGRATE");
  work("update", "--status", "BLOCKED");
  work("update", "--status", "TESTING");
  assert.equal(work("chunk-next").action, "INTEGRATE");
  assert.match(work("show").job.next_action, /Run final integration check test/);
  work("update", "--status", "WAITING_EXTERNAL");
  write("a.cjs", "process.exit(0); // changed while paused\n");
  assert.equal(work("update", "--status", "IMPLEMENTING").next_chunk.action, "WORK");
  assert.equal(work("show").job.next_action, "WORK a Test a");
  assert.equal(verify("a").next.action, "INTEGRATE");
  write("integration.cjs", `require("node:fs").writeFileSync("ran", "yes");
    require("node:child_process").execFileSync(process.execPath, [
      ".agent-core/bin/work-progress.mjs", "update", "--task-id", "PAUSE",
      "--status", "CANCELLED", "--next", "Cancelled during the check"
    ]);`);
  work("update", "--status", "CANCELLED", "--next", "Cancelled before launch");
  assert.equal(work("chunk-next").action, "STOP");
  fail(/CANCELLED/, "check-run", "--script", "test");
  assert.equal(fs.existsSync(path.join(project, "ran")), false);
  assert.equal(job(task).next_action, "Cancelled before launch");
  work("update", "--status", "TESTING");
  fail(/CANCELLED/, "check-run", "--script", "test");
  assert.equal(job(task).next_action, "Cancelled during the check");
  assert.equal(job(task).integration.status, undefined);
  assert.equal(work("chunk-next").action, "STOP");
  write("integration.cjs", "process.exit(0);\n");
  work("update", "--status", "TESTING");
  assert.equal(work("chunk-next").action, "INTEGRATE");
  assert.equal(work("check-run", "--script", "test").status, "PASS");
  work("update", "--status", "WAITING_USER");
  work("update", "--status", "VALIDATING");
  assert.equal(work("chunk-next").action, "VALIDATE");
  assert.match(work("show").job.next_action, /Validate acceptance/);
  assert.equal(work(...done).status, "DONE");

  write("a.cjs", "process.exit(0); // reopened input\n");
  const reopened = work("update", "--reopen", "--status", "IMPLEMENTING").next_chunk;
  assert.equal(reopened.action, "WORK");
  assert.equal(reopened.verified, 0);
  assert.equal(reopened.id, "a");
  const saved = work("show").job;
  assert.equal(saved.next_action, "WORK a Test a");
  assert.equal(saved.implementation.completed, reopened.verified);
  assert.equal(saved.implementation.total, reopened.total);
  assert.equal(saved.implementation.active, reopened.id);
  assert.deepEqual(work("chunk-next"), reopened);
  fail(/current chunk/, ...done);
  assert.equal(verify("a").next.action, "INTEGRATE");
  assert.equal(work("check-run", "--script", "test").status, "PASS");
  assert.equal(work(...done).status, "DONE");
  assert.equal(work("update", "--reopen", "--status", "VALIDATING").next_chunk.action, "VALIDATE");
  assert.match(work("show").job.next_action, /Validate acceptance/);

  // Returning to planning must remain possible when the old inputs cannot
  // be inspected until the plan is replaced.
  task = "REPLAN";
  work("start", "--classification", "SMALL", "--local-only");
  plan([{ ...chunks[0], files: ["old-path"] }]);
  work("update", "--status", "BLOCKED");
  fs.mkdirSync(path.join(project, "old-path"));
  assert.equal(work("update", "--status", "QUEUED").status, "QUEUED");
  assert.equal(plan([chunks[0]]).action, "WORK");

  task = "TYPESCRIPT";
  const pkg = fs.readFileSync(path.join(project, "package.json"), "utf8");
  const scripts = JSON.parse(pkg).scripts;
  scripts.test = "node integration.mts && node integration.cts";
  write("package.json", JSON.stringify({ scripts }));
  const tests = ["integration.mts", "integration.cts"];
  for (const file of tests) write(file, "if (2 + 2 !== 4) process.exit(1);\n");
  work("start", "--classification", "SMALL", "--local-only");
  plan([chunks[0]]);
  work("update", "--status", "IMPLEMENTING");
  assert.equal(verify("a").next.action, "INTEGRATE");
  assert.equal(work("check-run", "--script", "test").status, "PASS");
  for (const file of tests) {
    assert.equal(work("chunk-next").action, "VALIDATE");
    write(file, "if (2 + 2 !== 5) process.exit(1);\n");
    assert.equal(work("chunk-next").action, "INTEGRATE");
    fail(/integration/, ...done);
    assert.equal(work("check-run", "--script", "test").status, "FAIL");
    write(file, "if (2 + 2 !== 4) process.exit(1);\n");
    assert.equal(work("check-run", "--script", "test").status, "PASS");
  }
  assert.equal(work(...done).status, "DONE");
  write("package.json", pkg);

  task = "LIMIT";
  work("start", "--classification", "SMALL", "--local-only", "--token-budget", "10");
  plan([chunks[0]]);
  work("update", "--status", "IMPLEMENTING");
  work("cycle", "--kind", "implementation", "--input-tokens", "6", "--output-tokens", "4");
  assert.equal(work("chunk-next").action, "STOP");
  fail(/token limit/, "chunk-verify", "--id", "a");
  work("update", "--token-budget", "20");
  assert.equal(verify("a").result.status, "PASS");

  task = "SMALL";
  work("start", "--classification", "SMALL", "--local-only");
  const req = ["--id", "REQ-001", "--description", "first", "--acceptance", "a passes"];
  fail(/script does not exist/, "prepare-small", ...req, "--script", "missing");
  assert.equal(job(task).quality.requirements.length, 0);
  assert.equal(work("prepare-small", ...req, "--script", "test").status, "IMPLEMENTING");

  task = "FORMAL";
  work("start", "--classification", "LARGE", "--local-only");
  write("spec.md", "REQ-001: first.\nREQ-002: second.");
  work("update", "--status", "PLANNING", "--plan-bullets", "2");
  work("spec-set", "--file", "spec.md");
  work("requirement-add", ...req);
  work("requirement-add", "--id", "REQ-002", "--description", "second", "--acceptance", "b passes");
  work("spec-validate", "--validator", "independent-spec", "--result", "APPROVED", "--evidence", "Mapped both requirements.");
  const approve = ["plan-validate", "--validator", "independent-plan", "--result", "APPROVED", "--evidence", "Checked ordering."];
  fail(/chunk-plan/, ...approve);
  chunks[0].requirements = ["REQ-001"];
  chunks[1].requirements = ["REQ-002"];
  plan(chunks.slice(0, 2));
  work(...approve);
  work("update", "--status", "IMPLEMENTING");
  assert.equal(verify("a").next.id, "b");
  assert.equal(verify("b").next.action, "INTEGRATE");
  fail(/quality gate/i, ...done);
  work("update", "--status", "PLANNING");
  chunks[1].goal = "Retest membership";
  const revised = plan(chunks.slice(0,2));
  assert.equal(revised.verified, 1);
  assert.equal(revised.action, "PLAN");
  work(...approve);
  work("update", "--status", "IMPLEMENTING");
  assert.equal(work("chunk-next").id, "b");
  console.log("Chunks: PASS (resume, order, dependency invalidation, bounded retries, integration, budgets, formal approval)");
} finally {
  fs.rmSync(project, { recursive: true, force: true });
}
