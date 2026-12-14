---
description: Resolve material ambiguity in the current Web Kit specification using repository evidence.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Follow `.agent-core/rules/workflow.md`. Direct standalone PR creation goes
   straight to `.agent-core/rules/pr-creation.md`; this planning command is not
   a prerequisite. Assigned workers keep their assigned phase.
2. Reuse the task ID and explicit feature directory from the Context Packet.
   Run `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`
   and use that context. Do not read or update a shared current-feature pointer.
3. Read the existing spec, mapping, relevant source, and user constraints.
   Investigate only ambiguity that could materially affect behavior, scope,
   compatibility, contracts, or trust boundaries. Reuse already answered
   questions and reasonable evidence-backed implementation choices.
4. Update the same `spec.md` and `web-kit.json` with resolved decisions. Preserve
   requirement IDs. Ask one concise question only when an unresolved material
   decision requires the user; continue independent authorized work meanwhile.
5. Reattach changed artifacts using
   `node .agent-core/bin/speckit.mjs attach --task-id <id> --feature <directory>`
   and send affected requirements to the existing independent Spec Validator.
   The bridge revises changed registered definitions with audit evidence and
   invalidates affected approval. Preserve existing IDs; do not silently remove
   or rename registered requirements, patch job JSON, or retain stale approval.
   Unchanged current evidence needs no duplicate validation cycle.
6. Report resolved issues, remaining material questions, and the next authorized
   step. Do not introduce a questionnaire quota or an extra readiness gate.
