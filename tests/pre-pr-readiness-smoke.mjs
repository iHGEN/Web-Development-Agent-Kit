#!/usr/bin/env node
// Exercise the existing quality-review gate and scope guard together, without installation.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sourceDigest, evaluateQuality } from "../pack/runtime/quality-pipeline.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-pre-pr-"));
const providerHome = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-pre-pr-provider-"));
const progress = path.join(repo, "pack/runtime/work-progress.mjs");
const guard = path.join(repo, "pack/rules/scope-guard.mjs");
const runner = path.join(repo, "pack/runtime/code-review.mjs");
const fixture = path.join(repo, "tests/fixtures/mock-code-review-provider.mjs");
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("CODEX_EXEC_SERVER_")));
function invoke(bin, args, expected = 0) {
  const run = spawnSync(bin, args, { cwd: project, encoding: "utf8", env: { ...fixtureEnv, CODEX_HOME: providerHome, WEB_KIT_CODE_REVIEW_CODEX_BIN: fixture } });
  assert.equal(run.status, expected, `${bin} ${args.join(" ")}\n${run.stdout}\n${run.stderr}`);
  if (expected !== 0) return run;
  return JSON.parse(run.stdout);
}
const git = (...args) => {
  const run = spawnSync("git", args, { cwd: project, encoding: "utf8" });
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run;
};
const work = (...args) => invoke(process.execPath, [progress, ...args, "--project", project]);
const workFails = (...args) => invoke(process.execPath, [progress, ...args, "--project", project], 1);
const scope = (...args) => invoke(process.execPath, [guard, ...args, "--project", project]);
function review(taskId, expected = 0, ...flags) {
  const result = invoke(process.execPath, [runner, "--project", project, "--task-id", taskId, "--provider", "codex", "--json", ...flags], expected);
  return expected === 0 ? result : JSON.parse(result.stdout);
}
function verify(taskId) {
  const result = work("check-run", "--task-id", taskId, "--script", "test", "--compact");
  assert.equal(result.status, "PASS");
  assert.equal(result.output_tail, undefined);
  assert.equal(work("requirement-verify", "--task-id", taskId, "--id", "REQ-001", "--result", "PASS", "--check-script", "test",
    "--evidence", "Actual unit test imported enabled and asserted that it is true.", "--compact").recorded, true);
}
function write(rel, content) {
  const full = path.join(project, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}
function job(taskId) {
  return JSON.parse(fs.readFileSync(path.join(project, ".agent-core/state/jobs", taskId + ".json"), "utf8"));
}

try {
  fs.mkdirSync(path.join(project, ".agent-core/rules"), { recursive: true });
  fs.copyFileSync(guard, path.join(project, ".agent-core/rules/scope-guard.mjs"));
  fs.copyFileSync(path.join(repo, "pack/rules/project-paths.mjs"), path.join(project, ".agent-core/rules/project-paths.mjs"));
  write("src/feature.js", "export const enabled = false;\n");
  write("docs/feature.md", "# Original behavior\n");
  write("tests/feature.test.mjs", 'import assert from "node:assert/strict"; import { enabled } from "../src/feature.js"; assert.equal(enabled, true);\n');
  write("package.json", JSON.stringify({ name: "pre-pr-smoke", private: true, type: "module", scripts: { test: "node tests/feature.test.mjs" } }) + "\n");
  git("init", "-b", "main");
  git("config", "user.name", "Web Kit Smoke");
  git("config", "user.email", "smoke@example.invalid");
  git("add", "src", "docs", "tests", "package.json");
  git("commit", "-m", "baseline");
  git("switch", "-c", "feat/pre-pr");

  // The task is flagged PR-bound before any code change. No scope snapshot => hard stop.
  work("start", "--task-id", "NO-SCOPE", "--classification", "SMALL", "--pr-bound");
  work("update", "--task-id", "NO-SCOPE", "--status", "IMPLEMENTING", "--agent", "implementer");
  workFails("quality-review", "--task-id", "NO-SCOPE", "--reviewer", "code-reviewer",
    "--result", "PASS", "--evidence", "Cannot review missing scope");
  assert.equal(review("NO-SCOPE", 4).verdict, "VERIFICATION BLOCKED");
  workFails("update", "--task-id", "NO-SCOPE", "--status", "DONE", "--final-validation", "PASS");

  // Existing jobs can opt into PR readiness later; they cannot bypass the new gate.
  work("start", "--task-id", "LATE-PR", "--classification", "SMALL", "--local-only");
  work("update", "--task-id", "LATE-PR", "--pr-bound");
  assert.equal(job("LATE-PR").pr_bound, true);
  workFails("update", "--task-id", "LATE-PR", "--status", "DONE", "--final-validation", "PASS");

  const task = "PRE-PR";
  work("start", "--task-id", task, "--classification", "SMALL", "--pr-bound");
  scope("start", "--task-id", task, "--base", "main", "--intent", "Enable feature",
    "--allow", "src/feature.js", "--allow", "docs/feature.md");
  const registration = work("requirement-add", "--task-id", task, "--id", "REQ-001", "--description", "Enable the feature",
    "--acceptance", "The feature module exports enabled=true to its existing consumer.", "--compact");
  assert.deepEqual(registration, { task_id: task, command: "requirement-add", recorded: true });
  assert.equal(work("check-require", "--task-id", task, "--script", "test", "--compact").recorded, true);
  assert.equal(work("report", "--task-id", task, "--compact").engineering_quality.gate, "BLOCKED",
    "A compact acknowledgement cannot grant approval or bypass the full gate");
  write("src/feature.js", "export const enabled = true;\n");
  work("update", "--task-id", task, "--status", "IMPLEMENTING", "--agent", "implementer");
  const compact = scope("check", "--task-id", task, "--compact");
  assert.equal(compact.verdict, "PASS");
  assert.equal(compact.change_digest, scope("check", "--task-id", task).change_digest);
  assert.equal(compact.publication_state, undefined);
  workFails("update", "--task-id", task, "--status", "DONE", "--final-validation", "PASS");
  workFails("quality-review", "--task-id", task, "--reviewer", "implementer",
    "--result", "PASS", "--evidence", "Self approval must fail");

  // A role name and a free-text PASS are insufficient, even with a different role.
  work("update", "--task-id", task, "--status", "REVIEWING", "--agent", "code-reviewer");
  workFails("quality-review", "--task-id", task, "--reviewer", "code-reviewer",
    "--result", "PASS", "--evidence", "Full diff and requirements checked");
  // The provider can inspect the code, but cannot grant overall readiness when
  // the actual required check and requirement verification are still missing.
  assert.equal(review(task, 4).verdict, "VERIFICATION BLOCKED");
  workFails("update", "--task-id", task, "--status", "DONE", "--final-validation", "PASS");
  verify(task);
  fixtureEnv.WEB_KIT_TEST_CODE_REVIEW_MODE = "report-usage";
  const approved = review(task, 0, "--reuse-current");
  delete fixtureEnv.WEB_KIT_TEST_CODE_REVIEW_MODE;
  assert.deepEqual(job(task).quality.code_review.provenance.usage,
    { input_tokens: 123, cached_input_tokens: 52, output_tokens: 27 }, "Only measured usage fields are retained.");
  assert.equal(approved.verdict, "READY TO OPEN PR");
  assert(!approved.reused, "A prior blocked review must launch a fresh reviewer.");
  const reused = review(task, 0, "--reuse-current");
  assert.equal(reused.reused, true);
  assert.equal(reused.run_id, approved.run_id);
  assert.equal(reused.report_path, approved.report_path);
  const reviewed = job(task).quality.code_review.change_digest;
  assert.match(reviewed, /^[a-f0-9]{64}$/);

  // Docs are deliberately excluded from the old source digest. The new Git diff
  // binding must still invalidate review if an allowed .md file changes afterward.
  write("docs/feature.md", "# Updated instructions after review\n");
  assert.notEqual(scope("check", "--task-id", task).change_digest, reviewed);
  const staleReview = review(task, 4, "--reuse-current");
  assert(!staleReview.reused && staleReview.run_id !== approved.run_id, "Changed docs cannot reuse the earlier PASS.");
  workFails("update", "--task-id", task, "--status", "DONE", "--final-validation", "PASS");

  // Unrelated changes block a fresh PASS review as well as DONE.
  write("src/unrelated.js", "export const unrelated = true;\n");
  const drift = invoke(process.execPath, [guard, "check", "--task-id", task, "--project", project, "--compact"], 1);
  assert.deepEqual(JSON.parse(drift.stdout).unexpected_paths, ["src/unrelated.js"], "Compact failures must preserve diagnostics");
  workFails("quality-review", "--task-id", task, "--reviewer", "code-reviewer",
    "--result", "PASS", "--evidence", "Unrelated change should block approval");
  assert.equal(review(task, 4).verdict, "VERIFICATION BLOCKED");
  fs.unlinkSync(path.join(project, "src/unrelated.js")); // Only the disposable test fixture.

  verify(task);
  assert.equal(review(task).verdict, "READY TO OPEN PR");
  assert.notEqual(job(task).quality.code_review.change_digest, reviewed);
  const finalReviewDigest = job(task).quality.code_review.change_digest;
  git("add", "src/feature.js", "docs/feature.md");
  assert.equal(scope("check", "--task-id", task).change_digest, finalReviewDigest,
    "Staging an unchanged review must not invalidate PR readiness");
  git("commit", "-m", "final reviewed feature");
  assert.equal(scope("check", "--task-id", task).change_digest, finalReviewDigest,
    "Committing unchanged reviewed content must preserve PR readiness");
  assert.equal(work("report", "--task-id", task).engineering_quality.reviewed_diff_current, true,
    "Publishing unchanged reviewed content must preserve validated review freshness");
  // Capture a review of the published feature, so a later commit reverting its
  // HEAD content cannot hide behind identical restored working-tree bytes.
  const lastRun = job(task).quality.review_attempt.run_id;
  const fresh = review(task);
  assert.equal(fresh.verdict, "READY TO OPEN PR");
  assert.equal(job(task).quality.code_review.provenance.usage, undefined, "Missing telemetry cannot mean zero usage.");
  assert.notEqual(fresh.run_id, lastRun, "Omitting --reuse-current always starts an independent reviewer.");
  work("update", "--task-id", task, "--status", "DONE", "--final-validation", "PASS");
  assert.equal(job(task).status, "DONE");
  const report = work("report", "--task-id", task);
  assert.equal(report.engineering_quality.scope_guard, "PASS");
  assert.equal(report.engineering_quality.reviewed_diff_current, true);
  assert.equal(report.engineering_quality.current_source_freshness, "CURRENT");
  const completed = job(task).completion;
  const reviewedDocs = fs.readFileSync(path.join(project, "docs/feature.md"), "utf8");
  write("docs/feature.md", "# Changed after completion\n");
  const stale = work("report", "--task-id", task);
  assert.equal(stale.engineering_quality.current_source_freshness, "STALE",
    "Post-completion doc edits must not masquerade as current reviewed source");
  assert.equal(stale.engineering_quality.reviewed_diff_current, false);

  write("docs/feature.md", reviewedDocs);
  assert.equal(work("report", "--task-id", task).engineering_quality.reviewed_diff_current, true);
  write("src/feature.js", git("show", "main:src/feature.js").stdout);
  git("add", "src/feature.js");
  git("commit", "-m", "revert published feature to baseline");
  write("src/feature.js", "export const enabled = true;\n");
  assert.equal(sourceDigest(project), completed.source_digest, "fixture must restore identical reviewed source bytes");
  assert.equal(scope("check", "--task-id", task).change_digest, completed.change_digest,
    "fixture must preserve the reviewed change digest despite publication drift");
  const evaluation = evaluateQuality(job(task), project);
  assert.equal(evaluation.review_artifact_current, false, "validated artifact freshness ignored changed published content");
  const unpublished = work("report", "--task-id", task);
  assert.equal(unpublished.engineering_quality.reviewed_diff_current, false,
    "restored working bytes must not hide an unreviewed published state");
  assert.equal(unpublished.engineering_quality.current_source_freshness, "STALE",
    "DONE freshness must use the current validated review, not matching digests alone");
  console.log("Pre-PR readiness smoke: PASS");
} finally {
  // The entire fixture is created by this test; no user project is removed.
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(providerHome, { recursive: true, force: true });
}
