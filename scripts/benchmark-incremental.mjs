#!/usr/bin/env node
// Offline one-line SMALL task. Run against an explicitly selected checkout.
// Use --text to count exactly the JSON receipts returned to the calling worker.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const repo = path.resolve(args.find(x => !x.startsWith("--")) || fileURLToPath(new URL("..", import.meta.url)));
const compact = args.includes("--compact");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-bench-"));
const project = path.join(root, "project"), home = path.join(root, "home");
const trace = path.join(root, "trace.jsonl");
const task = ["--task-id", "SMALL"], receipts = [];
const env = { ...process.env, CODEX_HOME: home,
  WEB_KIT_CODE_REVIEW_CODEX_BIN: path.join(repo, "tests/fixtures/mock-code-review-provider.mjs") };
for (const key of Object.keys(env)) {
  if (key === "GIT_TRACE2_EVENT" || key.startsWith("CODEX_EXEC_SERVER_") || key.startsWith("WEB_KIT_TEST_")) delete env[key];
}
const run = (bin, argv) => {
  const result = spawnSync(bin, argv, { cwd: project, encoding: "utf8", env, timeout: 60000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
};
function invoke(file, ...argv) {
  const text = run(process.execPath, [path.join(repo, "pack", file), ...argv, ...task, "--project", project]);
  receipts.push(text);
  return JSON.parse(text);
}
const flags = compact ? ["--compact"] : [];
const work = (...argv) => invoke("runtime/work-progress.mjs", ...argv, ...flags);
const write = (name, data) => fs.writeFileSync(path.join(project, name), data);
try {
  fs.mkdirSync(home);
  for (const dir of ["tests", "src", ".agent-core/rules"]) fs.mkdirSync(path.join(project, dir), { recursive: true });
  for (const file of ["scope-guard.mjs", "project-paths.mjs"]) {
    fs.copyFileSync(path.join(repo, "pack/rules", file), path.join(project, ".agent-core/rules", file));
  }
  write("src/feature.js", "export const enabled = false;\n");
  write("tests/feature.test.mjs", 'import assert from "node:assert/strict"; import {enabled} from "../src/feature.js"; assert.equal(enabled,true);\n');
  write("package.json", JSON.stringify({ name: "bench", private: true, type: "module", scripts: { test: "node tests/feature.test.mjs" } }));
  write(".gitignore", ".agent-core/state/\n");
  run("git", ["init", "-q", "-b", "main"]);
  run("git", ["add", "."]);
  run("git", ["-c", "user.name=Benchmark", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline"]);
  run("git", ["switch", "-qc", "feat/example"]);
  if (args.includes("--trace")) env.GIT_TRACE2_EVENT = trace;
  const began = performance.now();
  assert.equal(work("start", "--classification", "SMALL").pr_bound, true);
  invoke("rules/scope-guard.mjs", "start", "--base", "main", "--intent", "Enable feature", "--allow", "src/feature.js");
  const req = ["--id", "REQ-001", "--description", "Enable the feature", "--acceptance", "The feature module exports enabled=true to its existing consumer."];
  if (compact) work("prepare-small", ...req, "--script", "test", "--agent", "implementer");
  else {
    work("requirement-add", ...req);
    work("check-require", "--script", "test");
    work("update", "--status", "IMPLEMENTING", "--agent", "implementer");
  }
  write("src/feature.js", "export const enabled = true;\n");
  assert.equal(invoke("rules/scope-guard.mjs", "check", ...flags).verdict, "PASS");
  assert.equal(work("check-run", "--script", "test").status, "PASS");
  work("requirement-verify", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "The Node test imports enabled and asserts true.");
  work("update", "--status", "REVIEWING", "--agent", "code-reviewer");
  assert.equal(invoke("runtime/code-review.mjs", "--provider", "codex", "--json").verdict, "READY TO OPEN PR");
  assert.equal(work("update", "--status", "DONE", "--final-validation", "PASS").status, "DONE");
  const elapsed_ms = Math.round(performance.now() - began);
  const git_starts = !env.GIT_TRACE2_EVENT ? null : fs.readFileSync(trace, "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).filter(event => event.event === "start").length;
  console.log(JSON.stringify({ compact, elapsed_ms, git_starts, calls: receipts.length,
    stdout_bytes: Buffer.byteLength(receipts.join("")), receipts: args.includes("--text") ? receipts : undefined }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
