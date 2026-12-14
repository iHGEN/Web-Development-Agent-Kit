#!/usr/bin/env node
// Public CLI regression: explicit PR publication is independent of review readiness.
// Real Git operations use disposable local bare remotes; GitHub is entirely mocked.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-pr-open-smoke-"));
const template = path.join(root, "installed template");
const entry = path.join(source, "bin", "web-kit-entry.js");
const mockGh = path.join(source, "tests", "fixtures", "mock-pr-open-gh.mjs");
const mockGit = path.join(source, "tests", "fixtures", "mock-pr-open-git.mjs");
const repositoryUrl = "https://github.com/example/project";
const originUrl = `${repositoryUrl}.git`;
const fixtures = [];
const completed = [];
const skipped = [];
const gitConfig = path.join(root, "gitconfig");
fs.writeFileSync(gitConfig, "");
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ALLOW_PROTOCOL: "file",
  WEB_KIT_DISABLE_CONTEXT_SUPERVISOR: "1",
  WEB_KIT_DISABLE_SHELL_PROFILE: "1",
  WEB_KIT_GH_BIN: mockGh,
  WEB_KIT_GIT_BIN: mockGit,
  WEB_KIT_STANDALONE_CODEX_BIN: path.join(root, "unavailable-codex"),
  WEB_KIT_CODE_REVIEW_CODEX_BIN: path.join(root, "unavailable-codex"),
  WEB_KIT_PR_TEST_ROOT: root,
};
// These disposable workflows may themselves be exercised by a verifier worker.
delete env.WEB_KIT_SIMPLE_REVIEW_ACTIVE;
delete env.WEB_KIT_REVIEW_PHASE;
delete env.GH_REPO;
delete env.GIT_DIR;
delete env.GIT_WORK_TREE;
delete env.GIT_INDEX_FILE;
delete env.GIT_CONFIG_COUNT;
delete env.GIT_CONFIG_PARAMETERS;

function run(command, args, cwd = root, overrides = {}) {
  return spawnSync(command, args, { cwd, env: { ...env, ...overrides }, encoding: "utf8",
    timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}
function success(command, args, cwd = root, overrides = {}) {
  const result = run(command, args, cwd, overrides);
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trimEnd();
}
function git(fixture, args, overrides = {}) {
  return success("git", args, fixture.project, overrides);
}
function write(directory, relative, content) {
  const file = path.join(directory, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function calls(fixture) {
  if (!fs.existsSync(fixture.log)) return [];
  return fs.readFileSync(fixture.log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}
function gitCalls(fixture) {
  if (!fs.existsSync(fixture.gitLog)) return [];
  return fs.readFileSync(fixture.gitLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}
function option(record, name) {
  const index = record.args.indexOf(name);
  return index === -1 ? null : record.args[index + 1];
}
function invoke(fixture, command = ["pr"], args = [], overrides = {}) {
  fs.rmSync(fixture.log, { force: true });
  fs.rmSync(fixture.gitLog, { force: true });
  return run(process.execPath, [entry, ...command, "--project", fixture.project, ...args], root,
    { WEB_KIT_PR_TEST_LOG: fixture.log, WEB_KIT_PR_TEST_GIT_LOG: fixture.gitLog,
      WEB_KIT_PR_TEST_REMOTE: fixture.remote, ...overrides });
}
function remoteRefs(fixture) {
  return success("git", ["--git-dir", fixture.remote, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"], root);
}
function state(fixture, status = "NOT_READY") {
  const findings = status === "NOT_READY" ? Array.from({ length: 8 }, (_, index) => ({
    id: `FINDING-${String(index + 1).padStart(3, "0")}`, severity: "P2", status: "OPEN",
    title: `Unresolved fixture finding ${index + 1}`, file: "src/feature.js", line: 1,
  })) : [];
  const job = {
    schema_version: 3, task_id: "EXPLICIT-PR", title: "Explicit publication fixture", pr_bound: true,
    status: "BLOCKED", review: { status }, final_validation: { status: "NOT_RUN" },
    evidence: { tests_total: 0, tests_passing: 0, tests_added: 0, items: [] },
    quality: { schema_version: 1, required: false, requirements: [], required_checks: [], checks: [],
      known_findings: findings, code_review: { status: status === "NOT_READY" ? "FAIL" : "NOT_RUN",
        verdict: status, evidence: [], source_digest: null } },
  };
  write(fixture.project, ".agent-core/state/jobs/EXPLICIT-PR.json", `${JSON.stringify(job, null, 2)}\n`);
  fixture.stateFile = path.join(fixture.project, ".agent-core/state/jobs/EXPLICIT-PR.json");
}
function createFixture(name, { dirty = false, review = "NOT_READY" } = {}) {
  const directory = path.join(root, name);
  fs.mkdirSync(directory);
  const fixture = { directory, project: path.join(directory, "project with spaces"), remote: path.join(directory, "remote.git"),
    log: path.join(directory, "github.jsonl"), gitLog: path.join(directory, "git.jsonl") };
  fixtures.push(fixture);
  fs.cpSync(template, fixture.project, { recursive: true, verbatimSymlinks: true });
  git(fixture, ["init", "-q", "-b", "main"]);
  git(fixture, ["config", "user.name", "Web Kit PR Smoke"]);
  git(fixture, ["config", "user.email", "web-kit-pr-test@example.invalid"]);
  git(fixture, ["config", "commit.gpgsign", "false"]);
  git(fixture, ["config", "core.autocrlf", "false"]);
  if (process.platform !== "win32") git(fixture, ["config", "core.filemode", "true"]);
  git(fixture, ["add", "-A"]);
  git(fixture, ["commit", "-qm", "fixture baseline"]);
  success("git", ["init", "-q", "--bare", "--initial-branch=main", fixture.remote]);
  git(fixture, ["remote", "add", "origin", originUrl]);
  // Keep repository identity realistic while forbidding all network Git protocols.
  git(fixture, ["config", `url.${fixture.remote}.insteadOf`, originUrl]);
  git(fixture, ["push", "-q", "origin", "main"]);
  git(fixture, ["remote", "set-head", "origin", "-a"]);
  git(fixture, ["switch", "-q", "-c", "feature/requested-pr"]);
  write(fixture.project, "src/earlier-feature.js", "export const committedEarlier = true;\n");
  git(fixture, ["add", "src/earlier-feature.js"]);
  git(fixture, ["commit", "-qm", "earlier feature commit belongs in requested PR"]);
  fixture.featureHead = git(fixture, ["rev-parse", "HEAD"]);
  state(fixture, review);
  if (dirty) {
    write(fixture.project, "src/feature.js", "export const value = 'staged A';\n");
    git(fixture, ["add", "src/feature.js"]);
    write(fixture.project, "src/feature.js", "export const value = 'worktree B';\n");
    write(fixture.project, "src/new item.js", "export const untracked = true;\n");
    fs.unlinkSync(path.join(fixture.project, "src/deleted.js"));
    write(fixture.project, "assets/tracked.bin", Buffer.from([0, 255, 17, 0, 128, 9]));
    write(fixture.project, "assets/new image.bin", Buffer.from([0, 1, 0, 254, 127, 128]));
    if (process.platform !== "win32") {
      fs.chmodSync(path.join(fixture.project, "tools/run.sh"), 0o755);
      fs.unlinkSync(path.join(fixture.project, "assets/current-link"));
      fs.symlinkSync("new image.bin", path.join(fixture.project, "assets/current-link"));
    }
  }
  return fixture;
}
function fileState(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (stat.isSymbolicLink()) return { kind: "symlink", target: fs.readlinkSync(file) };
  if (stat.isDirectory()) return { kind: "directory" }; // Gitlink entries name their submodule directory.
  return { kind: "file", bytes: fs.readFileSync(file).toString("base64"), executable: Boolean(stat.mode & 0o111) };
}
function snapshot(fixture, directory = fixture.project) {
  const gitAt = args => success("git", args, directory);
  const index = path.resolve(directory, gitAt(["rev-parse", "--git-path", "index"]));
  const paths = gitAt(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  const result = {
    head: gitAt(["rev-parse", "HEAD"]), branch: gitAt(["symbolic-ref", "--short", "HEAD"]),
    status: gitAt(["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    staged: gitAt(["ls-files", "--stage", "-z"]),
    files: [...new Set(paths)].sort().map(relative => [relative, fileState(path.join(directory, relative))]),
    state: fs.readFileSync(fixture.stateFile, "utf8"),
  };
  result.index = fs.readFileSync(index).toString("base64");
  return result;
}
function assertPreserved(fixture, before, directory = fixture.project) {
  assert.deepEqual(snapshot(fixture, directory), before, "Explicit publication changed the original HEAD, index, worktree, or review state");
}
function assertPublished(fixture, result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PR created: https:\/\/github\.com\/example\/project\/pull\/123/);
  assert.match(result.stdout, /PR readiness: NOT CERTIFIED/i);
  const created = calls(fixture).filter(call => call.args[0] === "pr" && call.args[1] === "create");
  assert.equal(created.length, 1, "Exactly one explicit PR should be created");
  assert.equal(option(created[0], "--repo"), repositoryUrl);
  assert.equal(option(created[0], "--base"), "main");
  assert.match(created[0].body, /not (?:certified|run|verified)|NOT_CERTIFIED/i,
    "The PR body must disclose that direct publication does not certify review/tests");
  assert.doesNotMatch(created[0].body + result.stdout, /READY TO OPEN PR|tests? (?:have )?passed|zero unresolved findings/i,
    "Direct publication must not manufacture readiness or passing tests");
  const head = option(created[0], "--head").replace(/^[^:]+:/, "");
  success("git", ["--git-dir", fixture.remote, "merge-base", "--is-ancestor", fixture.featureHead, `refs/heads/${head}`]);
  assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:src/earlier-feature.js`]),
    "export const committedEarlier = true;");
  return { record: created[0], head };
}
function assertNoCreate(fixture) {
  assert.equal(calls(fixture).filter(call => call.args[0] === "pr" && call.args[1] === "create").length, 0);
}
function check(name, callback) {
  callback();
  completed.push(name);
}
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

try {
  fs.mkdirSync(template);
  write(template, "src/feature.js", "export const value = 'baseline';\n");
  write(template, "src/deleted.js", "export const removed = true;\n");
  write(template, "assets/tracked.bin", Buffer.from([0, 254, 0, 18]));
  write(template, "tools/run.sh", "#!/bin/sh\nprintf 'fixture only\\n'\n");
  fs.chmodSync(path.join(template, "tools/run.sh"), 0o644);
  if (process.platform !== "win32") fs.symlinkSync("tracked.bin", path.join(template, "assets/current-link"));
  write(template, "package.json", '{"name":"explicit-pr-fixture","private":true}\n');
  write(template, ".gitignore", ".agent-core/state/\n");
  success(process.execPath, [path.join(source, "scripts/agent-kit.mjs"), "install", template]);

  check("help without installation or provider", () => {
    const log = path.join(root, "help.jsonl");
    for (const command of [["pr", "--help"], ["pr", "create", "-h"], ["open-pr", "--help"]]) {
      const result = run(process.execPath, [entry, ...command], root, { WEB_KIT_PR_TEST_LOG: log });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /--project/);
      assert.match(result.stdout, /--source/);
      assert.match(result.stdout, /--body-file/);
    }
    assert.equal(fs.existsSync(log), false, "Help must not contact GitHub");
  });

  check("eight findings do not veto explicit publication and dirty work is preserved", () => {
    const fixture = createFixture("eight findings", { dirty: true });
    const original = snapshot(fixture);
    const bodyPath = path.join(fixture.directory, "user body.md");
    const body = "# Requested publication\n\nKeep eight findings visible in local state. Literal `command` and $(data) are text.\n";
    fs.writeFileSync(bodyPath, body);
    const title = 'Explicit PR with "eight findings" and $(literal data)';
    const result = invoke(fixture, ["pr"], ["--base", "main", "--title", title, "--body-file", bodyPath, "--draft"]);
    const { record, head } = assertPublished(fixture, result);
    assert.equal(option(record, "--title"), title);
    assert.equal(record.args.includes("--draft"), true);
    assert(record.body.includes(body.trimEnd()), "The requested PR body must be kept as literal text");
    assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:src/feature.js`]),
      "export const value = 'worktree B';");
    assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:src/new item.js`]),
      "export const untracked = true;");
    const files = success("git", ["--git-dir", fixture.remote, "ls-tree", "-r", "--name-only", head]).split("\n");
    assert.equal(files.includes("src/deleted.js"), false);
    assert.equal(files.some(file => file.startsWith(".agent-core/state/")), false,
      "Private review records must not be silently included in the PR");
    for (const relative of ["assets/tracked.bin", "assets/new image.bin"]) {
      const blob = spawnSync("git", ["--git-dir", fixture.remote, "show", `${head}:${relative}`], { cwd: root, env });
      assert.equal(blob.status, 0);
      assert.deepEqual(blob.stdout, fs.readFileSync(path.join(fixture.project, relative)), "Binary bytes changed during publication");
    }
    if (process.platform !== "win32") {
      assert.match(success("git", ["--git-dir", fixture.remote, "ls-tree", head, "tools/run.sh"]), /^100755 /);
      assert.match(success("git", ["--git-dir", fixture.remote, "ls-tree", head, "assets/current-link"]), /^120000 /);
      assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:assets/current-link`]), "new image.bin");
    } else skipped.push("POSIX executable and symlink preservation");
    assert.equal(JSON.parse(fs.readFileSync(fixture.stateFile, "utf8")).quality.known_findings.length, 8);
    assertPreserved(fixture, original);
  });

  check("clean NOT_RUN feature branch and existing PR", () => {
    const fixture = createFixture("clean unreviewed", { review: "NOT_RUN" });
    const original = snapshot(fixture);
    const result = invoke(fixture, ["pr", "create"], ["--draft=false"]);
    const { record } = assertPublished(fixture, result);
    assert.equal(record.args.includes("--draft"), false);
    assertPreserved(fixture, original);
    const beforeRefs = remoteRefs(fixture);
    const repeated = invoke(fixture, ["open-pr"], [], { WEB_KIT_PR_TEST_MODE: "existing" });
    assert.equal(repeated.status, 0, `${repeated.stdout}\n${repeated.stderr}`);
    assert.match(repeated.stdout, /PR already exists: https:\/\/github\.com\/example\/project\/pull\/321/);
    const lookup = calls(fixture).find(call => call.args[0] === "pr" && call.args[1] === "list");
    assert.equal(option(lookup, "--head"), option(record, "--head"),
      "Retrying a clean feature branch must look up the same PR head");
    assertNoCreate(fixture);
    assert.equal(remoteRefs(fixture), beforeRefs);
    assertPreserved(fixture, original);
  });

  check("unfinished Spec Kit planning does not veto explicit PR creation", () => {
    const fixture = createFixture("unfinished spec planning");
    write(fixture.project, ".agent-core/state/speckit.json", '{"enabled":true,"status":"incomplete"}\n');
    write(fixture.project, "specs/042-feature/spec.md", "# Requested feature\nREQ-001 is unresolved.\n");
    write(fixture.project, "specs/042-feature/checklists/requirements.md", "- [ ] Clarify the open requirement\n");
    write(fixture.project, "specs/042-feature/analysis.md", "CRITICAL: outstanding planning finding\n");
    // A real call to the optional provider would fail, proving the PR route does
    // not add it as a prerequisite even when its records are incomplete.
    write(fixture.project, ".agent-core/bin/speckit.mjs", "throw new Error('Spec Kit must not run during explicit PR creation');\n");
    const original = snapshot(fixture);
    assertPublished(fixture, invoke(fixture, ["pr"], ["--title", "Requested PR despite unfinished planning"]));
    assertPreserved(fixture, original);
    assert.equal(JSON.parse(fs.readFileSync(fixture.stateFile, "utf8")).quality.known_findings.length, 8);
  });

  check("explicit source selects retained fixes without disturbing either checkout", () => {
    const fixture = createFixture("retained source", { dirty: true });
    const original = snapshot(fixture);
    const retained = path.join(fixture.directory, "retained fixed checkout");
    git(fixture, ["worktree", "add", "-q", "-b", "review-fix/retained", retained, "HEAD"]);
    write(retained, "src/feature.js", "export const value = 'retained fixed work';\n");
    const retainedBefore = snapshot(fixture, retained);
    const result = invoke(fixture, ["open-pr"], ["--source", path.relative(root, retained), "--draft=true"]);
    const { record, head } = assertPublished(fixture, result);
    assert.equal(record.args.includes("--draft"), true);
    assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:src/feature.js`]),
      "export const value = 'retained fixed work';");
    assertPreserved(fixture, original);
    assertPreserved(fixture, retainedBefore, retained);
  });

  check("unknown flags, no-pr, quoted instructions and negation do not authorize writes", () => {
    const fixture = createFixture("rejected arguments", { dirty: true });
    const original = snapshot(fixture);
    const beforeRefs = remoteRefs(fixture);
    const invalid = [
      ["--no-pr"], ["--no-pr=false"], ["--request", "open a PR"], ["do not create a PR"],
      ["\"create\""], ["'create'"], ["do", "not", "create"], ["--unknown"], ["--title"],
      ["--base"], ["--source"], ["--body-file"], ["--draft=maybe"], ["create", "create"],
      ["--project", fixture.project],
    ];
    for (const args of invalid) {
      const result = invoke(fixture, ["pr"], args);
      assert.notEqual(result.status, 0, `Invalid arguments succeeded: ${args.join(" ")}`);
      assert.equal(calls(fixture).length, 0, `Invalid arguments reached GitHub: ${args.join(" ")}`);
      assert.equal(remoteRefs(fixture), beforeRefs, `Invalid arguments pushed a branch: ${args.join(" ")}`);
    }
    assertPreserved(fixture, original);
  });

  for (const [mode, message] of [["repo-failure", /MOCK_REPOSITORY_TRANSPORT_FAILURE/],
    ["list-failure", /MOCK_PR_LOOKUP_TRANSPORT_FAILURE/], ["create-failure", /MOCK_PR_CREATE_TRANSPORT_FAILURE/]]) {
    check(`${mode} remains an actionable transport failure`, () => {
      const fixture = createFixture(mode, { dirty: true });
      const original = snapshot(fixture);
      const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_MODE: mode });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, message);
      assert.doesNotMatch(result.stdout, /PR created:|READY TO OPEN PR/);
      if (mode !== "create-failure") assertNoCreate(fixture);
      assertPreserved(fixture, original);
    });
  }

  check("Git transport failure is not mislabeled as a review block", () => {
    const fixture = createFixture("git transport failure", { dirty: true });
    const original = snapshot(fixture);
    const beforeRefs = remoteRefs(fixture);
    // Keep the same effective identity and make only the real local transport unavailable.
    const offlineRemote = `${fixture.remote}.offline`;
    fs.renameSync(fixture.remote, offlineRemote);
    const result = invoke(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /does not appear to be a git repository|Could not read from remote repository/i);
    assert.doesNotMatch(result.stdout + result.stderr, /VERIFICATION BLOCKED|unresolved findings prevent/i);
    assertNoCreate(fixture);
    assert.equal(remoteRefs({ ...fixture, remote: offlineRemote }), beforeRefs);
    assertPreserved(fixture, original);
  });

  check("a fork PR with the same branch name cannot substitute for the requested origin PR", () => {
    const fixture = createFixture("fork same branch", { dirty: true });
    const original = snapshot(fixture);
    const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_MODE: "fork-existing" });
    assertPublished(fixture, result);
    assert.doesNotMatch(result.stdout, /PR already exists:|pull\/987/);
    assertPreserved(fixture, original);
  });

  for (const [mode, diagnostic] of [["fork-view", /repository|fork|origin|head/i],
    ["wrong-head-view", /head|commit|snapshot/i], ["view-failure", /MOCK_PR_VIEW_TRANSPORT_FAILURE/]]) {
    check(`${mode} cannot certify the wrong or unverified PR target`, () => {
      const fixture = createFixture(mode, { dirty: true });
      const original = snapshot(fixture);
      const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_MODE: mode });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, diagnostic);
      assert.doesNotMatch(result.stdout, /PR created:|PR already exists:/);
      assert.equal(calls(fixture).filter(call => call.args[0] === "pr" && call.args[1] === "view").length, 1,
        "The returned PR must be checked against the actual published branch");
      assertPreserved(fixture, original);
    });
  }

  check("an existing PR closed after lookup is not reported as an open PR", () => {
    const fixture = createFixture("closed existing PR", { review: "NOT_RUN" });
    const original = snapshot(fixture);
    assertPublished(fixture, invoke(fixture));
    const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_MODE: "closed-view" });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /open|closed|state/i);
    assert.doesNotMatch(result.stdout, /PR created:|PR already exists:/);
    assertNoCreate(fixture);
    assertPreserved(fixture, original);
  });

  for (const rewrite of ["insteadOf", "pushInsteadOf"]) {
    check(`effective ${rewrite} redirect to another repository is rejected before push`, () => {
      const fixture = createFixture(`redirect ${rewrite}`, { dirty: true });
      const wrongRepository = "https://github.com/unrelated-owner/another-project.git";
      if (rewrite === "insteadOf") git(fixture, ["config", "--unset-all", `url.${fixture.remote}.insteadOf`]);
      git(fixture, ["config", `url.${wrongRepository}.${rewrite}`, originUrl]);
      const effectiveArguments = ["remote", "get-url", ...(rewrite === "pushInsteadOf" ? ["--push"] : []), "--all", "origin"];
      assert.equal(git(fixture, effectiveArguments), wrongRepository,
        "The regression must exercise a real Git-expanded URL for the different repository");
      const original = snapshot(fixture);
      const beforeRefs = remoteRefs(fixture);
      const result = invoke(fixture);
      assert.notEqual(result.status, 0, "A URL rewrite must not publish to a repository other than the selected origin");
      assert.match(result.stdout + result.stderr, /effective|redirect|origin|different|repository/i);
      assertNoCreate(fixture);
      assert.equal(gitCalls(fixture).some(call => call.operation[0] === "push"), false,
        "An effective-remote mismatch must be rejected before any push is attempted");
      assert.equal(remoteRefs(fixture), beforeRefs);
      assertPreserved(fixture, original);
    });
  }

  check("publishing one branch does not follow unrelated local tags", () => {
    const fixture = createFixture("unrequested tag", { dirty: true });
    git(fixture, ["tag", "-a", "private-local-tag", fixture.featureHead, "-m", "Do not publish this local tag"]);
    git(fixture, ["config", "push.followTags", "true"]);
    const original = snapshot(fixture);
    const beforeTags = success("git", ["--git-dir", fixture.remote, "for-each-ref", "--format=%(refname)", "refs/tags"]);
    assertPublished(fixture, invoke(fixture));
    assert.equal(success("git", ["--git-dir", fixture.remote, "for-each-ref", "--format=%(refname)", "refs/tags"]), beforeTags,
      "Explicit PR publication included an unrequested annotated tag");
    assertPreserved(fixture, original);
  });

  check("Git diff prefix configuration cannot redirect a tracked edit to another path", () => {
    const fixture = createFixture("diff prefix collision");
    write(fixture.project, "src/collision.txt", "old\n");
    write(fixture.project, "collision.txt", "old\n");
    git(fixture, ["add", "src/collision.txt", "collision.txt"]);
    git(fixture, ["commit", "-qm", "same text at different source paths"]);
    fixture.featureHead = git(fixture, ["rev-parse", "HEAD"]);
    git(fixture, ["config", "diff.noprefix", "true"]);
    write(fixture.project, "src/collision.txt", "requested edit\n");
    const original = snapshot(fixture);
    const { head } = assertPublished(fixture, invoke(fixture));
    assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:src/collision.txt`]), "requested edit",
      "A no-prefix diff silently published the requested source edit at the wrong path");
    assert.equal(success("git", ["--git-dir", fixture.remote, "show", `${head}:collision.txt`]), "old",
      "Publishing src/collision.txt must preserve unrelated root collision.txt");
    assertPreserved(fixture, original);
  });

  check("Git diff configuration cannot hide a changed submodule commit", () => {
    const fixture = createFixture("submodule commit fidelity");
    const moduleRepository = path.join(fixture.directory, "dependency repository");
    fs.mkdirSync(moduleRepository);
    const moduleGit = args => success("git", args, moduleRepository);
    moduleGit(["init", "-q", "-b", "main"]);
    moduleGit(["config", "user.name", "Web Kit PR Smoke"]);
    moduleGit(["config", "user.email", "web-kit-pr-test@example.invalid"]);
    write(moduleRepository, "dependency.txt", "original dependency\n");
    moduleGit(["add", "dependency.txt"]);
    moduleGit(["-c", "commit.gpgsign=false", "commit", "-qm", "original dependency"]);
    const oldCommit = moduleGit(["rev-parse", "HEAD"]);
    write(moduleRepository, "dependency.txt", "updated dependency\n");
    moduleGit(["add", "dependency.txt"]);
    moduleGit(["-c", "commit.gpgsign=false", "commit", "-qm", "updated dependency"]);
    const newCommit = moduleGit(["rev-parse", "HEAD"]);
    git(fixture, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", moduleRepository, "vendor/dependency"]);
    const submodule = path.join(fixture.project, "vendor/dependency");
    success("git", ["checkout", "-q", "--detach", oldCommit], submodule);
    git(fixture, ["add", ".gitmodules", "vendor/dependency"]);
    git(fixture, ["commit", "-qm", "baseline dependency gitlink"]);
    fixture.featureHead = git(fixture, ["rev-parse", "HEAD"]);
    success("git", ["checkout", "-q", "--detach", newCommit], submodule);
    git(fixture, ["config", "diff.ignoreSubmodules", "all"]);
    const original = snapshot(fixture);
    const { head } = assertPublished(fixture, invoke(fixture));
    assert.equal(success("git", ["--git-dir", fixture.remote, "rev-parse", `${head}:vendor/dependency`]), newCommit,
      "Publication silently dropped the selected submodule commit due to Git display configuration");
    assert.equal(success("git", ["rev-parse", "HEAD"], submodule), newCommit);
    assert.equal(success("git", ["status", "--porcelain=v1"], submodule), "");
    assert.equal(fs.readFileSync(path.join(submodule, "dependency.txt"), "utf8"), "updated dependency\n");
    assertPreserved(fixture, original);
  });

  check("unrelated GitHub result URL does not become reported success", () => {
    const fixture = createFixture("wrong result URL");
    const original = snapshot(fixture);
    const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_MODE: "wrong-url" });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /PR created:/);
    assert.match(result.stdout + result.stderr, /URL|repository|target/i);
    assertPreserved(fixture, original);
  });

  check("source mutation before publication blocks stale content without overwriting new work", () => {
    const fixture = createFixture("source race", { dirty: true });
    const beforeRefs = remoteRefs(fixture);
    const headBefore = git(fixture, ["rev-parse", "HEAD"]);
    const stagedBefore = git(fixture, ["show", ":src/feature.js"]);
    const stateBefore = fs.readFileSync(fixture.stateFile, "utf8");
    const changed = "export const value = 'concurrent user edit';\n";
    const action = path.join(fixture.directory, "source mutation.json");
    fs.writeFileSync(action, JSON.stringify({ at: "pr list", kind: "replace",
      file: path.join(fixture.project, "src/feature.js"), base64: Buffer.from(changed).toString("base64") }));
    const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_ACTION: action });
    assert.equal(fs.existsSync(action), false, "The deterministic concurrent-edit fixture did not run");
    assert.notEqual(result.status, 0, "A changed source must invalidate the publication snapshot");
    assert.match(result.stdout + result.stderr, /changed|moved|snapshot/i);
    assertNoCreate(fixture);
    assert.equal(remoteRefs(fixture), beforeRefs, "A stale source snapshot was pushed before the race was rejected");
    assert.equal(fs.readFileSync(path.join(fixture.project, "src/feature.js"), "utf8"), changed);
    assert.equal(git(fixture, ["show", ":src/feature.js"]), stagedBefore);
    assert.equal(git(fixture, ["rev-parse", "HEAD"]), headBefore);
    assert.equal(fs.readFileSync(fixture.stateFile, "utf8"), stateBefore);
  });

  check("index-only mutation invalidates publication while working bytes stay unchanged", () => {
    const fixture = createFixture("index race", { dirty: true });
    const index = path.resolve(fixture.project, git(fixture, ["rev-parse", "--git-path", "index"]));
    const replacementIndex = path.join(fixture.directory, "concurrent-index");
    fs.copyFileSync(index, replacementIndex);
    git(fixture, ["add", "src/feature.js"], { GIT_INDEX_FILE: replacementIndex });
    const replacementBytes = fs.readFileSync(replacementIndex);
    const worktreeBefore = fs.readFileSync(path.join(fixture.project, "src/feature.js"));
    const stateBefore = fs.readFileSync(fixture.stateFile, "utf8");
    const headBefore = git(fixture, ["rev-parse", "HEAD"]);
    const beforeRefs = remoteRefs(fixture);
    const action = path.join(fixture.directory, "index mutation.json");
    fs.writeFileSync(action, JSON.stringify({ at: "pr list", kind: "replace", file: index,
      base64: replacementBytes.toString("base64") }));
    const result = invoke(fixture, ["pr"], [], { WEB_KIT_PR_TEST_ACTION: action });
    assert.equal(fs.existsSync(action), false, "The deterministic staging fixture did not run");
    assert.notEqual(result.status, 0, "Changing only staged content must invalidate the source snapshot");
    assert.match(result.stdout + result.stderr, /changed|moved|snapshot/i);
    assertNoCreate(fixture);
    assert.equal(remoteRefs(fixture), beforeRefs, "A stale index snapshot was pushed before the race was rejected");
    assert.deepEqual(fs.readFileSync(index), replacementBytes, "Publication overwrote the user's concurrent staging change");
    assert.deepEqual(fs.readFileSync(path.join(fixture.project, "src/feature.js")), worktreeBefore);
    assert.equal(git(fixture, ["rev-parse", "HEAD"]), headBefore);
    assert.equal(fs.readFileSync(fixture.stateFile, "utf8"), stateBefore);
  });

  if (process.platform !== "win32") {
    check("post-checkout hook cannot replace the captured branch history", () => {
      const fixture = createFixture("post checkout hook", { dirty: true });
      const original = snapshot(fixture);
      const beforeRefs = remoteRefs(fixture);
      const marker = path.join(fixture.directory, "checkout-hook-ran");
      const hook = path.join(fixture.project, ".git", "hooks", "post-checkout");
      fs.writeFileSync(hook, [
        "#!/bin/sh",
        'checkout=$(git rev-parse --show-toplevel) || exit 31',
        `if [ "$checkout" = ${shellQuote(fixture.project)} ]; then exit 32; fi`,
        // Only the helper's disposable linked checkout may be changed by this fixture.
        `case "$checkout" in ${shellQuote(os.tmpdir() + path.sep)}web-kit-pr-*/source) ;; *) exit 33 ;; esac`,
        "git reset --hard HEAD^ >/dev/null || exit 34",
        `printf changed > ${shellQuote(marker)}`,
        "",
      ].join("\n"), { mode: 0o755 });
      const result = invoke(fixture);
      assert.equal(fs.existsSync(marker), true, "The real post-checkout hook did not exercise the history race");
      assert.notEqual(result.status, 0, "A hook-changed HEAD must never be used as the publication base");
      assert.match(result.stdout + result.stderr, /hook|checkout|HEAD|snapshot/i);
      assertNoCreate(fixture);
      assert.equal(remoteRefs(fixture), beforeRefs);
      assertPreserved(fixture, original);
    });
  } else skipped.push("POSIX post-checkout hook history mutation");

  console.log(`Direct PR smoke: PASS (${completed.length} cases; offline Git/GitHub, findings retained, dirty work and source selection preserved${skipped.length ? `; skipped: ${skipped.join(", ")}` : ""})`);
} finally {
  for (const fixture of fixtures) {
    if (!fs.existsSync(path.join(fixture.project, ".git"))) continue;
    const listing = run("git", ["worktree", "list", "--porcelain"], fixture.project);
    if (listing.status !== 0) continue;
    for (const line of listing.stdout.split("\n")) {
      if (!line.startsWith("worktree ")) continue;
      const directory = line.slice("worktree ".length);
      if (directory === fixture.project) continue;
      const parent = path.dirname(directory);
      if (!directory.startsWith(root + path.sep)
        && !(path.dirname(parent) === os.tmpdir() && path.basename(parent).startsWith("web-kit-pr-"))) continue;
      run("git", ["worktree", "remove", "--force", directory], fixture.project);
      if (!directory.startsWith(root + path.sep)) fs.rmSync(parent, { recursive: true, force: true });
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}
