// Per-finding checkpoints are planning evidence only. Only an independent
// reviewer can close an ID, and the whole PR must still pass the original gate.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { repositoryContext } from "../rules/project-paths.mjs";
import { fingerprint } from "./chunk-state.mjs";
import { chunkGuidance } from "./chunk-guidance.mjs";
import { reviewRequirementsDigest } from "./review-contract.mjs";
import { assertAttempt, nextFinding, recordAttempt } from "./finding-ledger.mjs";

function inputs(project, job, ledger) {
  const { repositoryRoot } = repositoryContext(project);
  const base = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", ledger.base + "^{commit}"],
    { cwd: repositoryRoot, encoding: "utf8", timeout: 10000, windowsHide: true }).trim();
  const contract = [base, reviewRequirementsDigest(job, project), fingerprint(project, "package.json")];
  const cache = new Map();
  return files => {
    if (!files.length || files.length > 64) throw new Error("Supply at most 63 affected callers or tests.");
    const values = files.map(file => {
      if (!cache.has(file)) cache.set(file, fingerprint(repositoryRoot, file));
      return [file, cache.get(file)];
    });
    return createHash("sha256").update(JSON.stringify([contract, values])).digest("hex");
  };
}

function refresh(ledger, digest) {
  for (const entry of ledger.entries) {
    if (entry.status === "VERIFIED" && entry.digest !== digest(entry.files)) {
      entry.status = "OPEN";
      entry.digest = null;
    }
  }
  return ledger;
}

export function currentQueue(project, job) {
  const ledger = job.quality?.finding_ledger;
  if (!ledger?.entries.some(e => e.status === "VERIFIED")) return ledger;
  return refresh(structuredClone(ledger), inputs(project, job, ledger));
}

export function focusAction(project, job, ledger) {
  const entry = ledger && nextFinding(ledger);
  if (!entry) return { action: "FINAL_REVIEW" };
  const { id, severity, file, line, symbol, title, recommendation, attempts, requires_new_strategy } = entry;
  return {
    action: "FIX", next: { id, severity, file, line, symbol, title, recommendation, attempts, requires_new_strategy },
    guidance: chunkGuidance(project, { taskId: job.task_id, title, files: [file] }),
  };
}

export function startFocus(project, job, { id, dependencies, evidence, strategy }) {
  const ledger = job.quality.finding_ledger;
  if (!job.pr_bound || !ledger || job.quality.review_attempt?.status === "RUNNING") {
    throw new Error("Focused checks need an existing independent review and no review in progress.");
  }
  if (!evidence?.trim() || evidence.length > 2000 || strategy?.length > 500) {
    throw new Error("Supply concise evidence of the focused inspection and a short strategy.");
  }
  const digest = inputs(project, job, ledger);
  // A fix can touch a previously checked caller. Accept the ID selected before
  // editing and requeue affected receipts immediately after its check.
  const queue = nextFinding(ledger)?.id === id ? ledger : refresh(structuredClone(ledger), digest);
  assertAttempt(queue, id, strategy);
  const selected = nextFinding(queue);
  const files = [...new Set([selected.file, ...selected.files, ...dependencies])];
  return { id, files, evidence, strategy, digest: digest(files), queue, prior: JSON.stringify(ledger) };
}

export function finishFocus(project, job, focus, record) {
  if (job.quality.review_attempt?.status === "RUNNING" || JSON.stringify(job.quality.finding_ledger) !== focus.prior) {
    throw new Error("Review or finding queue changed while the check ran. Re-read the next finding.");
  }
  const digest = inputs(project, job, focus.queue);
  const { id, files, evidence, strategy } = focus;
  if (digest(files) !== focus.digest) record.status = "STALE";
  const ledger = recordAttempt(focus.queue, id, {
    passed: record.status === "PASS", evidence, strategy, files, digest: focus.digest,
  });
  ledger.entries.find(entry => entry.id === id).check = record.script;
  job.quality.finding_ledger = refresh(ledger, digest);
  return { finding_id: id, check_status: record.status, ...focusAction(project, job, ledger) };
}
