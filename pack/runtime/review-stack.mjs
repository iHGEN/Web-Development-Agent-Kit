#!/usr/bin/env node
// Read-only scheduler for a linear stack of PRs in separate local worktrees.
// Only the first unapproved task is returned. This never starts a provider.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { evaluateQuality } from "./quality-pipeline.mjs";
import { sameDirectory } from "../rules/project-paths.mjs";

const reviewer = fileURLToPath(new URL("./code-review.mjs", import.meta.url));
const fail = reason => { throw new Error(reason); };
const safeID = s => typeof s === "string" && /^[\w.-]{1,120}$/.test(s) && s !== "." && s !== "..";
const refName = s => typeof s === "string" && s.length <= 256 && s.length > 0
  && !/^(?:-|refs\/)|[\s\x00-\x1f~^:?*\[\\]|\.\.|@\{/.test(s);

function readJSON(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) fail("Expected a bounded JSON file: " + file);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function manifest(file) {
  const entries = readJSON(file);
  if (!Array.isArray(entries) || !entries.length || entries.length > 100) fail("Expected an ordered array of 1–100 PRs.");
  const ids = new Set(), branches = new Set([entries[0]?.base]);
  return entries.map(({ id, project, task_id, branch, base }, index) => {
    if (!(Number.isSafeInteger(id) && id > 0 || typeof id === "string" && id.length <= 120 && id.trim())
      || ids.has(String(id)) || !safeID(task_id) || typeof project !== "string" || !project.trim()
      || !refName(branch) || !refName(base) || branches.has(branch)
      || (index && base !== entries[index - 1].branch)) {
      fail("Invalid or duplicate entry " + (index + 1) + ". Each base must name the preceding branch.");
    }
    ids.add(String(id));
    branches.add(branch);
    return { id, project: path.resolve(path.dirname(file), project), task_id, branch, base };
  });
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.stderr.trim()) fail("Cannot verify " + args[0] + " in " + cwd + ". Check the local worktree and unambiguous branch names.");
  return result.stdout.replace(/\r?\n$/, "");
}

function inspect(entry, common) {
  const { project, branch, base } = entry;
  // Resolve short names exactly as the scope guard will, rejecting revision
  // expressions, ambiguous tags, detached worktrees and unrelated repositories.
  const [dir, root, headRef, baseRef, end] = git(project, "rev-parse", "--git-common-dir",
    "--show-toplevel", "--symbolic-full-name", "HEAD", base, "--").split(/\r?\n/);
  if (!dir || !root || headRef !== "refs/heads/" + branch || end !== "--"
    || (baseRef !== "refs/heads/" + base && (common || baseRef !== "refs/remotes/" + base))) {
    fail("Expected " + branch + " checked out with comparison branch " + base + ".");
  }
  const repo = fs.realpathSync(path.resolve(project, dir));
  if (common && !sameDirectory(common, repo)) fail("Every project must belong to one Git repository.");
  return { repo, root: fs.realpathSync(root), headRef, baseRef };
}

function state(entry, folder) {
  let file = entry.project;
  for (const part of [".agent-core", "state", folder]) {
    file = path.join(file, part);
    if (!fs.lstatSync(file).isDirectory()) fail("Invalid or linked task state directory.");
  }
  return readJSON(path.join(file, entry.task_id + ".json"));
}

function approved(project, job) {
  const prior = job.quality?.code_review, attempt = job.quality?.review_attempt;
  if (prior?.status !== "PASS" || prior.provenance?.provider !== "codex" || attempt?.status !== "COMPLETE"
    || prior.source !== "codex-" + attempt.run_id || job.quality.known_findings?.some(f => f.severity !== "P3")) return false;
  const quality = evaluateQuality(job, project);
  return quality.ok && quality.review_artifact_current === true;
}

function schedule(entries, progress) {
  let common;
  const stack = entries.map(entry => {
    entry.project = fs.realpathSync(entry.project);
    const info = inspect(entry, common);
    common ||= info.repo;
    return { entry, ...info };
  });
  const refs = [stack[0].baseRef, ...stack.map(item => item.headRef)];
  const tips = () => git(entries[0].project, "rev-parse", ...refs).split(/\r?\n/);
  const commits = tips();
  const verified = [];
  let next;
  for (const [i, { entry, root }] of stack.entries()) {
    const { branch, project, base, task_id } = entry;
    const base_commit = commits[i], head = commits[i + 1];
    if (git(project, "merge-base", base_commit, head) !== base_commit) {
      fail(branch + " is missing the current tip of " + base + ". Update the child branch before its review.");
    }
    const job = state(entry, "jobs"), scope = state(entry, "scope");
    const prefix = path.relative(root, project).split(path.sep).join("/");
    if (job.task_id !== task_id || job.pr_bound !== true || scope.task_id !== task_id || scope.branch !== branch
      || scope.base !== base || scope.project_prefix !== prefix || !sameDirectory(root, scope.repository_root)) {
      fail("PR task and actual scope must match " + branch + " against " + base + ".");
    }
    if (["CANCELLED", "BLOCKED", "FAILED", "WAITING_USER", "WAITING_EXTERNAL"].includes(job.status)
      || job.quality?.review_attempt?.status === "RUNNING") fail("Resolve active or blocked work on " + branch + " first.");
    if (!approved(project, job)) {
      if (job.status === "DONE") fail("Reopen stale completed task " + task_id + " on " + branch + ".");
      // A damaged approval can leave no changed paths for a scoped review.
      // Revalidate the full PR unless a repair still needs work or confirmation.
      const quality = job.quality;
      const previous = quality?.code_review?.report_path || quality?.last_feature_review?.verdict === "PASS";
      const queued = quality?.finding_ledger?.entries.some(e => e.status === "OPEN" || e.status === "VERIFIED");
      const mode = previous && !queued ? "--reuse-current" : "--incremental";
      next = { ...entry, head, base_commit, argv: ["node", reviewer, "--project", project, "--task-id", task_id, mode, "--json"] };
      break;
    }
    // A green working copy does not put the reviewed fix in the child's history.
    const generated = "?? " + (prefix ? prefix + "/" : "") + ".agent-core/state/";
    const dirty = git(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none");
    if (dirty.split("\0").some(row => row && !row.startsWith(generated))) {
      fail("Reviewed changes on " + branch + " are still uncommitted. Reconcile them before continuing.");
    }
    verified.push({ entry, job });
    progress.verified++;
  }
  // Recheck the observed prefix so a moving parent cannot release a child.
  const latest = tips();
  for (const [i, { entry, job }] of verified.entries()) {
    if (JSON.stringify(state(entry, "jobs")) !== JSON.stringify(job) || latest[i] !== commits[i]
      || latest[i + 1] !== commits[i + 1]) fail("Task or branch moved during validation. Recheck the stack.");
  }
  if (next && (latest[verified.length] !== next.base_commit || latest[verified.length + 1] !== next.head)) {
    fail("Selected branch moved during validation. Recheck the stack.");
  }
  return { action: next ? "REVIEW" : "COMPLETE", ...progress, next };
}

const progress = { verified: 0, total: 0 };
try {
  const [, , option, file, ...extra] = process.argv;
  if (option !== "--file" || !file || extra.length) fail("Usage: node review-stack.mjs --file stack.json");
  const entries = manifest(path.resolve(file));
  progress.total = entries.length;
  process.env.GIT_OPTIONAL_LOCKS = "0";
  process.env.GIT_NO_LAZY_FETCH = "1";
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  console.log(JSON.stringify(schedule(entries, progress)));
} catch (error) {
  console.log(JSON.stringify({ action: "BLOCKED", ...progress, reason: error.message.slice(0, 500) }));
  process.exitCode = progress.total ? 4 : 2;
}
