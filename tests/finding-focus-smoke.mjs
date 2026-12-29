#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { currentQueue, startFocus, finishFocus } from "../pack/runtime/finding-focus.mjs";
import { nextFinding, updateLedger } from "../pack/runtime/finding-ledger.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-focus-"));
const project = path.join(root, "app");
const git = (...args) => execFileSync("git", args, { cwd: root });
const write = (file, value) => fs.writeFileSync(path.join(root, file), value);
try {
  fs.mkdirSync(project);
  git("init", "-q", "-b", "main");
  write("app/package.json", "{}");
  write("caller.js", "original");
  write("app/one.js", "one");
  write("app/two.js", "two");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  git("switch", "-qc", "topic");
  const findings = ["one", "two"].map(id => ({ id, title: id, file: "app/" + id + ".js", severity: "P1" }));
  const job = { task_id: "NEST", pr_bound: true, quality: { requirements: [], required_checks: [],
    finding_ledger: { ...updateLedger(null, { findings, prior_findings: [] }, "initial"), base: "main" } } };
  const start = (id, ...dependencies) => startFocus(project, job, { id, dependencies, evidence: "Checked the caller." });
  const end = focus => finishFocus(project, job, focus, { script: "regression", status: "PASS" });
  const next = () => nextFinding(currentQueue(project, job))?.id;
  assert.throws(() => start("two"), /active finding one/);
  assert.throws(() => start("one", "../outside"), /Invalid chunk input path/);
  assert.throws(() => start("one", "app/.git/config"), /Invalid chunk input path/);
  if (process.platform !== "win32") {
    fs.symlinkSync("caller.js", path.join(root, "link.js"));
    assert.throws(() => start("one", "link.js"), /symlink/);
  }
  const inFlight = start("one", "caller.js");
  write("caller.js", "changed during test");
  assert.equal(end(inFlight).check_status, "STALE");
  assert.equal(next(), "one");
  const competing = start("one");
  assert.equal(end(start("one", "caller.js")).next.id, "two");
  assert.throws(() => end(competing), /queue changed/);
  write("app/two.js", "new independent fix");
  assert.equal(next(), "two");
  assert.equal(end(start("two")).action, "FINAL_REVIEW");
  write("app/other.js", "unrelated");
  assert.equal(next(), undefined, "the final gate still checks the complete source");
  write("caller.js", "changed after test");
  assert.equal(next(), "one", "a changed caller must reopen its local check");
  assert.equal(end(start("one")).action, "FINAL_REVIEW");
  write("caller.js", "changed again");
  assert.equal(next(), "one", "retries remember the previously declared caller");
  assert.equal(end(start("one")).action, "FINAL_REVIEW");
  write("app/package.json", '{"version":"2"}');
  assert.equal(next(), "one");
  write("app/package.json", "{}");
  assert.equal(next(), undefined);
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "parent moved");
  git("branch", "-f", "main", "HEAD");
  assert.equal(next(), "one");
  const bin = path.join(project, ".agent-core/bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "code-review.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
  const args = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL("../bin/web-kit-entry.js", import.meta.url)), "code-review", "--task-id", "NEST",
    "--incremental", "--finding", "one", "--check-script", "regression", "--strategy", "Trace the caller",
    "--evidence", "Checked boundary", "--json", "--depends-on", "caller.js", "--depends-on", "app/two.js",
  ], { cwd: project, encoding: "utf8" }));
  for (const [flag, value] of [["--task-id", "NEST"], ["--finding", "one"], ["--check-script", "regression"],
    ["--strategy", "Trace the caller"], ["--evidence", "Checked boundary"]]) {
    assert.equal(args[args.indexOf(flag) + 1], value);
  }
  assert(args.includes("--incremental") && args.includes("--json"));
  assert.deepEqual(args.flatMap((arg, i) => arg === "--depends-on" ? [args[i + 1]] : []), ["caller.js", "app/two.js"]);
  console.log("Focused checks: PASS (nested paths, callers, package, base, concurrency and selective invalidation)");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
