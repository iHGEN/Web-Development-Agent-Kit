// Offline fixture for paired live reviews. Only send full or focused to the
// reviewer. The cases, expected outcomes and local oracle stay in this process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planImpact } from "../pack/runtime/feature-impact.mjs";

// The first three modules are sibling subfeatures. A correction is [old, new].
// Each public entry point has executable probes for the original failure and
// independently selected boundary cases. No test expectations go in the prompt.
const cases = [
  {
    name: "shipping", contract: "Quote 600 cents per started kilogram. Inputs are positive kilograms with up to four decimal places.",
    modules: {
      weight: ["export const grams = kg => Math.floor(kg) * 1000;", "export const grams = kg => Math.round(kg * 1000);"],
      address: 'export const postcode = text => text.trim().toUpperCase();',
      label: 'export const label = (order, box) => [order, box].join("-");',
      tariff: 'import { grams } from "./weight.mjs";\nexport const bands = kg => Math.ceil(grams(kg) / 1000);',
      quote: 'import { bands } from "./tariff.mjs";\nexport const quote = kg => 600 * bands(kg);',
    },
    probes: [["quote(1.25)", 1200], ["quote(2)", 1200], ["quote(1.0004)", 1200]],
  },
  {
    name: "booking", contract: "A room is available when the requested nonempty half-open interval [start,end) overlaps no existing booking. Times are integer minutes.",
    modules: {
      range: 'export const range = (start, end) => ({ start, end });',
      duration: 'export const minutes = ({ start, end }) => end - start;',
      date: 'export const day = date => date.toISOString().slice(0, 10);',
      conflict: ['export const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;',
        'export const overlaps = (a, b) => a.start < b.end && b.start < a.end;'],
      schedule: 'import { overlaps } from "./conflict.mjs";\nexport const available = (slot, booked) => !booked.some(b => overlaps(slot, b));',
    },
    probes: [["available({start:5,end:8}, [{start:1,end:5}])", true],
      ["available({start:5,end:8}, [{start:7,end:9}])", false], ["available({start:5,end:8}, [])", true]],
  },
  {
    name: "cart", contract: "Subtract the discount rounded down to whole cents. Only an absent or null rate defaults to 10%. Rates are integers 0–100, prices 0–100000 cents.",
    modules: {
      offer: ['export const percent = rate => rate || 10;', 'export const percent = rate => rate ?? 10;'],
      stock: 'export const inStock = (count, requested) => requested <= count;',
      sku: 'export const sku = (group, id) => group.toUpperCase() + "-" + id;',
      discount: 'import { percent } from "./offer.mjs";\nexport const savings = (price, rate) => Math.floor(price * percent(rate) / 100);',
      total: 'import { savings } from "./discount.mjs";\nexport const total = (price, rate) => price - savings(price, rate);',
    },
    probes: [["total(80,0)", 80], ["total(19,null)", 18], ["total(101,100)", 0]],
  },
  {
    name: "seating", contract: 'For a dense boolean array, return "Seat N" for the first unoccupied seat, numbering from 1. True means occupied. Return "Standby" if none are free.',
    modules: {
      row: ['export const first = row => row.indexOf(true);', 'export const first = row => row.indexOf(false);'],
      capacity: 'export const remaining = row => row.filter(taken => !taken).length;',
      zone: 'export const zone = code => code.split("-")[0];',
      assign: 'import { first } from "./row.mjs";\nexport function assign(row) { const i = first(row); return i >= 0 ? i : null; }',
      badge: 'import { assign } from "./assign.mjs";\nexport function badge(row) { const n = assign(row); return n ? "Seat " + (n + 1) : "Standby"; }',
    },
    probes: [['badge([true,false])', "Seat 2"], ['badge([true])', "Standby"], ['badge([false,true])', "Seat 1"]],
  },
  {
    name: "ranking", contract: "Return the ID of the highest scoring player. Break ties by lowest numeric ID. Return null for an empty list. All IDs and scores are small integers.",
    modules: {
      player: 'export const player = (id, score) => ({ id, score });',
      points: 'export const points = rounds => rounds.reduce((a,b) => a + b, 0);',
      team: 'export const members = (roster, team) => roster.filter(p => p.team === team);',
      order: ['export const compare = (a,b) => a.score - b.score;', 'export const compare = (a,b) => b.score - a.score || a.id - b.id;'],
      leaderboard: 'import { compare } from "./order.mjs";\nexport const winner = players => [...players].sort(compare)[0]?.id ?? null;',
    },
    probes: [["winner([{id:7,score:2},{id:9,score:3}])", 9], ["winner([{id:9,score:0},{id:0,score:0}])", 0], ["winner([])", null]],
  },
  {
    name: "reports", contract: "Count scheduled runs at start and every step through cutoff inclusive. Use integer minutes in a single day and a positive integer step.",
    modules: {
      interval: 'export const interval = minutes => ({ step: minutes });',
      clock: 'export const time = (hour, minute) => 60 * hour + minute;',
      day: 'export const weekdays = dates => dates.filter(date => ![0,6].includes(date.getDay()));',
      repeats: ['export const count = (start,end,step) => Math.max(0, Math.floor((end-start)/step));',
        'export const count = (start,end,step) => start >= end ? 0 : 1 + Math.floor((end-start)/step);'],
      summary: 'import { count } from "./repeats.mjs";\nexport const runs = (start,cutoff,step) => count(start,cutoff,step);',
    },
    probes: [["runs(15,45,10)", 4], ["runs(20,19,10)", 0], ["runs(20,20,10)", 1]],
  },
];

function makePrompt(id, contract, diff, sources) {
  return [
    `PR-${id}. Review the resulting JavaScript against this contract: ${contract}`,
    "Report a remaining functional defect only if you can give a concrete failing input. Ignore style, coverage and unrelated behavior. No tools.",
    `Return exactly one line: PR-${id} | BUG or OK | path and brief evidence. Choose one verdict.`,
    "Git diff", diff, "Resulting sources", sources,
  ].join("\n");
}

export function makePackets() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "feature-review-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|NODE_OPTIONS)/i.test(name)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(cwd, ".git", "empty"), GIT_CONFIG_NOSYSTEM: "1" });
  const run = (command, ...args) => execFileSync(command, args, { cwd, env, encoding: "utf8", timeout: 15000, windowsHide: true });
  const git = (...args) => run("git", ...args).trimEnd();
  let base = "main";
  try {
    git("init", "-q", "-b", base);
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("commit", "-qm", "Start stack", "--allow-empty");
    return cases.map(({ name, modules, contract, probes }, index) => {
      const id = index + 1, branch = "feature/" + name;
      const names = Object.keys(modules);
      const file = key => `${name}/${key}.mjs`;
      const changed = names.find(key => Array.isArray(modules[key]));
      const features = [{ id: "inputs", files: [] }, ...names.map((key, position) => ({
        id: key, files: [file(key)], ...(position < 3 ? { parent: "inputs" } : { depends_on: [names[position === 3 ? 0 : 3]] }),
      }))];
      const write = (key, code) => fs.writeFileSync(path.join(cwd, file(key)), code + "\n");
      const check = () => {
        const calls = probes.map(([expression]) => expression);
        const source = `import * as api from "./${file(names.at(-1))}";console.log(JSON.stringify([${calls.map(c => "api." + c).join(",")}]));`;
        const actual = JSON.parse(run(process.execPath, "--input-type=module", "--eval", source));
        return probes.map(([, expected], i) => actual[i] === expected);
      };
      git("switch", "-qc", branch, base);
      fs.mkdirSync(path.join(cwd, name));
      for (const key of names) write(key, Array.isArray(modules[key]) ? modules[key][0] : modules[key]);
      git("add", "--", name);
      git("commit", "-qm", "Implement " + name);
      const reviewed = git("rev-parse", "HEAD");
      assert.equal(check()[0], false, "First probe must reproduce the initial issue.");
      write(changed, modules[changed][1]);
      git("commit", "-qam", "Revise " + name);
      const results = check();
      assert(results[0], "The revision must address the original failing case.");
      const changedPaths = git("diff", "--name-only", reviewed, "HEAD").split("\n");
      const impact = planImpact(features, changedPaths);
      assert.deepEqual(impact.unmapped, []);
      const packet = (from, paths) => makePrompt(id, contract,
        git("diff", "--no-color", "--no-ext-diff", "--no-textconv", from, "HEAD", "--", ...paths),
        paths.map(p => p + "\n" + fs.readFileSync(path.join(cwd, p), "utf8")).join(""));
      const result = { id, base, branch, features, changedPaths,
        full: packet(base, names.map(file).sort()), focused: packet(reviewed, impact.files),
        expected: results.every(Boolean) ? "OK" : "BUG" };
      base = branch;
      return result;
    });
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}
