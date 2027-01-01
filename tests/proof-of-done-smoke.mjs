#!/usr/bin/env node
// Plays an agent that claims work it did not do, and checks that the kit notices.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-proof-"));
const env = { ...process.env, HOME: root, USERPROFILE: root };
delete env.CLAUDECODE; delete env.CLAUDE_PROJECT_DIR; delete env.CLAUDE_CODE_SESSION_ID;
const exec = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", windowsHide: true, env, ...options });
const write = (dir, file, content) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), content); };

// The stand-in validator answers from a file and records what it was shown.
const fake = path.join(root, "validator.mjs");
fs.writeFileSync(fake, `import fs from "node:fs";
fs.writeFileSync(process.env.FAKE_SEEN, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, "utf8") }));
// Like the real Codex CLI, refuse a folder outside Git unless told otherwise.
if (process.argv.includes("exec") && !fs.existsSync(".git") && !process.argv.includes("--skip-git-repo-check")) {
  console.error("Not inside a trusted directory and --skip-git-repo-check was not specified."); process.exit(1);
}
if (process.env.FAKE_WAIT) { fs.writeFileSync(process.env.FAKE_WAIT + ".started", ""); while (!fs.existsSync(process.env.FAKE_WAIT)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
if (process.env.FAKE_TOUCH) fs.appendFileSync(process.env.FAKE_TOUCH, "\\n// touched\\n");
const answer = fs.readFileSync(process.env.FAKE_ANSWER, "utf8");
if (answer === "crash") { console.error("not signed in"); process.exit(1); }
console.log(process.argv.includes("exec") ? JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: answer } }) : JSON.stringify({ is_error: false, result: answer }));`);
env.FAKE_SEEN = path.join(root, "seen.json"); env.FAKE_ANSWER = path.join(root, "answer.json");
env.WEB_KIT_VALIDATOR_CLAUDE_BIN = fake; env.WEB_KIT_VALIDATOR_CODEX_BIN = fake;
const answer = value => { fs.rmSync(env.FAKE_SEEN, { force: true }); fs.writeFileSync(env.FAKE_ANSWER, typeof value === "string" ? value : JSON.stringify(value)); };
const pass = (evidence, id = "REQUEST", unfinished = []) => ({ requirements: [...new Set([id, ...(id === "STEP" ? [] : ["REQUEST"])])].map(item => ({ id: item, status: "PASS", reason: "found", evidence })), unfinished, summary: "checked" });

function newProject(name, { git = true, test = null } = {}) {
  const dir = path.join(root, name);
  write(dir, "package.json", JSON.stringify({ name, scripts: test ? { test } : { test: "echo \"Error: no test specified\" && exit 1" } }));
  write(dir, "src/app.js", "export const routes = [];\n");
  assert.equal(exec(process.execPath, [path.join(repo, "scripts/agent-kit.mjs"), "install", dir], { cwd: repo }).status, 0);
  if (git) for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]]) assert.equal(exec("git", args, { cwd: dir }).status, 0);
  const tool = path.join(dir, ".agent-core/bin/work-progress.mjs");
  const call = args => exec(process.execPath, [tool, ...args, "--project", dir], { cwd: dir });
  return { dir,
    ok: (...args) => { const r = call(args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); },
    fail: (...args) => { const r = call(args); assert.notEqual(r.status, 0, "should fail: " + args.join(" ")); return r.stderr + r.stdout; },
    job: id => JSON.parse(fs.readFileSync(path.join(dir, ".agent-core/state/jobs", id + ".json"), "utf8")) };
}
const start = (p, id, size = "SMALL", ...rest) => p.ok("start", "--task-id", id, "--classification", size, "--title", "Add login page", "--local-only", ...rest);
const done = id => ["update", "--task-id", id, "--final-validation", "PASS", "--status", "DONE", "--evidence", "All finished"];

try {
  const login = "export function loginPage() { return '<form id=login>'; }\n";
  const quote = [{ file: "src/login.js", quote: "export function loginPage()" }];
  const p = newProject("app", { test: "node check.js" });
  write(p.dir, "check.js", "require('fs').existsSync('src/login.js') || process.exit(1);\n");
  exec("git", ["add", "-A"], { cwd: p.dir }); exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "check"], { cwd: p.dir });

  // 1. "I finished", with invented numbers and no change at all.
  start(p, "LIE");
  p.ok("update", "--task-id", "LIE", "--status", "TESTING", "--files-changed", "6", "--tests-total", "14", "--tests-passing", "14", "--implementation-total", "3", "--implementation-completed", "3", "--build", "PASS");
  assert.equal(p.job("LIE").evidence.files_changed, 0, "typed file count was trusted");
  assert(p.job("LIE").progress <= 5, "typed numbers created progress");
  assert.match(p.fail(...done("LIE")), /No project file has changed/);
  answer(pass(quote));
  assert.match(p.fail("validate-work", "--task-id", "LIE"), /No project file has changed/);
  assert(!fs.existsSync(env.FAKE_SEEN), "an AI session was spent on work that did not happen");
  assert.match(p.fail("validate-work", "--task-id", "LIE", "--result", "PASS"), /does not accept a claimed result/);

  // 2. Edits that existed before the task are not this task's work.
  write(p.dir, "notes.txt", "user's own edit\n");
  start(p, "OLD");
  assert.match(p.fail(...done("OLD")), /No project file has changed/);
  write(p.dir, "notes.txt", "changed during the task\n");
  assert.match(p.fail(...done("OLD")), /Tests have not passed/);
  fs.rmSync(path.join(p.dir, "notes.txt"));

  // 3. Real change, but the tests were never run, then fail, then go stale.
  start(p, "TESTS");
  write(p.dir, "src/other.js", "export const x = 1;\n");
  assert.match(p.fail(...done("TESTS")), /Tests have not passed on the current code/);
  assert.equal(p.ok("check-run", "--task-id", "TESTS", "--script", "test").status, "FAIL");
  assert.match(p.fail(...done("TESTS")), /last ended FAIL/);
  write(p.dir, "src/login.js", login);
  assert.equal(p.ok("check-run", "--task-id", "TESTS", "--script", "test").status, "PASS");
  write(p.dir, "src/other.js", "export const x = 2;\n");
  assert.match(p.fail(...done("TESTS")), /Tests have not passed on the current code/);
  p.ok("check-run", "--task-id", "TESTS", "--script", "test");
  p.ok(...done("TESTS")); // An honest small task needs no AI validator.
  assert.deepEqual([p.job("TESTS").completion.proof_of_done, p.job("TESTS").completion.files_changed], ["VERIFIED", ["src/login.js", "src/other.js"]]);

  // 4. "I checked it, works" on a requirement brings in the validator.
  start(p, "CLAIM");
  const second = [{ file: "src/login.js", quote: "// version two" }]; // Older lines in the same file prove nothing.
  p.ok("requirement-add", "--task-id", "CLAIM", "--id", "REQ-001", "--description", "Login page", "--acceptance", "/login shows a form");
  write(p.dir, "src/login.js", login + "// version two\n");
  p.ok("check-run", "--task-id", "CLAIM", "--script", "test");
  p.ok("requirement-verify", "--task-id", "CLAIM", "--id", "REQ-001", "--result", "PASS", "--manual", "--evidence", "I checked it, works");
  assert.match(p.fail(...done("CLAIM")), /independent validator has not checked/);
  // Half-finished: found by the validator.
  answer({ requirements: [{ id: "REQ-001", status: "FAIL", reason: "the page is never added to routes", evidence: [] }], unfinished: [], summary: "not connected" });
  assert.match(p.fail("validate-work", "--task-id", "CLAIM"), /never added to routes/);
  assert.match(p.fail(...done("CLAIM")), /answered FAIL/);
  const seen = JSON.parse(fs.readFileSync(env.FAKE_SEEN, "utf8"));
  assert(seen.args.includes("--restricted") && seen.args.includes("Read,Grep,Glob"), "validator was not read-only");
  assert(seen.input.includes("src/login.js") && !seen.input.includes("I checked it, works"), "validator was shown the builder's claim");
  // PASS with leftovers is not PASS.
  answer(pass(second, "REQ-001", [{ file: "src/login.js", quote: "// version two", problem: "submit does nothing" }]));
  assert.match(p.fail("validate-work", "--task-id", "CLAIM"), /submit does nothing/);

  // 5. The validator is checked too.
  for (const [bad, expected] of [
    [pass([{ file: "src/login.js", quote: "async function submitLogin()" }], "REQ-001"), /quoted text that is not in/],
    [pass([], "REQ-001"), /PASS without evidence/],
    [pass([{ file: "src/app.js", quote: "export const routes" }], "REQ-001"), /none of the evidence comes from a file this task changed/],
    [pass([{ file: "../outside.js", quote: "anything at all" }], "REQ-001"), /quoted text that is not in/],
    [pass(quote, "REQ-001"), /added or removed/],
    [pass(second, "REQ-999"), /no answer/], ["Looks good to me!", /did not return the required JSON/], ["crash", /not signed in/]]) {
    answer(bad);
    assert.match(p.fail("validate-work", "--task-id", "CLAIM"), expected);
    p.fail(...done("CLAIM"));
  }
  env.FAKE_TOUCH = path.join(p.dir, "src/login.js");
  answer(pass(second, "REQ-001"));
  assert.match(p.fail("validate-work", "--task-id", "CLAIM"), /changed while it was being validated/);
  delete env.FAKE_TOUCH;
  p.ok("check-run", "--task-id", "CLAIM", "--script", "test");
  p.ok("requirement-verify", "--task-id", "CLAIM", "--id", "REQ-001", "--result", "PASS", "--manual", "--evidence", "ok");
  for (const provider of ["claude", "codex"]) assert.equal(p.ok("validate-work", "--task-id", "CLAIM", "--provider", provider).provider, provider);
  write(p.dir, "src/app.js", "export const routes = ['/login'];\n");
  assert.match(p.fail(...done("CLAIM")), /changed after validation/);
  write(p.dir, "src/app.js", "export const routes = [];\n");
  p.ok(...done("CLAIM"));

  // 6. Medium work always needs the validator; removing code can be proven from the patch.
  exec("git", ["add", "-A"], { cwd: p.dir }); exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work"], { cwd: p.dir });
  start(p, "MED", "MEDIUM", "--request", "Remove the login page");
  p.ok("update", "--task-id", "MED", "--plan-bullets", "3", "--plan-status", "APPROVED");
  p.ok("update", "--task-id", "MED", "--plan-status", "APPROVED", "--status", "IMPLEMENTING");
  write(p.dir, "src/login.js", "export {};\n");
  p.ok("check-run", "--task-id", "MED", "--script", "test");
  assert.match(p.fail(...done("MED")), /independent validator has not checked/);
  answer(pass([{ file: "src/login.js", quote: "return '<form id=login>'" }]));
  p.ok("validate-work", "--task-id", "MED");
  assert(JSON.parse(fs.readFileSync(env.FAKE_SEEN, "utf8")).input.includes("Remove the login page"), "validator did not get the original request");
  p.ok(...done("MED"));

  // 7. Projects with no test suite, and no Git, still need proof from the validator.
  for (const git of [true, false]) {
    const q = newProject(git ? "untested" : "nogit", { git });
    start(q, "T");
    assert.match(q.fail(...done("T")), /No project file has changed/);
    write(q.dir, "src/login.js", login);
    assert.match(q.fail(...done("T")), /independent validator has not checked/);
    answer(pass(quote));
    q.ok("validate-work", "--task-id", "T");
    q.ok(...done("T"));
    assert.deepEqual(q.job("T").completion.files_changed, ["src/login.js"]);
  }
  // Review-only tasks promise no change and are labelled that way.
  p.ok("start", "--task-id", "REVIEW", "--classification", "SMALL", "--review-only");
  p.ok(...done("REVIEW"));
  assert.equal(p.job("REVIEW").completion.proof_of_done, "NOT_APPLICABLE");

  // 8. One agent cannot hand another agent work that it never did.
  const h = newProject("handoff", { test: "node -e 0" });
  start(h, "TEAM", "SMALL", "--request", "Login API and page");
  h.ok("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "backend");
  const pass2 = (...rest) => ["handoff", "--task-id", "TEAM", "--from", "backend", "--to", "frontend", "--step", "POST /api/login checks the password", ...rest];
  assert.match(h.fail("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "frontend"), /has not been verified/);
  assert.match(h.fail("update", "--task-id", "TEAM", "--agent", "frontend", "--handoff"), /only counted a claim|has not been verified/);
  answer(pass([{ file: "src/api.js", quote: "export function login" }], "STEP"));
  assert.match(h.fail(...pass2()), /No project file has changed since backend's step began/);
  assert(!fs.existsSync(env.FAKE_SEEN));
  assert.match(h.fail(...pass2("--result", "PASS")), /does not accept a claimed result/);
  assert.match(h.fail("handoff", "--task-id", "TEAM", "--from", "someone-else", "--to", "frontend", "--step", "API"), /must be the agent that did the work: backend/);
  // It wrote something, but not what it claims.
  write(h.dir, "src/api.js", "export function login() { return true; /* TODO */ }\n");
  h.ok("check-run", "--task-id", "TEAM", "--script", "test");
  assert.match(h.fail(...pass2("--file", "src/api.js", "--file", "src/password.js")), /says it changed src\/password.js/);
  answer({ requirements: [{ id: "STEP", status: "FAIL", reason: "login always returns true and never reads the password", evidence: [] }], unfinished: [], summary: "stub" });
  assert.match(h.fail(...pass2("--file", "src/api.js")), /always returns true/);
  assert.equal(h.job("TEAM").current_agent, "backend", "a rejected step changed the owner");
  assert.match(h.job("TEAM").next_action, /backend must fix/);
  h.fail("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "frontend");
  // The step is now really done.
  write(h.dir, "src/api.js", "export function login(user, password) { return verify(user.hash, password); }\n");
  h.ok("check-run", "--task-id", "TEAM", "--script", "test");
  answer(pass([{ file: "src/api.js", quote: "return verify(user.hash, password)" }], "STEP"));
  assert.equal(h.ok(...pass2()).status, "VERIFIED");
  h.ok("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "frontend"); // Take over first, then edit.
  write(h.dir, "src/page.js", "export const page = 'form';\n");
  // The next step covers only its own files, and honest unfinished work is labelled.
  const honest = h.ok("handoff", "--task-id", "TEAM", "--from", "frontend", "--to", "backend", "--unfinished", "The form does not submit");
  assert.deepEqual([honest.status, honest.files], ["UNFINISHED", ["src/page.js"]]);
  assert.match(h.job("TEAM").next_action, /did NOT finish. Still missing: The form does not submit/);
  // Resuming cancels the old handoff, so later claims are checked again.
  h.ok("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "frontend");
  assert.match(h.fail("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "backend"), /has not been verified/);
  h.ok("check-run", "--task-id", "TEAM", "--script", "test");
  assert.match(h.fail(...done("TEAM")), /independent validator has not checked/, "team work finished without a final check");

  // 9. The Stop hook sends an unproven "finished" back once.
  const hook = path.join(p.dir, ".agent-core/bin/stop-gate.mjs");
  const stop = (message, extra = {}) => { const r = exec(process.execPath, [hook], { cwd: p.dir, input: JSON.stringify({ cwd: p.dir, last_assistant_message: message, ...extra }) }); assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null; };
  // Every earlier task in this project is closed out so that only one stays open.
  for (const name of fs.readdirSync(path.join(p.dir, ".agent-core/state/jobs"))) if (p.job(name.slice(0, -5)).status !== "DONE") p.ok("update", "--task-id", name.slice(0, -5), "--status", "CANCELLED");
  assert.equal(stop("All done!"), null, "a closed task must not be blocked");
  start(p, "HOOK");
  assert.match(stop("The login page is finished.").reason, /HOOK is not proven yet[\s\S]*No project file has changed/);
  assert.match(stop("تم الانتهاء من صفحة الدخول").reason, /HOOK/);
  assert.equal(stop("The login page is finished.", { stop_hook_active: true }), null, "the hook must not loop");
  for (const honest of ["Which login provider do you want?", "The login page is not finished yet.", "I still need to connect the form; the page is done."]) assert.equal(stop(honest), null, honest);
  const settings = path.join(p.dir, ".claude/settings.json");
  const mine = { model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "my-hook" }] }] } };
  write(p.dir, ".claude/settings.json", JSON.stringify(mine));
  for (let i = 0; i < 2; i++) assert.equal(exec(process.execPath, [hook, "--install"], { cwd: p.dir }).status, 0);
  const installed = JSON.parse(fs.readFileSync(settings, "utf8"));
  assert.equal(installed.hooks.Stop.length, 2); assert.equal(installed.model, "opus");
  assert.equal(exec(process.execPath, [hook, "--uninstall"], { cwd: p.dir }).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), mine);
  fs.writeFileSync(settings, "{ broken");
  assert.notEqual(exec(process.execPath, [hook, "--install"], { cwd: p.dir }).status, 0);
  assert.equal(fs.readFileSync(settings, "utf8"), "{ broken");

  // Regressions from the PR 35 review. Each case is independent, so one run reports them all.
  const broken = [];
  const finding = async (id, run) => { try { await run(); } catch (error) { broken.push(id + ": " + String(error.message).split("\n")[0].slice(0, 220)); } };
  const begin = (q, id, agent = "backend", ...rest) => { start(q, id, "SMALL", ...rest); q.ok("update", "--task-id", id, "--status", "IMPLEMENTING", "--agent", agent); };
  const check = (q, id, script = "test") => q.ok("check-run", "--task-id", id, "--script", script);
  const commit = dir => { exec("git", ["add", "-A"], { cwd: dir }); exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work"], { cwd: dir }); };
  const step = [{ file: "src/api.js", quote: "export function api()" }];
  const api = "export function api() { return 1; }\n";

  await finding("F001 stale test after an edit", () => {
    const q = newProject("f001", { test: "node check.cjs" });
    write(q.dir, "check.cjs", "require('fs').readFileSync('app.mts','utf8').includes('v3') && process.exit(1);\n");
    write(q.dir, "app.mts", "export const v = 'v1';\n"); commit(q.dir);
    start(q, "T"); q.ok("requirement-add", "--task-id", "T", "--id", "REQ-001", "--description", "v2", "--acceptance", "v2");
    write(q.dir, "app.mts", "export const v = 'v2';\n");
    assert.equal(check(q, "T").status, "PASS");
    q.ok("requirement-verify", "--task-id", "T", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "ok");
    write(q.dir, "app.mts", "export const v = 'v3';\n");
    const refused = q.fail(...done("T"));
    assert.match(refused, /Tests have not passed on the current code/); assert.match(refused, /REQ-001 evidence is stale/);
    assert.equal(check(q, "T").status, "FAIL"); q.fail(...done("T"));
    write(q.dir, "app.mts", "export const v = 'v4';\n"); check(q, "T");
    q.ok("requirement-verify", "--task-id", "T", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "ok"); q.ok(...done("T"));
    // A test that rewrites unignored files cannot certify them, and says which.
    start(q, "GEN"); write(q.dir, "check.cjs", "require('fs').writeFileSync('report.log', String(Date.now()) + Math.random());\n");
    const generated = check(q, "GEN"); assert.equal(generated.status, "STALE"); assert.match(generated.error, /report\.log/);
  });
  await finding("F002 agent and phase changed separately", () => {
    const q = newProject("f002", { test: "node -e 0" });
    begin(q, "T"); write(q.dir, "src/api.js", api);
    q.ok("update", "--task-id", "T", "--status", "TESTING", "--agent", "frontend");
    assert.match(q.fail("update", "--task-id", "T", "--status", "FIXING"), /frontend cannot take over from backend/);
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "page");
    q.ok("update", "--task-id", "T", "--status", "FIXING");
    assert.deepEqual(q.job("T").implementation.authors, ["backend", "frontend"]);
    write(q.dir, "src/page.js", "export const page = 1;\n"); check(q, "T");
    assert.match(q.fail(...done("T")), /independent validator has not checked/);
  });
  await finding("F002 edits by another agent outside an implementation phase", () => {
    for (const back of [false, true]) {
      const q = newProject("f002-" + back, { test: "node -e 0" });
      begin(q, "T"); write(q.dir, "src/api.js", api);
      q.ok("update", "--task-id", "T", "--status", "TESTING", "--agent", "tester");
      write(q.dir, "src/page.js", "export const page = 1;\n");
      if (back) q.ok("update", "--task-id", "T", "--status", "FIXING", "--agent", "backend");
      check(q, "T"); assert.match(q.fail(...done("T")), /independent validator has not checked/);
    }
    const honest = newProject("f002-honest", { test: "node -e 0" }); // Testing without editing stays quick.
    begin(honest, "T"); write(honest.dir, "src/api.js", api);
    honest.ok("update", "--task-id", "T", "--status", "TESTING", "--agent", "tester");
    check(honest, "T"); honest.ok(...done("T"));
  });
  await finding("F003 check ID mistaken for a script", () => {
    const q = newProject("f003", { test: "exit 1" });
    write(q.dir, "package.json", JSON.stringify({ name: "f003", scripts: { test: "node test.cjs", lint: "node -e 0" } }));
    write(q.dir, "test.cjs", "process.exit(1);\n"); commit(q.dir);
    start(q, "FAKE"); q.ok("check-require", "--task-id", "FAKE", "--id", "test", "--script", "lint");
    write(q.dir, "src/api.js", api);
    assert.equal(q.ok("check-run", "--task-id", "FAKE", "--check", "test").status, "PASS");
    assert.match(q.fail(...done("FAKE")), /Tests have not passed/);
    write(q.dir, "test.cjs", "process.exit(0);\n");
    // Both can be current at once: the alias does not overwrite the real test.
    q.ok("check-run", "--task-id", "FAKE", "--check", "test"); check(q, "FAKE"); q.ok(...done("FAKE"));
    start(q, "ALIAS"); q.ok("check-require", "--task-id", "ALIAS", "--id", "smoke", "--script", "test");
    write(q.dir, "src/api.js", api + "// 2\n");
    q.ok("check-run", "--task-id", "ALIAS", "--check", "smoke"); q.ok(...done("ALIAS"));
  });
  await finding("F004 reported failure ignored", () => {
    const q = newProject("f004", { test: "node -e 0" });
    start(q, "T"); write(q.dir, "src/api.js", api); check(q, "T");
    answer({ requirements: [{ id: "REQUEST", status: "FAIL", reason: "route is missing", evidence: [] }], unfinished: [], summary: "no" });
    q.fail("validate-work", "--task-id", "T");
    assert.match(q.fail(...done("T")), /answered FAIL.*route is missing/);
    answer("crash"); q.fail("validate-work", "--task-id", "T"); // An outage must not erase the failure.
    q.fail(...done("T"));
    write(q.dir, "src/api.js", api + "// route\n"); check(q, "T"); q.fail(...done("T"));
    answer(pass(step)); q.ok("validate-work", "--task-id", "T"); q.ok(...done("T"));
    start(q, "OUTAGE"); write(q.dir, "src/api.js", api + "// again\n"); check(q, "OUTAGE");
    answer("crash"); q.fail("validate-work", "--task-id", "OUTAGE"); q.ok(...done("OUTAGE")); // Optional and never answered.
  });
  await finding("F005 old approval covers a new handoff", () => {
    const q = newProject("f005", { test: "node -e 0" });
    begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T"); answer(pass(step)); q.ok("validate-work", "--task-id", "T");
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "page missing");
    q.ok("update", "--task-id", "T", "--status", "IMPLEMENTING", "--agent", "frontend");
    assert.match(q.fail(...done("T")), /changed after validation/);
    answer(pass(step)); // Silent about the open item.
    assert.match(q.fail("validate-work", "--task-id", "T"), /HANDOFF-1: the validator gave no answer/);
    assert(JSON.parse(fs.readFileSync(env.FAKE_SEEN, "utf8")).input.includes("page missing"));
    const both = pass(step); both.requirements.push({ ...pass(step, "HANDOFF-1").requirements[0] });
    answer(both); q.ok("validate-work", "--task-id", "T"); q.ok(...done("T"));
  });
  await finding("F006 handoff ignores scope and required checks", () => {
    const q = newProject("f006", { test: "node -e 0" });
    exec("git", ["checkout", "-qb", "feat/x"], { cwd: q.dir });
    q.ok("start", "--task-id", "T", "--classification", "SMALL", "--title", "API", "--pr-bound");
    q.ok("check-require", "--task-id", "T", "--id", "syntax", "--command", process.execPath, "--arg", "-e", "--arg", "0");
    const guard = (...args) => exec(process.execPath, [path.join(q.dir, ".agent-core/rules/scope-guard.mjs"), ...args, "--task-id", "T"], { cwd: q.dir });
    const opened = guard("start", "--base", "main", "--intent", "api", "--allow", "src/api.js"); assert.equal(opened.status, 0, opened.stderr);
    q.ok("update", "--task-id", "T", "--status", "IMPLEMENTING", "--agent", "backend");
    write(q.dir, "src/api.js", api); check(q, "T");
    const send = ["handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "API"];
    answer(pass(step, "STEP"));
    assert.match(q.fail(...send), /Required check 'syntax'/);
    assert(!fs.existsSync(env.FAKE_SEEN));
    q.ok("check-run", "--task-id", "T", "--check", "syntax");
    write(q.dir, "outside.js", "export {};\n");
    assert.match(q.fail(...send), /[Ss]cope/);
    fs.rmSync(path.join(q.dir, "outside.js"));
    assert.equal(q.ok(...send).status, "VERIFIED");
    // Open work must also reach the PR reviewer, who has to answer it.
    q.ok("update", "--task-id", "T", "--status", "IMPLEMENTING", "--agent", "frontend");
    q.ok("handoff", "--task-id", "T", "--from", "frontend", "--to", "backend", "--unfinished", "page missing");
    assert(q.job("T").quality.known_findings.some(item => item.kind === "external-observation" && /page missing/.test(item.evidence)));
  });
  await finding("F007 slow handoff overwrites a newer owner", async () => {
    const q = newProject("f007", { test: "node -e 0" });
    begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T"); answer(pass(step, "STEP"));
    const wait = path.join(root, "release");
    const slow = spawn(process.execPath, [path.join(q.dir, ".agent-core/bin/work-progress.mjs"), "handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "API", "--project", q.dir], { cwd: q.dir, env: { ...env, FAKE_WAIT: wait }, windowsHide: true });
    let errors = ""; slow.stderr.on("data", chunk => { errors += chunk; });
    const closed = new Promise(resolve => slow.once("close", resolve));
    try {
      for (let i = 0; i < 400 && !fs.existsSync(wait + ".started"); i++) await new Promise(resolve => setTimeout(resolve, 25));
      q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "qa", "--unfinished", "form");
      q.ok("update", "--task-id", "T", "--status", "IMPLEMENTING", "--agent", "qa", "--next", "QA action");
    } finally { fs.writeFileSync(wait, ""); }
    assert.notEqual(await closed, 0); assert.match(errors, /discarded/);
    assert.deepEqual([q.job("T").current_agent, q.job("T").next_action, q.job("T").handoffs.length], ["qa", "QA action", 1]);
  });
  await finding("F008 removed quote credited to another file", () => {
    const q = newProject("f008", { test: "node -e 0" });
    write(q.dir, "old.js", "export function oldLogin() { return 'legacy'; }\n"); write(q.dir, "kept.js", "const keep = 1;\nconst dropped = 'gone';\n"); commit(q.dir);
    start(q, "T"); fs.rmSync(path.join(q.dir, "old.js")); write(q.dir, "index.js", "export {};\n"); write(q.dir, "kept.js", "const keep = 1;\n"); check(q, "T");
    const gone = file => pass([{ file, quote: "export function oldLogin()" }]);
    answer(gone("index.js")); assert.match(q.fail("validate-work", "--task-id", "T"), /quoted text that is not in index\.js/);
    answer(gone("old.js")); q.ok("validate-work", "--task-id", "T");
    answer(pass([{ file: "kept.js", quote: "const dropped = 'gone'" }])); q.ok("validate-work", "--task-id", "T");
  });
  await finding("F009 and F010 work outside Git", () => {
    const q = newProject("f009", { git: false });
    write(q.dir, "old.js", "export const old = true;\n");
    start(q, "T"); fs.rmSync(path.join(q.dir, "old.js"));
    for (const file of ["never.js", "src/app.js"]) { answer(pass([{ file, quote: "deleted file: " + file }])); assert.match(q.fail("validate-work", "--task-id", "T"), /quoted text that is not in/); }
    answer(pass([{ file: "old.js", quote: "deleted file: old.js" }]));
    for (const provider of ["codex", "claude"]) q.ok("validate-work", "--task-id", "T", "--provider", provider);
    q.ok(...done("T"));
    const g = newProject("f010", { test: "node -e 0" }); start(g, "T"); write(g.dir, "src/api.js", api); check(g, "T");
    answer(pass(step)); g.ok("validate-work", "--task-id", "T", "--provider", "codex");
    assert(!JSON.parse(fs.readFileSync(env.FAKE_SEEN, "utf8")).args.includes("--skip-git-repo-check"), "the Git check was skipped inside a repository");
  });
  await finding("F011 review-only becomes implementation", () => {
    const q = newProject("f011");
    q.ok("start", "--task-id", "R", "--classification", "SMALL", "--review-only");
    for (const status of ["IMPLEMENTING", "FIXING"]) assert.match(q.fail("update", "--task-id", "R", "--status", status, "--agent", "backend"), /review-only/i);
    assert.match(q.fail("cycle", "--task-id", "R", "--kind", "implementation", "--evidence", "x"), /review-only/i);
    q.ok("update", "--task-id", "R", "--status", "REVIEWING", "--agent", "reviewer");
    for (let i = 0; i < 2; i++) q.ok("cycle", "--task-id", "R", "--kind", "prose");
    assert.notEqual(q.job("R").status, "IMPLEMENTING", "the anti-slop guard turned a review into implementation");
    q.ok(...done("R")); assert.equal(q.job("R").completion.proof_of_done, "NOT_APPLICABLE");
  });
  await finding("F012 Stop hook names another task", () => {
    const q = newProject("f012", { test: "node -e 0" });
    const say = (message, session) => { const r = exec(process.execPath, [path.join(q.dir, ".agent-core/bin/stop-gate.mjs")], { cwd: q.dir, input: JSON.stringify({ cwd: q.dir, session_id: session, last_assistant_message: message }) }); assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout).reason : null; };
    const as = (session, run) => { env.CLAUDE_CODE_SESSION_ID = session; try { run(); } finally { delete env.CLAUDE_CODE_SESSION_ID; } };
    start(q, "API"); start(q, "THEME");
    assert.match(say("API is finished."), /API is not proven/);
    const unclear = say("The work is finished."); assert(unclear && !/API|THEME/.test(unclear), "an ambiguous claim named a task");
    q.ok("start", "--task-id", "R", "--classification", "SMALL", "--review-only"); q.ok(...done("R"));
    assert.match(say("API is finished."), /API is not proven/);
    as("one", () => start(q, "CART")); as("two", () => start(q, "MENU"));
    assert.match(say("The work is finished.", "one"), /CART is not proven/); assert.match(say("The work is finished.", "two"), /MENU is not proven/);
  });

  // Second and third review rounds.
  const reply = (...items) => ({ requirements: items.map(([id, status, evidence = [], reason = "seen"]) => ({ id, status, reason, evidence })), unfinished: [], summary: "checked" });
  const prompt = () => { const input = JSON.parse(fs.readFileSync(env.FAKE_SEEN, "utf8")).input; return JSON.parse(input.slice(input.indexOf("EVIDENCE:") + 9)); };
  // Fill a bounded log with copies of its last entry, then let real commands push it over the limit.
  const pad = (q, id, log, count) => { const job = q.job(id); const entries = log(job); const last = entries.at(-1); while (entries.length < count) entries.push({ ...last }); fs.writeFileSync(path.join(q.dir, ".agent-core/state/jobs", id + ".json"), JSON.stringify(job)); };
  const takeover = (q, id, agent, status = "IMPLEMENTING") => ["update", "--task-id", id, "--status", status, "--agent", agent];
  const delayed = async (q, args, meanwhile) => {
    const wait = path.join(root, "gate-" + Math.random().toString(36).slice(2));
    const child = spawn(process.execPath, [path.join(q.dir, ".agent-core/bin/work-progress.mjs"), ...args, "--project", q.dir], { cwd: q.dir, env: { ...env, FAKE_WAIT: wait }, windowsHide: true });
    let output = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
    const closed = new Promise(resolve => child.once("close", resolve));
    try {
      for (let i = 0; i < 800 && !fs.existsSync(wait + ".started"); i++) await new Promise(resolve => setTimeout(resolve, 25));
      assert(fs.existsSync(wait + ".started"), "the delayed validator never started: " + output);
      meanwhile();
    } finally { fs.writeFileSync(wait, ""); }
    return { code: await closed, output };
  };

  await finding("F002 forced implementation records nobody", () => {
    const q = newProject("r2-f002", { test: "node -e 0" });
    start(q, "T"); q.ok("update", "--task-id", "T", "--status", "TESTING", "--agent", "backend");
    for (const kind of ["routing", "prose"]) q.ok("cycle", "--task-id", "T", "--kind", kind);
    assert.deepEqual([q.job("T").status, q.job("T").implementation.last_author], ["IMPLEMENTING", "backend"]);
    write(q.dir, "src/api.js", api);
    assert.match(q.fail(...takeover(q, "T", "frontend", "FIXING")), /cannot take over from backend/);
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "page");
    q.ok(...takeover(q, "T", "frontend", "FIXING")); write(q.dir, "src/page.js", "export const page = 1;\n"); check(q, "T");
    assert.match(q.fail(...done("T")), /independent validator has not checked/);
    // The same forced step cannot push a second agent into coding either.
    begin(q, "U"); write(q.dir, "src/api.js", api + "// u\n");
    q.ok("update", "--task-id", "U", "--status", "TESTING", "--agent", "tester");
    for (const kind of ["routing", "prose"]) q.ok("cycle", "--task-id", "U", "--kind", kind);
    assert.notEqual(q.job("U").status, "IMPLEMENTING"); assert.match(q.job("U").next_action, /cannot take over from backend/);
    // Editing without ever entering an implementation phase still makes you the builder.
    start(q, "V"); q.ok("update", "--task-id", "V", "--status", "TESTING", "--agent", "backend");
    write(q.dir, "src/api.js", api + "// v\n");
    assert.match(q.fail(...takeover(q, "V", "frontend", "FIXING")), /cannot take over from backend/);
  });
  await finding("F002 planning documents are not implementation", () => {
    const q = newProject("r2-plan", { test: "node -e 0" });
    for (const [id, file, blocked] of [["DOC", "docs/spec.md", false], ["CODE", "src/early.js", true]]) {
      start(q, id); q.ok("update", "--task-id", id, "--status", "DISCOVERING", "--agent", "planner"); write(q.dir, file, "export const text = '" + id + "';\n");
      if (blocked) assert.match(q.fail(...takeover(q, id, "backend")), /cannot take over from planner/); else q.ok(...takeover(q, id, "backend"));
    }
  });
  await finding("an unrelated update is not a takeover, and a later PR inherits open work", () => {
    const q = newProject("r2-late", { test: "exit 1" });
    begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T");
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "form is missing"); q.ok("update", "--task-id", "T", "--pr-bound");
    assert.equal(q.job("T").implementation.last_author, "backend"); assert.match(JSON.stringify(q.job("T").quality.known_findings), /form is missing/);
    assert.match(q.ok("report", "--task-id", "T").engineering_quality.blockers.join(" "), /'npm run test' last ended FAIL/);
  });
  await finding("secrets stay out of snapshots and prompts", () => {
    const q = newProject("r2-secret"); write(q.dir, ".env", "KEY=supersecretvalue1\n"); start(q, "T");
    write(q.dir, ".env", "KEY=supersecretvalue2\n"); write(q.dir, "src/api.js", api); answer(pass(step)); q.ok("validate-work", "--task-id", "T");
    assert(!fs.readFileSync(env.FAKE_SEEN, "utf8").includes("supersecret"));
    const kept = path.join(q.dir, ".agent-core/state/snapshots"); for (const name of fs.existsSync(kept) ? fs.readdirSync(kept) : []) assert(!fs.readFileSync(path.join(kept, name), "utf8").includes("supersecret"));
  });
  await finding("F013 shared packages outside a nested installation", () => {
    const repoDir = path.join(root, "mono"); const app = path.join(repoDir, "apps/web");
    write(repoDir, "packages/shared/api.js", "module.exports = 'v1';\n");
    write(app, "package.json", JSON.stringify({ name: "web", scripts: { test: "node check.cjs" } }));
    write(app, "check.cjs", "require('../../packages/shared/api.js') === 'v3' && process.exit(1);\n"); write(app, "src/app.js", "module.exports = 1;\n");
    assert.equal(exec("git", ["init", "-q", "-b", "main"], { cwd: repoDir }).status, 0);
    assert.equal(exec(process.execPath, [path.join(repo, "scripts/agent-kit.mjs"), "install", app], { cwd: repo }).status, 0); commit(repoDir);
    const call = args => exec(process.execPath, [path.join(app, ".agent-core/bin/work-progress.mjs"), ...args, "--project", app], { cwd: app });
    const q = { dir: app, ok: (...a) => { const x = call(a); assert.equal(x.status, 0, x.stderr + x.stdout); return JSON.parse(x.stdout); }, fail: (...a) => { const x = call(a); assert.notEqual(x.status, 0, "should fail: " + a.join(" ")); return x.stderr + x.stdout; },
      job: id => JSON.parse(fs.readFileSync(path.join(app, ".agent-core/state/jobs", id + ".json"), "utf8")) };
    begin(q, "T"); assert.match(q.fail(...done("T")), /No project file has changed/); // Kit state is not work.
    write(repoDir, "packages/shared/api.js", "module.exports = 'v2';\n"); assert.equal(check(q, "T").status, "PASS");
    write(repoDir, "packages/shared/api.js", "module.exports = 'v3';\n"); assert.match(q.fail(...done("T")), /Tests have not passed on the current code/);
    assert.equal(check(q, "T").status, "FAIL");
    write(repoDir, "packages/shared/api.js", "module.exports = 'v4';\n"); check(q, "T");
    answer(reply(["STEP", "PASS", [{ file: "packages/shared/api.js", quote: "module.exports = 'v4'" }]]));
    assert.equal(q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "shared API", "--file", "packages/shared/api.js").status, "VERIFIED");
    assert.deepEqual(prompt().files_changed.map(item => item.file), ["packages/shared/api.js"]); assert.match(prompt().patch, /v4/);
    q.ok(...takeover(q, "T", "frontend")); write(app, "src/app.js", "module.exports = 'page two';\n"); check(q, "T");
    answer(reply(["STEP", "PASS", [{ file: "apps/web/src/app.js", quote: "module.exports = 'page two'" }]]));
    q.ok("handoff", "--task-id", "T", "--from", "frontend", "--to", "backend", "--step", "page", "--file", "src/app.js"); // Paths inside the app work too.
  });
  await finding("F003 prompt names the check ID instead of the script", () => {
    const q = newProject("r2-f003");
    write(q.dir, "package.json", JSON.stringify({ name: "x", scripts: { lint: "node -e 0", "test:unit": "node -e 0", "test:integration": "node -e process.exit(1)" } })); commit(q.dir);
    begin(q, "T"); q.ok("check-require", "--task-id", "T", "--id", "test:integration", "--script", "lint"); write(q.dir, "src/api.js", api);
    q.ok("check-run", "--task-id", "T", "--check", "test:integration"); check(q, "T", "test:unit");
    const seen = () => prompt().checks_executed_by_the_kit;
    const honest = () => { assert.deepEqual(seen().map(item => [item.check_id, item.executed]).sort(), [["test:integration", "npm run lint"], ["test:unit", "npm run test:unit"]]); };
    answer(pass(step)); q.ok("validate-work", "--task-id", "T"); honest();
    answer(pass(step, "STEP")); q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "API"); honest();
  });
  await finding("F004 older validation clears a newer failure", async () => {
    const q = newProject("r2-f004", { test: "node -e 0" });
    start(q, "T"); write(q.dir, "src/api.js", api); check(q, "T"); answer(pass(step));
    const old = await delayed(q, ["validate-work", "--task-id", "T"], () => {
      q.ok("requirement-add", "--task-id", "T", "--id", "REQ-001", "--description", "route", "--acceptance", "route");
      q.ok("requirement-verify", "--task-id", "T", "--id", "REQ-001", "--result", "PASS", "--check-script", "test", "--evidence", "ok");
      answer(reply(["REQUEST", "PASS", step], ["REQ-001", "FAIL", [], "route is missing"])); q.fail("validate-work", "--task-id", "T"); answer(pass(step));
    });
    assert.notEqual(old.code, 0, old.output); assert.match(q.fail(...done("T")), /route is missing/);
    answer(reply(["REQUEST", "PASS", step], ["REQ-001", "PASS", step])); q.ok("validate-work", "--task-id", "T"); q.ok(...done("T"));
    // The reverse order: a late failure is never thrown away.
    start(q, "U"); write(q.dir, "src/api.js", api + "// u\n"); check(q, "U"); const fresh = [{ file: "src/api.js", quote: "return 1; } // u" }];
    answer(reply(["REQUEST", "FAIL", [], "still broken"]));
    await delayed(q, ["validate-work", "--task-id", "U"], () => { answer(pass(fresh)); q.ok("validate-work", "--task-id", "U"); answer(reply(["REQUEST", "FAIL", [], "still broken"])); });
    assert.match(q.fail(...done("U")), /still broken/);
  });
  await finding("F005 handoff history restores an old approval", () => {
    const q = newProject("r2-f005", { test: "node -e 0" });
    begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T"); answer(pass(step)); q.ok("validate-work", "--task-id", "T");
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "build the missing page"); q.ok(...takeover(q, "T", "frontend"));
    const reject = () => q.fail("handoff", "--task-id", "T", "--from", "frontend", "--to", "backend", "--step", "page", "--file", "missing.js");
    reject(); pad(q, "T", job => job.handoffs, 49); for (let i = 0; i < 3; i++) reject();
    assert(!q.job("T").handoffs.some(item => item.missing), "the unfinished entry should have left the log");
    assert.match(q.fail(...done("T")), /changed after validation/);
    answer(pass(step)); assert.match(q.fail("validate-work", "--task-id", "T"), /HANDOFF-1: the validator gave no answer/); assert.match(JSON.stringify(prompt()), /build the missing page/);
  });
  await finding("F006 transfers after a failed check", async () => {
    const q = newProject("r2-f006", { test: "node check.cjs" });
    write(q.dir, "check.cjs", "process.exit(process.env.FAKE_TEST_FAIL ? 1 : 0);\n"); commit(q.dir); exec("git", ["checkout", "-qb", "feat/x"], { cwd: q.dir });
    const guard = (id, ...args) => { const x = exec(process.execPath, [path.join(q.dir, ".agent-core/rules/scope-guard.mjs"), ...args, "--task-id", id], { cwd: q.dir }); assert.equal(x.status, 0, x.stderr + x.stdout); };
    start(q, "S"); guard("S", "start", "--base", "main", "--intent", "api", "--allow", "src/app.js");
    q.ok(...takeover(q, "S", "backend")); write(q.dir, "src/app.js", "export const app = 'changed';\n"); write(q.dir, "outside.js", "export {};\n");
    const open = ["handoff", "--task-id", "S", "--from", "backend", "--to", "frontend", "--unfinished", "form"];
    assert.match(q.fail(...open), /[Ss]cope/); assert.equal(q.job("S").current_agent, "backend"); q.fail(...takeover(q, "S", "frontend"));
    fs.rmSync(path.join(q.dir, "outside.js")); q.ok(...open); q.ok(...takeover(q, "S", "frontend"));
    // A test that fails while the reviewer is reading.
    const n = newProject("r2-f006b", { test: "node check.cjs" }); write(n.dir, "check.cjs", "process.exit(process.env.FAKE_TEST_FAIL ? 1 : 0);\n"); commit(n.dir);
    begin(n, "D"); write(n.dir, "src/api.js", api); check(n, "D"); answer(pass(step, "STEP"));
    const send = ["handoff", "--task-id", "D", "--from", "backend", "--to", "frontend", "--step", "API"];
    const flaky = () => { env.FAKE_TEST_FAIL = "1"; try { assert.equal(check(n, "D").status, "FAIL"); } finally { delete env.FAKE_TEST_FAIL; } };
    const late = await delayed(n, send, flaky); assert.notEqual(late.code, 0); assert.equal(n.job("D").current_agent, "backend");
    // Verified, then broken before the next agent takes over: by a failed rerun, or by an edit.
    check(n, "D"); n.ok(...send); flaky(); assert.match(n.fail(...takeover(n, "D", "frontend")), /last ended FAIL/);
    check(n, "D"); write(n.dir, "src/api.js", "syntax error(\n"); assert.match(n.fail(...takeover(n, "D", "frontend")), /changed after/);
    write(n.dir, "src/api.js", api); check(n, "D"); n.ok(...takeover(n, "D", "frontend"));
  });
  await finding("F011 review-only claims implementation", () => {
    const q = newProject("r2-f011");
    q.ok("start", "--task-id", "R", "--classification", "SMALL", "--review-only"); q.ok("update", "--task-id", "R", "--status", "REVIEWING", "--agent", "reviewer");
    for (const claim of [["--files-changed", "1"], ["--implementation-total", "1", "--implementation-completed", "1"], ["--tests-added", "1"], ["--active", "login"]]) assert.match(q.fail("update", "--task-id", "R", ...claim), /review-only/i);
    write(q.dir, "src/app.js", "export const edited = 1;\n"); assert.match(q.fail(...done("R")), /src\/app\.js/);
    write(q.dir, "src/app.js", "export const routes = [];\n"); q.ok(...done("R"));
  });
  await finding("F012 named task belongs to another session", () => {
    const q = newProject("r2-f012", { test: "node -e 0" });
    const as = (session, id) => { env.CLAUDE_CODE_SESSION_ID = session; try { start(q, id); } finally { delete env.CLAUDE_CODE_SESSION_ID; } };
    as("one", "API"); as("two", "THEME");
    const say = (message, session) => { const x = exec(process.execPath, [path.join(q.dir, ".agent-core/bin/stop-gate.mjs")], { cwd: q.dir, input: JSON.stringify({ cwd: q.dir, session_id: session, last_assistant_message: message }) }); return x.stdout ? JSON.parse(x.stdout).reason : null; };
    const crossed = say("API is finished.", "two"); assert(crossed && !/API|THEME/.test(crossed), "a conflicting claim named a task: " + crossed);
    assert.match(say("API is finished.", "one"), /API is not proven/);
  });
  await finding("F014 report calls stale proof current", () => {
    const q = newProject("r2-f014", { test: "node -e 0" });
    write(q.dir, "app.mts", "export const v = 1;\n"); commit(q.dir); start(q, "T"); write(q.dir, "app.mts", "export const v = 2;\n"); check(q, "T"); q.ok(...done("T"));
    const live = () => { const e = q.ok("report", "--task-id", "T").engineering_quality; return [e.gate, e.current_source_freshness, e.executed_checks[0].source_current]; };
    assert.deepEqual(live(), ["PASS", "CURRENT", true]); write(q.dir, "app.mts", "export const v = 3;\n"); assert.deepEqual(live(), ["PASS", "STALE", false]);
  });
  await finding("F015 failed check disappears", () => {
    const q = newProject("r2-f015");
    write(q.dir, "package.json", JSON.stringify({ name: "x", scripts: { lint: "node lint.cjs", "test:unit": "node -e 0", "test:integration": "node it.cjs" } }));
    write(q.dir, "it.cjs", "process.exit(1);\n"); write(q.dir, "lint.cjs", "process.exit(0);\n"); commit(q.dir);
    start(q, "T"); q.ok("check-require", "--task-id", "T", "--id", "suite", "--script", "test:integration"); write(q.dir, "src/api.js", api);
    q.ok("check-run", "--task-id", "T", "--check", "suite"); check(q, "T", "test:unit"); q.ok("check-require", "--task-id", "T", "--id", "suite", "--script", "lint"); q.ok("check-run", "--task-id", "T", "--check", "suite");
    assert.match(q.fail(...done("T")), /test:integration/);
    pad(q, "T", job => job.quality.checks, 49);
    for (let i = 0; i < 3; i++) check(q, "T", "test:unit");
    q.ok("check-run", "--task-id", "T", "--check", "suite"); assert.match(q.fail(...done("T")), /test:integration/);
    write(q.dir, "it.cjs", "process.exit(0);\n"); for (const name of ["test:integration", "test:unit"]) check(q, "T", name); q.ok("check-run", "--task-id", "T", "--check", "suite"); q.ok(...done("T"));
    // A command that never started cannot be rerun, so a reviewer decides instead of the task being stuck.
    start(q, "TYPO"); q.ok("check-require", "--task-id", "TYPO", "--id", "c", "--command", "no-such-command-here"); write(q.dir, "src/api.js", api + "// t\n");
    assert.equal(q.ok("check-run", "--task-id", "TYPO", "--check", "c").status, "FAIL"); q.ok("check-require", "--task-id", "TYPO", "--id", "c", "--script", "lint");
    q.ok("check-run", "--task-id", "TYPO", "--check", "c"); check(q, "TYPO", "test:unit"); assert.match(q.fail(...done("TYPO")), /independent validator has not checked/);
    answer(pass([{ file: "src/api.js", quote: "return 1; } // t" }])); q.ok("validate-work", "--task-id", "TYPO"); assert.match(JSON.stringify(prompt()), /no-such-command-here/); q.ok(...done("TYPO"));
  });
  await finding("F016 validator failure outside the registered list", () => {
    const q = newProject("r2-f016", { test: "node -e 0" });
    start(q, "T", "SMALL", "--request", "Add login and reset routes"); q.ok("requirement-add", "--task-id", "T", "--id", "REQ-001", "--description", "login", "--acceptance", "login");
    write(q.dir, "src/api.js", api); check(q, "T"); q.ok("requirement-verify", "--task-id", "T", "--id", "REQ-001", "--result", "PASS", "--manual", "--evidence", "ok");
    answer(reply(["REQ-001", "PASS", step], ["REQUEST", "PASS", step], ["REQ-002", "FAIL", [], "reset route is missing"])); assert.match(q.fail("validate-work", "--task-id", "T"), /reset route is missing/); q.fail(...done("T"));
    answer(reply(["REQ-001", "PASS", step])); assert.match(q.fail("validate-work", "--task-id", "T"), /REQUEST: the validator gave no answer/); // The whole request, not only the listed part.
    answer(reply(["REQ-001", "PASS", step], ["REQUEST", "PASS", step], ["EXTRA", "PASS", step])); assert.match(q.fail("validate-work", "--task-id", "T"), /EXTRA/);
    answer(reply(["REQ-001", "PASS", step], ["REQUEST", "PASS", step])); q.ok("validate-work", "--task-id", "T"); q.ok(...done("T"));
  });
  await finding("F017 step patch repeats earlier work", () => {
    for (const git of [true, false]) {
      const q = newProject("r2-f017-" + git, { git, test: "node -e 0" });
      write(q.dir, "src/dirty.js", "const keep = 1;\nconst startedHere = 'dirty';\n"); begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T");
      const route = pass(step, "STEP"); answer(route); q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "route"); q.ok(...takeover(q, "T", "frontend"));
      write(q.dir, "src/api.js", api + "// only a comment\n"); check(q, "T"); answer(route);
      const again = ["handoff", "--task-id", "T", "--from", "frontend", "--to", "backend", "--step", "route"];
      assert.match(q.fail(...again), /added or removed/); // The first agent's line cannot prove the second agent's step.
      const added = prompt().patch.split("\n").filter(line => line.startsWith("+")); assert.deepEqual(added, ["+// only a comment"]);
      answer(pass([{ file: "src/api.js", quote: "// only a comment" }], "STEP")); q.ok(...again); q.ok(...takeover(q, "T", "backend"));
      write(q.dir, "src/dirty.js", "const keep = 1;\n"); check(q, "T"); answer(pass([{ file: "src/dirty.js", quote: "const startedHere = 'dirty'" }], "STEP"));
      q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "cleanup"); assert.match(prompt().patch, /^-const startedHere/m);
    }
  });
  await finding("F018 files too short or impossible to quote", () => {
    const q = newProject("r2-f018"); write(q.dir, ".nvmrc", "20\n"); write(q.dir, "logo.png", Buffer.from([1, 0, 2])); commit(q.dir);
    start(q, "T"); write(q.dir, ".nvmrc", "22\n");
    for (const [quote, expected] of [["21", false], ["2", false], ["20", true], ["22", true]]) { answer(pass([{ file: ".nvmrc", quote }])); if (expected) q.ok("validate-work", "--task-id", "T"); else assert.match(q.fail("validate-work", "--task-id", "T"), /quoted text that is not in/); }
    q.ok(...done("T"));
    start(q, "IMG"); write(q.dir, "logo.png", Buffer.from([1, 0, 3]));
    answer(pass([{ file: ".nvmrc", quote: "changed file: .nvmrc" }])); q.fail("validate-work", "--task-id", "IMG");
    answer(pass([{ file: "logo.png", quote: "changed file: logo.png" }])); q.ok("validate-work", "--task-id", "IMG");
  });
  await finding("F019 agent names that cannot be handed over", () => {
    const q = newProject("r2-f019", { test: "node -e 0" });
    start(q, "T"); assert.match(q.fail(...takeover(q, "T", "Backend Developer")), /backend-developer/); q.fail(...takeover(q, "T", "B"));
    q.ok(...takeover(q, "T", "backend-developer")); q.ok("handoff", "--task-id", "T", "--from", "backend-developer", "--to", "ui", "--unfinished", "x"); q.ok(...takeover(q, "T", "ui"));
    // Names saved before this rule stay usable.
    for (const [saved, fixed] of [["Backend Developer", "backend-developer"], ["B", "agent-b"]]) for (const rename of [true, false]) {
      const id = (rename ? "R-" : "H-") + fixed; begin(q, id); const file = path.join(q.dir, ".agent-core/state/jobs", id + ".json");
      const job = q.job(id); Object.assign(job, { current_agent: saved }); Object.assign(job.implementation, { last_author: saved, authors: [saved] }); fs.writeFileSync(file, JSON.stringify(job));
      if (rename) { q.ok(...takeover(q, id, fixed)); assert.deepEqual(q.job(id).implementation.authors, [fixed]); }
      else { q.ok("handoff", "--task-id", id, "--from", saved, "--to", "frontend", "--unfinished", "x"); q.ok(...takeover(q, id, "frontend")); }
    }
  });
  await finding("F020 the same npm test must run twice", () => {
    const q = newProject("r2-f020", { test: "node -e 0" });
    write(q.dir, "package.json", JSON.stringify({ name: "x", scripts: { test: "node -e 0", lint: "node -e 0" } })); commit(q.dir);
    for (const [id, args, counts] of [["A", ["test"], true], ["B", ["run", "test"], true], ["C", ["run", "lint"], false], ["D", ["test", "--", "extra"], false], ["E", ["--version"], false]]) {
      start(q, id); write(q.dir, "src/api.js", api + "// " + id + "\n");
      q.ok("check-require", "--task-id", id, "--id", "check", "--command", "npm", ...args.flatMap(value => ["--arg", value])); const ran = q.ok("check-run", "--task-id", id, "--check", "check").status;
      // Windows cannot start other npm forms directly. They must not count there either.
      if (counts || process.platform !== "win32") assert.equal(ran, "PASS");
      if (counts) q.ok(...done(id)); else assert.match(q.fail(...done(id)), /Tests have not passed/);
    }
  });
  // Fourth review round.
  const proofModule = await import(pathToFileURL(path.join(repo, "pack/runtime/proof-of-done.mjs")).href);
  const git = (dir, ...args) => { const r = exec("git", ["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  await finding("F021 second edit inside a dirty submodule", () => {
    const library = path.join(root, "r4-library"); write(library, "value.js", "module.exports = 1;\n"); git(library, "init", "-q", "-b", "main"); git(library, "add", "-A"); git(library, "commit", "-qm", "one");
    const inner = path.join(root, "r4-inner"); write(inner, "value.js", "module.exports = 1;\n"); git(inner, "init", "-q", "-b", "main"); git(inner, "add", "-A"); git(inner, "commit", "-qm", "one");
    git(library, "submodule", "add", "-q", inner, "deep"); git(library, "commit", "-qm", "two");
    for (const nested of [false, true]) {
      const q = newProject("r4-f021-" + nested, { git: !nested, test: "node check.cjs" }); const top = nested ? path.join(root, "r4-f021-top") : q.dir;
      if (nested) { fs.mkdirSync(top); git(top, "init", "-q", "-b", "main"); fs.renameSync(q.dir, path.join(top, "app")); }
      const dir = nested ? path.join(top, "app") : q.dir; const lib = path.join(top, "lib"); const up = nested ? "../lib" : "./lib";
      write(dir, "check.cjs", `const n = require('${up}/value.js') + require('${up}/deep/value.js') + (require('fs').existsSync('${up}/extra.js') ? require('${up}/extra.js') : 0);\nprocess.exit(n > 1 && n < 5 ? 0 : 1);\n`);
      git(top, "submodule", "add", "-q", library, "lib"); git(lib, "submodule", "update", "-q", "--init"); commit(top);
      const call = args => exec(process.execPath, [path.join(dir, ".agent-core/bin/work-progress.mjs"), ...args, "--project", dir], { cwd: dir });
      const n = { dir, ok: (...args) => { const r = call(args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); }, fail: (...args) => { const r = call(args); assert.notEqual(r.status, 0, "should fail: " + args.join(" ")); return r.stderr + r.stdout; } };
      // A tracked file, a new file, a nested submodule, and a commit followed by an edit.
      for (const [file, commitFirst] of nested ? [["value.js"], ["extra.js"], ["deep/value.js"]] : [["value.js"], ["value.js", true]]) {
        const id = "S" + file.replace(/\W/g, "") + Boolean(commitFirst); start(n, id);
        if (commitFirst) { write(lib, "value.js", "module.exports = 1; // committed\n"); commit(lib); }
        write(lib, file, "module.exports = 2;\n"); assert.equal(check(n, id).status, "PASS");
        write(lib, file, "module.exports = 9;\n"); assert.match(n.fail(...done(id)), /Tests have not passed/, file);
        if (file === "value.js") { assert.equal(check(n, id).status, "FAIL"); write(lib, file, "module.exports = 2; // fixed\n"); assert.equal(check(n, id).status, "PASS"); n.ok(...done(id)); }
        exec("git", ["reset", "-q", "--hard"], { cwd: lib }); exec("git", ["clean", "-fdq"], { cwd: lib }); exec("git", ["submodule", "foreach", "-q", "git reset -q --hard"], { cwd: lib });
      }
      if (nested) continue;
      // The validator sees the edit, and its quote is checked against the submodule's own files.
      start(n, "SHOW"); write(lib, "value.js", "module.exports = 2; // shown to the validator\n"); write(lib, ".env", "TOKEN=private\n"); check(n, "SHOW");
      const quote = value => pass([{ file: "lib/value.js", quote: value }]);
      answer(quote("module.exports = 77;")); assert.match(n.fail("validate-work", "--task-id", "SHOW"), /not in lib/);
      answer(quote("module.exports = 2; // shown")); n.ok("validate-work", "--task-id", "SHOW"); assert.match(prompt().patch, /\+module\.exports = 2; \/\/ shown/); assert.doesNotMatch(prompt().patch, /private/); n.ok(...done("SHOW"));
      // Edits that were already there cannot prove a later task.
      start(n, "LATER"); write(lib, "other.js", "module.exports = 'later work';\n"); check(n, "LATER");
      answer(quote("module.exports = 2; // shown")); assert.match(n.fail("validate-work", "--task-id", "LATER"), /a file this task changed/);
      answer(pass([{ file: "lib/other.js", quote: "module.exports = 'later work'" }])); n.ok("validate-work", "--task-id", "LATER");
    }
    // Git sees nothing inside a submodule folder that is not checked out.
    const { captureBaseline, measureChanges } = proofModule; const copy = path.join(root, "r4-copy"); git(root, "clone", "-q", library, copy);
    write(copy, "deep/value.js", "1"); const baseline = captureBaseline(copy, { keepText: false }); assert.deepEqual(measureChanges(copy, baseline).files, []);
    write(copy, "deep/value.js", "2"); assert.deepEqual(measureChanges(copy, baseline).files.map(item => item.file), ["deep/value.js"]);
  });
  await finding("F006 a sender that never entered implementation", () => {
    for (const unfinished of [false, true]) {
      const q = newProject("r4-f006-" + unfinished); start(q, "T"); q.ok("check-require", "--task-id", "T", "--id", "syntax", "--command", "node", "--arg", "--check", "--arg", "src/api.js");
      q.ok("update", "--task-id", "T", "--status", "TESTING", "--agent", "backend"); write(q.dir, "src/api.js", api); q.ok("check-run", "--task-id", "T", "--check", "syntax");
      answer(pass(step, "STEP")); const send = (from, to) => ["handoff", "--task-id", "T", "--from", from, "--to", to, ...(unfinished ? ["--unfinished", "page"] : ["--step", "route"])];
      q.ok(...send("backend", "frontend")); assert.equal(q.job("T").implementation.last_author, "backend");
      assert.match(q.fail(...takeover(q, "T", "stranger")), /cannot take over from backend/); assert.match(q.fail(...takeover(q, "T", "stranger", "FIXING")), /cannot take over from backend/);
      write(q.dir, "src/api.js", "const = ;\n"); assert.equal(q.ok("check-run", "--task-id", "T", "--check", "syntax").status, "FAIL");
      if (!unfinished) { assert.match(q.fail(...takeover(q, "T", "frontend")), /cannot take over from backend/); write(q.dir, "src/api.js", api); q.ok("check-run", "--task-id", "T", "--check", "syntax"); }
      // A transfer accepted before the sender was recorded gets the same checks.
      const file = path.join(q.dir, ".agent-core/state/jobs/T.json"); const job = q.job("T"); delete job.implementation.last_author; job.implementation.authors = []; fs.writeFileSync(file, JSON.stringify(job));
      assert.match(q.fail(...takeover(q, "T", "stranger")), /cannot take over from/);
      q.ok(...takeover(q, "T", "frontend")); assert.deepEqual(q.job("T").implementation.authors, ["backend", "frontend"]);
    }
  });
  await finding("F011 a review-only task that cannot be measured", () => {
    const q = newProject("r4-f011"); q.ok("start", "--task-id", "R", "--classification", "SMALL", "--review-only"); write(q.dir, "src/app.js", "export const routes = [1];\n");
    for (let i = 0; i < 4999; i++) { if (!i) fs.mkdirSync(path.join(q.dir, "pages")); fs.writeFileSync(path.join(q.dir, "pages", i + ".js"), ""); }
    assert.match(q.fail(...done("R")), /changed during this review-only task/); write(q.dir, "pages/4999.js", "");
    assert.match(q.fail(...done("R")), /cannot be compared/); q.ok("update", "--task-id", "R", "--status", "REVIEWING", "--agent", "reviewer"); // Reading on is still allowed.
    fs.rmSync(path.join(q.dir, "pages"), { recursive: true }); write(q.dir, "src/app.js", "export const routes = [];\n"); q.ok(...done("R")); assert.equal(q.job("R").completion.proof_of_done, "NOT_APPLICABLE");
    // Nothing to compare with from the start: it may close, but never as if it had been measured.
    q.ok("start", "--task-id", "BIG", "--classification", "SMALL", "--review-only"); const file = path.join(q.dir, ".agent-core/state/jobs/BIG.json"); const job = q.job("BIG"); job.proof.baseline = null; fs.writeFileSync(file, JSON.stringify(job));
    q.ok(...done("BIG")); assert.equal(q.job("BIG").completion.proof_of_done, "UNVERIFIED");
  });
  await finding("F017 repeated claims after an unfinished transfer or in a large file", () => {
    const q = newProject("r4-f017", { test: "node -e 0" }); begin(q, "T"); write(q.dir, "src/api.js", api); check(q, "T");
    q.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--unfinished", "logout"); q.ok(...takeover(q, "T", "frontend"));
    const claim = ["handoff", "--task-id", "T", "--from", "frontend", "--to", "qa", "--step", "route"]; answer(pass(step, "STEP")); assert.match(q.fail(...claim), /No project file has changed since frontend/);
    write(q.dir, "src/logout.js", "export function logout() {}\n"); check(q, "T"); assert.match(q.fail(...claim), /none of the evidence comes from a file this task changed/);
    answer(pass([{ file: "src/logout.js", quote: "export function logout()" }], "STEP")); q.ok(...claim); assert.equal(q.job("T").open_items.length, 1, "the unfinished item was lost");
    for (const [size, tracked] of [[3e5, false], [3e5, true]]) {
      const b = newProject(`r4-f017-${size}-${tracked}`, { test: "node -e 0" }); const filler = "// filler line\n".repeat(size / 15); if (tracked) { write(b.dir, "src/api.js", filler); commit(b.dir); }
      begin(b, "T"); write(b.dir, "src/api.js", filler + api); check(b, "T"); answer(pass(step, "STEP"));
      b.ok("handoff", "--task-id", "T", "--from", "backend", "--to", "frontend", "--step", "route"); b.ok(...takeover(b, "T", "frontend")); write(b.dir, "src/api.js", filler + api + "// only a comment\n"); check(b, "T");
      const again = ["handoff", "--task-id", "T", "--from", "frontend", "--to", "qa", "--step", "route"]; assert.match(b.fail(...again), /added or removed/);
      answer(pass([{ file: "src/api.js", quote: "// only a comment" }], "STEP")); b.ok(...again);
    }
  });
  await finding("F022 literal arguments after the separator", () => {
    const q = newProject("r4-f022", { test: "node args.cjs" }); write(q.dir, ".gitignore", "seen.json\n"); commit(q.dir); const seen = path.join(q.dir, "seen.json");
    write(q.dir, "args.cjs", "const a = process.argv.slice(2); const fs = require('fs'); const old = fs.existsSync('seen.json') ? JSON.parse(fs.readFileSync('seen.json')) : []; fs.writeFileSync('seen.json', JSON.stringify([...old, a])); process.exit(a.length ? 1 : 0);\n"); commit(q.dir);
    const npm = args => { fs.rmSync(seen, { force: true }); const r = exec(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: q.dir, shell: process.platform === "win32" }); return [r.status, JSON.parse(fs.readFileSync(seen))]; };
    for (const [index, args] of [["run", "--", "test", "--silent"], ["run", "--", "test", "-s"], ["test", "--", "--silent"], ["run", "test", "--silent"], ["run", "test", "--", "--verbose"]].entries()) {
      const direct = npm(args); fs.rmSync(seen); const id = "A" + index; start(q, id); write(q.dir, "src/api.js", api + "// " + id + "\n");
      q.ok("check-require", "--task-id", id, "--id", "check", "--command", "npm", ...args.map(value => "--arg=" + value)); const ran = q.ok("check-run", "--task-id", id, "--check", "check");
      assert.deepEqual([ran.exit_code, JSON.parse(fs.readFileSync(seen))], direct, args.join(" ")); assert.deepEqual(q.job(id).quality.checks.at(-1).args, args);
      if (direct[0] === 0) q.ok(...done(id)); else assert.match(q.fail(...done(id)), /last ended FAIL/);
    }
  });
  await finding("F023 another package manager", () => {
    const { recordOutcome, describeExecution } = proofModule; const quality = {}; const run = (command, args, status) => recordOutcome(quality, { script: "x", command, args, status, at: "" }, false); const open = () => Object.keys(quality.open_checks).length;
    run("npm", ["run", "test"], "FAIL"); for (const [command, args] of [["pnpm", ["test"]], ["pnpm", ["run", "test"]], ["yarn", ["test"]], ["bun", ["run", "test"]], ["npm", ["test"]], ["npm", ["run", "test", "--silent"]], ["npm", ["run", "test", "--", "-s"]]]) { run(command, args, "PASS"); assert.equal(open(), 1, command + " " + args.join(" ") + " cleared an npm failure"); }
    run("npm.cmd", ["run", "--", "test"], "PASS"); assert.equal(open(), 0); run("pnpm", ["test"], "FAIL"); run("npm", ["test"], "PASS"); assert.equal(open(), 1); run("pnpm", ["test"], "PASS"); assert.equal(open(), 0);
    for (const [command, args, shown] of [["pnpm", ["test"], "pnpm test"], ["npm", ["test"], "npm test"], ["npm.cmd", ["run", "--", "test"], "npm run test"], ["npm", ["run", "test", "--", "a b"], 'npm run test -- "a b"']]) assert.equal(describeExecution({ command, args }), shown);
    if (process.platform === "win32") return; // Windows starts only recognized npm shims.
    const bin = path.join(root, "r4-bin"); write(bin, "pnpm", "#!/bin/sh\nexit 0\n"); fs.chmodSync(path.join(bin, "pnpm"), 0o755); const old = env.PATH; env.PATH = bin + path.delimiter + old;
    try {
      const q = newProject("r4-f023", { test: "node -e \"process.exit(1)\"" }); start(q, "T"); write(q.dir, "src/api.js", api); assert.equal(check(q, "T").status, "FAIL");
      q.ok("check-require", "--task-id", "T", "--id", "other", "--command", "pnpm", "--arg", "test"); assert.equal(q.ok("check-run", "--task-id", "T", "--check", "other").status, "PASS"); assert.match(q.fail(...done("T")), /'npm run test' last ended FAIL/);
      start(q, "M", "MEDIUM"); write(q.dir, "src/two.js", "export const second = 2;\n"); q.ok("check-require", "--task-id", "M", "--id", "other", "--command", "pnpm", "--arg", "test"); q.ok("check-run", "--task-id", "M", "--check", "other");
      answer(pass([{ file: "src/two.js", quote: "export const second" }])); q.ok("validate-work", "--task-id", "M"); assert.equal(prompt().checks_executed_by_the_kit[0].executed, "pnpm test");
    } finally { env.PATH = old; }
  });
  await finding("F024 approval older than a check that never started", async () => {
    const q = newProject("r4-f024", { test: "node -e 0" }); start(q, "T"); write(q.dir, "src/api.js", api); check(q, "T"); answer(pass(step)); q.ok("validate-work", "--task-id", "T");
    const missing = id => { q.ok("check-require", "--task-id", id, "--id", "syntax", "--command", "no-such-command-here"); assert.equal(q.ok("check-run", "--task-id", id, "--check", "syntax").status, "FAIL"); q.ok("check-require", "--task-id", id, "--id", "syntax", "--command", "npm", "--arg", "test"); q.ok("check-run", "--task-id", id, "--check", "syntax"); };
    missing("T"); assert.match(q.fail(...done("T")), /changed after validation|has not checked/);
    answer(pass(step)); q.ok("validate-work", "--task-id", "T"); assert.match(JSON.stringify(prompt().failed_checks_that_cannot_be_run_again), /no-such-command-here/);
    check(q, "T"); q.ok(...done("T")); // Passing again does not ask for the same review twice.
    // The same failure arriving while a step is being verified.
    begin(q, "H"); write(q.dir, "src/two.js", "export const second = 2;\n"); check(q, "H"); answer(pass([{ file: "src/two.js", quote: "export const second" }], "STEP"));
    const late = await delayed(q, ["handoff", "--task-id", "H", "--from", "backend", "--to", "frontend", "--step", "x"], () => missing("H")); assert.notEqual(late.code, 0, "a step passed without its reviewer seeing the failure"); assert.equal(q.job("H").current_agent, "backend");
  });
  await finding("F025 content left out of a patch", () => {
    const { captureBaseline, measureChanges, readPatch } = proofModule; const q = newProject("r4-f025"); for (const name of ["b", "c", "d", "e"]) write(q.dir, name + ".js", `const ${name} = 1;\n`); commit(q.dir);
    const patch = (files, limit) => { const baseline = captureBaseline(q.dir); for (const [file, content] of files) write(q.dir, file, content); try { return readPatch(q.dir, baseline, measureChanges(q.dir, baseline), limit); } finally { git(q.dir, "reset", "-q", "--hard"); git(q.dir, "clean", "-fdq"); } };
    for (const size of [79000, 80000, 81000, 150000]) { const seen = patch([["a.json", "x".repeat(size)], ["b.js", "const b = 2;\n"]]); assert.equal(seen.truncated, false); assert.match(seen.text, /\+const b = 2;/, size + " characters hid the next file"); }
    const four = patch([["a.txt", "x".repeat(60000)], ...["b", "c", "d", "e"].map(name => [name + ".js", `const ${name} = 2;\n`])]); assert.equal(four.truncated, false); for (const name of ["b", "c", "d", "e"]) assert.match(four.text, new RegExp(`\\+const ${name} = 2;`));
    for (const files of [[["a.json", "x".repeat(159990)], ["b.js", "const b = 2;\n"]], [["a.json", "x".repeat(170000)]], [["b.js", "x\n".repeat(90000)]], [["a.json", "x".repeat(100000)], ["z.json", "y".repeat(100000)]]]) { const big = patch(files); assert.equal(big.truncated, true, "skipped content was not reported"); assert(big.text.length <= 160000); }
  });
  // Fifth review round.
  await finding("F021 changes that the parent repository does not list", () => {
    const make = (name, text = "module.exports = 1;\n") => { const dir = path.join(root, name); write(dir, "value.js", text); git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "one"); return dir; };
    const library = make("r5-library"); git(library, "submodule", "add", "-q", make("r5-inner"), "deep"); git(library, "commit", "-qm", "two");
    const q = newProject("r5-app", { git: false, test: "node check.cjs" }); const top = path.join(root, "r5-top"); fs.mkdirSync(top); git(top, "init", "-q", "-b", "main"); fs.mkdirSync(path.join(top, "apps")); fs.renameSync(q.dir, path.join(top, "apps/web"));
    const dir = path.join(top, "apps/web"); const shared = path.join(top, "packages/shared");
    // Passes only if every file named in imports.json exists and exports 2 or less.
    write(dir, "check.cjs", "for (const f of require('./imports.json')) if (require(f) > 2) process.exit(1);\n"); write(dir, "imports.json", "[]");
    git(top, "submodule", "add", "-q", library, "packages/shared"); git(shared, "submodule", "update", "-q", "--init"); commit(top);
    const call = args => exec(process.execPath, [path.join(dir, ".agent-core/bin/work-progress.mjs"), ...args, "--project", dir], { cwd: dir });
    const n = { dir, ok: (...args) => { const r = call(args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); }, fail: (...args) => { const r = call(args); assert.notEqual(r.status, 0, "should fail: " + args.join(" ")); return r.stderr + r.stdout; } };
    const blocked = (id, file, change) => {
      start(n, id); write(dir, "imports.json", JSON.stringify(["../../packages/shared/" + file]) + " ".repeat(id.length));
      if (!fs.existsSync(path.join(shared, file))) write(shared, file, "module.exports = 2;\n"); assert.equal(check(n, id).status, "PASS");
      change(); assert.match(n.fail(...done(id)), /Tests have not passed/, id); assert.equal(check(n, id).status, "FAIL", id);
    };
    const edit = file => () => write(shared, file, "module.exports = 3;\n");
    const reset = () => { for (const where of [path.join(shared, "deep"), shared]) { git(where, "reset", "-q", "--hard"); git(where, "clean", "-fdq"); } };
    git(shared, "config", "status.showUntrackedFiles", "no"); blocked("UNTRACKED", "api.js", edit("api.js")); reset(); git(shared, "config", "--unset", "status.showUntrackedFiles");
    git(shared, "config", "submodule.deep.ignore", "dirty"); blocked("IGNORED", "deep/value.js", edit("deep/value.js")); reset(); git(shared, "config", "--unset", "submodule.deep.ignore");
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      git(shared, "update-index", flag, "value.js"); const id = "FLAG" + flag.replace(/\W/g, ""); blocked(id, "value.js", edit("value.js"));
      const { captureBaseline, measureChanges, readPatch } = proofModule; write(shared, "value.js", "module.exports = 1;\n"); const baseline = captureBaseline(dir); edit("value.js")();
      const changes = measureChanges(dir, baseline); assert.deepEqual(changes.files.map(item => item.file), ["packages/shared/value.js"]); assert.match(readPatch(dir, baseline, changes).text, /\+module\.exports = 3;/);
      git(shared, "update-index", flag.replace("--", "--no-"), "value.js"); reset();
    }
    // The checkout itself can go away and come back while the parent stays clean.
    blocked("REMOVED", "value.js", () => git(top, "submodule", "deinit", "-q", "-f", "packages/shared"));
    start(n, "ADDED"); write(dir, "imports.json", "[]   "); assert.equal(check(n, "ADDED").status, "PASS"); git(top, "submodule", "update", "-q", "--init", "--recursive"); assert.match(n.fail(...done("ADDED")), /Tests have not passed/);
    assert.equal(check(n, "ADDED").status, "PASS"); n.ok(...done("ADDED"));
    // Fetching a submodule to read it is not an edit.
    git(top, "submodule", "deinit", "-q", "-f", "packages/shared"); n.ok("start", "--task-id", "READ", "--classification", "SMALL", "--review-only"); git(top, "submodule", "update", "-q", "--init"); n.ok(...done("READ"));
  });
  await finding("F017 a retained short line or an unreadable file", () => {
    const { captureBaseline, measureChanges, inspectEvidence } = proofModule; const q = newProject("r5-f017", { test: "node -e 0" }); begin(q, "T"); write(q.dir, "src/go.js", "go(1);\n"); check(q, "T");
    const claim = (from, to) => ["handoff", "--task-id", "T", "--from", from, "--to", to, "--step", "Invoke go"]; answer(pass([{ file: "src/go.js", quote: "go(1);" }], "STEP"));
    q.ok(...claim("backend", "frontend")); q.ok(...takeover(q, "T", "frontend")); write(q.dir, "src/go.js", "go(1);\n// only a comment\n"); check(q, "T"); assert.match(q.fail(...claim("frontend", "qa")), /added or removed/);
    const fresh = (before, after, quote) => { write(q.dir, "src/go.js", before); const baseline = captureBaseline(q.dir); write(q.dir, "src/go.js", after); return inspectEvidence(q.dir, baseline, measureChanges(q.dir, baseline), { file: "src/go.js", quote })?.fresh ?? null; };
    for (const [before, after, quote, expected] of [["go(1);\n", "go(1); // c\n", "go(1);", false], ["go(1);//c\n", "go(1);\n", "go(1);", false], ["// c\ngo(1);\n", "go(1);\n", "go(1);", false],
      ["go(1);\n", "go(2);\n", "go(2);", true], ["go(1);\n", "go(2);\n", "go(1);", true], ["22.1\n", "22\n", "22", true], ["22\n", "22.1\n", "22", true], ["1\n", "10\n", "10", true], ["22\n", "22\n# c\n", "22", false],
      ["go(1);\n", "go(2);\nmore\n", "go(2);", null], ["run(1000);\n", "run(1000);\n" + "// filler\n".repeat(9e5), "run(1000);", false], ["run(1000);\n", "go(2);\n", "run(1000);", true]]) assert.equal(fresh(before, after, quote), expected, JSON.stringify([before, after.slice(0, 30), quote]));
  });
  await finding("F023 another npm command", () => {
    const q = newProject("r5-f023", { test: "node test.cjs" }); write(q.dir, "test.cjs", "process.exit(process.env.npm_command === 'test' ? 0 : 1);\n"); commit(q.dir); start(q, "T"); write(q.dir, "src/api.js", api); assert.equal(check(q, "T").status, "FAIL");
    const suite = (id, name, ...args) => { q.ok("check-require", "--task-id", id, "--id", name, "--command", "npm", ...args.map(value => "--arg=" + value)); return q.ok("check-run", "--task-id", id, "--check", name).status; };
    assert.equal(suite("T", "suite", "test"), "PASS"); assert.match(q.fail(...done("T")), /'npm run test' last ended FAIL/);
    // The prompt names what was really typed.
    start(q, "M", "MEDIUM"); write(q.dir, "src/two.js", "export const second = 2;\n"); suite("M", "suite", "test"); answer(pass([{ file: "src/two.js", quote: "export const second" }])); q.ok("validate-work", "--task-id", "M"); assert.equal(prompt().checks_executed_by_the_kit[0].executed, "npm test");
    // These three are the same command to npm, so a pass of one settles the others.
    write(q.dir, "test.cjs", "process.exit(0);\n"); assert.equal(suite("T", "again", "run-script", "test"), "PASS"); suite("T", "suite", "test"); q.ok(...done("T"));
  });
  await finding("F026 an unfinished handoff of a review", () => {
    const q = newProject("r5-f026"); q.ok("start", "--task-id", "R", "--classification", "SMALL", "--review-only"); q.ok("update", "--task-id", "R", "--status", "REVIEWING", "--agent", "reviewer");
    for (const kind of [["--unfinished", "Review remaining files"], ["--step", "Read everything"]]) assert.match(q.fail("handoff", "--task-id", "R", "--from", "reviewer", "--to", "qa", ...kind), /review-only task/);
    assert.equal(q.job("R").current_agent, "reviewer"); q.ok("update", "--task-id", "R", "--status", "REVIEWING", "--agent", "qa", "--next", "Review remaining files"); q.ok(...done("R"));
    // An item recorded before this rule cannot be closed unanswered either.
    q.ok("start", "--task-id", "OLD", "--classification", "SMALL", "--review-only"); const file = path.join(q.dir, ".agent-core/state/jobs/OLD.json"); const job = q.job("OLD"); job.open_items = [{ id: "x", from: "reviewer", missing: "Review remaining files", at: "" }]; fs.writeFileSync(file, JSON.stringify(job));
    assert.match(q.fail(...done("OLD")), /Review remaining files/);
  });
  await finding("F027 a large file that was already modified", () => {
    const q = newProject("r5-f027", { test: "node -e 0" }); const list = (value, lines) => "[\n" + ` ${value},\n`.repeat(lines) + "0\n]\n";
    for (const [id, lines] of [["BIG", 150000], ["SMALLER", 3000]]) {
      write(q.dir, "data.json", list(1, lines)); start(q, id, "MEDIUM"); write(q.dir, "data.json", list(2, lines)); write(q.dir, "src/api.js", api + "// " + id + "\n"); check(q, id); answer(pass([{ file: "src/api.js", quote: "// " + id }, ...step]));
      const ran = exec(process.execPath, [path.join(q.dir, ".agent-core/bin/work-progress.mjs"), "validate-work", "--task-id", id, "--project", q.dir], { cwd: q.dir }); assert.doesNotMatch(ran.stdout + ran.stderr, /call stack/); assert(fs.existsSync(env.FAKE_SEEN), "the validator was never asked");
      assert.equal(prompt().patch_truncated, lines > 3000); assert(prompt().patch.length <= 160000);
    }
  });
  assert.deepEqual(broken, []);
  console.log("Proof of done smoke test passed.");
} finally { fs.rmSync(root, { recursive: true, force: true }); }
