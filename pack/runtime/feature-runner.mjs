import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { planImpact } from "./feature-impact.mjs";
import { featureState, markFeatures, coveredHead, rememberCommitted, workingVersions, advanceBaseline } from "./feature-state.mjs";
import { validateFeatureReport } from "./feature-review.mjs";
import { loadJob, writeJob } from "./work-progress.mjs";
import { sourceDigest, invalidateReview } from "./quality-pipeline.mjs";
import { captureReviewSnapshot, sameReviewSnapshot, loadReviewArtifact, storeFeatureArtifact } from "./review-contract.mjs";
import { updateLedger } from "./finding-ledger.mjs";

// The full report already persists its observation point, even on failure.
// Use it only for findings from that exact run, never as feature approval.
function fullObservation(project, job, snapshot, runId, review) {
  if (!review?.artifact_digest || !review.report_path?.endsWith("/" + runId + ".json")) return null;
  let receipt;
  try {
    receipt = loadReviewArtifact(project, review.report_path, review.artifact_digest);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (receipt.run_id !== runId || receipt.task_id !== job.task_id || receipt.snapshot.repository_root !== snapshot.repository_root
    || receipt.snapshot.branch !== snapshot.branch || !Array.isArray(receipt.snapshot.publication_state)) {
    throw new Error("Invalid repair observation.");
  }
  const heads = new Map(receipt.snapshot.publication_state.map(p =>
    [p.file, p.variants || p.head_entry !== p.working_entry ? null : receipt.snapshot.head]));
  return { versions: new Map(workingVersions(receipt.snapshot)), heads };
}

function writePatch(snapshot, state, job, directory) {
  const old = (job.quality.feature_reviews || []).filter(r => state.affected.includes(r.id));
  const opts = { cwd: snapshot.repository_root, timeout: 10000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
  const previous = coveredHead(old[0]);
  const usable = head => /^[a-f0-9]{40,64}$/.test(head)
    && spawnSync("git", ["merge-base", "--is-ancestor", head, "HEAD"], opts).status === 0;
  const baseline = old.length === state.affected.length && old.every(r => coveredHead(r) === previous) && usable(previous)
    ? previous : snapshot.merge_base;
  const changed = new Set(snapshot.files);
  const paths = state.files.filter(file => changed.has(file));
  const divergent = snapshot.publication_state.some(p => (p.variants || p.head_entry !== p.working_entry) && paths.includes(p.file));
  // A single diff to the working tree can hide staged or committed versions.
  const parts = [];
  let bytes = 0;
  function append(label, args, files) {
    const patch = spawnSync("git", ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames",
      "--no-color", ...args, "--", ...files], opts);
    if (patch.error || patch.status !== 0) throw new Error("Cannot capture the scoped patch.");
    if (label) parts.push(Buffer.from("\n" + label + " changes\n"));
    bytes += patch.stdout.length;
    if (bytes > opts.maxBuffer) throw new Error("Scoped patch exceeds the evidence size limit.");
    parts.push(patch.stdout);
  }
  if (divergent) {
    append("Committed", [baseline, "HEAD"], paths);
    append("Staged", ["--cached", "HEAD"], paths);
    append("Unstaged", [], paths);
  } else if (paths.length) append(null, [baseline], paths);
  const groups = new Map();
  for (const [file, head] of state.reverted) {
    if (!groups.has(head)) groups.set(head, []);
    groups.get(head).push(file);
  }
  for (const [head, files] of groups) {
    if (!usable(head)) return null;
    const diff = spawnSync("git", ["--literal-pathspecs", "diff", "--no-renames", "--name-only", "-z", head, "HEAD", "--", ...files], opts);
    if (diff.status !== 0) return null;
    const shown = new Set(diff.stdout.toString().split("\0"));
    if (!files.every(file => shown.has(file))) return null;
    append("Reverted", [head, "HEAD"], files);
  }
  const file = path.join(directory, "fix.patch");
  fs.writeFileSync(file, Buffer.concat(parts), { mode: 0o600, flag: "wx" });
  return file;
}

export async function runFeatureReview(project, options, invoke) {
  const { job } = loadJob(project, options.taskId);
  const quality = job.quality;
  if (quality.review_attempt?.status === "RUNNING") throw new Error("A full review is in progress.");
  if (!job.pr_bound || job.task_id !== options.taskId || (job.status === "DONE" && !options.featureStatus)) {
    throw new Error("Scoped review requires the matching PR-bound task.");
  }
  let { fixes, dependencies = [] } = options;
  const base = { task_id: job.task_id, scope: "FEATURES" };
  const snapshot = captureReviewSnapshot(project, job, sourceDigest, {
    allowEmpty: !fixes.length && !options.featureStatus && Boolean(quality.feature_baseline?.length),
  });
  if (!snapshot) return { ...base, verdict: "NOT READY", action: "SELECT_FIX",
    reasons: ["All previously reviewed changes left the diff. Confirm the intended repair before continuing."] };
  const versions = new Map(workingVersions(snapshot));
  const pending = (quality.feature_pending || []).filter(([file]) => versions.has(file));
  const prior = new Map([...pending, ...(quality.feature_baseline || [])]);
  const changed = new Set([...versions.keys(), ...prior.keys()]);
  for (const file of changed) if (versions.get(file) === prior.get(file)) changed.delete(file);
  // A defect may be reported in an unchanged consumer. Keep each repair's
  // callers attached only to its own edited inputs, including that consumer.
  const repairLinks = [];
  const observedReverts = new Map();
  if (options.repairs?.length) {
    fixes = [];
    const references = new Map(quality.finding_ledger?.observations?.map(ref => [ref.run_id, ref]));
    const observations = new Map();
    for (const repair of options.repairs) {
      const run = repair.review_key;
      // Older ledgers may have only the current full report. Its run ID must match.
      const reference = references.get(run) ?? quality.code_review;
      if (!observations.has(run)) observations.set(run, fullObservation(project, job, snapshot, run, reference));
      const observation = observations.get(run);
      const edited = repair.files.filter(file => observation
        ? versions.get(file) !== observation.versions.get(file) : changed.has(file));
      // A missing observation or no distinguishable edit cannot identify a
      // provider among several inputs. Do not persist a guessed direction.
      if (repair.files.length > 1 && (!edited.length || (!observation && !reference?.scoped))) {
        return { ...base, verdict: "NOT READY", action: "SELECT_FIX", files: repair.files,
          reasons: ["Select the edited provider for " + repair.id + " with --fix <provider> --depends-on <caller>."] };
      }
      if (observation) for (const file of edited) {
        if (!versions.has(file)) observedReverts.set(file, observation.heads.get(file));
      }
      const roots = edited.length ? edited : repair.files.filter(file => versions.has(file));
      if (!roots.length) return { ...base, verdict: "NOT READY", action: "SELECT_FIX",
        reasons: ["Select a changed input for " + repair.id + " with --fix."] };
      fixes.push(...roots);
      // When the reported file itself changed, --depends-on names its
      // callers, even if they are also selected for their own edits.
      const providers = roots.includes(repair.file) ? [repair.file] : roots;
      for (const provider of providers) for (const caller of repair.files) {
        if (!providers.includes(caller)) repairLinks.push([provider, caller]);
      }
    }
  } else if (!fixes.length && !options.featureStatus) {
    fixes = [...changed];
    if (!fixes.length && quality.last_feature_review) {
      fixes = quality.last_feature_review.selected.filter(file => versions.has(file));
      dependencies = quality.last_feature_review.callers;
    }
    if (!fixes.length) return { ...base, verdict: "NOT READY", action: "SELECT_FIX",
      reasons: ["Select a changed input with --fix."] };
  }
  const state = featureState(job, snapshot, fixes, dependencies, repairLinks, observedReverts);
  if (options.featureStatus) {
    const features = state.features.map(({ id, files }) => ({ id, files, status: state.progress(id) }));
    return { ...base, verdict: "FEATURE STATUS", features };
  }
  const { files, affected } = state;
  if (!files.length || !affected.length) throw new Error("Select a changed file or feature with --fix.");
  const known = quality.known_findings || [];
  const previous = known.filter(f => files.includes(f.file));
  // Check normalized Git blobs and modes as well as the worktree digest.
  if (!previous.some(f => f.severity !== "P3") && !files.some(file => changed.has(file))
    && affected.every(id => state.status(id) === "REVIEWED")) {
    if (rememberCommitted(quality, state)) writeJob(project, job);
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
    const ledger = quality.finding_ledger?.entries || [];
    const outside = new Set([...ledger, ...known].filter(f => !files.includes(f.file)).map(f => f.id));
    const evidence = writePatch(snapshot, state, job, directory);
    if (!evidence) return { ...base, affected, files, verdict: "VERIFICATION BLOCKED",
      reasons: ["Cannot recover the previous version of reverted inputs: " + [...state.reverted.keys()].join(", ")] };
    const context = {
      ...base, files, affected, original_intent: job.title,
      repository_root: snapshot.repository_root, project_root: project,
      features,
      previous_findings: previous, reserved_ids: [...outside], resolved_ids: ledger
        .filter(e => e.status === "RESOLVED" && files.includes(e.file)).map(e => e.id),
      requirements: requirements.map(({ id, description, acceptance }) => ({ id, description, acceptance })),
      executed_checks: quality.checks.filter(c => c.source_digest === snapshot.source_digest && c.change_digest === snapshot.change_digest)
        .map(({ script, status, exit_code }) => ({ script, status, exit_code })),
      change_evidence: evidence,
      deleted_files: files.filter(file => !state.version(file)),
    };
    fs.writeFileSync(contextFile, JSON.stringify(context), { mode: 0o600, flag: "wx" });
    const { report, provenance } = await invoke(contextFile, snapshot.repository_root, runId);
    const after = captureReviewSnapshot(project, job, sourceDigest);
    const current = featureState(job, after, fixes, dependencies, repairLinks, observedReverts);
    if (!sameReviewSnapshot(snapshot, after, true) || JSON.stringify(affected) !== JSON.stringify(current.affected)
      || before.some((key, i) => key !== current.digest(affected[i]))) {
      throw new Error("Source or feature dependencies changed during scoped review.");
    }
    const { verdict, complete, reasons } = validateFeatureReport(report, context);
    if (report.findings.some(f => outside.has(f.id))) throw new Error("Finding ID already belongs to a different scope.");
    const remaining = new Map(known.map(f => [f.id, f]));
    if (complete) for (const item of report.prior_findings) {
      if (item.status === "RESOLVED") remaining.delete(item.id);
    }
    for (const finding of report.findings) remaining.set(finding.id, finding);
    quality.known_findings = [...remaining.values()];
    quality.finding_ledger = {
      ...updateLedger(quality.finding_ledger, { ...report, blocked: !complete }, runId, complete ? { scoped: true } : null),
      base: snapshot.base,
    };
    // A downstream defect must not reopen a provider that passed inspection.
    // Incomplete coverage cannot certify even the seemingly clean subset.
    markFeatures(job, state, affected, complete ? "REVIEWED" : "BLOCKED", runId, complete);
    if (verdict === "FAIL") {
      const broken = report.findings.filter(f => f.severity !== "P3").map(f => f.file);
      const failed = planImpact(state.features, broken).affected.filter(id => selected.has(id));
      markFeatures(job, state, failed, "FAIL", runId, complete);
    }
    // A partial report must never be imported as a full PR approval.
    if (verdict !== "PASS") invalidateReview(job);
    if (complete) advanceBaseline(quality, versions, files);
    const report_path = storeFeatureArtifact(project, job.task_id, runId, report);
    quality.last_feature_review = { run_id: runId, selected: state.selected, callers: dependencies || [],
      verdict, provenance, report_path };
    writeJob(project, job);
    return { ...base, run_id: runId, affected, files, verdict: verdict === "PASS" ? "FEATURES REVIEWED"
      : verdict === "FAIL" ? "NOT READY" : "VERIFICATION BLOCKED", reasons, findings: report.findings, usage: provenance.usage };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
