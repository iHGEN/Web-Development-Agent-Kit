#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { localConsumers } from "../pack/runtime/feature-imports.mjs";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit local imports "));
const root = path.join(temp, "project");
const write = (file, code) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, code);
};
const git = (...args) => execFileSync("git", args, { cwd: root });
const edges = (...seeds) => localConsumers(root, seeds).map(e => e.provider + " -> " + e.consumer).sort();

try {
  write(".gitignore", "ignored/\n");
  write("src/room.ts", "export const room = true;");
  write("src/session/index.ts", 'export { room } from "../room.js"');
  write("src/client.tsx", "import type {\n room\n} from './session';");
  write("src/legacy.cjs", "const r = require( /* local */ './room' ); require('./room.ts');");
  write("src/init.js", "import './room';");
  write("src/route.mjs", "export * from './session/index';");
  write("src/demo.ts", [
    '// import "./room";',
    '/* export * from "./room"; */',
    'const example = "require(\'./room\')";',
    'const template = `import "./room";`;',
    'import "room"; import "/src/room"; import "@app/room";',
    'require("./room" + suffix); import(`./room${id}`);',
  ].join("\n"));
  write("dist/built.js", "import '../src/room';");
  write("src/types.generated.ts", "import './room';");
  write("old/consumer.ts", "// tracked file");
  git("init", "-q");
  git("add", ".");
  // Include untracked callers and tests, exclude ignored and generated files.
  write("ignored/consumer.js", "require('../src/room');");
  write("src/client.test.ts", "import { mount } from './client.js';");
  write("tests/route.spec.mts", "const load = () => import('../src/route.mjs');");
  write("tests/only.test.js", "require('../src/other');");
  if (process.platform !== "win32") {
    write("../outside/consumer.ts", "import '../src/room';");
    fs.rmSync(path.join(root, "old"), { recursive: true });
    fs.symlinkSync(path.join(temp, "outside"), path.join(root, "old"));
    fs.symlinkSync(path.join(temp, "outside/consumer.ts"), path.join(root, "src/link.ts"));
  }
  const expected = [
    "src/client.tsx -> src/client.test.ts",
    "src/room.ts -> src/init.js",
    "src/room.ts -> src/legacy.cjs",
    "src/room.ts -> src/session/index.ts",
    "src/route.mjs -> tests/route.spec.mts",
    "src/session/index.ts -> src/client.tsx",
    "src/session/index.ts -> src/route.mjs",
  ];
  assert.deepEqual(edges("src/room.ts", "src/room.ts"), expected);
  assert.deepEqual(edges("src/client.tsx"), expected.slice(0, 1));
  assert.deepEqual(edges("ignored/consumer.js", "dist/built.js"), []);
  fs.unlinkSync(path.join(root, "src/room.ts"));
  assert.deepEqual(edges("src/room.ts"), expected, "deleted providers still have downstream callers");
  write("a.mts", "export * from './b.cjs'");
  write("b.cts", "require('./a.mjs')");
  assert.deepEqual(edges("a.mts"), ["a.mts -> b.cts", "b.cts -> a.mts"]);
  assert.deepEqual(edges(), []);
  assert.throws(() => edges("../outside/consumer.ts"), /invalid repository-relative/);
  write("huge.ts", "x".repeat(1024 * 1024 + 1));
  assert.throws(() => edges("src/room.ts"), { code: "FEATURE_IMPORTS_INCOMPLETE" });
  const large = git("hash-object", "-w", "huge.ts").toString().trim();
  fs.unlinkSync(path.join(root, "huge.ts"));
  for (const id of [large, "0".repeat(large.length)]) {
    const publication = [{ file: "src/demo.ts", variants: { index: `100644 ${id} 0` } }];
    assert.throws(() => localConsumers(root, ["src/room.ts"], publication), { code: "FEATURE_IMPORTS_INCOMPLETE" });
  }
  console.log("Feature imports: PASS (static JS/TS, transitive callers, tests, cycles, ignored files and limits)");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
