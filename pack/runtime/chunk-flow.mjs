// One job, one active step. The calling worker continues from the returned
// packet in its existing conversation. This module never starts another model.
import { chunkGuidance, refreshChunkGraph } from "./chunk-guidance.mjs";
import { chunkState, parseChunks, currentIntegration, isStopped } from "./chunk-state.mjs";
import { invalidatePlan, invalidateReview, runQualityCommand, scopeState, sourceDigest } from "./quality-pipeline.mjs";

export function budgetStop(job) {
  const { token_limit, time_limit_ms } = job.budget || {};
  if (time_limit_ms && Date.now() - Date.parse(job.created_at) >= time_limit_ms) return "Task wall-time limit reached.";
  const tokens = job.metrics.reported_input_tokens + job.metrics.reported_output_tokens;
  if (token_limit && tokens >= token_limit) return "Reported token limit reached.";
  return null;
}

function next(project, job, state) {
  const { active, verified, total } = state;
  const base = { task_id: job.task_id, verified, total };
  if (job.status === "DONE") return { ...base, action: "DONE" };
  const stop = isStopped(job.status) ? job.next_action || job.status : budgetStop(job);
  if (stop) return { ...base, action: "STOP", reason: stop };
  if (job.governance.plan_required && job.plan.status !== "APPROVED") return { ...base, action: "PLAN", id: active?.item.id };
  if (!active) return { ...base, action: currentIntegration(job, sourceDigest(project)) ? "VALIDATE" : "INTEGRATE",
    check: job.integration.check };
  const { item, digest } = active;
  const stalled = item.failure?.digest === digest && item.failure.count >= 2;
  const { goal, files, check, skills, id, requirements } = item;
  return {
    ...base, action: stalled ? "CHANGE_STRATEGY" : "WORK", id, goal, files, check, requirements,
    ...chunkGuidance(project, { files, title: goal, skills, taskId: job.task_id }),
  };
}

function nextAction(packet) {
  switch (packet.action) {
    case "STOP": return packet.reason;
    case "PLAN": return "Obtain the required plan approval before implementing chunks.";
    case "INTEGRATE": return "Run final integration check " + packet.check + " and validate the whole task.";
    case "VALIDATE": return "Validate acceptance and complete required reviews.";
    case "DONE": return "DONE";
    default: return packet.action + " " + packet.id + " " + packet.goal;
  }
}

// A resume and a verification must save the same advice for the same inputs.
export function refreshChunkProgress(project, job) {
  const state = chunkState(project, job);
  const packet = next(project, job, state);
  job.implementation.total = state.total;
  job.implementation.completed = state.verified;
  job.implementation.active = state.active?.item.id || null;
  job.next_action = nextAction(packet);
  return packet;
}

function checkpoint(project, job, writeJob) {
  const packet = refreshChunkProgress(project, job);
  writeJob(project, job);
  return packet;
}

export function runChunks(project, command, job, arg, writeJob) {
  if (command === "chunk-plan") {
    if (!["QUEUED", "DISCOVERING", "PLANNING"].includes(job.status)) throw new Error("Return to planning before changing chunks.");
    const plan = parseChunks(arg("--chunks"), job);
    const check = arg("--integration") || "test";
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_:-]{0,79}$/.test(check)) throw new Error("Invalid integration check.");
    const previous = job.chunks?.map(({ pass, failure, ...item }) => item);
    const old = new Map(job.chunks?.map((item, i) => [item.id, { item, plan: previous[i] }]));
    const preserved = new Set();
    for (const item of plan) {
      const prior = old.get(item.id);
      if (prior && JSON.stringify(item) === JSON.stringify(prior.plan) && item.depends_on.every(id => preserved.has(id))) {
        preserved.add(item.id);
      }
    }
    if (JSON.stringify(previous) === JSON.stringify(plan) && job.integration.check === check) {
      return next(project, job, chunkState(project, job));
    }
    job.chunks = plan.map(item => preserved.has(item.id) ? old.get(item.id).item : item);
    job.integration = { check };
    invalidateReview(job);
    invalidatePlan(job);
    if (job.governance.plan_required) job.plan.status = "PENDING";
    return checkpoint(project, job, writeJob);
  }
  if (!job.chunks) throw new Error("Register a chunk-plan first.");
  const state = chunkState(project, job);
  if (command === "chunk-next") return next(project, job, state);
  if (!["IMPLEMENTING", "FIXING", "TESTING"].includes(job.status)) throw new Error("Start approved implementation before verification.");
  const stop = budgetStop(job);
  if (stop) throw new Error(stop);
  const { active } = state;
  if (!active || arg("--id") !== active.item.id) throw new Error("Expected active chunk " + (active?.item.id || "none") + ". Run chunk-next.");
  const { item, digest } = active;
  const failed = item.failure?.digest === digest ? item.failure : null;
  const changed = arg("--changed")?.trim().slice(0, 240);
  if (failed?.count >= 2 && (!changed || changed === failed.changed || failed.count >= 3)) {
    throw new Error("Two unchanged failures. Change inputs or document a new environment/setup change with --changed.");
  }

  // Reuse the real check runner, but isolate intermediate check evidence.
  // Only a normal final check-run may certify the integrated tree.
  if (!job.pr_bound) {
    const scope = scopeState(project, job.task_id);
    if (!["PASS", "NOT_REQUIRED"].includes(scope.status)) throw new Error("Chunk scope blocked: " + scope.reason);
  }
  const staged = structuredClone(job);
  const registered = job.quality.required_checks.some(c => c.id === item.check);
  const input = ["--task-id", job.task_id, registered ? "--check" : "--script", item.check, "--compact"];
  const result = runQualityCommand(project, "check-run", input, () => ({ job: staged }), () => {});
  const current = chunkState(project, job).active;
  if (current?.item.id !== item.id || current.digest !== digest) throw new Error("Chunk inputs moved during verification. Run chunk-next.");
  job.integration = { check: job.integration.check };
  invalidateReview(job);
  delete item.pass;
  let graph;
  if (result.status === "PASS") {
    graph = refreshChunkGraph(project, { files: item.files, taskId: job.task_id });
    if (["refreshed", "fallback"].includes(graph.status) && chunkState(project, job).active?.digest !== digest) {
      throw new Error("Chunk inputs changed during graph refresh. Run chunk-next.");
    }
    if (!job.pr_bound || ["refreshed", "fallback"].includes(graph.status)) {
      const scope = scopeState(project, job.task_id, job.pr_bound);
      if (!["PASS", "NOT_REQUIRED"].includes(scope.status)) throw new Error("Chunk scope blocked: " + scope.reason);
    }
    item.pass = { digest, at: new Date().toISOString(), elapsed_ms: result.elapsed_ms, graph: graph.status };
    delete item.failure;
  } else {
    item.failure = { digest, count: (failed?.count || 0) + 1, exit_code: result.exit_code,
      changed: changed?.slice(0, 240) || failed?.changed || null };
  }
  return { result, graph, next: checkpoint(project, job, writeJob) };
}
