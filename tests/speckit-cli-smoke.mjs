#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(source, "bin/web-kit-entry.js");
const installer = path.join(source, "scripts/agent-kit.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-speckit-cli-"));
const completed = [];
const env = { ...process.env, WEB_KIT_DISABLE_CONTEXT_SUPERVISOR: "1", WEB_KIT_DISABLE_SHELL_PROFILE: "1" };
function run(file, args, cwd = root, extraEnv = {}) {
  return spawnSync(process.execPath, [file, ...args], {
    cwd, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60000, maxBuffer: 4 * 1024 * 1024,
  });
}
function pass(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}
function write(project, relative, content) {
  const file = path.join(project, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function check(name, fn) { fn(); completed.push(name); }

try {
  const uninstalled = path.join(root, "uninstalled project");
  fs.mkdirSync(uninstalled);
  check("help is local and works before installation", () => {
    const help = pass(run(entry, ["speckit", "--help"], uninstalled, { PATH: "" }));
    assert.match(help, /setup/);
    assert.match(help, /--feature/);
    assert.match(help, /npx @ihgen\/web-kit pr/);
    assert.deepEqual(fs.readdirSync(uninstalled), []);
  });
  check("missing runtime does not auto-install or mutate the project", () => {
    const result = run(entry, ["speckit", "status", "--json"], uninstalled, { PATH: "" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /update separately/);
    assert.deepEqual(fs.readdirSync(uninstalled), []);
  });
  check("public project parsing rejects ambiguity before dispatch", () => {
    for (const args of [
      ["--project"], ["--project", "--json"], ["--project="],
      ["--project", uninstalled, "--project", uninstalled],
      ["--project=" + uninstalled, "--project=" + uninstalled],
    ]) {
      const result = run(entry, ["speckit", "status", ...args]);
      assert.equal(result.status, 2, JSON.stringify(args) + result.stderr);
    }
    assert.deepEqual(fs.readdirSync(uninstalled), []);
  });

  const project = path.join(root, "installed project");
  fs.mkdirSync(project);
  write(project, "package.json", '{"name":"optional-planning-test","private":true}\n');
  write(project, "AGENTS.md", "# Team instructions\nPreserve the existing application.\n");
  check("ordinary installation ships inert resources without optional tools", () => {
    pass(run(installer, ["install", project], root, { PATH: "" }));
    assert(fs.existsSync(path.join(project, ".agent-core/bin/speckit.mjs")));
    assert(fs.existsSync(path.join(project, ".agent-core/integrations/spec-kit/preset/preset.yml")));
    assert(fs.existsSync(path.join(project, ".agent-core/rules/spec-kit.md")));
    assert.equal(fs.existsSync(path.join(project, ".specify")), false);
    assert.equal(fs.existsSync(path.join(project, ".agent-core/state/speckit.json")), false);
    assert.match(fs.readFileSync(path.join(project, "AGENTS.md"), "utf8"), /^# Team instructions\nPreserve the existing application\./);
  });
  check("installed provider status needs no optional runtime and writes nothing", () => {
    const configBefore = fs.readFileSync(path.join(project, ".agent-kit.json"));
    const result = JSON.parse(pass(run(entry, ["speckit", "status", "--project", "installed project", "--json"], root, { PATH: "" })));
    assert.equal(result.enabled, false);
    assert.deepEqual(fs.readFileSync(path.join(project, ".agent-kit.json")), configBefore);
    assert.equal(fs.existsSync(path.join(project, ".specify")), false);
    assert.equal(fs.existsSync(path.join(project, ".agent-core/state/speckit.json")), false);
  });
  check("a symlinked project root executes the installed provider instead of silently succeeding", () => {
    const alias = path.join(root, "project alias");
    fs.symlinkSync(project, alias, process.platform === "win32" ? "junction" : "dir");
    const status = JSON.parse(pass(run(entry, ["speckit", "status", "--project", alias, "--json"], root, { PATH: "" })));
    assert.equal(status.status, "disabled");
    assert.equal(status.enabled, false);
    const attach = run(entry, ["speckit", "attach", "--project", alias,
      "--task-id", "TASK-042", "--feature", "specs/042-alias", "--json"], root, { PATH: "" });
    assert.notEqual(attach.status, 0, "Unconfigured attachment must execute and fail, not skip the runtime");
    assert.match(attach.stderr, /setup|enabled|configured/i);
    assert.equal(fs.existsSync(path.join(project, ".agent-core/state/speckit.json")), false);
  });
  check("ordinary update preserves optional provider state and authored artifacts", () => {
    const state = '{"schema_version":1,"enabled":true,"sentinel":"opaque provider state"}\n';
    write(project, ".agent-core/state/speckit.json", state);
    write(project, "specs/001-feature/spec.md", "# Authored requirements\nREQ-001 stays here.\n");
    write(project, ".specify/memory/constitution.md", "# Established team principles\n");
    write(project, ".specify/scripts/python/provider.py", "def generated_provider_helper():\n    pass\n");
    pass(run(installer, ["update", project], root, { PATH: "" }));
    assert.equal(fs.readFileSync(path.join(project, ".agent-core/state/speckit.json"), "utf8"), state);
    assert.equal(fs.readFileSync(path.join(project, "specs/001-feature/spec.md"), "utf8"), "# Authored requirements\nREQ-001 stays here.\n");
    assert.equal(fs.readFileSync(path.join(project, ".specify/memory/constitution.md"), "utf8"), "# Established team principles\n");
    const index = JSON.parse(fs.readFileSync(path.join(project, ".agent-core/index/project-index.json"), "utf8"));
    assert.equal(index.top_level.includes(".specify"), false, "Provider implementation must not be indexed as application code");
    assert.equal(index.extension_counts[".py"], undefined);
  });
  check("public dispatch resolves project once and forwards feature arguments literally", () => {
    // A disposable capture engine tests only CLI argument routing, not setup or readiness.
    write(project, ".agent-core/bin/speckit.mjs", "console.log(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}));\n");
    const output = JSON.parse(pass(run(entry, ["speckit", "context", "--project", "installed project",
      "--task-id", "TASK-042", "--feature", "specs/042-literal-$(name)", "--json"])));
    assert.equal(output.cwd, project);
    assert.deepEqual(output.args, ["context", "--task-id", "TASK-042", "--feature", "specs/042-literal-$(name)", "--json", "--project", project]);
    const defaultOutput = JSON.parse(pass(run(entry, ["speckit", "--project=" + project])));
    assert.deepEqual(defaultOutput.args, ["status", "--project", project]);
  });
  console.log(`Spec Kit CLI smoke: PASS (${completed.length} cases; optional tools absent, installed-project routing and update preservation)`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
