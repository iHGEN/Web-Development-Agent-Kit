---
description: Prepare the bounded implementation plan for Web Kit's independently validated specification.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Apply `.agent-core/rules/workflow.md`. A direct standalone PR request uses
   `.agent-core/rules/pr-creation.md` without this planning stage. Keep SMALL
   and ordinary MEDIUM work on their proportional routes.
2. Reuse the task ID and explicit feature directory. Run
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Read that directory's spec/mapping and the existing task's validation state.
   If formal spec approval is pending or stale, route its authoring result to
   the existing independent Spec Validator; do not claim approval yourself.
3. Read relevant source and project principles. Start from the bundled Web Kit
   `plan-template`, respecting compatible project-local overrides. Write one
   `<feature>/plan.md` that reuses existing owners and proposes the smallest
   coherent implementation chunks with exact paths, REQ IDs, dependencies,
   material compatibility effects, and meaningful checks.
4. Create research, contract, data-model, or validation-guide documents only
   when they resolve an actual implementation need. Keep source facts and
   assumptions distinct. An unresolved consequential decision follows Web
   Kit's existing clarification route; it does not create a second approval
   system or block unrelated authorized work.
5. Attach the current artifacts using
   `node .agent-core/bin/speckit.mjs attach --task-id <id> --feature <directory>`.
   Produce the task breakdown, then hand the coherent plan to Web Kit's
   independent Plan Validator. Preserve current spec approval when the spec is
   unchanged. Do not edit job JSON, self-approve, or run a second orchestrator.
