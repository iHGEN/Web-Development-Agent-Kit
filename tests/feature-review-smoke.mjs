#!/usr/bin/env node
// Pure contract probes. No provider, repository operations or network calls.
import assert from "node:assert/strict";
import { featurePrompt, validateFeatureReport } from "../pack/runtime/feature-review.mjs";
import { validateReviewReport } from "../pack/runtime/review-contract.mjs";

const path = '/tmp/feature "context"/review.json';
const prompt = featurePrompt(path);
for (const token of [JSON.stringify(path), "read-only", "change_evidence", "deleted_files", "repository_root",
  "executed_checks", "previous_findings", "features_reviewed", "reopening_evidence", "verification_gaps"]) {
  assert(prompt.includes(token), "Missing reviewer instruction: " + token);
}
assert.match(prompt, /never approve the whole PR/i);
assert.match(prompt, /never execute repository code/i);

const scope = {
  files: ["src/limit.mjs", "src/old-limit.mjs", "tests/limit.mjs"],
  affected: ["LOWER", "UPPER"],
  previous_findings: [],
};
const report = {
  summary: "Traced both bounds, removed implementation and caller assertions.",
  files_reviewed: [...scope.files].reverse(), features_reviewed: ["UPPER", "LOWER"],
  findings: [], prior_findings: [], verification_gaps: [],
};
const finding = {
  id: "RANGE-1", severity: "P1", file: "src/limit.mjs", symbol: "limit",
  title: "Missing upper bound", trigger: "Call limit(11)", impact: "Caller receives 11 instead of 10.",
  evidence: "The expression Math.max(0, value) returns 11.", recommendation: "Clamp the result to 10.",
};
const assess = (changes = {}, overrides = {}) => validateFeatureReport({ ...report, ...changes }, { ...scope, ...overrides });
assert.deepEqual(assess(), { verdict: "PASS", complete: true, reasons: [] });
assert.throws(() => validateReviewReport(report, scope, {}), /schema/i, "A scoped pass cannot certify PR readiness.");
for (const field of ["files_reviewed", "features_reviewed"]) {
  assert.equal(assess({ [field]: report[field].slice(1) }).verdict, "BLOCKED");
  assert.throws(() => assess({ [field]: [...report[field], report[field][0]] }), /duplicate/);
  assert.throws(() => assess({ [field]: [...report[field], "unexpected"] }), /invalid/i);
}
assert.equal(assess({ verification_gaps: ["Removal patch was incomplete."] }).verdict, "BLOCKED");
assert.throws(() => assess({ verification_gaps: [" "] }), /gap/);
assert.throws(() => assess({ summary: "" }), /summary/);
assert.throws(() => assess({ verdict: "READY TO OPEN PR" }), /scoped/);
assert.throws(() => assess({ findings: null }), /findings/);
assert.throws(() => assess({}, { files: [] }), /scope/);
assert.throws(() => assess({}, { affected: [] }), /scope/);
for (const unsafe of ["../outside", "C:/outside", "/outside", "a\\b", "a/../b", "a//b", "a\0b"]) {
  assert.throws(() => assess({}, { files: [unsafe] }), /selected files/);
}
for (const severity of ["P0", "P1", "P2", "P3"]) {
  const result = assess({ findings: [{ ...finding, severity }] });
  assert.equal(result.verdict, severity === "P3" ? "PASS" : "FAIL");
}
for (const changes of [{ file: "other.mjs" }, { severity: "P4" }, { evidence: "" }, { symbol: null }, { id: "?" }]) {
  assert.throws(() => assess({ findings: [{ ...finding, ...changes }] }));
}
assert.throws(() => assess({ findings: [finding, finding] }), /duplicate/);
const old = { previous_findings: [finding] };
const open = { id: finding.id, status: "OPEN", evidence: finding.evidence };
const resolved = { id: finding.id, status: "RESOLVED", evidence: "The caller now uses Math.min(10, limit(n))." };
assert.equal(assess({}, old).verdict, "BLOCKED");
assert.equal(assess({ prior_findings: [open], findings: [finding] }, old).verdict, "FAIL");
assert.equal(assess({ prior_findings: [resolved] }, old).verdict, "PASS");
assert.throws(() => assess({ prior_findings: [open] }, old), /disagrees/);
assert.throws(() => assess({ prior_findings: [resolved], findings: [finding] }, old), /disagrees/);
assert.throws(() => assess({ prior_findings: [resolved, resolved] }, old), /disposition/);
assert.throws(() => assess({ prior_findings: [resolved] }), /disposition/);
assert.throws(() => assess({ prior_findings: [{ ...resolved, evidence: " " }] }, old), /evidence/);
assert.equal(assess({ prior_findings: [open] },
  { previous_findings: [{ id: finding.id, kind: "external-observation" }] }).verdict, "BLOCKED");
assert.throws(() => assess({ findings: [finding] }, { resolved_ids: [finding.id] }), /reopened/);
assert.equal(assess({ findings: [{ ...finding, reopening_evidence: "A new caller bypasses the cap." }] },
  { resolved_ids: [finding.id] }).verdict, "FAIL");
console.log("Feature review contract: PASS (scope, coverage, priority, gaps, dispositions, reopening and PR isolation)");
