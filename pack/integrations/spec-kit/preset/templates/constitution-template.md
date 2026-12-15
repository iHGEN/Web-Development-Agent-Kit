# Project principles for Web Kit planning

<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->

This document records existing project principles used by the optional Spec Kit
planning provider. Installation does not adopt new project policies.

## Sources and authority

Use the current user request, applicable project instructions, and
`.agent-core/rules/workflow.md`. Preserve project-owned `AGENTS.md`, `CLAUDE.md`,
other instruction files, and Web Kit's local-instructions preference. Cite the
source of each project principle recorded below; mark unresolved assumptions.
Do not elevate this document above the instructions from which it was derived.

## Recorded project principles

Record only principles established in the repository or explicitly adopted by
the user. Include each principle's source and affected behavior. An empty list
means no additional principles have been recorded, not that invented defaults
should be filled in.

## Workflow ownership

Web Kit owns task classification, independent spec/plan validation,
implementation, verification, review, branch handling, and PR routing. The Spec
Kit provider supplies planning artifacts for LARGE/high-risk work. SMALL and
ordinary MEDIUM tasks retain their existing proportional routes.

Explicit PR creation follows Web Kit's direct PR route. Unfinished planning
artifacts remain visible and do not create another prerequisite for that route.
Conditional requests retain their conditions. A document or checkbox does not
certify implementation, tests, review approval, or CI/CD results.
