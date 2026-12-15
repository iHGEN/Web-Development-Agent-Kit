# Tasks: [feature title]

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

Task: `[task-id]` | Specification: `spec.md` | Plan: `plan.md`

## Implementation and verification

Use unique `T001`-style IDs and exact file paths. Every behavior task names its
REQ IDs; supporting tasks may have an empty requirement mapping. Include only
checks needed for the changed behavior and applicable project requirements.

- [ ] T001 [REQ-001] [Coherent change and exact affected paths]
- [ ] T002 [REQ-001] [Meaningful verification and expected evidence]

## Dependencies

[Order constraints and genuinely independent work that can run in parallel.]

## Execution evidence

Record check results in the existing Web Kit task record. Select the actual
existing npm script while authoring this plan:

```bash
node .agent-core/bin/work-progress.mjs check-run --task-id [task-id] --script [check-script]
```

For a registered non-npm check, use `--check <check-id>` instead of `--script`.
Record requirement verification and result links through Web Kit's existing
evidence commands after inspecting the actual results. Do not append execution
logs or result links to this document. During execution, update only the task
completion checkboxes; changes to instructions or dependencies require plan
reattachment and validation. A checked task alone cannot certify tests or review.
