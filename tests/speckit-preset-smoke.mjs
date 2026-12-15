#!/usr/bin/env node
// Optional upstream integration check. Supply a reviewed Spec Kit 1.5.0 CLI:
// node tests/speckit-preset-smoke.mjs --specify /path/to/specify
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const args = process.argv.slice(2);
assert.ok(args.length === 0 || args.length === 2, "Use --specify /absolute/path/to/a/reviewed/Spec-Kit-1.5.0-CLI");
const specify = args.length ? args[1] : null;
if (specify) {
  assert.equal(args[0], "--specify");
  assert.ok(path.isAbsolute(specify), "The explicit test CLI path must be absolute");
  assert.ok(existsSync(specify), "The supplied Spec Kit CLI must exist");
}
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const preset = path.join(repo, "pack", "integrations", "spec-kit", "preset");
const marker = "<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->";
const commands = ["constitution", "specify", "clarify", "plan", "tasks", "analyze", "checklist", "implement", "converge"];

test("preset package contains its declared contributions (Node-only package check)", () => {
  // This checks the shipped package layout, not upstream YAML semantics or
  // agent execution. The real CLI checks below report SKIP unless requested.
  const manifest = readFileSync(path.join(preset, "preset.yml"), "utf8");
  const contributions = [...manifest.matchAll(/^\s+file: "([^"\r\n]+)"\s*$/gm)].map(match => match[1]);
  assert.ok(contributions.length > 0, "The manifest must declare packaged contributions");
  assert.equal(new Set(contributions).size, contributions.length, "Each contribution must have one source file");
  for (const contribution of contributions) {
    assert.equal(path.isAbsolute(contribution), false);
    assert.ok(!contribution.split(/[\\/]/).includes(".."));
    const file = path.resolve(preset, contribution);
    assert.ok(file.startsWith(preset + path.sep));
    assert.ok(lstatSync(file).isFile(), "A contribution must be a regular file");
    assert.ok(readFileSync(file, "utf8").trim(), "A contribution must not be empty");
  }
});

function cli(cwd, argv) {
  const result = spawnSync(specify, argv, {
    cwd, encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", TERM: "dumb", COLUMNS: "200" },
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${argv.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

for (const integration of ["codex", "claude"]) {
  test(`Spec Kit 1.5.0 materializes the Web Kit preset for ${integration}`, {
    skip: specify ? false : "Supply --specify /absolute/path/to/specify to run the upstream integration check",
  }, () => {
    const project = mkdtempSync(path.join(os.tmpdir(), `web-kit-preset-${integration}-`));
    try {
      assert.match(cli(project, ["version"]), /CLI Version\s+1\.5\.0(?:\s|$)/);
      cli(project, [
        "init", "--here", "--integration", integration, "--script", "py",
        "--non-interactive", "--ignore-agent-tools",
        "--integration-options=--events false", "--preset", preset,
      ]);
      const skillRoot = integration === "codex" ? ".agents" : ".claude";
      for (const command of commands) {
        const skill = readFileSync(path.join(project, skillRoot, "skills", `speckit-${command}`, "SKILL.md"), "utf8");
        assert.ok(skill.includes(marker), `${command} must use the installed Web Kit override`);
        assert.ok(!skill.includes("{SCRIPT}"), `${command} must not inherit an unresolved upstream script`);
        assert.ok(!skill.includes("__SPECKIT_COMMAND_"), `${command} must have rendered invocation syntax`);
      }
      const constitution = path.join(project, ".specify", "memory", "constitution.md");
      assert.ok(readFileSync(constitution, "utf8").includes(marker), "init must seed the resolved constitution template");
      assert.equal(existsSync(path.join(project, ".git")), false, "the planning preset must not create a Git repository");
      const eventConfig = integration === "codex" ? [".codex", "config.toml"] : [".claude", "settings.json"];
      assert.equal(existsSync(path.join(project, ...eventConfig)), false, "disabled native events must not write provider settings");
      for (const name of ["constitution-template", "spec-template", "plan-template", "tasks-template"]) {
        assert.match(cli(project, ["preset", "resolve", name]), /presets[/\\]web-kit[/\\]templates[/\\]/);
      }

      // Preset removal must restore core skills; reinstall must restore the
      // Web Kit commands while retaining the project's authored constitution.
      const authored = "# Project policy\n\nKeep our existing contract.\n";
      writeFileSync(constitution, authored);
      cli(project, ["preset", "remove", "web-kit"]);
      assert.ok(!readFileSync(path.join(project, skillRoot, "skills", "speckit-implement", "SKILL.md"), "utf8").includes(marker));
      cli(project, ["preset", "add", "--dev", preset, "--priority", "5"]);
      assert.ok(readFileSync(path.join(project, skillRoot, "skills", "speckit-implement", "SKILL.md"), "utf8").includes(marker));
      assert.equal(readFileSync(constitution, "utf8"), authored, "preset changes must preserve the authored live constitution");

      const overrides = path.join(project, ".specify", "templates", "overrides");
      mkdirSync(overrides, { recursive: true });
      writeFileSync(path.join(overrides, "spec-template.md"), "# Project specification structure\n");
      assert.match(cli(project, ["preset", "resolve", "spec-template"]), /templates[/\\]overrides[/\\]spec-template\.md/);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
}
