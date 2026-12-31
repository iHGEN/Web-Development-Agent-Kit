#!/usr/bin/env node
import assert from "node:assert/strict";
import { assertAttempt, nextFinding, recordAttempt, updateLedger } from "../pack/runtime/finding-ledger.mjs";

const finding = (id, severity) => ({ id, severity, file: "src/" + id + ".js",
  line: 8, title: id + " behavior", recommendation: "Fix the failing branch." });
const review = (findings, prior_findings = [], blocked = false) => ({ findings, prior_findings, blocked });
const disposition = (id, status) => ({ id, status, evidence: "Inspected the caller and regression test." });
const entry = (ledger, id) => ledger.entries.find(item => item.id === id);
const attempt = (ledger, id, passed, strategy) => recordAttempt(ledger, id, {
  passed, strategy, evidence: passed ? "Regression passed" : "Assertion failed",
  digest: "source-digest", files: ["src/" + id + ".js", "tests/features.js"]
});
const cosmetic = finding("STYLE", "P3"), first = finding("ACCOUNT", "P1");
const urgent = finding("ROOM", "P0"), second = finding("SCORE", "P1");
const original = review([cosmetic, first, urgent, second]);
// Each unresolved run retains only its own reference. A scoped confirmation
// must not discard the full review that still owns another finding.
const receipt = id => ({ report_path: id + ".json", artifact_digest: "digest-" + id });
let mixed = updateLedger(null, original, "a", receipt("a"));
mixed = updateLedger(mixed, review([first], [disposition("ACCOUNT", "OPEN")]), "b", receipt("b"));
mixed = updateLedger(mixed, review([], [], true), "c", receipt("c"));
assert.deepEqual(mixed.observations, [{ run_id: "a", ...receipt("a") }, { run_id: "b", ...receipt("b") }]);
mixed = updateLedger(mixed, review([], [disposition("ACCOUNT", "RESOLVED")]), "scoped");
assert.deepEqual(mixed.observations, [{ run_id: "a", ...receipt("a") }]);
mixed = updateLedger(mixed, review([], ["ROOM", "SCORE"].map(id => disposition(id, "RESOLVED"))), "confirmed");
assert.deepEqual(mixed.observations, []);
const init = updateLedger(null, original, "review-1");
assert.equal(nextFinding(init).id, "ROOM");
assert.equal(nextFinding(init).file, urgent.file);
assert.throws(() => attempt(init, "ACCOUNT", true), /active finding ROOM/);
assert.throws(() => recordAttempt(init, "ROOM", { passed: true }), /evidence/);

let ledger = attempt(init, "ROOM", false, "repair mapping");
assert.equal(nextFinding(init).attempts, 0, "updates must not mutate previous state");
ledger = attempt(ledger, "ROOM", false);
assert.equal(nextFinding(ledger).requires_new_strategy, true);
assert.throws(() => assertAttempt(ledger, "ROOM"), /new strategy/);
assert.throws(() => attempt(ledger, "ROOM", true, "  Repair  Mapping "), /new strategy/);
ledger = attempt(ledger, "ROOM", true, "restore membership first");
assert.equal(nextFinding(ledger).id, "ACCOUNT");
assert.equal(entry(ledger, "ROOM").status, "VERIFIED");
assert.equal(entry(ledger, "ROOM").attempts, 3);
assert.deepEqual(updateLedger(ledger, original, "review-1"), ledger, "duplicate import must not reset work");
ledger = attempt(ledger, "ACCOUNT", true);
ledger = attempt(ledger, "SCORE", true);
assert.equal(nextFinding(ledger), null);
assert.equal(entry(ledger, "STYLE").status, "ADVISORY");
assert.throws(() => attempt(ledger, "STYLE", true), /active finding/);

const resolved = disposition("ROOM", "RESOLVED");
ledger = updateLedger(ledger, review([], [resolved], true), "blocked");
assert.equal(entry(ledger, "ROOM").status, "VERIFIED", "incomplete review must not close findings");
assert.equal(entry(ledger, "SCORE").status, "VERIFIED", "a missing disposition must not close a finding");
const open = disposition("ACCOUNT", "OPEN");
ledger = updateLedger(ledger, review([first], [open, resolved, disposition("SCORE", "RESOLVED")]), "review-2");
assert.equal(entry(ledger, "SCORE").status, "RESOLVED");
assert.equal(entry(ledger, "ROOM").status, "RESOLVED");
assert.equal(nextFinding(ledger).failures, 1);
ledger = attempt(ledger, "ACCOUNT", true);
ledger = updateLedger(ledger, review([{ ...first, line: 21 }], [open]), "review-3");
assert.equal(nextFinding(ledger).requires_new_strategy, true, "two rejected local passes require a different approach");
assert.equal(nextFinding(ledger).line, 21);
assert.throws(() => attempt(ledger, "ACCOUNT", true), /new strategy/);
ledger = attempt(ledger, "ACCOUNT", true, "check ownership in the handler");
assert.throws(() => updateLedger(ledger, review([urgent], []), "unverified"), /requires new evidence/);
const regression = { ...urgent, reopening_evidence: "The latest change removed the room check." };
assert.throws(() => updateLedger(ledger, review([{ ...regression, file: "photo.js" }], []), "collision"), /another file/);
ledger = updateLedger(ledger, review([regression], [disposition("ACCOUNT", "RESOLVED")]), "review-4");
assert.equal(nextFinding(ledger).first_review, "review-1");
assert.equal(nextFinding(ledger).attempts, 3, "regression must preserve prior attempts");
assert.equal(ledger.entries.length, 4);
assert.deepEqual(JSON.parse(JSON.stringify(ledger)), ledger);
console.log("Finding ledger: PASS (stable IDs, ordered blockers, selective retries, independent confirmation and advisory backlog)");
