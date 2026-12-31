# Web Development Agent Kit

A vendor-neutral multi-agent engineering kit for web projects with implementation-first routing, **adaptive task efficiency and focused Git operations**, evidence-based job/project progress, transparent fresh-context rollover, proportional planning/validation, security/testing gates, question-aware Graphify-assisted navigation, and routed DevOps agents.

## Runtime requirement

Web Kit requires only:

```text
Node.js
npm
```

Web Kit itself does **not** require Python, pip, or pipx.

Graphify is optional. Graphify uses Python internally, but when you opt into Graphify, Web Kit can bootstrap `uv` and let `uv` manage Graphify's Python runtime. The user does not need to manually install Python for Web Kit.

If Graphify or uv cannot be installed, Web Kit continues normally in standard routed-context mode.

Spec Kit is an optional planning provider for LARGE/high-risk features. Its
explicit setup uses `uv` and Python 3.11+; ordinary Web Kit commands do not require
them. See [Spec Kit integration](docs/SPEC_KIT.md).

## Quick start

Install/update Web Kit in the project:

```bash
npx @ihgen/web-kit
```

The bare command is smart and idempotent:

```text
Web Kit missing                 -> install
Installed version < CLI version -> update
Installed version = CLI version -> doctor
Installed version > CLI version -> no downgrade; doctor
```

Explicit maintenance/status commands:

```bash
npx @ihgen/web-kit install
npx @ihgen/web-kit update
npx @ihgen/web-kit doctor
npx @ihgen/web-kit scan
npx @ihgen/web-kit graphify
npx @ihgen/web-kit speckit setup --integration codex
npx @ihgen/web-kit speckit status --json
npx @ihgen/web-kit status
npx @ihgen/web-kit status --task-id TASK-042
npx @ihgen/web-kit progress help
npx @ihgen/web-kit review
npx @ihgen/web-kit review --auto-fix=true
npx @ihgen/web-kit review @autofix
npx @ihgen/web-kit review @autofix --no-pr
npx @ihgen/web-kit code-review --task-id TASK-042
npx @ihgen/web-kit security-review
```

Inside a capable AI provider, the security review can also be invoked as:

```text
run security-review
run security-review deep
run security-review base main
```

## Optional Spec Kit planning

Enable GitHub Spec Kit for a project with `npx @ihgen/web-kit speckit setup`.
The provider pins an upstream release and applies the bundled Web Kit preset.
It generates one canonical `specs/<feature>/spec.md`, `plan.md`, `tasks.md` and
requirement/task manifest through the selected agent's planning skills. The
existing Spec Validator and Plan Validator review those same artifacts, and
Web Kit continues implementation, executed checks, independent code review and
PR routing. SMALL and ordinary MEDIUM tasks retain their existing paths.

```bash
npx @ihgen/web-kit speckit context --task-id TASK-042 --feature specs/042-campaign-games --json
npx @ihgen/web-kit speckit attach --task-id TASK-042 --feature specs/042-campaign-games
```

Setup checks generated files in a separate directory before copying them into
the project, preserves user instructions and existing constitutions, and reports
collisions. Status is read-only. Explicit PR creation remains independent of
Spec Kit checklists or readiness, and Dot remains the configured CI/CD executor.
See [setup, artifact handoff and maintenance](docs/SPEC_KIT.md).

## Adaptive agent efficiency

Web Kit includes a **provider-neutral Efficiency Policy** at `.agent-core/rules/efficiency-policy.md`. It is enforced by the existing Captain, Context Router, and workers — **no new always-on agent**.

- Classify tasks once; SMALL runs directly, MEDIUM uses a brief plan, and LARGE/high-risk retains independent required approvals.
- Reuse verified task-local evidence, invoke only relevant specialists, and run targeted checks before expanding to wider test suites.
- For rebase, cherry-pick, or merge-conflict resolution, inspect the current Git operation and unresolved hunks; resolve, continue, and verify. Preserve user changes, and never rewrite/discard Git history without approval.
- If the **same logical action** twice reports no progress, change strategy or report the blocker; advancing to another Git conflict is progress, not a stall.
- Stop when the original request and required validation gates are satisfied.

The work-progress CLI supports optional action tracking; existing calls without the new flags remain valid:

```bash
node .agent-core/bin/work-progress.mjs cycle --task-id TASK-042 --kind implementation --action-key git.rebase:active-conflict --outcome no-progress
node .agent-core/bin/work-progress.mjs cycle --task-id TASK-042 --kind implementation --action-key git.rebase:active-conflict --outcome progress --evidence "Conflict resolved and rebase advanced"
```

Optional measured telemetry: `--tool-calls N`, `--elapsed-ms N`, `--input-tokens N`, `--output-tokens N`. Never estimate these fields; values are reported only if supplied by the runtime/provider. The existing `npx @ihgen/web-kit status` reports aggregate task efficiency, including repeated-action alerts. This is policy and optional tracking, **not an automatic provider-effort switch or a hard time/token budget**.

## Implementation-first workflow

Web Kit routes by required expertise, not by ceremony. Planning exists to unlock implementation; it is not the default deliverable.

```text
Right Agent
    ↓
Minimum Sufficient Context
    ↓
Implement
    ↓
Verify
    ↓
Track Real Progress
    ↓
Continue
```

Classification changes the workflow:

```text
SMALL
  targeted discovery -> scoped implementation -> local check -> review -> validate -> done

MEDIUM
  targeted discovery -> 3-6 execution bullets -> scoped implementation -> test/review -> validate -> done

LARGE / HIGH-RISK
  discovery/design -> formal plan -> independent plan validation
  -> implementation -> specialist/final gates
```

For tracked implementation work outside the standalone changes-review route, any feature that will become a pull request uses the **existing independent Code Review** in a fresh read-only provider process to challenge the implementation against the original requirements. It examines the full final diff, relevant failure cases, affected integrations and test evidence. Fix verified findings and re-review affected behavior before `READY TO OPEN PR`. Current unchanged evidence is reused; this adds no duplicate review stage. It applies to SMALL, MEDIUM and LARGE tracked tasks and remains separate from later human PR review and CI/CD. The standalone autofix wrapper owns its own review, verification and publication flow, described below.

After initial discovery, two consecutive planning/routing/prose-only cycles without concrete implementation/verification evidence trigger the anti-slop guard. Plan-required work keeps its required approval gate; plan-free/approved work is pushed back to implementation.

Normal implementation work targets roughly:

```text
implementation + verification: 80-90%
planning + routing + summaries: 10-20%
```

This is a diagnostic target; required safety work is never skipped just to improve the ratio.

## Open a PR when you request it

An explicit **"open a PR"** or **"create the PR"** instruction takes precedence over Web Kit's workflow gates. It creates the PR without requiring another independent review, passing readiness report, fixing pass, test run, planning step or task registration. Unresolved findings remain open; their presence does not veto the user's request.

```bash
npx @ihgen/web-kit pr
# Equivalent:
npx @ihgen/web-kit open-pr
# Optional target/title/description:
npx @ihgen/web-kit pr --base main --title "Add requested feature" --body-file ./pr-description.md
```

The helper publishes the selected branch's existing commits and current nonignored changes. Dirty changes are committed in a separate checkout, preserving the original working files and staged index. It does not call Codex or require review/task state. PR creation reports the actual state without declaring the code approved, resolving findings or marking a tracked implementation task complete. A draft is used only when requested through `--draft`.

If an earlier autofix retained the intended fixes in a separate checkout, select those actual files instead of the pre-fix original:

```bash
npx @ihgen/web-kit pr --project /path/to/installed/project --source /path/to/retained/checkout
```

Normal Git/GitHub authentication, the requested repository/branch, source preservation and remote permissions still apply. The helper never force-pushes or replaces the default branch. Review and readiness remain available assessments; an explicit creation request skips their Web Kit prerequisites. A conditional request such as "open only if checks pass" keeps that condition. Quoted examples, questions and negated instructions do not authorize publication.

Update existing projects to install both the command and the managed routing instructions:

```bash
npx @ihgen/web-kit@1.8.0 update
```

## Pre-PR professional review and unrelated-change protection

At the beginning of tracked PR-bound implementation work outside the standalone changes-review route, mark the existing job once so completion requires a current scope check and independently reviewed diff:

```bash
node .agent-core/bin/work-progress.mjs start \
  --task-id TASK-042 --classification SMALL --title "Implement REQ-001" --pr-bound
node .agent-core/bin/work-progress.mjs requirement-add \
  --task-id TASK-042 --id REQ-001 --description "Enable the feature" \
  --acceptance "The requested behavior works and the affected existing consumer remains compatible"
node .agent-core/bin/work-progress.mjs check-require --task-id TASK-042 --script test
```

New jobs on detected Git feature branches default to PR-bound. Use `--local-only` or `--review-only` for explicitly local/read-only tasks; elsewhere, pass `--pr-bound` when a PR is intended. The acceptance checklist and declared checks are required for PR-bound work of every size. SMALL still needs no formal spec or Plan Validator. Choose checks that exercise the changed behavior, not an arbitrary available script.

Before editing on a Git feature branch, the Captain names the exact permitted files and captures existing user changes:

```bash
node .agent-core/rules/scope-guard.mjs start \
  --task-id TASK-042 --base main --intent "Implement REQ-001" \
  --allow src/feature.js --allow tests/feature.test.js
```

Use the actual target branch (`main` is only an example). The guard accepts exact paths, not broad globs; it does not stash, stage, reset, revert or modify code. If a real dependency requires another file, add it **before** editing and record evidence:

```bash
node .agent-core/rules/scope-guard.mjs extend \
  --task-id TASK-042 --allow src/shared/contract.js \
  --reason "Required by REQ-001" --evidence "Affected consumer and test"
node .agent-core/rules/scope-guard.mjs check --task-id TASK-042
```

If the task explicitly authorizes fixes to a file that was already untracked when the scope began, record that existing permission separately from the allowed path:

```bash
node .agent-core/rules/scope-guard.mjs authorize \
  --task-id TASK-042 --allow src/feature.js \
  --reason "The requested fix modifies this existing untracked file" \
  --evidence "Original task explicitly authorizes editing src/feature.js"
```

Run `authorize` once for each authorized file. The command records an auditable scope extension and preserves the original baseline; it does not require asking again for permission already supplied by the user. It permits regular-file content edits and content-equivalent staging/commits, while rejecting deletion, unsafe links, mode changes and divergent staged/worktree contents. Other pre-existing edits remain protected. Legacy snapshots without file-type evidence cannot acquire this authorization; do not recreate a baseline after edits to hide that gap. A new authorization invalidates an earlier independent review even when source bytes are unchanged.

Review snapshots also record each changed path's committed version and Git-normalized working content, mode or deletion. A changed committed version cannot hide behind restored working files, including when a commit reverts a file to its base version. Normal equivalent staging and partial commits retain approval. Replacing a committed PR change that was recorded as different from the reviewed working version changes the digest and requires a fresh review. Older review artifacts without this publication evidence require a new review.

Nested installations are supported. Use the same project directory for progress, scope and review commands, such as `--project apps/web` when invoking them from the Git root. Scope `--allow` paths and review report source paths are always relative to that Git root: `apps/web/src/feature.js` or `packages/shared/contract.js`. Task state stays under `apps/web/.agent-core/state/`, checks run in `apps/web`, and scope/review evidence covers changes throughout the repository, including shared packages and unrelated user edits.

Check scope after each coherent change/fix and before handoff, commit, push or PR creation. Unapproved paths, unauthorized alterations to pre-existing changes or missing Git evidence block progress; the guard never fixes them destructively. Independent review still inspects **hunks within allowed files** for accidental unrelated work. A scope snapshot additionally makes the existing `DONE` command fail on scope violations.

After implementation, execute the required checks and link the acceptance evidence:

```bash
node .agent-core/bin/work-progress.mjs check-run --task-id TASK-042 --script test
node .agent-core/bin/work-progress.mjs requirement-verify \
  --task-id TASK-042 --id REQ-001 --result PASS --check-script test \
  --evidence "Normal behavior, relevant failure cases and existing consumer tests passed"
node .agent-core/bin/code-review.mjs --task-id TASK-042 --provider codex
# Equivalent public command:
npx @ihgen/web-kit code-review --task-id TASK-042 --provider codex
```

`code-review` is the **strict PR-readiness command**. It uses the installed runtime without installing or updating the project during review. Update Web Kit separately before beginning a task. It requires an existing PR-bound job, its pre-change scope snapshot, registered acceptance criteria and declared checks. The supported independent-review adapter is Codex; the default `--provider auto` selects Codex. The configured model and reasoning settings are preserved. `--timeout <seconds>` bounds the complete provider preflight and review, and `--json` prints its result.

### Review changes without preparing a PR

Ask **"review these changes"** from an installed Web Kit project, or run `npx @ihgen/web-kit review` in its terminal. That's it:

1. Web Kit starts a **new, independent, ephemeral Codex CLI session** with a read-only sandbox.
2. The reviewer aggressively checks your **current** staged, unstaged and relevant untracked changes for security vulnerabilities, bugs, architecture problems, regressions, edge cases, performance risks and test gaps. It may inspect directly affected callers, but does not report unrelated code as findings.
3. You receive its P0–P3 findings, evidence, remedies, coverage gaps and six category scores (0–5) directly.

No review task IDs, handoff folders, `request.json`, `ready.json`, stored `report.md`, or supervisor replacement are involved. Each independent Codex session has a 10-minute default timeout (adjustable with `--timeout SECONDS`). Your existing builder context is not passed to the reviewer, and source/Git state remain unchanged. The reviewer reports findings and coverage gaps, but does not run project tests or certify PR readiness. The installed local CLI and permission to launch it are required; failures are shown directly, not converted into a fabricated report.

For a specific selection, use `node .agent-core/bin/changes-review.mjs --request 'review these files' --selection 'src/a.js and src/b.js'`. The separate strict `code-review --task-id ...` PR-readiness gate remains unchanged.

If you explicitly want the tool to **fix verified findings and open a PR when genuinely ready**, say "review my changes auto fix true", or run:

```bash
npx @ihgen/web-kit review --auto-fix=true
```

The tag **`@autofix`** is an equivalent shortcut. In the **same Codex CLI chat**, type `review these changes` for an independent review, or `review these changes @autofix` to review, launch a fresh separate fixing session, run tests, re-review, and open a PR if ready. Your existing conversation remains in place; the reviewer/fixer processes get fresh context. You can also run `npx @ihgen/web-kit review @autofix` directly in a terminal. This is a chat shortcut, not an npm/Git release tag.

An exact one-line shortcut forwarded as `--request 'review these changes @autofix'` also enables autofix if the caller omitted the separate CLI flag. Direct `review`/`check changes` instructions accept `@autofix`, `#autofix`, `auto fix true`, or `--auto-fix` in bare, `=true`, or spaced `true` form, with an optional `--no-pr` in the same boolean forms. Arbitrary prose, quoted examples, negations and multiline text never infer fix or publication authority. An explicit CLI `--auto-fix=false` or exact forwarded command such as `review these changes --auto-fix=false` keeps autofix disabled; the forwarded read-only command wins even if the caller adds a conflicting true flag. Direct `--auto-fix false` and `auto fix false` forms have the same protection. A direct request's `--no-pr` is preserved even when the caller supplies `--auto-fix=true`; a conflicting CLI `--no-pr=false` stops autofix before it starts.

The standalone wrapper owns this entire flow. Do not register a task, launch the separate strict `code-review` runner, or add another readiness gate after the wrapper finishes. Assigned workers perform their phase without launching the workflow again. Explicit autofix authorizes its normal gated commit, push and PR creation; `--no-pr` keeps the result local. Existing tracked implementation jobs remain unchanged and cannot be completed using the shortcut's report.

To **fix locally without opening a PR**, say `review these changes @autofix --no-pr`, or run `npx @ihgen/web-kit review @autofix --no-pr`. Verified fixes are applied to the original working files only after a clean fresh verification and re-review; the original staged index stays untouched. This mode needs no GitHub CLI, remote, commit, push, or PR.

That starts a second fresh Codex session to fix only the current changes in an isolated temporary Git worktree, then stages the exact candidate Git tree and runs actual tests/checks **in a separate clean checkout of that tree**. Git-ignored files from the fixer are not copied; necessary generated artifacts must be reproduced during verification. Every validation command must explicitly enter this clean checkout in the same fail-fast shell invocation (`cd "<absolute-candidate-checkout>" && <test-or-check>`); commands with an unverified working directory cannot certify tests because Codex's command events do not reliably report cwd. For workspace tests, the verifier uses explicit package-manager workspace selectors from that root. It rejects masked or non-executing test commands (including `--help`, zero-pass and all-skipped runs), contradictory runner summaries and masked validation chains, requires runner-specific positive test counts, distinguishes harmless standalone `rg` no-match exits from actual validation failures, and detects changes to the verified source snapshot. Test evidence with inline environment assignments or opaque `env` wrappers is rejected because it may run a different script than the validated one; npm workspace-selecting or custom-script-shell `.npmrc` settings similarly block automatic publication until independently resolved. Native Bun test-runner pass/fail summaries are recognized, and `bun test` does not require a package script (unlike `bun run test`). New test files must be named after an original changed module; unrelated test edits are blocked. Codex's shell environment policy prevents provider API keys from reaching model-operated project commands, and the publication gate checks for provider-key patterns and uninspectable binaries. A fresh adversarial re-review of the same clean candidate follows. The candidate tree SHA must match the final committed tree. It retries up to three passes when needed. Git/GitHub CLI commands have a default 120-second timeout, configurable through `WEB_KIT_REVIEW_COMMAND_TIMEOUT_SECONDS=1..3600` (seconds); a timeout or abnormal termination blocks publication and preserves the isolated worktree. With the default PR mode, it commits, pushes and opens a GitHub PR **only** if required executed checks passed and the final independent review has no known blocking findings. Otherwise it stops, reports why, and retains the isolated worktree for recovery. The original index and working tree are never replaced **in PR mode**. PR creation requires the local `gh` CLI authenticated; no GitHub Actions workflow is manually dispatched. The previous strict `code-review` gate remains separate.

The auto-PR publication gate accepts positive test evidence only from supported runner invocations or package-manager test scripts whose complete lifecycle has been checked **and contains at least one directly verified test runner**. An npm test alias that only invokes audit/lint/build scripts is supplementary verification, never proof that tests passed, even if it prints TAP/Jest-like counters. A standalone `node tests/file.mjs`, `make test`, Gradle task, or unverified browser-test wrapper is likewise insufficient. For Node's native `--test` runner, explicitly select its built-in TAP reporter (`--test-reporter=tap`). Node versions may default to the untrusted spec reporter. A custom reporter or the built-in `spec` reporter cannot certify PR readiness; `spec` forwards arbitrary test stdout verbatim. Node also counts an empty test file as one synthetic pass, so TAP evidence must contain at least one non-file registered test result. The publication gate normalizes underscore/hyphen flag aliases and accepts only a small set of non-executing Node test options; `--import`, `--require`/`-r`, executable loaders, output destinations and test-selection filters cannot certify passing tests because they could fabricate output or omit failures. Use a directly supported test runner such as `node --test`, Jest, Vitest, Playwright with its native human-readable summary, pytest, or Go's uncached test runner; custom wrappers need separate verification before publication. This conservative restriction does not prevent running those commands for development or manual CI/CD; it prevents them from being counted as automatic PR authorization.

The fresh re-review and any next fixing pass receive a bounded diagnostic block containing the verifier's assessment, failed or rejected check commands, their actual output excerpts, and the reasons the evidence gate rejected them. Recognizable credentials are redacted from this block and its command summary; omitted diagnostics are counted. The wrapper omits the diagnostic block from the PR body. The verifier prompt explicitly requests Node's TAP reporter and registered tests, so it can produce the evidence the gate accepts. Failed tests, unsupported evidence and missing positive test counts still block publication; later passes must address their actual cause and pass fresh verification.

### Strict PR-readiness isolation

The following restrictions apply to the `code-review` provider process. Codex uses a read-only command sandbox with automatic approvals, lifecycle hooks, legacy notifications, shell snapshots, apps, plugins and configured MCP servers disabled. Both `shell_snapshot` and `shell_snapshot_v2` are disabled for the review process; legacy snapshot initialization can execute outside the command sandbox. Before inference, the runner checks the effective feature values, configuration and managed requirements, including settings that can override ordinary command-line restrictions. Unsupported inspection, conflicting policy or incomplete configuration evidence blocks the run. The runner supplies a private complete diff and untracked-file inventory so the reviewer can inspect changes with the restricted tools.

Configured execution-rule files (`.rules`) require an additional verified OS sandbox because an `allow` rule can run a command outside Codex's own command sandbox. The runner preserves those files and their original configuration layers. On macOS, it automatically uses the system `/usr/bin/sandbox-exec` around the reviewer and repeats the effective-policy checks inside that boundary. Repository, review evidence and policy files remain read-only; a fresh private directory receives the reviewer's temporary database and logs. The review uses `--ephemeral`, and the real `HOME` and `CODEX_HOME` remain unchanged. A later policy change invalidates the review.

Codex also opens its existing `CODEX_HOME/installation_id` with write access during startup. The sandbox permits data access to that exact existing runtime identity file only, after checking its UUID, owner, mode, single link, and separation from repository, evidence and policy files. A bounded scan rejects repository symlink aliases, including ignored paths. Its contents and file identity are checked again before and after review; persistent changes invalidate the result. This is an explicit operational metadata exception: it permits overwrites, while creation, deletion, replacement, permission changes and other home-directory writes remain denied. Equality checks do not prevent an intermediate change followed by restoration. The runner does not repair an invalid identifier to make review pass.

If a stable read detects only an `installation_id` modification-time or change-time difference **during sandbox setup, before inference**, Web Kit discards that setup and retries it once automatically. Both attempts retain the first valid identifier's bytes, file identity, owner, permissions and link count, the original policy baseline, the selected Codex executable and the original review deadline. The retry recreates private scratch and the proxy, repeats the complete repository alias scan and native probe, and rechecks effective configuration. It does not ignore timestamps: changes still invalidate each attempt, and any integrity change after inference starts blocks the result. Content, identity, permission, link, policy or unsafe-read failures cannot trigger this retry. A successful artifact records `installation_setup_retries`; a persistent failure identifies changed field names without printing the identifier or configuration contents. For repeated metadata churn, stop concurrent Codex startup/update processes and retry with a single selected installation. Switching versions alone may leave the same shared `CODEX_HOME` in use.

Before allowing inference with rules, the native probe must demonstrate readable source/policy evidence, denied writable opens and file creation, denied symlink/hardlink escapes, inherited child restrictions, and blocked host TCP/Unix-socket access. It also verifies the nondestructive writable open required for the existing runtime identifier. The same sandbox profile is then used for the provider. Its only network destination is a bounded CONNECT broker. The broker restricts CONNECT authorities to `api.openai.com`, `chatgpt.com` and `auth.openai.com` on port 443, validates public destination IPs and pins the selected address. It tunnels opaque TLS; it does not authenticate the encrypted request's hostname or enforce read-only remote API behavior. Custom model gateways and existing upstream proxies are not supported by this backend; they return `VERIFICATION BLOCKED` rather than silently changing transport policy. The runner records the verified outer boundary and runtime metadata exception in the review artifact.

The filesystem restrictions are inherited by descendants. Process-group cleanup terminates ordinary remaining children, but this backend does not provide a separate PID namespace or guarantee termination of daemonized descendants. The probe and broker limits establish the stated boundary, not general virtual-machine isolation.

Linux and Windows reviews with `.rules` remain blocked until a native backend can enforce and verify that contract. Reviews without rule files keep the existing command sandbox; the macOS startup identity guard still applies. Remote execution environments and unsupported managed permission-profile modes remain blocked, and Windows still requires an explicit existing `CODEX_HOME` plus a verified supported Codex sandbox. Do not delete rules or supply a claimed verification flag to get past these checks. Configuration inspection starts no model session, although the provider may maintain its own local state/cache before outer isolation is established.

For ongoing validation, run `npm run test:review-isolation` from the Web Kit source checkout. It runs the acceptance-command checks and all three isolation suites: `review-sandbox-proxy-smoke.mjs`, `review-sandbox-smoke.mjs` and `review-rules-isolation-smoke.mjs`. This is portable regression coverage, not native acceptance. Actual Codex coverage includes `execpolicy check` classification and contained app-server initialization/configuration without model inference; missing required native execution or Codex remains explicitly unverified.

For complete acceptance, Dot or a macOS maintainer runs the following from a clean checkout of the reviewed Web Kit commit, with the real Codex CLI on `PATH`:

```bash
npm run verify:review-isolation -- \
  --project /absolute/path/to/affected-project \
  --task-id assigned-multiplayer-origins
```

First install that exact kit revision in the affected project and refresh its registered check evidence through the normal workflow. The acceptance command verifies the installed review runtime and instructions match the checkout; it does not install the kit, recreate task state, alter policies or execute the target project's tests. It requires the native suites with `WEB_KIT_REQUIRE_NATIVE_SANDBOX_TEST=1`, then runs the actual task review using the installed runner. A missing native case, real provider, matching runtime, fresh report or verified outer boundary prevents acceptance. A valid `NOT READY` task report remains `NOT READY`; it is not converted into a passing acceptance result.

The command records the tested revision, platform and runtime versions, suite outputs and actual review result in a newly created report directory whose location it prints. Attach that report and logs to the PR. Portable success does not close the native acceptance gap. These npm commands run under the configured CI/CD owner; they do not dispatch GitHub Actions.

`--provider claude` and `--provider gemini` are recognized but return `VERIFICATION BLOCKED` before launching either provider. Claude's per-run hook setting cannot suppress managed hooks, and its documented CLI does not provide a pre-inference effective-policy check. Gemini's read-only headless mode cannot preserve configured user policies safely. Use Codex for this review step until those restrictions can be enforced; other Web Kit workflows remain provider-neutral.

The existing reviewer actively searches for credible bugs, without a finding quota. Its structured report records examined files, requirement cases, boundary checks, demonstrated P0–P3 findings and verification gaps. The runner saves the actual invocation and report under `.agent-core/state/code-reviews/` and imports it through `work-progress.mjs quality-review --report`. A free-text reviewer name and PASS claim no longer approve PR-bound work.

The gate requires all declared checks and acceptance criteria to pass, supported review coverage, and evidence matching the final diff. Code, doc, staged, untracked or relevant requirement/evidence changes invalidate the affected approval. The current spec path, contents, approval and material plan state are also bound to the review, including specs ignored by Git. Changing or revoking that approval supersedes an in-progress review; reapproval cannot revive its old result. The reviewer must read the full registered spec and address previous findings on re-review. Missing providers, incomplete/malformed reports, timeouts or essential verification gaps are `VERIFICATION BLOCKED`; confirmed blockers are `NOT READY`. The command exits `0` only for `READY TO OPEN PR`, `4` for non-ready/blocked outcomes and `2` for invalid invocation. An optional quality score never overrides a blocker.

For a non-npm project, register and execute a named command with separate arguments:

```bash
node .agent-core/bin/work-progress.mjs check-require \
  --task-id TASK-042 --id regression --command node --arg tests/regression.mjs
node .agent-core/bin/work-progress.mjs check-run --task-id TASK-042 --check regression
```

External check arguments are passed literally. On Windows, recognized standard npm Node `.cmd` shims launch their actual JavaScript entry point without a shell. Custom `.bat` files and unsupported `.cmd` wrappers stop before launch with setup instructions: register the real Node entry point or an explicit interpreter and its documented arguments. Existing npm `--script` checks retain their normal execution path.

Link that result using `requirement-verify --check-script regression`. Manual acceptance evidence can document non-automatable behavior, but cannot replace an unexecuted required check. The reviewer must judge whether the checks actually cover the behavior; structural validation and provenance do not prove model conclusions correct or make local records tamper-proof.

See `.agent-core/rules/pre-pr-review.md` and `.agent-core/agents/code-reviewer.md`. The review is not a claim that later reviewers will find no issues. CI/CD remains with the project's authorized owner; this feature does not dispatch GitHub Actions.

## Requirements, engineering quality and efficiency reports

For new LARGE/high-risk jobs, Web Kit now adds a Spec Writer and independent Spec Validator ahead of the existing Plan Validator. SMALL keeps its direct-implementation path; MEDIUM normally stays at one short plan.

A formal PR-bound task additionally uses these Node-only commands from inside an installed project:

```bash
node .agent-core/bin/work-progress.mjs spec-set --task-id TASK-042 --file .agent-core/plans/TASK-042/spec.md
node .agent-core/bin/work-progress.mjs requirement-add --task-id TASK-042 --id REQ-001 --description "Booking approval" --acceptance "Owner decision is persisted and customer is notified"
node .agent-core/bin/work-progress.mjs spec-validate --task-id TASK-042 --result APPROVED --validator spec-validator --evidence "REQ-001 matches original intent"
node .agent-core/bin/work-progress.mjs plan-validate --task-id TASK-042 --result APPROVED --validator plan-validator --evidence "Dependencies and checks verified"
node .agent-core/bin/work-progress.mjs check-require --task-id TASK-042 --script test
# After implementation: execute the real project script, then link passing evidence
node .agent-core/bin/work-progress.mjs check-run --task-id TASK-042 --script test
node .agent-core/bin/work-progress.mjs requirement-verify --task-id TASK-042 --id REQ-001 --result PASS --check-script test --evidence "Targeted acceptance test passed"
node .agent-core/bin/code-review.mjs --task-id TASK-042
node .agent-core/bin/work-progress.mjs report --task-id TASK-042
node .agent-core/bin/work-progress.mjs audit --task-id TASK-042
```

Formal DONE requires a current independently approved spec, verified requirements, successful executed checks, current source evidence, independent code review and final validation. PR-bound tasks use the fresh reviewer and report contract above; formal non-PR tasks retain explicit review attestation. Stale code or spec changes block completion until reverified. Manual acceptance evidence for behavior not automatable by scripts must be recorded explicitly.

The report exposes three independent dimensions: requirements fidelity, engineering quality and execution efficiency. Actual check exit status and elapsed time are captured by the runtime; token/tool/time measurements reported from AI providers are optional and never fabricated. Benchmark comparisons reject incomplete or unmeasured jobs.

See `.agent-core/rules/requirements-quality.md` for the formal contract, capabilities and limitations.

## Proof of done: an agent cannot approve its own work

Agents sometimes report work they did not finish. Every new task now records a starting snapshot, and `DONE` is refused until the project itself shows the work:

| Check | Who decides |
|---|---|
| Files really changed since the task started | Measured from the whole Git repository, including shared packages outside the app and files inside Git submodules (or file contents without Git) |
| Tests pass on the current code | Executed by Web Kit |
| Each requirement, and the whole original request, is really implemented and connected | A separate read-only AI session |
| The validator's evidence is real | Web Kit checks that every quoted line exists and that the change itself is quoted |

```bash
node .agent-core/bin/work-progress.mjs start --task-id TASK-050 --classification MEDIUM --local-only \
  --title "Login page" --request "Add a login page with email and password"
node .agent-core/bin/work-progress.mjs check-run --task-id TASK-050 --script test
node .agent-core/bin/work-progress.mjs validate-work --task-id TASK-050
```

`validate-work` prefers the assistant that is not running the command: Codex checks Claude's work, and Claude checks work started elsewhere. It needs a signed-in Codex or Claude Code (2.1.248 or later). Small single-agent tasks with a passing check do not need it, and PR-bound tasks keep using `code-review.mjs`. An administrator's managed Claude hooks still run in the validator session. To separate one agent's uncommitted work from the next, Web Kit keeps bounded text copies of files that were already modified in `.agent-core/state/snapshots`. Git ignores that folder, and files that usually hold secrets, such as `.env` and private keys, are left out of these copies and of the text sent to the validator. The read-only session can still open files in the repository. These records are evidence, not a security boundary: someone who can edit `.agent-core/state` can alter them.

**Between agents.** An agent cannot pass on work it never did. The next agent is blocked until the step is verified or openly marked unfinished:

```bash
node .agent-core/bin/work-progress.mjs handoff --task-id TASK-050 --from backend-developer --to frontend-developer \
  --step "POST /api/login checks the password" --file src/api/login.ts
node .agent-core/bin/work-progress.mjs handoff --task-id TASK-050 --from backend-developer --to frontend-developer \
  --unfinished "Password reset is not built yet"
```

`handoff` checks one step (Handoff Validator) and `validate-work` checks the finished task (Final Integration Validator). This applies to agents recorded in the task with `--agent`; Web Kit cannot see an agent switch that is never recorded.

Optional for Claude Code: when Claude says a tracked task is finished but it is not proven, send it back once with the missing items.

```bash
node .agent-core/bin/stop-gate.mjs --install     # adds one Stop hook to .claude/settings.json
node .agent-core/bin/stop-gate.mjs --uninstall
```

Tasks created before this version keep their earlier rules.

## Job progress and project/application status

Web Kit tracks the current AI task separately from the whole application/project.

```text
Job Progress     = state of one user task
Project Status   = evidence-backed state of the application/project
```

Job state is stored under:

```text
.agent-core/state/jobs/<task-id>.json
.agent-core/state/metrics/workflow-efficiency.json
```

Whole-project/application status is stored under:

```text
.agent-core/state/project-status.json
```

Default progress weighting keeps planning from making an unimplemented task look mostly complete:

```text
SMALL:  discovery 5 | implementation 70 | testing 15 | review 5 | validation 5
MEDIUM: discovery 10 | planning 5 | implementation 60 | testing 15 | review 5 | validation 5
LARGE:  discovery 10 | planning 15 | implementation 45 | testing 15 | review 10 | validation 5
```

Show tracked jobs, project status, and workflow efficiency:

```bash
npx @ihgen/web-kit status
```

Show one task:

```bash
npx @ihgen/web-kit status --task-id TASK-042
```

Project/application percentages require evidence; Web Kit does not treat an AI's intuitive completion guess as project status.

## Transparent automatic context rollover

The normal Web-Kit install also installs a small user-level supervisor under `~/.web-kit` and adds its shim directory to the user's shell PATH.

Open a new terminal once after the first setup. From then on, **use the AI exactly as usual**:

```bash
cd my-project
codex
```

or:

```bash
cd my-project
claude
```

There is no required daily `npx`, `wk`, `session`, or `--prompt` command.

### Activation behavior

```text
normal codex / claude
        ↓
~/.web-kit/bin transparent shim
        ↓
Web-Kit project found above CWD?
      /                         \
    NO                           YES
     ↓                            ↓
real provider unchanged     native provider TUI
                                  ↓
                         context supervisor active
```

Outside projects containing a valid `.agent-kit.json`, the shim simply passes the original provider command through.

Provider administrative/noninteractive commands also pass through rather than being forced into interactive rollover control.

### Default threshold: continue the current task

```text
50% current context used
```

At a safe assistant-turn boundary:

```text
native Codex / Claude
        ↓
assistant turn completes
        ↓
measure current context + work evidence
        ↓
      < 50%
        └── continue the same native session

      >= 50%
        ↓
finish current safe work/check
        ↓
persist compact job state + exact next action
        ↓
end the now-idle old TUI
        ↓
start a genuinely fresh native provider TUI
        ↓
verify current source / diff / tests / runtime
        ↓
continue the recorded next action
```

Web Kit does **not** fake `/clear` or `/new` terminal keystrokes and does not replace Codex/Claude with a custom chat UI.

The threshold is checked at a provider turn boundary, so Web Kit does not intentionally kill an AI in the middle of an edit/tool call to hit exactly 50.000%.

### Standalone changes review stays separate

Standalone changes review runs `changes-review.mjs`, which starts a fresh ephemeral read-only Codex CLI session and returns its report. This does not replace the builder's native session or create task/handoff/receipt state. See [Review changes without preparing a PR](#review-changes-without-preparing-a-pr).

### Provider telemetry and work evidence

Codex is supervised with a process-local turn-complete notifier. The notifier gives Web Kit the active thread/session ID, which is used to read that Codex session's current context/token-count state. Existing user notify configuration is preserved on a best-effort basis.

Claude Code is supervised with a temporary `--settings` overlay. Its status-line bridge receives `context_window.used_percentage` and preserves existing status-line behavior when possible. Its `Notification idle_prompt` hook confirms safe context-rollover boundaries; status-line callbacks and `Stop` do not.

For supervised Codex/Claude sessions, the provider bridge also compares bounded repository fingerprints at safe turns. Real repository changes can be recorded as implementation evidence; repeated no-delta turns during implementation feed the anti-slop guard. Generated Web-Kit state/security-review artifacts are excluded from implementation evidence, and raw untracked file contents are not persisted by this progress fingerprinting.

No provider configuration file is rewritten just to monitor context.

### Rollover state

Project-local state is kept under:

```text
.agent-core/state/context-rollover/
├── supervisors/
├── telemetry/
├── requests/
├── turns/
└── handoffs/

.agent-core/state/jobs/
.agent-core/state/project-status.json
.agent-core/state/metrics/workflow-efficiency.json
.agent-core/state/context-handoff.json
```

A rollover handoff is routing/state evidence only. Current repository source, current diff, relevant tests/build, and runtime evidence remain authoritative.

For threshold continuation, the **Context Rollover Manager** tells the fresh AI to verify compact state, preserve completed work and resume the exact next action. Standalone changes review is independent of this continuation machinery.

### Global configuration

The user-level supervisor stores defaults at:

```text
~/.web-kit/config.json
```

Default:

```json
{
  "enabled": true,
  "threshold_percent": 50
}
```

A project may override the threshold using `.agent-kit.json`:

```json
{
  "context_rollover": {
    "threshold_percent": 50
  }
}
```

Use `WEB_KIT_DISABLE_CONTEXT_SUPERVISOR=1` during Web-Kit installation if user-level shims are explicitly unwanted. The core engineering workflow still installs normally.

### Explicit Session Controller fallback

The older explicit controller remains available for deterministic headless automation, CI, debugging, or environments where user-level transparent shims cannot be installed:

```bash
npx @ihgen/web-kit session codex --prompt "<task>"
npx @ihgen/web-kit session claude --prompt "<task>"
```

Its "one safe workflow unit" boundary is classification-aware: it does not create a formal plan requirement for SMALL work and does not cause a fresh provider process to restart planning.

This is **not** the normal developer UX.

## Non-destructive AI instruction files

Web Kit never replaces project-owned AI instructions. By default it retains the
original shared-file integration. To use Web Kit privately without committing
its workflow rules for teammates, opt into local mode:

```bash
npx @ihgen/web-kit install --local-instructions
# or, for an existing installation:
npx @ihgen/web-kit update --local-instructions
npx @ihgen/web-kit session codex --prompt "Implement my feature"
```

Local mode keeps `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, Copilot, and Cursor
equivalents in the Git-ignored `.agent-core/instructions/` directory. Web
Kit-controlled Codex/Claude sessions and supervised interactive launches load
these explicitly. For normal local clients, it also creates Git-ignored
adapters: Gemini's project `.gemini/settings.json` points to the private
`GEMINI.md`, Copilot discovers `.github/instructions/ihgen-web-kit-local.instructions.md`
for matching files, and Cursor discovers `.cursor/rules/ihgen-web-kit-local.mdc`.
All adapters remain private to your checkout, with Git-local exclusions.
The local scope preference and adapter state live in the Git-ignored
`.agent-core/instructions/.local-scope.json`, never in committed project
metadata. A fresh clone does not inherit your preference. Web Kit verifies
effective Git protection for the private instruction files and refuses local
mode when they are tracked or accidentally unignored.
Existing tracked team settings/rules are never rewritten: if a safe adapter
cannot be installed, `doctor` identifies it so you can choose how to resolve
the conflict. It removes only Web Kit-marked roles from previously shared
project files; team-owned text is preserved. The choice persists on updates
in the same checkout.
Local files do not become instructions for cloud agents that only see the
committed repository.

**Shared mode** continues to manage these project-level targets:

Managed targets include:

```text
AGENTS.md
CLAUDE.md
GEMINI.md
.github/copilot-instructions.md
.cursor/rules/ihgen-web-kit.mdc
```

Behavior:

```text
file already exists
  -> preserve all existing content
  -> add/update only Web Kit's marked roles block

file does not exist
  -> explore project with lightweight structural discovery
  -> create file once with compact project summary
  -> add Web Kit roles block

later update
  -> preserve project summary and user content
  -> refresh only roles block
```

Managed markers:

```text
<!-- WEB-AGENT-KIT:AI-ROLES:START -->
...
<!-- WEB-AGENT-KIT:AI-ROLES:END -->
```

New installs do not create `AGENTS.web-kit.md`. An old `AGENTS.web-kit.md` from an earlier release is treated as a legacy project artifact and is left alone.

## One workflow across coding AIs

All supported assistants route into the same provider-neutral lifecycle:

```text
Codex ────────────┐
Kimi ─────────────┤
Claude Code ──────┤
Gemini CLI ───────┤
Cursor ───────────┤
GitHub Copilot ───┤
Other assistants ─┘
                  ↓
       .agent-core/rules/workflow.md
                  ↓
 .agent-core/rules/implementation-first.md
                  ↓
 .agent-core/rules/repository-navigation.md
                  ↓
   .agent-core/rules/context-rollover.md
```

The workflow/rules are provider-neutral. Transparent automatic turn telemetry/progress adapters currently cover the providers implemented by the supervisor (Codex and Claude); other assistants still consume the same repository workflow/routing/state rules without those provider-specific telemetry guarantees.

The assistant-specific files contain roles and project-owned instructions, not separate copies of the engineering workflow.

## Project-aware installation

Installation performs lightweight project discovery and records:

- project name/directory;
- detected technology groups and relevant skills;
- shallow repository structure;
- manifests/build files;
- configuration files;
- test roots;
- migration/data roots;
- Graphify capability;
- AI compatibility/role metadata;
- automatic context-rollover metadata.

Machine-readable profile:

```text
.agent-core/index/project-profile.json
```

Structural index:

```text
.agent-core/index/project-index.json
```

## Incremental repository search (optional)

For ambiguous feature ownership or repeated lookup across agents, Web Kit now includes a Node-only source search helper. It is installed automatically under `.agent-core/bin` and needs no Python or database:

```bash
node .agent-core/bin/repository-search.mjs --project . --query "booking confirmation" --type feature
node .agent-core/bin/repository-search.mjs --project . --query "sendBookingConfirmation" --type exact
node .agent-core/bin/repository-search.mjs --project . --query "what calls sendBookingConfirmation" --type relationship
node .agent-core/bin/repository-search.mjs --project . --status
```

The helper incrementally extracts heuristic symbols and ranks paths/source matches, caches candidate results across sessions while the relevant source fingerprint is unchanged, and records observed search calls/cache hits/index updates/elapsed milliseconds. Search state lives in `.agent-core/index/search-index.json` and `.agent-core/state/`; generated results are navigation hints, **not verified behavior**. Exact known symbols can still use direct `rg` without a new mandatory routing stop. A relationship search suggests Graphify's freshness gate when a graph exists; Graphify remains optional and its failure never blocks source search.

The Graph Refresh Gate now fingerprints tracked source blobs and current uncommitted source changes rather than treating every Git HEAD change as graph invalidation. A docs-only commit does not force a Graphify refresh; editing relevant code does.

## Repository navigation rule

### Direct source lookup

For exact text, symbol, path, error, endpoint, or implementation lookup:

```text
rg / equivalent targeted current-source search
        ↓
exact file or symbol
        ↓
current source
```

### Relationship / dependency / impact discovery

When Graphify is ready:

```text
project profile
      ↓
Graph Refresh Gate
      ↓
fresh Graphify relationship query
      ↓
small candidate symbol set
      ↓
exact source verification
```

The Graph Refresh Gate is Node-based:

```bash
node .agent-core/rules/graphify-refresh.mjs \
  --project . \
  --task-id <task-id>
```

Graphify may be used only when `.agent-core/state/graphify.json` reports:

```json
{
  "routing_mode": "graphify-assisted",
  "dirty": false
}
```

Mental model:

```text
Graphify                 = Where should I look?
targeted search + source = What actually exists?
diff                     = What changed?
tests/build/runtime      = Does it actually work?
```

Graphify is navigation evidence only. Current source, current diff, tests/build output, and runtime evidence remain authoritative.

## Optional Graphify setup

Opt in with:

```bash
npx @ihgen/web-kit graphify
```

or:

```bash
npx @ihgen/web-kit update --install-graphify
```

Graphify setup flow:

```text
Graphify already available?
  -> register it for the project

Graphify missing?
  -> find uv
  -> if uv missing, bootstrap uv
  -> uv installs/manages Graphify and its Python runtime
  -> register Graphify for the project
```

Graphify project registration is wrapped so project-owned AI instruction files are restored byte-for-byte after registration. Web Kit's own roles remain controlled by Web Kit.

### Initial graph bootstrap

If Graphify is registered but `graphify-out/graph.json` does not exist, Web Kit creates:

```text
.agent-core/state/graphify-bootstrap-role.md
```

The current AI treats it as a temporary role and builds the graph using its registered Graphify skill, for example:

```text
/graphify .
```

or the assistant's Graphify skill invocation.

After the graph exists, the role instructs the AI to run:

```bash
node .agent-core/rules/graphify-setup.mjs \
  --project . \
  --complete
```

Completion refuses to remove the role until `graphify-out/graph.json` actually exists. After successful completion, the temporary role is deleted and normal refresh-gated Graphify navigation begins.

## Canonical engineering lifecycle

```text
USER
  ↓
CAPTAIN
  ↓
Create/reuse task + classify SMALL / MEDIUM / LARGE (+ high-risk escalation)
  ↓
Minimum repository evidence + Context Router
  ↓
┌──────────────── SMALL ────────────────┐
│ targeted discovery -> implementation │
│ -> local checks -> review -> validate│
└───────────────────────────────────────┘
                 or
┌─────────────── MEDIUM ────────────────┐
│ targeted discovery -> 3-6 bullets    │
│ -> implementation -> test/review     │
│ -> final validation                  │
└───────────────────────────────────────┘
                 or
┌──────────── LARGE / HIGH-RISK ───────┐
│ discovery/design -> formal plan      │
│ -> independent Plan Validator        │
│ -> implementation/specialist gates  │
│ -> final validation                  │
└───────────────────────────────────────┘
  ↓
Evidence-backed job/project status
  ↓
DONE
```

The Context Router, specialist agents, Graphify refresh, handoff validation, code simplification, testing, performance/accessibility/API/DevSecOps/SRE review, and other gates are invoked when the task/change surface actually needs them. Installed capabilities are not mandatory lifecycle stops.

Material evidence that invalidates the active plan enters a Plan Delta only when it changes architecture/ownership, public contracts, schema/migrations, security/trust boundaries, major dependencies/platforms, destructive/deployment behavior, or requested product scope. Ordinary implementation discoveries do not restart planning.

## Security review

`run security-review` remains an independent read-only review of **implemented code**.

Use it after implementation/tests when the changed attack surface is security-sensitive and as a mandatory full release gate.

```text
implemented code
    ↓
tests/checks
    ↓
security-review
    ↓
findings? ── yes -> responsible developer fixes -> tests -> independent re-review
    │
    no
    ↓
final/release validation
```

The Security Reviewer never fixes its own findings. Only a completed review with evidence for the changed files, required security surfaces and previous findings may proceed to scoring or approval. An empty findings list is not completion evidence. A sandbox failure, missing source access, partial coverage or invalid provider result produces `INCONCLUSIVE`, no numeric rating and a failing exit code. Previous finding states remain unchanged; resolution requires an explicit recheck with evidence. Current execution/access failures are recorded in `review_failures`; quotations in source/test evidence do not indicate that the current review failed. Git filenames retain their exact Unicode and whitespace characters for coverage matching. `--scan-only` also remains informational/`INCONCLUSIVE` and cannot grant approval. Optional scanner unavailability is reported separately from incomplete source review.

Terminal command:

```bash
npx @ihgen/web-kit security-review
```

Inside a capable AI provider:

```text
run security-review
```

## Context/token routing

Rules include:

- no unrestricted repository reads by default;
- project profile/index before broad source expansion;
- navigation tool selected by question type;
- installed skill does not mean active skill;
- compact Context Packets for coherent implementation chunks rather than every file edit;
- compact evidence-linked handoffs instead of full transcripts;
- validated compact context-rollover handoffs instead of replaying the whole prior conversation;
- diff-first implementation review;
- never put the entire Graphify graph into model context;
- Graphify failure falls back to standard routing without blocking work;
- stop discovery once the next safe implementation action is sufficiently supported;
- token optimization never overrides correctness, security, or user intent.

## Local Node CLI

The repository development CLI is Node-based:

```bash
node scripts/agent-kit.mjs scan /path/to/project
node scripts/agent-kit.mjs install /path/to/project
node scripts/agent-kit.mjs doctor /path/to/project
node scripts/agent-kit.mjs update /path/to/project
node scripts/agent-kit.mjs graphify /path/to/project
node scripts/agent-kit.mjs catalog
node scripts/agent-kit.mjs add-skill /path/to/project <skill-name>
```

Installed projects receive Node helpers including:

```text
.agent-core/bin/work-progress.mjs
.agent-core/bin/security-review.mjs
.agent-core/bin/session-controller.mjs
.agent-core/bin/context-supervisor.mjs
.agent-core/bin/task-handoff.mjs
.agent-core/bin/provider-bridge.mjs
.agent-core/bin/supervisor-setup.mjs
.agent-core/bin/web-kit-update.mjs
```

The recommended project installation/update entry point remains:

```bash
npx @ihgen/web-kit
```

After the first supervisor setup, normal AI entry points remain:

```bash
codex
claude
```

## Release mapping

The npm package version maps directly to a GitHub tag:

```text
@ihgen/web-kit@X.Y.Z
        ↓
iHGEN/Web-Development-Agent-Kit@vX.Y.Z
```

Create the matching GitHub tag before publishing the npm release.

The npm workflow validates package identity, contents and release tests for ordinary changes even when `VERSION` is unchanged. These non-release pull requests and main-branch pushes skip npm availability checks and the tag/publish job. A version increase, compared with the pull request's base commit or the push event's previous commit, starts release validation. Missing comparison evidence or a version decrease fails validation.

An explicit workflow dispatch requests release validation; publication remains restricted to `main` and retains the registry and immutable-tag safeguards. Changing package scripts or metadata alone does not request a release. Run `node tests/npm-release-intent-smoke.mjs` locally to check this routing and the existing release guards without publishing.
