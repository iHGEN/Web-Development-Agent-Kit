#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { captureReviewBoundary, hasTaskReviewActivity, publishReviewBoundary, stageNativeReviewOutput } from "./task-handoff.mjs";

const TERMINAL_JOB_STATUSES = new Set(["DONE", "BLOCKED", "WAITING_USER", "WAITING_EXTERNAL", "FAILED", "CANCELLED"]);
const MAX_UNTRACKED_FILES = 200;
const MAX_UNTRACKED_BYTES_PER_FILE = 64 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 512 * 1024;
const MAX_CHANGED_PATHS = 250;
const MAX_PATH_FINGERPRINT_BYTES = 64 * 1024;

function readAllStdin() {
  try { return fs.readFileSync(0, "utf8"); }
  catch { return ""; }
}

function readJsonText(text, fallback = null) {
  try { return JSON.parse(text); }
  catch { return fallback; }
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return fallback; }
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function hash(value) {
  const input = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ""), "utf8");
  return crypto.createHash("sha256").update(input).digest("hex");
}

function decodeJsonEnv(name, fallback = null) {
  const raw = process.env[name];
  if (!raw) return fallback;
  try { return JSON.parse(Buffer.from(raw, "base64").toString("utf8")); }
  catch { return fallback; }
}

function statePaths() {
  const project = path.resolve(process.env.WEB_KIT_PROJECT_ROOT || process.cwd());
  const supervisorId = process.env.WEB_KIT_SUPERVISOR_ID || "unknown";
  const root = path.join(project, ".agent-core", "state", "context-rollover");
  return {
    project,
    supervisorId,
    root,
    telemetry: path.join(root, "telemetry", `${supervisorId}.json`),
    request: path.join(root, "requests", `${supervisorId}.json`),
    turnState: path.join(root, "turns", `${supervisorId}.json`),
    jobs: path.join(project, ".agent-core", "state", "jobs"),
    workProgress: path.join(project, ".agent-core", "bin", "work-progress.mjs"),
  };
}

function currentLaunch(provider) {
  const launchId = process.env.WEB_KIT_LAUNCH_ID;
  // Legacy bridge callers have no generation binding. New supervisors always
  // supply one; their old callbacks must not write telemetry or another job.
  if (!launchId) return true;
  const paths = statePaths();
  const controller = readJson(path.join(paths.root, "supervisors", `${paths.supervisorId}.json`));
  if (controller?.schema_version !== 2 || controller.status !== "running"
    || controller.launch_id !== launchId || controller.supervisor_id !== paths.supervisorId
    || controller.provider !== provider || controller.project !== paths.project
    || !Number.isSafeInteger(controller.pid) || controller.pid <= 0) return false;
  try { process.kill(controller.pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

function threshold() {
  const value = Number(process.env.WEB_KIT_CONTEXT_THRESHOLD || 50);
  return Number.isFinite(value) ? Math.max(10, Math.min(90, value)) : 50;
}

function numeric(obj, ...keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

function usageInputTokens(usage) {
  if (!usage || typeof usage !== "object") return null;
  const direct = numeric(usage, "input_tokens", "inputTokens");
  const cacheRead = numeric(usage, "cache_read_input_tokens", "cacheReadInputTokens") || 0;
  const cacheCreate = numeric(usage, "cache_creation_input_tokens", "cacheCreationInputTokens") || 0;
  if (direct === null) return null;
  return direct + cacheRead + cacheCreate;
}

function walkObject(value, visitor, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) walkObject(item, visitor, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  visitor(value);
  for (const child of Object.values(value)) walkObject(child, visitor, depth + 1);
}

function tailText(file, maxBytes = 2 * 1024 * 1024) {
  const stat = fs.statSync(file);
  const length = Math.min(maxBytes, stat.size);
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, stat.size - length);
    return buffer.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function findCodexSessionFile(threadId) {
  const codexHome = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(os.homedir(), ".codex");
  const root = path.join(codexHome, "sessions");
  if (!fs.existsSync(root)) return null;
  const stack = [root];
  let newest = null;
  let visited = 0;
  while (stack.length && visited < 20000) {
    const current = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      visited += 1;
      if (visited >= 20000) break;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      if (threadId && entry.name.includes(threadId)) return full;
      try {
        const stat = fs.statSync(full);
        if (!newest || stat.mtimeMs > newest.mtimeMs) newest = { file: full, mtimeMs: stat.mtimeMs };
      } catch {}
    }
  }
  return newest?.file || null;
}

// A context-window percentage or last request size cannot establish consumption.
// Only consecutive, complete cumulative counters from the same session can.
function tokenTotals(input, output) {
  return Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0
    ? { input, output } : null;
}

function codexContext(threadId) {
  const file = findCodexSessionFile(threadId);
  if (!file) return null;
  const lines = tailText(file).split(/\r?\n/).filter(Boolean).reverse();
  // Session lookup may fall back to a different thread for legacy context
  // reporting. Never attribute another thread's tokens to this job.
  const exact = typeof threadId === "string" && threadId && path.basename(file).endsWith("-" + threadId + ".jsonl");
  let totals;
  for (const line of lines) {
    const event = readJsonText(line, null);
    if (!event) continue;
    if (exact && totals === undefined && event.type === "event_msg") {
      const payload = event.payload;
      if (payload?.type === "token_count") {
        const total = payload.info?.total_token_usage ?? payload.total_token_usage;
        totals = tokenTotals(total?.input_tokens, total?.output_tokens);
      } else if (payload?.type === "task_started") totals = null;
    }
    let found = null;
    walkObject(event, (obj) => {
      if (found) return;
      const pct = numeric(obj?.context_window, "used_percentage") ?? numeric(obj, "context_used_percent", "context_used_percentage");
      if (pct !== null) {
        found = { percent: Math.max(0, Math.min(100, pct)), source: "codex-session-percent", session_file: file };
        return;
      }
      const window = numeric(obj, "model_context_window", "context_window_size", "contextWindow");
      const usage = obj.last_token_usage || obj.lastTokenUsage || obj.current_usage;
      const input = usageInputTokens(usage);
      if (window && input !== null) {
        found = {
          percent: Math.max(0, Math.min(100, (input / window) * 100)),
          source: "codex-session-token-count",
          context_window: window,
          input_tokens: input,
          session_file: file,
        };
      }
    });
    if (found) return { ...found, totals };
  }
  return totals ? { totals } : null;
}

function writeTelemetryAndMaybeRequest(provider, sessionId, percent, source, extra = {}, boundarySource = null) {
  const paths = statePaths();
  if (!Number.isFinite(percent)) return;
  const telemetry = {
    schema_version: 1,
    supervisor_id: paths.supervisorId,
    project: paths.project,
    launch_id: process.env.WEB_KIT_LAUNCH_ID || null,
    provider,
    session_id: sessionId || null,
    used_percentage: Math.max(0, Math.min(100, percent)),
    source,
    observed_at: new Date().toISOString(),
    ...extra,
  };
  atomicWrite(paths.telemetry, telemetry);
  if (boundarySource && !hasTaskReviewActivity() && telemetry.used_percentage >= threshold()) {
    atomicWrite(paths.request, {
      ...telemetry,
      threshold_percent: threshold(),
      reason: "context-threshold",
      safe_boundary: true,
      boundary_source: boundarySource,
      requested_at: new Date().toISOString(),
    });
  }
}

function gitRun(project, args) {
  const result = spawnSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true });
  return !result.error && result.status === 0 ? String(result.stdout || "") : "";
}

function managedStatePath(file) {
  const normalized = String(file || "").replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized.startsWith(".agent-core/state/") || normalized.startsWith(".agent-core/security-reviews/");
}

function filteredStatus(project) {
  return gitRun(project, ["status", "--porcelain=v1", "--untracked-files=all"])
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((line) => {
      const file = line.slice(3).replace(/^"|"$/g, "");
      return !managedStatePath(file);
    });
}

function boundedUntrackedFingerprint(project) {
  const root = path.resolve(project);
  const files = gitRun(project, ["ls-files", "--others", "--exclude-standard"])
    .split(/\r?\n/)
    .map((file) => file.trim())
    .filter(Boolean)
    .filter((file) => !managedStatePath(file))
    .sort()
    .slice(0, MAX_UNTRACKED_FILES);
  const records = [];
  let totalBytes = 0;
  for (const relative of files) {
    const absolute = path.resolve(project, relative);
    if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) continue;
    let stat;
    try { stat = fs.lstatSync(absolute); } catch { continue; }
    if (!stat.isFile()) {
      records.push(`${relative}|non-regular`);
      continue;
    }
    const remaining = Math.max(0, MAX_UNTRACKED_TOTAL_BYTES - totalBytes);
    if (!remaining) {
      records.push(`${relative}|${stat.size}|total-limit`);
      continue;
    }
    const captureBytes = Math.min(stat.size, MAX_UNTRACKED_BYTES_PER_FILE, remaining);
    let bytes = Buffer.alloc(0);
    try {
      const fd = fs.openSync(absolute, "r");
      try {
        bytes = Buffer.alloc(captureBytes);
        const read = fs.readSync(fd, bytes, 0, captureBytes, 0);
        bytes = bytes.subarray(0, read);
      } finally { fs.closeSync(fd); }
    } catch {
      records.push(`${relative}|${stat.size}|unreadable`);
      continue;
    }
    totalBytes += bytes.length;
    records.push(`${relative}|${stat.size}|${bytes.length}|${hash(bytes)}`);
  }
  return hash(records.join("\n"));
}

function repositoryFingerprint(project) {
  if (gitRun(project, ["rev-parse", "--is-inside-work-tree"]).trim() !== "true") return null;
  const pathspec = ["--", ".", ":(exclude).agent-core/state/**", ":(exclude).agent-core/security-reviews/**"];
  const diff = gitRun(project, ["diff", "--no-ext-diff", "--binary", ...pathspec]);
  const staged = gitRun(project, ["diff", "--cached", "--no-ext-diff", "--binary", ...pathspec]);
  const status = filteredStatus(project).join("\n");
  const untracked = boundedUntrackedFingerprint(project);
  const head = gitRun(project, ["rev-parse", "HEAD"]).trim();
  return hash(`${head}\n--status--\n${status}\n--diff--\n${diff}\n--staged--\n${staged}\n--untracked--\n${untracked}`);
}

function changedRepositoryPaths(project) {
  const pathspec = ["--", ".", ":(exclude).agent-core/state/**", ":(exclude).agent-core/security-reviews/**"];
  const tracked = gitRun(project, ["diff", "--name-only", ...pathspec]);
  const staged = gitRun(project, ["diff", "--cached", "--name-only", ...pathspec]);
  const untracked = gitRun(project, ["ls-files", "--others", "--exclude-standard"]);
  return [...new Set(`${tracked}\n${staged}\n${untracked}`.split(/\r?\n/)
    .map((file) => file.trim())
    .filter(Boolean)
    .filter((file) => !managedStatePath(file)))]
    .sort()
    .slice(0, MAX_CHANGED_PATHS);
}

function pathContentFingerprint(project, relative) {
  const root = path.resolve(project);
  const absolute = path.resolve(project, relative);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) return "outside-project";
  let stat;
  try { stat = fs.lstatSync(absolute); }
  catch { return "missing"; }
  if (stat.isSymbolicLink()) {
    try { return `symlink:${fs.readlinkSync(absolute)}`; }
    catch { return "symlink:unreadable"; }
  }
  if (!stat.isFile()) return `non-file:${stat.mode}`;
  const firstLength = Math.min(stat.size, MAX_PATH_FINGERPRINT_BYTES);
  const lastLength = stat.size > MAX_PATH_FINGERPRINT_BYTES ? Math.min(MAX_PATH_FINGERPRINT_BYTES, stat.size - firstLength) : 0;
  let fd;
  try {
    fd = fs.openSync(absolute, "r");
    const first = Buffer.alloc(firstLength);
    if (firstLength) fs.readSync(fd, first, 0, firstLength, 0);
    let last = Buffer.alloc(0);
    if (lastLength) {
      last = Buffer.alloc(lastLength);
      fs.readSync(fd, last, 0, lastLength, stat.size - lastLength);
    }
    return hash(Buffer.concat([Buffer.from(`${stat.size}|`, "utf8"), first, last]));
  } catch {
    return `unreadable:${stat.size}`;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function repositoryPathFingerprints(project) {
  const result = {};
  for (const relative of changedRepositoryPaths(project)) result[relative] = pathContentFingerprint(project, relative);
  return result;
}

function changedPathsSince(previous, current, repositoryChanged) {
  const before = previous && typeof previous === "object" ? previous : {};
  const after = current && typeof current === "object" ? current : {};
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((file) => before[file] !== after[file])
    .sort();
  if (repositoryChanged && !paths.length) return ["<unknown-repository-delta>"];
  return paths;
}

function isPlanningArtifact(file) {
  const normalized = String(file || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (!normalized || normalized.startsWith("<")) return false;
  const base = normalized.split("/").pop();
  if (["plan.md", "plan.txt", "implementation-plan.md", "design.md", "technical-design.md", "solution-design.md", "architecture.md"].includes(base)) return true;
  if (/\.(?:plan|design|architecture|adr)\.md$/.test(base)) return true;
  return ["docs/plans/", "docs/design/", "docs/architecture/", "docs/adr/", "docs/adrs/", ".agent-core/plans/", ".agent-core/design/"].some((prefix) => normalized.startsWith(prefix));
}

function validTaskId(taskId) {
  const value = String(taskId || "");
  return value.length > 0 && value.length <= 120 && /^[a-zA-Z0-9._-]+$/.test(value);
}

function activeJobById(paths, taskId) {
  if (!validTaskId(taskId)) return null;
  const file = path.join(paths.jobs, `${taskId}.json`);
  const job = readJson(file, null);
  if (!job || TERMINAL_JOB_STATUSES.has(String(job.status || "").toUpperCase())) return null;
  return { file, job };
}

function latestActiveJob(paths) {
  if (!fs.existsSync(paths.jobs)) return null;
  let latest = null;
  for (const name of fs.readdirSync(paths.jobs)) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(paths.jobs, name);
    const job = readJson(file, null);
    if (!job || TERMINAL_JOB_STATUSES.has(String(job.status || "").toUpperCase())) continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch {}
    if (!latest || mtimeMs > latest.mtimeMs) latest = { file, job, mtimeMs };
  }
  return latest;
}

function activeJobForObservation(paths, observation) {
  return activeJobById(paths, observation?.task_id) || latestActiveJob(paths);
}

function planGateReady(job) {
  if (!job?.governance?.plan_required) return true;
  const min = Number(job.governance.min_plan_bullets ?? (job.classification === "MEDIUM" && !job.high_risk ? 3 : 1));
  const max = Number(job.governance.max_plan_bullets ?? 20);
  const bullets = Number(job.plan?.bullets || 0);
  if (bullets < min || bullets > max || job.plan?.status !== "APPROVED") return false;
  if (!job.governance.plan_validator_required) return true;
  return job.plan?.validator?.status === "APPROVED"
    && Boolean(job.plan?.validator?.source)
    && Number(job.plan?.validator?.plan_version) === Number(job.plan?.version || 0);
}

function invokeWorkProgress(paths, job, kind, evidence, usage) {
  if (!fs.existsSync(paths.workProgress) || !job?.task_id) return false;
  const result = spawnSync(process.execPath, [
    paths.workProgress,
    "cycle",
    "--task-id", String(job.task_id),
    "--expected-instance", job.instance_id ?? "legacy",
    ...(kind ? ["--kind", kind] : ["--usage-only"]),
    "--project", paths.project,
    ...(evidence ? ["--evidence", evidence] : []),
    ...(usage ? ["--input-tokens", String(usage.input), "--output-tokens", String(usage.output)] : []),
  ], {
    cwd: paths.project,
    encoding: "utf8",
    windowsHide: true,
    stdio: "ignore",
  });
  return !result.error && result.status === 0;
}

// The job lock protects individual writes, but two provider processes can
// otherwise compute and bill overlapping intervals from the same turn state.
// Serialize only the supervisor's bookkeeping, never the user's hook.
function withTurnLock(action) {
  const paths = statePaths();
  if (!fs.existsSync(paths.workProgress)) return action();
  const lock = paths.turnState + ".lock";
  const owner = { host: os.hostname(), pid: process.pid, id: crypto.randomUUID() };
  const candidate = lock + "." + owner.id;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 10000;
  fs.mkdirSync(candidate, { recursive: true });
  try {
    fs.writeFileSync(path.join(candidate, "owner.json"), JSON.stringify(owner), { flag: "wx" });
    for (;;) {
      try { fs.renameSync(candidate, lock); break; }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code) || Date.now() >= deadline) throw error;
        const held = readJson(path.join(lock, "owner.json"));
        if (held?.host === owner.host && Number.isSafeInteger(held.pid) && held.pid > 0
          && typeof held.id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(held.id)) {
          try { process.kill(held.pid, 0); }
          catch (failure) {
            // All contenders for one dead owner must target the same
            // nonempty tombstone. A later crash gets its own directory.
            if (failure.code === "ESRCH") {
              const current = readJson(path.join(lock, "owner.json"));
              if (current?.id !== held.id || current.pid !== held.pid || current.host !== held.host) continue;
              try { fs.renameSync(lock, lock + ".dead." + held.id); continue; } catch {}
            }
          }
        }
        Atomics.wait(wait, 0, 0, 20);
      }
    }
    try { return action(); }
    finally { fs.renameSync(lock, candidate); }
  } finally { fs.rmSync(candidate, { recursive: true, force: true }); }
}

function captureProviderTurn(provider, sessionId, turnKey) {
  const paths = statePaths();
  if (!turnKey || !fs.existsSync(paths.workProgress)) return null;
  const { pending_notify, ...observation } = readJson(paths.turnState) ?? {};
  const active = activeJobForObservation(paths, observation);
  const launch = process.env.WEB_KIT_LAUNCH_ID || null;
  const sameSession = sample => sessionId && sample?.session_id === sessionId
    && sample.provider === provider && sample.launch_id === launch;
  // An overtaken notification can supply the first reliable baseline after
  // a session change or gap. Keep a continuous same-job interval intact so
  // the later cumulative sample covers both turns, less any manual usage.
  const pending = pending_notify?.sample;
  if (sameSession(pending) && active && pending.task_id === active.job.task_id
    && (pending.job_instance_id !== (active.job.instance_id ?? null)
      || !sameSession(observation) || observation.task_id !== pending.task_id
      || !observation.token_baseline || observation.token_baseline.gap
      || !pending.token_baseline || pending.token_baseline.gap)) {
    Object.assign(observation, pending);
  }
  if (sameSession(observation) && observation.last_turn_key === turnKey) return null;
  const previous = sameSession(observation) && active && observation.task_id === active.job.task_id ? observation.token_baseline : null;
  return { provider, sessionId, turnKey, paths, observation, active, launch, previous };
}

function tokenBaseline(previous, totals) {
  // A gap or a delayed callback cannot lower the high water mark.
  if (totals && (!previous || (totals.input >= previous.input && totals.output >= previous.output))) return totals;
  return previous ? { ...previous, gap: true } : null;
}

function reserveCodexSample(turn, totals) {
  const { sessionId, turnKey, paths, observation, active, launch, previous } = turn;
  const id = crypto.randomUUID();
  const sample = {
    provider: "codex", session_id: sessionId, launch_id: launch, last_turn_key: turnKey,
    task_id: active?.job.task_id ?? null, job_instance_id: active?.job.instance_id ?? null,
    job_tokens: tokenTotals(active?.job.metrics?.reported_input_tokens, active?.job.metrics?.reported_output_tokens),
    job_ai_cycles: Number(active?.job.metrics?.ai_cycles || 0),
    token_baseline: tokenBaseline(previous, totals),
  };
  const pending = { id, sample };
  atomicWrite(paths.turnState, { ...observation, pending_notify: pending });
  return pending;
}

function recordProviderTurn(turn, totals = null) {
  if (!turn) return;
  const { provider, sessionId, turnKey, paths, observation, active, launch, previous } = turn;
  const fingerprint = repositoryFingerprint(paths.project);
  const currentPathFingerprints = repositoryPathFingerprints(paths.project);
  const previousFingerprint = observation.repository_fingerprint || null;
  const previousPathFingerprints = observation.repository_path_fingerprints || {};
  const job = active?.job || null;
  const jobId = job?.task_id || null;
  const currentCycles = Number(job?.metrics?.ai_cycles || 0);
  const sameTask = Boolean(jobId && observation.task_id === jobId);
  const instance = job?.instance_id ?? null;
  const sameJob = sameTask && (observation.job_instance_id ?? null) === instance;
  const providerAlreadyRecordedCycle = sameJob
    && Number.isFinite(Number(observation.job_ai_cycles))
    && currentCycles > Number(observation.job_ai_cycles);
  const baseline = tokenBaseline(previous, totals);
  // A manual cycle can include either, both or neither token counter. Only
  // credit the part of this provider interval that has not yet been reported.
  const prior = sameJob ? observation.job_tokens : { input: 0, output: 0 };
  const manualInput = prior ? Math.max(0, (job?.metrics?.reported_input_tokens ?? 0) - prior.input) : 0;
  const manualOutput = prior ? Math.max(0, (job?.metrics?.reported_output_tokens ?? 0) - prior.output) : 0;
  const usage = baseline && !baseline.gap && previous && !previous.gap && (prior || !providerAlreadyRecordedCycle)
    ? tokenTotals(
      Math.max(0, totals.input - previous.input - manualInput),
      Math.max(0, totals.output - previous.output - manualOutput)
    ) : null;
  const record = (kind, evidence = "") => invokeWorkProgress(paths, job, kind, evidence, usage);
  const repositoryChanged = Boolean(previousFingerprint && fingerprint && previousFingerprint !== fingerprint);
  const changedPaths = changedPathsSince(previousPathFingerprints, currentPathFingerprints, repositoryChanged);
  const planningArtifactsOnly = repositoryChanged && changedPaths.length > 0 && changedPaths.every(isPlanningArtifact);
  const pendingGovernanceDelta = Boolean(
    repositoryChanged
    && observation.pending_repository_fingerprint
    && observation.pending_repository_fingerprint === fingerprint
    && observation.governance_violation
  );

  let recorded = false;
  let attempted = false;
  let governanceViolation = null;

  if (job && sameJob && !providerAlreadyRecordedCycle && previousFingerprint && fingerprint) {
    const status = String(job.status || "").toUpperCase();

    if (pendingGovernanceDelta) {
      attempted = true;
      if (!planGateReady(job)) {
        governanceViolation = {
          ...observation.governance_violation,
          status,
          changed_paths: changedPaths,
          message: "The previously blocked repository delta is still pending because the required plan/validator gate is not approved.",
          pending_repository_fingerprint: fingerprint,
          detected_at: new Date().toISOString(),
        };
      } else {
        recorded = record("implementation", `automatic ${provider} safe-turn evidence: previously blocked repository delta now allowed by governance`);
      }
    } else if (repositoryChanged && !planGateReady(job)) {
      if (status === "PLANNING" && planningArtifactsOnly) {
        attempted = true;
        recorded = record("planning");
      } else {
        attempted = true;
        governanceViolation = {
          type: "PRE_APPROVAL_REPOSITORY_DELTA",
          task_id: jobId,
          status,
          changed_paths: changedPaths,
          message: "Repository source changed before the required plan/validator gate was approved. Only recognized planning/design artifacts may change during PLANNING; the prior repository fingerprint is preserved so this delta remains pending.",
          pending_repository_fingerprint: fingerprint,
          detected_at: new Date().toISOString(),
        };
      }
    } else if (repositoryChanged) {
      attempted = true;
      if (status === "PLANNING" && planningArtifactsOnly) {
        recorded = record("planning");
      } else {
        recorded = record("implementation", `automatic ${provider} safe-turn evidence: repository diff/status changed`);
      }
    } else if (status === "PLANNING") {
      attempted = true;
      recorded = record("planning");
    } else if (status === "IMPLEMENTING") {
      attempted = true;
      recorded = record("prose");
    }
  }

  if (attempted && !recorded && repositoryChanged && !governanceViolation) {
    governanceViolation = {
      type: "PROGRESS_RECORDING_FAILED",
      task_id: jobId,
      status: String(job?.status || "").toUpperCase(),
      changed_paths: changedPaths,
      message: "Repository changed, but the progress engine rejected or failed to record the cycle. The previous fingerprint is preserved for retry.",
      pending_repository_fingerprint: fingerprint,
      detected_at: new Date().toISOString(),
    };
  }

  // A turn can consume tokens without providing evidence of any new work.
  // A successful cycle already stored its usage in the same job write.
  const accounted = recorded || !usage || !(usage.input || usage.output) || record(null);
  const refreshed = active?.file ? readJson(active.file, job) : job;
  // A rejected write for a replaced task belongs to the old instance.
  // Consume its session interval so the next callback cannot bill it again.
  const replaced = (refreshed?.instance_id ?? null) !== instance;
  const shouldPreserveFingerprint = Boolean(repositoryChanged && attempted && !recorded);
  atomicWrite(paths.turnState, {
    schema_version: 3,
    supervisor_id: paths.supervisorId,
    provider,
    session_id: sessionId || null,
    last_turn_key: turnKey,
    launch_id: launch,
    token_baseline: accounted || replaced ? baseline : previous,
    job_tokens: accounted ? tokenTotals(refreshed?.metrics?.reported_input_tokens, refreshed?.metrics?.reported_output_tokens) : prior,
    task_id: refreshed?.task_id || jobId,
    job_instance_id: instance,
    job_ai_cycles: Number(refreshed?.metrics?.ai_cycles || currentCycles),
    repository_fingerprint: shouldPreserveFingerprint ? previousFingerprint : fingerprint,
    repository_path_fingerprints: shouldPreserveFingerprint ? previousPathFingerprints : currentPathFingerprints,
    pending_repository_fingerprint: shouldPreserveFingerprint ? fingerprint : null,
    pending_changed_paths: shouldPreserveFingerprint ? changedPaths : [],
    automatic_cycle_recorded: recorded,
    governance_violation: governanceViolation,
    observed_at: new Date().toISOString(),
  });
}

function runOriginalCodexNotify(rawEvent) {
  const original = decodeJsonEnv("WEB_KIT_ORIGINAL_CODEX_NOTIFY_B64", null);
  if (!Array.isArray(original) || !original.length) return;
  try {
    spawnSync(String(original[0]), [...original.slice(1).map(String), rawEvent], {
      stdio: "ignore",
      windowsHide: true,
      shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(String(original[0])),
    });
  } catch {}
}

function runOriginalClaudeStatusline(rawInput) {
  const original = decodeJsonEnv("WEB_KIT_ORIGINAL_CLAUDE_STATUSLINE_B64", null);
  const command = typeof original === "string" ? original : original?.command;
  if (!command) return false;
  try {
    const result = spawnSync(command, [], {
      shell: true,
      input: rawInput,
      encoding: "utf8",
      windowsHide: true,
      timeout: 1500,
    });
    if (!result.error && result.status === 0 && result.stdout) {
      process.stdout.write(result.stdout);
      return true;
    }
  } catch {}
  return false;
}

function codexNotify() {
  const raw = process.argv[3] || "{}";
  const event = readJsonText(raw, {});
  const threadId = event["thread-id"] || event.thread_id || null;
  const complete = event.type === "agent-turn-complete";
  // Observe the task/receipt before any slow context scan or original hook.
  // An earlier turn's delayed callback cannot consume work staged later.
  // Persist a completed structured final response before slow user hooks; the
  // review completion boundary still requires the authentic native event.
  if (complete && currentLaunch("codex")) stageNativeReviewOutput("codex", threadId, event["last-assistant-message"]);
  const observation = complete ? captureReviewBoundary("codex", threadId, "codex-agent-turn-complete") : null;
  const inputMessages = Array.isArray(event["input-messages"]) ? event["input-messages"].slice(-8) : [];
  const lastAssistant = typeof event["last-assistant-message"] === "string" ? event["last-assistant-message"].slice(-12000) : "";
  const turn = event["turn-id"] || event.turn_id || [inputMessages, lastAssistant];
  const turnKey = hash(JSON.stringify([threadId, turn]));
  const hook = Boolean(process.env.WEB_KIT_ORIGINAL_CODEX_NOTIFY_B64);
  let progress, context, pending;
  const capture = () => {
    if (currentLaunch("codex") && !observation && !hasTaskReviewActivity()) {
      progress = captureProviderTurn("codex", threadId, turnKey);
    }
    context = codexContext(threadId);
    if (progress && hook) {
      pending = reserveCodexSample(progress, complete ? context?.totals : null);
    }
  };
  const publish = () => publishCodexTurn({ threadId, complete, observation, inputMessages, lastAssistant, context, pending, progress });
  if (!hook) return withTurnLock(() => { capture(); publish(); });
  try { withTurnLock(capture); }
  finally {
    // User notifications must still run if the progress store is unavailable.
    runOriginalCodexNotify(raw);
  }
  withTurnLock(publish);
}

function publishCodexTurn({ threadId, complete, observation, inputMessages, lastAssistant, context, pending, progress }) {
  if (!currentLaunch("codex")) return;
  if (pending) {
    // A later callback owns its own sample and telemetry. Never roll them back.
    const { paths } = progress;
    if (readJson(paths.turnState)?.pending_notify?.id !== pending.id) return;
    // Re-read manual cycles performed by the hook, but never retarget a turn.
    const live = activeJobById(paths, pending.sample.task_id);
    if (live && (live.job.instance_id ?? null) === pending.sample.job_instance_id) progress.active = live;
    else {
      atomicWrite(paths.turnState, { ...progress.observation, ...pending.sample });
      progress = null;
    }
  }
  if (context) {
    writeTelemetryAndMaybeRequest("codex", threadId, context.percent, context.source, {
      context_window: context.context_window ?? null,
      input_tokens: context.input_tokens ?? null,
      input_messages: inputMessages,
      last_assistant_message: lastAssistant,
    }, complete ? "codex-notify" : null);
  }
  if (complete && publishReviewBoundary("codex", threadId, "codex-agent-turn-complete", process.env, observation)) return;
  if (progress && !hasTaskReviewActivity()) {
    recordProviderTurn(progress, complete ? context?.totals : null);
  }
}

function claudeStatusline() {
  const raw = readAllStdin();
  const data = readJsonText(raw, {});
  const pct = numeric(data?.context_window, "used_percentage");
  const sessionId = typeof data.session_id === "string" ? data.session_id : null;
  const contextWindow = numeric(data?.context_window, "context_window_size");
  const totalInput = numeric(data?.context_window, "total_input_tokens");
  const totalOutput = numeric(data?.context_window, "total_output_tokens");
  const model = data?.model?.id || data?.model?.display_name || null;
  const totals = tokenTotals(data.context_window?.total_input_tokens, data.context_window?.total_output_tokens);
  const key = hash(JSON.stringify([sessionId, totals, pct, model]));
  try {
    withTurnLock(() => {
      if (!currentLaunch("claude")) return;
      const turn = hasTaskReviewActivity() ? null : captureProviderTurn("claude", sessionId, key);
      // A newer cumulative reading can acquire the lock first. Ignore the
      // older callback without opening a gap or replacing newer telemetry.
      const prior = turn?.previous;
      if (prior && totals && totals.input <= prior.input && totals.output <= prior.output
        && (totals.input < prior.input || totals.output < prior.output)) return;
      if (pct !== null) {
        writeTelemetryAndMaybeRequest("claude", sessionId, pct, "claude-statusline", {
          context_window: contextWindow,
          total_input_tokens: totalInput,
          total_output_tokens: totalOutput,
          model,
        });
      }
      recordProviderTurn(turn, totals);
    });
  } finally {
    if (!runOriginalClaudeStatusline(raw)) {
      const shown = pct === null ? "--" : Math.round(pct);
      process.stdout.write(`[WK ctx ${shown}%]\n`);
    }
  }
}

function claudeStop() {
  const data = readJsonText(readAllStdin(), {});
  if (data.hook_event_name !== "Stop" || data.agent_id || !currentLaunch("claude")) return;
  // Stop carries the assistant's complete final message; it is NOT the native
  // idle boundary and cannot complete the task on its own.
  stageNativeReviewOutput("claude", data.session_id, data.last_assistant_message);
}

function claudeNotification() {
  const data = readJsonText(readAllStdin(), {});
  if (data.hook_event_name !== "Notification" || data.notification_type !== "idle_prompt"
    || data.agent_id || typeof data.session_id !== "string" || !data.session_id || !currentLaunch("claude")) return;
  if (publishReviewBoundary("claude", data.session_id, "claude-idle-prompt")) return;
  if (hasTaskReviewActivity()) return;
  const paths = statePaths();
  const telemetry = readJson(paths.telemetry, null);
  if (!telemetry || telemetry.provider !== "claude" || telemetry.session_id !== data.session_id
    || telemetry.supervisor_id !== paths.supervisorId || telemetry.project !== paths.project
    || telemetry.launch_id !== (process.env.WEB_KIT_LAUNCH_ID || null)) return;
  writeTelemetryAndMaybeRequest("claude", data.session_id, telemetry.used_percentage, telemetry.source, {
    context_window: telemetry.context_window,
    total_input_tokens: telemetry.total_input_tokens,
    total_output_tokens: telemetry.total_output_tokens,
    model: telemetry.model,
  }, "claude-idle");
}

const mode = process.argv[2];
if (mode === "codex-notify") codexNotify();
else if (mode === "claude-statusline") claudeStatusline();
else if (mode === "claude-notification") claudeNotification();
else if (mode === "claude-stop") claudeStop();
else {
  console.error("Usage: provider-bridge.mjs <codex-notify|claude-statusline|claude-notification|claude-stop>");
  process.exitCode = 2;
}
