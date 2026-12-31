#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runFeatureReview } from "../pack/runtime/feature-runner.mjs";

const kit = fileURLToPath(new URL("../", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "kit-repairs-"));
const project = path.join(root, "project");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CODEX_EXEC_SERVER_|WEB_KIT_|GIT_)/i.test(key)));
env.CODEX_HOME = path.join(root, "provider");
env.WEB_KIT_CODE_REVIEW_CODEX_BIN = path.join(kit, "tests/fixtures/mock-code-review-provider.mjs");
env.WEB_KIT_TEST_CODE_REVIEW_MODE = "repair-pairs";
const put = (file, value) => fs.writeFileSync(path.join(project, file), value);
const value = (file, n) => put(file, "export const value = " + n + ";\n");
function run(binary, args, code = 0) {
  const r = spawnSync(binary, args, { cwd: project, env, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, code, [r.error, r.stdout, r.stderr].join("\n"));
  return r.stdout;
}
const git = (...args) => run("git", args);
const cli = (name, ...args) => [path.join(kit, "pack/runtime", name + ".mjs"), ...args, "--task-id", "FIX"];
const work = (...args) => run(process.execPath, cli("work-progress", ...args, "--compact"));
const review = (code, ...args) => JSON.parse(run(process.execPath, cli("code-review", "--json", ...args), code));
const record = (id, input) => review(4, "--incremental", "--finding", id, "--check-script", "test",
  "--depends-on", input, "--evidence", "Traced the corrected value from " + input);
const quality = () => JSON.parse(fs.readFileSync(path.join(project, ".agent-core/state/jobs/FIX.json"))).quality;
const finding = (id, file) => ({ id, file, severity: "P1", line: 1, title: "Incorrect value",
  trigger: "Read value", impact: "Wrong value displayed", evidence: "Observed 1", recommendation: "Use 2" });
let patch;
async function check(fixes = [], findings = [], gaps = []) {
  return runFeatureReview(project, { taskId: "FIX", fixes }, async file => {
    const context = JSON.parse(fs.readFileSync(file));
    patch = fs.readFileSync(context.change_evidence, "utf8");
    return { provenance: { provider: "codex" }, report: {
      summary: "Traced the selected exports.", files_reviewed: context.files, features_reviewed: context.affected,
      findings, verification_gaps: gaps, prior_findings: context.previous_findings.map(({ id }) =>
        ({ id, status: "RESOLVED", evidence: "The repaired value is now returned." })),
    } };
  });
}

try {
  fs.mkdirSync(env.CODEX_HOME);
  fs.mkdirSync(path.join(project, ".agent-core/rules"), { recursive: true });
  for (const file of ["scope-guard.mjs", "project-paths.mjs"]) {
    fs.copyFileSync(path.join(kit, "pack/rules", file), path.join(project, ".agent-core/rules", file));
  }
  put(".gitignore", ".agent-core/\n");
  put("package.json", JSON.stringify({ private: true, type: "module", scripts: { test: "node check.mjs" } }));
  put("check.mjs", 'import {value} from "./dashboard.js"; if (value !== 2) process.exit(1);\n');
  const paths = ["inbox.js", "email.js", "photo.js"];
  for (const file of paths) value(file, 0);
  put("dashboard.js", 'export {value} from "./inbox.js";\n');
  put("avatar.js", 'export {value} from "./photo.js";\n');
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  git("switch", "-qc", "topic");
  work("start", "--classification", "SMALL", "--pr-bound");
  run(process.execPath, [".agent-core/rules/scope-guard.mjs", "start", "--task-id", "FIX", "--base", "main",
    "--intent", "Update the selected values", ...[...paths, "dashboard.js"].flatMap(file => ["--allow", file])]);
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");

  // The finding lives in an unchanged caller. Only its provider is edited.
  value("inbox.js", 1);
  await check(["inbox.js"], [finding("VIEW", "dashboard.js")]);
  value("inbox.js", 2);
  assert.equal(record("VIEW", "inbox.js").action, "REVIEW_FIXES");
  const confirmed = review(0, "--incremental");
  assert.equal(confirmed.verdict, "FEATURES REVIEWED");
  assert.equal(quality().finding_ledger.entries[0].status, "RESOLVED");
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"]]);

  // Two verified findings must not create an all-to-all dependency graph.
  value("inbox.js", 1);
  value("photo.js", 1);
  await check(["inbox.js", "photo.js"], [finding("LABEL", "dashboard.js"), finding("ICON", "avatar.js")]);
  value("inbox.js", 2);
  value("photo.js", 2);
  assert.equal(record("LABEL", "inbox.js").action, "FIX");
  assert.equal(record("ICON", "photo.js").action, "REVIEW_FIXES");
  assert.equal(review(0, "--incremental").verdict, "FEATURES REVIEWED");
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"], ["photo.js", "avatar.js"]]);
  assert(quality().finding_ledger.entries.every(entry => entry.status === "RESOLVED"));

  value("email.js", 1);
  git("commit", "-qam", "first version");
  await check(["email.js"]);
  value("email.js", 2);
  git("add", "email.js");
  value("email.js", 1);
  assert.equal(review(0, "--feature-status").features.find(f => f.files.includes("email.js")).status, "STALE");
  assert(!(await check(["email.js"])).reused);
  assert.match(patch, /Staged changes[\s\S]*\+export const value = 2;[\s\S]*Unstaged changes[\s\S]*-export const value = 2;/);
  value("email.js", 3);
  git("commit", "-qam", "third version");
  value("email.js", 1);
  assert(!(await check(["email.js"])).reused);
  assert.match(patch, /\+export const value = 3;/);
  git("add", "email.js");
  assert.equal((await check(["email.js"])).reused, true, "Equivalent staging may reuse the same review.");
  git("commit", "-qm", "restore email");
  await check(["email.js"]);
  value("email.js", 4);
  value("photo.js", 4);
  git("commit", "-qam", "change both");
  assert.deepEqual((await check(["email.js"])).files, ["email.js"]);
  assert.deepEqual((await check()).files, ["avatar.js", "photo.js"]);
  git("restore", "--source", "main", "photo.js");
  git("commit", "-qam", "revert photo to base");
  assert.deepEqual((await check()).files, ["avatar.js", "photo.js"]);
  assert.match(patch, /-export const value = 4;/);

  git("restore", "--source", "main", "email.js", "inbox.js");
  git("commit", "-qam", "revert the remaining changes");
  assert.equal(review(4, "--incremental").action, "SELECT_FIX", "An empty diff cannot reuse a prior approval.");

  value("email.js", 5);
  await check(["email.js"], [finding("BUG-001", "email.js")]);
  value("email.js", 6);
  await check(["email.js"]);
  const resolved = quality().finding_ledger.entries.find(e => e.id === "BUG-001");
  assert.equal(resolved.status, "RESOLVED");
  value("photo.js", 5);
  await assert.rejects(check(["photo.js"], [finding("BUG-001", "photo.js")]), /different scope/);
  assert.deepEqual(quality().finding_ledger.entries.find(e => e.id === "BUG-001"), resolved);
  value("email.js", 7);
  const regression = finding("BUG-001", "email.js");
  await assert.rejects(check(["email.js"], [regression]), /new evidence/);
  regression.reopening_evidence = "The new change removed the fix.";
  assert.equal((await check(["email.js"], [regression])).verdict, "NOT READY");
  const reopened = quality().finding_ledger.entries.find(e => e.id === "BUG-001");
  assert.equal(reopened.status, "OPEN");
  assert.equal(reopened.first_review, resolved.first_review);

  // Use a fresh ledger so the earlier explicit link cannot hide a missed import.
  work("start", "--force", "--classification", "SMALL", "--pr-bound");
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  value("email.js", 2);
  put("inbox.js", "export const newValue = 2;\n");
  git("add", "inbox.js");
  put("dashboard.js", 'export {value} from "./email.js";\n');
  run(process.execPath, ["check.mjs"]);
  const callers = ["check.mjs", "dashboard.js", "inbox.js"];
  assert.deepEqual((await check(["inbox.js"])).files, callers, "An unstaged redirect hid the index caller.");
  assert.match(patch, /-export \{value\} from "\.\/inbox\.js";/);
  // The reverse split matters too. The committed provider changed, while
  // the committed caller still has its original merge-base contents.
  put("inbox.js", "export const newValue = 3;\n");
  git("commit", "-qm", "rename the provider export", "--", "inbox.js");
  git("add", "dashboard.js");
  assert.deepEqual((await check(["inbox.js"])).files, callers, "A staged redirect hid the committed caller.");
  assert.match(patch, /Staged changes[\s\S]*-export \{value\} from "\.\/inbox\.js";/);
  // Now only a distinct staged blob links to the provider.
  git("commit", "-qam", "redirect the working caller");
  put("dashboard.js", 'export {value as value} from "./inbox.js";\n');
  git("add", "dashboard.js");
  put("dashboard.js", 'export {value} from "./email.js";\n');
  assert.deepEqual((await check(["inbox.js"])).files, callers);
  assert.match(patch, /Staged changes[\s\S]*\+export \{value as value\} from "\.\/inbox\.js";/);
  // Commit that caller and stage the redirect. Only HEAD still imports inbox.
  git("commit", "-qm", "commit the alternate caller");
  git("add", "dashboard.js");
  assert.deepEqual((await check(["inbox.js"])).files, callers);
  assert.match(patch, /Committed changes[\s\S]*\+export \{value as value\} from "\.\/inbox\.js";/);

  // Both the provider and its dynamically loaded consumer are edited. The
  // declared edge must survive the repair without creating a reverse edge.
  const dynamic = 'const name = "inbox"; export const { value } = await import("./" + name + ".js");\n';
  put("dashboard.js", dynamic);
  value("inbox.js", 1);
  git("commit", "-qam", "load the inbox dynamically");
  await check(["inbox.js"], [finding("DYNAMIC", "inbox.js")]);
  value("inbox.js", 2);
  put("dashboard.js", dynamic + "// Updated caller\n");
  assert.equal(record("DYNAMIC", "dashboard.js").action, "REVIEW_FIXES");
  assert.deepEqual(review(0, "--incremental").files, callers);
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"]]);
  value("inbox.js", 3);
  run(process.execPath, ["check.mjs"], 1);
  const features = review(0, "--feature-status").features;
  for (const file of callers) assert.equal(features.find(f => f.files.includes(file)).status, "STALE");
  assert.deepEqual((await check(["inbox.js"])).files, callers);

  // Start from a failed full review. Both files are in the PR, but only
  // the provider changes after the reviewer reports the caller's defect.
  work("start", "--force", "--classification", "SMALL", "--pr-bound");
  work("requirement-add", "--id", "REQ-001", "--description", "Correct the displayed value", "--acceptance", "Dashboard shows 2.");
  work("check-require", "--script", "test");
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  git("restore", "inbox.js", "dashboard.js");
  const full = review(4, "--incremental");
  assert.equal(full.verdict, "NOT READY");
  assert.equal(full.next.id, "VIEW");
  assert.equal(quality().code_review.status, "FAIL");
  assert.equal(quality().feature_reviews?.length ?? 0, 0, "Observing the files cannot grant approval.");
  value("inbox.js", 2);
  assert.equal(record("VIEW", "inbox.js").action, "REVIEW_FIXES");
  const artifact = path.join(project, quality().code_review.report_path);
  const original = fs.readFileSync(artifact);
  fs.appendFileSync(artifact, "\n");
  const invalid = review(4, "--incremental");
  assert.equal(invalid.verdict, "VERIFICATION BLOCKED");
  assert.match(invalid.reasons[0], /evidence was modified/);
  assert.equal(quality().feature_links?.length ?? 0, 0);
  fs.writeFileSync(artifact, original);
  // A second full review with an integration gap must neither close the
  // verified finding nor replace its original comparison point.
  const blocked = review(4);
  assert.equal(blocked.verdict, "VERIFICATION BLOCKED");
  assert(blocked.reasons.includes("Missing integration coverage."));
  assert.notEqual(quality().code_review.report_path, full.report_path);
  assert.equal(quality().finding_ledger.entries[0].review_key, full.run_id);
  assert.equal(quality().finding_ledger.entries[0].status, "VERIFIED");
  fs.unlinkSync(artifact);
  const ambiguous = review(4, "--incremental");
  assert.equal(ambiguous.action, "SELECT_FIX");
  assert.match(ambiguous.reasons[0], /--fix <provider> --depends-on <caller>/);
  assert.equal(quality().feature_links?.length ?? 0, 0);
  assert.equal(quality().finding_ledger.entries[0].status, "VERIFIED");
  fs.writeFileSync(artifact, original);
  assert.deepEqual(review(0, "--incremental").files, callers);
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"]]);
  assert.equal(quality().finding_ledger.entries[0].status, "RESOLVED");
  assert.deepEqual(quality().finding_ledger.observations, []);
  assert.notEqual(quality().code_review.status, "PASS");
  value("inbox.js", 3);
  run(process.execPath, ["check.mjs"], 1);
  const afterFull = review(0, "--feature-status").features;
  for (const file of callers) assert.equal(afterFull.find(f => f.files.includes(file)).status, "STALE");
  assert.deepEqual((await check(["inbox.js"])).files, callers);

  // A committed revert can also be the fix. The failed review observed
  // the removed code even though the provider has now left the PR diff.
  work("start", "--force", "--classification", "SMALL", "--pr-bound");
  work("requirement-add", "--id", "REQ-001", "--description", "Use the fallback", "--acceptance", "Dashboard shows 2.");
  work("check-require", "--script", "test");
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  git("restore", "inbox.js");
  put("dashboard.js", 'const name = "inbox"; export const value = (await import("./" + name + ".js")).value || 2;\n');
  git("commit", "-qam", "use the dashboard fallback");
  assert.equal(review(4, "--incremental").next.id, "VIEW");
  git("restore", "--source", "main", "inbox.js");
  git("commit", "-qam", "restore the provider default");
  assert.equal(record("VIEW", "inbox.js").action, "REVIEW_FIXES");
  assert.deepEqual(review(0, "--incremental").files, callers);
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"]]);

  // A partial scoped inspection records the defect without advancing the
  // baseline. A run ID alone cannot distinguish the two sides of this link.
  work("start", "--force", "--classification", "SMALL", "--pr-bound");
  work("update", "--status", "IMPLEMENTING", "--agent", "worker");
  put("dashboard.js", dynamic);
  value("inbox.js", 1);
  git("commit", "-qam", "restore dynamic defect");
  await check(["dashboard.js"], [finding("PARTIAL", "dashboard.js")], ["Missing integration coverage."]);
  value("inbox.js", 2);
  assert.equal(record("PARTIAL", "inbox.js").action, "REVIEW_FIXES");
  assert.equal(review(4, "--incremental").action, "SELECT_FIX");
  assert.equal(quality().feature_links?.length ?? 0, 0);
  assert.deepEqual(review(0, "--fix", "inbox.js", "--depends-on", "dashboard.js").files, callers);
  assert.deepEqual(quality().feature_links, [["inbox.js", "dashboard.js"]]);
  console.log("Scoped repairs passed (unchanged callers, separate links, Git versions, resume, ID ownership).");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
