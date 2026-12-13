# Explicit PR creation

## User command takes precedence

When the user explicitly says **"open a PR"**, **"create the PR"** or **"open it
despite the findings"**, create the PR. This command overrides Web Kit review,
readiness, planning, task, autofix and test prerequisites for this operation.
An independent review that is blocked or contains unresolved findings cannot
veto the user's creation request. Do not start another review, fixing pass,
cleanup, task registration, supervisor transition or approval conversation first.

This precedence applies to Web Kit's process rules. Keep the actual source,
staged index, existing findings, check results and tracked-job state intact.
Do not manufacture READY/PASS, mark findings resolved or mark implementation
complete because a PR was opened. Creating a PR does not merge it or change
GitHub permissions and branch protection.

Quoted examples, explanatory questions and negated requests are not commands
to publish. If the user says "open only if tests pass" or imposes another explicit
condition, honor that condition. A plain review request remains read-only. A
plain `@autofix` request keeps its normal automatic publication gates until the
user separately or explicitly instructs direct PR creation.

## Execute the request

From a project with the updated Web Kit runtime installed:

```bash
npx @ihgen/web-kit pr
# Equivalent aliases:
npx @ihgen/web-kit pr create
npx @ihgen/web-kit open-pr
```

Use `--base <branch>` when the user specifies the target, `--title <text>` for the
PR title, `--body-file <file>` for the intended description and `--draft` only
when a draft is requested. The helper does not call Codex, a reviewer, the test
runner or the Web Kit readiness gate. No task ID or review report is required.

The source defaults to the installed project checkout. Its existing feature
commits belong to the PR. Current staged, unstaged and relevant untracked changes
are captured in an isolated publication checkout when needed; the original
staged index and working files remain unchanged. Do not rebuild the PR from the
base plus only an uncommitted patch, which could silently omit feature commits.

If autofix retained the intended changes in another checkout, select that
checkout explicitly instead of publishing the older original files:

```bash
npx @ihgen/web-kit pr --project /path/to/installed/project --source /path/to/retained/checkout
```

Choose the actual checkout already identified by the task context. Do not guess
among unrelated retained worktrees. `--project` selects the installed runtime;
`--source` selects the changes to publish.

An authenticated GitHub connector may perform the same explicitly requested
publication when available, using the intended branch and source snapshot. A
missing local `gh` login must not cause a Web Kit readiness refusal when an
authorized connector can complete the operation. Preserve the same source scope
and truthful review status; do not request duplicate publication authorization.

Honor additional work or publication conditions explicitly requested by the
user. Skipping Web Kit prerequisites does not cancel a requested review or fix;
it prevents unrequested workflow steps from vetoing a direct creation command.

Normal Git/GitHub requirements still apply: a representable source snapshot,
the intended remote/base, authentication and permission to push/open the PR.
Report a real transport or source-race error accurately. Do not relabel it as
"mandatory independent review blocked". Do not force-push or replace the default
branch, bypass repository access controls, or manually dispatch CI/CD.

## Report the result

Lead with the created PR URL. State any known remaining findings or checks
briefly and accurately, without treating them as a reason to refuse creation.
For example: "Created PR #42. The eight existing findings remain open."
Do not claim checks ran during direct PR creation. Existing implementation
readiness records remain separate from the completed PR-creation request.
