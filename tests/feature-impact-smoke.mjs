#!/usr/bin/env node
import assert from "node:assert/strict";
import { planImpact } from "../pack/runtime/feature-impact.mjs";

const room = { id: "room", files: ["room/shared.ts"] };
const login = { id: "login", parent: "room", files: ["room/login.ts", "room/login.test.ts"] };
const teams = { id: "teams", parent: "room", files: ["room/teams.ts", "team-score.ts"] };
const score = { id: "score", parent: "room", files: ["room/score.ts", "team-score.ts"] };
const display = { id: "display", files: ["display.ts"], depends_on: ["room"] };
const archive = { id: "archive", files: ["archive.ts"], depends_on: ["display"] };
const features = [archive, login, score, display, teams, room]; // forward references

const result = planImpact(features, ["room/login.ts", "README.md", "room/login.ts"]);
assert.deepEqual(result, {
  affected: ["archive", "display", "login"],
  files: ["README.md", "archive.ts", "display.ts", "room/login.test.ts", "room/login.ts"],
  unmapped: ["README.md"],
});
assert.deepEqual(planImpact([...features].reverse(), ["README.md", "room/login.ts"]), result);
assert.deepEqual(planImpact(features, ["team-score.ts"]).affected, ["archive", "display", "score", "teams"]);
assert.deepEqual(planImpact(features, ["room/shared.ts"]).affected, features.map(f => f.id).sort());
assert.deepEqual(planImpact(features, ["archive.ts"]).affected, ["archive"], "do not follow dependencies upstream");
assert.deepEqual(planImpact(features, []), { affected: [], files: [], unmapped: [] });
assert.deepEqual(planImpact([], ["new.ts"]), { affected: [], files: ["new.ts"], unmapped: ["new.ts"] });

// Nested aggregate consumers and dependency cycles must terminate. No files
// from unrelated branches, parents or siblings enter the selected set.
const nested = [
  ...features, { id: "app", files: [] }, { id: "viewer", files: [], parent: "app" },
  { id: "tv", parent: "viewer", files: ["tv.ts"], depends_on: ["login", "remote"] },
  { id: "remote", files: ["remote.ts"], depends_on: ["app"] },
  { id: "other", parent: "viewer", files: ["other.ts"] },
];
assert.deepEqual(planImpact(nested, ["room/login.ts"]).affected, ["archive", "display", "login", "remote", "tv"]);
assert.deepEqual(planImpact(nested, ["tv.ts"]).files, ["remote.ts", "tv.ts"]);

for (const file of ["", "  ", "/abs", "./a", "../b", "a//b", "x/../a", "C:/x", "a\\b", "*.ts", ".git/config", "a\0b", 1]) {
  assert.throws(() => planImpact(features, [file]), /path/);
  assert.throws(() => planImpact([{ id: "bad", files: [file] }], []), /path/);
}
assert.throws(() => planImpact([room, room], []), /duplicate/);
assert.throws(() => planImpact([login], []), /Unknown parent/);
assert.throws(() => planImpact([archive], []), /Unknown dependency/);
assert.throws(() => planImpact([{ ...room, parent: "login" }, login], []), /parent cycle/);
assert.throws(() => planImpact([{ ...room, parent: "room" }], []), /parent cycle/);
assert.throws(() => planImpact([{ ...room, depends_on: "login" }], []), /arrays/);
console.log("Feature impact: PASS (subfeatures, shared files, aggregate consumers, cycles and exact paths)");
