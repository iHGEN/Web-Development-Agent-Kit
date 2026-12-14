---
description: Assess remaining feature work using Web Kit's current evidence and existing verification route.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Handoff to Web Kit

1. Read `.agent-core/rules/workflow.md`. A direct standalone PR-creation request
   uses `.agent-core/rules/pr-creation.md`; preserve findings and unmet checks.
   Keep assigned workers in their phase and honor explicit request conditions.
2. Reuse the active task and explicit feature context from
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Read the current diff, relevant results, canonical artifacts, and Web Kit's
   requirement/review evidence. Inspect only the affected surface.
3. Identify remaining requested behavior, confirmed regressions, or missing
   verification. Return those to the current Web Kit implementation/test/review
   route. Reuse unchanged current evidence; do not create a second review or
   iterative convergence engine.
4. Report actual completion state and material limitations. Neither consistent
   documents nor all checked task rows can establish approval, successful tests,
   or CI/CD. Only Web Kit's normal evidence-backed completion path may mark the
   task DONE; this command does not write approval or task-state JSON.
5. Continue authorized work until its existing completion conditions are met.
   Do not dispatch GitHub Actions or take over Dot's CI/CD role.
