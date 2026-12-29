#!/usr/bin/env node
// Offline stacked review benchmark. Pass --before PATH to a checkout at
// 84640a7 and --output-dir DIR to retain one JSON string per message.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repo = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: {
  before: { type: "string", default: path.resolve(repo, "../before-stack") },
  arm: { type: "string", default: "both" },
  count: { type: "string", default: "6" },
  "output-dir": { type: "string" },
  schedule: { type: "boolean", default: false },
} });
const count = Number(values.count);
assert(["before", "after", "both"].includes(values.arm));
assert(Number.isInteger(count) && count >= 1 && count <= 6);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-stack-"));
const output = path.resolve(values["output-dir"] || temp);
const fixture = path.join(repo, "tests/fixtures/stack-review-provider.mjs");
const write = (base, file, text) => fs.writeFileSync(path.join(base, file), text);

function benchmark(arm) {
  const kit = arm === "before" ? path.resolve(values.before) : repo;
  const incremental = arm === "after";
  const capture = path.join(output, arm);
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(capture);
  const root = path.join(temp, arm + "-work");
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(GIT_|CODEX_|WEB_KIT_|NPM_CONFIG_|NODE_OPTIONS)/i.test(key)));
  Object.assign(env, {
    CODEX_HOME: home, WEB_KIT_CODE_REVIEW_CODEX_BIN: fixture, WEB_KIT_STACK_CAPTURE: capture,
    GIT_CONFIG_GLOBAL: path.join(root, "empty.gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
    npm_config_offline: "true", npm_config_update_notifier: "false", npm_config_cache: path.join(root, "npm"),
  });
  function run(cwd, command, args, status = 0) {
    const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, status, `${args.join(" ")}\n${result.stderr}\n${result.stdout}`);
    return result.stdout;
  }
  const git = (cwd, ...args) => run(cwd, "git", args).trim();
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Benchmark");
  git(root, "config", "user.email", "benchmark@example.invalid");
  write(root, ".gitignore", ".agent-core/state/\n");
  for (const dir of ["src", "tests", ".agent-core/rules"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ["scope-guard.mjs", "project-paths.mjs"]) {
    fs.copyFileSync(path.join(kit, "pack/rules", file), path.join(root, ".agent-core/rules", file));
  }
  const scripts = {};
  for (let i = 1; i <= count; i++) for (const side of ["min", "max"]) {
    const name = `${side}-${i}`;
    const [input, expected] = side === "min" ? [-5, 0] : [15, 10];
    scripts[name] = `node tests/${name}.mjs`;
    write(root, `src/${name}.mjs`, "export const limit = () => 0;\n");
    write(root, `tests/${name}.mjs`, `import assert from "node:assert/strict";
import { limit } from "../src/${name}.mjs";
assert.equal(limit(5), 5);
assert.equal(limit(${input}), ${expected});
`);
  }
  write(root, "package.json", JSON.stringify({ name: "stack-review", private: true, scripts }));
  git(root, "add", ".gitignore", "src", "tests", ".agent-core/rules", "package.json");
  git(root, "commit", "-qm", "Baseline");
  const rows = [], manifest = [];
  let selection_ms = 0;
  function schedule() {
    write(root, "stack.json", JSON.stringify(manifest));
    const start = performance.now();
    const text = run(root, process.execPath, [path.join(kit, "pack/runtime/review-stack.mjs"), "--file", path.join(root, "stack.json")]);
    const ms = Math.round(performance.now() - start);
    const normalized = text.replaceAll(temp, "<stack>").replaceAll(kit, "<kit>");
    fs.appendFileSync(path.join(capture, "scheduler.jsonl"), JSON.stringify(normalized) + "\n");
    return { ...JSON.parse(text), ms };
  }
  for (let i = 1; i <= count; i++) {
    const branch = `stack-${i}`, base = i === 1 ? "main" : `stack-${i - 1}`;
    const project = path.join(temp, arm + "-project-" + i);
    git(root, "worktree", "add", "-qb", branch, project, base);
    assert.equal(git(project, "rev-parse", "HEAD"), git(project, "rev-parse", base));
    const task = `PR-${i}`, min = `min-${i}`, max = `max-${i}`;
    const file = name => `src/${name}.mjs`;
    const job = () => JSON.parse(fs.readFileSync(path.join(project, ".agent-core/state/jobs", task + ".json"), "utf8"));
    function invoke(module, args, status) {
      const text = run(project, process.execPath, [path.join(kit, "pack", module + ".mjs"),
        ...args, "--task-id", task, "--project", project], status);
      fs.appendFileSync(path.join(capture, "cli.jsonl"), JSON.stringify(text.replaceAll(project, "<project>")) + "\n");
      return JSON.parse(text);
    }
    const work = (...args) => invoke("runtime/work-progress", [...args, "--compact"]);
    const review = (status, ...args) => invoke("runtime/code-review",
      ["--provider", "codex", "--json", ...(incremental ? ["--incremental"] : []), ...args], status);
    const check = script => assert.equal(work("check-run", "--script", script).status, "PASS");
    const begin = performance.now(), previous = selection_ms;
    work("start", "--classification", "SMALL", "--pr-bound");
    invoke("rules/scope-guard", ["start", "--base", base, "--intent", "Constrain values to 0 through 10",
      "--allow", file(min), "--allow", file(max)]);
    work("prepare-small", "--id", "REQ-001", "--description", "Limit numeric inputs",
      "--acceptance", "Retain interior values and clamp both endpoints.", "--script", min, "--agent", "implementer");
    work("check-require", "--script", max);
    for (const name of [min, max]) write(project, file(name), "export const limit = x => x;\n");
    git(project, "commit", "-qam", "Implement range limits");
    work("update", "--status", "REVIEWING", "--agent", "code-reviewer");
    manifest.push({ id: i, project, task_id: task, branch, base });
    if (incremental && values.schedule) {
      const selection = schedule();
      selection_ms += selection.ms;
      assert.equal(selection.action, "REVIEW");
      assert.equal(selection.next.id, i);
      assert.equal(selection.verified, i - 1);
    }
    const initial = review(4);
    assert.equal(initial.verdict, "NOT READY", JSON.stringify(initial));
    assert.deepEqual(job().quality.known_findings.map(f => f.id).sort(), ["LIMIT-MAX", "LIMIT-MIN"]);
    for (const [id, script, expression] of [["LIMIT-MIN", min, "Math.max(0, x)"], ["LIMIT-MAX", max, "Math.min(10, x)"]]) {
      write(project, file(script), `export const limit = x => ${expression};\n`);
      git(project, "commit", "-qam", "Fix " + id);
      if (incremental) {
        const focused = review(4, "--finding", id, "--check-script", script, "--evidence", `Added ${expression} and checked interior and boundary values.`);
        assert.equal(focused.check_status, "PASS", JSON.stringify(focused));
        assert.equal(focused.finding_id, id);
        assert.equal(focused.action, script === min ? "FIX" : "REVIEW_FIXES");
      } else {
        check(script);
        if (script === min) assert.equal(review(4).verdict, "NOT READY");
      }
    }
    check(min);
    work("requirement-verify", "--id", "REQ-001", "--result", "PASS", "--check-script", max,
      "--evidence", "Both range scripts assert the interior and respective out-of-range input.");
    // This comparison explicitly requests whole-PR approval, separately
    // from an ordinary scoped fix review.
    const final = incremental ? invoke("runtime/code-review", ["--provider", "codex", "--json", "--reuse-current"], 0) : review(0);
    assert.equal(final.verdict, "READY TO OPEN PR");
    assert.equal(work("update", "--status", "DONE", "--final-validation", "PASS").status, "DONE");
    const elapsed_ms = Math.round(performance.now() - begin) - (selection_ms - previous);
    const { quality } = job();
    assert.equal(quality.known_findings.length, 0);
    assert.deepEqual(quality.checks.map(c => c.script), [min, max, min]);
    assert(quality.checks.every(c => c.status === "PASS"));
    assert.equal(git(project, "merge-base", base, branch), git(project, "rev-parse", base));
    assert.deepEqual(git(project, "diff", "--name-only", base, branch).split("\n"), [file(max), file(min)]);
    rows.push({ branch, base, elapsed_ms, checks: quality.checks.length, verdict: final.verdict });
    console.error(`${arm} ${branch} completed in ${elapsed_ms} ms`);
  }
  // Keep stack-wide verification distinct from per-PR timing and receipts.
  let stack_validation_ms;
  if (incremental) {
    const validation = schedule();
    stack_validation_ms = validation.ms;
    assert.equal(validation.action, "COMPLETE");
    assert.equal(validation.verified, count);
  }
  const messages = name => fs.readFileSync(path.join(capture, name + ".jsonl"), "utf8").trim().split("\n").length;
  const reviews = messages("reviewer-input");
  assert.equal(reviews, messages("reviewer-output"));
  assert.equal(reviews, count * (incremental ? 2 : 3));
  return { arm, selection_ms, stack_validation_ms, elapsed_ms: rows.reduce((t, r) => t + r.elapsed_ms, 0), reviews, cli_calls: messages("cli"),
    checks: rows.reduce((n, r) => n + r.checks, 0), rows };
}

try {
  const arms = values.arm === "both" ? ["before", "after"] : [values.arm];
  console.log(JSON.stringify(arms.map(benchmark), null, 2));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
