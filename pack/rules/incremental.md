# Incremental verification

One worker owns the repair until the original problem passes its end-to-end check. Keep the same job, approvals and conversation. A chunk is a testable behavior. Keep closely related code and tests together. Follow the existing scope, planning and independent review rules. Standalone changes review, explicit PR creation and assigned review workers retain their own routes.

## Choose the next action

1. Reproduce the problem. Identify the failing behaviors, dependencies and acceptance criteria. Use targeted source reads. For one small fix use the direct path below.
2. For several outcomes, register the requirements first. During planning run `chunk-plan` with ordered steps. Include exact project-relative source, test and shared input files, an npm script or registered check ID, and earlier dependencies. Map each registered requirement. Use existing Spec Kit task IDs where available. Complete normal plan approval and enter IMPLEMENTING.
3. Work only on the first unverified outcome. Read relevant returned SKILL.md files, starting with any explicit user choice. Each successful `chunk-verify` returns the next assignment. Continue in this turn without waiting for another user instruction. On resumption run `chunk-next` to check the saved work against current files.
4. On failure, fix the current cause. Two failures on the same inputs return CHANGE_STRATEGY. Inspect the failing check, change the affected inputs or document a real external change with `--changed` for one last attempt. If blocked, preserve progress and identify the missing dependency. Respect STOP. Never claim a pass based on a written summary.
5. At INTEGRATE run `check-run` for the specified integration check. VALIDATE means this check already passed on current source. DONE ends the job. Verify the original reproduction, required checks and acceptance criteria against the final tree. Use one final independent review where required. Recheck changed inputs and dependents if integration or review uncovers a defect.

## Example

For an existing job with two registered requirements, run the following during planning. Use the project's actual checks. Item checks can name focused npm scripts without registering them as additional whole-project gates.

```sh
node .agent-core/bin/work-progress.mjs chunk-plan --task-id RECONNECT --integration test --chunks '[
  {"id":"session","goal":"Keep the existing player ID","requirements":["REQ-001"],"files":["src/session.ts","tests/session.ts"],"check":"test:session"},
  {"id":"room","goal":"Restore membership once","requirements":["REQ-002"],"files":["src/room.ts","tests/room.ts"],"check":"test:room","depends_on":["session"],"skills":["websockets"]}
]'
```

After approval and the first fix, run `node .agent-core/bin/work-progress.mjs chunk-verify --task-id RECONNECT --id session`. Follow the returned assignment. A checkpoint covers its declared inputs, package.json, check definition, mapped criteria and dependencies. Missing or changed inputs can reopen work. The final integrated check still covers the whole source tree.

## Direct fix and reporting

For a low-risk SMALL task with one npm check, after `start` and scope capture run `prepare-small --task-id FIX --id REQ-001 --description "Restore player" --acceptance "Player keeps their ID" --script test --compact` through work-progress.mjs. This registers the criterion and check together and enters implementation. Use check-run, requirement-verify and the scoped fix review below. For other cases use the existing separate registration commands.

Use `--compact` for mutation receipts. Use `show` or `report` for full state. Optional `--token-budget` and `--time-budget-ms` on start/update set a reported-token and wall-time limit for chunk boundaries. Wall time includes pauses. Token samples may be partial. Missing samples cannot protect a subscription limit. Do not automatically raise a limit. Use source search when graph status is unavailable, disabled, protected or fallback.

## Feature dependencies

For a tracked repair, use the existing PR-bound task and its pre-change scope. After the relevant checks, select only the file or files edited for this repair.

```sh
node .agent-core/bin/code-review.mjs --task-id RECONNECT --fix src/session.ts --json
node .agent-core/bin/code-review.mjs --task-id RECONNECT --feature-status --json
```

Web Kit combines chunk dependencies with statically detectable relative JS/TS imports, including transitive consumers. For nested features and runtime links, an optional project file `.agent-core/features.json` takes the place of the chunk map. Paths in this map are exact and relative to the Git repository root. Use one node per independently reviewable unit. An optional `requirements` list names the applicable task criteria.

```json
[
  {"id":"account","files":[]},
  {"id":"session","parent":"account","files":["src/session.ts"]},
  {"id":"photo","parent":"account","files":["src/photo.ts"]},
  {"id":"name","parent":"account","files":["src/name.ts"]},
  {"id":"room","files":["src/room.ts"],"depends_on":["session"]},
  {"id":"screen","files":["src/screen.ts"],"depends_on":["room"]}
]
```

Fixing `session` reviews `session`, `room` and `screen`. Fixing `room` reviews `room` and `screen`. The other account children stay untouched. Editing a parent's shared file includes its descendants. Shared paths select all owners. For multiple features in one file, the smallest automatic unit is that file.

Checkpoints belong to the task. `REVIEWED` records the exact inputs last inspected. A relevant file, provider, contract or base change makes that receipt `STALE`. Unreviewed nodes are `PENDING`. A partially reviewed group shows `PARTIAL` until all its children pass. Failed and incomplete reviews remain visible. Repeating an already current fix can return `reused: true` without another model call. A scoped pass cannot complete the job or approve the PR.

When the file named in a finding changes, use `--depends-on` for its callers and tests, including ones you edited. If the finding names an unchanged caller and you repaired its provider, pass that provider with `--depends-on`. On resume, `--incremental` keeps each finding paired with its own inputs.

Web Kit compares each repair against the full review that reported the finding, even if a later review was blocked. This grants no approval. If the original evidence is missing or the edited provider is unclear, specify the direction with `--fix <provider> --depends-on <caller>`. Static import discovery combines the committed, staged and working versions.

A scoped review advances the comparison point only for files it covered. An unrelated local edit leaves a reviewed feature's comparison commit intact. After an incomplete review, the retry still shows the removed lines. If a file leaves the diff and its earlier version cannot be recovered, scoped verification stops and identifies the gap. Scoped reports are saved under `.agent-core/state/feature-reviews/` separately from PR approvals.

Aliases, computed imports, runtime registration, service contracts and other languages need explicit links. Use `--depends-on <caller-path>` for additional callers and tests. A failed inventory or unsafe path blocks scoped review. Never widen a repair to the whole PR automatically. See [the review routes](pre-pr-review.md#2-choose-the-review-scope).
