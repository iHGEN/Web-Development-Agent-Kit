// Called only after validating the independent review artifact and its run ID.
// Local checks can queue a finding for confirmation, never close one.
const text = value => typeof value === "string" && Boolean(value.trim());
const normalized = value => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

export function updateLedger(previousLedger, report, reviewKey, observation = null) {
  if (!text(reviewKey)) throw new Error("A validated review run ID is required.");
  if (previousLedger?.review_key === reviewKey) return structuredClone(previousLedger);

  // Maintain first-seen ordering and keep closed IDs for subsequent regressions.
  const entries = new Map(structuredClone(previousLedger?.entries || []).map(entry => [entry.id, entry]));
  if (!report.blocked) {
    for (const disposition of report.prior_findings) {
      const old = entries.get(disposition.id);
      if (!old || disposition.status !== "RESOLVED") continue;
      if (!text(disposition.evidence)) throw new Error("Closing a finding requires independent evidence.");
      entries.set(old.id, { ...old, status: disposition.status, failures: 0,
        review_key: reviewKey, disposition_evidence: disposition.evidence });
    }
  }
  for (const finding of report.findings) {
    const { id, file, line, symbol, title, recommendation, severity } = finding;
    const old = entries.get(id);
    if (old?.status === "RESOLVED") {
      if (old.file !== file) throw new Error("Resolved finding ID already belongs to another file: " + id);
      if (!text(finding.reopening_evidence)) throw new Error("Reopening " + id + " requires new evidence.");
    }
    // Count a local pass rejected by the reviewer once per attempted repair.
    const rejected = old?.status === "VERIFIED" && severity !== "P3";
    entries.set(id, {
      id, file, line: line ?? null, symbol: symbol ?? null, title, recommendation, severity,
      status: severity === "P3" ? "ADVISORY" : "OPEN",
      first_review: old?.first_review ?? reviewKey, review_key: reviewKey,
      attempts: old?.attempts ?? 0, failures: (old?.failures ?? 0) + Number(rejected),
      strategy: old?.strategy ?? null, evidence: old?.evidence ?? null,
      files: old?.files ?? [], digest: null,
    });
  }
  // A later blocked review can supersede the current report. Keep only the
  // references needed by active findings, without copying whole snapshots.
  const items = Array.from(entries.values());
  const active = new Set(items.filter(e => e.status === "OPEN" || e.status === "VERIFIED").map(e => e.review_key));
  const observations = (previousLedger?.observations || []).filter(o => active.has(o.run_id));
  if (observation && active.has(reviewKey)) observations.push({ run_id: reviewKey, ...observation });
  return { review_key: reviewKey, entries: items, observations };
}

export function nextFinding(ledger) {
  for (const severity of ["P0", "P1", "P2"]) {
    const entry = ledger?.entries.find(item => item.status === "OPEN" && item.severity === severity);
    if (entry) return { ...entry, requires_new_strategy: entry.failures >= 2 };
  }
  return null;
}

export function assertAttempt(ledger, id, strategy) {
  const current = nextFinding(ledger);
  if (!current || current.id !== id) throw new Error("Expected the active finding " + (current?.id || "(none)") + ".");
  if (current.requires_new_strategy && (!text(strategy) || normalized(strategy) === normalized(current.strategy))) {
    throw new Error("Two unsuccessful repairs for " + id + ". Supply a new strategy with --strategy.");
  }
}

export function recordAttempt(ledger, id, { passed, evidence, digest, files, strategy }) {
  assertAttempt(ledger, id, strategy);
  if (typeof passed !== "boolean" || !text(evidence) || !text(digest)
    || !Array.isArray(files) || !files.length || !files.every(text)) {
    throw new Error("A repair attempt needs an executed check, evidence, digest and input files.");
  }
  const result = structuredClone(ledger);
  const item = result.entries.find(entry => entry.id === id);
  if (text(strategy)) {
    if (item.failures >= 2) item.failures = 0;
    item.strategy = strategy.trim();
  }
  item.attempts++;
  if (!passed) item.failures++;
  item.status = passed ? "VERIFIED" : "OPEN";
  item.evidence = evidence;
  item.digest = digest;
  item.files = [...files];
  return result;
}
