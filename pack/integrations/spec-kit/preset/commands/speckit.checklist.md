---
description: Write a focused requirements-quality checklist for a Web Kit feature.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Apply `.agent-core/rules/workflow.md`. Direct standalone PR creation takes
   its existing route; it does not require this checklist. Honor the assigned
   worker phase and any explicit conditions on the user's request.
2. Resolve the task's explicit feature directory through
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Read the existing specification and relevant contracts before writing.
3. Create or update only the requested focused checklist under
   `<feature>/checklists/`. Check whether requirements are complete, consistent,
   testable, and supported by current evidence for the requested domain.
4. Unchecked items represent questions for requirements review. Checked items
   represent reviewed requirement quality. Neither represents executed tests,
   completed implementation, independent approval, or readiness to merge.
5. Send any material finding to the existing author/validator route. A checklist
   does not add an automatic STOP-and-confirm gate to Web Kit execution. Continue
   under existing authorization and the canonical workflow.
