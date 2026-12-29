// Best-effort navigation for static relative JS/TS imports. Resolve ambiguous
// source extensions conservatively. Never load modules or execute project code.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const source = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const skip = new Set([".git", ".agent-core", ".agents", ".specify", "graphify-out", "node_modules",
  "vendor", "dist", "build", "coverage", ".next", ".nuxt", ".cache", ".output", "out", "obj"]);

function incomplete(reason) {
  throw Object.assign(new Error("Local import discovery incomplete: " + reason), { code: "FEATURE_IMPORTS_INCOMPLETE" });
}

function valid(file) {
  return typeof file === "string" && file.length <= 4096 && !/[\\:\x00-\x1f]/.test(file)
    && file.split("/").every(part => part && part !== "." && part !== "..");
}

function usable(file) {
  return valid(file) && !/\.(?:min|bundle|generated|gen)\.[cm]?[jt]sx?$/i.test(file)
    && !file.split("/").some(part => skip.has(part.toLowerCase()));
}

// A tracked directory can have been replaced with a symlink in the working tree.
function inspect(root, file) {
  let current = root;
  const parts = file.split("/");
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return null;
    if (i === parts.length - 1) return stat.isFile() && stat;
    if (!stat.isDirectory()) return false;
  }
}

function* aliases(file) {
  yield file;
  if (!source.test(file)) return;
  const stem = file.slice(0, file.lastIndexOf("."));
  yield stem;
  if (path.posix.basename(stem) === "index") yield path.posix.dirname(stem);
  if (/\.[cm]?tsx?$/.test(file)) {
    yield file.replace(/t(sx?)$/, "j$1");
    if (file.endsWith(".tsx")) yield stem + ".js";
  }
}

// Tokens keep quoted examples and comments out of the graph. Computed imports,
// package aliases and build-time rewrites need explicit feature dependencies.
function* specifiers(code) {
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|\S/g;
  let before, previous, pending;
  for (const match of code.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("/*")) continue;
    if (pending && (token === ")" || token === ",")) yield pending;
    pending = null;
    if (/^['"`]\.{1,2}(?:\/|['"`])/.test(token) && !token.includes("${") && !token.includes("\\")) {
      const name = token.slice(1, -1).split(/[?#]/, 1)[0];
      if (previous === "from" || previous === "import") yield name;
      else if (previous === "(" && (before === "require" || before === "import")) pending = name;
    }
    before = previous;
    previous = token;
  }
}

export function localConsumers(root, seeds) {
  if (!Array.isArray(seeds) || !seeds.every(valid)) incomplete("invalid repository-relative seed path");
  const queue = new Set(seeds.filter(usable).sort());
  if (!queue.size) return [];
  const inventory = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root, encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, windowsHide: true
  });
  if (inventory.error || inventory.status !== 0) incomplete("Git inventory unavailable or exceeds 8 MiB");
  const paths = new Set(inventory.stdout.split("\0").filter(usable));
  const reverse = new Map();
  let count = 0, bytes = 0, edges = 0;
  try {
    for (const file of new Set([...queue, ...paths])) {
      if (!source.test(file) && !queue.has(file)) continue;
      const stat = inspect(root, file);
      if (stat === false || (stat && !paths.has(file))) {
        queue.delete(file); // Ignore links and ignored files, keep deleted seeds.
        continue;
      }
      if (!stat || !source.test(file)) continue;
      if (++count > 5000 || stat.size > 1024 * 1024 || (bytes += stat.size) > 64 * 1024 * 1024) {
        incomplete("limit of 5000 files, 1 MiB per file or 64 MiB total exceeded");
      }
      const code = fs.readFileSync(path.join(root, file), "utf8");
      for (const request of specifiers(code)) {
        if (++edges > 100000) incomplete("more than 100000 static imports");
        const key = path.posix.join(path.posix.dirname(file), request).replace(/\/$/, "");
        if (!reverse.has(key)) reverse.set(key, new Set());
        reverse.get(key).add(file);
      }
    }
  } catch (error) {
    if (error.code === "FEATURE_IMPORTS_INCOMPLETE") throw error;
    incomplete("unable to inspect a source file");
  }
  const result = [];
  for (const provider of queue) {
    const consumers = new Set();
    for (const alias of aliases(provider)) {
      for (const file of reverse.get(alias) || []) consumers.add(file);
    }
    for (const consumer of [...consumers].sort()) {
      result.push({ provider, consumer });
      queue.add(consumer);
    }
  }
  return result;
}
