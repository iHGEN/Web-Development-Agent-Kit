---
description: Check specification, plan, task, and mapping consistency without granting implementation approval.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Apply `.agent-core/rules/workflow.md`. A direct standalone PR-creation request
   uses `.agent-core/rules/pr-creation.md` immediately; analysis is not a new
   prerequisite for that request. Assigned workers stay within their phase.
2. Reuse the task ID and explicit feature directory. Obtain its context with
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Read available spec/plan/tasks/mapping files and the necessary current source.
3. Check original intent, scope, REQ coverage, task dependencies, observable
   acceptance criteria, compatibility, contradictory requirements, and missing
   material decisions. Identify the exact artifact and evidence for each
   actionable discrepancy; do not manufacture a finding quota.
4. Return a read-only consistency report with confirmed findings, affected REQ
   and task IDs, and the smallest correction. Missing artifacts or unchecked
   boxes are descriptive state, not evidence that implementation or tests fail.
5. Route corrections to the artifact author and independent validation through
   Web Kit's existing roles. This report does not approve a specification,
   implementation, review, release, or CI/CD run. Do not edit source or job state
   and do not launch an additional review pipeline.
