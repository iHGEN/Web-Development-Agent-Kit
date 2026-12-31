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

// Read the additional Git versions in one bounded process. Only regular blobs
// from the snapshot are eligible. Never check out files or apply filters.
function* gitVersions(root, publication) {
  const requests = [];
  for (const { file, head_entry, working_entry, variants } of publication) {
    if (!source.test(file) || !usable(file)) continue;
    // An unchanged index points to HEAD. Even a caller unchanged from the
    // merge base can break when only its provider changes in that revision.
    for (const entry of new Set([head_entry, variants?.index])) {
      if (!entry || entry === working_entry || /^(120000|160000) /.test(entry)) continue;
      const match = /^100(?:644|755) ([a-f0-9]{40}|[a-f0-9]{64}) 0$/.exec(entry);
      if (!match) incomplete("invalid Git source entry");
      requests.push([file, match[1]]);
    }
  }
  if (!requests.length) return;
  const batch = spawnSync("git", ["cat-file", "--batch"], {
    cwd: root, input: requests.map(([, id]) => id + "\n").join(""), timeout: 10000,
    maxBuffer: 65 * 1024 * 1024, windowsHide: true,
  });
  if (batch.error || batch.status !== 0) incomplete("Git source versions unavailable or too large");
  const data = batch.stdout;
  let offset = 0;
  for (const [file, id] of requests) {
    const end = data.indexOf(10, offset);
    const header = data.toString("ascii", offset, end).split(" ");
    const size = Number(header[2]);
    offset = end + 1;
    if (end < 0 || header[0] !== id || header[1] !== "blob" || !Number.isSafeInteger(size)
      || size < 0 || data[offset + size] !== 10) incomplete("invalid Git source blob");
    yield [file, data.subarray(offset, offset + size)];
    offset += size + 1;
  }
}

export function localConsumers(root, seeds, publication = []) {
  if (!Array.isArray(seeds) || !seeds.every(valid)) incomplete("invalid repository-relative seed path");
  const queue = new Set(seeds.filter(usable).sort());
  if (!queue.size) return [];
  const inventory = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root, encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, windowsHide: true
  });
  if (inventory.error || inventory.status !== 0) incomplete("Git inventory unavailable or exceeds 8 MiB");
  const paths = new Set(inventory.stdout.split("\0").filter(usable));
  const reverse = new Map();
  const scanned = new Set();
  let bytes = 0, edges = 0;
  function account(file, size) {
    scanned.add(file);
    if (scanned.size > 5000 || size > 1024 * 1024 || (bytes += size) > 64 * 1024 * 1024) {
      incomplete("limit of 5000 files, 1 MiB per file or 64 MiB total exceeded");
    }
  }
  function scan(file, code) {
    for (const request of specifiers(code)) {
      if (++edges > 100000) incomplete("more than 100000 static imports");
      const key = path.posix.join(path.posix.dirname(file), request).replace(/\/$/, "");
      if (!reverse.has(key)) reverse.set(key, new Set());
      reverse.get(key).add(file);
    }
  }
  try {
    for (const file of new Set([...queue, ...paths])) {
      if (!source.test(file) && !queue.has(file)) continue;
      const stat = inspect(root, file);
      if (stat === false || (stat && !paths.has(file))) {
        queue.delete(file); // Ignore links and ignored files, keep deleted seeds.
        continue;
      }
      if (!stat || !source.test(file)) continue;
      account(file, stat.size);
      scan(file, fs.readFileSync(path.join(root, file), "utf8"));
    }
    for (const [file, data] of gitVersions(root, publication)) {
      account(file, data.length);
      scan(file, data.toString("utf8"));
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
