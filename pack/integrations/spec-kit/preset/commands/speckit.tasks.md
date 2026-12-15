---
description: Map the existing Web Kit plan into one dependency-aware task list.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Apply `.agent-core/rules/workflow.md`. Direct standalone PR creation follows
   `.agent-core/rules/pr-creation.md`; assigned workers perform only their phase.
2. Reuse the task ID and explicit feature directory, resolving context through
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Read its existing spec, plan, task list, mapping, and relevant evidence. Do
   not infer the current feature from a branch or shared pointer file.
3. Use the bundled Web Kit `tasks-template`, respecting compatible project
   overrides, to maintain `<feature>/tasks.md`. Use unique `T001`-style IDs and
   `- [ ] T001 ...` rows. Group coherent changes, name exact file paths and REQ
   IDs, record dependencies, and mark parallel work only when independent.
   Include checks required by the changed behavior and existing project rules,
   selecting their actual script or registered check IDs during planning.
   Direct execution results to Web Kit's existing check/requirement records;
   `tasks.md` holds the planned work and completion checkboxes, not a live log.
4. Update `web-kit.json`'s `tasks` array with exactly one
   `{id: "T001", requirements: ["REQ-001"]}` entry per task row. Supporting tasks
   may use an empty requirements array. Use only known REQ IDs and no duplicate
   IDs. Preserve the existing requirement definitions and completed work.
5. Run `node .agent-core/bin/speckit.mjs attach --task-id <id> --feature <directory>`.
   The bridge registers references; it does not turn checkboxes into passing
   tests or acceptance evidence. Keep the existing independent Plan Validator
   and implementation route, reusing approval only while its inputs are current.
6. Return concise execution chunks and affected paths to the Captain. Do not
   create a second task tracker, mandatory polish phase, or self-approval step.
