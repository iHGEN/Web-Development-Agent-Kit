import assert from "node:assert/strict";
import { makePackets } from "../scripts/feature-review-fixture.mjs";
import { planImpact } from "../pack/runtime/feature-impact.mjs";

const packets = makePackets();
assert.deepEqual(packets.map(p => p.expected), ["BUG", "OK", "OK", "BUG", "OK", "BUG"]);
for (const [i, packet] of packets.entries()) {
  const { id, base, features, changedPaths, full, focused } = packet;
  assert.equal(id, i + 1);
  assert.equal(base, i ? packets[i - 1].branch : "main");
  assert.equal(features.filter(f => !f.parent).length, 3);
  assert.equal(features.filter(f => f.parent === "inputs").length, 3);
  assert.equal(changedPaths.length, 1);
  assert.equal(full.split("Git diff")[0], focused.split("Git diff")[0]);
  assert.equal(full.match(/^diff --git /gm).length, 5);
  assert.equal(focused.match(/^diff --git /gm).length, 1);
  const { files } = planImpact(features, changedPaths);
  assert.equal(files.length, [1, 3, 4].includes(id) ? 3 : 2);
  for (const file of features.flatMap(f => f.files)) {
    assert(full.includes(file));
    assert.equal(focused.includes(file), files.includes(file));
  }
  assert(focused.length < full.length);
}
console.log("Feature review fixture: PASS (6 stacked branches, 18 probes per snapshot, 3 residual defects).");
