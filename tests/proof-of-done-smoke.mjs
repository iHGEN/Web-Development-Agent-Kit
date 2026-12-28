#!/usr/bin/env node
// Plays an agent that claims work it did not do, and checks that the kit notices.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-proof-"));
const env = { ...process.env, HOME: root, USERPROFILE: root };
delete env.CLAUDECODE; delete env.CLAUDE_PROJECT_DIR;
const exec = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", windowsHide: true, env, ...options });
const write = (dir, file, content) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), content); };

// The stand-in validator answers from a file and records what it was shown.
const fake = path.join(root, "validator.mjs");
fs.writeFileSync(fake, `import fs from "node:fs";
fs.writeFileSync(process.env.FAKE_SEEN, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, "utf8") }));
if (process.env.FAKE_TOUCH) fs.appendFileSync(process.env.FAKE_TOUCH, "\\n// touched\\n");
const answer = fs.readFileSync(process.env.FAKE_ANSWER, "utf8");
if (answer === "crash") { console.error("not signed in"); process.exit(1); }
console.log(process.argv.includes("exec") ? JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: answer } }) : JSON.stringify({ is_error: false, result: answer }));`);
env.FAKE_SEEN = path.join(root, "seen.json"); env.FAKE_ANSWER = path.join(root, "answer.json");
env.WEB_KIT_VALIDATOR_CLAUDE_BIN = fake; env.WEB_KIT_VALIDATOR_CODEX_BIN = fake;
const answer = value => { fs.rmSync(env.FAKE_SEEN, { force: true }); fs.writeFileSync(env.FAKE_ANSWER, typeof value === "string" ? value : JSON.stringify(value)); };
const pass = (evidence, id = "REQUEST", unfinished = []) => ({ requirements: [{ id, status: "PASS", reason: "found", evidence }], unfinished, summary: "checked" });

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
  p.ok("requirement-add", "--task-id", "CLAIM", "--id", "REQ-001", "--description", "Login page", "--acceptance", "/login shows a form");
  write(p.dir, "src/login.js", login + "// v2\n");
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
  answer(pass(quote, "REQ-001", [{ file: "src/login.js", quote: "// v2", problem: "submit does nothing" }]));
  assert.match(p.fail("validate-work", "--task-id", "CLAIM"), /submit does nothing/);

  // 5. The validator is checked too.
  for (const [bad, expected] of [
    [pass([{ file: "src/login.js", quote: "async function submitLogin()" }], "REQ-001"), /quoted text that is not in/],
    [pass([], "REQ-001"), /PASS without evidence/],
    [pass([{ file: "src/app.js", quote: "export const routes" }], "REQ-001"), /none of the evidence comes from a file this task changed/],
    [pass([{ file: "../outside.js", quote: "anything at all" }], "REQ-001"), /quoted text that is not in/],
    [pass(quote, "REQ-999"), /no answer/], ["Looks good to me!", /did not return the required JSON/], ["crash", /not signed in/]]) {
    answer(bad);
    assert.match(p.fail("validate-work", "--task-id", "CLAIM"), expected);
    p.fail(...done("CLAIM"));
  }
  env.FAKE_TOUCH = path.join(p.dir, "src/login.js");
  answer(pass(quote, "REQ-001"));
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
  write(h.dir, "src/page.js", "export const page = 'form';\n"); // The next agent may start at once.
  h.ok("update", "--task-id", "TEAM", "--status", "IMPLEMENTING", "--agent", "frontend");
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
  console.log("Proof of done smoke test passed.");
} finally { fs.rmSync(root, { recursive: true, force: true }); }
