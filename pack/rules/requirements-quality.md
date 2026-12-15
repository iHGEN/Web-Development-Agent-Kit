# Evidence-Gated Requirements, Quality and Efficiency

Follow .agent-core/rules/workflow.md and .agent-core/rules/efficiency-policy.md first. This rule does not create an extra always-on agent.

## Three independent dimensions (in priority order)
1. **Requirements fidelity** — what was requested, what is in scope, and which numbered acceptance criteria have been verified.
2. **Engineering quality** — executed checks with real exit codes, code review provenance, current-source evidence, and unresolved blockers.
3. **Execution efficiency** — observed tool/token/time metrics and task-local no-progress signals, never an excuse to skip quality gates.

## Planning depth
- SMALL low risk: no formal spec or independent plan validation. PR-bound tasks require a short registered acceptance checklist and declared checks; local-only work can use optional lightweight tracking.
- MEDIUM: brief plan only (3–6 bullets), unless material risk demands more.
- LARGE/high risk: Spec Writer -> independent Spec Validator -> Architect / Plan Validator -> locked/approved plan -> implementation.

When Spec Kit is explicitly enabled, `spec-kit.md` supplies the artifacts within
the existing formal route. Its atomic attachment registers the same spec and
criteria; analysis results and task checkboxes do not grant approval or execution
evidence. SMALL/ordinary MEDIUM work and explicit PR creation keep their routes.

## Formal spec contract
- Store a project-local spec with REQ-### identifiers and testable acceptance criteria.
- Use spec-set, requirement-add, and spec-validate on work-progress.mjs before plan-validate and implementation.
- New formal jobs require independent spec approval. Pre-existing jobs remain readable without retroactively inventing approval.
- Changed spec bytes or requirement definitions invalidate spec/plan approval and prior acceptance and review evidence. Revalidate only affected material scope.
- Job state uses revisioned per-job locks; a long npm check reloads the current job after execution instead of overwriting progress recorded by other processes.
- Lock ownership is published atomically in a directory containing PID, hostname and unique token. Only an owner positively confirmed dead on the local host can be recovered. Recovery atomically renames the abandoned lock into a deterministic nonempty tombstone, preventing competing recoverers from removing a new live lock. Live, foreign-host, old-format, corrupt, or PID-reused locks fail closed. Abandoned tombstones are retained as recovery evidence and must not be deleted automatically while other processes may be contending.
- An abnormal termination while constructing a candidate leaves an unused candidate directory, not a blocking primary lock. If a lock cannot be proven abandoned, manually verify no process is writing the job before cleanup; the kit never steals it on age alone.
- Freshness checks include Git-tracked and non-ignored untracked application/config inputs (MDX, GraphQL, proto, SVG and Dockerfile) with bounded standalone-directory fallback.

## Engineering quality
- Declare relevant required checks with `check-require --script <actual-npm-script>`, then execute them through `check-run --script <name>`. Every declared check must pass for PR readiness; a different passing script cannot substitute for one that did not run.
- For non-npm checks, use `check-require --id regression --command node --arg tests/regression.mjs`, then `check-run --check regression`. Executables and arguments are recorded separately; do not use a shell command string.
- The runner records actual exit status, duration and source evidence. PR-bound evidence also covers the complete Git change set. Check results still need review for relevance and useful assertions; executing a script does not establish behavioral coverage by itself.
- Use requirement-verify --result PASS --check-script test --evidence ... to attach executable verification or --manual with concrete evidence for non-automatable acceptance.
- `--check-script` also accepts a registered external check ID, such as `regression`. Manual acceptance evidence never substitutes for an unexecuted required check.
- PR-bound work uses `code-review.mjs --task-id <id>` for the existing independent review. It launches a fresh read-only provider process and imports the returned report through `quality-review --report <generated-path>`. A caller-supplied reviewer name and PASS statement do not grant PR readiness.
- Formal non-PR jobs retain the existing explicit review-attestation path. Such an attestation is not represented as a newly executed provider review.
- Failed or stale checks, unverified acceptance criteria, stale/incomplete review evidence and material spec drift block required completion. Missing essential evidence is `VERIFICATION BLOCKED`; never mark a skipped test PASS.
- Existing update --review PASS, --build PASS and summary test counters do not substitute for executed formal-quality evidence.

## Reports
- node .agent-core/bin/work-progress.mjs report --task-id TASK-042 — all three dimensions.
- node .agent-core/bin/work-progress.mjs audit --task-id TASK-042 — efficiency policy indicators and measured telemetry (null where unavailable).
- node .agent-core/bin/work-progress.mjs benchmark --task-id TASK-042 --against TASK-041 — only quality-verified completed tasks of the same classification with reported elapsed time.

Meta-work is counted once per planning, routing or prose cycle. Historical jobs without this dedicated counter report an unavailable meta-work ratio instead of inventing a percentage. Requirements-fidelity PASS depends on approved specs and current acceptance evidence, not on an unrelated code-review status.

A percentage is a policy indicator, not a claim that implementation correctness can be reduced to one number. Comparisons are observational and meaningful only for comparable workloads. Completed jobs retain their verification verdict and source digest as of completion; later code changes appear as separate current-source freshness warnings without rewriting historical benchmark eligibility.

## Limits
The quality guard fingerprints bounded source files and PR-bound Git changes. If it cannot verify the snapshot, fail closed. A recorded fresh provider invocation establishes how the review was executed; report validation checks structure, coverage and freshness, not the truth of every model conclusion. Local evidence files are not a tamper-proof security boundary. Keep human review and the configured CI/CD owner; do not force telemetry collection that providers do not expose.
