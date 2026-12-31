#!/usr/bin/env node

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const legacyCli = join(here, "web-kit.js");
const SETUP_VALUE_OPTIONS = new Set(["--project", "--ref", "--repo", "--source", "--sha256"]);
const SETUP_FLAGS = new Set(["--allow-downgrade", "--install-graphify"]);
const REVIEW_VALUE_OPTIONS = new Set(["--base", "--provider", "--timeout"]);
const REVIEW_FLAGS = new Set(["--deep", "--scan-only", "--no-scanners", "--json", "--fail-on-blocking"]);
const CODE_REVIEW_VALUE_OPTIONS = new Set(["--project", "--task-id", "--provider", "--timeout", "--finding", "--check-script", "--evidence", "--strategy", "--depends-on", "--fix"]);
const CODE_REVIEW_FLAGS = new Set(["--feature-status", "--incremental", "--reuse-current", "--json", "--help", "-h"]);
const PR_VALUE_OPTIONS = new Set(["--project", "--source", "--base", "--title", "--body-file"]);

function runNode(file, args, options = {}) {
  const result = spawnSync(process.execPath, [file, ...args], { stdio: "inherit", windowsHide: true, ...options });
  if (result.error) {
    console.error(`Failed to run Web Kit: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function getOption(args, name) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name) return args[i + 1] ?? null;
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return null;
}

function splitSetupArgs(args, { protectCheckArgs = false } = {}) {
  const setup = [];
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    // Required checks own the token after --arg, even when it looks like a kit option.
    if (protectCheckArgs && rest[0] === "check-require" && arg === "--arg") {
      if (i + 1 >= args.length) throw new Error("--arg requires a value.");
      rest.push(`--arg=${args[++i]}`);
      continue;
    }
    const setupValue = [...SETUP_VALUE_OPTIONS].find((name) => arg === name || arg.startsWith(`${name}=`));
    if (setupValue) {
      setup.push(arg);
      if (arg === setupValue && i + 1 < args.length) setup.push(args[++i]);
      continue;
    }
    if (SETUP_FLAGS.has(arg)) {
      setup.push(arg);
      continue;
    }
    rest.push(arg);
  }
  return { setup, rest };
}

function splitSecurityArgs(args) {
  const { setup, rest } = splitSetupArgs(args);
  const review = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const reviewValue = [...REVIEW_VALUE_OPTIONS].find((name) => arg === name || arg.startsWith(`${name}=`));
    if (reviewValue) {
      review.push(arg);
      if (arg === reviewValue && i + 1 < rest.length) review.push(rest[++i]);
      continue;
    }
    if (REVIEW_FLAGS.has(arg) || arg === "--help" || arg === "-h") {
      review.push(arg);
      continue;
    }
    throw new Error(`Unknown security-review option: ${arg}`);
  }
  return { setup, review };
}

function ensureInstalled(project, setup) {
  const setupStatus = runNode(legacyCli, setup);
  if (setupStatus !== 0) return setupStatus;
  return 0;
}

function runSecurityReview(rawArgs) {
  const { setup, review } = splitSecurityArgs(rawArgs);
  const project = resolve(getOption(setup, "--project") || process.cwd());

  if (review.includes("--help") || review.includes("-h")) {
    console.log(`iHGEN Web Kit Security PR Reviewer\n\nUsage:\n  npx @ihgen/web-kit security-review [options]\n\nOptions:\n  --project <path>          Target project. Default: current directory.\n  --base <branch/ref>       Base branch/ref. Auto-detected when omitted.\n  --provider <name>         auto | codex | claude | gemini. Default: auto.\n  --deep                    Review all security surfaces.\n  --scan-only               Scanner/branch analysis only; skip AI review.\n  --no-scanners             Skip optional external scanners.\n  --json                    Print the final review as JSON.\n  --fail-on-blocking        Exit 4 for REQUEST_CHANGES or INCONCLUSIVE.\n  --timeout <seconds>       Per scanner/provider timeout. Default: 180.\n\nIncomplete source reviews always exit 4, carry no score, and preserve prior findings.\n\nInside a capable AI provider:\n  run security-review\n  run security-review deep\n  run security-review base develop\n`);
    return 0;
  }

  const setupStatus = ensureInstalled(project, setup);
  if (setupStatus !== 0) return setupStatus;

  const engine = join(project, ".agent-core", "bin", "security-review.mjs");
  if (!existsSync(engine)) {
    console.error(`Security Review Engine is missing: ${engine}`);
    console.error("Update Web Kit to a version that includes security-review and retry.");
    return 1;
  }

  return runNode(engine, ["--project", project, ...review], { cwd: project });
}

function runWorkProgress(rawArgs, alias = "progress") {
  const { setup, rest } = splitSetupArgs(rawArgs, { protectCheckArgs: alias === "progress" });
  const project = resolve(getOption(setup, "--project") || process.cwd());
  const commandArgs = alias === "status" ? ["show", ...rest] : rest.length ? rest : ["show"];

  const setupStatus = ensureInstalled(project, setup);
  if (setupStatus !== 0) return setupStatus;

  const engine = join(project, ".agent-core", "bin", "work-progress.mjs");
  if (!existsSync(engine)) {
    console.error(`Work Progress Engine is missing: ${engine}`);
    console.error("Update Web Kit to a version that includes implementation-first progress tracking and retry.");
    return 1;
  }

  return runNode(engine, [...commandArgs, "--project", project], { cwd: project });
}

function runCodeReview(rawArgs) {
  const values = new Map();
  const flags = new Set();
  const dependencies = [], fixes = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const option = rawArgs[i];
    const separator = option.indexOf("=");
    const name = separator === -1 ? option : option.slice(0, separator);
    if (CODE_REVIEW_VALUE_OPTIONS.has(name)) {
      const value = separator === -1 ? rawArgs[++i] : option.slice(separator + 1);
      if (!value || value.startsWith("--")) throw new Error(`${name} requires a value.`);
      if (name === "--depends-on") { dependencies.push(value); continue; }
      if (name === "--fix") { fixes.push(value); continue; }
      if (values.has(name)) throw new Error(`${name} may only be supplied once.`);
      values.set(name, value);
    } else if (CODE_REVIEW_FLAGS.has(option)) {
      flags.add(option);
    } else {
      throw new Error(`Unknown code-review option: ${option}`);
    }
  }

  if (flags.has("--help") || flags.has("-h")) {
    console.log(`iHGEN Web Kit PR-Readiness Reviewer\n\nUsage:\n  npx @ihgen/web-kit code-review --task-id <id> [options]\n\nOptions:\n  --project <path>          Installed project. Default: current directory.\n  --task-id <id>            Existing PR-bound task with a scope snapshot.\n  --provider <name>         auto | codex | claude | gemini. Default: auto.\n  --timeout <seconds>       Reviewer process timeout.\n  --fix <path|id>          Review one fix and downstream callers (repeatable).\n  --feature-status         Show current feature checkpoints without a reviewer.\n  --incremental           Queue blockers and review tested fixes in scope.\n  --finding <id>          Record one focused check with --check-script <npm-script>\n                          and --evidence <inspection notes>. Never grants approval.\n  --depends-on <path>     Also track a repository-relative caller or test (repeatable).\n  --strategy <text>       New approach after two failed attempts.\n  --reuse-current           Reuse a verified current approval when available.\n  --json                    Print the review result as JSON.\n\nRuns strict PR-readiness review in a fresh, read-only provider process and records its report.\nFor ordinary source analysis, ask your assistant: review these changes.\nThat host-native changes-review route does not require this command or a task ID.\nActive adapter: Codex; auto selects Codex.\n--provider claude and --provider gemini return VERIFICATION BLOCKED without launching either\nprovider until their read-only restrictions can be enforced safely before inference.\nThe command uses the installed runtime; run Web Kit update separately before starting work.\nNo provider session is resumed, and no model or reasoning setting is overridden.\n`);
    return 0;
  }

  if (!values.has("--task-id")) throw new Error("code-review requires --task-id <id>.");
  const project = resolve(values.get("--project") || process.cwd());
  const engine = join(project, ".agent-core", "bin", "code-review.mjs");
  if (!existsSync(engine)) {
    console.error(`Code Review Engine is missing: ${engine}`);
    console.error("Run Web Kit update separately, then retry code-review. This command does not install or update the project.");
    return 1;
  }

  const review = ["--project", project];
  for (const [name, value] of values) {
    if (name !== "--project") review.push(name, value);
  }
  if (flags.has("--json")) review.push("--json");
  if (flags.has("--reuse-current")) review.push("--reuse-current");
  if (flags.has("--incremental")) review.push("--incremental");
  if (flags.has("--feature-status")) review.push("--feature-status");
  for (const file of fixes) review.push("--fix", file);
  for (const file of dependencies) review.push("--depends-on", file);
  return runNode(engine, review, { cwd: project });
}

function runPrOpen(rawArgs) {
  const args = rawArgs[0] === "create" ? rawArgs.slice(1) : rawArgs;
  const values = new Map();
  let help = false, draft;
  for (let i = 0; i < args.length; i += 1) {
    const separator = args[i].indexOf("=");
    const name = separator < 0 ? args[i] : args[i].slice(0, separator);
    const inline = separator < 0 ? undefined : args[i].slice(separator + 1);
    if ((name === "--help" || name === "-h") && inline === undefined) {
      if (help) throw new Error("Help may only be supplied once.");
      help = true;
    } else if (name === "--draft") {
      if (draft !== undefined) throw new Error("--draft may only be supplied once.");
      const value = inline ?? (["true", "false"].includes(args[i + 1]) ? args[++i] : "true");
      if (!["true", "false"].includes(value)) throw new Error("--draft must be true or false.");
      draft = value === "true";
    } else if (PR_VALUE_OPTIONS.has(name)) {
      if (values.has(name)) throw new Error(name + " may only be supplied once.");
      const value = inline ?? args[++i];
      if (!value || value.startsWith("--") || value.includes("\0")) throw new Error(name + " requires a value.");
      values.set(name, value);
    } else {
      throw new Error("Unknown PR option: " + args[i] + ". Use an explicit pr or open-pr command; --request and --no-pr are not supported.");
    }
  }
  if (help) {
    console.log([
      "iHGEN Web Kit Explicit PR Creation", "", "Usage:",
      "  npx @ihgen/web-kit pr [create] [options]", "  npx @ihgen/web-kit open-pr [options]", "",
      "Options:", "  --project <path>   Installed project. Default: current directory.",
      "  --source <path>    Checkout to publish. Default: the installed project.",
      "  --base <branch>    Target branch. Default: the GitHub default branch.",
      "  --title <text>     Pull request title.",
      "  --body-file <path> Explicit description file; actual status is appended.",
      "  --draft           Create a draft PR.", "  --help, -h        Show this help.", "",
      "Creates a PR at the user's explicit request without Web Kit review, planning,",
      "fixing or readiness gates. Existing findings and task status remain unchanged.",
      "Includes existing branch commits and current nonignored changes. Dirty source",
      "is committed in a separate checkout; the original files and index are preserved.",
      "Use --source for a retained checkout containing the requested fixes.",
      "Normal Git hooks, source integrity, authentication and GitHub constraints apply.",
    ].join("\n"));
    return 0;
  }
  // Resolve path flags against the caller's cwd exactly once before changing cwd.
  const project = resolve(values.get("--project") || process.cwd());
  values.set("--project", project);
  for (const name of ["--source", "--body-file"]) {
    if (values.has(name)) values.set(name, resolve(values.get(name)));
  }
  const engine = join(project, ".agent-core", "bin", "pr-open.mjs");
  if (!existsSync(engine)) {
    console.error("Explicit PR creation is missing. Run Web Kit update separately, then retry pr.");
    return 1;
  }
  const forwarded = [...values].flatMap(([name, value]) => [name, value]);
  if (draft !== undefined) forwarded.push("--draft=" + draft);
  return runNode(engine, forwarded, { cwd: project });
}

function runSpecKit(rawArgs) {
  const forwarded = [];
  let projectOption;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg !== "--project" && !arg.startsWith("--project=")) {
      forwarded.push(arg);
      continue;
    }
    if (projectOption !== undefined) throw new Error("--project may only be supplied once.");
    projectOption = arg === "--project" ? rawArgs[++i] : arg.slice("--project=".length);
    if (!projectOption || projectOption.startsWith("--") || /[\0\r\n]/.test(projectOption)) {
      throw new Error("--project requires a path.");
    }
  }
  if (forwarded.includes("--help") || forwarded.includes("-h") || forwarded[0] === "help") {
    console.log([
      "iHGEN Web Kit — Optional Spec Kit Planning", "", "Usage:",
      "  npx @ihgen/web-kit speckit setup [--integration codex|claude]",
      "  npx @ihgen/web-kit speckit status [--json]",
      "  npx @ihgen/web-kit speckit context --task-id <id> --feature specs/<name> --json",
      "  npx @ihgen/web-kit speckit attach --task-id <id> --feature specs/<name>", "",
      "All commands accept --project <path>; the installed project is used without an automatic update.",
      "Setup opts this project into the pinned Spec Kit planning provider and requires uv.",
      "Status is read-only and needs no Python, uv, network access, or AI process.",
      "Context and attach use existing LARGE/high-risk jobs and explicit feature paths.",
      "The provider does not approve specifications, plans, checks or pull requests.",
      "Explicit PR creation continues to use npx @ihgen/web-kit pr.",
    ].join("\n"));
    return 0;
  }
  const project = resolve(projectOption || process.cwd());
  const engine = join(project, ".agent-core", "bin", "speckit.mjs");
  if (!existsSync(engine)) {
    console.error("Spec Kit integration is missing. Run Web Kit update separately, then retry speckit.");
    return 1;
  }
  return runNode(engine, [...(forwarded.length ? forwarded : ["status"]), "--project", project], { cwd: project });
}

const args = process.argv.slice(2);
if (args[0] === "pr" || args[0] === "open-pr") {
  try {
    process.exit(runPrOpen(args.slice(1)));
  } catch (error) {
    console.error("[Web Kit] " + error.message);
    process.exit(2);
  }
}
if (args[0] === "speckit") {
  try {
    process.exit(runSpecKit(args.slice(1)));
  } catch (error) {
    console.error("[Web Kit] " + error.message);
    process.exit(2);
  }
}
if (args[0] === "review" || args[0] === "changes-review") {
  const reviewArgs = args.slice(1);
  const projectIndex = reviewArgs.findIndex(arg => arg === "--project" || arg.startsWith("--project="));
  const requestedProject = projectIndex === -1 ? process.cwd()
    : reviewArgs[projectIndex].includes("=") ? reviewArgs[projectIndex].slice("--project=".length)
      : reviewArgs[projectIndex + 1];
  if (projectIndex !== -1 && (!requestedProject || requestedProject.startsWith("--"))) {
    console.error("[Web Kit] --project requires a value.");
    process.exit(2);
  }
  // The engine runs with cwd=project. Forward the absolute path so a relative
  // --project cannot accidentally be resolved a second time inside that cwd.
  const project = resolve(requestedProject || process.cwd());
  if (projectIndex !== -1) {
    if (reviewArgs[projectIndex].includes("=")) reviewArgs[projectIndex] = `--project=${project}`;
    else if (reviewArgs[projectIndex + 1]) reviewArgs[projectIndex + 1] = project;
  }
  const engine = join(project, ".agent-core", "bin", "changes-review.mjs");
  if (!existsSync(engine)) {
    console.error("Simple Changes Review is missing. Run Web Kit update before reviewing.");
    process.exit(1);
  }
  process.exit(runNode(engine, reviewArgs, { cwd: project }));
}
if (args[0] === "code-review") {
  try {
    process.exit(runCodeReview(args.slice(1)));
  } catch (error) {
    console.error(`[Web Kit] ${error.message}`);
    process.exit(2);
  }
}

if (args[0] === "security-review") {
  try {
    process.exit(runSecurityReview(args.slice(1)));
  } catch (error) {
    console.error(`[Web Kit] ${error.message}`);
    process.exit(2);
  }
}

if (args[0] === "progress" || args[0] === "status") {
  try {
    process.exit(runWorkProgress(args.slice(1), args[0]));
  } catch (error) {
    console.error(`[Web Kit] ${error.message}`);
    process.exit(2);
  }
}

const status = runNode(legacyCli, args);
if ((args.includes("--help") || args.includes("-h") || args[0] === "help") && status === 0) {
  console.log("Explicit PR creation:\n  npx @ihgen/web-kit pr\n  npx @ihgen/web-kit pr --source <checkout>\n  npx @ihgen/web-kit open-pr --draft\n  Opens the requested snapshot without Web Kit review or readiness gates; existing findings and task status are retained.\n");
  console.log("Strict, scoped changes review:\n  npx @ihgen/web-kit review\n  npx @ihgen/web-kit review @autofix\n  npx @ihgen/web-kit review @autofix --no-pr\n  npx @ihgen/web-kit review --auto-fix=true\n  Fresh read-only security/quality review; optional fresh fix-and-re-review with a gated PR or local-only fixes.\n");
  console.log("PR-readiness review:\n  npx @ihgen/web-kit code-review --task-id <id>\n  Runs the installed reviewer without installing/updating the project.\n");
  console.log("Security review:\n  npx @ihgen/web-kit security-review\n  Inside AI providers: run security-review\n");
  console.log("Work progress:\n  npx @ihgen/web-kit status\n  npx @ihgen/web-kit status --task-id <id>\n  npx @ihgen/web-kit progress show --task-id <id>\n  npx @ihgen/web-kit progress help\n");
}
process.exit(status);
