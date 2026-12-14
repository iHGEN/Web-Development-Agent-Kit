# Spec Kit in Web Kit

Web Kit can use GitHub Spec Kit as an optional planning provider for existing
LARGE/high-risk tasks. The provider authors one specification, plan and task set;
Web Kit keeps its task records, independent validators, implementation routing,
verification and PR commands. Ordinary SMALL/MEDIUM work is unchanged.

## Enable it in a project

Update Web Kit to a release containing the integration, then run:

```bash
npx @ihgen/web-kit speckit setup --integration codex
npx @ihgen/web-kit speckit status --json
```

Claude Code is also supported with `--integration claude`. Setup requires `uv`
and its Python 3.11+ runtime. Web Kit pins Spec Kit **1.5.0**, upstream commit
`5e688358d1b016b4ea9ff0c06d463e0a526bdecf`, and uses the bundled `web-kit` preset.
It generates files in a temporary directory, checks every destination, and
installs only the provider's managed files. It does not replace project-owned AI
instructions or native event settings and does not install a global CLI.

This increment selects one integration per project. Switching a managed
installation to another integration reports a conflict instead of leaving two
different generated command sets active.

An existing constitution is retained. A conflicting upstream installation or a
customized managed file is reported before changes are copied. Resolve the
reported paths deliberately; there is no overwrite flag. Repeating setup on an
unchanged installation is supported. Ordinary Web Kit updates preserve the
provider's opt-in state and feature documents without downloading Spec Kit again.

`speckit status` performs a read-only inspection. It does not install Web Kit or
Spec Kit and requires no Python, uv, network or AI process. `--project <path>`
selects an installed project for all provider commands. Normal Web Kit commands
remain Node/npm-only when the optional tools are unavailable.
The standard `doctor` command also displays the optional provider's status;
provider problems do not block the base Web Kit health check.

Local-instructions mode keeps the provider's generated instructions and metadata
private to that checkout. Feature specs and plans remain ordinary project
artifacts; local mode is not a request to hide product requirements from a team.
Provider setup in local mode requires a Git checkout so its exclusions can be
verified before enabling it.

## Plan a feature

Start or reuse the normal formal job and define its scope as required by the
existing workflow. The task ID below is an example:

```bash
node .agent-core/bin/work-progress.mjs start --task-id TASK-042 --classification LARGE --title "Campaign games by tag" --pr-bound
npx @ihgen/web-kit speckit context --task-id TASK-042 --feature specs/042-campaign-games --json
```

Tell the planning agent to use that task and feature directory. With Codex, the
generated skills are `$speckit-specify`, `$speckit-clarify`, `$speckit-plan`,
`$speckit-tasks` and `$speckit-analyze`. Use the syntax exposed by the selected
integration in its chat, not as terminal commands.

The shipped preset uses these stages inside the existing Web Kit lifecycle:

| Stage | Artifact or evidence |
| --- | --- |
| Current-source discovery | Existing behavior, affected contracts and explicit non-goals |
| Specify and clarify | `spec.md` plus numbered acceptance criteria in `web-kit.json` |
| Attach and independent spec validation | Existing job references and `spec-validate` evidence |
| Plan and tasks | `plan.md`, `tasks.md` and requirement/task mapping |
| Attach and independent plan validation | Current planning snapshot and existing `plan-validate` evidence |
| Web Kit implementation and verification | Real changes, executed checks and independently reviewed results |

Attach the authored documents before validation:

```bash
npx @ihgen/web-kit speckit attach --task-id TASK-042 --feature specs/042-campaign-games
```

The feature directory holds one authoritative set of documents. There is no
second copy under `.agent-core/plans/`. Before the plan exists, attachment needs
the spec and manifest; later attachment adds the plan/task references. A compact
manifest is shown in [the provider rule](../pack/rules/spec-kit.md#manifest-contract).
The author creates the manifest from the actual acceptance criteria and keeps it
consistent with the documents; the importer does not infer requirements from prose.

Explicit task context allows concurrent agents to plan separate features. The
context command returns `SPECIFY_FEATURE_DIRECTORY` and
`SPECIFY_FEATURE_NO_PERSIST=1` for any upstream helper invocation. Provider prompts
use the exact feature directory, not Git branch heuristics or a shared current
feature file.

## Changes and evidence

Attachment validates the complete contract before one revision-checked job write.
An unchanged import is idempotent. Material spec or requirement changes reset the
affected approvals and acceptance evidence; plan and task changes require the
existing plan revalidation. Completion checkbox changes alone are progress
metadata. They cannot make tests pass, approve a review or mark a requirement
verified. Existing findings and check history remain available.

Record execution evidence in the existing Web Kit task record rather than adding
run results to `tasks.md`. For example, if the plan selects the project's existing
`test` npm script:

```bash
node .agent-core/bin/work-progress.mjs check-run --task-id TASK-042 --script test
```

That command executes the check and records its actual outcome. Registered
non-npm checks use `--check <check-id>` instead. Record acceptance evidence and
result links through `requirement-verify` after the corresponding checks establish
the criterion; task checkboxes alone cannot establish verification. These records
allow the normal IMPLEMENTING-to-TESTING transition without changing the approved
plan. During execution, only completion checkboxes change in `tasks.md`.

The same evidence destination applies to task files made from older templates
whose Evidence section requested result links. Keep their approved text intact
and record new results through Web Kit; no task-format rewrite is needed.

Clarify material changes during PLANNING and reattach them using the same stable
REQ IDs. Existing requirements are not silently removed. DONE jobs require the
normal explicit reopen operation. The existing independent validators remain
responsible for intent fidelity, scope and evidence.

## PRs, reviews and CI/CD

Explicit PR creation continues to use:

```bash
npx @ihgen/web-kit pr
```

It does not require Spec Kit setup, passing analysis, complete checklists or an
attached plan. The PR reports actual findings and check state. Standalone
review/autofix retains its own existing route, and the configured CI/CD owner
(including Dot) is unchanged. Spec Kit's implement/converge entry points delegate
to Web Kit rather than launching a second workflow.

## Verification

Run the focused integration suites from the Web Kit source checkout:

```bash
npm run test:speckit
```

The default setup suite uses a controlled generator to test conflict and rollback
paths. Its optional real-upstream case and the two real preset cases are reported
as skipped when no Specify executable is supplied. To run those cases against a
separate checkout of the pinned upstream release, pass its executable explicitly:

```bash
node tests/speckit-setup-smoke.mjs --specify /absolute/path/to/spec-kit/.venv/bin/specify
node tests/speckit-preset-smoke.mjs --specify /absolute/path/to/spec-kit/.venv/bin/specify
```

These tests do not claim that an AI authored or implemented a feature, or that
remote CI/CD ran. Native Windows/macOS behavior must be verified in those
environments before making a platform acceptance claim.

## Upstream references

- [Pinned Spec Kit release](https://github.com/github/spec-kit/releases/tag/v1.5.0)
- [Existing-project adoption](https://github.com/github/spec-kit/blob/v1.5.0/docs/how-to/existing-projects.md)
- [Preset customization](https://github.com/github/spec-kit/blob/v1.5.0/docs/how-to/customization.md)
- [Codex integration](https://github.com/github/spec-kit/blob/v1.5.0/docs/integrations/codex.md)
