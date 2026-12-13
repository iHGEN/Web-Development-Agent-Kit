#!/usr/bin/env node
// Offline GitHub client for the direct PR route. All writes stay in test fixtures.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const subcommand = `${args[0]} ${args[1]}`;
const mode = process.env.WEB_KIT_PR_TEST_MODE || "success";
const logPath = process.env.WEB_KIT_PR_TEST_LOG;
const option = name => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
};
const valueFrom = (record, name) => {
  const index = record.args.indexOf(name);
  return index === -1 ? null : record.args[index + 1];
};
function remoteHead(branch) {
  const result = spawnSync("git", ["--git-dir", process.env.WEB_KIT_PR_TEST_REMOTE, "rev-parse", `refs/heads/${branch}`],
    { env: process.env, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`Mock PR head does not exist in its local remote: ${branch}`);
  return result.stdout.trim();
}
function prRecord({ branch, base, url, fork = false, oid, state = "OPEN" }) {
  return { url, headRefName: branch, baseRefName: base, headRefOid: oid || remoteHead(branch),
    headRepository: { name: "project" }, headRepositoryOwner: { login: fork ? "other-owner" : "example" },
    isCrossRepository: fork, state };
}
const entry = { args, cwd: process.cwd() };
if (subcommand === "pr create") {
  const bodyFile = option("--body-file");
  if (!bodyFile || !path.isAbsolute(bodyFile)) {
    console.error("Mock PR client requires an absolute --body-file.");
    process.exit(21);
  }
  entry.body = fs.readFileSync(bodyFile, "utf8");
}
if (logPath) fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);

// Deterministic source races occur during an actual external command, without sleeps.
const actionPath = process.env.WEB_KIT_PR_TEST_ACTION;
if (actionPath && fs.existsSync(actionPath)) {
  const action = JSON.parse(fs.readFileSync(actionPath, "utf8"));
  if (action.at === subcommand) {
    const fixtureRoot = path.resolve(process.env.WEB_KIT_PR_TEST_ROOT || "");
    const target = path.resolve(action.file);
    if (!fixtureRoot || !target.startsWith(fixtureRoot + path.sep)) {
      console.error("Mock mutation must target its disposable fixture.");
      process.exit(22);
    }
    if (action.kind === "replace") {
      const replacement = `${target}.pr-test-replacement`;
      fs.writeFileSync(replacement, Buffer.from(action.base64, "base64"));
      fs.renameSync(replacement, target);
    } else if (action.kind === "write") {
      fs.writeFileSync(target, Buffer.from(action.base64, "base64"));
    } else if (action.kind === "symlink") {
      fs.unlinkSync(target);
      fs.symlinkSync(action.target, target);
    } else {
      throw new Error(`Unknown test mutation kind: ${action.kind}`);
    }
    fs.unlinkSync(actionPath);
  }
}

if (subcommand === "repo view") {
  if (mode === "repo-failure") {
    console.error("MOCK_REPOSITORY_TRANSPORT_FAILURE: GitHub is unavailable.");
    process.exit(17);
  }
  console.log(JSON.stringify({ nameWithOwner: "example/project", url: "https://github.com/example/project",
    defaultBranchRef: { name: "main" } }));
} else if (subcommand === "pr list") {
  if (mode === "list-failure") {
    console.error("MOCK_PR_LOOKUP_TRANSPORT_FAILURE: cannot list pull requests.");
    process.exit(18);
  }
  const branch = option("--head"), base = option("--base");
  const existing = ["existing", "closed-view"].includes(mode);
  const fork = mode === "fork-existing";
  console.log(JSON.stringify(existing || fork ? [prRecord({ branch, base,
    url: `https://github.com/example/project/pull/${fork ? 987 : 321}`, fork,
    // A fork head need not exist in origin; its identity must disqualify it first.
    oid: fork ? "a".repeat(40) : undefined })] : []));
} else if (subcommand === "pr create") {
  if (mode === "create-failure") {
    console.error("MOCK_PR_CREATE_TRANSPORT_FAILURE: GitHub rejected the request.");
    process.exit(19);
  }
  console.log(mode === "wrong-url" ? "https://github.com/unrelated/project/pull/123"
    : "https://github.com/example/project/pull/123");
} else if (subcommand === "pr view") {
  if (mode === "view-failure") {
    console.error("MOCK_PR_VIEW_TRANSPORT_FAILURE: cannot verify the created pull request.");
    process.exit(23);
  }
  const records = fs.readFileSync(logPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const request = records.reverse().find(record => record.args[0] === "pr" && ["create", "list"].includes(record.args[1]));
  if (!request) throw new Error("Mock PR view requires a preceding list or create call.");
  console.log(JSON.stringify(prRecord({ branch: valueFrom(request, "--head"), base: valueFrom(request, "--base"),
    url: args[2], fork: mode === "fork-view", oid: mode === "wrong-head-view" ? remoteHead("main") : undefined,
    state: mode === "closed-view" ? "CLOSED" : "OPEN" })));
} else {
  console.error(`Unexpected mock GitHub operation: ${subcommand}`);
  process.exit(20);
}
