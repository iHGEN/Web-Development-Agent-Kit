// Proof of done: what actually changed since a task started, measured from the
// project itself. Nothing in this file reads a number or a claim typed by an agent.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";

const MAX_FILES = 5000;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SKIP_DIRS = new Set([".git", ".agent-core", ".agents", ".specify", "node_modules", "vendor", "dist",
  "build", "coverage", ".next", ".cache", "graphify-out", ".venv", "target"]);
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
// Any installation in the repository keeps its own state, so match at every depth.
const kitFile = file => /(^|\/)(\.agent-core|\.agents|\.specify|graphify-out)\//.test(file) || /(^|\/)\.agent-kit\.json$/.test(file);
// Never copied into a snapshot or a prompt.
const secretFile = file => /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]+)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]+\.(pem|key|p12|pfx|keystore))$/i.test(file);

function git(project, args, options = {}) {
  const result = spawnSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw new Error("Cannot measure task changes with Git: " + (result.error?.message || result.stderr?.trim() || args[0]));
  return result.stdout;
}
export function insideGit(project) {
  const result = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: project, encoding: "utf8", windowsHide: true, timeout: 5000 });
  return !result.error && result.status === 0 && result.stdout.trim() === "true";
}
// A project can sit inside a larger repository and depend on its shared packages,
// so with Git every path is measured from, and named relative to, the repository root.
const roots = new Map();
export function measurementRoot(project, baseline) {
  if (baseline.mode !== "git") return project;
  if (!roots.has(project)) roots.set(project, path.resolve(git(project, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "")));
  return roots.get(project);
}
// Accept a path as written from the repository root or from the project folder.
export function resolveNamedFile(project, baseline, changes, file) {
  if (changes.files.some(change => change.file === file)) return file;
  const root = measurementRoot(project, baseline);
  if (fs.existsSync(path.join(root, file))) return file;
  // The native form also expands Windows short names such as RUNNER~1.
  const prefix = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(project)).split(path.sep).join("/");
  return prefix && !prefix.startsWith("..") ? prefix + "/" + file : file;
}
const run = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 });
const isRepository = dir => fs.existsSync(path.join(dir, ".git")) && git(dir, ["rev-parse", "--show-prefix"]).trim() === "";
const emptyTree = root => git(root, ["hash-object", "-w", "-t", "tree", "--stdin"], { input: "" }).trim();
function headCommit(root) {
  const head = run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.error) throw new Error("Cannot measure task changes with Git: " + head.error.message);
  return head.status === 0 ? head.stdout.trim() : emptyTree(root);
}
function fileHash(project, relative) {
  const file = path.join(project, relative);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return null; throw error; }
  if (stat.isSymbolicLink()) return "link:" + sha(fs.readlinkSync(file));
  if (stat.isDirectory()) {
    // Only the commit of a submodule or nested repository. Its files are measured one by one.
    return isRepository(file) ? "commit:" + headCommit(file) : "directory";
  }
  if (!stat.isFile()) return "other";
  if (stat.size > MAX_HASH_BYTES) return `large:${stat.size}:${stat.mtimeMs}`;
  // The mode is part of the content: making a script executable is a real change.
  return (stat.mode & 0o111 ? "x:" : "") + sha(fs.readFileSync(file));
}
// What differs from a commit, and which submodules belong to this repository. The
// parent's own list is not enough: Git settings can hide edits inside a submodule,
// and a submodule can be checked out or removed without the parent changing.
function scan(root, commit) {
  const list = output => output.split("\0").filter(Boolean);
  // --ignore-submodules=dirty: only their commits here. measure() visits each one itself.
  const changed = list(git(root, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "--ignore-submodules=dirty", "-z", commit, "--"]));
  const untracked = list(git(root, ["ls-files", "--others", "--exclude-standard", "-z"])).map(file => file.replace(/\/$/, ""));
  const links = new Map();
  const flagged = [];
  for (const entry of list(git(root, ["ls-files", "-v", "--stage", "-z"]))) {
    const [, tag, mode, object, file] = /^(.) (\d+) ([a-f0-9]+) \d\t([\s\S]*)$/.exec(entry);
    if (mode === "160000") links.set(file, object);
    else if (tag === "S" || tag !== tag.toUpperCase()) flagged.push({ file, sparse: /s/i.test(tag) });
  }
  const hidden = hiddenEdits(root, commit, flagged);
  // Git does not look inside a submodule folder that is not checked out, so list its files here.
  const loose = [...links.keys()].filter(link => fs.statSync(path.join(root, link), { throwIfNoEntry: false })?.isDirectory() && !isRepository(path.join(root, link)))
    .flatMap(link => plainFiles(path.join(root, link)).map(file => link + "/" + file));
  const files = [...new Set([...changed, ...untracked, ...hidden, ...loose])].filter(file => !kitFile(file)).sort();
  if (files.length > MAX_FILES) throw new Error("Task changes exceed " + MAX_FILES + " files; cannot measure them safely.");
  return { files, links, hidden: new Set(hidden) };
}
// Files marked assume-unchanged or skip-worktree are left out of every Git diff.
function hiddenEdits(root, commit, flagged) {
  if (!flagged.length) return [];
  const original = new Map(git(root, ["ls-tree", "-r", "-z", commit]).split("\0").filter(Boolean).map(entry => [entry.slice(entry.indexOf("\t") + 1), entry.split(/[ \t]/)[2]]));
  const present = [];
  const edited = [];
  for (const { file, sparse } of flagged) {
    const stat = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
    if (stat?.isFile()) present.push(file);
    // A sparse checkout leaves files out on purpose.
    else if (stat || !sparse) edited.push(file);
  }
  // Bounded lists keep Windows command lines within their limit.
  for (let i = 0; i < present.length; i += 50) {
    const names = present.slice(i, i + 50);
    git(root, ["hash-object", "--", ...names]).trim().split("\n").forEach((object, index) => { if (object !== original.get(names[index])) edited.push(names[index]); });
  }
  return edited;
}
function plainFiles(project) {
  const files = [];
  const pending = [""];
  while (pending.length) {
    const dir = pending.pop();
    for (const entry of fs.readdirSync(path.join(project, dir), { withFileTypes: true })) {
      if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name)) continue;
      const relative = dir ? dir + "/" + entry.name : entry.name;
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile() && !kitFile(relative)) files.push(relative);
      if (files.length > MAX_FILES) throw new Error("Project without Git exceeds " + MAX_FILES + " files; cannot measure task changes safely.");
    }
  }
  return files.sort();
}
const hashes = (project, files) => Object.fromEntries(files.map(file => [file, fileHash(project, file)]));
// A submodule that is not checked out has no files, so its recorded commit is its content.
const stateOf = (root, file, links) => {
  const hash = fileHash(root, file);
  return links.has(file) && (hash === null || hash === "directory") ? `${hash === null ? "missing" : "empty"}:${links.get(file)}` : hash;
};
const checkedOut = hash => Boolean(hash?.startsWith("commit:"));

const snapshotFile = (project, hash) => path.join(project, ".agent-core", "state", "snapshots", hash.replace(/[^a-z0-9]/gi, "-") + ".gz");
function readText(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_TEXT_BYTES) return null;
    const content = fs.readFileSync(file);
    return content.includes(0) ? null : content.toString("utf8");
  } catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return null; throw error; }
}
// Git cannot return text that was never committed, so keep a bounded copy of it.
// Without this, one agent's uncommitted work looks like the next agent's work.
function keepStartingText(project, root, baseline, used = { bytes: 0 }) {
  for (const [name, nested] of Object.entries(baseline.repositories || {})) if (nested) keepStartingText(project, path.join(root, name), nested, used);
  for (const [file, hash] of Object.entries(baseline.files)) {
    if (!hash || secretFile(file)) continue;
    const full = path.join(root, file);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory() || stat.size > MAX_TEXT_BYTES) continue;
    // A link's text is its target. A binary file is known to have held no text.
    const text = stat.isSymbolicLink() ? fs.readlinkSync(full) : readText(full) ?? "";
    if (used.bytes + Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) continue;
    used.bytes += Buffer.byteLength(text);
    const target = snapshotFile(project, hash);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(target), ".gitignore"), "*\n");
    const temporary = target + ".tmp-" + process.pid;
    fs.writeFileSync(temporary, zlib.gzipSync(text));
    fs.renameSync(temporary, target);
  }
}

// Taken when the task starts and after each verified step. Work that already
// existed is recorded so it can never be presented as new work.
export function captureBaseline(project, { keepText = true } = {}) {
  const mode = insideGit(project) ? "git" : "files";
  const root = measurementRoot(project, { mode });
  const baseline = mode === "git" ? repositoryBaseline(root) : { mode, commit: null, files: hashes(root, plainFiles(root)) };
  if (keepText) keepStartingText(project, root, baseline);
  return baseline;
}
function repositoryBaseline(root) {
  const commit = headCommit(root);
  const { files: names, links } = scan(root, commit);
  const files = {};
  // Every submodule and nested repository has its own starting point; null means it was not checked out.
  const repositories = {};
  for (const name of new Set([...names, ...links.keys()])) {
    const state = stateOf(root, name, links);
    if (checkedOut(state)) repositories[name] = repositoryBaseline(path.join(root, name));
    else {
      if (links.has(name)) repositories[name] = null;
      if (names.includes(name)) files[name] = state;
    }
  }
  return { mode: "git", commit, files, repositories };
}
// Where a submodule or nested repository stood at the start.
function nestedStart(root, baseline, name) {
  const known = baseline.repositories?.[name];
  if (known) return { commit: known.commit, baseline: known };
  const linked = /^160000 commit ([a-f0-9]+)\t/.exec(git(root, ["--literal-pathspecs", "ls-tree", "-z", baseline.commit, "--", name]))?.[1] || null;
  // A repository that is new here counts as one change; only its uncommitted files are listed.
  return { commit: linked, baseline: { mode: "git", commit: linked || headCommit(path.join(root, name)), files: {} } };
}
const heldEdits = baseline => Object.keys(baseline.files).length > 0 || Object.values(baseline.repositories || {}).some(nested => nested && heldEdits(nested));
function measure(root, baseline, prefix = "") {
  const { files: now, links, hidden } = baseline.mode === "git" ? scan(root, baseline.commit) : { files: plainFiles(root), links: new Map(), hidden: new Set() };
  const listed = new Set([...now, ...Object.keys(baseline.files)]);
  const files = [];
  // Submodules that were checked out or removed since the start: no file was written,
  // but a test result from before says nothing about the project as it is now.
  const checkouts = [];
  const repositories = [{ prefix, root, baseline, hidden }];
  const visited = [];
  for (const file of [...new Set([...listed, ...links.keys(), ...Object.keys(baseline.repositories || {})])].sort()) {
    if (visited.some(name => file.startsWith(name + "/"))) continue;
    const current = stateOf(root, file, links);
    const known = baseline.repositories?.[file];
    if (checkedOut(current)) {
      visited.push(file);
      const start = nestedStart(root, baseline, file);
      const inside = prefix + file + "/";
      if (known === null) checkouts.push([prefix + file, true]);
      if (current !== "commit:" + start.commit) files.push({ file: prefix + file, state: "present", hash: current });
      let nested;
      try { nested = measure(path.join(root, file), start.baseline, inside); }
      catch {
        // The starting commit is gone or too far away. The new commit is listed above;
        // edits that are not committed yet still have to be measured.
        nested = measure(path.join(root, file), { mode: "git", commit: current.slice(7), files: {} }, inside);
      }
      files.push(...nested.files);
      checkouts.push(...nested.checkouts);
      repositories.push(...nested.repositories);
      continue;
    }
    if (known) checkouts.push([prefix + file, false]);
    // A file listed at the start counts only if it differs from its starting content.
    // Emptying a submodule's folder counts as a change only if that discarded edits.
    if (known ? !listed.has(file) && !heldEdits(known) : !listed.has(file) || (Object.hasOwn(baseline.files, file) && baseline.files[file] === current)) continue;
    const gone = current === null || /^(missing|empty):/.test(current);
    files.push({ file: prefix + file, state: gone ? "deleted" : "present", hash: gone && !links.has(file) ? null : current });
  }
  if (files.length > MAX_FILES) throw new Error("Task changes exceed " + MAX_FILES + " files; cannot measure them safely.");
  return { files, checkouts, repositories };
}
// The repository that holds a file, with the file's name inside it.
function locate(changes, file) {
  const home = changes.repositories.filter(item => file.startsWith(item.prefix) && file !== item.prefix).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return { ...home, name: file.slice(home.prefix.length) };
}

export function measureChanges(project, baseline) {
  if (!baseline || !["git", "files"].includes(baseline.mode)) throw new Error("This task has no starting snapshot, so its changes cannot be measured.");
  const { files: changes, checkouts, repositories } = measure(measurementRoot(project, baseline), baseline);
  // Planning produces documents, which do not make their writer an implementer.
  const code = changes.filter(change => !/\.(md|txt|rst|adoc)$/i.test(change.file));
  return { files: changes, repositories, digest: sha(JSON.stringify([changes, checkouts])), code_digest: sha(JSON.stringify(code)) };
}

export const deletionMarker = file => `deleted file: ${file}`;
export const changeMarker = file => `changed file: ${file}`;
// What a file held at the start: its text, null if it did not exist, or undefined if unknown.
function startingText(project, changes, file) {
  const { root, baseline, name } = locate(changes, file);
  if (Object.hasOwn(baseline.files, name)) {
    const hash = baseline.files[name];
    if (hash === null) return null;
    try { return zlib.gunzipSync(fs.readFileSync(snapshotFile(project, hash))).toString("utf8"); }
    catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
  }
  if (baseline.mode !== "git") return null;
  if (run(root, ["cat-file", "-e", `${baseline.commit}:${name}`]).status !== 0) return null;
  const result = run(root, ["cat-file", "blob", `${baseline.commit}:${name}`]);
  if (result.error || result.status !== 0) return undefined;
  return result.stdout.includes("\0") ? "" : result.stdout;
}
const squash = value => value.replace(/\s+/g, " ").trim();
// Check one piece of evidence against the files themselves. `fresh` means the
// quoted text was added or removed by this change, not merely found nearby.
export function inspectEvidence(project, baseline, changes, entry) {
  const quote = squash(entry.quote);
  const file = resolveNamedFile(project, baseline, changes, entry.file);
  const root = fs.realpathSync(measurementRoot(project, baseline));
  const change = changes.files.find(item => item.file === file);
  // Text, null if the file is gone, or undefined if it exists but cannot be read as text.
  let after;
  try {
    const actual = fs.realpathSync(path.join(root, file));
    if (actual.startsWith(root + path.sep)) after = readText(actual) ?? undefined;
  } catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) after = null; }
  const before = change ? startingText(project, changes, file) : undefined;
  if (change?.state === "deleted" && quote === squash(deletionMarker(file))) return { file, fresh: true };
  // Images, empty files, permission changes and withheld files have no new text to quote.
  const unquotable = typeof after !== "string" || !squash(after) || secretFile(file) || (typeof before === "string" && squash(before) === squash(after));
  if (change?.state === "present" && unquotable && quote === squash(changeMarker(file))) return { file, fresh: true };
  // A short quote says little on its own, so it must be the whole file.
  const holds = value => typeof value === "string" && (quote.length >= 8 ? squash(value).includes(quote) : squash(value) === quote);
  if (!quote || (!holds(after) && !holds(before))) return null;
  // Whether it is accepted and whether it is new are separate questions. New or removed
  // means it is known to be on one side and known to be missing from the other.
  const known = before !== undefined && after !== undefined;
  return { file, fresh: Boolean(change) && known && contains(before, quote) !== contains(after, quote) };
}
// A short value such as "22" is not contained in "22.1"; a longer quote or a piece of code is matched as it is.
function contains(value, quote) {
  const text = squash(value || "");
  if (quote.length >= 8 || !/^[\w.+-]+$/.test(quote)) return text.includes(quote);
  return text.split(/[^\w.+-]+/).includes(quote);
}

// Stops once `limit` is exceeded: nothing after that would fit into the patch.
function lineDiff(before, after, limit) {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const lines = [];
  let size = 0;
  // Returns false when the limit is reached. Large files must never be spread into one call.
  const put = (sign, line) => { lines.push(sign + line); size += line.length + 2; return size <= limit; };
  const all = (sign, values) => { for (const line of values) if (!put(sign, line)) return false; return true; };
  const rest = () => {
    if (x.length * y.length > 4e6) return all("-", x) && all("+", y);
    const width = y.length + 1;
    const common = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i -= 1) for (let j = y.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = x[i] === y[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) { if (!put(" ", x[i])) return false; i += 1; j += 1; }
      else if (j >= y.length || (i < x.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) { if (!put("-", x[i++])) return false; }
      else if (!put("+", y[j++])) return false;
    }
    return true;
  };
  if (all(" ", a.slice(Math.max(0, head - 3), head)) && rest()) all(" ", a.slice(a.length - tail, a.length - tail + 3));
  return lines.join("\n");
}
export function readPatch(project, baseline, changes, limit = 160000) {
  const top = measurementRoot(project, baseline);
  const parts = [];
  const committed = new Map();
  let size = 0;
  let truncated = false;
  // The only way into the patch, so whatever does not fit is always reported.
  const add = part => {
    const room = limit - size - (parts.length ? 1 : 0);
    if (part.length > room) truncated = true;
    if (room <= 0) return;
    parts.push(part.slice(0, room));
    size = limit - room + parts.at(-1).length;
  };
  const original = new Map(changes.repositories.map(({ prefix, root, baseline: start }) => [prefix,
    new Set(start.mode === "git" ? git(root, ["ls-tree", "-r", "-z", "--name-only", start.commit]).split("\0") : [])]));
  for (const { file, state, hash } of changes.files) {
    if (truncated) break;
    const { prefix, baseline: start, hidden, name } = locate(changes, file);
    const later = () => committed.set(prefix, [...(committed.get(prefix) || []), name]);
    if (secretFile(file)) add(`${state === "deleted" ? deletionMarker(file) : changeMarker(file)} (content withheld: it may hold secrets)\n`);
    else if (state === "deleted") { add(deletionMarker(file) + "\n"); if (!Object.hasOwn(start.files, name)) later(); }
    else if (!Object.hasOwn(start.files, name) && !hidden.has(name)) {
      if (original.get(prefix).has(name)) later();
      else if (hash.startsWith("commit:")) add(`${changeMarker(file)} (a separate Git repository, new here, at commit ${hash.slice(7)}; read its files)\n`);
      else add(wholeFile(top, file, "new file"));
    } else {
      const before = startingText(project, changes, file);
      const after = readText(path.join(top, file));
      if (typeof before === "string" && after !== null) add(`${changeMarker(file)}\n${lineDiff(before, after, limit)}\n`);
      else add(wholeFile(top, file, before === null ? "new file" : "changed file, shown in full because its earlier text was not recorded"));
    }
  }
  for (const [prefix, names] of committed) {
    const { root, baseline: start } = changes.repositories.find(item => item.prefix === prefix);
    // Bounded path lists keep Windows command lines within their limit.
    for (let i = 0; i < names.length && !truncated; i += 50) {
      add(git(root, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--src-prefix=a/" + prefix, "--dst-prefix=b/" + prefix, start.commit, "--",
        ...names.slice(i, i + 50).map(name => ":(literal)" + name)]));
    }
  }
  return { text: parts.join("\n"), truncated };
}
function wholeFile(root, file, label) {
  const text = readText(path.join(root, file));
  if (text === null) return `${changeMarker(file)} (not a text file)\n`;
  return `${label}: ${file}\n` + text.replace(/\n$/, "").split(/\r?\n/).map(line => "+" + line).join("\n") + "\n";
}

// The package manager a check started, or null for any other command.
export function packageManager(check) {
  const command = String(check.command || "").replace(/\.cmd$/i, "").toLowerCase();
  return ["npm", "pnpm", "yarn", "bun"].includes(command) ? command : null;
}
// The package script a check really ran, whatever ID it was registered under.
// Extra arguments can change what a script does, so those forms are not recognized.
export function executedScript(check) {
  const manager = packageManager(check);
  if (!manager || !Array.isArray(check.args)) return null;
  // Everything after "--" is an argument for the script, never an option of npm. The
  // other managers also pass on what follows the script name.
  const end = check.args.indexOf("--");
  const quiet = value => value === "--silent" || value === "-s";
  const options = end < 0 ? check.args : check.args.slice(0, end);
  const first = options.findIndex(value => !quiet(value));
  const args = manager === "npm" ? [...options.filter(value => !quiet(value)), ...(end < 0 ? [] : check.args.slice(end + 1))]
    : first < 0 ? [] : check.args.slice(first);
  if (["run", "run-script"].includes(args[0])) return args.length === 2 && !args[1].startsWith("-") ? args[1] : null;
  // "bun test" is Bun's own runner, not the package script.
  return args.length === 1 && manager !== "bun" && (args[0] === "test" || (args[0] === "t" && manager !== "yarn")) ? "test" : null;
}
// The command as it was run. npm gives a script the same environment for "run x",
// "run -- x" and "run-script x"; any other difference can change the result.
function invocation(check) {
  const command = packageManager(check) || String(check.command || "");
  const args = (check.args || []).map(String);
  const script = command === "npm" && ["run", "run-script"].includes(args[0]) ? args.slice(args[1] === "--" ? 2 : 1) : [];
  return script.length === 1 && !script[0].startsWith("-") ? [command, "run", script[0]] : [command, ...args];
}
export const executionKey = check => JSON.stringify(invocation(check));
export const describeExecution = check => invocation(check).map(value => /^[^\s"'\\]+$/.test(value) ? value : JSON.stringify(value)).join(" ").slice(0, 500);
// npm init's placeholder is not a test suite and always fails.
export function realTestScripts(scripts) {
  return Object.keys(scripts).filter(name => /^test([:_-].*)?$/.test(name) && !/no test specified/i.test(String(scripts[name])));
}

// Unfinished business is kept outside the bounded logs, under the command that
// really ran. Only a passing run of that same command can remove it.
export function recordOutcome(quality, record, neverStarted) {
  quality.open_checks ??= {};
  const key = executionKey(record);
  if (record.status === "PASS") delete quality.open_checks[key];
  // A missing tool must not hide a failure that the same command already reported.
  else if (!neverStarted || !quality.open_checks[key]) {
    quality.open_checks[key] = { script: record.script, command: record.command, args: record.args, status: record.status, error: record.error, never_started: neverStarted, at: record.at };
  }
}
export function openChecks(quality, scripts) {
  const all = Object.values(quality?.open_checks || {});
  // These can never pass again: the command does not exist, or its script was removed.
  // Blocking would trap the task, so an independent reviewer has to look at them.
  const obsolete = all.filter(check => check.never_started || (executedScript(check) && !Object.hasOwn(scripts, executedScript(check))));
  return { obsolete, blocking: all.filter(check => !obsolete.includes(check)) };
}
export function executionReasons({ job, digest, task, checks, scripts }) {
  const reasons = openChecks(job.quality, scripts).blocking.map(check => `Check '${describeExecution(check)}' last ended ${check.status}. ${check.status === "STALE" && check.error ? check.error : "Fix it, then run that same check again."}`);
  const tests = realTestScripts(scripts);
  const passing = checks.filter(check => check.status === "PASS" && check.source_digest === digest && check.task_digest === task);
  if (tests.length && !passing.some(check => tests.includes(executedScript(check)))) {
    reasons.push(`Tests have not passed on the current code. Run: check-run --task-id ${job.task_id} --script ${tests[0]}`);
  }
  return { reasons, passing };
}

export function validatorRequired(job, digest) {
  return editedByOthers(job, digest) || job.classification !== "SMALL" || job.high_risk === true || Number(job.handoff_seq || 0) > 0
    || (job.quality?.requirements || []).some(requirement => requirement.verification?.method === "manual");
}
function editedByOthers(job, digest) {
  const author = job.implementation?.last_author;
  return job.edited_by_others === true
    || Boolean(author && job.current_agent && job.current_agent !== author && job.holder_digest && job.holder_digest !== digest);
}

// Deterministic part of the gate. `checks` are commands this kit executed itself.
export function proofReasons({ job, project, digest, checks, scripts, baseline = job.proof.baseline, since = "this task started" }) {
  let changes;
  let task;
  try {
    changes = measureChanges(project, baseline);
    task = baseline === job.proof.baseline ? changes.digest : measureChanges(project, job.proof.baseline).digest;
  } catch (error) { return { reasons: [error.message], changes: null }; }
  if (!changes.files.length) return { reasons: [`No project file has changed since ${since}.`], changes };
  const { reasons, passing } = executionReasons({ job, digest, task, checks, scripts });
  const { obsolete } = openChecks(job.quality, scripts);
  return { reasons, changes, passing, obsolete, needsValidator: validatorRequired(job, task) || !passing.length || obsolete.length > 0 };
}
export function validationReasons(job, changes, digest) {
  const id = job.task_id;
  const failure = job.quality?.open_failure;
  if (failure) return [`The independent validator answered ${failure.status}: ${failure.reasons.join(" ")} Fix it, then run: validate-work --task-id ${id}`];
  const validation = job.quality?.work_validation;
  if (!validation) return [`An independent validator has not checked this work. Run: validate-work --task-id ${id}`];
  if (validation.status !== "PASS") return [`The independent validator answered ${validation.status}: ${validation.reasons.join(" ") || validation.summary}`];
  if (validation.change_digest !== changes.digest || validation.source_digest !== digest || validation.contract_digest !== contractDigest(job)) {
    return [`The code, requirements or handoffs changed after validation. Run: validate-work --task-id ${id}`];
  }
  return [];
}
// Failures a reviewer has to judge because running the command again cannot clear them.
export const unrunnableChecks = quality => Object.entries(quality?.open_checks || {}).filter(([, check]) => check.never_started).map(([key]) => key).sort();
// Everything a reviewer was asked to judge. The revision only ever grows, so an
// old approval can never match again.
export function contractDigest(job) {
  return sha(JSON.stringify([job.request || null, job.title, (job.quality?.requirements || []).map(r => [r.id, r.description, r.acceptance]),
    Number(job.handoff_revision || 0), (job.open_items || []).map(item => item.id),
    // An open failure that can still pass blocks completion by itself; the others count only if the reviewer saw them.
    Object.entries(job.quality?.open_checks || {}).map(([key, check]) => [key, check.status, check.error || null]).sort((a, b) => a[0] < b[0] ? -1 : 1)]));
}
export function reportOpenItems(job) {
  // PR reviewers already have to answer every earlier observation, so use that path.
  if (!job.pr_bound || !job.quality) return;
  for (const item of job.open_items || []) {
    if (item.reported) continue;
    item.reported = true;
    job.quality.known_findings ??= [];
    job.quality.known_findings.push({ id: "HANDOFF-" + item.id, kind: "external-observation", reported_status: "FAIL", source: item.from,
      evidence: `${item.from} handed this over as unfinished: ${item.missing}`, at: item.at });
  }
}
