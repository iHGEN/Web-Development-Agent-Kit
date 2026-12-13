#!/usr/bin/env node
// Explicit shortcut intent must survive routing without authorizing quoted,
// negated or explanatory text. These assertions never launch a provider or PR.
import assert from "node:assert/strict";
import { resolveChangesReviewIntent } from "../pack/runtime/changes-review-intent.mjs";

for (const request of [
  "review these changes @autofix", "Review my changes #autofix",
  "  Please review the changes with @autofix.  ",
  "check current changes --auto-fix=true", "review changes auto fix true",
  "review these changes --auto-fix true", "review these changes --auto-fix",
]) {
  const input = { "--request": request };
  const result = resolveChangesReviewIntent(input);
  assert.equal(result["--auto-fix"], true, request);
  assert.equal(result["--no-pr"], undefined);
  assert.equal(input["--auto-fix"], undefined, "Intent resolution must not mutate caller options.");
}
for (const request of [
  "review these changes @autofix --no-pr", "Review my changes #autofix --no-pr=true.",
  "review these changes @autofix --no-pr true", "review these changes --auto-fix true --no-pr true",
]) {
  for (const options of [{}, { "--auto-fix": true }]) {
    const result = resolveChangesReviewIntent({ ...options, "--request": request });
    assert.equal(result["--auto-fix"], true);
    assert.equal(result["--no-pr"], true, "A request for local fixes must survive an explicit autofix CLI flag.");
  }
  assert.throws(() => resolveChangesReviewIntent({ "--request": request, "--no-pr": false }), /Conflicting PR instructions/);
}
for (const request of [
  "review these changes @autofix", "review these changes @autofix --no-pr",
]) {
  const result = resolveChangesReviewIntent({ "--request": request, "--auto-fix": false });
  assert.equal(result["--auto-fix"], false, "An explicit read-only override must disable fixing.");
  assert.equal(result["--no-pr"], undefined);
}
for (const request of [
  "review these changes --auto-fix=false", "review these changes --auto-fix false",
  "Please check my changes auto fix false.", "review changes --auto-fix=false --no-pr true",
]) {
  for (const options of [{}, { "--auto-fix": true }, { "--auto-fix": false }]) {
    const result = resolveChangesReviewIntent({ ...options, "--request": request });
    assert.equal(result["--auto-fix"], false, "The exact original read-only request must override a conflicting forwarded true flag.");
  }
}
for (const request of [
  "review these changes",
  "review these changes @autofix --no-pr false", "review these changes --auto-fix true but do not fix anything",
  "explain @autofix", "why does review these changes @autofix fail?",
  "Do not review these changes @autofix", "don't review these changes @autofix",
  'review these changes "@autofix"', '`review these changes @autofix`',
  'The example is "review these changes @autofix"',
  "if ready, review these changes @autofix", "review these changes @autofix but do not fix anything",
  "review these changes @autofix --no-pr --no-pr=false", "review these changes @autofix @autofix",
  "review these changes\n@autofix", "review these changes @autofix\n--no-pr",
  "https://example.invalid/review-these-changes-@autofix", "// review these changes @autofix",
]) {
  const result = resolveChangesReviewIntent({ "--request": request });
  assert.equal(result["--auto-fix"], undefined, `Non-command text authorized fixing: ${request}`);
  assert.equal(result["--no-pr"], undefined);
}
assert.equal(resolveChangesReviewIntent({ "--request": "Review a custom selected task", "--auto-fix": true })["--auto-fix"], true);
assert.deepEqual(resolveChangesReviewIntent({ help: true }), { help: true });
console.log("Changes review intent: PASS (explicit shortcuts, local-only requests, read-only overrides and non-command rejection).");
