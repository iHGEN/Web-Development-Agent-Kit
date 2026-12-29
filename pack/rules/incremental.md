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

For a low-risk SMALL task with one npm check, after `start` and scope capture run `prepare-small --task-id FIX --id REQ-001 --description "Restore player" --acceptance "Player keeps their ID" --script test --compact` through work-progress.mjs. This registers the criterion and check together and enters implementation. Use ordinary check-run, requirement-verify and review after the fix. For other cases use the existing separate registration commands.

Use `--compact` for mutation receipts. Use `show` or `report` for full state. Optional `--token-budget` and `--time-budget-ms` on start/update set a reported-token and wall-time limit for chunk boundaries. Wall time includes pauses. Token samples may be partial. Missing samples cannot protect a subscription limit. Do not automatically raise a limit. Use source search when graph status is unavailable, disabled, protected or fallback.
