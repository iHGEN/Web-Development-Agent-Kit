#!/usr/bin/env node
// Explicit publication is separate from Web Kit's review and completion gates.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VALUE_OPTIONS = new Set(["--project", "--source", "--base", "--title", "--body-file"]);
const FORBIDDEN_GIT_ENV = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];
const DIFF_OPTIONS = ["--no-ext-diff", "--no-textconv", "--no-renames", "--binary", "--full-index",
  "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--ignore-submodules=none"];
const PR_FIELDS = "url,headRefName,baseRefName,headRefOid,headRepository,headRepositoryOwner,isCrossRepository,state";
const HELP = [
  "iHGEN Web Kit Explicit PR Creation", "", "Usage:",
  "  web-kit pr [create] [options]", "  web-kit open-pr [options]",
  "  node .agent-core/bin/pr-open.mjs [options]", "", "Options:",
  "  --project <path>   Installed project. Default: current directory.",
  "  --source <path>    Checkout to publish. Default: the installed project.",
  "  --base <branch>    Target branch. Default: the GitHub default branch.",
  "  --title <text>     Pull request title.",
  "  --body-file <path> Explicit description file; actual status is appended.",
  "  --draft           Create a draft PR.", "  --help, -h        Show this help.", "",
  "This explicit command creates a PR without Web Kit review, planning, fixing",
  "or readiness gates. It does not certify readiness or complete tracked tasks.",
  "Existing branch commits and current nonignored changes are included. Dirty",
  "changes are committed in a separate checkout; the source index and files stay",
  "unchanged. Use --source for the retained checkout that contains requested fixes.",
  "Normal Git hooks, source integrity, authentication and GitHub constraints apply.",
].join("\n");

function options(argv) {
  const args = argv[0] === "create" ? argv.slice(1) : argv;
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const separator = args[i].indexOf("=");
    const name = separator < 0 ? args[i] : args[i].slice(0, separator);
    const inline = separator < 0 ? undefined : args[i].slice(separator + 1);
    if ((name === "--help" || name === "-h") && inline === undefined) {
      if (Object.hasOwn(values, "help")) throw new Error("Help may only be supplied once.");
      values.help = true;
    } else if (name === "--draft") {
      if (Object.hasOwn(values, name)) throw new Error("--draft may only be supplied once.");
      const value = inline ?? (["true", "false"].includes(args[i + 1]) ? args[++i] : "true");
      if (!["true", "false"].includes(value)) throw new Error("--draft must be true or false.");
      values[name] = value === "true";
    } else if (VALUE_OPTIONS.has(name)) {
      if (Object.hasOwn(values, name)) throw new Error(name + " may only be supplied once.");
      const value = inline ?? args[++i];
      if (!value || value.startsWith("--") || value.includes("\0")) throw new Error(name + " requires a value.");
      values[name] = value;
    } else {
      throw new Error("Unknown PR option: " + args[i] + ". Explicit publication uses pr or open-pr; --request and --no-pr are not supported.");
    }
  }
  return values;
}

function inside(file, directory) {
  const relative = path.relative(directory, file);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function trustedProgram(roots, program, overrideKey) {
  const excluded = [...roots];
  for (const root of roots) {
    for (let parent = path.dirname(root); parent !== path.dirname(parent); parent = path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, ".git"))) { excluded.push(fs.realpathSync(parent)); break; }
    }
  }
  const shim = path.resolve(process.env.WEB_KIT_HOME || path.join(process.env.WEB_KIT_USER_HOME || os.homedir(), ".web-kit"), "bin");
  excluded.push(shim);
  try { excluded.push(fs.realpathSync(shim)); } catch {}
  const safeFile = filename => {
    const lexical = path.resolve(filename);
    if (excluded.some(root => inside(lexical, root))) return null;
    const real = fs.realpathSync(lexical);
    return excluded.some(root => inside(real, root)) || !fs.statSync(real).isFile() ? null : real;
  };
  const names = process.platform === "win32" ? [program + ".exe", program + ".cmd", program] : [program];
  const candidates = process.env[overrideKey] ? [path.resolve(process.env[overrideKey])]
    : String(process.env.PATH || "").split(path.delimiter).filter(Boolean).flatMap(dir => names.map(name => path.resolve(dir, name)));
  for (const candidate of candidates) {
    try {
      const executable = safeFile(candidate);
      if (!executable) continue;
      if (/\.(?:mjs|cjs|js)$/i.test(executable)) return { command: process.execPath, prefix: [executable] };
      if (/\.cmd$/i.test(executable)) {
        const scripts = [...fs.readFileSync(executable, "utf8").matchAll(/"([^"\r\n]+\.(?:mjs|cjs|js))"/gi)];
        for (let i = scripts.length - 1; i >= 0; i -= 1) {
          let script = scripts[i][1].replace(/%~?dp0%?/gi, path.dirname(executable) + path.sep);
          if (!path.isAbsolute(script)) script = path.resolve(path.dirname(executable), script);
          const target = safeFile(script);
          if (target) return { command: process.execPath, prefix: [target] };
        }
        continue;
      }
      if (process.platform !== "win32") fs.accessSync(executable, fs.constants.X_OK);
      return { command: executable, prefix: [] };
    } catch {}
  }
  throw new Error("No trusted " + program + " executable was found outside the selected checkouts and Web Kit shims.");
}

function timeoutMs() {
  const raw = process.env.WEB_KIT_PR_COMMAND_TIMEOUT_SECONDS ?? "120";
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 3600) {
    throw new Error("WEB_KIT_PR_COMMAND_TIMEOUT_SECONDS must be an integer from 1 to 3600.");
  }
  return Number(raw) * 1000;
}

function command(executable, cwd, args, { input, allowFailure = false } = {}) {
  const result = spawnSync(executable.command, [...executable.prefix, ...args], {
    cwd, input, encoding: "utf8", timeout: timeoutMs(), maxBuffer: 64 * 1024 * 1024,
    shell: false, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
  });
  if (result.error) throw new Error("PR command could not complete: " + result.error.message);
  if (result.signal) throw new Error("PR command terminated by " + result.signal + ".");
  if (result.status !== 0 && !allowFailure) {
    const diagnostic = String(result.stderr || "").trim().slice(-4096);
    throw new Error("PR command failed (exit " + result.status + ")" + (diagnostic ? ": " + diagnostic : "."));
  }
  return result;
}

const git = (executable, cwd, args, options) => command(executable, cwd, ["-c", "core.fsmonitor=false", ...args], options);
const gitText = (executable, cwd, args, options) => git(executable, cwd, args, options).stdout.trim();
const zlist = value => value.split("\0").filter(Boolean);
const digest = value => crypto.createHash("sha256").update(value).digest("hex");

function safePath(root, name) {
  const resolved = path.resolve(root, name);
  if (!name || path.isAbsolute(name) || !inside(resolved, root) || resolved === root
    || name.split(/[\\/]/).some(part => part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Git returned an unsafe source path.");
  }
  return resolved;
}

function fileFingerprint(root, name, copyTo) {
  const filename = safePath(root, name);
  if (fs.realpathSync(path.dirname(filename)) !== path.dirname(filename)) {
    throw new Error("Cannot snapshot a source file through a linked parent directory.");
  }
  const before = fs.lstatSync(filename);
  if (before.isSymbolicLink()) {
    const target = fs.readlinkSync(filename);
    const after = fs.lstatSync(filename);
    if (!after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error("Source changed while reading " + name + ".");
    }
    if (copyTo) fs.symlinkSync(target, copyTo);
    return ["link", before.mode & 0o777, target];
  }
  if (!before.isFile()) throw new Error("Cannot snapshot this untracked source type: " + name + ".");
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let targetFd;
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error("Source changed while opening " + name + ".");
    }
    if (copyTo) targetFd = fs.openSync(copyTo, "wx", before.mode & 0o777);
    const hash = crypto.createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes));
      if (targetFd !== undefined) {
        let offset = 0;
        while (offset < bytes) offset += fs.writeSync(targetFd, buffer, offset, bytes - offset);
      }
    }
    const after = fs.fstatSync(fd);
    if (opened.size !== after.size || opened.mode !== after.mode || opened.mtimeMs !== after.mtimeMs
      || opened.ctimeMs !== after.ctimeMs) throw new Error("Source changed while copying " + name + ".");
    if (targetFd !== undefined) fs.fchmodSync(targetFd, before.mode & 0o777);
    return ["file", before.mode & 0o777, after.size, hash.digest("hex")];
  } finally {
    fs.closeSync(fd);
    if (targetFd !== undefined) fs.closeSync(targetFd);
  }
}

function captureSource(source, gitBin) {
  const head = gitText(gitBin, source, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const branchResult = git(gitBin, source, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true });
  if (![0, 1].includes(branchResult.status)) throw new Error("Cannot determine the selected source branch.");
  const branch = branchResult.status === 0 ? branchResult.stdout.trim() : null;
  const indexPath = path.resolve(source, gitText(gitBin, source, ["rev-parse", "--git-path", "index"]));
  const index = fs.existsSync(indexPath) ? digest(fs.readFileSync(indexPath)) : null;
  if (git(gitBin, source, ["ls-files", "--unmerged", "-z"]).stdout) {
    throw new Error("The selected source has an unresolved Git index; its exact snapshot cannot be committed.");
  }
  const status = git(gitBin, source, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"]).stdout;
  for (const record of zlist(status)) {
    const fields = record.split(" ", 4);
    if (["1", "2"].includes(fields[0]) && (/^S.[MU]/.test(fields[2] || "") || /^S..U/.test(fields[2] || ""))) {
      throw new Error("Uncommitted submodule files cannot be included in a parent-repository snapshot. Select that submodule checkout with --source.");
    }
  }
  const patch = git(gitBin, source, ["diff", ...DIFF_OPTIONS, "HEAD", "--"]).stdout;
  const staged = git(gitBin, source, ["diff", "--cached", ...DIFF_OPTIONS, "--"]).stdout;
  const unstaged = git(gitBin, source, ["diff", ...DIFF_OPTIONS, "--"]).stdout;
  const untracked = zlist(git(gitBin, source, ["ls-files", "--others", "--exclude-standard", "-z"]).stdout).sort();
  const untrackedFiles = untracked.map(name => [name, fileFingerprint(source, name)]);
  if (head !== gitText(gitBin, source, ["rev-parse", "--verify", "HEAD^{commit}"])
    || index !== (fs.existsSync(indexPath) ? digest(fs.readFileSync(indexPath)) : null)
    || branch !== (gitText(gitBin, source, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true }) || null)) {
    throw new Error("Source HEAD or index changed while its snapshot was being captured.");
  }
  return { head, branch, patch, untrackedFiles, dirty: Boolean(status),
    fingerprint: digest(JSON.stringify([head, branch, index, status, patch, staged, unstaged, untrackedFiles])) };
}

function assertSource(source, gitBin, expected) {
  if (captureSource(source, gitBin).fingerprint !== expected.fingerprint) {
    throw new Error("The selected source HEAD, index or files changed during PR preparation. A stale snapshot will not be published.");
  }
}

function remoteIdentity(raw) {
  let host, pathname;
  const scp = raw.match(/^git@([^:/\s]+):([^?#\s]+)$/);
  if (scp) { host = scp[1]; pathname = scp[2]; }
  else {
    let url;
    try { url = new URL(raw); } catch { throw new Error("origin must identify a GitHub repository using HTTPS or SSH."); }
    if (!["https:", "ssh:"].includes(url.protocol) || url.search || url.hash || url.password
      || (url.protocol === "https:" && url.username)) throw new Error("origin must identify a GitHub repository without embedded HTTP credentials.");
    host = url.hostname;
    pathname = url.pathname.replace(/^\/+/, "");
    if (url.protocol === "https:" && url.port) host += ":" + url.port;
  }
  const name = pathname.replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name) || name.split("/").some(part => part === "." || part === "..")
    || !/^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) throw new Error("origin does not contain an unambiguous GitHub repository name.");
  return { name, url: "https://" + host.toLowerCase() + "/" + name };
}

function configuredRemote(source, gitBin) {
  const values = key => {
    const result = git(gitBin, source, ["config", "--get-all", key], { allowFailure: true });
    if (![0, 1].includes(result.status)) throw new Error("Cannot read the origin remote configuration.");
    return result.stdout.trim().split(/\r?\n/).filter(Boolean);
  };
  const urls = values("remote.origin.url"), pushes = values("remote.origin.pushurl");
  if (urls.length !== 1 || pushes.length > 1) throw new Error("PR creation requires one unambiguous origin URL and at most one push URL.");
  const identity = remoteIdentity(urls[0]);
  if (pushes.length && remoteIdentity(pushes[0]).url.toLowerCase() !== identity.url.toLowerCase()) {
    throw new Error("origin fetch and push URLs identify different repositories.");
  }
  if (values("remote.origin.mirror").some(value => value.toLowerCase() === "true")) {
    throw new Error("A mirror remote cannot safely publish a single PR branch.");
  }
  // Git expands url.*.insteadOf/pushInsteadOf for transport. Raw configuration
  // alone cannot establish where fetch and push will actually send the branch.
  const effectiveFetch = gitText(gitBin, source, ["remote", "get-url", "--all", "origin"]).split(/\r?\n/).filter(Boolean);
  const effectivePush = gitText(gitBin, source, ["remote", "get-url", "--push", "--all", "origin"]).split(/\r?\n/).filter(Boolean);
  if (effectiveFetch.length !== 1 || effectivePush.length !== 1) {
    throw new Error("PR creation requires one effective fetch URL and one effective push URL.");
  }
  if ([...effectiveFetch, ...effectivePush].some(url => remoteIdentity(url).url.toLowerCase() !== identity.url.toLowerCase())) {
    throw new Error("The effective origin fetch or push URL identifies a different repository.");
  }
  return { ...identity, fingerprint: digest(JSON.stringify([urls, pushes, effectiveFetch, effectivePush])) };
}

function assertRemote(source, gitBin, expected) {
  if (configuredRemote(source, gitBin).fingerprint !== expected.fingerprint) {
    throw new Error("The origin remote changed during PR preparation.");
  }
}

function jsonCommand(gh, source, args) {
  try { return JSON.parse(command(gh, source, args).stdout); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error("GitHub CLI returned invalid JSON.");
    throw error;
  }
}

function branchName(name, source, gitBin) {
  if (!name || name.startsWith("-") || name === "HEAD" || /[\r\n\0]/.test(name)
    || git(gitBin, source, ["check-ref-format", "refs/heads/" + name], { allowFailure: true }).status !== 0) {
    throw new Error("Invalid branch name for PR creation.");
  }
  return name;
}

function prUrl(value, remote) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error("GitHub CLI did not return a valid PR URL."); }
  const expected = new URL(remote.url);
  if (url.protocol !== "https:" || url.host.toLowerCase() !== expected.host.toLowerCase()
    || url.username || url.password || url.search || url.hash
    || !new RegExp("^/" + remote.name.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&") + "/pull/[1-9][0-9]*$", "i").test(url.pathname)) {
    throw new Error("GitHub CLI returned a PR URL outside the selected repository.");
  }
  return url.href;
}

function sameRepositoryPr(pr, remote) {
  const [owner, name] = remote.name.split("/");
  return pr?.isCrossRepository === false && typeof pr.headRepository?.name === "string"
    && typeof pr.headRepositoryOwner?.login === "string"
    && pr.headRepository.name.toLowerCase() === name.toLowerCase()
    && pr.headRepositoryOwner.login.toLowerCase() === owner.toLowerCase();
}

function existingPrs(records, remote, branch, base) {
  if (!Array.isArray(records)) throw new Error("GitHub CLI returned invalid existing-PR information.");
  const matches = [];
  for (const pr of records) {
    if (!pr || pr.headRefName !== branch || pr.baseRefName !== base || pr.state !== "OPEN") {
      throw new Error("GitHub CLI returned ambiguous existing-PR information.");
    }
    const url = prUrl(pr.url, remote);
    // gh --head filters by branch name, which can also match an unrelated fork.
    // Such a PR cannot satisfy publication of the branch in origin.
    if (pr.isCrossRepository === true) continue;
    if (!sameRepositoryPr(pr, remote)) throw new Error("GitHub CLI did not identify an existing PR's head repository as origin.");
    matches.push({ ...pr, url });
  }
  if (matches.length > 1) throw new Error("GitHub CLI returned multiple PRs for the selected origin branch.");
  return matches;
}

function verifyPublishedPr(gh, source, remote, url, branch, base, head) {
  const pr = jsonCommand(gh, source, ["pr", "view", url, "--repo", remote.url, "--json", PR_FIELDS]);
  if (!sameRepositoryPr(pr, remote) || pr.headRefName !== branch || pr.baseRefName !== base
    || pr.state !== "OPEN" || pr.headRefOid !== head) {
    throw new Error("GitHub did not confirm an open PR for the exact published origin branch and commit.");
  }
  const verifiedUrl = prUrl(pr.url, remote);
  if (verifiedUrl.toLowerCase() !== url.toLowerCase()) throw new Error("GitHub CLI returned a different PR during publication verification.");
  return verifiedUrl;
}

function copyUntracked(source, worktree, files) {
  for (const [name, expected] of files) {
    const target = safePath(worktree, name);
    const parent = path.dirname(target);
    let directory = worktree;
    for (const segment of path.relative(worktree, parent).split(path.sep).filter(Boolean)) {
      directory = path.join(directory, segment);
      if (!fs.existsSync(directory)) fs.mkdirSync(directory);
      if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) {
        throw new Error("Cannot copy an untracked file through a linked destination directory.");
      }
    }
    const actual = fileFingerprint(source, name, target);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Untracked source changed before copying " + name + ".");
  }
}

async function openPr(argv) {
  const opts = options(argv);
  if (opts.help) { process.stdout.write(HELP + "\n"); return; }
  timeoutMs();
  for (const key of FORBIDDEN_GIT_ENV) {
    if (process.env[key]) throw new Error(key + " redirects Git source state; unset it before explicit PR creation.");
  }
  const project = fs.realpathSync(path.resolve(opts["--project"] || process.cwd()));
  const source = fs.realpathSync(path.resolve(opts["--source"] || project));
  const roots = [...new Set([project, source])];
  const gitBin = trustedProgram(roots, "git", "WEB_KIT_GIT_BIN");
  const gh = trustedProgram(roots, "gh", "WEB_KIT_GH_BIN");
  const root = fs.realpathSync(gitText(gitBin, source, ["rev-parse", "--show-toplevel"]));
  if (root !== source) throw new Error("--source must select the Git checkout root so the complete requested branch is unambiguous.");
  const title = opts["--title"] || "chore: publish requested changes";
  if (/[\r\n\0]/.test(title) || title.length > 256) throw new Error("--title must be one line of at most 256 characters.");
  const suppliedBody = opts["--body-file"] ? fs.readFileSync(path.resolve(opts["--body-file"]), "utf8") : "";
  const body = [
    suppliedBody.trim(),
    "## Requested publication\nCreated at the user's explicit request from the selected checkout, including its existing branch commits and current nonignored changes.",
    "## Review and verification status\nWeb Kit readiness is NOT CERTIFIED by this command. Existing findings and task/check status are retained; this action does not resolve findings, mark checks passed or complete a tracked task. This command did not run review, planning, fixes or tests.",
    "CI/CD remains under the project's configured ownership.",
  ].filter(Boolean).join("\n\n") + "\n";
  const original = captureSource(source, gitBin);
  const remote = configuredRemote(source, gitBin);
  const repository = jsonCommand(gh, source, ["repo", "view", remote.url, "--json", "nameWithOwner,url,defaultBranchRef"]);
  if (!repository || typeof repository.nameWithOwner !== "string" || typeof repository.url !== "string"
    || repository.nameWithOwner.toLowerCase() !== remote.name.toLowerCase()
    || repository.url.replace(/\/$/, "").toLowerCase() !== remote.url.toLowerCase()) {
    throw new Error("GitHub CLI resolved a different repository from origin.");
  }
  const defaultBranch = branchName(repository.defaultBranchRef?.name, source, gitBin);
  const base = branchName(opts["--base"] || defaultBranch, source, gitBin);
  assertSource(source, gitBin, original);
  assertRemote(source, gitBin, remote);
  gitText(gitBin, source, ["fetch", "--no-tags", "origin", "refs/heads/" + base]);
  const baseHead = gitText(gitBin, source, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"]);
  assertSource(source, gitBin, original);
  assertRemote(source, gitBin, remote);

  // macOS commonly exposes its temporary directory through /var -> /private/var.
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-pr-")));
  const worktree = path.join(temporary, "source");
  let created = false, pushed = false, completed = false, resultUrl;
  try {
    const useSnapshotBranch = original.dirty || !original.branch || original.branch === base || original.branch === defaultBranch;
    const branch = useSnapshotBranch ? "requested-pr/" + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "-" + crypto.randomUUID().slice(0, 8)
      : branchName(original.branch, source, gitBin);
    let publicationHead = original.head;
    if (useSnapshotBranch) {
      try { gitText(gitBin, source, ["worktree", "add", "-b", branch, worktree, original.head]); }
      finally { created = fs.existsSync(path.join(worktree, ".git")); }
      if (gitText(gitBin, worktree, ["rev-parse", "--verify", "HEAD^{commit}"]) !== original.head
        || gitText(gitBin, worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true }) !== branch
        || git(gitBin, worktree, ["status", "--porcelain", "-z", "--untracked-files=all"]).stdout) {
        throw new Error("The new checkout was changed by Git setup; it no longer matches the selected source.");
      }
      if (original.patch) git(gitBin, worktree, ["apply", "--binary", "--index", "-"], { input: original.patch });
      copyUntracked(source, worktree, original.untrackedFiles);
      if (original.untrackedFiles.length) gitText(gitBin, worktree, ["add", "--all", "--", ...original.untrackedFiles.map(([name]) => name)]);
      const preparedTree = gitText(gitBin, worktree, ["write-tree"]);
      if (preparedTree !== gitText(gitBin, worktree, ["rev-parse", "HEAD^{tree}"])) gitText(gitBin, worktree, ["commit", "-m", title]);
      publicationHead = gitText(gitBin, worktree, ["rev-parse", "--verify", "HEAD^{commit}"]);
      const expectedParents = publicationHead === original.head ? null : publicationHead + " " + original.head;
      if ((expectedParents && gitText(gitBin, worktree, ["rev-list", "--parents", "-n", "1", publicationHead]) !== expectedParents)
        || gitText(gitBin, worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true }) !== branch
        || gitText(gitBin, worktree, ["rev-parse", "HEAD^{tree}"]) !== preparedTree
        || git(gitBin, worktree, ["status", "--porcelain", "-z", "--untracked-files=all"]).stdout) {
        throw new Error("Git hooks changed the prepared snapshot or left uncommitted files; the requested source was not published.");
      }
    }
    if (gitText(gitBin, source, ["rev-list", "--count", baseHead + ".." + publicationHead]) === "0") {
      throw new Error("There are no commits or current changes to open a PR for against " + base + ".");
    }
    assertSource(source, gitBin, original);
    assertRemote(source, gitBin, remote);
    const pushDirectory = created ? worktree : source;
    // Conditional/per-worktree config may differ in the new snapshot checkout.
    const pushRemote = configuredRemote(pushDirectory, gitBin);
    if (pushRemote.url.toLowerCase() !== remote.url.toLowerCase()) {
      throw new Error("The publication checkout resolves origin to a different repository.");
    }
    const existing = existingPrs(jsonCommand(gh, source, ["pr", "list", "--repo", remote.url, "--head", branch, "--base", base,
      "--state", "open", "--json", PR_FIELDS]), remote, branch, base);
    if (existing.length) resultUrl = existing[0].url;
    assertSource(source, gitBin, original);
    assertRemote(source, gitBin, remote);
    assertRemote(pushDirectory, gitBin, pushRemote);
    // Push the exact captured commit without changing the original HEAD or
    // trusting a mutable branch ref. Normal hooks and server policies still run.
    gitText(gitBin, pushDirectory, ["push", "--porcelain", "--no-follow-tags", "origin", publicationHead + ":refs/heads/" + branch]);
    pushed = true;
    assertSource(source, gitBin, original);
    assertRemote(source, gitBin, remote);
    assertRemote(pushDirectory, gitBin, pushRemote);
    if (!resultUrl) {
      const bodyFile = path.join(temporary, "pr-body.md");
      fs.writeFileSync(bodyFile, body, { flag: "wx", mode: 0o600 });
      const args = ["pr", "create", "--repo", remote.url, "--base", base, "--head", branch, "--title", title, "--body-file", bodyFile];
      if (opts["--draft"]) args.push("--draft");
      const result = command(gh, source, args);
      const urls = result.stdout.trim().split(/\s+/).filter(value => /^https:\/\//i.test(value));
      if (urls.length !== 1) throw new Error("GitHub CLI did not return one unambiguous PR URL.");
      resultUrl = prUrl(urls[0], remote);
    }
    // Re-read after push/create, including for an existing PR whose head may have
    // changed since the list result. A matching branch name or URL is insufficient.
    resultUrl = verifyPublishedPr(gh, source, remote, resultUrl, branch, base, publicationHead);
    assertRemote(source, gitBin, remote);
    assertRemote(pushDirectory, gitBin, pushRemote);
    completed = true;
    process.stdout.write((existing.length ? "PR already exists: " : "PR created: ") + resultUrl + "\n");
    process.stdout.write("PR readiness: NOT CERTIFIED (explicit user-requested publication).\n");
    process.stdout.write("No review or tests were run by this command. Existing findings and task status remain unchanged.\n");
    // Publication already happened. A late source race must not imply no PR exists.
    try { assertSource(source, gitBin, original); }
    catch (error) { process.stderr.write("Post-publication source check: " + error.message + " The PR contains the captured snapshot; existing source edits were not overwritten.\n"); }
  } catch (error) {
    const state = pushed
      ? resultUrl ? " The branch was pushed. GitHub reported PR " + resultUrl + "; its target/commit verification did not complete."
        : " The branch was pushed; PR creation may need retrying."
      : " No PR was opened.";
    const retained = created ? " Prepared checkout retained at " + worktree + "." : "";
    throw new Error(error.message + state + retained);
  } finally {
    if (completed) {
      try {
        if (created) gitText(gitBin, source, ["worktree", "remove", "--force", worktree]);
        fs.rmSync(temporary, { recursive: true, force: true });
      } catch (error) { process.stderr.write("The PR is available. Temporary checkout cleanup failed: " + error.message + "\n"); }
    } else if (!created) fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  openPr(process.argv.slice(2)).catch(error => {
    process.stderr.write("[Web Kit] " + error.message + "\n");
    process.exitCode = 1;
  });
}

export { openPr };
