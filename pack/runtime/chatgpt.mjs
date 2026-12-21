#!/usr/bin/env node
// App adapter. Only the ordinary work-progress commands can change a job.
// A checkpoint is a small, untrusted navigation hint, never a job import.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const progress = fileURLToPath(new URL("./work-progress.mjs", import.meta.url));
const [command, ...args] = process.argv.slice(2);
const closed = new Set(["DONE", "CANCELLED"]);
const paused = new Set(["BLOCKED", "WAITING_USER", "WAITING_EXTERNAL", "FAILED"]);
const statuses = new Set([
  "QUEUED", "DISCOVERING", "PLANNING", "IMPLEMENTING", "TESTING", "REVIEWING",
  "FIXING", "VALIDATING", ...closed, ...paused,
]);
const limit = 8192;
const digest = value => createHash("sha256").update(value).digest("hex");
const print = value => console.log(JSON.stringify(value));
const options = { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };

function git(...args) {
  return execFileSync("git", args, options).trimEnd();
}

function scope() {
  const gitDir = git("rev-parse", "--absolute-git-dir");
  const prefix = git("rev-parse", "--show-prefix");
  const origin = spawnSync("git", ["config", "--get", "remote.origin.url"], options);
  // Only expose a GitHub slug. Never copy credentials, local paths or arbitrary remote URLs.
  const url = origin.stdout?.trim().replace(/\/+$/, "");
  const match = url?.match(/^(?:https:\/\/(?:[^/]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+)$/i);
  const repository = match ? match[1].replace(/\.git$/i, "").toLowerCase() : "local-" + digest(gitDir).slice(0, 16);
  const head = git("rev-parse", "--verify", "HEAD");
  const branch = git("branch", "--show-current") || "detached-" + head;
  const key = digest(JSON.stringify([repository, prefix, branch]));
  // Preserve earlier local checkpoint paths while distinguishing changes
  // to a non-GitHub origin in the private ownership record.
  const owner = !match && url ? digest(JSON.stringify([key, url])) : key;
  return { repository, prefix, branch, head, gitDir, owner, dir: path.join(gitDir, "web-kit-chatgpt-" + key) };
}

function taskId(id) {
  if (typeof id !== "string" || !/^[\w.-]{1,120}$/.test(id)) throw new Error("Expected a valid task ID.");
  return id;
}

function dirty() {
  // Ignore generated task state. Never put diffs or file contents into the packet.
  return Boolean(git("status", "--porcelain", "--untracked-files=normal", "--", ".", ":(exclude).agent-core/state"));
}

function jobFor(id) {
  const file = path.join(".agent-core", "state", "jobs", taskId(id) + ".json");
  if (!fs.existsSync(file)) return null;
  const job = JSON.parse(fs.readFileSync(file, "utf8"));
  if (job.task_id !== id || !Number.isSafeInteger(job.revision) || job.revision < 1 ||
      !validStart(job.created_at) || !statuses.has(job.status)) throw new Error("Invalid local job.");
  return job;
}

function validStart(value) {
  return typeof value === "string" && Date.parse(value) > 0;
}

function validate(packet, current) {
  if (!packet || packet.format !== "web-kit-chatgpt-v1" || packet.repository !== current.repository ||
      packet.prefix !== current.prefix || packet.branch !== current.branch) {
    throw new Error("Checkpoint format, repository, project directory or branch mismatch.");
  }
  taskId(packet.task_id);
  if (Buffer.byteLength(JSON.stringify(packet)) > limit ||
      typeof packet.head !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(packet.head) ||
      typeof packet.dirty !== "boolean" || !Number.isSafeInteger(packet.revision) || packet.revision < 1 ||
      (packet.job_created_at !== undefined && !validStart(packet.job_created_at)) ||
      typeof packet.updated_at !== "string" || !Number.isFinite(Date.parse(packet.updated_at)) ||
      typeof packet.title !== "string" || !packet.title.trim() || typeof packet.status !== "string" ||
      !["SMALL", "MEDIUM", "LARGE"].includes(packet.classification) || typeof packet.high_risk !== "boolean" ||
      typeof packet.pr_bound !== "boolean" ||
      (packet.current_agent !== null && typeof packet.current_agent !== "string") ||
      !statuses.has(packet.status) ||
      !Array.isArray(packet.evidence) || packet.evidence.length > 6 || packet.evidence.some(item => typeof item !== "string") ||
      (closed.has(packet.status) ? packet.next_action !== null : typeof packet.next_action !== "string" || !packet.next_action.trim())) {
    throw new Error("Invalid or oversized checkpoint.");
  }
  return packet;
}

function readPacket(file, current) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > limit) throw new Error("Invalid checkpoint file.");
  const packet = validate(JSON.parse(fs.readFileSync(file, "utf8")), current);
  if (path.basename(file) !== packetName(packet)) throw new Error("Task mismatch.");
  return packet;
}

function packetFields(job, { repository, prefix, branch, head }, isDirty) {
  return {
    format: "web-kit-chatgpt-v1", repository, prefix, branch, head, dirty: isDirty,
    task_id: job.task_id, job_created_at: job.created_at, revision: job.revision, updated_at: job.updated_at,
    title: job.title, classification: job.classification, high_risk: job.high_risk, pr_bound: job.pr_bound,
    status: job.status, current_agent: job.current_agent, evidence: [],
    next_action: closed.has(job.status) ? null : job.next_action,
  };
}

function summarize(job, current, isDirty = dirty()) {
  const packet = packetFields(job, current, isDirty);
  // Keep the next action intact, then fill the remaining budget with recent notes.
  for (const { kind, value } of job.evidence.items.slice().reverse()) {
    if (!["start", "update", "reopen", "executed-check"].includes(kind) && !kind.startsWith("cycle:")) continue;
    packet.evidence.unshift(value);
    if (Buffer.byteLength(JSON.stringify(packet)) > limit) packet.evidence.shift();
    if (packet.evidence.length === 6) break;
  }
  return packet;
}

// Each work-progress job has an immutable creation time. Revisions restart
// at 1 when that job is lost and recreated. Order by creation time first so
// a delayed writer from the old job cannot supersede a newer checkpoint.
// Existing v1 checkpoints used only the revision in their filenames.
function packetName(packet) {
  const start = packet.job_created_at ? Date.parse(packet.job_created_at) + "." : "";
  return digest(packet.task_id) + "." + start + packet.revision + ".json";
}

function latestFiles(dir, selection) {
  const wanted = selection && digest(taskId(selection));
  const latest = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const { name } = entry;
    const match = /^([a-f0-9]{64})\.(?:([1-9]\d{0,15})\.)?([1-9]\d{0,15})\.json$/.exec(name);
    if (!match || (wanted && match[1] !== wanted)) continue;
    const start = Number(match[2] ?? 0);
    const revision = Number(match[3]);
    const last = latest.get(match[1]);
    if (!last || start > last.start || (start === last.start && revision > last.revision)) {
      latest.set(match[1], { start, revision, file: path.join(dir, name) });
    }
  }
  return [...latest.values()];
}

class CheckpointConflict extends Error {}

// Native job files survive checkout changes. Give each app task ID an
// immutable owner in this worktree before updating or charging a cycle.
// Keep the marker separate from the checkpoint so a failed first save
// cannot silently move the job to a different branch.
function taskOwner(current, id, claim = false) {
  const owners = path.join(current.gitDir, "web-kit-app-owners");
  if (fs.existsSync(owners) && !fs.lstatSync(owners).isDirectory()) throw new Error("Invalid task ownership directory.");
  const file = path.join(owners, digest(taskId(id)));
  const conflict = new CheckpointConflict("Task ID belongs to another repository, project or branch. Return to its checkout or use a new task ID.");
  if (!fs.existsSync(file)) {
    // Older installations only had branch-specific checkpoint files.
    // A first save on the wrong branch must not adopt one of those jobs.
    for (const entry of fs.readdirSync(current.gitDir, { withFileTypes: true })) {
      if (!/^web-kit-chatgpt-[a-f0-9]{64}$/.test(entry.name) || !entry.isDirectory()) continue;
      const other = path.join(current.gitDir, entry.name);
      if (other !== current.dir && latestFiles(other, id).length) throw conflict;
    }
    if (!claim) return false;
    fs.mkdirSync(owners, { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(file, current.owner, { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  if (!fs.lstatSync(file).isFile() || fs.readFileSync(file, "utf8") !== current.owner) throw conflict;
  return true;
}

function verifyScope(current) {
  const live = scope();
  if (live.dir !== current.dir || live.head !== current.head || live.owner !== current.owner) {
    throw new CheckpointConflict("Repository, branch or HEAD changed. Reconcile the job in the original checkout.");
  }
}

function checkRequirements(previous, settings) {
  const sizes = ["SMALL", "MEDIUM", "LARGE"];
  if ((previous.pr_bound && !settings.pr_bound) || (previous.high_risk && !settings.high_risk) ||
      sizes.indexOf(settings.classification) < sizes.indexOf(previous.classification)) {
    throw new CheckpointConflict("Preserve classification, --high-risk and --pr-bound requirements.");
  }
}

function checkRecovery(previous, settings) {
  if (closed.has(previous.status)) throw new CheckpointConflict("Closed task. Use a new task ID for new work.");
  checkRequirements(previous, settings);
}

// Follow work-progress's first-value convention for both --name and --name=value.
function option(name) {
  const i = args.findIndex(arg => arg === name || arg.startsWith(name + "="));
  if (i < 0) return undefined;
  return args[i] === name ? args[i + 1] : args[i].slice(name.length + 1);
}

function flag(name) {
  return args.some(arg => arg === name || arg.startsWith(name + "="));
}

function checkBudget(current, id, job) {
  // Leave room for mandatory job fields before native tracking writes.
  // Evidence has its own best-effort budget and need not fit up front.
  const now = new Date().toISOString();
  // Only update honors --status and --agent. Cycle ignores --next and
  // can advance the phase or replace the action with a guard message.
  const updating = command === "update";
  const cycling = command === "cycle";
  const preview = packetFields({
    task_id: id, created_at: job?.created_at || now, revision: (job?.revision || 0) + 1, updated_at: now,
    title: job?.title || option("--title") || id,
    classification: job?.classification || option("--classification") || "MEDIUM",
    high_risk: job?.high_risk ?? false, pr_bound: job?.pr_bound ?? false,
    current_agent: (updating && option("--agent")) || job?.current_agent || null,
    status: (updating && option("--status")?.toUpperCase()) || job?.status || "QUEUED",
    next_action: (!cycling && option("--next")) || job?.next_action ||
      "Perform the minimum targeted discovery needed to identify the next safe implementation action.",
  }, current, false);
  let bytes = Buffer.byteLength(JSON.stringify(preview));
  if (cycling) {
    bytes += Math.max(...Array.from(statuses, status => status.length)) - preview.status.length;
    const meta = ["planning", "routing", "prose"].includes(option("--kind")?.toLowerCase());
    if (meta || option("--outcome") === "no-progress") {
      // Includes quotes, the native guard text and its 120-byte action key.
      bytes += Math.max(0, 320 - Buffer.byteLength(JSON.stringify(preview.next_action)));
    }
  }
  if (!preview.title.trim() || (preview.next_action !== null && !preview.next_action.trim()) ||
      bytes > limit) {
    throw new Error("Use a short title, next action and agent name before recording this task.");
  }
}

function prepareChange(current, recovery) {
  if (command === "start" && flag("--force")) {
    throw new Error("ChatGPT start cannot force a replacement. Reconcile the existing task or choose a new task ID.");
  }
  const id = taskId(option("--task-id")?.trim());
  taskOwner(current, id);
  const job = jobFor(id);
  const { dir } = current;
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw new Error("Invalid checkpoint directory.");
  const [previous] = fs.existsSync(dir) ? latestFiles(dir, id) : [];
  if (command !== "start") {
    if (!job) throw new Error("Missing local job. Reconcile before updating.");
    // An ID can outlive its ignored native job. An ownership marker
    // alone cannot establish which checkout created the replacement.
    if (!previous || previous.start !== Date.parse(job.created_at)) {
      throw new Error("Job has no matching app checkpoint. Verify the native job and use save TASK-ID before updating it.");
    }
    checkOrder(current, previous, job);
    checkBudget(current, id, job);
    return id;
  }
  if (job) throw new Error("Local job exists. Reconcile it and save without restarting.");
  checkBudget(current, id, null);
  if (!previous) {
    if (recovery) throw new Error("No local checkpoint to recover. Verify the task before using ordinary start.");
    return id;
  }
  if (!recovery) throw new Error("Missing local job. Run resume, reconcile this task, then use start --recover.");
  checkRecovery(readPacket(previous.file, current), {
    classification: (option("--classification") || "MEDIUM").toUpperCase(),
    high_risk: flag("--high-risk") || option("--risk")?.toLowerCase() === "high",
    pr_bound: flag("--pr-bound"),
  });
  return id;
}

function checkOrder(current, previous, job, repair = false) {
  if (!previous) return;
  const start = Date.parse(job.created_at);
  const conflict = new CheckpointConflict("Checkpoint is newer than this job or conflicts with it. Reconcile the local job first.");
  if (previous.start > start || (previous.start === start && previous.revision > job.revision)) throw conflict;
  let prior;
  try { prior = readPacket(previous.file, current); }
  catch (error) {
    // An explicit save can repair truncated JSON for this exact job and revision.
    if (repair && previous.start === start && previous.revision === job.revision && error instanceof SyntaxError) return;
    throw error;
  }
  if (previous.start < start && start > Date.parse(prior.updated_at)) return checkRecovery(prior, job);
  // Compare with the live job *before* charging a cycle or incrementing an
  // older backup to the revision of a valid checkpoint. Support v1 files.
  if ((previous.start && previous.start !== start) || previous.revision > job.revision ||
      Date.parse(prior.updated_at) > Date.parse(job.updated_at) ||
      (previous.revision === job.revision && (prior.updated_at !== job.updated_at || prior.status !== job.status))) {
    throw conflict;
  }
  checkRequirements(prior, job);
}

function save(current, id) {
  taskOwner(current, id);
  const { dir } = current;
  const job = jobFor(id);
  if (!job) throw new Error("Missing local job.");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Invalid checkpoint directory.");
  const packet = validate(summarize(job, current), current);
  const [previous] = latestFiles(dir, id);
  checkOrder(current, previous, job, command === "save");
  taskOwner(current, id, true);
  const file = path.join(dir, packetName(packet));
  const tmp = file + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(packet), { flag: "wx", mode: 0o600 });
    verifyScope(current);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  if (previous && previous.file !== file) {
    try { fs.rmSync(previous.file, { force: true }); }
    catch { console.error("Older checkpoint retained. The newest revision takes priority."); }
  }
  print(packet);
}

function resume(current, selection) {
  const { dir } = current;
  let packet;
  if (selection === "--stdin") {
    const buffer = Buffer.alloc(limit + 3);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(0, buffer, size, buffer.length - size);
      if (!count) break;
      size += count;
    }
    if (size === buffer.length) throw new Error("Oversized checkpoint.");
    packet = validate(JSON.parse(buffer.toString("utf8", 0, size)), current);
    taskOwner(current, packet.task_id);
  } else {
    if (selection) taskId(selection);
    if (!fs.existsSync(dir)) return print({ result: "none" });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("Invalid checkpoint directory.");
    const candidates = [];
    for (const { file } of latestFiles(dir, selection)) {
      try {
        const item = readPacket(file, current);
        taskOwner(current, item.task_id);
        if (selection || !closed.has(jobFor(item.task_id)?.status ?? item.status)) {
          candidates.push(item);
        }
      } catch (error) {
        if (selection) throw error;
        console.error("Unreadable checkpoint skipped. Verify the local job before saving again.");
      }
    }
    if (!candidates.length) return print({ result: "none" });
    if (candidates.length > 1) return print({ result: "select_task", count: candidates.length,
      tasks: candidates.slice(0, 10).map(p => p.task_id) });
    packet = candidates[0];
  }
  const job = jobFor(packet.task_id);
  const reasons = [];
  if (!job) reasons.push("missing_local_job");
  else if ((packet.job_created_at && packet.job_created_at !== job.created_at) ||
           job.revision !== packet.revision || job.updated_at !== packet.updated_at ||
           job.status !== packet.status || job.title !== packet.title ||
           job.high_risk !== packet.high_risk || job.pr_bound !== packet.pr_bound ||
           job.classification !== packet.classification || job.current_agent !== packet.current_agent ||
           (!closed.has(job.status) && job.next_action !== packet.next_action) ||
           JSON.stringify(summarize(job, current, packet.dirty).evidence) !== JSON.stringify(packet.evidence)) {
    reasons.push("job_changed");
  }
  if (packet.head !== current.head) reasons.push("head_changed");
  if (packet.dirty || dirty()) reasons.push("verify_worktree");
  const status = job?.status ?? packet.status;
  const result = closed.has(status) ? "closed" : paused.has(status) ? "paused" :
    reasons.length ? "reconcile" : "verify";
  print({ result, reasons, checkpoint: packet, ...(reasons.includes("job_changed") && { current_status: status }) });
}

let wroteJob = false;
try {
  if (process.env.WEB_KIT_CONTEXT_SUPERVISOR_ACTIVE === "1" || process.env.WEB_KIT_SESSION_CONTROLLER === "1") {
    throw new Error("Native session owns continuation. Use work-progress directly.");
  }
  const current = scope();
  if (command === "resume" && args.length <= 1) resume(current, args[0]);
  else if (command === "save" && args.length === 1) save(current, args[0]);
  else if (["start", "update", "cycle"].includes(command)) {
    if (args.includes("--help") || args.includes("-h")) throw new Error("Use work-progress.mjs help for task arguments.");
    if (args.some(a => /^--project(=|$)/.test(a))) throw new Error("Run from the project root without --project.");
    const recovery = command === "start" && args[0] === "--recover";
    if (!recovery && args.includes("--recover")) throw new Error("Use start --recover before task arguments.");
    const id = prepareChange(current, recovery);
    if (command !== "start") taskOwner(current, id, true);
    verifyScope(current);
    const run = spawnSync(process.execPath, [progress, command, ...args.slice(recovery ? 1 : 0)], { ...options, maxBuffer: 16 * 1024 * 1024 });
    if (run.error || run.status !== 0) throw run.error || new Error(run.stderr.trim());
    wroteJob = true;
    if (JSON.parse(run.stdout).task_id !== id) throw new CheckpointConflict("Recorded job differs from the selected task.");
    // A rejected start must not reserve an unused task ID. Once a job
    // exists, claim its original scope even if the first save fails.
    if (command === "start") taskOwner(current, id, true);
    save(current, id);
  } else throw new Error("Use resume [TASK|--stdin], save TASK, or start/update/cycle with work-progress arguments.");
} catch (error) {
  const prefix = error instanceof CheckpointConflict ? "ChatGPT checkpoint conflict:" :
    wroteJob ? "Job already recorded. Retry save only:" : "ChatGPT checkpoint:";
  console.error(prefix, error.message);
  process.exitCode = 1;
}
