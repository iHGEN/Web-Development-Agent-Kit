# Web Development Agent Kit — Reference Instructions

This source file documents the Web-Kit behavior that managed AI role blocks point to. It is **not permission to overwrite an existing project `AGENTS.md`**.

## Installation policy

Web Kit explores the project and generates machine-readable metadata in `.agent-core/`.

For AI instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, GitHub Copilot instructions, and Cursor rules):

- if a file already exists, preserve all project/user-owned content and add/update only the marked Web-Kit roles block;
- if a file does not exist, create it once with a compact project summary plus the managed roles block;
- do not rewrite the one-time project summary on later updates;
- do not create a parallel `AGENTS.web-kit.md` on fresh installations;
- never use `--force` behavior to replace project-owned AI instructions.

Managed role markers:

```text
<!-- WEB-AGENT-KIT:AI-ROLES:START -->
...
<!-- WEB-AGENT-KIT:AI-ROLES:END -->
```

## Runtime contract

Web Kit requires **Node.js + npm only**.

Web-Kit managed helpers use Node:

```bash
node .agent-core/rules/graphify-refresh.mjs --project . --task-id <task-id>
```

Python, pip, and pipx are not Web-Kit runtime requirements.

Graphify is optional. If Graphify is requested, Web Kit may bootstrap `uv`; `uv` can manage Graphify's Python runtime without requiring the user to manually install Python first. If Graphify cannot be installed or used, Web Kit continues in standard routing mode.

Spec Kit is an optional planning provider enabled per project through
`npx @ihgen/web-kit speckit setup`. Only that explicit setup requires `uv` and
its Python runtime. Follow `.agent-core/rules/spec-kit.md` within existing formal
planning stages; use one artifact set and the existing independent validators.
Preserve the SMALL/MEDIUM routes and explicit PR-creation priority. Project-owned
instructions and native session configuration remain under their existing owners.

## Canonical authority

An explicit user command to **open/create a PR** takes precedence over Web Kit's review, readiness, planning, task and autofix gates. Follow `.agent-core/rules/pr-creation.md` and run `npx @ihgen/web-kit pr` for the requested changes. Do not run another review, fix, test or cleanup as a prerequisite, demand `READY TO OPEN PR`, or ask for the same authorization again. Existing findings, failed/missing checks and task states remain truthful and unchanged; PR creation does not certify readiness or authorize merging. Quoted examples, questions and negated requests do not authorize publication. Preserve the source/index and normal Git/GitHub access controls. If fixes are in a retained autofix checkout, select that actual checkout with `--source` instead of publishing the pre-fix original.

The installed lifecycle is:

```text
.agent-core/rules/workflow.md
```

Repository navigation is governed by:

```text
.agent-core/rules/repository-navigation.md
```

Automatic provider-session rollover is governed by:

```text
.agent-core/rules/context-rollover.md
```

Adaptive execution, focused Git maintenance, no-progress recovery, proportional verification, and stop conditions are governed by the supporting rule:

```text
.agent-core/rules/efficiency-policy.md
```

Choose the request route before applying tracked-job requirements. Standalone **"review these changes @autofix"** belongs exclusively to `changes-review.mjs`: that wrapper owns review, isolated fixes, verification, fresh re-review and gated PR creation. Do not register a task, invoke `code-review.mjs` or `task-handoff.mjs`, change supervisors, or add a second PR-readiness gate before, inside or after this route. An explicitly assigned review/fix/verify/re-review worker performs only its phase; the original request is context, not another instruction to launch the workflow. Existing tracked jobs remain unchanged, and this shortcut's report cannot complete them. An explicit autofix request authorizes the wrapper's normal gated commit, push and PR creation; generic review-only defaults do not require another permission request. Explicit `--no-pr` retains local-only behavior.

Every code-changing Git feature branch must protect its intended change surface and pre-existing user edits. For tracked implementation work outside the standalone route, start PR-bound jobs with `work-progress.mjs start ... --pr-bound`, register the short acceptance checklist and required checks, and run the existing Code Review through `code-review.mjs --task-id <id>`. The runner launches a fresh read-only provider process, records its actual report, and feeds the existing readiness gate. `DONE` requires current scope, requirement, check and review evidence. Do not add a duplicate Code Reviewer stage:

```text
.agent-core/rules/pre-pr-review.md
.agent-core/rules/scope-guard.mjs
.agent-core/bin/code-review.mjs
```

For **"review these changes"** or equivalent standalone review-only requests, follow `.agent-core/rules/changes-review.md` and run `node .agent-core/bin/changes-review.mjs --request '<original request>'`, adding `--selection '<selected changes>'` **only** if the user specified a narrower scope. The command launches one **fresh, ephemeral, read-only Codex CLI session** and returns its report directly. By default select current staged, unstaged and relevant untracked changes, not old/unrelated committed code. Challenge the current diff rigorously for evidenced security, correctness, architecture, testing, performance and maintainability defects, giving P0–P3 severity and a weighted 0–5 score. Inspect relevant callers only for impact. Do not review in the existing conversation, run `task-handoff.mjs request-review`, register a task, switch the outer supervisor, or create review handoff/receipt/report folders.

The ordinary reviewer inspects selected source and callers without modifying files or executing project code/tests, and reports findings and gaps directly. No task ID, handoff file, receipt or report file is needed. Preserve existing work and user policies. If the independent CLI cannot complete, report the error without inventing a review. **Only** when the user explicitly says `@autofix`, `#autofix`, "auto fix true" or `--auto-fix=true` invoke the same command with `--auto-fix=true` and **omit `--selection`**: auto-fix safely includes all current changes. If the user also says `--no-pr`, add that flag: after successful checks and fresh re-review, apply approved fixes to the current working files, preserve the staged index, and do **not** commit, push, open a PR or require GitHub CLI. This works from the same provider CLI conversation: the separate fresh review/fix/verification processes return their output to the calling chat without clearing or resuming its context. Without `--no-pr`, the isolated current changes are fixed in a second fresh Codex session, checked after all edits in a fresh verification session, re-reviewed (up to three passes), and made into a PR only after genuine local readiness. Never infer auto-fix from a plain review request; no unrelated edits, manual GitHub Actions or PR on failed checks. The original index must stay intact, and in PR mode the original working files must too. The separate `code-review.mjs` gate and Dot CI/CD workflow remain unchanged.

Machine-readable project metadata is:

```text
.agent-core/index/project-profile.json
.agent-core/index/project-index.json
.agent-core/routing/context-policy.json
.agent-core/routing/agent-route-map.json
```

The original user request remains authoritative over later interpretations.

## Transparent automatic context rollover

The normal public installation command:

```bash
npx @ihgen/web-kit
```

also installs a lightweight user-level supervisor under `~/.web-kit`. After opening a new terminal once, the normal provider commands remain the day-to-day UX:

```bash
codex
claude
```

The developer does not need to launch a Web-Kit session command for each task.

The shims activate only when the current directory is inside a project with a valid `.agent-kit.json`. Outside a Web-Kit project the real provider receives the original invocation unchanged.

Default context-threshold behavior (continuing the same task):

```text
normal codex / claude native TUI
        ↓
assistant turn completes
        ↓
current context < 50%
  -> continue same native provider session

current context >= 50%
  -> safe turn boundary reached
  -> end the now-idle old TUI
  -> generate compact read-only handoff
  -> combine with current Git/repository state
  -> validate handoff
  -> start a genuinely fresh native provider TUI
  -> read the exact handoff
  -> verify against current source/diff/tests/runtime
  -> continue the recorded next action
```

The supervisor does not inject terminal keystrokes for `/clear` or `/new` and does not replace the provider's native interactive UI.

When `WEB_KIT_CONTEXT_SUPERVISOR_ACTIVE=1`, the active AI must not run `/clear`, `/new`, `/compact`, or ask the user to restart because of context pressure. Finish the current turn safely and let the outer supervisor own fresh-context creation.

Transparent rollover state lives under:

```text
.agent-core/state/context-rollover/
.agent-core/state/context-handoff.json
```

Standalone changes review does not use the context-rollover supervisor: `changes-review.mjs` launches an independent fresh read-only Codex CLI process, then returns the report directly. It creates no task handoff or review state, and never applies implementation resume or anti-slop state.

The Context Rollover Manager is an always-available control role. Context handoffs are routing/state evidence only; current source, current diff, tests/build, and runtime evidence remain authoritative.

### Provider monitoring

Codex uses a process-local turn-complete notifier plus the active Codex session's local context/token-count state.

Claude Code uses a temporary `--settings` overlay with a status-line bridge for `context_window.used_percentage`. Context rollover uses `Notification idle_prompt`, normally after about 60 seconds waiting for input ([official hook reference](https://code.claude.com/docs/en/hooks#notification)); status-line callbacks and `Stop` are not completion boundaries. Codex uses native `agent-turn-complete` for rollover. Standalone changes review does not depend on these hooks.

Do not rewrite provider configuration files merely to monitor context. Preserve existing notify/status-line behavior when possible, and never weaken enterprise/managed provider policy to force monitoring.

### Explicit Session Controller fallback

The deterministic/headless continuation fallback remains installed below. It is not used by ordinary or auto-fix changes reviews:

```text
.agent-core/bin/session-controller.mjs
```

and may be exposed through:

```bash
npx @ihgen/web-kit session codex --prompt "<task>"
npx @ihgen/web-kit session claude --prompt "<task>"
```

Use that for CI, debugging, or environments where user-level transparent shims cannot be installed. It is not the normal developer UX.

## Repository navigation

Use the navigation tool that matches the current question.

### Direct source lookup

For exact text, symbol, path, error message, endpoint, or current implementation lookup:

```text
rg / equivalent targeted current-source search
        ↓
exact file or symbol
        ↓
current source
```

Do not force Graphify before precise lookup merely because a graph exists.

### Relationship / dependency / impact discovery

For callers, dependencies, ownership, path tracing, connected components, contracts, or impact discovery:

```text
project profile
      ↓
Graph Refresh Gate
      ↓
fresh Graphify relationship query
      ↓
small candidate symbol set
      ↓
exact current source verification
```

Use Graphify only when `.agent-core/state/graphify.json` reports:

```json
{
  "routing_mode": "graphify-assisted",
  "dirty": false
}
```

Graphify is navigation evidence only.

```text
Graphify                 = Where should I look?
targeted search + source = What actually exists?
diff                     = What changed?
tests/build/runtime      = Does it actually work?
```

## Graph Refresh Gate

Run the Graph Refresh Gate before the first relationship-oriented Graphify query in a task. After a coherent code-changing chunk, run it again **only when downstream Graphify-based relationship analysis or validation needs updated graph evidence**. Otherwise skip the refresh.

```bash
node .agent-core/rules/graphify-refresh.mjs --project . --task-id <task-id>
```

Do not manually run `graphify update .` as a replacement for the gate. Never refresh merely because a file was edited; when no downstream graph analysis is needed, continue with current source, diff, and relevant tests.

## Temporary Graphify bootstrap role

When Graphify is registered but no initial graph exists, Web Kit creates:

```text
.agent-core/state/graphify-bootstrap-role.md
```

The current AI must execute that temporary role, build the initial graph with its registered Graphify skill, verify `graphify-out/graph.json`, then run:

```bash
node .agent-core/rules/graphify-setup.mjs --project . --complete
```

Completion is refused while the graph is missing. Successful completion removes the temporary role.

## Canonical lifecycle

The canonical workflow classifies tasks and applies proportionate execution paths:

```text
USER -> CAPTAIN -> classify SMALL / MEDIUM / LARGE (+ high-risk escalation)
                     |
                     +-- SMALL: targeted discovery -> implementation
                     |          -> affected checks -> relevant review -> final validation
                     |
                     +-- MEDIUM: targeted discovery -> 3-6 execution bullets
                     |           -> implementation -> affected checks/review -> validation
                     |
                     +-- LARGE / HIGH-RISK: discovery / impact / formal plan
                                           -> independent Plan Validator
                                           -> routed implementation / required handoff gates
                                           -> specialist + final integration validation
                     |
                     +-- DONE only after original acceptance criteria and required gates pass
```

Minimum sufficient current repository evidence is authoritative for every path. A Context Packet, Graph Refresh Gate, Code Simplifier, or specialist agent runs only when required by task scope, changed contracts, fresh relationship analysis, or governance. No universal step-by-step ceremony applies to small fixes and routine Git operations.

Transparent context rollover is an **outer provider-session overlay**, never a second workflow. It cannot reset approval state or skip validations required by the chosen classification and risk. No agent may self-approve a plan, implementation handoff, or final integration result when an independent validator is required.

Material new evidence that invalidates an approved plan requires a Plan Delta and independent revalidation before affected work continues. Ordinary implementation discoveries do not restart planning.

For tracked implementation work outside the standalone route, before changing source on a feature branch, the Captain locks exact permitted paths with `scope-guard.mjs start` and records non-goals. After coherent chunks and before handoff/commit/push, run `scope-guard.mjs check`; an additional necessary path requires a justified `extend` **before** modification. For an already allowed file that was initially untracked, record explicit task permission with `scope-guard.mjs authorize --task-id <id> --allow <path> --reason <reason> --evidence <original authorization>`; reuse existing permission without asking again and preserve the startup baseline. Do not modify unrelated files, amend other pre-existing dirty work, or broaden scope to conceal unexpected edits. For these PR-bound implementation jobs, the Captain runs `code-review.mjs` after required checks. The fresh reviewer actively investigates realistic failure cases and records evidence for its findings and coverage. A renamed role or claimed PASS cannot replace that execution. For authorized implementation/fix work, fix verified findings and re-review affected behavior; a standalone review-only request stops after the report. `READY TO OPEN PR` requires the current report, verified acceptance criteria and declared checks to pass. Required specialist/security review and final integration validation remain intact.

For complex fixes, use `.agent-core/rules/incremental.md` and keep one worker. Read the current chunk’s returned skills, verify it, then continue with the next packet without restarting discovery. Respect the graph action and budget stops.

## Efficiency and backwards compatibility

Apply the Efficiency Policy through the existing Captain and Context Router. Do not activate another efficiency agent, create a separate lifecycle, or restart discovery unnecessarily. In Git conflict resolution, prefer the current Git state and unresolved hunks over broad project planning. Optional `work-progress.mjs cycle --action-key ... --outcome ...` tracking detects repeated identical no-progress attempts; existing cycle commands remain valid. Any telemetry fields must come from measured provider/runtime output. These policies never override required independent approvals, security/validation gates, or permission for destructive Git operations.

## Context/token policy

- Default-deny broad repository reads.
- Use the project profile/index before expanding source context.
- Route a fresh Context Packet for one approved step at a time.
- Installed skill does not mean active skill.
- Use compact evidence-linked findings instead of forwarding full transcripts.
- Use a validated compact rollover handoff instead of copying the full previous conversation into a fresh provider session.
- Use diff-first context after implementation.
- Never load the full Graphify graph into model context.
- Token optimization never overrides correctness, security, or user intent.
