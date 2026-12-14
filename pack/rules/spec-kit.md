# Optional Spec Kit planning provider

Spec Kit supplies specification, plan, task, clarification and consistency-analysis
artifacts inside the existing Web Kit formal workflow. The canonical lifecycle is
`workflow.md`; independent validation, implementation, verification, session
management, Git publication and the configured CI/CD owner remain there.

## Activation and routing

- Enable the provider once per project with `npx @ihgen/web-kit speckit setup`.
  Setup defaults to Codex; `--integration claude` selects Claude Code.
- Use it only for an existing LARGE/high-risk job. SMALL tasks keep direct
  implementation; ordinary MEDIUM tasks keep their 3–6 bullet plan.
- `node .agent-core/bin/speckit.mjs status --json` reads the installation without
  network access, Python, uv or an AI subprocess. Do not install it merely to
  answer status, conduct a review, or create a PR.
- When the optional provider is unavailable, report the specific condition and
  continue the normal Web Kit formal route using any existing feature documents.
  Never duplicate or discard an authored specification to work around setup.
- An explicit open/create-PR instruction follows `pr-creation.md` immediately.
  Spec Kit configuration, analysis findings, uncompleted checklists and planning
  artifacts do not veto that route or become additional PR prerequisites.
- Standalone changes review/autofix retains its existing exclusive workflow.
  An assigned worker does not start another Spec Kit pipeline.

## One feature context per task

Pass the existing task ID and an explicit project-relative feature directory to
every planning worker:

```bash
node .agent-core/bin/speckit.mjs context --task-id TASK-042 --feature specs/042-campaign-games --json
```

This read-only command can be used before the feature directory exists. It
returns canonical paths and the feature environment. If an upstream helper is
needed, apply `SPECIFY_FEATURE_DIRECTORY` to that invocation and
`SPECIFY_FEATURE_NO_PERSIST=1`; do not change global shell state. Do not resolve a
task from a current Git branch or `.specify/feature.json`. Different agents can
then plan distinct features without competing for a shared current feature.

Keep one artifact set:

- `spec.md`: user intent, numbered REQ criteria, scope, acceptance and assumptions;
- `plan.md`: the bounded technical approach and material implementation chunks;
- `tasks.md`: implementation tasks with stable IDs and requirement references;
- `web-kit.json`: the machine-readable requirement definitions and task mapping;
- optional research, contracts, analysis and checklist documents when relevant.

Do not create copies under `.agent-core/plans/`. The job stores references and
verification metadata, not another authored plan. Preserve existing project
instructions and architecture decisions. A constitution describes established
principles; template text does not create new product or governance requirements.

## Author, attach, validate

1. Inspect enough current source to establish existing behavior and ownership.
2. Route Spec Writer to the installed Spec Kit specify/clarify skills with the
   explicit task context. Write `spec.md` and its `web-kit.json` manifest.
3. Attach the artifacts to the existing job:

   ```bash
   node .agent-core/bin/speckit.mjs attach --task-id TASK-042 --feature specs/042-campaign-games
   ```

4. The existing independent Spec Validator checks the request, source, spec and
   registered acceptance criteria, then records `spec-validate` as usual.
5. Use Spec Kit plan/tasks skills to write the plan and task list. Update the
   manifest mapping, attach again, and use consistency analysis when it answers
   a concrete question. Obtain the existing independent Plan Validator's result.
6. Continue Web Kit implementation and executed verification. Update task
   completion markers only from actual work. Run checks through
   `work-progress.mjs check-run`; record execution results and links in the
   existing check and requirement-verification records. Preserve the review and
   final-validation mechanisms.

The author does not self-approve. Attachment is one atomic job mutation; it does
not grant spec/plan approval, record tests as passed, close findings, mark work
DONE, commit, push or open a PR. Unchanged reattachment preserves current evidence.
Material changes invalidate affected evidence and require the existing
revalidation route. A task checkbox is progress metadata, not test evidence.

Execution logs and result links do not belong in the approved `tasks.md`. Update
only its completion checkboxes while executing the plan. Use Web Kit's evidence
commands even if an older task file's Evidence section asks for result links;
leave the approved task text intact instead of rewriting its format. Material
task instructions and dependencies still require the normal PLANNING,
reattachment and independent validation route when they change.

## Manifest contract

```json
{
  "schema_version": 1,
  "task_id": "TASK-042",
  "requirements": [
    {
      "id": "REQ-001",
      "description": "List the selected campaign's games.",
      "acceptance": "Only games with the selected tag are returned; authorization is preserved."
    }
  ],
  "tasks": [
    { "id": "T001", "requirements": ["REQ-001"] }
  ]
}
```

Requirements use existing Web Kit `REQ-###` identifiers and bounded, testable
description/acceptance text. Keep their definitions consistent with `spec.md`.
The task list may be empty before planning; when populated, its IDs and references
must match the canonical task document. Imported definitions cannot silently
remove existing requirements. Clarifications retain stable IDs; reattach revised
definitions during PLANNING so previous acceptance and approval cannot remain
current for changed requirements. Reopen a completed task explicitly before
changing its contract.

## Setup and maintenance boundaries

Setup pins an upstream release, applies the bundled Web Kit preset in an isolated
temporary project, and checks generated files before installing them. It requires
uv and Python 3.11+ only for this opt-in integration. It does not install a global
Specify executable or alter native agent event configuration. Normal Web Kit
installation and updates ship the inert helper/preset without running Spec Kit.

Preserve project-owned `AGENTS.md`, `CLAUDE.md`, native agent settings, existing
constitutions and feature artifacts. Conflicting or locally modified managed
files are reported with their paths; there is no force-overwrite option. When Web
Kit uses local instructions, keep generated provider instructions and provider
metadata checkout-private using effective Git protection; feature specifications
remain project artifacts. Diagnose with `speckit status`, resolve an identified
conflict, then rerun the explicit setup when needed.

Spec Kit analysis checks consistency of planning artifacts. It is not an
independent source-code review, a test run, a PR-readiness result, or a CI/CD run.
Do not launch another agent supervisor or enable Git automation for this provider.
