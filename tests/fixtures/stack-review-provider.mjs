#!/usr/bin/env node
// Reuse the normal mock provider's configuration protocol. This fixture reads
// only the two synthetic source modules, never executes project code.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

if (!process.argv.includes("exec")) await import("./mock-code-review-provider.mjs");
const file = process.env.WEB_KIT_CODE_REVIEW_CONTEXT_FILE;
const contextText = fs.readFileSync(file, "utf8");
const context = JSON.parse(contextText);
const patch = fs.readFileSync(context.change_evidence, "utf8");
const number = context.task_id.match(/^PR-(\d+)$/)[1];
const reports = ["min", "max"].map((side, index) => {
  const file = `src/${side}-${number}.mjs`;
  const bound = index ? 10 : 0;
  const input = index ? 15 : -5;
  const guard = index ? "Math.min" : "Math.max";
  const source = fs.readFileSync(file, "utf8");
  assert(patch.includes(`diff --git a/${file} b/${file}`));
  const fixed = source.includes(`${guard}(${bound}, x)`);
  if (!fixed) assert.equal(source, "export const limit = x => x;\n");
  return { file, fixed, id: `LIMIT-${side.toUpperCase()}`, side, input, bound, guard, source };
});
assert.deepEqual(context.snapshot.files.slice().sort(), reports.map(r => r.file).sort());
const failures = reports.filter(r => !r.fixed);
const requirements = context.requirements.map(({ id }) => ({
  id, status: failures.length ? "FAIL" : "PASS", evidence: "Inspected both limit expressions at their respective boundaries."
}));
const output = JSON.stringify({
  schema_version: 1,
  summary: `${failures.length} unresolved range errors.`,
  files_reviewed: context.snapshot.files,
  requirements,
  scenarios: requirements.flatMap(({ id }) => [
    { requirement_id: id, kind: "normal", status: "PASS", scenario: "Interior value", expected: "5", observed: "5", evidence: "Both expressions preserve 5." },
    ...reports.map(r => ({ requirement_id: id, kind: "negative", status: r.fixed ? "PASS" : "FAIL",
      scenario: `Input ${r.input}`, expected: String(r.bound), observed: String(r.fixed ? r.bound : r.input), evidence: r.source.trim() })),
    { requirement_id: id, kind: "integration", status: "PASS", scenario: "Compose limits on 3.", expected: "3", observed: "3", evidence: "Tracing the composition keeps the interior value unchanged." }
  ]),
  boundaries: [{ name: "Range guards", status: "REVIEWED", files: context.snapshot.files, evidence: "Traced the two independent limit functions." }],
  findings: failures.map(r => ({ id: r.id, severity: "P1", file: r.file, symbol: "limit", line: 1,
    title: `Missing ${r.side} boundary`, trigger: `Call limit(${r.input}).`, impact: "Out of range input reaches the consumer.",
    evidence: r.source.trim(), recommendation: `Apply ${r.guard}(${r.bound}, x).` })),
  prior_findings: context.previous_findings.map(({ id }) => {
    const current = reports.find(r => r.id === id);
    return { id, status: current.fixed ? "RESOLVED" : "OPEN", evidence: current.source.trim() };
  }),
  verification_gaps: [],
});
const input = [process.argv.at(-1), contextText, patch, ...reports.map(r => r.source)].join("\n");
const capture = process.env.WEB_KIT_STACK_CAPTURE;
const normalized = input.replaceAll(context.repository_root, "<project>").replaceAll(path.dirname(file), "<exchange>")
  .replaceAll(JSON.stringify(context.repository_root).slice(1, -1), "<project>")
  .replaceAll(JSON.stringify(path.dirname(file)).slice(1, -1), "<exchange>");
for (const [name, value] of [["reviewer-input", normalized], ["reviewer-output", output]]) {
  fs.appendFileSync(path.join(capture, name + ".jsonl"), JSON.stringify(value) + "\n");
}
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: output } }));
