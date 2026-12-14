#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setupSpecKit, getSpecKitStatus, parseSpecKitArguments, SPEC_KIT_VERSION, SPEC_KIT_STATE, PRESET_MARKER } from "../pack/runtime/speckit.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = path.join(repo, "pack/runtime/speckit.mjs");
const progress = path.join(repo, "pack/runtime/work-progress.mjs");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-speckit-setup-tests-"));
const commands = ["constitution", "specify", "clarify", "plan", "tasks", "analyze", "checklist", "implement", "converge"];
const cliArgs = process.argv.slice(2);
assert.ok(cliArgs.length === 0 || cliArgs.length === 2 && cliArgs[0] === "--specify" && path.isAbsolute(cliArgs[1]), "Use --specify /absolute/path/to/a/reviewed/Spec-Kit-1.5.0-CLI");
const specify = cliArgs[1];
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

const hash = value => crypto.createHash("sha256").update(value).digest("hex");
function write(root, relative, value, mode) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "object" && !Buffer.isBuffer(value) ? JSON.stringify(value, null, 2) + "\n" : value);
  if (mode) fs.chmodSync(file, mode);
}
const read = (root, relative) => fs.readFileSync(path.join(root, relative), "utf8");
function fixture(name, { git = false, local = false } = {}) {
  const project = path.join(temp, name);
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(project, ".agent-core"));
  write(project, ".agent-kit.json", { kit: "web-dev-agent-kit", version: "1.8.0", project_owned: "preserve me" });
  if (git) run("git", ["init", "-q"], project);
  if (local) write(project, ".agent-core/instructions/.local-scope.json", { schema_version: 1, instruction_scope: "local" });
  return project;
}
function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, ...env }, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  return result;
}
function tree(root) {
  const result = {};
  function walk(directory, prefix = "") {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) result[relative] = ["link", fs.readlinkSync(filename)];
      else if (entry.isDirectory()) { result[relative + "/"] = "directory"; walk(filename, relative); }
      else result[relative] = [fs.statSync(filename).mode & 0o777, fs.readFileSync(filename).toString("base64")];
    }
  }
  walk(root);
  return result;
}

// A small fake generator is only injected through the exported API. Production
// CLI has no executable override or environment flag that can spoof an install.
function generateFixture(stage, { integration, presetDirectory }) {
  const prefix = integration === "codex" ? ".agents" : ".claude";
  for (const command of commands) write(stage, `${prefix}/skills/speckit-${command}/SKILL.md`, `${PRESET_MARKER}\n${command}\n`);
  write(stage, ".specify/integration.json", { version: SPEC_KIT_VERSION, integration, default_integration: integration,
    installed_integrations: [integration], integration_settings: { [integration]: { script: "py", raw_options: "--events false", parsed_options: { events: "false" } } } });
  write(stage, ".specify/init-options.json", { integration, speckit_version: SPEC_KIT_VERSION, script: "py" });
  write(stage, ".specify/presets/.registry", { schema_version: "1.0", presets: { "web-kit": { version: "1.0.0", enabled: true } } });
  fs.cpSync(presetDirectory, path.join(stage, ".specify/presets/web-kit"), { recursive: true });
  write(stage, `.specify/integrations/${integration}.manifest.json`, { integration, version: SPEC_KIT_VERSION,
    files: Object.fromEntries(commands.map(command => [`${prefix}/skills/speckit-${command}/SKILL.md`, "0".repeat(64)])) });
  write(stage, ".specify/integrations/speckit.manifest.json", { version: SPEC_KIT_VERSION, files: {} });
  write(stage, ".specify/memory/constitution.md", `${PRESET_MARKER}\n# Project policy\n`);
  write(stage, ".specify/memory/.constitution-template.json", { source: "web-kit v1.0.0" });
  write(stage, ".specify/templates/spec-template.md", "# Feature\n");
  write(stage, ".specify/scripts/python/common.py", "# fixture only\n", 0o755);
  write(stage, ".specify/.gitignore", "feature.json\n");
  write(stage, ".specify/workflows/workflow-registry.json", { workflows: { speckit: {} } });
  write(stage, ".specify/workflows/speckit/workflow.yml", "# Stock orchestration must not be installed\n");
}

const setup = (project, options = {}, generate = generateFixture) => setupSpecKit(project, options, { generate });

test("disabled status is read-only and needs neither uv nor Python", () => {
  const project = fixture("disabled");
  const before = tree(project);
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = "";
    const status = getSpecKitStatus(project);
    assert.equal(status.status, "disabled");
    assert.equal(status.enabled, false);
    assert.equal(status.uv_available, false);
  } finally { process.env.PATH = savedPath; }
  assert.deepEqual(tree(project), before);
});

test("staged setup preserves project instructions, native settings, authored policy and application files", async () => {
  const project = fixture("preserve", { git: true });
  const preserve = ["AGENTS.md", "CLAUDE.md", ".codex/config.toml", ".claude/settings.json", ".agent-kit.json",
    ".specify/memory/constitution.md", ".specify/memory/.constitution-template.json", ".specify/templates/overrides/spec-template.md", "specs/001-existing/spec.md", ".specify/feature.json"];
  for (const relative of preserve.filter(relative => relative !== ".agent-kit.json")) write(project, relative, `project-owned ${relative}\n`);
  run("git", ["add", "AGENTS.md", ".specify/memory/constitution.md"], project);
  const index = fs.readFileSync(path.join(project, ".git/index"));
  const before = new Map(preserve.map(relative => [relative, read(project, relative)]));
  const status = await setup(project);
  assert.equal(status.status, "ready");
  assert.equal(status.changed, true);
  for (const [relative, content] of before) assert.equal(read(project, relative), content, relative);
  assert.deepEqual(fs.readFileSync(path.join(project, ".git/index")), index, "setup must not stage application files");
  assert.equal(fs.existsSync(path.join(project, ".specify/workflows")), false, "the stock runner is outside this integration");
  const upstreamManifest = JSON.parse(read(project, ".specify/integrations/codex.manifest.json"));
  for (const [relative, digest] of Object.entries(upstreamManifest.files)) assert.equal(digest, hash(read(project, relative)), "record final preset bytes, never stock hashes");
  assert.ok(!read(project, SPEC_KIT_STATE).includes(project), "portable state must not contain the machine path");
});

test("repeated setup is a byte-preserving no-op and authored constitution edits remain valid", async () => {
  const project = fixture("repeat");
  await setup(project, { integration: "claude" });
  write(project, ".specify/memory/constitution.md", "# Authored after initialization\n");
  const before = tree(project);
  const status = await setup(project, {}, () => { throw new Error("generator must not run for an unchanged install"); });
  assert.equal(status.integration, "claude");
  assert.equal(status.changed, false);
  assert.equal(status.status, "ready");
  assert.deepEqual(tree(project), before);
});

test("the Python script variant accepts upstream Windows PowerShell wrappers", async () => {
  const project = fixture("windows-script-layout");
  const result = await setup(project, {}, (stage, options) => {
    generateFixture(stage, options);
    write(stage, ".specify/scripts/powershell/common.ps1", "# Windows fixture wrapper\n");
    write(stage, ".specify/scripts/powershell/setup-plan.ps1", "# Windows fixture wrapper\n");
  });
  assert.equal(result.status, "ready");
  assert.equal(read(project, ".specify/scripts/powershell/setup-plan.ps1"), "# Windows fixture wrapper\n");
});

test("existing unmanaged collisions fail before copying any staged file", async () => {
  const project = fixture("collision");
  write(project, ".specify/templates/spec-template.md", "# Existing team template\n");
  const before = tree(project);
  await assert.rejects(setup(project), /conflicts with an existing or modified file/);
  assert.deepEqual(tree(project), before);
});

test("managed edits are preserved and cannot be rebaselined by running setup", async () => {
  const project = fixture("managed-edit");
  await setup(project);
  write(project, ".agents/skills/speckit-implement/SKILL.md", "# User-edited instruction\n");
  const before = tree(project);
  assert.equal(getSpecKitStatus(project).status, "needs-attention");
  await assert.rejects(setup(project), /Modified Spec Kit managed files were preserved/);
  assert.deepEqual(tree(project), before);
});

test("symbolic link collisions cannot modify their external targets", async t => {
  const project = fixture("linked");
  const external = path.join(temp, "external");
  fs.mkdirSync(external);
  write(external, "owned.md", "keep\n");
  try { fs.symlinkSync(external, path.join(project, ".specify"), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (["EPERM", "EACCES"].includes(error.code)) { t.skip("OS does not permit creating links for this check"); return; } throw error; }
  const before = tree(project), outside = tree(external);
  await assert.rejects(setup(project), /linked Spec Kit path/);
  assert.deepEqual(tree(project), before);
  assert.deepEqual(tree(external), outside);
});

test("partial preset application, wrong version, native events, and generation failures never enable setup", async () => {
  const failures = [
    ["missing-preset", stage => write(stage, ".agents/skills/speckit-implement/SKILL.md", "stock implementation\n"), /override for implement/],
    ["wrong-version", stage => { const file = ".specify/integration.json"; const data = JSON.parse(read(stage, file)); data.version = "9.9.9"; write(stage, file, data); }, /pinned planning configuration/],
    ["native-events", stage => write(stage, ".codex/config.toml", "[hooks]\n"), /Unexpected generated path/],
    ["generator-failed", () => { throw new Error("upstream failure"); }, /upstream failure/],
  ];
  for (const [name, mutate, expected] of failures) {
    const project = fixture(name);
    const before = tree(project);
    await assert.rejects(setup(project, {}, (stage, options) => { generateFixture(stage, options); mutate(stage); }), expected);
    assert.deepEqual(tree(project), before, name);
  }
});

test("an I/O failure during commit rolls back earlier copied files and new directories", async () => {
  const project = fixture("io-failure");
  write(project, "AGENTS.md", "team instructions\n");
  const before = tree(project);
  const originalRename = fs.renameSync;
  let failed = false;
  fs.renameSync = function (source, target) {
    if (!failed && target === path.join(project, ".specify/templates/spec-template.md")) {
      failed = true;
      const error = new Error("simulated write failure"); error.code = "EIO"; throw error;
    }
    return originalRename.apply(this, arguments);
  };
  try { await assert.rejects(setup(project), /simulated write failure/); }
  finally { fs.renameSync = originalRename; }
  assert.equal(failed, true, "the failure must occur after earlier files were copied");
  assert.deepEqual(tree(project), before);
});

test("local mode hides only generated artifacts and preserves tracked project policy", async () => {
  const project = fixture("local", { git: true, local: true });
  write(project, ".specify/memory/constitution.md", "# Shared team policy\n");
  write(project, "specs/001-feature/spec.md", "# Project feature data\n");
  run("git", ["add", ".specify/memory/constitution.md"], project);
  const result = await setup(project);
  assert.equal(result.status, "ready");
  assert.equal(result.instruction_scope, "local");
  const state = JSON.parse(read(project, SPEC_KIT_STATE));
  for (const relative of [...Object.keys(state.files), ...state.seeded_files, SPEC_KIT_STATE]) run("git", ["check-ignore", "-q", "--", relative], project);
  run("git", ["add", "."], project);
  const tracked = run("git", ["ls-files"], project).stdout.trim().split("\n");
  assert.ok(tracked.includes("specs/001-feature/spec.md"));
  assert.ok(tracked.includes(".specify/memory/constitution.md"));
  assert.ok(!tracked.includes(SPEC_KIT_STATE));
  assert.ok(!tracked.some(relative => relative.startsWith(".agents/skills/speckit-")));
  assert.equal(read(project, ".specify/memory/constitution.md"), "# Shared team policy\n");
});

test("normal staging during setup cannot capture private bytes in either regular or nested linked checkouts", async () => {
  const regular = fixture("concurrent-stage", { git: true, local: true });
  const primary = fixture("linked-primary", { git: true });
  write(primary, "seed.txt", "worktree seed\n");
  run("git", ["add", "seed.txt"], primary);
  run("git", ["-c", "user.name=Spec Kit test", "-c", "user.email=spec-kit@example.invalid", "commit", "-qm", "Fixture"], primary);
  const linked = path.join(temp, "linked-checkout");
  run("git", ["worktree", "add", "--quiet", "--detach", linked, "HEAD"], primary);
  fs.mkdirSync(path.join(linked, "apps"));
  const nested = fixture("linked-checkout/apps/client", { local: true });
  for (const project of [regular, nested]) {
    write(project, ".agent-core/instructions/.gitignore", "*\n");
    write(project, "application.txt", "already staged by the user\n");
    run("git", ["add", "application.txt"], project);
    const userEntry = run("git", ["ls-files", "--stage", "--", "application.txt"], project).stdout;
    const originalRename = fs.renameSync;
    let staged = false;
    fs.renameSync = function (source, target) {
      if (!staged && target === path.join(project, ".agents/skills/speckit-analyze/SKILL.md")) {
        staged = true;
        assert.match(read(project, path.relative(project, source)), /WEB-KIT:SPEC-KIT:PRESET:1/);
        run("git", ["add", "."], project);
      }
      return originalRename.apply(this, arguments);
    };
    try { assert.equal((await setup(project)).status, "ready"); }
    finally { fs.renameSync = originalRename; }
    assert.equal(staged, true, "stage while the adjacent temporary contains private instruction bytes");
    const tracked = run("git", ["ls-files", "-z", "--", "."], project).stdout.split("\0").filter(Boolean);
    assert.ok(!tracked.some(relative => /\.web-kit-.*\.tmp$/.test(relative)), tracked.join("\n"));
    assert.ok(!tracked.some(relative => relative.startsWith(".agent-core/.speckit-setup.lock/")), tracked.join("\n"));
    const state = JSON.parse(read(project, SPEC_KIT_STATE));
    for (const relative of [...Object.keys(state.files), ...state.seeded_files, SPEC_KIT_STATE]) assert.ok(!tracked.includes(relative), relative);
    assert.equal(run("git", ["ls-files", "--stage", "--", "application.txt"], project).stdout, userEntry);
    assert.equal(fs.existsSync(path.join(project, ".agent-core/.speckit-setup.lock")), false);
  }
});

test("existing local setup repairs older final-only exclusions without downloading or changing its ownership state", async () => {
  const project = fixture("old-private-exclusions", { git: true, local: true });
  await setup(project);
  const manifest = read(project, SPEC_KIT_STATE);
  const exclude = ".git/info/exclude";
  write(project, exclude, read(project, exclude).split("\n").filter(line => !line.endsWith(".web-kit-*.tmp")
    && !line.endsWith("/.speckit-setup.lock/")).join("\n"));
  assert.equal(getSpecKitStatus(project).status, "needs-attention");
  const neverGenerate = () => { throw new Error("privacy migration must not invoke upstream"); };
  const repaired = await setup(project, {}, neverGenerate);
  assert.equal(repaired.status, "ready");
  assert.equal(repaired.changed, true);
  assert.equal(read(project, SPEC_KIT_STATE), manifest);
  assert.equal((await setup(project, {}, neverGenerate)).changed, false);
});

test("tracked historical temporary and lock leaks are reported without altering the index", async () => {
  const project = fixture("tracked-private-leaks", { git: true, local: true });
  await setup(project);
  const leaked = ".agents/skills/speckit-analyze/SKILL.md.web-kit-00000000-0000-0000-0000-000000000000.tmp";
  const lock = ".agent-core/.speckit-setup.lock/owner.json";
  write(project, leaked, "historically staged private instructions\n");
  write(project, lock, { pid: 123, host: "old setup" });
  run("git", ["add", "-f", "--", leaked, lock], project);
  const before = tree(project);
  const status = getSpecKitStatus(project);
  assert.equal(status.status, "needs-attention");
  assert.ok(status.errors.some(message => message.includes(leaked) && message.includes(lock) && message.includes("index was preserved")));
  await assert.rejects(setup(project), /tracked team files or private temporary artifacts/);
  assert.deepEqual(tree(project), before);
});

test("an ignore rule exposing only temporary names blocks setup before private bytes are copied", async () => {
  const project = fixture("temporary-ignore-conflict", { git: true, local: true });
  write(project, ".gitignore", "!**/*.web-kit-*.tmp\n");
  const before = tree(project);
  await assert.rejects(setup(project), /ignore rule exposes private|does not protect/);
  assert.deepEqual(tree(project), before);
});

test("failed temporary cleanup retains privacy exclusions until the leftover is removed", async () => {
  const project = fixture("temporary-cleanup-failure", { git: true, local: true });
  write(project, ".agent-core/instructions/.gitignore", "*\n");
  const target = path.join(project, ".agents/skills/speckit-analyze/SKILL.md");
  const originalRename = fs.renameSync, originalUnlink = fs.unlinkSync;
  let failure, temporary;
  fs.renameSync = function (source, destination) {
    if (destination === target) {
      temporary = source;
      throw Object.assign(new Error("simulated temporary rename failure"), { code: "EIO" });
    }
    return originalRename.apply(this, arguments);
  };
  fs.unlinkSync = function (filename) {
    if (filename === temporary) throw Object.assign(new Error("simulated cleanup failure"), { code: "EACCES" });
    return originalUnlink.apply(this, arguments);
  };
  try { await setup(project); }
  catch (error) { failure = error; }
  finally { fs.renameSync = originalRename; fs.unlinkSync = originalUnlink; }
  assert.match(failure?.message || "", /preserved recovery data at/);
  const recovery = failure.message.match(/preserved recovery data at (.+)\.$/)[1];
  try {
    assert.equal(fs.existsSync(temporary), true);
    run("git", ["check-ignore", "-q", "--", path.relative(project, temporary)], project);
    run("git", ["add", "."], project);
    assert.ok(!run("git", ["ls-files", "-z"], project).stdout.includes(".web-kit-"));
    assert.equal(fs.existsSync(path.join(project, SPEC_KIT_STATE)), false);
  } finally { fs.rmSync(recovery, { recursive: true, force: true }); }
});

test("privacy conflicts roll back local excludes and leave the source tree unchanged", async () => {
  const project = fixture("privacy-conflict", { git: true, local: true });
  write(project, ".gitignore", "!.specify/integration.json\n");
  const before = tree(project);
  await assert.rejects(setup(project), /ignore rule exposes private|does not protect/);
  assert.deepEqual(tree(project), before);
});

test("local setup never converts tracked generated files to private silently", async () => {
  const project = fixture("tracked-local-transition", { git: true });
  await setup(project);
  run("git", ["add", "."], project);
  write(project, ".agent-core/instructions/.local-scope.json", { schema_version: 1, instruction_scope: "local" });
  const before = tree(project);
  await assert.rejects(setup(project), /tracked team files/);
  assert.deepEqual(tree(project), before);
});

test("unsafe state cannot grant ownership of arbitrary project files", async () => {
  const project = fixture("unsafe-state");
  await setup(project);
  write(project, "AGENTS.md", "do not overwrite\n");
  const state = JSON.parse(read(project, SPEC_KIT_STATE));
  state.files["AGENTS.md"] = { sha256: hash("do not overwrite\n"), mode: fs.statSync(path.join(project, "AGENTS.md")).mode & 0o777 };
  write(project, SPEC_KIT_STATE, state);
  const before = tree(project);
  assert.equal(getSpecKitStatus(project).status, "needs-attention");
  await assert.rejects(setup(project), /owned file entry/);
  assert.deepEqual(tree(project), before);
});

test("context resolves two tasks independently without changing the shared feature pointer", async () => {
  const project = fixture("contexts");
  await setup(project);
  write(project, ".specify/feature.json", "existing pointer, preserved\n");
  for (const task of ["TASK-A", "TASK-B"]) run(process.execPath, [progress, "start", "--project", project, "--task-id", task, "--classification", "LARGE", "--local-only"], project);
  const before = tree(project);
  const contexts = ["a", "b"].map((feature, index) => JSON.parse(run(process.execPath, [runtime, "context", "--project", project,
    "--task-id", index === 0 ? "TASK-A" : "TASK-B", "--feature", `specs/${feature}`, "--json"], project).stdout));
  assert.notEqual(contexts[0].environment.SPECIFY_FEATURE_DIRECTORY, contexts[1].environment.SPECIFY_FEATURE_DIRECTORY);
  assert.equal(contexts[0].environment.SPECIFY_FEATURE_NO_PERSIST, "1");
  assert.equal(contexts[1].environment.SPECIFY_FEATURE_NO_PERSIST, "1");
  assert.deepEqual(tree(project), before);
});

test("command parsing rejects unknown, duplicate, malformed and cross-command options", () => {
  for (const args of [
    ["setup", "--force"], ["status", "--integration", "codex"], ["setup", "--integration", "other"],
    ["context", "--feature", "specs/a"], ["setup", "--project"], ["status", "--json", "--json"],
    ["setup", "--integration", "codex", "--integration", "claude"], ["attach", "--task-id", "--json"],
  ]) assert.throws(() => parseSpecKitArguments(args), Error, args.join(" "));
  assert.deepEqual(parseSpecKitArguments(["setup", "--integration=claude", "--project", "/example"]), { command: "setup", integration: "claude", project: "/example" });
});

test("actual pinned upstream CLI installs through the staged runtime and its repaired status is clean", {
  skip: specify ? false : "Supply --specify /absolute/path/to/specify to run real upstream setup",
}, async () => {
  const project = fixture("real-upstream");
  write(project, "AGENTS.md", "# Existing application instructions\n");
  assert.match(run(specify, ["version"], project).stdout, /CLI Version\s+1\.5\.0(?:\s|$)/);
  const result = await setup(project, {}, (stage, options) => {
    run(specify, ["init", "--here", "--integration", options.integration, "--script", "py", "--non-interactive",
      "--ignore-agent-tools", "--integration-options=--events false", "--preset", options.presetDirectory], stage);
  });
  assert.equal(result.status, "ready");
  assert.equal(read(project, "AGENTS.md"), "# Existing application instructions\n");
  const output = run(specify, ["integration", "status", "--json"], project).stdout;
  const status = JSON.parse(output.slice(output.indexOf("{")));
  assert.equal(status.status, "ok", output);
  assert.ok(!read(project, SPEC_KIT_STATE).includes(project));
});
