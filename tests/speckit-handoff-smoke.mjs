#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-speckit-handoff-"));
const env = { ...process.env, WEB_KIT_DISABLE_CONTEXT_SUPERVISOR: "1", WEB_KIT_USER_HOME: path.join(project, "user-home") };
fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "speckit-handoff-fixture", type: "module", scripts: { test: "node --test acceptance.test.mjs" } }) + "\n");
fs.writeFileSync(path.join(project, "feature.mjs"), "export const output = 'expected';\n");
fs.writeFileSync(path.join(project, "acceptance.test.mjs"), "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {output} from './feature.mjs'; test('fixture behavior',()=>assert.equal(output,'expected'));\n");

function execute(file, args, options = {}) {
  return spawnSync(process.execPath, [file, ...args], { cwd: project, encoding: "utf8", env, timeout: 30000, windowsHide: true, ...options });
}
function passed(result) {
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}
passed(execute(path.join(repo, "scripts", "agent-kit.mjs"), ["install", project]));
const progress = path.join(project, ".agent-core", "bin", "work-progress.mjs");
const { specKitContext } = await import(pathToFileURL(path.join(project, ".agent-core", "bin", "speckit-handoff.mjs")).href);
const run = (...args) => JSON.parse(passed(execute(progress, [...args, "--project", project])).stdout);
const fail = (...args) => {
  const result = execute(progress, [...args, "--project", project]);
  assert.notEqual(result.status, 0, "Expected rejection: " + args.join(" "));
  return result.stderr;
};
const jobPath = id => path.join(project, ".agent-core", "state", "jobs", id + ".json");
const jobBytes = id => fs.readFileSync(jobPath(id), "utf8");
const job = id => JSON.parse(jobBytes(id));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const requirement = (id = "REQ-001") => ({ id, description: "Preserve the requested behavior", acceptance: "The observable output equals the expected value" });

function start(id, classification = "LARGE", extra = []) {
  run("start", "--task-id", id, "--classification", classification, "--local-only", ...extra);
}
function feature(id, name, { complete = false, requirements = [requirement()] } = {}) {
  const relative = "specs/" + name;
  const root = path.join(project, relative);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "spec.md"), "# Specification\n" + requirements.map(value => `${value.id}: ${value.description}\nAcceptance: ${value.acceptance}\n`).join("\n"));
  const manifest = { schema_version: 1, task_id: id, requirements, tasks: [] };
  if (complete) {
    fs.writeFileSync(path.join(root, "plan.md"), "# Technical plan\nPreserve the existing owner and verify the affected behavior.\n");
    fs.writeFileSync(path.join(root, "tasks.md"), "# Tasks\n- [ ] T001 Implement the requested behavior\n- [ ] T002 Exercise acceptance and regression checks\n");
    manifest.tasks = [{ id: "T001", requirements: [requirements[0].id] }, { id: "T002", requirements: requirements.map(item => item.id) }];
  }
  const manifestFile = path.join(root, "web-kit.json");
  writeJson(manifestFile, manifest);
  return { root, relative, manifest, manifestFile };
}
function attach(id, f) { return run("speckit-import", "--task-id", id, "--feature", f.relative); }
function approve(id) {
  run("update", "--task-id", id, "--status", "PLANNING", "--plan-bullets", "2", "--agent", "fixture-author");
  run("spec-validate", "--task-id", id, "--result", "APPROVED", "--validator", "fixture-spec-validator", "--evidence", "Fixture independently supplied specification decision");
  run("plan-validate", "--task-id", id, "--result", "APPROVED", "--validator", "fixture-plan-validator", "--evidence", "Fixture independently supplied plan decision");
}
function parallel(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [progress, ...args, "--project", project], { cwd: project, env, windowsHide: true });
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    child.on("error", reject);
    child.on("exit", status => resolve({ status, stdout, stderr }));
  });
}
after(() => fs.rmSync(project, { recursive: true, force: true }));

test("context is read-only, task-specific, and available before feature creation", () => {
  start("CONTEXT");
  const before = jobBytes("CONTEXT");
  const context = specKitContext(project, { taskId: "CONTEXT", feature: "specs/001-context" });
  assert.equal(context.feature_directory, "specs/001-context");
  assert.equal(context.paths.manifest, "specs/001-context/web-kit.json");
  assert.deepEqual(context.environment, { SPECIFY_FEATURE_DIRECTORY: path.join(project, "specs", "001-context"), SPECIFY_FEATURE_NO_PERSIST: "1" });
  assert.equal(fs.existsSync(path.join(project, "specs", "001-context")), false);
  assert.equal(fs.existsSync(path.join(project, ".specify", "feature.json")), false);
  assert.equal(jobBytes("CONTEXT"), before);
  assert.throws(() => specKitContext(project, { taskId: "missing", feature: "specs/absent" }), /does not exist/);
});

test("SMALL and ordinary MEDIUM retain native routing; explicit high-risk tasks can attach", () => {
  for (const classification of ["SMALL", "MEDIUM"]) {
    start(classification, classification);
    const before = jobBytes(classification);
    const f = feature(classification, classification.toLowerCase());
    assert.throws(() => specKitContext(project, { taskId: classification, feature: f.relative }), /LARGE\/high-risk/);
    assert.match(fail("speckit-import", "--task-id", classification, "--feature", f.relative), /LARGE\/high-risk/);
    assert.equal(jobBytes(classification), before);
  }
  start("HIGH-RISK", "SMALL", ["--high-risk"]);
  attach("HIGH-RISK", feature("HIGH-RISK", "high-risk"));
  assert.equal(job("HIGH-RISK").classification, "SMALL");
  assert.equal(job("HIGH-RISK").high_risk, true);
});

test("spec-first handoff imports once without Python and preserves approval when planning artifacts arrive", () => {
  start("ROUNDTRIP");
  const f = feature("ROUNDTRIP", "roundtrip");
  const initialRevision = job("ROUNDTRIP").revision;
  const imported = JSON.parse(passed(execute(progress, ["speckit-import", "--task-id", "ROUNDTRIP", "--feature", f.relative, "--project", project], { env: { ...env, PATH: "" } })).stdout);
  assert.deepEqual(imported.added_requirements, ["REQ-001"]);
  let state = job("ROUNDTRIP");
  assert.equal(state.revision, initialRevision + 1, "an import must be one job transaction");
  assert.equal(state.quality.spec.file, f.relative + "/spec.md");
  assert.equal(state.quality.spec.validator.status, "PENDING");
  assert.equal(state.plan.validator.status, "PENDING");
  assert.equal(state.quality.requirements[0].verification.status, "PENDING");
  assert.equal(state.quality.code_review.status, "PENDING");
  run("update", "--task-id", "ROUNDTRIP", "--status", "PLANNING", "--plan-bullets", "2");
  run("spec-validate", "--task-id", "ROUNDTRIP", "--result", "APPROVED", "--validator", "fixture-validator", "--evidence", "Fixture specification decision");
  assert.match(fail("plan-validate", "--task-id", "ROUNDTRIP", "--result", "APPROVED", "--validator", "fixture-plan-validator", "--evidence", "No plan artifacts yet"), /plan.md, tasks.md/);
  const approvedSpec = job("ROUNDTRIP").quality.spec.validator;
  const complete = feature("ROUNDTRIP", "roundtrip", { complete: true });
  const updated = attach("ROUNDTRIP", complete);
  assert.equal(updated.specification_approval_invalidated, false);
  assert.equal(updated.plan_approval_invalidated, true);
  state = job("ROUNDTRIP");
  assert.deepEqual(state.quality.spec.validator, approvedSpec, "generating tasks must not repeat independent specification review");
  run("plan-validate", "--task-id", "ROUNDTRIP", "--result", "APPROVED", "--validator", "fixture-plan-validator", "--evidence", "Fixture plan decision");
  run("update", "--task-id", "ROUNDTRIP", "--status", "IMPLEMENTING");
  assert.equal(job("ROUNDTRIP").status, "IMPLEMENTING");
});

test("repeated attachment and checkbox-only progress preserve evidence without certifying tests", () => {
  const f = { relative: "specs/roundtrip", root: path.join(project, "specs", "roundtrip") };
  const before = jobBytes("ROUNDTRIP");
  assert.equal(attach("ROUNDTRIP", f).changed, false);
  fs.writeFileSync(path.join(f.root, "tasks.md"), fs.readFileSync(path.join(f.root, "tasks.md"), "utf8").replaceAll("[ ]", "[x]"));
  assert.equal(attach("ROUNDTRIP", f).changed, false);
  assert.equal(jobBytes("ROUNDTRIP"), before);
  assert.equal(job("ROUNDTRIP").quality.requirements[0].verification.status, "PENDING");
  run("update", "--task-id", "ROUNDTRIP", "--status", "TESTING");
  assert.equal(job("ROUNDTRIP").plan.validator.status, "APPROVED");
  assert.match(fail("update", "--task-id", "ROUNDTRIP", "--status", "DONE", "--final-validation", "PASS"), /Quality gate blocked DONE/);
});

test("the task template records execution evidence without changing approved planning inputs", () => {
  const id = "EXECUTION-EVIDENCE";
  const template = fs.readFileSync(path.join(repo, "pack", "integrations", "spec-kit", "preset", "templates", "tasks-template.md"), "utf8");
  const tasks = template.replaceAll("[task-id]", id).replaceAll("[check-script]", "test")
    .replace("[feature title]", "Existing fixture behavior")
    .replace("[Coherent change and exact affected paths]", "Preserve the output in feature.mjs")
    .replace("[Meaningful verification and expected evidence]", "Execute acceptance.test.mjs and record its result")
    .replace("[Order constraints and genuinely independent work that can run in parallel.]", "T002 follows T001.");
  const example = tasks.match(/^node \.agent-core\/bin\/work-progress\.mjs check-run .+$/m)?.[0];
  assert.ok(example, "The shipped template must direct results into Web Kit's executed-check records");
  const [executable, helper, ...checkArgs] = example.split(/\s+/);
  assert.equal(executable, "node");

  start(id);
  const f = feature(id, "execution-evidence", { complete: true });
  const taskFile = path.join(f.root, "tasks.md");
  fs.writeFileSync(taskFile, tasks);
  attach(id, f);
  approve(id);
  run("update", "--task-id", id, "--status", "IMPLEMENTING");
  const approved = job(id);

  // Execute the example authored into the actual template, including its real
  // npm subprocess. Evidence belongs to this job, not to the task-plan prose.
  const checked = JSON.parse(passed(execute(path.join(project, helper), checkArgs)).stdout);
  assert.equal(checked.status, "PASS");
  assert.equal(checked.exit_code, 0);
  assert.match(checked.output_tail, /node --test acceptance\.test\.mjs/);
  assert.equal(job(id).quality.requirements[0].verification.status, "PENDING");
  run("requirement-verify", "--task-id", id, "--id", "REQ-001", "--result", "PASS", "--check-script", "test",
    "--evidence", "T002: the executed acceptance.test.mjs assertion verifies feature.mjs output");
  assert.equal(fs.readFileSync(taskFile, "utf8"), tasks, "Recording results must not rewrite the approved task document");
  const completed = tasks.replaceAll("[ ]", "[x]");
  fs.writeFileSync(taskFile, completed);
  run("update", "--task-id", id, "--status", "TESTING");
  const state = job(id);
  assert.equal(state.status, "TESTING");
  assert.deepEqual(state.plan.validator, approved.plan.validator);
  assert.deepEqual(state.quality.spec.validator, approved.quality.spec.validator);
  assert.equal(state.quality.checks.length, 1);
  assert.equal(state.quality.checks[0].status, "PASS");
  assert.equal(state.quality.requirements[0].verification.check_script, "test");
  assert.equal(state.quality.code_review.status, "PENDING");
  assert.ok(state.evidence.items.some(item => item.kind === "executed-check" && item.value === "test: PASS"));
  assert.equal(attach(id, f).changed, false);

  // Execution recording must not weaken the digest for instructions or order.
  const before = jobBytes(id);
  for (const changed of [
    completed.replace("Preserve the output in feature.mjs", "Replace feature.mjs with a different behavior"),
    completed.replace("T002 follows T001.", "T001 follows T002."),
  ]) {
    fs.writeFileSync(taskFile, changed);
    assert.match(fail("update", "--task-id", id, "--status", "REVIEWING"), /planning artifacts changed/);
    assert.equal(jobBytes(id), before);
  }
  fs.writeFileSync(taskFile, completed);
});

test("same-path plan and task edits invalidate approval and require explicit planning reattachment", () => {
  const f = { relative: "specs/roundtrip", root: path.join(project, "specs", "roundtrip") };
  const before = jobBytes("ROUNDTRIP");
  fs.appendFileSync(path.join(f.root, "plan.md"), "New ownership boundary requires review.\n");
  assert.match(fail("plan-validate", "--task-id", "ROUNDTRIP", "--result", "APPROVED", "--validator", "fixture-plan-validator", "--evidence", "Must inspect changed plan"), /planning artifacts changed/);
  assert.match(fail("update", "--task-id", "ROUNDTRIP", "--status", "IMPLEMENTING"), /planning artifacts changed/);
  assert.match(fail("speckit-import", "--task-id", "ROUNDTRIP", "--feature", f.relative), /Return this task to PLANNING/);
  assert.equal(jobBytes("ROUNDTRIP"), before);
  const report = run("report", "--task-id", "ROUNDTRIP");
  assert.ok(JSON.stringify(report).includes("planning artifacts changed"));
  run("update", "--task-id", "ROUNDTRIP", "--status", "PLANNING");
  const update = attach("ROUNDTRIP", f);
  assert.equal(update.specification_approval_invalidated, false);
  assert.equal(job("ROUNDTRIP").quality.spec.validator.status, "APPROVED");
  assert.equal(job("ROUNDTRIP").plan.validator.status, "PENDING");
  run("plan-validate", "--task-id", "ROUNDTRIP", "--result", "APPROVED", "--validator", "fixture-plan-validator", "--evidence", "Changed plan fixture decision");
  fs.appendFileSync(path.join(f.root, "tasks.md"), "\nExpanded task instructions.\n");
  assert.match(fail("update", "--task-id", "ROUNDTRIP", "--status", "IMPLEMENTING"), /planning artifacts changed/);
  attach("ROUNDTRIP", f);
  assert.equal(job("ROUNDTRIP").plan.validator.status, "PENDING");
});

test("requirement amendments preserve IDs and invalidate approval and real prior verification", () => {
  start("AMEND");
  const f = feature("AMEND", "amend", { complete: true });
  attach("AMEND", f);
  approve("AMEND");
  run("update", "--task-id", "AMEND", "--status", "IMPLEMENTING");
  const checked = run("check-run", "--task-id", "AMEND", "--script", "test");
  assert.equal(checked.status, "PASS");
  run("requirement-verify", "--task-id", "AMEND", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "Executed fixture output assertion passed");
  assert.equal(job("AMEND").quality.requirements[0].verification.status, "PASS");
  run("update", "--task-id", "AMEND", "--status", "PLANNING");
  const previousAcceptance = f.manifest.requirements[0].acceptance;
  f.manifest.requirements[0].acceptance = "The output and the new error condition both match the contract";
  writeJson(f.manifestFile, f.manifest);
  const result = attach("AMEND", f);
  assert.deepEqual(result.revised_requirements, ["REQ-001"]);
  const state = job("AMEND");
  assert.equal(state.quality.requirements.length, 1);
  assert.equal(state.quality.requirements[0].id, "REQ-001");
  assert.equal(state.quality.requirements[0].amendment.previous.acceptance, previousAcceptance);
  assert.equal(state.quality.requirements[0].acceptance, f.manifest.requirements[0].acceptance);
  assert.equal(state.quality.requirements[0].verification.status, "PENDING");
  assert.equal(state.quality.spec.validator.status, "PENDING");
  assert.equal(state.plan.validator.status, "PENDING");
  assert.equal(state.quality.code_review.status, "PENDING");
  assert.equal(state.quality.checks.length, 1, "historic executed check evidence must remain available");
  const before = jobBytes("AMEND");
  assert.match(fail("requirement-revise", "--task-id", "AMEND", "--id", "REQ-001", "--description", "Changed", "--acceptance", "Changed"), /evidence/);
  assert.equal(jobBytes("AMEND"), before);
  assert.equal(attach("AMEND", f).changed, false);
});

test("manifest validation rejects the whole import before state changes", () => {
  start("VALIDATE");
  const f = feature("VALIDATE", "validate", { complete: true });
  const before = jobBytes("VALIDATE");
  const invalid = [
    { ...f.manifest, task_id: "different" },
    { ...f.manifest, certification: "PASS" },
    { ...f.manifest, requirements: [requirement(), { ...requirement("REQ-002"), acceptance: "a".repeat(1001) }] },
    { ...f.manifest, requirements: [requirement(), requirement()] },
    { ...f.manifest, tasks: [] },
    { ...f.manifest, tasks: [{ id: "T001", requirements: ["REQ-999"] }, f.manifest.tasks[1]] },
    { ...f.manifest, tasks: [f.manifest.tasks[0], f.manifest.tasks[0]] },
  ];
  fs.appendFileSync(path.join(f.root, "spec.md"), "REQ-002: A second criterion.\n");
  for (const manifest of invalid) {
    writeJson(f.manifestFile, manifest);
    fail("speckit-import", "--task-id", "VALIDATE", "--feature", f.relative);
    assert.equal(jobBytes("VALIDATE"), before);
  }
  writeJson(f.manifestFile, f.manifest);
  fs.writeFileSync(path.join(f.root, "spec.md"), "REQ-0010 refers to a different requirement ID.\n");
  assert.match(fail("speckit-import", "--task-id", "VALIDATE", "--feature", f.relative), /exact token/);
  assert.equal(jobBytes("VALIDATE"), before);
});

test("every checkbox task outside fenced examples needs a strict ID before any import writes", () => {
  start("TASK-ROWS");
  const f = feature("TASK-ROWS", "task-rows", { complete: true });
  f.manifest.tasks = [f.manifest.tasks[0]];
  writeJson(f.manifestFile, f.manifest);
  const before = jobBytes("TASK-ROWS");
  const valid = "# Tasks\n- [ ] T001 Implement the requested behavior\n";
  for (const invalid of [
    "- [ ] T002oops Run schema migration",
    "- [ ] Deploy the feature without an ID",
    "- [ ]",
    "- [x] T02 Run regression checks",
    "- [X] T002. Run regression checks",
    "+ [ ]T002 Missing whitespace after the checkbox",
    "1. [ ] T002oops Run schema migration",
  ]) {
    fs.writeFileSync(path.join(f.root, "tasks.md"), valid + invalid + "\n");
    assert.match(fail("speckit-import", "--task-id", "TASK-ROWS", "--feature", f.relative), /task ID/);
    assert.equal(jobBytes("TASK-ROWS"), before, "an unrecognized task must reject the whole handoff");
  }
  fs.writeFileSync(path.join(f.root, "tasks.md"), valid
    + "\n```markdown\n- [ ] T002oops is only a fenced example\n- [ ] An example without an ID\n```\n"
    + "\n~~~markdown\n- [ ] Another fenced example\n~~~\n");
  attach("TASK-ROWS", f);
  assert.deepEqual(job("TASK-ROWS").spec_kit.tasks.map(item => item.id), ["T001"]);
});

test("existing unrelated requirements survive and imported requirements cannot disappear", () => {
  start("PRESERVE");
  const f = feature("PRESERVE", "preserve");
  fs.appendFileSync(path.join(f.root, "spec.md"), "REQ-099: Preserve an existing separately registered criterion.\n");
  run("spec-set", "--task-id", "PRESERVE", "--file", f.relative + "/spec.md");
  run("requirement-add", "--task-id", "PRESERVE", "--id", "REQ-099", "--description", "Existing criterion", "--acceptance", "Existing observable behavior remains correct");
  attach("PRESERVE", f);
  assert.deepEqual(job("PRESERVE").quality.requirements.map(item => item.id).sort(), ["REQ-001", "REQ-099"]);
  f.manifest.requirements = [requirement("REQ-099")];
  writeJson(f.manifestFile, f.manifest);
  const before = jobBytes("PRESERVE");
  assert.match(fail("speckit-import", "--task-id", "PRESERVE", "--feature", f.relative), /removed or renamed/);
  assert.equal(jobBytes("PRESERVE"), before);
});

test("option-shaped text is imported as data and cannot change command selection", () => {
  start("TEXT");
  const entry = { id: "REQ-001", description: "--acceptance", acceptance: "--help" };
  const f = feature("TEXT", "text", { requirements: [entry] });
  attach("TEXT", f);
  assert.equal(job("TEXT").quality.requirements[0].description, "--acceptance");
  assert.equal(job("TEXT").quality.requirements[0].acceptance, "--help");
});

test("ordinary spec-set cannot detach the canonical spec from the reviewed plan", () => {
  start("CANONICAL");
  const f = feature("CANONICAL", "canonical", { complete: true });
  attach("CANONICAL", f);
  approve("CANONICAL");
  fs.writeFileSync(path.join(project, "different-spec.md"), "# Different specification\nREQ-001: An unrelated replacement requirement.\n");
  const before = jobBytes("CANONICAL");
  assert.match(fail("spec-set", "--task-id", "CANONICAL", "--file", "different-spec.md"), /canonical spec.md/);
  assert.equal(jobBytes("CANONICAL"), before);
  // An old or manually damaged record must also fail at the validation and
  // implementation boundaries, independently of the early spec-set rejection.
  const damaged = job("CANONICAL");
  damaged.quality.spec.file = "different-spec.md";
  writeJson(jobPath("CANONICAL"), damaged);
  assert.match(fail("spec-validate", "--task-id", "CANONICAL", "--result", "APPROVED", "--validator", "fixture-validator", "--evidence", "Alternate document must be rejected"), /canonical spec.md/);
  assert.match(fail("plan-validate", "--task-id", "CANONICAL", "--result", "APPROVED", "--validator", "fixture-validator", "--evidence", "Alternate document must be rejected"), /canonical spec.md/);
  assert.match(fail("update", "--task-id", "CANONICAL", "--status", "IMPLEMENTING"), /specification|canonical spec.md/);
  attach("CANONICAL", f);
  assert.equal(job("CANONICAL").quality.spec.file, f.relative + "/spec.md");
  assert.equal(job("CANONICAL").quality.spec.validator.status, "PENDING");
  assert.equal(job("CANONICAL").plan.validator.status, "PENDING");
});

test("unsafe paths and symlinked artifacts are rejected before task mutation", t => {
  start("PATHS");
  const f = feature("PATHS", "paths");
  const before = jobBytes("PATHS");
  for (const value of ["../outside", "specs/../outside", "/tmp/outside", "specs/a/b", "specs\\paths", "specs/.", "specs/..", "C:/outside"]) {
    assert.throws(() => specKitContext(project, { taskId: "PATHS", feature: value }), /project-relative/);
  }
  assert.match(fail("speckit-import", "--task-id", "PATHS", "--feature", f.relative, "--feature", f.relative), /repeated/);
  assert.match(fail("speckit-import", "--task-id", "PATHS", "--feature", f.relative, "--approve"), /Unknown/);
  const original = fs.readFileSync(path.join(f.root, "spec.md"));
  const target = path.join(project, "linked-spec.md");
  fs.writeFileSync(target, original);
  fs.unlinkSync(path.join(f.root, "spec.md"));
  try { fs.symlinkSync(target, path.join(f.root, "spec.md")); }
  catch (error) {
    fs.writeFileSync(path.join(f.root, "spec.md"), original);
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) { t.diagnostic("File-symlink subcase unavailable: " + error.code); return; }
    throw error;
  }
  assert.match(fail("speckit-import", "--task-id", "PATHS", "--feature", f.relative), /symlinks/);
  assert.equal(jobBytes("PATHS"), before);
  fs.unlinkSync(path.join(f.root, "spec.md"));
  fs.writeFileSync(path.join(f.root, "spec.md"), original);
});

test("concurrent tasks keep explicit independent feature context and a shared task import cannot double-write", async () => {
  const cases = ["PARALLEL-A", "PARALLEL-B"].map(id => {
    start(id);
    return { id, feature: feature(id, id.toLowerCase()) };
  });
  const results = await Promise.all(cases.map(({ id, feature: f }) => parallel("speckit-import", "--task-id", id, "--feature", f.relative)));
  results.forEach(passed);
  for (const { id, feature: f } of cases) assert.equal(job(id).spec_kit.feature_directory, f.relative);
  assert.equal(fs.existsSync(path.join(project, ".specify", "feature.json")), false);
  start("RACE");
  const f = feature("RACE", "race");
  const revision = job("RACE").revision;
  const racing = await Promise.all([0, 1].map(() => parallel("speckit-import", "--task-id", "RACE", "--feature", f.relative)));
  assert.ok(racing.some(result => result.status === 0));
  for (const result of racing) if (result.status !== 0) assert.match(result.stderr, /Concurrent job update/);
  assert.equal(job("RACE").revision, revision + 1);
  assert.equal(job("RACE").quality.requirements.length, 1);
});
