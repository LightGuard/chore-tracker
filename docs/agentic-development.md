# Agentic development

This guide describes a disciplined local workflow for coding agents, including
agents orchestrated as separate planner, investigator, implementer, verifier,
or reviewer roles. It supplements `AGENTS.md`; it does not override it.

The GitHub issue is the work contract. Repository code, tests, and architecture
documentation establish the technical constraints. When these disagree, stop
and surface the conflict rather than guessing.

## Operating principles

1. **Issue-scoped changes.** Implement only the issue's accepted outcome and
   acceptance criteria. Put adjacent discoveries in follow-up issues.
2. **One coordinated writer.** Use one primary implementer for shared files and
   integration. Parallel agents may investigate or work on genuinely disjoint
   files, but must not independently edit the same files or race to commit.
3. **Plan before editing.** Inspect the repository and current worktree, identify
   the affected vertical slice, and state the verification plan.
4. **Preserve invariants.** Follow `AGENTS.md`, architecture tests, migration
   rules, immutable-history rules, and security boundaries.
5. **Verify behavior, not just code shape.** Tests must exercise the requested
   behavior. Do not weaken, delete, or rewrite tests merely to make a change pass.
6. **Report evidence.** Distinguish checks actually run from checks not run, and
   include failures and environmental limitations.

## Local session startup

1. Confirm the repository root and inspect `git status --short --branch`.
   Preserve pre-existing user changes; do not reset, clean, stash, or overwrite
   them without permission.
2. Read `AGENTS.md`. Then read the issue, `CONTRIBUTING.md`, and the relevant
   guides, especially `docs/architecture.md` and `docs/development.md`.
3. Confirm the current branch and issue association. Do not switch branches or
   discard work without checking the worktree first.
4. Inspect the relevant implementation and tests before proposing changes.
5. Summarize the issue, constraints, affected areas, uncertainties, and a
   concise implementation and verification plan.
6. Ask before proceeding when a decision falls under the stop-and-ask rules in
   `AGENTS.md), or when the issue is materially ambiguous.

## Recommended agent roles

Use roles only when they reduce uncertainty or provide independent verification.
A single agent can perform all steps for small changes.

| Role | Responsibility | Expected output |
| --- | --- | --- |
| Planner / coordinator | Owns issue scope, sequencing, and integration; does not delegate product decisions | Short plan, task boundaries, final status |
| Repository investigator | Traces existing behavior, layers, invariants, and relevant tests; read-only by default | File/line references, current behavior, risks, suggested test locations |
| Implementer | Makes the scoped change and adds or updates tests and docs | Focused code changes and a summary of decisions |
| Verifier | Independently maps acceptance criteria to tests and runs relevant checks; read-only by default | Criterion-by-criterion evidence and gaps |
| Reviewer | Reviews the diff for correctness, scope, regressions, and invariant violations; read-only | Findings ordered by severity, or explicit no-findings statement |

### Delegation rules

- Give every subagent the issue text, acceptance criteria, relevant repository
  instructions, and a narrowly defined task.
- Ask investigation, verification, and review agents not to edit files.
- Assign implementation ownership explicitly. Do not have multiple agents
  implement the same vertical slice concurrently.
- Parallelize only work with clear file or module boundaries and low integration
  risk. The coordinator owns integration and resolves conflicts.
- Subagents report findings and evidence; the coordinator remains accountable
  for the final diff, tests, and issue scope.
- Do not treat an agent's claim that a check passed as evidence unless its
  command and result are available.

## Implementation loop

### 1. Establish a baseline

Record the starting branch and worktree state. Identify existing failures or
uncommitted changes that are unrelated to the issue. Do not attribute baseline
failures to the change.

### 2. Trace the vertical slice

Follow the behavior from the user-facing entry point through the API, application
service, persistence adapter, and back again as applicable. Find the closest
existing tests and domain documentation. Avoid introducing a new abstraction
until the existing boundaries have been understood.

### 3. Implement the smallest coherent change

- Work in the layer responsible for the behavior.
- Keep route handlers free of SQL and transaction management.
- Keep application services independent of FastAPI and concrete persistence.
- Add a forward-only migration when schema changes are required; never edit an
  applied revision.
- Never mutate protected historical rows or weaken their database triggers.
- Add backend tests for behavior changes and frontend Vitest or Playwright
  tests for user-visible behavior, as appropriate.
- Update user-facing and operational documentation in the same change.
- Keep unrelated formatting and refactoring out of the diff.

### 4. Verify incrementally

Run focused tests while developing, then run the applicable repository quality
gates from `AGENTS.md`. For browser behavior, use the isolated Playwright
environment documented there. Do not point browser tests at a development
database.

Map each acceptance criterion to one or more tests or explicit manual checks.
If a criterion cannot be verified, explain why; do not imply it passed.

### 5. Review the final diff

Before completion:
- Inspect `git diff --check` and the complete diff.
- Confirm every changed file supports the issue.
- Look for missing negative, boundary, permission, and persistence cases.
- Check that no secrets, local databases, generated artifacts, or unrelated
  files entered the change.
- Run documentation link checks when documentation changes.
- Resolve reviewer findings or explicitly report accepted limitations.

### 6. Report completion

Provide:
- A concise summary of behavior changed.
- The acceptance criteria addressed.
- Tests and quality gates actually run, with results.
- Checks not run and the reason.
- Any remaining risks, follow-up issues, or decisions.

Do not claim the issue is complete if required acceptance criteria or required
quality gates remain unverified.

## Suggested sequence for a delegated change

For a medium-sized issue, a useful sequence is:

1. **Investigator:** trace current behavior and report affected code, tests,
   invariants, and edge cases. No edits.
2. **Planner:** turn the investigation into a small ordered plan and identify
   parallelizable tasks. The coordinator resolves uncertainties before coding.
3. **Implementer:** implement one coherent vertical slice, including its tests
   and documentation. Other agents do not edit the same files.
4. **Verifier:** independently check acceptance criteria and run focused and
   required tests. No edits.
5. **Reviewer:** inspect the complete diff for scope, correctness, and invariant
   violations. No edits.
6. **Coordinator:** address findings, run final gates, and report evidence.

For small changes, combine roles rather than creating overhead. For high-risk
changes, add explicit design review before implementation and require the
maintainer's decision where `AGENTS.md` says to ask.
