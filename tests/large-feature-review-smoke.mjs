#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runFeatureReview } from "../pack/runtime/feature-runner.mjs";
import { loadJob, writeJob } from "../pack/runtime/work-progress.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kit-large-feature-"));
const project = path.join(temporary, "project");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CODEX_EXEC_SERVER_|WEB_KIT_|GIT_)/i.test(key)));
env.CODEX_HOME = path.join(temporary, "provider");
env.WEB_KIT_CODE_REVIEW_CODEX_BIN = path.join(repo, "tests/fixtures/mock-code-review-provider.mjs");
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: project, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const git = (...args) => run("git", ...args);
const cli = (name, ...args) => run(process.execPath, path.join(repo, "pack/runtime", name), ...args, "--task-id", "LARGE");
const work = (...args) => cli("work-progress.mjs", ...args, "--compact");
const review = (...args) => JSON.parse(cli("code-review.mjs", ...args, "--json"));
const put = (file, text) => fs.writeFileSync(path.join(project, file), text);
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

try {
  fs.mkdirSync(env.CODEX_HOME);
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  const rules = path.join(project, ".agent-core/rules");
  fs.mkdirSync(rules, { recursive: true });
  for (const name of ["scope-guard.mjs", "project-paths.mjs"]) fs.copyFileSync(path.join(repo, "pack/rules", name), path.join(rules, name));
  put(".gitignore", ".agent-core/\n");
  put("package.json", JSON.stringify({ private: true, type: "module", scripts: {
    test: `node --input-type=module -e "import { enabled } from './src/feature.js'; if (!enabled) process.exit(1)"`,
  } }));
  put("src/feature.js", "export const enabled = false;\n");
  // Keep paths short enough to pass the entire scope to Git on Windows.
  for (let i = 0; i < 3000; i++) put(`i${i}.js`, 'import { enabled } from "./src/feature.js";\n');
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("add", ".");
  git("commit", "-qm", "baseline");
  git("switch", "-qc", "fix");
  work("start", "--classification", "SMALL", "--pr-bound");
  run(process.execPath, path.join(rules, "scope-guard.mjs"), "start", "--task-id", "LARGE",
    "--base", "main", "--allow", "src/feature.js", "--intent", "Enable the shared feature.");
  work("requirement-add", "--id", "REQ-001", "--description", "Enable the feature", "--acceptance", "The feature exports true.");
  work("check-require", "--script", "test");
  work("update", "--status", "IMPLEMENTING", "--agent", "builder");
  put("src/feature.js", "export const enabled = true;\n");
  git("commit", "-qam", "enable feature");
  work("check-run", "--check", "test");
  work("requirement-verify", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "The feature assertion passed.");

  const result = await runFeatureReview(project, { taskId: "LARGE", fixes: ["src/feature.js"] }, async file => {
    const context = read(file);
    assert.equal(context.files.length, 3001);
    assert.equal(context.affected.length, 3001);
    return { provenance: { provider: "codex" }, report: {
      summary: "Checked all direct consumers.", files_reviewed: context.files, features_reviewed: context.affected,
      findings: [], prior_findings: [], verification_gaps: [],
    } };
  });
  assert.equal(result.verdict, "FEATURES REVIEWED");
  const status = review("--feature-status");
  assert.equal(status.verdict, "FEATURE STATUS");
  assert.equal(status.features.length, 3001);
  assert(status.features.every(feature => feature.status === "REVIEWED"));
  const last = loadJob(project, "LARGE").job.quality.last_feature_review;
  assert(!Object.hasOwn(last, "report"));
  assert.equal(read(path.join(project, last.report_path)).files_reviewed.length, 3001);
  assert.equal(review("--provider", "codex").verdict, "READY TO OPEN PR");

  const { job, paths } = loadJob(project, "LARGE");
  const previous = fs.readFileSync(paths.job);
  assert(previous.length <= 1024 * 1024);
  // Stay below the limit in characters but exceed it in UTF-8 bytes.
  job.title = "界".repeat(Math.ceil((1024 * 1024 - JSON.stringify(job).length) / 2));
  assert.throws(() => writeJob(project, job), /size limit/i);
  assert(previous.equals(fs.readFileSync(paths.job)), "Oversized write replaced the last readable job.");
  console.log("Large feature review smoke passed.");
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
