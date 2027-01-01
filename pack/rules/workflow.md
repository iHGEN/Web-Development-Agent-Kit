# Canonical Web Engineering Workflow

This file is the **single authoritative lifecycle** for Web Kit. Supporting rules may add detail but must not contradict this workflow.

Repository navigation: `.agent-core/rules/repository-navigation.md`  
Implementation-first / anti-slop policy: `.agent-core/rules/implementation-first.md`  
Efficiency policy: `.agent-core/rules/efficiency-policy.md`  
Context rollover: `.agent-core/rules/context-rollover.md`  
Security review: `.agent-core/rules/security-review.md`
Standalone changes review: `.agent-core/rules/changes-review.md`
Explicit PR creation: `.agent-core/rules/pr-creation.md`
Pre-PR review and scope fence: `.agent-core/rules/pre-pr-review.md`
Optional Spec Kit planning provider: `.agent-core/rules/spec-kit.md`

## Core operating principle

Web Kit exists to deliver working software, not workflow artifacts.

```text
evidence -> route the right agent -> implement -> verify -> track real progress -> continue
```

Planning, routing, handoffs, summaries, and validation metadata are support mechanisms. Once the next safe repository change is known, implementation begins. Apply the Efficiency Policy to minimize redundant actions; it does not replace any mandatory governance or validation gate.

## Runtime contract

Web Kit itself requires Node.js + npm only. Graphify remains optional and must never block standard routing. Current repository source, current diff, relevant tests/build/runtime evidence remain authoritative over indexes, graphs, plans, and handoffs.

## Request routing — choose once

**Explicit PR creation has priority.** When the user instructs "open a PR",
"create the PR", or "open it despite the findings", follow `pr-creation.md` and
run `npx @ihgen/web-kit pr`. Skip Web Kit review, readiness, planning, task,
fixing and test prerequisites for this operation. Do not demand a passing review
or ask again solely because a Web Kit gate reports blocked. Preserve existing
findings/check/task records, and report the created PR without claiming approval
or merge readiness. Select the actual requested checkout with `--source` when
the intended changes are in a retained autofix worktree. Questions, quoted
examples and negated commands do not grant publication authority. An explicitly
conditional request, such as "open only if checks pass", retains that condition.

Choose the route before creating a tracked job. The standalone changes-review
route, including explicit `@autofix` and all its assigned review/fix/verify/re-review
phases, takes precedence over the tracked implementation phases below.
`changes-review.mjs` exclusively owns its review, isolated fixes, executed
verification, fresh re-review and gated PR creation. Do not register a task,
invoke `code-review.mjs` or `task-handoff.mjs`, change supervisors, or add a duplicate
readiness gate before, inside or after that route. Existing tracked jobs remain
unchanged; the shortcut's report cannot mark them complete.

An assigned worker performs only its phase under the wrapper's prompt and
applicable project coding/security rules. The original request is context, not a
new workflow trigger. Do not recursively launch helpers or create a separate
implementation job. The wrapper owns remaining phases and publication; a phase
label or environment variable alone does not prove approval.

Treat standalone **"review these changes"**, **"review my changes"** or **"review only"** as a strict, scoped source-analysis request:

1. Run `node .agent-core/bin/changes-review.mjs --request '<original request>' --selection '<requested changes>'`; omit `--selection` for current staged, unstaged and relevant untracked changes.
2. Wait for the new, independent, ephemeral, read-only Codex CLI session to challenge **only current changes**. Inspect affected callers for impact, but do not raise unrelated pre-existing issues. Demand evidenced P0–P3 bugs/security issues, negative-path investigation and weighted 0–5 category scores.
3. Return its review report directly to the user. An ordinary review neither fixes nor opens a PR.

When the user **explicitly** says `auto fix true`, `@autofix`, `#autofix`, or `--auto-fix=true`, run `node .agent-core/bin/changes-review.mjs --request '<original request>' --auto-fix=true` instead. The command itself starts a separate fresh fixing session on an isolated copy of current changes, runs tests in a separate post-fix verification session, repeats fresh re-review/fix up to three times, and opens a PR only after production-readiness evidence. If the request also contains `--no-pr`, add this flag: verified fixes go to the original working files without a commit, push or PR; the staged index stays intact. This also works within the existing AI CLI conversation: keep the conversation open and return the independent session's report here. Do not independently invoke a same-session fixer, run unrelated modifications or bypass its checks. The original worktree remains unchanged in PR mode; Dot still owns CI/CD.

Explicit autofix authorizes the wrapper's normal gated commit, push and PR
creation. Generic review-only defaults do not require another permission request.
The wrapper must still pass its executed-check and fresh-review gates;
`--no-pr` overrides publication.

No task registration, handoff, receipt, stored report or supervisor transition is part of this route. If the reviewer fails, show the actual error. Explicit implementation, standalone test execution, security review and strict PR-readiness requests retain their separate workflows.

## Phase 0 — Intake and job creation

**Owner:** Captain / Web Orchestrator

The phases below apply to tracked implementation work outside the standalone
changes-review route. They are not additional prerequisites for its autofix
wrapper or assigned workers, or for explicitly requested PR creation.

1. Preserve the original request.
2. Assign/reuse a task ID.
3. Classify `SMALL`, `MEDIUM`, or `LARGE`.
4. Escalate governance to formal/high-risk when the change materially touches security/trust boundaries, public contracts, schema/migrations, destructive operations, major dependencies, or release/deployment architecture.
5. For routine Git maintenance (rebase, cherry-pick, merge conflicts), use the focused Git operation mode in `efficiency-policy.md`; retain the same risk escalation rules and protect pre-existing user changes.
6. Start evidence-based job tracking, using `--pr-bound` for code work intended to become a PR (the feature-branch default):

```bash
node .agent-core/bin/work-progress.mjs start \
  --task-id <task-id> \
  --classification <SMALL|MEDIUM|LARGE> \
  --title "<short task title>" --pr-bound
```

New jobs on detected Git feature branches default to PR-bound. Use `--local-only` or `--review-only` only when the user explicitly gives that scope; merely omitting `--pr-bound` is not an opt-out. Outside a detected feature branch, supply `--pr-bound` when a PR is intended. Use `--high-risk` when formal governance is required regardless of size.

7. Before the first **code write** on a Git feature branch, define exact permitted paths and explicit non-goals; capture existing dirty/untracked work using `scope-guard.mjs start` as specified in `pre-pr-review.md`. When the task already explicitly authorizes edits to an allowed, initially untracked file, record that permission with `scope-guard.mjs authorize` and its original evidence; do not repeat the permission request or replace the baseline. The scope fence is not a formal plan, including for SMALL tasks. A PR-bound job cannot reach `DONE` without this snapshot and a current independent review.
8. For every PR-bound task, register a short testable checklist with `requirement-add` and declare its relevant executable checks with `check-require`. SMALL still has no formal spec or Plan Validator. Requirements define the expected behavior independently of the implementation; declared checks must exercise that behavior and its affected boundaries.

Managed state:

```text
.agent-core/state/jobs/<task-id>.json
.agent-core/state/project-status.json
.agent-core/state/metrics/workflow-efficiency.json
```

Job progress and whole-project/application status are separate concepts.

## Phase 1 — Minimum repository navigation

**Owner:** Repository Indexer + Context Router as needed

Read the generated project profile first. Use the smallest evidence path that can answer the current question.

Direct source lookup:

```text
targeted current-source search -> exact file/symbol -> current source
```

Relationship/dependency/impact question with ready Graphify:

```text
Graph Refresh Gate -> narrow Graphify relationship query -> verify exact current source
```

Graphify is a navigation aid, never behavioral authority and never a blocker.

Stop discovery when the next safe implementation action is sufficiently supported. Do not continue repository exploration merely to increase certainty. Reuse prior verified task-local findings instead of rerunning unchanged searches.

## Phase 2 — Classification-specific execution

### SMALL

Default lifecycle:

```text
targeted discovery -> implement -> local checks -> review diff -> final validation -> done
```

Rules:
- no formal plan;
- no Plan Validator by default;
- do not create an Impact Map/Execution Registry merely for ceremony;
- route directly to the responsible implementer once ownership/target is known;
- one coherent small change may be completed in one implementation unit.

A SMALL task that discovers material architectural/security/schema risk must be escalated. Routine, localized Git maintenance uses the focused Git path: inspect current Git state, resolve the active conflict, continue, and verify. Do not restart repository-wide discovery between advancing rebase steps.

### MEDIUM

Default lifecycle:

```text
targeted discovery -> 3-6 execution bullets -> implement coherent chunks -> test/review -> final validation -> done
```

Rules:
- one short planning pass only;
- maximum six execution bullets;
- begin implementation immediately after the short plan;
- independent Plan Validator is optional and used only when verified risk justifies it;
- do not split DTO/service/route/test or similar tightly related work into separately approved mini-projects unless independent risk requires it.

### LARGE / HIGH-RISK

Default lifecycle:

```text
discovery -> Spec Writer -> independent Spec Validator -> impact/design -> formal plan -> independent Plan Validator -> implementation routing -> handoff/specialist gates -> final validation
```

Formal planning remains appropriate here, but even LARGE tasks should plan only to the level required to safely implement. Planning is not rewarded for detail beyond executable necessity. New formal jobs must register the spec and acceptance criteria with work-progress.mjs and obtain independent spec approval before plan approval. See .agent-core/rules/requirements-quality.md.

When the project has opted into Spec Kit, use `spec-kit.md` within these existing
Spec Writer and planning stages. Its spec, plan and tasks form one canonical
artifact set, linked to the existing job. Keep the independent Spec Validator,
Plan Validator, implementation routing and executed verification. Do not route
SMALL/ordinary MEDIUM work, standalone review/autofix, or explicit PR creation
through a Spec Kit prerequisite. An unavailable optional provider leaves the
normal formal-planning route available; preserve any already authored artifacts.

## Phase 3 — Agent routing

**Owner:** Captain + Context Router

Route by required expertise, not ceremony.

Examples:

```text
backend bug: Captain -> Bug Hunter -> Backend Developer -> relevant tests/review
UI feature: Captain -> Frontend Developer -> relevant tests/accessibility only when needed
schema change: Captain -> Database Engineer -> Backend/Integration as required -> validation
```

Installed agents are available capabilities, not mandatory stops.

Each worker receives the smallest Context Packet containing:
- relevant original intent/acceptance criteria;
- exact current task/chunk;
- relevant files/symbols/contracts;
- verified repository evidence;
- relevant Graphify evidence only when actually useful/fresh;
- required local validation;
- exact downstream contract when another worker depends on it.

Do not forward the full discovery transcript or every installed skill. Do not create another agent handoff when the current worker already owns the coherent next change.

## Phase 4 — Implementation-first execution

**Owner:** routed implementation agent

The worker:
- makes the next evidence-supported repository change;
- keeps changes within user scope and existing ownership boundaries;
- edits only declared task paths, extends the fence with evidence **before** touching a necessary additional file, and never modifies pre-existing dirty work without direction;
- prefers existing owners/framework capabilities over parallel abstractions;
- runs relevant local checks/tests;
- records actual changed files/symbols and validation evidence;
- continues through a coherent implementation chunk instead of stopping after every tiny file-level action.

After each coherent chunk, run `node .agent-core/rules/scope-guard.mjs check --task-id <task-id>` when a Git feature-branch scope is active. A failed or blocked result stops dependent work and publication; investigate exact hunks, protect user changes, and follow `pre-pr-review.md`. The same check must pass before a handoff, commit, push or PR creation. A file outside scope is not authorized just because the agent discovered it during implementation.

When uncertain between another planning pass and a small reversible implementation plus a check, prefer the implementation plus check. Do not rerun unchanged commands, tests, or searches without a new reason.

Record meaningful cycles:

```bash
node .agent-core/bin/work-progress.mjs cycle \
  --task-id <task-id> \
  --kind implementation \
  --evidence "<concrete diff/test/runtime evidence>"
```

Update observable job state as work changes:

```bash
node .agent-core/bin/work-progress.mjs update \
  --task-id <task-id> \
  --status IMPLEMENTING \
  --agent <role> \
  --implementation-total <n> \
  --implementation-completed <n> \
  --files-changed <n> \
  --next "<exact next action>" \
  --evidence "<evidence>"
```

## Phase 5 — Anti-slop guard

After initial discovery, two consecutive cycles may not contain only planning, routing, summaries, handoffs, or prose without concrete implementation/verification evidence.

Useful evidence includes:
- repository diff/change;
- test added/changed;
- build/static/test result;
- migration/config/infrastructure change;
- runtime evidence;
- independent review result;
- genuine user/permission/external blocker.

Record meta-only cycles honestly:

```bash
node .agent-core/bin/work-progress.mjs cycle --task-id <task-id> --kind prose
```

For plan-free work, or work whose required plan is already approved, two consecutive post-discovery meta-only cycles force the job back to `IMPLEMENTING`. If a required short/formal plan is not yet approved, the guard stops further plan expansion and requires the smallest allowed plan/approval to complete before implementation begins.

Target diagnostic ratio for normal work:

```text
implementation + verification: 80-90%
planning + routing + summaries: 10-20%
```

Required safety work is never skipped merely to improve the ratio.

## Phase 5A — Repeated-action / no-progress guard

The existing anti-slop guard detects unproductive planning/routing/prose cycles. For execution loops, use the **optional** action-level signal in `efficiency-policy.md`: tag an attempted logical operation with `cycle --action-key <stable-id> --outcome progress|no-progress` (the `progress` outcome requires verifiable `--evidence`). Two consecutive no-progress attempts with the same key record a repeated-action alert and require a changed strategy or a precise blocker report. Different rebase conflicts or commits with advancing Git state are not repeated no-progress attempts.

Only record telemetry from real sources; `--tool-calls`, `--elapsed-ms`, `--input-tokens`, and `--output-tokens` are optional, never invented. This guard does not override required plans, independent review, or Git data-safety constraints.

## Phase 6 — Plan validation (only when required)

**Owner:** Independent Plan Validator

Formal plan validation is mandatory for LARGE/high-risk work and optional for MEDIUM work only when verified risk warrants it.

Validate material implementation chunks, not every file edit.

The validator checks necessity, ownership, duplication, sequence, contract/schema/security effects, validation sufficiency, and scope creep.

Do not expand an already executable plan into more ceremony. A validator must never implement or self-approve authored work.

## Phase 7 — Plan Delta threshold

Do not reopen planning for ordinary implementation details.

A Plan Delta is justified only when verified new evidence materially changes:
- architecture/ownership;
- public API/cross-component contract;
- database/schema/migration strategy;
- security/trust boundary;
- major dependency/platform choice;
- destructive/deployment behavior;
- requested product scope.

Helper reuse, variable naming, normal local refactoring, ordinary test adjustments, or discovering a better existing utility do not justify a Plan Delta.

## Phase 8 — Graph Refresh Gate

When a ready Graphify graph exists and a completed code-changing chunk materially changes repository relationships, refresh once after the chunk before downstream work relies on Graphify:

```bash
node .agent-core/rules/graphify-refresh.mjs --project . --task-id <task-id>
```

Do not refresh after every individual file write. Failure/unavailability falls back to standard navigation and must not block implementation.

## Phase 9 — Testing and reviews

Move the job through evidence-backed states such as:

```text
IMPLEMENTING -> TESTING -> REVIEWING -> FIXING (only when needed) -> VALIDATING
```

Update test/build evidence with `work-progress.mjs update`.

Only invoke specialist reviewers relevant to the changed surface. Code Simplifier, performance, accessibility, API-contract, DevSecOps, SRE, etc. are targeted capabilities, not mandatory universal stages. For formal tasks, execute declared npm checks when available, verify individual requirements, and record an independent quality-review with current source evidence.

**For tracked PR-bound work outside the standalone route:** use the **existing** independent Code Reviewer for every task size through `node .agent-core/bin/code-review.mjs --task-id <id>`. The Captain launches a fresh read-only provider process with the original requirements, full eventual diff, scope and check evidence. The reviewer actively probes normal behavior, realistic failures and affected integrations, and supports each finding with evidence. No finding quota applies.

The runner records its actual structured report through the existing `quality-review --report` path. A free-text PASS or role-name change cannot replace that invocation. Reuse current evidence instead of adding a duplicate final review. Changes to the reviewed diff, requirements or relevant verification require focused re-review and a current report. Missing providers, invalid/incomplete reports or essential verification gaps produce `VERIFICATION BLOCKED`. See `pre-pr-review.md`.

Validation should inspect the actual diff/results; it should not recreate the original task analysis. Start with affected checks and expand only for demonstrated dependency/risk or a required gate; never run the same failing test again unchanged.

## Phase 10 — Security Review

`run security-review` remains an independent, read-only review of implemented code.

Run it after implementation/tests when:
- the change affects authentication/authorization, sessions/tokens, API trust boundaries, database/data isolation, uploads/filesystem, payments, secrets, dependencies, CI/CD, containers/cloud/IaC, outbound network/webhooks, or another meaningful attack surface; or
- a release/final security gate requires a full review.

Flow:

```text
implemented code -> tests -> security-review -> findings?
  yes -> route findings to responsible developer -> fix/test -> independent re-review
  no  -> continue final validation
```

The Security Reviewer does not fix its own findings. Continue to final validation only after a validated, completed review; an empty findings list alone is insufficient. Failed, partial or blocked source reviews persist `INCONCLUSIVE`, return no score and preserve prior finding states. Resolution requires explicit recheck evidence. `--scan-only` remains `INCONCLUSIVE` and cannot grant approval. Optional scanner limitations remain distinct from source-review completion.

Release-level work requires a full approving Security Review before version/tag/publish actions.

## Phase 11 — Job progress and project/application status

Progress percentages are evidence-weighted, not prose-weighted.

Default weights:

```text
SMALL:  discovery 5 | implementation 70 | testing 15 | review 5 | validation 5
MEDIUM: discovery 10 | planning 5 | implementation 60 | testing 15 | review 5 | validation 5
LARGE:  discovery 10 | planning 15 | implementation 45 | testing 15 | review 10 | validation 5
```

A detailed plan cannot make an unimplemented task appear mostly complete.

Project/application status is maintained separately and requires evidence:

```bash
node .agent-core/bin/work-progress.mjs project-update \
  --area backend \
  --progress 65 \
  --status ACTIVE \
  --evidence "TASK-042: cancellation endpoint implemented; 14/14 tests passing"
```

Do not invent application-completion percentages from intuition.

## Phase 12 — Context rollover

Threshold rollover at 50% changes provider-session lifetime while preserving the same task and job/workflow state. Ordinary standalone changes reviews do not use this supervisor; `changes-review.mjs` starts a separate ephemeral read-only Codex session and returns its report directly. The review never resumes the old implementation task or applies that task's anti-slop state.

The continuation rules below apply only to threshold rollover.

At a safe boundary:

```text
finish coherent work/check -> persist compact progress -> handoff exact next action -> fresh context -> verify current repo -> continue exact next action
```

A fresh context must not restart discovery or recreate an approved/short plan unless current repository evidence materially invalidates it.

Handoffs should stay compact: task ID, classification/status, completed work, current diff/test evidence, active agent, next action, blockers.

Current source/diff/tests/runtime override handoff summaries.

### Explicit Session Controller interpretation

The older explicit `.agent-core/bin/session-controller.mjs` may describe one "safe workflow unit" per controller cycle. Interpret that unit using this canonical classification, not as a universal planning gate:

- `SMALL`: once the implementation target is known, the next safe unit is a coherent implementation change plus its required local check; an "approved implementation step" does **not** create a plan requirement for SMALL work.
- `MEDIUM`: at most one short 3–6 bullet planning unit is allowed before implementation units begin.
- `LARGE/high-risk`: formal plan/approval units remain valid where required.
- A fresh controller cycle must read current job state and exact next action. It must not repeat discovery/planning merely because the provider process/session is fresh.
- If the anti-slop guard is active, honor its forced next phase and do not choose another prose-only unit.

The explicit controller's one-unit boundary limits session batching; it does not override this implementation-first lifecycle.

## Phase 13 — Final validation and completion

For tracked implementation work intended to become a PR, outside the standalone
changes-review route, **before** marking the task done/opening a PR:

1. Review the full intended PR diff, including uncommitted and relevant untracked files, against the original request and allowed scope.
2. Require a passing scope check, verified registered acceptance criteria, all declared checks and **the actual current structured report from the existing independent Code Reviewer**. Inspect applicable security, architecture, correctness, testing, performance and maintainability concerns. Reuse a report only while its reviewed diff, requirements and relevant evidence remain current.
3. Route verified findings to the implementation owner, fix/test, and re-review changed and dependent areas with explicit disposition of previous findings. The PR-bound completion gate in `quality-pipeline.mjs`, called by `work-progress.mjs`, rejects missing/stale execution evidence, incomplete required coverage or unmet checks. Refuse PR publication on `NOT READY` or `VERIFICATION BLOCKED`.

This applies to all PR-bound task sizes and does not authorize a PR, push, or merge by itself. Follow the project's CI/CD ownership policy; do not manually dispatch GitHub Actions merely because a local readiness gate exists.

**Proof of done for tasks that are not PR-bound.** Saying a task is finished does not finish it. `DONE` requires all of:

- a project file really changed since `start` (typed file and test counts are ignored);
- no executed check last failed, and the project's tests passed on the current code when it has tests;
- a passing `validate-work` session for `MEDIUM`, `LARGE` and high-risk tasks, for any task passed between agents or edited by an agent other than its recorded implementer, for any requirement verified with `--manual`, and when no executed check exists.

**Handoffs between agents.** When a different agent continues the implementation, including on PR-bound tasks, the previous agent's step is verified first with `work-progress.mjs handoff`. The scope guard, the project's tests and every required check must pass on the current code, and are checked again at takeover: the next agent records `--status IMPLEMENTING --agent <name>` before editing. An agent that changed code in any phase after planning counts as its builder. A claim without a matching change is rejected and stays with the agent that made it. Hand over incomplete work, inside the task's scope, with `--unfinished "<what is missing>"`; never describe it as done. The final reviewer must answer each item handed over that way. Every accepted handoff, finished or not, starts a new step, so the next agent can claim only what changed after it.

Pass the user's own words to `start --request "<original request>"` so the validator judges what was asked. A `FAIL` lists what is missing: fix it, rerun the checks, then validate again. A reported failure stays open until a later validation passes, even where validation was optional. If it cannot be fixed, tell the user what is unfinished. `--review-only` tasks cannot enter an implementation phase and are reported as `NOT_APPLICABLE`. A task that changed files, or whose changes can no longer be compared with the start, cannot close as review-only. One that never had a starting snapshot closes as `UNVERIFIED`. It also has no `handoff`: record the next reviewer with `update --agent <name> --next "<what is still to review>"`, and close it only when everything is reviewed. A check counts only for the exact files it ran on, so generated files belong in `.gitignore`. A failed check stays open until that same command passes, even if its ID is redefined; the same script started another way, such as `npm test` instead of `npm run test`, is another command. A check that could not start has to be seen by a validator, so it makes an earlier approval stale. Edits inside Git submodules count file by file, and checking out or removing a submodule makes earlier test results stale.

The standalone changes-review command does not register an implementation or review-delivery task. An implementation job may be `DONE` only when:

- requested behavior is implemented;
- relevant tests/build/checks pass or limitations are explicitly accepted by the user;
- required specialist/security reviews pass;
- final integrated state satisfies the original request;
- for PR-bound work, the pre-PR readiness gate is `READY TO OPEN PR` on current source, with no scope drift or unresolved blocking finding;
- for new LARGE/high-risk jobs, the independent specification, acceptance checks, real executed checks where available, and independent code review remain current and pass;
- final validation is recorded as `PASS`.

Then:

```bash
node .agent-core/bin/work-progress.mjs update \
  --task-id <task-id> \
  --final-validation PASS \
  --status DONE \
  --evidence "<final validation evidence>"
```

Update relevant project/application areas from concrete completed evidence. Stop further work once original acceptance criteria, relevant checks, and mandatory gates are satisfied; unrelated polish or documentation is out of scope.

## Output economy

Agent updates are terse. Prefer edits, tests, and tool evidence over narration.

Normal status update:

```text
Changed: <what changed>
Validation: <pass/fail evidence>
Next: <exact next action>
```

Do not repeatedly restate the request, narrate routine searches, summarize the same decision in several artifacts, or create implementation documentation before the implementation exists.
