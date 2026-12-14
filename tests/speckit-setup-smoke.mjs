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

function generateCheckoutFixture(stage, options) {
  if (!specify) return generateFixture(stage, options);
  run(specify, ["init", "--here", "--integration", options.integration, "--script", "py", "--non-interactive",
    "--ignore-agent-tools", "--integration-options=--events false", "--preset", options.presetDirectory], stage);
}

function workingTree(project) {
  return Object.fromEntries(Object.entries(tree(project)).filter(([relative]) => relative !== ".git" && !relative.startsWith(".git/")));
}

function presetEntries(directory) {
  const entries = [];
  function walk(root, prefix = "") {
    for (const item of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) walk(path.join(root, item.name), relative);
      else entries.push([relative, fs.readFileSync(path.join(root, item.name))]);
    }
  }
  walk(directory);
  return entries;
}

async function committedSharedFixture(name, { mask = 0o022, legacy, crlf = false } = {}) {
  const project = fixture(name, { git: true });
  run("git", ["config", "core.autocrlf", crlf ? "true" : "false"], project);
  fs.cpSync(path.join(repo, "pack/runtime"), path.join(project, ".agent-core/bin"), { recursive: true });
  fs.cpSync(path.join(repo, "pack/rules"), path.join(project, ".agent-core/rules"), { recursive: true });
  const preset = path.join(project, ".agent-core/integrations/spec-kit/preset");
  fs.cpSync(path.join(repo, "pack/integrations/spec-kit/preset"), preset, { recursive: true });
  const beforeMask = process.umask(mask);
  try { await setup(project, { presetDirectory: preset }, generateCheckoutFixture); }
  finally { process.umask(beforeMask); }
  if (legacy) {
    const state = JSON.parse(read(project, SPEC_KIT_STATE));
    delete state.ownership_format;
    for (const relative of Object.keys(state.files)) {
      if (crlf) write(project, relative, read(project, relative).replace(/\r?\n/g, "\r\n"));
      state.files[relative] = { sha256: hash(fs.readFileSync(path.join(project, relative))), mode: fs.statSync(path.join(project, relative)).mode & 0o777 };
    }
    if (crlf) for (const [relative, content] of presetEntries(preset)) write(preset, relative, content.toString("utf8").replace(/\r?\n/g, "\r\n"));
    state.preset_sha256 = hash(presetEntries(preset).map(([relative, content]) => `${relative}\0${hash(content)}\0`).join(""));
    write(project, SPEC_KIT_STATE, state);
  }
  run("git", ["add", "."], project);
  run("git", ["-c", "user.name=Spec Kit test", "-c", "user.email=spec-kit@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Shared setup fixture"], project);
  return project;
}

async function assertSharedCloneUsable(origin, name, autocrlf) {
  const project = path.join(temp, name);
  const beforeMask = process.umask(0o022);
  try { run("git", ["clone", "--quiet", "--no-local", "--config", `core.autocrlf=${autocrlf}`, "--", origin, project], temp); }
  finally { process.umask(beforeMask); }
  assert.equal(run("git", ["status", "--porcelain"], project).stdout, "", "the transformed checkout must be clean before checking ownership");
  const installedRuntime = path.join(project, ".agent-core/bin/speckit.mjs");
  const before = workingTree(project);
  const inspect = () => JSON.parse(run(process.execPath, [installedRuntime, "status", "--project", project, "--json"], project, { PATH: "" }).stdout);
  const status = inspect();
  assert.equal(status.status, "ready");
  assert.equal(status.preset_update_available, false, "installed preset checkout conversion must not be mistaken for an update");
  const repeated = JSON.parse(run(process.execPath, [installedRuntime, "setup", "--project", project, "--json"], project, { PATH: "" }).stdout);
  assert.equal(repeated.status, "ready");
  assert.equal(repeated.changed, false, "clean transformed checkout must not need upstream generation or rewriting");
  assert.deepEqual(workingTree(project), before, "read/status and repeated setup must preserve checkout bytes and modes");

  run(process.execPath, [path.join(project, ".agent-core/bin/work-progress.mjs"), "start", "--project", project,
    "--task-id", "CHECKOUT-001", "--classification", "LARGE", "--local-only"], project);
  run(process.execPath, [installedRuntime, "context", "--project", project, "--task-id", "CHECKOUT-001", "--feature", "specs/checkout", "--json"], project, { PATH: "" });
  write(project, "specs/checkout/spec.md", "# Shared checkout\nREQ-001: Use the shared installation.\n");
  write(project, "specs/checkout/web-kit.json", { schema_version: 1, task_id: "CHECKOUT-001",
    requirements: [{ id: "REQ-001", description: "Use the shared installation", acceptance: "Context and attachment work after Git checkout" }], tasks: [] });
  const attached = JSON.parse(run(process.execPath, [installedRuntime, "attach", "--project", project,
    "--task-id", "CHECKOUT-001", "--feature", "specs/checkout", "--json"], project, { PATH: "" }).stdout);
  assert.equal(attached.changed, true);

  if (process.platform !== "win32") {
    const executable = ".specify/scripts/python/common.py";
    const previous = fs.statSync(path.join(project, executable)).mode & 0o777;
    fs.chmodSync(path.join(project, executable), previous ^ 0o100);
    assert.ok(getSpecKitStatus(project).modified.includes(executable), "a changed POSIX owner-execute bit must still be detected");
    fs.chmodSync(path.join(project, executable), previous);
  }
  const changedSkill = ".agents/skills/speckit-implement/SKILL.md";
  fs.appendFileSync(path.join(project, changedSkill), "\nGenuine authored instruction change.\n");
  assert.ok(getSpecKitStatus(project).modified.includes(changedSkill));
  const edited = workingTree(project);
  const refused = spawnSync(process.execPath, [installedRuntime, "setup", "--project", project, "--json"],
    { cwd: project, encoding: "utf8", env: { ...process.env, PATH: "" }, timeout: 30000 });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Modified Spec Kit managed files were preserved/);
  assert.deepEqual(workingTree(project), edited, "real authored edits must be preserved, never rebaselined");
}

test("shared Git clone under a different umask preserves installed setup and detects genuine edits", { skip: process.platform === "win32" }, async () => {
  const origin = await committedSharedFixture("shared-umask-origin", { mask: 0o002 });
  await assertSharedCloneUsable(origin, "shared-umask-clone", false);
});

test("shared Git clone with CRLF conversion keeps the installed runtime and bundled preset usable", async () => {
  const origin = await committedSharedFixture("shared-crlf-origin");
  await assertSharedCloneUsable(origin, "shared-crlf-clone", true);
});

test("legacy raw ownership fingerprints remain valid through LF-to-CRLF Git checkout", async () => {
  const origin = await committedSharedFixture("legacy-lf-origin", { legacy: true, mask: 0o002 });
  await assertSharedCloneUsable(origin, "legacy-crlf-clone", true);
});

test("legacy raw ownership fingerprints remain valid through CRLF-to-LF Git checkout", async () => {
  const origin = await committedSharedFixture("legacy-crlf-origin", { legacy: true, crlf: true });
  await assertSharedCloneUsable(origin, "legacy-lf-clone", false);
});

function changedPreset(name) {
  const preset = path.join(temp, name);
  fs.cpSync(path.join(repo, "pack/integrations/spec-kit/preset"), preset, { recursive: true });
  fs.appendFileSync(path.join(preset, "templates/tasks-template.md"), "\nUpdated task-planning guidance.\n");
  return preset;
}

test("refresh upgrades transformed legacy ownership while preserving unchanged bytes and removing owned obsolete files", async () => {
  const project = fixture("legacy-refresh");
  const obsolete = ".specify/templates/obsolete-template.md";
  await setup(project, {}, (stage, options) => {
    generateFixture(stage, options);
    write(stage, obsolete, "# Former generated template\n", 0o664);
  });
  const state = JSON.parse(read(project, SPEC_KIT_STATE));
  delete state.ownership_format;
  state.preset_sha256 = hash(presetEntries(path.join(repo, "pack/integrations/spec-kit/preset"))
    .map(([relative, content]) => `${relative}\0${hash(content)}\0`).join(""));
  for (const relative of Object.keys(state.files)) {
    const filename = path.join(project, relative);
    state.files[relative] = { sha256: hash(fs.readFileSync(filename)), mode: fs.statSync(filename).mode & 0o777 };
    write(project, relative, read(project, relative).replace(/\r?\n/g, "\r\n"));
    if (process.platform !== "win32") fs.chmodSync(filename, state.files[relative].mode | 0o020);
  }
  write(project, SPEC_KIT_STATE, state);
  const unchanged = ".agents/skills/speckit-specify/SKILL.md";
  const beforeUnchanged = workingTree(project)[unchanged];
  const result = await setup(project, { presetDirectory: changedPreset("legacy-refresh-preset") }, (stage, options) => {
    generateFixture(stage, options);
    write(stage, ".specify/templates/spec-template.md", "# Refreshed generated template\n");
  });
  assert.equal(result.status, "ready");
  assert.equal(result.changed, true);
  assert.equal(read(project, ".specify/templates/spec-template.md"), "# Refreshed generated template\n");
  assert.equal(fs.existsSync(path.join(project, obsolete)), false);
  assert.deepEqual(workingTree(project)[unchanged], beforeUnchanged, "a real refresh must retain unchanged checkout bytes and permissions");
  const updated = JSON.parse(read(project, SPEC_KIT_STATE));
  assert.equal(updated.ownership_format, "text-lf-git-mode-v1");
  assert.equal(Object.hasOwn(updated.files, obsolete), false);
});

test("portable ownership never weakens exact in-flight content or permission checks", async () => {
  for (const mutation of process.platform === "win32" ? ["line-endings"] : ["line-endings", "permissions"]) {
    const project = fixture(`exact-snapshot-${mutation}`);
    await setup(project);
    const stateBefore = read(project, SPEC_KIT_STATE);
    const relative = ".specify/presets/web-kit/templates/tasks-template.md";
    const target = path.join(project, relative);
    const beforeContent = read(project, relative);
    const beforeMode = fs.statSync(target).mode & 0o777;
    const originalOpen = fs.openSync;
    let changed = false;
    fs.openSync = function (filename, flags) {
      if (!changed && flags === "wx" && String(filename).startsWith(target + ".web-kit-")) {
        changed = true;
        if (mutation === "line-endings") write(project, relative, beforeContent.replace(/\r?\n/g, "\r\n"));
        else fs.chmodSync(target, beforeMode ^ 0o020);
      }
      return originalOpen.apply(this, arguments);
    };
    try { await assert.rejects(setup(project, { presetDirectory: changedPreset(`exact-preset-${mutation}`) }), /Concurrent change detected/); }
    finally { fs.openSync = originalOpen; }
    assert.equal(changed, true, "the mutation must occur after the initial exact snapshot check");
    assert.equal(read(project, SPEC_KIT_STATE), stateBefore, "a failed refresh must not activate new ownership");
    assert.equal(read(project, relative), mutation === "line-endings" ? beforeContent.replace(/\r?\n/g, "\r\n") : beforeContent);
    assert.equal(fs.statSync(target).mode & 0o777, mutation === "permissions" ? beforeMode ^ 0o020 : beforeMode);
  }
});

test("Windows-mode refresh retains known executable intent for a later POSIX Git clone", { skip: process.platform === "win32" }, async () => {
  const project = fixture("windows-mode-refresh", { git: true });
  await setup(project);
  run("git", ["add", "."], project);
  const commit = message => run("git", ["-c", "user.name=Spec Kit test", "-c", "user.email=spec-kit@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "-qm", message], project);
  commit("Before Windows-mode refresh");
  run("git", ["config", "core.filemode", "false"], project);
  const script = ".specify/scripts/python/common.py";
  assert.match(run("git", ["ls-files", "--stage", "--", script], project).stdout, /^100755 /);
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    // This exercises Windows mode semantics on POSIX; it is not native OS acceptance.
    Object.defineProperty(process, "platform", { value: "win32" });
    await setup(project, { presetDirectory: changedPreset("windows-mode-preset") }, (stage, options) => {
      generateFixture(stage, options);
      write(stage, script, "# Refreshed script content\n", 0o644);
    });
  } finally { Object.defineProperty(process, "platform", originalPlatform); }
  assert.equal(JSON.parse(read(project, SPEC_KIT_STATE)).files[script].mode, 0o755);
  run("git", ["add", "."], project);
  assert.match(run("git", ["ls-files", "--stage", "--", script], project).stdout, /^100755 /);
  commit("After Windows-mode refresh");
  const clone = path.join(temp, "after-windows-mode-clone");
  run("git", ["clone", "--quiet", "--no-local", "--config", "core.autocrlf=false", "--", project, clone], temp);
  assert.equal(run("git", ["status", "--porcelain"], clone).stdout, "");
  assert.equal(getSpecKitStatus(clone).status, "ready");
});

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
