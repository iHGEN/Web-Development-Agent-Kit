# Web Kit planning preset

This preset adapts Spec Kit **1.5.0** to the existing Web Kit formal task route.
It supplies compact specification, plan, task, and project-principle templates.
It also replaces the nine core agent commands so implementation and convergence
continue through Web Kit's existing orchestration and evidence model.

Use Web Kit's `speckit setup` command to install it into an existing Web Kit
project. Setup generates and validates files in a separate staging directory;
upstream's `init --force` is not a project installation strategy.

For development, the upstream CLI accepts a local preset during initialization:

```bash
specify init --here --integration codex --script py --non-interactive --integration-options="--events false" --preset /absolute/path/to/preset
```

Run that example in an empty disposable directory. Spec Kit seeds its live
constitution after applying the preset. For an existing disposable Spec Kit
project, `specify preset add --dev /absolute/path/to/preset --priority 5` installs
the preset, but preserves its already existing live constitution.

## Ownership and artifacts

- Web Kit owns classification, independent validation, implementation, actual
  verification, review, branching, explicit PR creation, and completion state.
- This provider serves LARGE/high-risk tasks. SMALL and ordinary MEDIUM tasks
  retain their existing routes.
- The Context Packet supplies a task ID and explicit feature directory. Use the
  `speckit context` helper; commands never select a feature from a branch or
  shared `.specify/feature.json`.
- One feature directory contains `spec.md`, then `plan.md` and `tasks.md` when
  produced. `web-kit.json` maps those artifacts into the existing task state.
  It does not carry approval, check results, or task completion flags.
- Native agent events and the optional Git extension are unnecessary for this
  provider. Their responsibilities stay with Web Kit.

The mapping contract is:

```json
{
  "schema_version": 1,
  "task_id": "TASK-042",
  "requirements": [
    {
      "id": "REQ-001",
      "description": "The requested observable behavior.",
      "acceptance": "The evidence that would establish it."
    }
  ],
  "tasks": [
    { "id": "T001", "requirements": ["REQ-001"] }
  ]
}
```

Requirement IDs use `REQ-` and 3–6 digits; task IDs use `T` and 3–6 digits.
Use 1–100 requirements and at most 500 tasks. Each requirement's nonempty
description and acceptance text is limited to 1000 characters. Every mapped
requirement must occur in `spec.md`; every checkbox task row in `tasks.md` must
have one matching task entry. `tasks` may be empty until a task list is written.
Supporting tasks may map to no requirements. Preserve stable IDs. Reattach a
material clarification to revise its registered description/acceptance with
audit evidence and invalidated approval. Removed or renamed registered IDs are
rejected; never silently erase existing acceptance obligations.

Material spec, plan, or task changes require reattachment and affected
independent validation. Updating only a task's checkbox does not change the
plan or grant requirement verification. Execution results and links belong in
Web Kit's existing check/requirement records, recorded through `work-progress.mjs`
commands. Do not append them to the approved task document, including when an
older template's Evidence section suggested doing so. Preserve that document's
text during execution; no format migration is needed to use the existing records.

## Customization and validation

The templates are intentionally bounded. Read applicable project instructions
and use compatible project-local overrides when planning. Preserve authored
content on subsequent amendments. Do not alter a generated skill directly;
change its preset source and regenerate through the supported setup path.

Every replacement command and the seeded constitution contain
`<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->`. Setup checks this marker so an upstream
warning that skipped preset installation cannot be reported as successful
integration. The marker identifies the preset; it is not approval evidence.

`speckit analyze` reports artifact consistency. `speckit checklist` records
requirements quality. `speckit implement` and `speckit converge` hand work back
to Web Kit. None may self-approve, treat checkboxes as executed tests, add a
second readiness gate, or delay explicitly requested PR creation.

## Local checks

`node tests/speckit-preset-smoke.mjs` checks that the package contains all
declared contribution files using Node alone and explicitly skips upstream
integration tests. To exercise real generation, supply a reviewed 1.5.0 CLI:

```bash
node tests/speckit-preset-smoke.mjs --specify /absolute/path/to/specify
```

That check initializes disposable Codex and Claude projects, checks generated
skills and template resolution, verifies preset removal/reinstallation and
preservation of an authored constitution, and checks that native events and Git
initialization remain absent. It does not invoke an AI model or certify the
quality of a feature produced by an agent.
