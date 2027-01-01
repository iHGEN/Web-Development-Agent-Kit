#!/usr/bin/env node
// Evidence-backed specification, executed checks, and efficiency reports for Web Kit.
// Quality data augments existing job state; it does not replace the canonical workflow.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { captureReviewSnapshot, reviewContextDigest, validateReviewArtifact,
  readSpecificationFile as relativeSafeFile, specificationDigest as specDigest } from "./review-contract.mjs";
import { resolveCheckCommand } from "./check-command.mjs";
import { assertSpecKitArtifactsCurrent } from "./speckit-artifacts.mjs";
import { captureBaseline, contractDigest, describeExecution, executedScript, executionKey, executionReasons, measureChanges, openChecks, proofReasons, recordOutcome,
  reportOpenItems, resolveNamedFile, unrunnableChecks, validationReasons } from "./proof-of-done.mjs";
import { recordImplementationAuthor, sameAgent, validAgent } from "./task-ownership.mjs";
import { requirementsForStep, validateWork } from "./work-validator.mjs";

// Runtime and deployment inputs, not just conventional JS/TS suffixes.
const SOURCE_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".jsonc", ".css", ".scss",
  ".html", ".mdx", ".astro", ".vue", ".svelte", ".php", ".py", ".go", ".rs",
  ".java", ".kt", ".swift", ".cs", ".sql", ".yml", ".yaml", ".toml", ".sh",
  ".graphql", ".gql", ".proto", ".svg", ".xml", ".ejs", ".hbs", ".pug",
  ".tf", ".tfvars", ".gradle", ".properties", ".config", ".rb", ".h", ".hpp", ".c", ".cpp",
]);
const SOURCE_BASENAMES = new Set([
  "Dockerfile", "Containerfile", "Makefile", "Justfile", "Procfile",
  "Gemfile", "Rakefile", "Brewfile", "Podfile", "Jenkinsfile",
  "CMakeLists.txt", ".dockerignore", ".npmrc", ".nvmrc", ".babelrc",
  ".eslintrc", ".prettierrc", ".env.example",
]);
const SKIP_DIRS = new Set([
  ".git", ".agent-core", ".agents", ".specify", "node_modules", "vendor", "dist",
  "build", "coverage", ".next", ".cache", "graphify-out", ".venv", "target",
]);
const REVIEW_RESULTS = new Set(["PASS", "FAIL"]);
const SPEC_RESULTS = new Set(["APPROVED", "REVISE", "REJECTED"]);

function now() { return new Date().toISOString(); }
function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function arg(args, name) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name) return args[i + 1] ?? null;
    if (args[i].startsWith(name + "=")) return args[i].slice(name.length + 1);
  }
  return null;
}
function allArgs(args, name) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && args[i + 1] !== undefined) values.push(args[++i]);
    else if (args[i].startsWith(name + "=")) values.push(args[i].slice(name.length + 1));
  }
  return values.filter((value) => String(value).trim());
}
function commandArgs(args) {
  // Empty and whitespace arguments are real test inputs, not absent evidence.
  const values = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--arg") {
      if (i + 1 >= args.length) throw new Error("--arg requires a value; use --arg= for an empty argument.");
      values.push(args[++i]);
    } else if (args[i].startsWith("--arg=")) values.push(args[i].slice(6));
  }
  return values;
}
function has(args, name) { return args.includes(name); }
function requireEvidence(args) {
  const evidence = allArgs(args, "--evidence").map(String);
  if (!evidence.length || evidence.some((s) => s.length > 2000)) {
    throw new Error("At least one concise --evidence value is required (max 2000 characters each).");
  }
  return evidence.slice(-20);
}
function requireRole(args, flag, job, implementationAuthor = null) {
  const source = String(arg(args, flag) || "").trim();
  if (!/^[a-zA-Z0-9._-]{2,100}$/.test(source)) throw new Error(flag + " requires a role identifier.");
  if (source === (implementationAuthor || job.current_agent)) {
    throw new Error("Independent reviewer cannot be the current author/implementer.");
  }
  return source;
}
function assertMutable(job) {
  if (job.status === "DONE") throw new Error("DONE jobs are immutable; reopen the job before changing quality evidence.");
}
function assertPlanning(job) {
  assertMutable(job);
  if (["IMPLEMENTING", "TESTING", "REVIEWING", "FIXING", "VALIDATING"].includes(job.status) && job.quality?.required) {
    throw new Error("Formal specification changes require returning the job to PLANNING and revalidating the plan.");
  }
}
export function invalidatePlan(job) {
  if (!job.governance?.plan_validator_required) return;
  job.plan.status = "PENDING";
  job.plan.validator = {
    required: true, status: "PENDING", source: null, evidence: [], plan_version: null,
    validated_at: null, spec_digest: null,
  };
  invalidateReview(job);
}
export function createQuality(governance) {
  const required = Boolean(governance?.plan_validator_required);
  return {
    schema_version: 1,
    required,
    spec: { file: null, validator: { status: required ? "PENDING" : "NOT_REQUIRED", source: null, digest: null, evidence: [] } },
    requirements: [],
    required_checks: [],
    known_findings: [],
    checks: [],
    code_review: { status: "PENDING", source: null, evidence: [], source_digest: null },
  };
}
export function ensureQuality(job) {
  if (!job.quality) {
    // Pre-existing job records must remain readable and are not silently given new retroactive gates.
    job.quality = createQuality({ plan_validator_required: false });
    job.quality.legacy = true;
  }
  job.quality.required_checks ??= [];
  return job.quality;
}
export function invalidateReview(job) {
  const quality = ensureQuality(job);
  // Keep prior reports and known findings available for the next reviewer.
  quality.code_review = { ...quality.code_review, status: "PENDING" };
  if (quality.review_attempt && quality.review_attempt.status !== "SUPERSEDED") {
    quality.review_attempt = { ...quality.review_attempt, status: "SUPERSEDED", completed_at: now() };
  }
}
export function specificationReady(job, project) {
  const quality = ensureQuality(job);
  if (!quality.required) return true;
  if (!quality.spec.file || !quality.requirements.length) return false;
  const validator = quality.spec.validator;
  if (validator?.status !== "APPROVED" || !validator.source || !validator.digest) return false;
  try {
    return validator.digest === specDigest(job, project);
  } catch {
    return false;
  }
}
export function assertSpecificationReady(job, project) {
  if (!specificationReady(job, project)) {
    throw new Error("Formal/high-risk work requires a current independently approved specification with testable requirements.");
  }
}
function isRelevantSource(relative) {
  const normalized = relative.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((segment) => SKIP_DIRS.has(segment))) return false;
  const base = segments.at(-1);
  return SOURCE_EXTENSIONS.has(path.extname(base).toLowerCase())
    || SOURCE_BASENAMES.has(base)
    || /^(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$/.test(base)
    || /^\.env\.[\w.-]+$/.test(base);
}

function sourceFiles(root) {
  // Include tracked and non-ignored untracked project inputs, including files edited before git add.
  const git = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024,
  });
  let candidates;
  if (!git.error && git.status === 0) {
    candidates = [...new Set(git.stdout.split("\0").filter(Boolean))];
  } else {
    // A standalone project or a machine without Git still gets the same input filter.
    if (git.error?.code === "ETIMEDOUT" || git.error?.code === "ENOBUFS") {
      throw new Error("Git source listing exceeded verification limits.");
    }
    candidates = [];
    const dirs = [root];
    while (dirs.length) {
      const dir = dirs.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name)) continue;
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) dirs.push(absolute);
        else if (entry.isFile()) candidates.push(path.relative(root, absolute));
        if (candidates.length > 20000) throw new Error("Source listing exceeds 20000 files.");
      }
    }
  }
  const files = [];
  for (const relative of candidates) {
    if (!isRelevantSource(relative)) continue;
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(root + path.sep)) continue;
    try {
      if (fs.lstatSync(absolute).isFile()) files.push(absolute);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      // A deleted tracked file vanishes from the digest, invalidating old evidence.
    }
    if (files.length > 5000) throw new Error("Source snapshot exceeds 5000 files; cannot safely claim fresh verification.");
  }
  return files.sort();
}

export function sourceDigest(project) {
  const root = fs.realpathSync(project);
  const digester = crypto.createHash("sha256");
  let total = 0;
  for (const file of sourceFiles(root)) {
    const stat = fs.statSync(file);
    total += stat.size;
    if (stat.size > 8 * 1024 * 1024 || total > 128 * 1024 * 1024) {
      throw new Error("Source snapshot exceeds bounded verification limits.");
    }
    digester.update(path.relative(root, file).split(path.sep).join("/"));
    digester.update("\0");
    digester.update(fs.readFileSync(file));
    digester.update("\0");
  }
  return digester.digest("hex");
}
function packageScripts(project) {
  const p = path.join(project, "package.json");
  if (!fs.existsSync(p)) return {};
  const data = JSON.parse(fs.readFileSync(p, "utf8"));
  return data.scripts && typeof data.scripts === "object" ? data.scripts : {};
}
function lastChecks(quality) {
  const map = new Map();
  // A registered ID may reuse another script's name, so key on what actually ran.
  for (const record of quality.checks) if (!record.superseded) map.set(record.script + "\0" + (executedScript(record) ? executionKey(record) : ""), record);
  return [...map.values()];
}

function scopeState(project, taskId, prBound = false) {
  const manifest = path.join(project, ".agent-core", "state", "scope", taskId + ".json");
  if (!prBound && !fs.existsSync(manifest)) return { status: "NOT_REQUIRED" };
  if (!fs.existsSync(manifest)) return { status: "BLOCKED", reason: "PR-bound task has no pre-change scope snapshot." };
  const guard = path.join(project, ".agent-core", "rules", "scope-guard.mjs");
  if (!fs.existsSync(guard)) return { status: "BLOCKED", reason: "Scope guard is not installed." };
  const child = spawnSync(process.execPath, [guard, "check", "--task-id", taskId, "--project", project], {
    cwd: project, windowsHide: true, encoding: "utf8", timeout: 30000, maxBuffer: 2 * 1024 * 1024,
  });
  if (child.error) return { status: "BLOCKED", reason: child.error.message };
  let result;
  try { result = JSON.parse(child.status === 0 ? child.stdout : child.stdout || child.stderr); }
  catch { return { status: "BLOCKED", reason: "Scope guard did not return a valid report." }; }
  if (!["PASS", "FAIL", "BLOCKED"].includes(result.verdict) || (child.status === 0) !== (result.verdict === "PASS")) {
    return { status: "BLOCKED", reason: "Inconsistent scope guard result." };
  }
  return { status: result.verdict, reason: result.errors?.join(" ") || result.error || null, change_digest: result.change_digest || null };
}

function checkDefinitionDigest(definition) { return hash(JSON.stringify(definition)); }
function lastRequired(quality, definition) {
  return lastChecks(quality).find(check => check.script === definition.id && check.definition_digest === checkDefinitionDigest(definition));
}
// Every file the task changed, not only recognized source extensions.
function taskDigest(job, project) {
  return job.proof?.required ? measureChanges(project, job.proof.baseline).digest : null;
}
function executedCheckCurrent(check, digest, scope, prBound, task = null) {
  return check?.status === "PASS" && check.source_digest === digest && (task === null || check.task_digest === task)
    && (!prBound || (scope.status === "PASS" && check.change_digest === scope.change_digest));
}

// Why the code as it is now is not safe to build on. An openly unfinished step
// has to stay inside the task's scope but does not have to pass its checks yet.
export function transferReasons(job, project, unfinished = false) {
  const quality = ensureQuality(job);
  const prBound = job.pr_bound === true;
  const scope = scopeState(project, job.task_id, prBound);
  const reasons = ["PASS", "NOT_REQUIRED"].includes(scope.status) ? [] : [`Scope guard ${scope.status}: ${scope.reason || "inspect the current change."}`];
  if (unfinished) return reasons;
  const digest = sourceDigest(project);
  const task = taskDigest(job, project);
  for (const required of quality.required_checks) {
    if (!executedCheckCurrent(lastRequired(quality, required), digest, scope, prBound, task)) {
      reasons.push(`Required check '${required.id}' has not passed on the current code. Run: check-run --task-id ${job.task_id} --check ${required.id}`);
    }
  }
  return [...reasons, ...executionReasons({ job, digest, task, checks: lastChecks(quality), scripts: packageScripts(project) }).reasons];
}
// A review-only task promised to change nothing, so a changed project cannot be closed as one.
function reviewOnlyEdits(job, project) {
  if (job.proof?.reason !== "review-only") return [];
  // A PR reviewer answers these; nothing in a plain review-only task can.
  const open = job.pr_bound ? [] : (job.open_items || []).map(item => `${item.from} handed this review over as unfinished: ${item.missing}. Finish it in a new review-only task.`);
  return [...open, ...readOnlyReasons(job, project)];
}
function readOnlyReasons(job, project) {
  if (!job.proof.baseline) return [];
  try {
    const files = measureChanges(project, job.proof.baseline).files.map(change => change.file);
    return files.length ? [`Files changed during this review-only task: ${files.slice(0, 5).join(", ")}. If this task changed them, start an implementation task. If someone else did, review the current code in a new review-only task.`] : [];
  } catch (error) {
    // It could be measured at the start, so something has changed since then.
    return [`This review-only task cannot be compared with its starting snapshot, so nothing shows that it stayed read-only: ${error.message} Remove what this task added, or finish the review in a new review-only task.`];
  }
}

export function evaluateQuality(job, project) {
  const quality = ensureQuality(job);
  const acceptanceReasons = [];
  const formal = quality.required;
  const contract = quality.requirements.length > 0;
  const prBound = job.pr_bound === true;
  let reviewArtifactCurrent = prBound ? false : null;
  const scope = scopeState(project, job.task_id, prBound);
  if (job.status !== "DONE") {
    try { assertSpecKitArtifactsCurrent(project, job); }
    catch (error) { acceptanceReasons.push(error.message); }
  }
  if (formal && !specificationReady(job, project)) acceptanceReasons.push("Specification approval missing or stale.");
  if ((formal || prBound) && !contract) acceptanceReasons.push("No acceptance criteria registered.");
  for (const req of quality.requirements) {
    if (req.verification?.status !== "PASS" || !req.verification.evidence?.length) {
      acceptanceReasons.push(req.id + " lacks passing verification evidence.");
    }
  }
  // PR-bound work has its own diff, check and reviewer gate below. Every other
  // task that changes code must prove the change instead of describing it.
  const proof = job.proof?.required === true && !prBound;
  const edits = reviewOnlyEdits(job, project);
  acceptanceReasons.push(...edits);
  if (!formal && !contract && !proof && !edits.length && scope.status === "NOT_REQUIRED") return {
    ok: true, reasons: [], requirements_ok: null, requirements_reasons: [],
    required: false, verified: 0, total: 0, scope_status: "NOT_REQUIRED", change_digest: null,
    review_artifact_current: null,
  };
  let digest;
  let task = null;
  if (formal || contract || prBound || proof || edits.length) {
    try { digest = sourceDigest(project); task = taskDigest(job, project); }
    catch (error) { acceptanceReasons.push("Unable to fingerprint current source: " + error.message); }
  }
  for (const req of quality.requirements) {
    if (req.verification?.status !== "PASS") continue;
    if (req.verification.source_digest !== digest || (task !== null && req.verification.task_digest !== task) || (prBound && req.verification.change_digest !== scope.change_digest)) acceptanceReasons.push(req.id + " evidence is stale after source or diff changes.");
    if (req.verification.method === "check") {
      if (!lastChecks(quality).some(c => c.script === req.verification.check_script && executedCheckCurrent(c, digest, scope, prBound, task))) acceptanceReasons.push(req.id + " lacks a fresh passing executed check.");
    } else if (req.verification.method !== "manual") {
      acceptanceReasons.push(req.id + " has no documented verification method.");
    }
  }
  // Requirements fidelity and the engineering quality gate must be independently observable.
  const reasons = [...acceptanceReasons];
  if (scope.status !== "PASS" && scope.status !== "NOT_REQUIRED") {
    reasons.push("Scope guard " + scope.status + ": " + (scope.reason || "inspect the current scoped diff."));
  }
  const scripts = packageScripts(project);
  if (prBound && !quality.required_checks.length) reasons.push("Declare the checks required for this PR with check-require.");
  for (const required of quality.required_checks) {
    if (!executedCheckCurrent(lastRequired(quality, required), digest, scope, prBound, task)) {
      reasons.push("Required check has no current successful execution: " + required.id);
    }
  }
  let changes = null;
  if (proof && digest) {
    const result = proofReasons({ job, project, digest, checks: lastChecks(quality), scripts });
    changes = result.changes;
    reasons.push(...result.reasons);
    // An optional review may be absent, but a failure it reported stays open until a review passes.
    if (result.needsValidator || (changes?.files.length && quality.open_failure)) reasons.push(...validationReasons(job, changes, digest));
  }
  if (prBound && job.proof?.required) {
    for (const check of openChecks(quality, scripts).blocking) reasons.push(`Check '${describeExecution(check)}' last ended ${check.status} and has not passed since.`);
  }
  if (formal || prBound) {
    const relevant = Object.keys(scripts).filter((s) => /^(test([:_-].*)?|build|lint|typecheck|type-check)$/.test(s));
    const checks = lastChecks(quality);
    const requiredScripts = relevant.filter((s) => s === "test" || /^test[:_-]/.test(s));
    if (!quality.required_checks.length && requiredScripts.length && !requiredScripts.some((s) => checks.some((c) => c.script === s && c.status === "PASS" && c.source_digest === digest))) {
      reasons.push("An available npm test script must be executed successfully on current source.");
    } else if (!quality.required_checks.length && !requiredScripts.length && relevant.length && !relevant.some((s) => checks.some((c) => c.script === s && c.status === "PASS" && c.source_digest === digest))) {
      reasons.push("At least one available npm build/lint/typecheck check must pass on current source.");
    }
    if (checks.some((c) => !executedCheckCurrent(c, digest, scope, prBound, task))) {
      reasons.push("One or more recorded checks failed or became stale.");
    }
  }
  if (formal || prBound) {
    const review = quality.code_review;
    if (review.status !== "PASS" || !review.source || !review.evidence?.length || review.source_digest !== digest
      || (task !== null && !prBound && review.task_digest !== task)) {
      reasons.push("Independent code review must pass on current source.");
    } else if (prBound && (scope.status !== "PASS" || !scope.change_digest || review.change_digest !== scope.change_digest)) {
      reasons.push("Pre-PR review is missing or stale against the complete current Git diff.");
    }
    if (prBound) {
      if (quality.review_attempt?.status === "RUNNING") reasons.push("An independent review is still running.");
      if (!review.report_path || !review.artifact_digest || review.provenance?.kind !== "provider-process") {
        reasons.push("PR readiness requires the actual fresh reviewer report; a role name or claimed PASS is insufficient.");
      } else {
        try {
          const snapshot = captureReviewSnapshot(project, job, sourceDigest);
          const result = validateReviewArtifact(project, review.report_path, job, snapshot, review.artifact_digest);
          // Freshness is the validated artifact/snapshot relationship, independent
          // of unrelated acceptance or check failures in the overall quality gate.
          reviewArtifactCurrent = quality.review_attempt?.run_id === result.envelope.run_id && quality.review_attempt.status === "COMPLETE";
          if (result.verdict !== "READY TO OPEN PR") reasons.push(...result.reasons);
          if (!reviewArtifactCurrent) reasons.push("Review attempt is incomplete or superseded.");
        } catch (error) { reasons.push(error.message); }
      }
    }
  }
  return {
    ok: reasons.length === 0,
    reasons,
    requirements_ok: acceptanceReasons.length === 0,
    requirements_reasons: acceptanceReasons,
    required: formal || contract || prBound || proof,
    files_changed: changes ? changes.files.map(change => change.file) : null,
    verified: quality.requirements.filter((r) => r.verification?.status === "PASS" && r.verification?.source_digest === digest
      && (task === null || r.verification?.task_digest === task)).length,
    total: quality.requirements.length,
    source_digest: digest || null,
    task_digest: task,
    scope_status: scope.status,
    change_digest: scope.change_digest || null,
    review_artifact_current: reviewArtifactCurrent,
  };
}
export function assertQualityComplete(job, project) {
  const status = evaluateQuality(job, project);
  if (!status.ok) throw new Error("Quality gate blocked DONE: " + status.reasons.join(" "));
}
function getJob(project, args, loadJob) {
  const taskId = String(arg(args, "--task-id") || "").trim();
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(taskId)) throw new Error("--task-id is required.");
  return loadJob(project, taskId).job;
}
function report(job, project) {
  const quality = ensureQuality(job);
  const evaluation = evaluateQuality(job, project);
  const m = job.metrics || {};
  const measured = {
    elapsed_ms: Number(m.reported_elapsed_ms || 0) || null,
    tool_calls: Number(m.reported_tool_calls || 0) || null,
    input_tokens: Number(m.reported_input_tokens || 0) || null,
    output_tokens: Number(m.reported_output_tokens || 0) || null,
  };
  const checks = lastChecks(quality);
  const completion = job.status === "DONE" ? job.completion : null;
  const currentFreshness = completion?.source_digest && evaluation.source_digest
    ? (completion.source_digest === evaluation.source_digest
      && (!completion.task_digest || completion.task_digest === evaluation.task_digest)
      && (!job.pr_bound || (completion.change_digest && completion.change_digest === evaluation.change_digest
        && evaluation.review_artifact_current === true))
      ? "CURRENT" : "STALE")
    : "UNKNOWN";
  const failureCount = Number(m.repeated_action_alerts || 0) + (job.anti_slop?.violation ? 1 : 0);
  const totalCycles = Number(m.ai_cycles || 0);
  const metaCycles = Number.isSafeInteger(m.meta_work_cycles) ? m.meta_work_cycles : null;
  const metaWorkPercent = totalCycles && metaCycles !== null ? Math.round(metaCycles / totalCycles * 100) : null;
  const observations = [
    { name: "proportional_meta_work", pass: metaWorkPercent === null ? null : metaWorkPercent <= (job.classification === "LARGE" || job.high_risk ? 40 : 25) },
    { name: "proportional_planning", pass: job.classification !== "SMALL" || job.governance.plan_required === Boolean(job.high_risk) },
    { name: "no_active_planning_loop", pass: !job.anti_slop?.violation },
    { name: "no_repeat_alert", pass: !job.efficiency_guard?.repeat_detected },
    { name: "quality_gate", pass: completion?.gate === "PASS" || evaluation.ok },
  ];
  const assessed = observations.filter((item) => item.pass !== null);
  return {
    task_id: job.task_id, classification: job.classification, status: job.status,
    requirements_fidelity: {
      spec_file: quality.spec.file,
      spec_validator: quality.spec.validator.status,
      requirements_total: completion?.requirements_total ?? evaluation.total,
      requirements_verified: completion?.requirements_verified ?? evaluation.verified,
      criteria: quality.requirements.map((r) => ({ id: r.id, description: r.description, status: r.verification.status, method: r.verification.method })),
      passed: formalOrRequirements(job) ? (completion ? completion.acceptance_verified : evaluation.requirements_ok) : null,
      blockers: evaluation.requirements_reasons,
    },
    engineering_quality: {
      gate: completion?.gate || (evaluation.ok ? "PASS" : "BLOCKED"),
      blockers: completion?.gate === "PASS" ? [] : evaluation.reasons,
      as_of_completion: completion || null,
      current_source_freshness: currentFreshness,
      current_source_findings: evaluation.reasons,
      scope_guard: evaluation.scope_status,
      pr_bound: Boolean(job.pr_bound),
      reviewed_diff_current: job.pr_bound ? (quality.code_review.status === "PASS"
        && Boolean(evaluation.change_digest)
        && quality.code_review.change_digest === evaluation.change_digest
        && evaluation.review_artifact_current === true) : null,
      executed_checks: checks.map((c) => ({ script: c.script, status: c.status, exit_code: c.exit_code, elapsed_ms: c.elapsed_ms, source_current: c.source_digest === evaluation.source_digest && (!c.task_digest || c.task_digest === evaluation.task_digest) })),
      open_checks: Object.values(quality.open_checks || {}),
      independent_review: quality.code_review.status,
      proof_of_done: job.proof ? { required: job.proof.required && !job.pr_bound, files_changed: evaluation.files_changed ?? null } : null,
      work_validation: quality.work_validation || null,
      open_validation_failure: quality.open_failure || null,
      review_run: quality.review_attempt || null,
      review_report: quality.code_review.report_path || null,
      review_provenance: quality.code_review.provenance || null,
      unresolved_findings: quality.known_findings || [],
      required_checks: quality.required_checks.map(c => c.id),
    },
    execution_efficiency: {
      policy_checks: observations,
      policy_conformance_percent: assessed.length ? Math.round(100 * assessed.filter((x) => x.pass).length / assessed.length) : null,
      meta_work_percent: metaWorkPercent,
      cycle_breakdown: {
        total: totalCycles, meta_work: metaCycles, discovery: Number(m.discovery_cycles || 0), planning: Number(m.planning_cycles || 0),
        routing: Number(m.routing_cycles || 0), implementation: Number(m.implementation_cycles || 0),
        testing: Number(m.testing_cycles || 0), review: Number(m.review_cycles || 0),
        validation: Number(m.validation_cycles || 0), prose_only: Number(m.prose_only_cycles || 0),
      },
      repeated_action_alerts: Number(m.repeated_action_alerts || 0),
      anti_slop_violations: job.anti_slop?.violation ? 1 : 0,
      useful_work_ratio_percent: Number(m.useful_work_ratio || 0),
      wasted_action_signals: failureCount,
      measured,
      telemetry_available: Object.values(measured).some((v) => v !== null),
    },
  };
}
function formalOrRequirements(job) { return Boolean(job.pr_bound || job.quality.required || job.quality.requirements.length); }
export const QUALITY_COMMANDS = new Set([
  "spec-set", "requirement-add", "requirement-revise", "spec-validate", "requirement-verify",
  "check-require", "check-run", "validate-work", "handoff", "quality-review", "report", "audit", "benchmark",
]);
export function runQualityCommand(project, command, args, loadJob, writeJob) {
  if (command === "benchmark") {
    const first = getJob(project, args, loadJob);
    const against = arg(args, "--against");
    if (!against) throw new Error("--against <task-id> is required.");
    const second = getJob(project, ["--task-id", against], loadJob);
    for (const job of [first, second]) {
      const snapshot = job.completion;
      const elapsed = Number(snapshot?.measured_elapsed_ms || 0);
      if (job.status !== "DONE" || snapshot?.gate !== "PASS" || !snapshot.acceptance_verified || !elapsed) {
        throw new Error("Benchmark requires completed jobs with stored passing acceptance evidence and measured elapsed time.");
      }
    }
    if (first.classification !== second.classification) throw new Error("Benchmark jobs must have the same task classification.");
    return {
      compared: [first.task_id, second.task_id],
      elapsed_ms: [first.completion.measured_elapsed_ms, second.completion.measured_elapsed_ms],
      elapsed_difference_ms: first.completion.measured_elapsed_ms - second.completion.measured_elapsed_ms,
      source_digest_at_completion: [first.completion.source_digest, second.completion.source_digest],
      note: "Historical quality is verified as of each completion; current repository changes do not rewrite those results. Compare similar workloads only.",
    };
  }
  const job = getJob(project, args, loadJob);
  const quality = ensureQuality(job);
  if (command === "report") return report(job, project);
  if (command === "audit") return report(job, project).execution_efficiency;
  assertMutable(job);
  if (command === "spec-set") {
    assertPlanning(job);
    const spec = relativeSafeFile(project, arg(args, "--file"));
    if (job.spec_kit && spec.relative !== job.spec_kit.paths?.spec) {
      throw new Error("A Spec Kit task must use its canonical spec.md; update and attach that feature instead of registering a second specification.");
    }
    quality.spec.file = spec.relative;
    quality.spec.validator = { status: "PENDING", source: null, digest: null, evidence: [] };
    for (const req of quality.requirements) req.verification = { status: "PENDING", method: null, source_digest: null, evidence: [] };
    invalidateReview(job);
    invalidatePlan(job);
  } else if (command === "requirement-add") {
    assertPlanning(job);
    const id = String(arg(args, "--id") || "").trim();
    const description = String(arg(args, "--description") || "").trim();
    const acceptance = String(arg(args, "--acceptance") || "").trim();
    if (!/^REQ-[0-9]{3,6}$/.test(id) || !description || !acceptance || description.length > 1000 || acceptance.length > 1000) {
      throw new Error("Requirement needs REQ-###, --description and --acceptance (max 1000 chars each).");
    }
    if (quality.requirements.some((r) => r.id === id)) throw new Error("Duplicate requirement ID: " + id);
    if (quality.spec.file && !relativeSafeFile(project, quality.spec.file).content.includes(id)) {
      throw new Error("Requirement ID must appear in the specification.");
    }
    quality.requirements.push({ id, description, acceptance, verification: { status: "PENDING", method: null, evidence: [], source_digest: null } });
    quality.spec.validator = { status: "PENDING", source: null, digest: null, evidence: [] };
    invalidateReview(job);
    invalidatePlan(job);
  } else if (command === "requirement-revise") {
    assertPlanning(job);
    if (quality.required && job.status !== "PLANNING") throw new Error("Formal requirement amendments must be made in PLANNING.");
    const id = String(arg(args, "--id") || "").trim();
    const description = String(arg(args, "--description") || "").trim();
    const acceptance = String(arg(args, "--acceptance") || "").trim();
    if (!/^REQ-[0-9]{3,6}$/.test(id) || !description || !acceptance || description.length > 1000 || acceptance.length > 1000) {
      throw new Error("Requirement revision needs an existing REQ-###, --description and --acceptance (max 1000 chars each).");
    }
    const requirement = quality.requirements.find(item => item.id === id);
    if (!requirement) throw new Error("Cannot revise an unregistered requirement: " + id);
    const evidence = requireEvidence(args);
    if (quality.spec.file && !relativeSafeFile(project, quality.spec.file).content.includes(id)) throw new Error("Requirement ID must remain in the specification.");
    if (requirement.description === description && requirement.acceptance === acceptance) return report(job, project);
    requirement.amendment = { previous: { description: requirement.description, acceptance: requirement.acceptance }, evidence, at: now() };
    requirement.description = description;
    requirement.acceptance = acceptance;
    requirement.verification = { status: "PENDING", method: null, source_digest: null, evidence: [] };
    quality.spec.validator = { status: "PENDING", source: null, digest: null, evidence: [] };
    invalidateReview(job);
    invalidatePlan(job);
  } else if (command === "spec-validate") {
    assertPlanning(job);
    const result = String(arg(args, "--result") || "").toUpperCase();
    if (!SPEC_RESULTS.has(result)) throw new Error("--result must be APPROVED, REVISE, or REJECTED.");
    const validator = requireRole(args, "--validator", job);
    const evidence = requireEvidence(args);
    if (result === "APPROVED") {
      assertSpecKitArtifactsCurrent(project, job);
      if (!quality.spec.file || !quality.requirements.length) throw new Error("An approved spec needs a file and acceptance criteria.");
      const content = relativeSafeFile(project, quality.spec.file).content;
      if (quality.requirements.some((r) => !content.includes(r.id))) throw new Error("Spec must contain every registered requirement ID.");
    }
    const approvedDigest = result === "APPROVED" ? specDigest(job, project) : null;
    // A materially changed spec invalidates its previous plan, acceptance evidence and code review.
    const specificationChanged = approvedDigest !== quality.spec.validator?.digest;
    if (result !== "APPROVED" || approvedDigest !== job.plan?.validator?.spec_digest) {
      invalidatePlan(job);
    }
    if (specificationChanged || result !== "APPROVED") {
      for (const requirement of quality.requirements) {
        requirement.verification = { status: "PENDING", method: null, source_digest: null, evidence: [] };
      }
      invalidateReview(job);
    }
    quality.spec.validator = {
      status: result, source: validator, evidence, digest: approvedDigest, validated_at: now(),
    };
  } else if (command === "check-require") {
    assertPlanning(job);
    const script = arg(args, "--script");
    const executable = arg(args, "--command");
    const id = String(arg(args, "--id") || script || "");
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_:-]{0,79}$/.test(id) || Boolean(script) === Boolean(executable)) {
      throw new Error("check-require needs --script <npm-script> or --id <name> --command <executable> [--arg <value>].");
    }
    let definition;
    if (script) {
      if (!/^[a-zA-Z0-9_][a-zA-Z0-9_:-]{0,79}$/.test(script) || !Object.hasOwn(packageScripts(project), script)) throw new Error("Required npm script does not exist.");
      if (commandArgs(args).length) throw new Error("Use package.json for npm script arguments.");
      definition = { id, script };
    } else {
      const argv = commandArgs(args);
      if (!executable || executable.startsWith("-") || /[\0\r\n]/.test(executable) || executable.length > 4096
        || argv.length > 100 || argv.some(v => v.includes("\0") || v.length > 16000)) throw new Error("Invalid required command or arguments.");
      definition = { id, command: executable, args: argv };
    }
    const index = quality.required_checks.findIndex(c => c.id === id);
    // Results of an earlier definition under this ID say nothing about the new one.
    for (const check of quality.checks) if (check.script === id && check.definition_digest && check.definition_digest !== checkDefinitionDigest(definition)) check.superseded = true;
    if (index >= 0) quality.required_checks[index] = definition;
    else quality.required_checks.push(definition);
    quality.code_review = { ...quality.code_review, status: "PENDING" };
  } else if (command === "check-run") {
    const executableStatuses = ["IMPLEMENTING", "TESTING", "REVIEWING", "FIXING", "VALIDATING"];
    if (quality.required && !executableStatuses.includes(job.status)) {
      throw new Error("Approve the formal specification and plan before executing checks.");
    }
    const checkId = arg(args, "--check");
    const requestedScript = arg(args, "--script");
    if (Boolean(checkId) === Boolean(requestedScript)) throw new Error("Choose --script <npm-script> or --check <registered-check-id>.");
    const definition = checkId ? quality.required_checks.find(c => c.id === checkId)
      : quality.required_checks.find(c => c.id === requestedScript && c.script === requestedScript);
    if (checkId && !definition) throw new Error("Unknown required check: " + checkId);
    const npmScript = definition?.script || (checkId ? null : requestedScript);
    if (npmScript && (!/^[a-zA-Z0-9_:-]{1,80}$/.test(npmScript) || !Object.hasOwn(packageScripts(project), npmScript))) throw new Error("--script must name an existing npm package.json script.");
    const script = definition?.id || npmScript;
    const definitionDigest = definition ? checkDefinitionDigest(definition) : null;
    // Capture source both before and after the script: a passing exit against moving code is not fresh evidence.
    const fingerprintBefore = sourceDigest(project);
    const scopeBefore = job.pr_bound ? scopeState(project, job.task_id, true) : null;
    const taskBefore = job.proof?.required ? measureChanges(project, job.proof.baseline) : null;
    if (job.pr_bound && scopeBefore.status !== "PASS") throw new Error("Run the scope guard successfully before recording PR check evidence.");
    const started = Date.now();
    const commandName = npmScript ? (process.platform === "win32" ? "npm.cmd" : "npm") : definition.command;
    const commandArgs = npmScript ? ["run", "--", npmScript] : definition.args;
    let child;
    try {
      // npm always runs with exactly the recorded arguments. Windows can start it only
      // through a shell, which is safe for arguments without any special character.
      const windows = process.platform === "win32";
      const viaNpm = /^npm(\.cmd)?$/i.test(commandName) && (!windows || commandArgs.every(value => /^[a-zA-Z0-9_:.\/=@+-]+$/.test(value)));
      const launch = viaNpm ? { command: windows ? "npm.cmd" : "npm", args: commandArgs, shell: windows }
        : resolveCheckCommand(commandName, commandArgs, { cwd: project });
      child = spawnSync(launch.command, launch.args, {
        cwd: project, windowsHide: true, shell: launch.shell,
        encoding: "utf8", timeout: 180000, maxBuffer: 1024 * 1024,
      });
    } catch (error) {
      // A failed setup/retry must supersede an earlier PASS just as a spawn
      // failure does. Record why nothing ran; never leave old success current.
      child = { status: null, error, stdout: "", stderr: "" };
    }
    const neverStarted = Boolean(child.error) && child.status === null && !["ETIMEDOUT", "ENOBUFS"].includes(child.error.code);
    const fingerprint = sourceDigest(project);
    const scopeAfter = job.pr_bound ? scopeState(project, job.task_id, true) : null;
    const taskAfter = taskBefore ? measureChanges(project, job.proof.baseline) : null;
    let moved = [];
    if (taskBefore && taskAfter.digest !== taskBefore.digest) {
      const before = new Map(taskBefore.files.map(change => [change.file, change.hash]));
      const after = new Map(taskAfter.files.map(change => [change.file, change.hash]));
      moved = [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file));
    }
    const status = fingerprintBefore !== fingerprint || moved.length || (job.pr_bound && (scopeAfter.status !== "PASS" || scopeAfter.change_digest !== scopeBefore.change_digest)) ? "STALE"
      : !child.error && child.status === 0 ? "PASS" : "FAIL";
    const record = {
      script, status, exit_code: child.status ?? null,
      elapsed_ms: Date.now() - started, source_digest: fingerprint, at: now(),
      change_digest: scopeAfter?.change_digest || null, definition_digest: definitionDigest,
      command: commandName, args: commandArgs,
      task_digest: taskAfter?.digest || null,
      error: child.error?.message || (moved.length ? `Files changed while the check ran: ${moved.slice(0, 5).join(", ")}. Add generated files to .gitignore, or run it again when editing has stopped.` : null),
    };
    // Do not write the job object loaded before running a potentially long subprocess.
    // A different process may have updated its state while npm ran. Re-read, merge only
    // this check, and let writeJob's revisioned lock reject any intervening write.
    let written = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latest = getJob(project, args, loadJob);
      assertMutable(latest);
      if (latest.quality.required && !executableStatuses.includes(latest.status)) {
        throw new Error("Task changed phase while npm ran; refusing to attach a stale check.");
      }
      const latestQuality = ensureQuality(latest);
      const currentDefinition = latestQuality.required_checks.find(c => c.id === script && (definition || c.script === npmScript));
      if ((currentDefinition ? checkDefinitionDigest(currentDefinition) : null) !== definitionDigest) throw new Error("Required check definition changed during execution; rerun the current check.");
      latestQuality.checks.push(record);
      latestQuality.checks = latestQuality.checks.slice(-50);
      if (latest.proof?.required) recordOutcome(latestQuality, record, neverStarted);
      latest.evidence.items.push({ kind: "executed-check", value: script + ": " + status, at: now() });
      latest.evidence.items = latest.evidence.items.slice(-200);
      try {
        writeJob(project, latest);
        written = true;
        break;
      } catch (error) {
        if (!error.message.includes("Concurrent job update detected") || attempt === 3) throw error;
      }
    }
    if (!written) throw new Error("Could not reconcile concurrent check results.");
    return { task_id: job.task_id, script, status, exit_code: child.status ?? null, elapsed_ms: record.elapsed_ms, error: record.error, output_tail: String(child.stdout || child.stderr || "").slice(-2000) };
  } else if (command === "validate-work") {
    // There is deliberately no option to type a result: only a separate session can produce one.
    if (["--result", "--evidence", "--validator"].some(name => args.some(value => value === name || value.startsWith(name + "=")))) {
      throw new Error("validate-work runs a separate validator; it does not accept a claimed result.");
    }
    if (!job.proof?.baseline) throw new Error("This task has no starting snapshot, so its work cannot be validated. Start a new task for further work.");
    if (job.pr_bound) throw new Error("PR-bound work is validated by code-review.mjs; run that instead.");
    const minutes = Number(arg(args, "--timeout-minutes") || 15);
    if (!(minutes > 0 && minutes <= 60)) throw new Error("--timeout-minutes must be between 1 and 60.");
    const digest = sourceDigest(project);
    const contract = contractDigest(job);
    const revision = Number(quality.validation_revision || 0);
    const early = proofReasons({ job, project, digest, checks: lastChecks(quality), scripts: packageScripts(project) });
    const result = early.reasons.length
      // No AI session is needed to reject work that did not happen or does not pass its tests.
      ? { status: "FAIL", kind: "measured", provider: null, reasons: early.reasons, requirements: [], unfinished: [], summary: "Rejected by measurement.", at: now() }
      : validateWork({ job, project, changes: early.changes, checks: early, provider: arg(args, "--provider") || "auto", timeout: minutes * 60000 });
    const record = { ...result, source_digest: digest, change_digest: early.changes?.digest || null, contract_digest: contract };
    const reported = result.answered && result.status !== "PASS" ? { status: result.status, run_id: result.run_id, at: result.at, reasons: result.reasons } : null;
    if (sourceDigest(project) !== digest || (early.changes && measureChanges(project, job.proof.baseline).digest !== early.changes.digest)) {
      Object.assign(record, { status: "BLOCKED", reasons: ["The code changed while it was being validated. Run validate-work again."] });
    }
    for (let attempt = 0; ; attempt += 1) {
      const latest = getJob(project, args, loadJob);
      assertMutable(latest);
      if (latest.created_at !== job.created_at) throw new Error("The task was recreated while its work was being validated; the result was discarded.");
      const latestQuality = ensureQuality(latest);
      const superseded = contractDigest(latest) !== contract || Number(latestQuality.validation_revision || 0) !== revision;
      // A reviewer's objection is always kept. Anything else is worth recording only
      // if it answers the current questions and no other result arrived meanwhile.
      if (reported) latestQuality.open_failure = reported;
      else if (superseded) throw new Error("The requirements, handoffs or validation result changed while this ran, so it was discarded. Run validate-work again.");
      else if (record.status === "PASS") delete latestQuality.open_failure;
      latestQuality.validation_revision = Number(latestQuality.validation_revision || 0) + 1;
      latestQuality.work_validation = record;
      latest.evidence.items.push({ kind: "work-validation", value: record.status + (record.provider ? " by " + record.provider : " by measurement"), at: now() });
      latest.evidence.items = latest.evidence.items.slice(-200);
      try { writeJob(project, latest); break; }
      catch (error) { if (!error.message.includes("Concurrent job update detected") || attempt === 3) throw error; }
    }
    return { task_id: job.task_id, ...record, files_changed: (early.changes?.files || []).map(change => change.file) };
  } else if (command === "handoff") {
    if (!job.proof?.baseline) throw new Error("This task has no starting snapshot, so a handoff cannot be verified.");
    if (job.proof.reason === "review-only" && !job.pr_bound) throw new Error('A review-only task changes no files, so a handoff cannot be verified or answered later. Record the next reviewer with: update --agent <name> --next "<what is still to review>". Close the task only when everything is reviewed.');
    if (["--result", "--evidence"].some(name => args.some(value => value === name || value.startsWith(name + "=")))) throw new Error("handoff verifies the step itself; it does not accept a claimed result.");
    const builder = job.implementation?.last_author || job.current_agent;
    const named = String(arg(args, "--from") || "").trim();
    if (!builder || !sameAgent(builder, named)) throw new Error(`--from must be the agent that did the work: ${builder || "none recorded"}.`);
    const from = builder;
    const to = String(arg(args, "--to") || "").trim();
    if (!validAgent(to)) throw new Error("--to requires an agent name of 2-100 letters, digits, '.', '_', ':' or '-'.");
    if (from === to) throw new Error("A handoff needs two different agents.");
    const unfinished = String(arg(args, "--unfinished") || "").trim();
    const step = String(arg(args, "--step") || "").trim();
    if (step.length > 2000 || unfinished.length > 2000 || Boolean(step) === Boolean(unfinished)) throw new Error('handoff needs --step "<what was finished>" or --unfinished "<what is missing>" (max 2000 characters).');
    const minutes = Number(arg(args, "--timeout-minutes") || 15);
    if (!(minutes > 0 && minutes <= 60)) throw new Error("--timeout-minutes must be between 1 and 60.");
    const baseline = job.step_baseline || job.proof.baseline;
    const claimed = allArgs(args, "--file").map(file => file.replace(/\\/g, "/").replace(/^\.\//, ""));
    const record = { id: crypto.randomUUID(), from, to, step: step || null, at: now() };
    // Taken before the last comparison, so an edit made after it can never count as verified.
    let nextBaseline;
    let passedOn;
    const freeze = () => { nextBaseline = captureBaseline(project); passedOn = measureChanges(project, job.proof.baseline); };
    // The result belongs to this owner, this step and this position in the task's history.
    const lease = value => JSON.stringify([value.created_at, value.implementation?.last_author || value.current_agent, value.current_agent,
      Number(value.handoff_seq || 0), Number(value.handoff_revision || 0), value.step_baseline || null, unrunnableChecks(value.quality)]);
    const owned = lease(job);
    if (unfinished) {
      // Honest, unfinished work may move on, but it travels with a clear label.
      freeze();
      const reasons = transferReasons(job, project, true);
      Object.assign(record, { status: reasons.length ? "REJECTED" : "UNFINISHED", missing: unfinished, reasons, files: measureChanges(project, baseline).files.map(change => change.file) });
    } else {
      const digest = sourceDigest(project);
      const early = proofReasons({ job, project, digest, checks: lastChecks(quality), scripts: packageScripts(project), baseline, since: `${from}'s step began` });
      const changed = new Set((early.changes?.files || []).map(change => change.file));
      const reasons = [...new Set([...early.reasons, ...(early.changes?.files.length ? transferReasons(job, project) : []),
        ...claimed.filter(file => !early.changes || !changed.has(resolveNamedFile(project, baseline, early.changes, file))).map(file => `${from} says it changed ${file}, but that file did not change in this step.`)])];
      const result = reasons.length ? { status: "FAIL", kind: "measured", provider: null, reasons, summary: "Rejected by measurement." }
        : validateWork({ job, project, changes: early.changes, checks: early, provider: arg(args, "--provider") || "auto", timeout: minutes * 60000, baseline, requirements: requirementsForStep(step, from) });
      if (result.status === "PASS") freeze();
      if (early.changes && (sourceDigest(project) !== digest || measureChanges(project, baseline).digest !== early.changes.digest)) {
        Object.assign(result, { status: "BLOCKED", reasons: ["The code changed while the handoff was being verified. Run it again."] });
      }
      Object.assign(record, { status: result.status === "PASS" ? "VERIFIED" : "REJECTED", verdict: result.status, reasons: result.reasons, summary: result.summary,
        kind: result.kind, provider: result.provider, run_id: result.run_id || null, files: [...changed] });
    }
    for (let attempt = 0; ; attempt += 1) {
      const latest = getJob(project, args, loadJob);
      assertMutable(latest);
      if (lease(latest) !== owned) throw new Error(`The task moved on while ${from}'s handoff was being verified, so this result was discarded. Current owner: ${latest.current_agent}.`);
      if (record.status !== "REJECTED") {
        const late = transferReasons(latest, project, Boolean(unfinished));
        if (late.length) { Object.assign(record, { status: "REJECTED", verdict: "FAIL", reasons: late }); }
      }
      latest.handoff_seq = Number(latest.handoff_seq || 0) + 1;
      latest.handoffs = [...(latest.handoffs || []), record].slice(-50);
      // A finished review cannot cover work that has just been passed on.
      if (record.status !== "REJECTED") {
        latest.handoff_revision = Number(latest.handoff_revision || 0) + 1;
        const { digest: task, code_digest: code } = passedOn;
        // Whoever hands work over built it, in whatever phase that happened.
        if (!latest.implementation.last_author) recordImplementationAuthor(latest, from);
        latest.transfer = { id: record.id, from, to, status: record.status, task_digest: task, at: record.at };
        Object.assign(latest, { holder_digest: task, holder_code_digest: code });
        if (unfinished) latest.open_items = [...(latest.open_items || []), { id: record.id, from, missing: unfinished, at: record.at }];
        invalidateReview(latest);
        reportOpenItems(latest);
      }
      latest.evidence.items.push({ kind: "handoff", value: `${from} -> ${to}: ${record.status}`, at: now() });
      latest.evidence.items = latest.evidence.items.slice(-200);
      if (record.status !== "REJECTED") {
        latest.current_agent = to;
        latest.metrics.handoffs += 1;
        // The next step starts here, finished or not. Open items keep what is missing.
        latest.step_baseline = nextBaseline;
        latest.next_action = unfinished ? `${from} did NOT finish. Still missing: ${unfinished}` : `Continue after the verified step: ${step}`;
      } else latest.next_action = `${from} must fix the rejected step: ${record.reasons.join(" ")}`.slice(0, 2000);
      try { writeJob(project, latest); break; }
      catch (error) { if (!error.message.includes("Concurrent job update detected") || attempt === 3) throw error; }
    }
    return { task_id: job.task_id, ...record };
  } else if (command === "requirement-verify") {
    const id = String(arg(args, "--id") || "");
    const req = quality.requirements.find((r) => r.id === id);
    if (!req) throw new Error("Unknown requirement ID: " + id);
    const result = String(arg(args, "--result") || "").toUpperCase();
    if (!REVIEW_RESULTS.has(result)) throw new Error("--result must be PASS or FAIL.");
    const evidence = requireEvidence(args);
    const checkScript = arg(args, "--check-script");
    if (checkScript && has(args, "--manual")) throw new Error("Choose --check-script or --manual, not both.");
    if (result === "PASS" && !checkScript && !has(args, "--manual")) {
      throw new Error("PASS needs --check-script <executed npm script> or --manual and evidence.");
    }
    const fingerprint = sourceDigest(project);
    const scope = job.pr_bound ? scopeState(project, job.task_id, true) : { status: "NOT_REQUIRED" };
    if (result === "PASS" && job.pr_bound && scope.status !== "PASS") throw new Error("Requirement evidence needs a passing scope check.");
    if (result === "PASS" && checkScript && !lastChecks(quality).some((c) => c.script === checkScript && executedCheckCurrent(c, fingerprint, scope, job.pr_bound, taskDigest(job, project)))) {
      throw new Error("Requirement verification must reference a fresh successful executed check.");
    }
    req.verification = { status: result, method: checkScript ? "check" : "manual", check_script: checkScript || null, evidence, source_digest: fingerprint, task_digest: taskDigest(job, project), change_digest: scope.change_digest || null, at: now() };
  } else if (command === "quality-review") {
    const runId = arg(args, "--run-id");
    const reportPath = arg(args, "--report");
    if (has(args, "--begin")) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}$/.test(runId || "") || reportPath || arg(args, "--result")) throw new Error("Review begin requires only a new --run-id.");
      if (quality.review_attempt?.run_id === runId) throw new Error("Review run IDs cannot be reused.");
      quality.review_attempt = { run_id: runId, status: "RUNNING", started_at: now(), context_digest: reviewContextDigest(job, project) };
      quality.code_review = { ...quality.code_review, status: "PENDING" };
    } else if (reportPath) {
      if (arg(args, "--result") || arg(args, "--reviewer")) throw new Error("The actual reviewer artifact determines its verdict and provenance.");
      const snapshot = captureReviewSnapshot(project, job, sourceDigest);
      const result = validateReviewArtifact(project, reportPath, job, snapshot);
      const attempt = quality.review_attempt;
      if (attempt?.status !== "RUNNING" || attempt.run_id !== result.envelope.run_id
        || attempt.context_digest !== reviewContextDigest(job, project)
        || Date.parse(result.envelope.provenance.started_at) < Date.parse(attempt.started_at)) throw new Error("Review attempt is stale, superseded, or was not started by the review runner.");
      const known = new Map((snapshot.prior_findings || []).map(f => [f.id, f]));
      if (result.verdict !== "VERIFICATION BLOCKED") {
        for (const disposition of result.envelope.report.prior_findings) if (disposition.status === "RESOLVED") known.delete(disposition.id);
      }
      for (const finding of result.envelope.report.findings) known.set(finding.id, finding);
      quality.known_findings = [...known.values()];
      quality.code_review = {
        status: result.verdict === "READY TO OPEN PR" ? "PASS" : result.verdict === "NOT READY" ? "FAIL" : "BLOCKED",
        source: result.envelope.provenance.provider + "-" + result.envelope.run_id,
        evidence: [result.envelope.report.summary, ...result.reasons],
        source_digest: snapshot.source_digest, change_digest: snapshot.change_digest,
        report_path: reportPath, artifact_digest: result.digest, provenance: result.envelope.provenance,
        at: now(),
      };
      quality.review_attempt = { ...attempt, status: "COMPLETE", completed_at: now() };
    } else {
      const result = String(arg(args, "--result") || "").toUpperCase();
      if (!["PASS", "FAIL", "BLOCKED"].includes(result)) throw new Error("--result must be PASS, FAIL, or BLOCKED.");
      if (runId) {
        if (result !== "BLOCKED" || quality.review_attempt?.run_id !== runId || quality.review_attempt?.status !== "RUNNING") throw new Error("Only the active review attempt can record its operational failure.");
        quality.code_review = { ...quality.code_review, status: "BLOCKED", evidence: requireEvidence(args), at: now() };
        quality.review_attempt = { ...quality.review_attempt, status: "BLOCKED", completed_at: now() };
      } else {
        if (job.pr_bound && result === "PASS") throw new Error("Run code-review; PR readiness cannot use a claimed PASS or a different reviewer name.");
        const reviewer = requireRole(args, "--reviewer", job, job.implementation?.last_author);
        const implementationAuthors = Array.isArray(job.implementation?.authors) ? job.implementation.authors : [];
        if (implementationAuthors.includes(reviewer)) throw new Error("Independent Code Reviewer cannot be a previous implementation or fixing author.");
        const evidence = requireEvidence(args);
        const scope = scopeState(project, job.task_id, job.pr_bound === true);
        if (job.pr_bound) {
          // A newer external objection supersedes an in-flight provider, too.
          // Keep it as an observation to investigate; do not invent a source
          // location or severity as if a structured defect had been confirmed.
          quality.known_findings ??= [];
          quality.known_findings.push({ id: "MANUAL-" + crypto.randomUUID(), kind: "external-observation",
            reported_status: result, source: reviewer, evidence: evidence.join("\n"), at: now() });
          if (quality.review_attempt) quality.review_attempt = { ...quality.review_attempt, status: "SUPERSEDED", completed_at: now() };
        }
        quality.code_review = {
          ...quality.code_review, status: result, source: reviewer, evidence,
          source_digest: sourceDigest(project), task_digest: taskDigest(job, project), change_digest: scope.status === "PASS" ? scope.change_digest : null, at: now(),
        };
      }
    }
  } else {
    throw new Error("Unknown quality command: " + command);
  }
  writeJob(project, job);
  return report(job, project);
}
