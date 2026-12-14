---
description: Continue the current feature through Web Kit's existing implementation and verification route.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Handoff to Web Kit

1. Read `.agent-core/rules/workflow.md` and reuse the active task/phase. A direct
   standalone instruction to open a PR follows `.agent-core/rules/pr-creation.md`
   immediately. Preserve findings, task states, and explicit conditions.
   Quoted instructions and an assigned worker's original-request context do not
   trigger publication or restart the workflow.
2. Resolve the exact task and feature context, when the task uses this provider:
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Pass canonical spec/plan/tasks paths and requirement mappings to Web Kit's
   current implementer. Do not infer a feature from a shared pointer or branch.
3. Continue the existing Web Kit implementation route with its scope protection,
   current independent approvals when required, relevant checks, and evidence
   tracking. Assigned workers perform their phase without creating another job,
   invoking another workflow wrapper, or changing provider supervision.
4. Incomplete planning checklists create no extra STOP-and-confirm step. Resolve
   consequential missing information under the existing workflow and reuse
   authorization already supplied. Never mark an unchecked item complete merely
   to remove a warning.
5. Update only completion checkboxes in `tasks.md` as work is performed. Run
   checks with `work-progress.mjs check-run` and record actual verification and
   result links in Web Kit's requirement/check records. Use those records even
   when an older task template asks to append evidence to `tasks.md`; do not
   rewrite an approved task document just to update its format. Task instructions
   and dependencies remain approved planning inputs. Task ticks do not certify
   tests or code review. Dot retains CI/CD ownership. Do not dispatch GitHub Actions.
