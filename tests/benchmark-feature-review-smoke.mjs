import assert from "node:assert/strict";
import fs from "node:fs";
import { benchmark, measure } from "../scripts/benchmark-feature-review.mjs";

const fixture = [{ id: 1, expected: "BUG" }, { id: 2, expected: "OK" }];
const events = (text, usage) => [
  { type: "item.completed", item: { type: "agent_message", text } },
  { type: "turn.completed", usage },
].map(e => JSON.stringify(e)).join("\n");
const message = "PR-1 | BUG | a.js input 4 fails\nPR-2 | OK | b.js preserves 4";
const counts = { input_tokens: 100, output_tokens: 20, cached_input_tokens: 32 };
assert.equal(measure(events(message, counts), fixture).correct, 2);
assert.equal(measure(events(message + "\nPR-2 | BUG | duplicate"), fixture).correct, 1);
assert.equal(measure(events(message), fixture).total_tokens, null);
assert.equal(measure(events(message, { input_tokens: -5, output_tokens: 1 }), fixture).input_tokens, null);
assert.throws(() => measure('{"type":"item.started","item":{"type":"command_execution"}}', fixture));
assert.throws(() => measure("private stderr", fixture), /Malformed provider event/);
assert.throws(() => measure(events(message) + "\n" + events(message), fixture));

const dirs = [];
const fake = (bin, args, options) => {
  assert.equal(bin, "codex");
  assert.equal(args.at(-1), "-");
  for (const option of ["--ephemeral", "--json", "read-only", "features.shell_tool=false", "features.hooks=false"]) assert(args.includes(option));
  assert.equal(options.shell, false);
  assert.deepEqual(fs.readdirSync(options.cwd), []);
  assert.equal(options.input.match(/^PR-\d+\. Review/gm).length, 6);
  dirs.push(options.cwd);
  return { status: 0, stdout: events(message, counts) };
};
for (const args of [[], ["--live","--repeat","3"], ["--live","--packets"], ["--live","--source","private.js"]]) {
  assert.throws(() => benchmark(args, fake));
}
const packets = benchmark(["--packets"], fake);
assert.deepEqual(Object.keys(packets), ["full", "focused"]);
assert.equal(dirs.length, 0);
const { sessions } = benchmark(["--live", "--repeat", "2"], fake);
assert.deepEqual(sessions.map(s => s.arm), ["full", "focused", "focused", "full"]);
assert(sessions.every(s => s.elapsed_ms >= 0 && s.total_tokens === 120 && s.cached_input_tokens === 32));
assert.equal(new Set(dirs).size, 4);
assert(dirs.every(dir => !fs.existsSync(dir)));
const failed = benchmark(["--live"], () => ({ status: 1, stderr: "private stderr" }));
assert.equal(failed.failed_arm, "full");
assert(!JSON.stringify(failed).includes("private stderr"));
console.log("Offline paired reviewer benchmark: PASS");
