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
  const match = origin.stdout?.trim().match(/^(?:https:\/\/(?:[^/]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+)$/i);
  const repository = match ? match[1].replace(/\.git$/i, "").toLowerCase() : "local-" + digest(gitDir).slice(0, 16);
  const head = git("rev-parse", "--verify", "HEAD");
  const branch = git("branch", "--show-current") || "detached-" + head;
  const key = digest(JSON.stringify([repository, prefix, branch]));
  return { repository, prefix, branch, head, dir: path.join(gitDir, "web-kit-chatgpt-" + key) };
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
  if (job.task_id !== id || !Number.isSafeInteger(job.revision)) throw new Error("Invalid local job.");
  return job;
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

function summarize(job, { repository, prefix, branch, head }) {
  const packet = {
    format: "web-kit-chatgpt-v1", repository, prefix, branch, head, dirty: dirty(),
    task_id: job.task_id, revision: job.revision, updated_at: job.updated_at,
    title: job.title, classification: job.classification, high_risk: job.high_risk, pr_bound: job.pr_bound,
    status: job.status, current_agent: job.current_agent, evidence: [],
    next_action: closed.has(job.status) ? null : job.next_action,
  };
  // Keep the next action intact, then fill the remaining budget with recent notes.
  for (const { kind, value } of job.evidence.items.slice().reverse()) {
    if (!["start", "update", "reopen", "executed-check"].includes(kind) && !kind.startsWith("cycle:")) continue;
    packet.evidence.unshift(value);
    if (Buffer.byteLength(JSON.stringify(packet)) > limit) packet.evidence.shift();
    if (packet.evidence.length === 6) break;
  }
  return packet;
}

// Distinct job revisions use distinct files. An interrupted or slower writer
// cannot strand a lock or replace a newer revision. Ignore unpublished temps.
function packetName(packet) {
  return digest(packet.task_id) + "." + packet.revision + ".json";
}

function latestFiles(dir, selection) {
  const wanted = selection && digest(taskId(selection));
  const latest = new Map();
  for (const name of fs.readdirSync(dir)) {
    const match = /^([a-f0-9]{64})\.([1-9]\d{0,15})\.json$/.exec(name);
    if (!match || (wanted && match[1] !== wanted)) continue;
    const revision = Number(match[2]);
    if (revision > (latest.get(match[1])?.revision ?? 0)) {
      latest.set(match[1], { revision, file: path.join(dir, name) });
    }
  }
  return [...latest.values()];
}

function save(current, id) {
  const { dir } = current;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Invalid checkpoint directory.");
  const job = jobFor(id);
  if (!job) throw new Error("Missing local job.");
  const packet = validate(summarize(job, current), current);
  const [previous] = latestFiles(dir, id);
  if (previous && previous.revision > packet.revision) throw new Error("Checkpoint is newer than this job.");
  const file = path.join(dir, packetName(packet));
  const tmp = file + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(packet), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  if (previous && previous.revision < packet.revision) {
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
  } else {
    if (selection) taskId(selection);
    if (!fs.existsSync(dir)) return print({ result: "none" });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("Invalid checkpoint directory.");
    const candidates = [];
    for (const { file } of latestFiles(dir, selection)) {
      try {
        const item = readPacket(file, current);
        if (selection || !closed.has(item.status) || (jobFor(item.task_id)?.revision ?? 0) > item.revision) {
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
  else if (job.revision !== packet.revision || job.updated_at !== packet.updated_at ||
           job.status !== packet.status) reasons.push("job_changed");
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
    const run = spawnSync(process.execPath, [progress, command, ...args], { ...options, maxBuffer: 16 * 1024 * 1024 });
    if (run.error || run.status !== 0) throw run.error || new Error(run.stderr.trim());
    wroteJob = true;
    save(current, JSON.parse(run.stdout).task_id);
  } else throw new Error("Use resume [TASK|--stdin], save TASK, or start/update/cycle with work-progress arguments.");
} catch (error) {
  console.error(wroteJob ? "Job already recorded. Retry save only:" : "ChatGPT checkpoint:", error.message);
  process.exitCode = 1;
}
