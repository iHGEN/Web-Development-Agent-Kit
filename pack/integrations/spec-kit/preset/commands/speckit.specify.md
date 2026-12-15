---
description: Draft one source-backed specification and requirement mapping for an existing Web Kit formal task.
---

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

## Input

$ARGUMENTS

## Workflow

1. Read `.agent-core/rules/workflow.md` and the assigned task. A direct standalone
   PR-creation request uses `.agent-core/rules/pr-creation.md` immediately;
   quoted examples, conditional requests, and worker context retain their
   ordinary meaning. SMALL and ordinary MEDIUM tasks use their existing routes.
2. Reuse the Captain's task ID and explicit feature directory. For a direct
   feature request, use canonical intake once to create/reuse the task and
   choose one scoped directory under `specs/`. Obtain its absolute context with:
   `node .agent-core/bin/speckit.mjs context --task-id <id> --feature <directory> --json`.
   Do not discover a feature from the branch or `.specify/feature.json`, and do
   not change branches or persist a shared current-feature pointer.
3. Inspect minimum relevant source, applicable project instructions, current
   behavior, and existing tests. Read any existing `spec.md` before editing.
   Start from the bundled Web Kit `spec-template` and respect compatible
   project-local template overrides. Preserve the user's scope and non-goals.
4. Write `<feature>/spec.md` with verified evidence, behavior to preserve,
   unique `REQ-001`-style IDs, and independently testable acceptance criteria.
   Resolve ordinary details from current source. Ask only about a material
   decision the available evidence and user authorization cannot settle.
5. Write `<feature>/web-kit.json` with `schema_version: 1`, the exact `task_id`,
   `requirements: [{id, description, acceptance}]`, and `tasks: []` initially.
   Use only those fields. Descriptions and acceptance text must match the spec,
   be nonempty, and be at most 1000 characters each. Preserve stable existing
   IDs and mappings when refining an existing feature.
6. Once the bounded specification is coherent, run
   `node .agent-core/bin/speckit.mjs attach --task-id <id> --feature <directory>`.
   This imports references and requirement definitions, not approval. Route to
   Web Kit's existing independent Spec Validator; do not self-approve or edit
   task-state JSON. Continue into the existing planning route after validation.
