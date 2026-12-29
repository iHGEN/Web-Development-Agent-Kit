import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { planImpact } from "./feature-impact.mjs";
import { featureState, markFeatures, committedHead, workingVersions } from "./feature-state.mjs";
import { validateFeatureReport } from "./feature-review.mjs";
import { loadJob, writeJob } from "./work-progress.mjs";
import { sourceDigest, invalidateReview } from "./quality-pipeline.mjs";
import { captureReviewSnapshot, sameReviewSnapshot } from "./review-contract.mjs";
import { updateLedger } from "./finding-ledger.mjs";

function writePatch(snapshot, state, job, directory) {
  const old = (job.quality.feature_reviews || []).filter(r => state.affected.includes(r.id));
  const opts = { cwd: snapshot.repository_root, timeout: 10000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
  const previous = old[0]?.head;
  const baseline = old.length === state.affected.length && /^[a-f0-9]{40,64}$/.test(previous)
    && old.every(r => r.head === previous) && spawnSync("git", ["merge-base", "--is-ancestor", previous, "HEAD"], opts).status === 0
    ? previous : snapshot.merge_base;
  const patch = spawnSync("git", ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames",
    "--no-color", baseline, "--", ...state.files], opts);
  if (patch.error || patch.status !== 0) throw new Error("Cannot capture the scoped patch.");
  const file = path.join(directory, "fix.patch");
  fs.writeFileSync(file, patch.stdout, { mode: 0o600, flag: "wx" });
  return file;
}

export async function runFeatureReview(project, options, invoke) {
  const { job } = loadJob(project, options.taskId);
  const quality = job.quality;
  if (quality.review_attempt?.status === "RUNNING") throw new Error("A full review is in progress.");
  if (!job.pr_bound || job.task_id !== options.taskId || (job.status === "DONE" && !options.featureStatus)) {
    throw new Error("Scoped review requires the matching PR-bound task.");
  }
  const snapshot = captureReviewSnapshot(project, job, sourceDigest);
  let { fixes, dependencies } = options;
  if (!fixes.length && !options.featureStatus) {
    const prior = new Map(quality.feature_baseline);
    fixes = workingVersions(snapshot).filter(([file, entry]) => prior.get(file) !== entry).map(([file]) => file);
    if (!fixes.length && quality.last_feature_review) {
      fixes = quality.last_feature_review.selected;
      dependencies = quality.last_feature_review.callers;
    }
  }
  const state = featureState(job, snapshot, fixes, dependencies);
  const base = { task_id: job.task_id, scope: "FEATURES" };
  if (options.featureStatus) {
    const features = state.features.map(({ id, files }) => ({ id, files, status: state.progress(id) }));
    return { ...base, verdict: "FEATURE STATUS", features };
  }
  const { files, affected } = state;
  if (!files.length || !affected.length) throw new Error("Select a changed file or feature with --fix.");
  const known = quality.known_findings || [];
  const previous = known.filter(f => files.includes(f.file));
  if (!previous.some(f => f.severity !== "P3") && affected.every(id => state.status(id) === "REVIEWED")) {
    return { ...base, verdict: "FEATURES REVIEWED", affected, files, reused: true };
  }
  const runId = randomUUID();
  const selected = new Set(affected);
  const before = affected.map(state.digest);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-feature-"));
  try {
    const contextFile = path.join(directory, "context.json");
    const features = state.features.filter(f => selected.has(f.id));
    const criteria = new Set(features.flatMap(f => f.requirements || []));
    const requirements = features.every(f => f.requirements?.length)
      ? quality.requirements.filter(r => criteria.has(r.id)) : quality.requirements;
    const context = {
      ...base, files, affected, original_intent: job.title,
      repository_root: snapshot.repository_root, project_root: project,
      features,
      previous_findings: previous, resolved_ids: (quality.finding_ledger?.entries || [])
        .filter(e => e.status === "RESOLVED" && files.includes(e.file)).map(e => e.id),
      requirements: requirements.map(({ id, description, acceptance }) => ({ id, description, acceptance })),
      executed_checks: quality.checks.filter(c => c.source_digest === snapshot.source_digest && c.change_digest === snapshot.change_digest)
        .map(({ script, status, exit_code }) => ({ script, status, exit_code })),
      change_evidence: writePatch(snapshot, state, job, directory),
      deleted_files: files.filter(file => !state.version(file)),
    };
    fs.writeFileSync(contextFile, JSON.stringify(context), { mode: 0o600, flag: "wx" });
    const { report, provenance } = await invoke(contextFile, snapshot.repository_root, runId);
    const after = captureReviewSnapshot(project, job, sourceDigest);
    const current = featureState(job, after, fixes, dependencies);
    if (!sameReviewSnapshot(snapshot, after, true) || JSON.stringify(affected) !== JSON.stringify(current.affected)
      || before.some((key, i) => key !== current.digest(affected[i]))) {
      throw new Error("Source or feature dependencies changed during scoped review.");
    }
    const { verdict, complete, reasons } = validateFeatureReport(report, context);
    const outside = new Set(known.filter(f => !previous.includes(f)).map(f => f.id));
    if (report.findings.some(f => outside.has(f.id))) throw new Error("Finding ID already belongs to a different scope.");
    const remaining = new Map(known.map(f => [f.id, f]));
    if (complete) for (const item of report.prior_findings) {
      if (item.status === "RESOLVED") remaining.delete(item.id);
    }
    for (const finding of report.findings) remaining.set(finding.id, finding);
    quality.known_findings = [...remaining.values()];
    quality.finding_ledger = {
      ...updateLedger(quality.finding_ledger, { ...report, blocked: !complete }, runId), base: snapshot.base,
    };
    // A downstream defect must not reopen a provider that passed inspection.
    // Incomplete coverage cannot certify even the seemingly clean subset.
    markFeatures(job, state, affected, complete ? "REVIEWED" : "BLOCKED", runId, committedHead(snapshot));
    if (verdict === "FAIL") {
      const broken = report.findings.filter(f => f.severity !== "P3").map(f => f.file);
      const failed = planImpact(state.features, broken).affected.filter(id => selected.has(id));
      markFeatures(job, state, failed, "FAIL", runId, committedHead(snapshot));
    }
    // A partial report must never be imported as a full PR approval.
    if (verdict !== "PASS") invalidateReview(job);
    quality.feature_baseline = workingVersions(snapshot);
    quality.last_feature_review = { run_id: runId, selected: state.selected, callers: dependencies || [],
      verdict, provenance, report };
    writeJob(project, job);
    return { ...base, run_id: runId, affected, files, verdict: verdict === "PASS" ? "FEATURES REVIEWED"
      : verdict === "FAIL" ? "NOT READY" : "VERIFICATION BLOCKED", reasons, findings: report.findings, usage: provenance.usage };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
