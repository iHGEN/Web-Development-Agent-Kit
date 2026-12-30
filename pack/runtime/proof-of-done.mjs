// Proof of done: what actually changed since a task started, measured from the
// project itself. Nothing in this file reads a number or a claim typed by an agent.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const MAX_FILES = 5000;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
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
function fileHash(project, relative) {
  const file = path.join(project, relative);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return null; throw error; }
  if (stat.isSymbolicLink()) return "link:" + sha(fs.readlinkSync(file));
  if (stat.isDirectory()) {
    // A submodule or nested repository: its commit and its own edits are the content.
    const state = ["rev-parse HEAD", "status --porcelain"].map(command => spawnSync("git", command.split(" "), { cwd: file, encoding: "utf8", windowsHide: true, timeout: 20000 }).stdout);
    return "directory:" + sha(JSON.stringify(state));
  }
  if (!stat.isFile()) return "other";
  if (stat.size > MAX_HASH_BYTES) return `large:${stat.size}:${stat.mtimeMs}`;
  // The mode is part of the content: making a script executable is a real change.
  return (stat.mode & 0o111 ? "x:" : "") + sha(fs.readFileSync(file));
}
function differsFrom(root, commit) {
  const list = output => output.split("\0").filter(Boolean);
  const changed = list(git(root, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", "-z", commit, "--"]));
  const untracked = list(git(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
  const files = [...new Set([...changed, ...untracked])].filter(file => !kitFile(file)).sort();
  if (files.length > MAX_FILES) throw new Error("Task changes exceed " + MAX_FILES + " files; cannot measure them safely.");
  return files;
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

const snapshotFile = (project, hash) => path.join(project, ".agent-core", "state", "snapshots", hash.replace(/[^a-z0-9]/gi, "-"));
function readText(file, limit = MAX_TEXT_BYTES) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > limit) return null;
    const content = fs.readFileSync(file);
    return content.includes(0) ? null : content.toString("utf8");
  } catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return null; throw error; }
}
// Git cannot return text that was never committed, so keep a bounded copy of it.
// Without this, one agent's uncommitted work looks like the next agent's work.
function keepStartingText(project, root, files) {
  let total = 0;
  for (const [file, hash] of Object.entries(files)) {
    if (!hash || secretFile(file)) continue;
    const text = readText(path.join(root, file));
    if (text === null || (total += Buffer.byteLength(text)) > MAX_SNAPSHOT_BYTES) continue;
    const target = snapshotFile(project, hash);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(target), ".gitignore"), "*\n");
    const temporary = target + ".tmp-" + process.pid;
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, target);
  }
}

// Taken when the task starts and after each verified step. Work that already
// existed is recorded so it can never be presented as new work.
export function captureBaseline(project, { keepText = true } = {}) {
  const baseline = { mode: insideGit(project) ? "git" : "files", commit: null };
  const root = measurementRoot(project, baseline);
  if (baseline.mode === "git") {
    const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000 });
    baseline.commit = head.status === 0 ? head.stdout.trim() : git(root, ["hash-object", "-w", "-t", "tree", "--stdin"], { input: "" }).trim();
  }
  baseline.files = hashes(root, baseline.mode === "git" ? differsFrom(root, baseline.commit) : plainFiles(root));
  if (keepText) keepStartingText(project, root, baseline.files);
  return baseline;
}

export function measureChanges(project, baseline) {
  if (!baseline || !["git", "files"].includes(baseline.mode)) throw new Error("This task has no starting snapshot, so its changes cannot be measured.");
  const root = measurementRoot(project, baseline);
  const now = baseline.mode === "git" ? differsFrom(root, baseline.commit) : plainFiles(root);
  const candidates = [...new Set([...now, ...Object.keys(baseline.files)])].sort();
  const changes = [];
  for (const file of candidates) {
    const current = fileHash(root, file);
    // A file listed at the start counts only if it differs from its starting content.
    if (Object.hasOwn(baseline.files, file) && baseline.files[file] === current) continue;
    changes.push({ file, state: current === null ? "deleted" : "present", hash: current });
  }
  // Planning produces documents, which do not make their writer an implementer.
  const code = changes.filter(change => !/\.(md|txt|rst|adoc)$/i.test(change.file));
  return { files: changes, digest: sha(JSON.stringify(changes)), code_digest: sha(JSON.stringify(code)) };
}

export const deletionMarker = file => `deleted file: ${file}`;
export const changeMarker = file => `changed file: ${file}`;
// What a file held at the start: its text, null if it did not exist, or undefined if unknown.
export function startingText(project, baseline, file) {
  if (Object.hasOwn(baseline.files, file)) {
    const hash = baseline.files[file];
    if (hash === null) return null;
    return readText(snapshotFile(project, hash)) ?? undefined;
  }
  if (baseline.mode !== "git") return null;
  const root = measurementRoot(project, baseline);
  if (spawnSync("git", ["cat-file", "-e", `${baseline.commit}:${file}`], { cwd: root, windowsHide: true, timeout: 20000 }).status !== 0) return null;
  const result = spawnSync("git", ["cat-file", "blob", `${baseline.commit}:${file}`], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 });
  return result.error || result.status !== 0 || result.stdout.includes("\0") ? undefined : result.stdout;
}
const squash = value => value.replace(/\s+/g, " ").trim();
// Check one piece of evidence against the files themselves. `fresh` means the
// quoted text was added or removed by this change, not merely found nearby.
export function inspectEvidence(project, baseline, changes, entry) {
  const quote = squash(entry.quote);
  const file = resolveNamedFile(project, baseline, changes, entry.file);
  const root = fs.realpathSync(measurementRoot(project, baseline));
  const change = changes.files.find(item => item.file === file);
  let after = null;
  try {
    const actual = fs.realpathSync(path.join(root, file));
    if (actual.startsWith(root + path.sep)) after = readText(actual, 8 * 1024 * 1024);
  } catch { /* deleted or missing */ }
  const before = change ? startingText(project, baseline, file) : undefined;
  if (change?.state === "deleted" && quote === squash(deletionMarker(file))) return { file, fresh: true };
  // Images, empty files, permission changes and withheld files have no new text to quote.
  const unquotable = after === null || !squash(after) || secretFile(file) || (typeof before === "string" && squash(before) === squash(after));
  if (change?.state === "present" && unquotable && quote === squash(changeMarker(file))) return { file, fresh: true };
  // A short quote says little on its own, so it must be the whole file.
  const holds = value => typeof value === "string" && (quote.length >= 8 ? squash(value).includes(quote) : squash(value) === quote);
  const now = holds(after);
  const then = holds(before);
  if (!quote || (!now && !then)) return null;
  return { file, fresh: Boolean(change) && (typeof before === "string" ? now !== then : now) };
}

function lineDiff(before, after) {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const lines = a.slice(Math.max(0, head - 3), head).map(line => " " + line);
  if (x.length * y.length > 4e6) lines.push(...x.map(line => "-" + line), ...y.map(line => "+" + line));
  else {
    const width = y.length + 1;
    const common = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i -= 1) for (let j = y.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = x[i] === y[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) { lines.push(" " + x[i]); i += 1; j += 1; }
      else if (j >= y.length || (i < x.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) lines.push("-" + x[i++]);
      else lines.push("+" + y[j++]);
    }
  }
  return [...lines, ...a.slice(a.length - tail, a.length - tail + 3).map(line => " " + line)].join("\n");
}
export function readPatch(project, baseline, changes, limit = 160000) {
  const root = measurementRoot(project, baseline);
  const parts = [];
  const committed = [];
  const original = baseline.mode === "git" ? new Set(git(root, ["ls-tree", "-r", "-z", "--name-only", baseline.commit]).split("\0")) : new Set();
  let size = 0;
  for (const { file, state } of changes.files) {
    if (secretFile(file)) parts.push(`${state === "deleted" ? deletionMarker(file) : changeMarker(file)} (content withheld: it may hold secrets)\n`);
    else if (state === "deleted") { parts.push(deletionMarker(file) + "\n"); if (!Object.hasOwn(baseline.files, file)) committed.push(file); }
    else if (!Object.hasOwn(baseline.files, file)) {
      if (original.has(file)) committed.push(file);
      else parts.push(wholeFile(root, file, "new file"));
    } else {
      const before = startingText(project, baseline, file);
      const after = readText(path.join(root, file), 8 * 1024 * 1024);
      if (typeof before === "string" && after !== null) parts.push(`${changeMarker(file)}\n${lineDiff(before, after)}\n`);
      else parts.push(wholeFile(root, file, before === null ? "new file" : "changed file, shown in full because its earlier text was not recorded"));
    }
    if (parts.length) size += parts.at(-1).length;
    if (size > limit) break;
  }
  // Bounded path lists keep Windows command lines within their limit.
  for (let i = 0; i < committed.length && size <= limit; i += 50) {
    parts.push(git(root, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", baseline.commit, "--",
      ...committed.slice(i, i + 50).map(file => ":(literal)" + file)]));
    size += parts.at(-1).length;
  }
  const patch = parts.join("\n");
  return patch.length > limit ? { text: patch.slice(0, limit), truncated: true } : { text: patch, truncated: false };
}
function wholeFile(root, file, label) {
  const text = readText(path.join(root, file), 8 * 1024 * 1024);
  if (text === null) return `${changeMarker(file)} (not a text file)\n`;
  return `${label}: ${file}\n` + text.replace(/\n$/, "").split(/\r?\n/).map(line => "+" + line).join("\n") + "\n";
}

// The package script a check really ran, whatever ID it was registered under.
// Extra arguments can change what a script does, so those forms are not recognized.
export function executedScript(check) {
  const command = String(check.command || "").replace(/\.cmd$/i, "");
  if (!["npm", "pnpm", "yarn", "bun"].includes(command) || !Array.isArray(check.args)) return null;
  const args = check.args.filter(value => !["--silent", "-s"].includes(value));
  if (["run", "run-script"].includes(args[0])) {
    const rest = args[1] === "--" ? args.slice(2) : args.slice(1);
    return rest.length === 1 && !rest[0].startsWith("-") ? rest[0] : null;
  }
  // "bun test" is Bun's own runner, not the package script.
  return args.length === 1 && command !== "bun" && (args[0] === "test" || (command === "npm" && args[0] === "t")) ? "test" : null;
}
export const describeExecution = check => executedScript(check) ? "npm run " + executedScript(check) : [check.command, ...(check.args || [])].join(" ").slice(0, 500);
// npm init's placeholder is not a test suite and always fails.
export function realTestScripts(scripts) {
  return Object.keys(scripts).filter(name => /^test([:_-].*)?$/.test(name) && !/no test specified/i.test(String(scripts[name])));
}

// Unfinished business is kept outside the bounded logs, under the command that
// really ran. Only a passing run of that same command can remove it.
export function recordOutcome(quality, record, neverStarted) {
  quality.open_checks ??= {};
  const key = executedScript(record) ? "script:" + executedScript(record) : "command:" + JSON.stringify([record.command, record.args]);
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
// Everything a reviewer was asked to judge. The revision only ever grows, so an
// old approval can never match again.
export function contractDigest(job) {
  return sha(JSON.stringify([job.request || null, job.title, (job.quality?.requirements || []).map(r => [r.id, r.description, r.acceptance]),
    Number(job.handoff_revision || 0), (job.open_items || []).map(item => item.id)]));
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
