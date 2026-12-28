// Proof of done: what actually changed since a task started, measured from the
// project itself. Nothing in this file reads a number or a claim typed by an agent.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const MAX_FILES = 5000;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const KIT_PATHS = [".agent-core/", ".agents/", ".specify/", "graphify-out/"];
const SKIP_DIRS = new Set([".git", ".agent-core", ".agents", ".specify", "node_modules", "vendor", "dist",
  "build", "coverage", ".next", ".cache", "graphify-out", ".venv", "target"]);
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const kitFile = file => file === ".agent-kit.json" || KIT_PATHS.some(prefix => file.startsWith(prefix));

function git(project, args, options = {}) {
  const result = spawnSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw new Error("Cannot measure task changes with Git: " + (result.error?.message || result.stderr?.trim() || args[0]));
  return result.stdout;
}
export function insideGit(project) {
  const result = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: project, encoding: "utf8", windowsHide: true, timeout: 5000 });
  return !result.error && result.status === 0 && result.stdout.trim() === "true";
}
function fileHash(project, relative) {
  const file = path.join(project, relative);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return null; throw error; }
  if (stat.isSymbolicLink()) return "link:" + sha(fs.readlinkSync(file));
  if (!stat.isFile()) return "other";
  if (stat.size > MAX_HASH_BYTES) return `large:${stat.size}:${stat.mtimeMs}`;
  // The mode is part of the content: making a script executable is a real change.
  return (stat.mode & 0o111 ? "x:" : "") + sha(fs.readFileSync(file));
}
function differsFrom(project, commit) {
  const list = output => output.split("\0").filter(Boolean);
  const changed = list(git(project, ["diff", "--relative", "--name-only", "--no-renames", "--no-ext-diff", "-z", commit, "--", "."]));
  const untracked = list(git(project, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]));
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

// Taken once, when the task starts. Work that already existed is recorded so it
// can never be presented as work done for this task.
export function captureBaseline(project) {
  if (!insideGit(project)) return { mode: "files", commit: null, files: hashes(project, plainFiles(project)) };
  const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: project, encoding: "utf8", windowsHide: true, timeout: 5000 });
  const commit = head.status === 0 ? head.stdout.trim() : git(project, ["hash-object", "-w", "-t", "tree", "--stdin"], { input: "" }).trim();
  return { mode: "git", commit, files: hashes(project, differsFrom(project, commit)) };
}

export function measureChanges(project, baseline) {
  if (!baseline || !["git", "files"].includes(baseline.mode)) throw new Error("This task has no starting snapshot, so its changes cannot be measured.");
  const now = baseline.mode === "git" ? differsFrom(project, baseline.commit) : plainFiles(project);
  const candidates = [...new Set([...now, ...Object.keys(baseline.files)])].sort();
  const changes = [];
  for (const file of candidates) {
    const current = fileHash(project, file);
    // A file listed at the start counts only if it differs from its starting content.
    if (Object.hasOwn(baseline.files, file) && baseline.files[file] === current) continue;
    changes.push({ file, state: current === null ? "deleted" : "present", hash: current });
  }
  return { files: changes, digest: sha(JSON.stringify(changes)) };
}

export const deletionMarker = file => `deleted file: ${file}`;
// Text that a file held when the task started. Null when that is not known:
// for files already edited by then, only their hash was recorded.
export function startingText(project, baseline, file) {
  if (baseline.mode !== "git" || Object.hasOwn(baseline.files, file)) return null;
  const result = spawnSync("git", ["cat-file", "blob", `${baseline.commit}:./${file}`], { cwd: project, encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 });
  return result.error || result.status !== 0 ? null : result.stdout;
}

export function readPatch(project, baseline, changes, limit = 160000) {
  const parts = changes.files.filter(change => change.state === "deleted").map(change => deletionMarker(change.file) + "\n");
  const added = file => newFile(project, file, Object.hasOwn(baseline.files, file) && baseline.files[file] !== null);
  if (baseline.mode === "git") {
    const tracked = new Set(git(project, ["ls-files", "-z", "--", "."]).split("\0").filter(Boolean));
    const paths = changes.files.map(change => change.file);
    // Bounded path lists keep Windows command lines within their limit.
    for (let i = 0; i < paths.length; i += 50) {
      parts.push(git(project, ["diff", "--relative", "--no-renames", "--no-ext-diff", "--no-textconv", baseline.commit, "--",
        ...paths.slice(i, i + 50).map(file => ":(literal)" + file)]));
    }
    for (const { file, state } of changes.files) if (state === "present" && !tracked.has(file)) parts.push(added(file));
  } else for (const { file, state } of changes.files) if (state === "present") parts.push(added(file));
  const patch = parts.join("\n");
  return patch.length > limit ? { text: patch.slice(0, limit), truncated: true } : { text: patch, truncated: false };
}
function newFile(project, file, existed) {
  const absolute = path.join(project, file);
  if (!fs.lstatSync(absolute).isFile()) return `new non-regular file: ${file}\n`;
  const content = fs.readFileSync(absolute);
  if (content.includes(0)) return `new binary file: ${file} (${content.length} bytes)\n`;
  return (existed ? `changed file, shown in full because its earlier text was not recorded: ${file}\n` : `new file: ${file}\n`) + content.toString("utf8").split("\n").map(line => "+" + line).join("\n") + "\n";
}

// The npm script a check really ran, whatever ID it was registered under.
export function executedScript(check) {
  return ["npm", "npm.cmd"].includes(check.command) && check.args?.length === 3 && check.args[0] === "run" && check.args[1] === "--" ? check.args[2] : null;
}
// npm init's placeholder is not a test suite and always fails.
export function realTestScripts(scripts) {
  return Object.keys(scripts).filter(name => /^test([:_-].*)?$/.test(name) && !/no test specified/i.test(String(scripts[name])));
}
// Notice code edited while someone other than the recorded implementer held the task.
export function trackOwner(job, project, next) {
  const author = job.implementation?.last_author;
  if (!job.proof?.required || !author || next === job.current_agent) return;
  if (job.current_agent === author) job.released_digest = measureChanges(project, job.proof.baseline).digest;
  else if (next === author) {
    if (editedByOthers(job, measureChanges(project, job.proof.baseline).digest)) job.edited_by_others = true;
    delete job.released_digest;
  }
}
function editedByOthers(job, digest) {
  return job.edited_by_others === true || (Boolean(job.released_digest) && job.released_digest !== digest);
}
export function validatorRequired(job, digest) {
  return editedByOthers(job, digest) || job.classification !== "SMALL" || job.high_risk === true || (job.handoffs || []).length > 0
    || (job.quality?.requirements || []).some(requirement => requirement.verification?.method === "manual");
}

// Deterministic part of the gate. `checks` are commands this kit executed itself.
export function proofReasons({ job, project, digest, checks, scripts, baseline = job.proof.baseline, since = "this task started" }) {
  const reasons = [];
  let changes;
  let taskDigest;
  try {
    changes = measureChanges(project, baseline);
    taskDigest = baseline === job.proof.baseline ? changes.digest : measureChanges(project, job.proof.baseline).digest;
  } catch (error) { return { reasons: [error.message], changes: null }; }
  if (!changes.files.length) {
    reasons.push(`No project file has changed since ${since}.`);
    return { reasons, changes };
  }
  const id = job.task_id;
  const failed = checks.filter(check => check.status !== "PASS");
  for (const check of failed) reasons.push(`Check '${check.script}' last ended ${check.status}. ${check.status === "STALE" && check.error ? check.error : "Fix it, then run check-run again."}`);
  const passing = checks.filter(check => check.status === "PASS" && check.source_digest === digest && check.task_digest === taskDigest);
  const tests = realTestScripts(scripts);
  if (tests.length && !passing.some(check => tests.includes(executedScript(check)))) {
    reasons.push(`Tests have not passed on the current code. Run: check-run --task-id ${id} --script ${tests[0]}`);
  }
  return { reasons, changes, passing, needsValidator: validatorRequired(job, taskDigest) || !passing.length };
}
export function validationReasons(job, changes, digest) {
  const id = job.task_id;
  const validation = job.quality?.work_validation;
  if (!validation) return [`An independent validator has not checked this work. Run: validate-work --task-id ${id}`];
  if (validation.status !== "PASS") return [`The independent validator answered ${validation.status}: ${validation.reasons.join(" ") || validation.summary}`];
  if (validation.change_digest !== changes.digest || validation.source_digest !== digest || validation.contract_digest !== contractDigest(job)) {
    return [`The code, requirements or handoffs changed after validation. Run: validate-work --task-id ${id}`];
  }
  return [];
}
// One agent may not build on another agent's step until that step was verified,
// or was openly handed over as unfinished.
export function assertHandoff(job, agent) {
  const previous = job.implementation?.last_author;
  if (!job.proof?.required || !agent || !previous) return;
  if (previous === agent) {
    // Resuming after a handoff means new work, so the old approval no longer covers it.
    const pending = (job.handoffs || []).at(-1);
    if (pending?.from === agent && ["VERIFIED", "UNFINISHED"].includes(pending.status)) pending.status = "SUPERSEDED";
    return;
  }
  const command = `handoff --task-id ${job.task_id} --from ${previous} --to ${agent} --step "<what ${previous} finished>"`;
  const last = (job.handoffs || []).at(-1);
  if (!last || last.from !== previous || last.to !== agent || !["VERIFIED", "UNFINISHED"].includes(last.status)) {
    throw new Error(`${agent} cannot take over from ${previous} yet: the step has not been verified. Run: ${command} (or add --unfinished "<what is missing>"). If ${previous} is still doing the work, record it with --agent ${previous}.`);
  }
}
export function contractDigest(job) {
  return sha(JSON.stringify([job.request || null, job.title, (job.quality?.requirements || []).map(r => [r.id, r.description, r.acceptance]),
    (job.handoffs || []).filter(handoff => handoff.status !== "REJECTED").map(handoff => [handoff.id, handoff.status])]));
}
// Work that one agent openly passed on as unfinished. The final reviewer must answer each item.
export function openItems(job) {
  return (job.handoffs || []).filter(handoff => handoff.missing);
}
export function reportOpenItems(job) {
  // PR reviewers already have to answer every earlier observation, so use that path.
  if (!job.pr_bound || !job.quality) return;
  for (const item of openItems(job)) {
    if (item.reported) continue;
    item.reported = true;
    job.quality.known_findings ??= [];
    job.quality.known_findings.push({ id: "HANDOFF-" + item.id, kind: "external-observation", reported_status: "FAIL", source: item.from,
      evidence: `${item.from} handed this over as unfinished: ${item.missing}`, at: item.at });
  }
}
