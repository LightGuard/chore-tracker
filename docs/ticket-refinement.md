# Ticket refinement

This guide defines how to turn an idea, bug report, or operational concern into
an implementation-ready GitHub issue. Refinement is a collaborative activity
between the maintainer and the person or agent proposing the work. The issue is
the source of truth once implementation begins.

The goal is not to make every issue long. Capture enough verified information
that an engineer can implement and test the requested outcome without inventing
requirements.

## Principles

- Start with the problem and desired outcome, not a proposed implementation.
- Ask focused clarification questions when an answer could materially change
  behavior, scope, data, security, or acceptance.
- Do not silently convert assumptions into requirements. Label assumptions and
  unresolved decisions explicitly.
- Prefer observable behavior and testable acceptance criteria over prescriptions
  for internal code structure.
- Keep one coherent outcome per issue. Split independent outcomes or work that
  can be reviewed and released separately.
- Respect the project's documented architecture and invariants. A ticket does
  not authorize weakening them by implication.
- Keep the issue concise. Omit sections that do not apply rather than filling
  them with boilerplate.

## Refinement workflow

### 1. Classify the request

Identify whether the request is a feature, bug, maintenance task, or
documentation change.

For a bug, establish:
- The affected workflow and user-visible impact.
- Reproduction steps and relevant conditions.
- Actual behavior versus expected behavior.
- Whether the behavior is a regression and, if known, the last working version.
- Relevant logs or diagnostics, with secrets and personal data removed.

For a feature, establish:
- Who needs the capability and in what situation.
- The problem it solves and the outcome that indicates success.
- The important user journeys and alternate or failure paths.

For maintenance or documentation, establish the current limitation and the
specific result expected from the change.

### 2. Discover requirements through clarification

Read the relevant project documentation and inspect the affected behavior
before finalizing the issue. Ask one focused question at a time when possible.
Prioritize questions that resolve:

- Actors, permissions, and affected workflows.
- Triggering conditions, timing, and state transitions.
- Expected behavior for missing, duplicate, invalid, or conflicting data.
- Whether behavior applies to existing records or only new records.
- Persistence, history, audit, and migration implications.
- User interface feedback and recovery behavior.
- Compatibility, configuration, and deployment implications.

Do not ask questions whose answers are already established by repository
documentation or prior decisions available in the project context. Do not make
the user decide implementation details unless a genuine product or
architecture tradeoff requires it.

### 3. Investigate feasibility and constraints

Before calling a ticket ready:
- Identify the relevant application layers, routes, services, adapters,
  persistence, frontend areas, and tests.
- Read `AGENTS.md`, `docs/architecture.md`, and the relevant domain guide.
- Identify applicable invariants, especially immutable history, forward-only
  migrations, single-writer SQLite operation, authentication boundaries, and
  theme/presentation separation.
- Identify dependencies on other issues or external systems.
- Flag any change that needs an explicit maintainer decision.

Do not prescribe a speculative design when repository investigation is needed.
Record a confirmed constraint or a small set of viable choices instead.

### 4. Write observable acceptance criteria

Acceptance criteria describe conditions that can be demonstrated or tested.
Use numbered statements with one independently verifiable outcome per item.

Good criteria:
- Name the actor and triggering condition where relevant.
- Describe the resulting visible or persisted behavior.
- Cover important boundary and failure cases.
- Specify authorization and data-integrity expectations when applicable.
- Avoid implementation details unless the implementation itself is a required
  contract.

Include a test expectation for each meaningful behavior. Criteria should be
specific enough that a reviewer can determine pass or fail without interpreting
the author's intent.

### 5. Bound the work

State what is included and, when ambiguity is likely, what is explicitly
excluded. Capture:
- In-scope workflows and affected interfaces.
- Out-of-scope behavior and adjacent features intentionally deferred.
- Relevant data and migration expectations.
- Compatibility or rollout considerations.
- Dependencies and ordering constraints.

Split a ticket when it combines independently useful outcomes, crosses unrelated
workflows, or cannot be implemented and reviewed as one coherent change. Keep
tightly coupled backend, frontend, migration, and test work together when they
are all necessary for the same user-visible outcome.

### 6. Review readiness

A ticket is ready for implementation when:
- The problem and desired outcome are clear.
- Material product questions have answers, or are explicitly marked as decisions
  required before implementation.
- Acceptance criteria are observable and testable.
- Scope and non-goals are clear enough to prevent adjacent work.
- Relevant architecture constraints and data implications are recorded.
- Dependencies are identified.
- The likely verification approach is understood.

If a material decision remains unresolved, do not label the ticket ready. Either
ask the question or make the dependency explicit.

## Issue structure

Use this structure as a guide, not a mandatory form. Include only relevant
sections.

```markdown
## Problem
What is happening today, and why does it matter?

## Desired outcome
What should be possible or different when this is complete?

## User experience / behavior
Describe the relevant workflow, actors, conditions, and state transitions.

## Acceptance criteria
1. Given ..., when ..., then ...
2. ...

## Scope
- Included:
- Excluded:

## Constraints and implementation notes
- Relevant architecture or data invariants:
- Migration / compatibility considerations:
- Dependencies:

## Verification
- Expected backend, frontend, integration, or browser coverage:
- Relevant quality gates or manual checks:

## Open decisions
- None, or list decisions that must be resolved before implementation.
```

## During implementation

- Treat the accepted issue and its acceptance criteria as the work contract.
- If investigation reveals a contradiction, missing material requirement, or
  invariant conflict, stop and ask rather than silently redefining the ticket.
- Do not add adjacent improvements. Record them as separate follow-up issues.
- If a requirement must change, agree on the change and update the issue before
  proceeding.
- Close the loop by reporting the implementation, tests run, and any
  limitations or deferred work.
