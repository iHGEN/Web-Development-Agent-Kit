#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runFeatureReview } from "../pack/runtime/feature-runner.mjs";

const kit = fileURLToPath(new URL("../", import.meta.url));
const project = fs.mkdtempSync(path.join(os.tmpdir(), "kit-feature-"));
const put = (file, data) => fs.writeFileSync(path.join(project, file), data);
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: project, encoding: "utf8" });
const git = (...args) => run("git", ...args);
const work = (...args) => JSON.parse(run(process.execPath, path.join(kit, "pack/runtime/work-progress.mjs"), ...args, "--task-id", "FIX"));
const options = { taskId: "FIX" };
const features = [
  { id: "profile", files: [] },
  ...["name", "email", "photo"].map(id => ({ id, parent: "profile", files: [id + ".js"] })),
  { id: "inbox", files: ["inbox.js"], depends_on: ["name"] },
  { id: "dashboard", files: ["dashboard.js"] }, // discovered from the import
];
let calls = 0, patch, deleted;
const check = async (fix, during, findings = [], gaps = []) => runFeatureReview(project, { ...options, fixes: fix ? [fix].flat() : [] }, async file => {
  const context = JSON.parse(fs.readFileSync(file));
  calls++;
  patch = fs.readFileSync(context.change_evidence, "utf8");
  deleted = context.deleted_files;
  during?.();
  return { provenance: { provider: "codex" }, report: {
    summary: "Inspected these files.", files_reviewed: context.files, features_reviewed: context.affected,
    findings, prior_findings: [], verification_gaps: gaps,
  } };
});
const status = () => Object.fromEntries(JSON.parse(run(process.execPath, path.join(kit, "pack/runtime/code-review.mjs"),
  "--task-id", "FIX", "--feature-status", "--json")).features.map(f => [f.id, f.status]));

try {
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  fs.mkdirSync(path.join(project, ".agent-core/rules"), { recursive: true });
  for (const name of ["scope-guard.mjs", "project-paths.mjs"]) {
    fs.copyFileSync(path.join(kit, "pack/rules", name), path.join(project, ".agent-core/rules", name));
  }
  put(".gitignore", ".agent-core/\n");
  put(".agent-core/features.json", JSON.stringify(features));
  const files = features.flatMap(f => f.files);
  for (const file of files) put(file, "export const value = 0;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("switch", "-qc", "topic");
  work("start", "--classification", "SMALL", "--pr-bound");
  run(process.execPath, ".agent-core/rules/scope-guard.mjs", "start", "--task-id", "FIX", "--base", "main",
    "--intent", "Update the profile", ...[...files, "added.js"].flatMap(file => ["--allow", file]));
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  for (const file of files) put(file, "export const value = 1;\n");
  put("dashboard.js", 'export {value} from "./inbox.js";\n');
  git("commit", "-qam", "changes to three features");
  assert.deepEqual((await check("email.js")).affected, ["email"]);
  assert(!patch.includes("inbox.js"));
  assert.deepEqual((await check("name")).affected, ["dashboard", "inbox", "name"]);
  assert(!patch.includes("email.js") && !patch.includes("photo.js"));
  assert.equal((await check("name")).reused, true);
  assert.equal(calls, 2);
  assert.deepEqual(status(), { profile: "PARTIAL", name: "REVIEWED", email: "REVIEWED", photo: "PENDING", inbox: "REVIEWED", dashboard: "REVIEWED" });
  put("name.js", "export const value = 2;\n");
  assert.deepEqual(status(), { profile: "STALE", name: "STALE", email: "REVIEWED", photo: "PENDING", inbox: "STALE", dashboard: "STALE" });
  await check("name");
  assert.match(patch, /-export const value = 1;/);
  assert(!patch.includes("inbox.js"), "The last reviewed commit is the patch baseline.");
  put("inbox.js", "export const value = 3;\n");
  assert.deepEqual((await check()).affected, ["dashboard", "inbox"]);
  assert.equal((await check("email")).reused, true);
  await assert.rejects(check("unknown"), /Select a changed/);
  await assert.rejects(check("photo", () => put("photo.js", "export const value = 4;\n")), /changed during/);
  assert.equal(status().photo, "PENDING");
  await check("photo");
  assert.equal(status().profile, "REVIEWED", "The parent needs all three current child reviews.");
  put("name.js", "export const value = 5;\n");
  const consumerBug = { id: "VIEW", severity: "P1", file: "dashboard.js", line: 1, title: "Incorrect label",
    trigger: "Render at five", evidence: "The display renders an outdated value.", impact: "Stale label", recommendation: "Update the consumer." };
  assert.equal((await check("name", null, [consumerBug])).verdict, "NOT READY");
  const result = status();
  assert.equal(result.name, "REVIEWED");
  assert.equal(result.inbox, "REVIEWED");
  assert.equal(result.dashboard, "FAIL");
  assert.equal(work("report").engineering_quality.gate, "BLOCKED");

  // An incomplete inspection must keep the last covered commit, including
  // content added since the merge base that is no longer on disk.
  git("rm", "-q", "email.js");
  git("commit", "-qam", "remove email");
  assert.equal((await check("email", null, [], ["Missing coverage."])).verdict, "VERIFICATION BLOCKED");
  assert.match(patch, /-export const value = 1;/);
  const deletion = patch;
  assert.equal(status().email, "BLOCKED");
  assert.equal((await check("email")).verdict, "FEATURES REVIEWED");
  assert.equal(patch, deletion, "A blocked retry must still show the removed lines.");
  // A fresh task has no covered revision. Both attempts use the merge base.
  work("start", "--force", "--classification", "SMALL", "--pr-bound");
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  assert.equal((await check("email", null, [], ["Missing coverage."])).verdict, "VERIFICATION BLOCKED");
  assert.match(patch, /-export const value = 0;/);
  assert.equal((await check("email")).verdict, "FEATURES REVIEWED");
  assert.match(patch, /-export const value = 0;/);

  // A file added and then removed on this branch is absent at the merge
  // base. Unrelated local work must not discard its last covered revision.
  for (const dirty of [true, false]) {
    work("start", "--force", "--classification", "SMALL", "--pr-bound");
    work("update", "--status", "IMPLEMENTING", "--agent", "worker");
    put("added.js", "export const added = 42;\n");
    git("add", "added.js");
    git("commit", "-qm", "add a new export");
    put("photo.js", "export const value = 7;\n");
    if (!dirty) git("commit", "-qam", "commit the unrelated edit");
    assert.deepEqual((await check("added.js")).files, ["added.js"]);
    git("rm", "-q", "added.js");
    git("commit", "-qm", "remove the new export");
    if (dirty) {
      assert.equal((await check(["added.js", "photo.js"], null, [], ["Partial."])).verdict, "VERIFICATION BLOCKED");
      assert.match(patch, /-export const added = 42;/);
      assert.match(patch, /\+export const value = 7;/);
    }
    assert.equal((await check("added.js", null, [], ["Incomplete inspection."])).verdict, "VERIFICATION BLOCKED");
    assert.deepEqual(deleted, ["added.js"]);
    assert.match(patch, /-export const added = 42;/);
    assert(!patch.includes("photo.js"));
    assert.equal((await check("added.js")).verdict, "FEATURES REVIEWED");
    assert.deepEqual(deleted, ["added.js"]);
    assert.match(patch, /-export const added = 42;/);
  }

  // A reviewed addition can become recoverable after an identical commit.
  // Reuse must preserve the original review and retain the new comparison
  // point for both explicit deletion review and its incremental retry.
  const receipt = runId => work("show").job.quality.feature_reviews.find(r => r.run_id === runId);
  put("added.js", "export const staged = 43;\n");
  git("add", "added.js");
  const staged = await check("added.js");
  const beforeReuse = calls;
  assert.equal((await check("added.js")).reused, true);
  assert.equal(receipt(staged.run_id).covered_head, null);
  git("commit", "-qm", "commit reviewed addition");
  const covered = git("rev-parse", "HEAD").trim();
  assert.equal((await check("added.js")).reused, true);
  assert.equal(calls, beforeReuse);
  assert.equal(receipt(staged.run_id).covered_head, covered);
  git("rm", "-q", "added.js");
  git("commit", "-qm", "delete reviewed addition");
  const blocked = await check("added.js", null, [], ["Retry required."]);
  assert.equal(blocked.verdict, "VERIFICATION BLOCKED");
  assert.equal(calls, beforeReuse + 1);
  assert.deepEqual(deleted, ["added.js"]);
  assert.match(patch, /-export const staged = 43;/);
  assert.equal(receipt(blocked.run_id).covered_head, covered);
  assert.equal((await check()).verdict, "FEATURES REVIEWED");
  assert.equal(calls, beforeReuse + 2);
  assert.deepEqual(deleted, ["added.js"]);
  assert.match(patch, /-export const staged = 43;/);

  // A commit that changes either the blob or the executable bit requires
  // another inspection and cannot supply the staged review's comparison.
  for (const change of ["contents", "mode"]) {
    put("added.js", "export const original = 44;\n");
    git("add", "added.js");
    assert.equal((await check("added.js")).verdict, "FEATURES REVIEWED");
    if (change === "mode") git("update-index", "--chmod=+x", "added.js");
    else {
      put("added.js", "export const changed = 45;\n");
      git("add", "added.js");
    }
    git("commit", "-qm", "commit different " + change);
    const different = await check("added.js", null, [], ["Changed input."]);
    assert.equal(different.verdict, "VERIFICATION BLOCKED");
    assert.equal(receipt(different.run_id).covered_head, null);
    git("rm", "-qf", "added.js");
    git("commit", "-qm", "remove different " + change);
  }
  // A never-committed export cannot be recovered once removed. Do not
  // dispatch a review with an empty patch or advance the existing receipt.
  put("added.js", "export const localOnly = true;\n");
  assert.equal((await check("added.js")).verdict, "FEATURES REVIEWED");
  assert.equal((await check("added.js")).reused, true);
  fs.unlinkSync(path.join(project, "added.js"));
  const beforeGap = calls;
  const gap = await check("added.js");
  assert.equal(gap.verdict, "VERIFICATION BLOCKED");
  assert.match(gap.reasons[0], /previous version.*added\.js/);
  assert.equal(calls, beforeGap);
  console.log("Feature review integration: PASS (nested and mixed dependencies, version reuse, stale evidence and scope)");
} finally {
  fs.rmSync(project, { recursive: true, force: true });
}
