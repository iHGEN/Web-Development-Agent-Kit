#!/usr/bin/env node
// Real installed gate and skill layout, with a local Graphify CLI fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit chunk guidance "));
const project = path.join(root, "app");
const repo = fileURLToPath(new URL("../", import.meta.url));
const write = (rel, content) => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = rel => fs.readFileSync(path.join(project, rel), "utf8");
const git = (...args) => {
  const result = spawnSync("git", args, { cwd: project, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
};

try {
  delete process.env.WEB_KIT_DISABLE_GRAPHIFY;
  delete process.env.CHUNK_GRAPH_TEST_FAILURE;
  delete process.env.CHUNK_GRAPH_TEST_MUTATE;
  write("package.json", JSON.stringify({ dependencies: { typescript: "*", react: "*", "socket.io": "*" } }));
  write("src/User.tsx", "export const label = 'Name';\n");
  const install = spawnSync(process.execPath, [path.join(repo, "scripts/agent-kit.mjs"), "install", project],
    { cwd: repo, encoding: "utf8" });
  assert.equal(install.status, 0, install.stderr);
  const { chunkGuidance, refreshChunkGraph } = await import(pathToFileURL(path.join(project, ".agent-core/bin/chunk-guidance.mjs")));
  const options = { files: ["src/User.tsx"], taskId: "TASK-1" };
  const guidance = extra => chunkGuidance(project, { ...options, ...extra });
  const refresh = extra => refreshChunkGraph(project, { ...options, ...extra }).status;
  const skill = name => ".agents/skills/" + name + "/SKILL.md";
  assert.deepEqual(guidance().skills, [skill("react"), skill("typescript")]);
  assert.deepEqual(guidance({ title: "Reconnect the socket", skills: ["redis", "../outside", "web-core"] }).skills,
    [skill("web-core"), skill("websockets"), skill("react")]);
  assert.deepEqual(guidance({ files: ["tests/token.test.ts"], title: "Fix login" }).skills,
    [skill("security-baseline"), skill("testing-strategy"), skill("typescript")]);
  assert.deepEqual(guidance({ files: ["README.md"] }).skills, []);
  assert.deepEqual(guidance({ files: [], title: "Handle WebSocket retries" }).skills, [skill("websockets")]);
  assert.equal(refresh(), "unavailable");

  git("init", "-q");
  const config = read(".agent-kit.json");
  const profile = read(".agent-core/index/project-profile.json");
  const mock = path.join(root, "graphify.mjs");
  const log = path.join(root, "calls");
  fs.writeFileSync(mock, `
    import fs from "node:fs";
    if (process.argv[2] === "--version") process.exit(0);
    if (process.argv[2] !== "update" || process.argv[3] !== ".") process.exit(3);
    fs.appendFileSync(${JSON.stringify(log)}, "x");
    if (process.env.CHUNK_GRAPH_TEST_FAILURE) process.exit(1);
    if (process.env.CHUNK_GRAPH_TEST_MUTATE) fs.appendFileSync("src/User.tsx", "// concurrent edit");
  `);
  process.env.WEB_KIT_GRAPHIFY_BIN = mock;
  const updates = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0;
  write("graphify-out/graph.json", "{}");
  assert.equal(refresh({ graphify: false }), "disabled");
  process.env.WEB_KIT_DISABLE_GRAPHIFY = "1";
  assert.equal(refresh(), "disabled");
  delete process.env.WEB_KIT_DISABLE_GRAPHIFY;
  assert.equal(refresh({ files: ["README.md", "package-lock.json"] }), "skipped");
  assert.equal(updates(), 0);
  assert.equal(guidance().graph.status, "check-required");
  assert.equal(refresh(), "refreshed");
  assert.equal(refresh(), "clean");
  assert.equal(updates(), 1);
  assert.equal(read(".agent-kit.json"), config);
  assert.equal(read(".agent-core/index/project-profile.json"), profile);
  write("src/User.tsx", "export const label = 'Full name';\n");
  assert.equal(guidance().graph.status, "check-required", "never trust yesterday's clean graph");
  assert.equal(refresh(), "refreshed");
  assert.equal(updates(), 2);

  process.env.CHUNK_GRAPH_TEST_FAILURE = "1";
  write("src/User.tsx", "export const label = 'New label';\n");
  assert.equal(refresh(), "fallback");
  delete process.env.CHUNK_GRAPH_TEST_FAILURE;
  assert.equal(guidance().graph.status, "fallback");
  assert.equal(refresh(), "fallback");
  assert.equal(updates(), 3, "avoid repeated updates on the same blocked task");
  assert.equal(refresh({ taskId: "TASK-2" }), "refreshed");

  write(".agent-core/state/scope/TASK-1.json", "{}");
  write("src/User.tsx", "export const label = 'Last edit';\n");
  assert.equal(refresh(), "protected", "avoid generating out-of-scope graph changes");
  write(".gitignore", "graphify-out/\n");
  assert.equal(refresh(), "refreshed");
  write("src/User.tsx", "export const label = 'Concurrent';\n");
  process.env.CHUNK_GRAPH_TEST_MUTATE = "1";
  assert.equal(refresh(), "fallback");
  delete process.env.CHUNK_GRAPH_TEST_MUTATE;
  assert.equal(JSON.parse(read(".agent-core/state/graphify.json")).last_refresh_status, "stale");
  git("add", "-f", "graphify-out/graph.json");
  write("src/User.tsx", "export const label = 'Final';\n");
  assert.equal(refresh({ taskId: "TASK-3" }), "protected", "tracked graphs must stay untouched");
  assert.equal(updates(), 6);
  // Direct fixes should use the same gate without the agent remembering a
  // separate Graphify command. Use a real installed tracker and npm check.
  git("reset", "--", "graphify-out/graph.json");
  const manifest = JSON.parse(read("package.json"));
  manifest.scripts = { test: "node smoke.cjs" };
  write("package.json", JSON.stringify(manifest));
  write("smoke.cjs", "require('node:assert/strict').ok(require('node:fs').existsSync('src/User.tsx'));");
  function progress(...args) {
    const result = spawnSync(process.execPath, [".agent-core/bin/work-progress.mjs", ...args,
      "--task-id", "DIRECT", "--compact"], { cwd: project, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const direct = progress("start", "--classification", "SMALL", "--local-only", "--file", "src/User.tsx");
  assert(direct.guidance.skills.includes(skill("react")));
  progress("update", "--status", "IMPLEMENTING");
  assert.equal(progress("check-run", "--script", "test").graph.status, "refreshed");
  assert.equal(progress("check-run", "--script", "test").graph.status, "clean");
  assert.equal(updates(), 7);
  console.log("Chunk guidance: PASS (installed skills, selective graph refresh, fallback and scope protection)");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
