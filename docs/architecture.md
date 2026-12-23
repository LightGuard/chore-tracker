# Architecture

Chore Tracker is a single-household web application. It deliberately uses one
process and one SQLite database so the deployment stays small enough to operate
on a homelab. This guide explains the system boundaries, data model, and
invariants. Operational procedures live in [Operations](operations.md).

## System context

```text
+-------------+       HTTPS        +-----------------------+
|  Browser    | -----------------> | nginx (frontend image)|
| React app   |                    | - serves static assets|
+-------------+                    | - proxies /api,       |
                                   |   /health, /health/*  |
                                   +-----------+-----------+
                                               |
                                               v
                                   +-----------------------+
                                   | FastAPI + Uvicorn     |
                                   | one process, one      |
                                   | weekly rollover owner |
                                   +-----------+-----------+
                                               |
                                               v
                                   +-----------------------+
                                   | SQLite file           |
                                   | catalog, assignments, |
                                   | completions, reports, |
                                   | token ledger/rewards, |
                                   | administrators        |
                                   +-----------------------+
```

In development, Vite replaces nginx and proxies `/api` to
`http://127.0.0.1:8000`. In Compose and Kubernetes, nginx serves the built
frontend and proxies `/api` and the health endpoints to the API.

The API is not published directly in the Docker deployment. The single
browser-facing port serves the frontend, API proxy, and health endpoints.

## Design constraints

- **One household, no child accounts.** Profile selection is a convenience for
  a shared device, not authentication. Child-facing endpoints are intentionally
  unauthenticated.
- **Exactly one backend process.** SQLite permits one writer, and the API
  process owns the rollover scheduler. Do not run multiple Uvicorn workers, add
  a backend autoscaler, or run two backend replicas against one database file.
- **Forward-only schema history.** Alembic migrations are explicit and applied
  before the API starts. The application never migrates on startup, and
  readiness fails until the schema head matches.
- **History is immutable.** Assignments, their checklist snapshots, completion
  history, one-day chore claims, weekly reports, report reward records, token
  ledger rows, reward redemption audit events, and reward redemption snapshots
  are protected by database triggers. Catalog edits never rewrite past weeks,
  and ledger rows are corrected only by appending a new entry.
- **Presentation is separate.** Themes read existing data and persist only a
  per-identity theme preference. No theme changes assignment, completion,
  report, authentication, token, or redemption behavior.

## Backend layers

The backend follows a ports-and-adapters structure. Architecture tests enforce
the dependency direction.

| Layer | Location | Responsibility |
| --- | --- | --- |
| API | `src/chore_tracker/api/routes/` | HTTP endpoints, request validation, response mapping, dependencies |
| Application | `src/chore_tracker/application/services/` | Business rules, use cases, scheduling policy, domain errors |
| Adapters | `src/chore_tracker/adapters/sqlite/` | SQLite queries, transactions, readiness probes |
| Configuration | `src/chore_tracker/config.py` | Typed environment, secret-file loading, environment validation |
| Composition | `src/chore_tracker/main.py` | Wires services into FastAPI application state |
| Entry point | `src/chore_tracker/__main__.py` | Runs Uvicorn with the configured host, port, and development reload |

The `api` layer must not reach into SQLite directly, and the application layer
must not import FastAPI. The migration tests and architecture tests in
`tests/architecture/` guard both rules.

## Frontend structure

The frontend is React 19, TypeScript, Vite, and the ReShaped component library.
React Router provides browser routes:

| Route | Purpose |
| --- | --- |
| `/` | Child profile selection, current assignment, checklist, completion history, and the Chores / Rewards switch with token balance, reward requests, and ledger history |
| `/admin` | First-run setup, passkey sign-in, family/chore management, administrator invitation |
| `/admin/tokens` | Administrator-only tokens and rewards workspace: balances, ledger, reward catalog, redemption queue, and reasoned adjustments |
| `/admin/reports` | Administrator-only report history |
| `/admin/reports/:weekStart` | Administrator-only report detail with entry pagination |
| `/admin/enroll#token=...` | Second-administrator passkey enrollment |

The family and administrator theme contexts are separate. A child's saved theme
never affects signed-in administrator screens, and an administrator's theme
never affects family screens. See [Themes](themes.md).

Browser storage is limited to convenience:

- `chore-tracker.theme.last-child` restores the last child only after that child
  has a saved theme.
- `chore-tracker.theme.child.<id>` and `chore-tracker.theme.admin.<id>` cache
  the last known theme per identity.
- `chore-tracker.theme.last-theme` is a bootstrap mirror used before React
  paints.

Server responses reconcile the cache. An unset or unavailable theme falls back
to Homestead in the frontend; the API stores and returns the raw value.

## Data model

All timestamps are stored as UTC text. Local dates are ISO calendar dates in
`CHORE_TRACKER_REPORT_TIMEZONE`. Token ledger rows keep both: `created_at` is the
UTC timestamp of insertion, while `activity_date` is the household-local date
used for reporting (the completion date for chore awards and the local creation
date for every other transaction).

### Catalog and identity

| Table | Purpose |
| --- | --- |
| `administrators` | Administrator email, active flag, and saved theme |
| `administrator_passkey_credentials` | WebAuthn credential ID, public key, signature counter, and transport metadata |
| `administrator_sessions` | Hashed opaque session tokens with expiry |
| `authentication_challenges` | One-use registration/authentication challenges with expiry |
| `administrator_enrollment_tokens` | One-use second-administrator invitation tokens |
| `family_members` | Deactivatable child profiles, saved theme, and optional date of birth |
| `chores` | Deactivatable chore catalog entries with a reward-neutral 0-10 weight, a non-negative integer `token_value` (default 0), a nullable classification (`primary`, `secondary`, or `tertiary`; `NULL` means unclassified), and an optional minimum age (`NULL` means no minimum) |
| `chore_checklist_items` | Ordered, deactivatable checklist definitions with a required/optional flag |
| `rewards` | Mutable reward catalog entries with a non-empty name, description, positive integer token cost, active flag, and sort order |
| `reward_redemptions` | Current child reward-request projection with immutable request snapshots (name, description, cost), lifecycle status, timestamps, decision reason, and acting administrator |
| `reward_redemption_events` | Append-only audit events for each redemption state transition with administrator actor, optional reason, and UTC timestamp |
| `token_transactions` | Append-only integer ledger rows for `chore_award`, `reward_redemption`, `admin_adjustment`, and `redemption_refund` entries; balances are derived only by summing `amount` |

No private key material is stored. A passkey's private key stays with the
authenticator.

The `chores.classification` column holds `primary`, `secondary`, or
`tertiary`, and is nullable. A `NULL` value means the chore was never
classified. The migration that adds the column leaves every pre-existing chore
unclassified and rewrites no chore, assignment, or snapshot row, so an upgraded
household sees its chores skipped until an administrator classifies them.

The `family_members.date_of_birth` column holds an optional ISO calendar
date, and `chores.minimum_age` holds an optional whole-number age from 0
to 120. Both are nullable: the migration that adds them rewrites no row, so
an upgraded household keeps today's eligibility until an administrator sets
values. Age is always calculated from the date of birth on the local
generation date in `CHORE_TRACKER_REPORT_TIMEZONE`; it is never stored. A
child with no date of birth stays eligible for chores without a minimum age
and is skipped only when a minimum age is set. Catalog edits affect weeks
generated afterwards only; existing assignments and snapshots are unchanged.
See [minimum-age eligibility](weekly-rotation.md#minimum-age-eligibility).

### Assignment and completion history

| Table | Purpose |
| --- | --- |
| `assignment_rotation_state` | The immutable rotation anchor: the first generated Monday |
| `weekly_assignment_generations` | Which weeks have been generated and their anchor |
| `weekly_assignments` | One immutable assignment per child and week, including chore name/description/weight snapshots and a nullable `chore_token_value_snapshot` |
| `assignment_checklist_items` | Ordered checklist label and required/optional snapshots for an assignment, optionally linked to a source catalog item |
| `daily_checklist_completions` | One row per assignment checklist item and local calendar date |
| `daily_chore_claims` | Immutable one-day claim records for active chores the weekly rotation left unassigned, including chore name/description/weight snapshots and a nullable `chore_token_value_snapshot` |
| `daily_chore_claim_completions` | One append/update-only row per claim holding its done state; never deleted |

The assignment tables are protected against updates and deletes. The
`source_checklist_item_id` link is informational: removing a catalog item sets
only that link to `NULL`; the snapshot label and completion rows remain.

Token snapshot columns are deliberately nullable with no default.
Assignments and claims created before the token economy keep `NULL`, which means
the row predates tokens and is permanently ineligible for automatic awards. New
assignment/claim writes copy the live `chores.token_value` at that moment. Live
chores default to `token_value = 0`; zero means ordinary family responsibility
and never creates a ledger entry. Catalog edits after a snapshot are copied only
into later generated weeks or new claims.

### Token economy

- A child's balance is **never stored**; it is `SUM(token_transactions.amount)`
  for that child. A before-insert trigger rejects any ledger insertion that
  would push that sum below zero, and adapters recheck affordability first to
  return a useful domain conflict.
- Ledger rows are immutable and cannot be deleted. Each row has a unique
  `idempotency_key`; automatic chore awards use
  `chore_award:{source_type}:{source_id}:{YYYY-MM-DD}`, redemption effects use
  `reward_redemption:{redemption_id}:charge` and
  `reward_redemption:{redemption_id}:refund`, and administrator adjustments use
  `admin_adjustment:{uuid}`.
- Automatic awards are evaluated only inside the existing checklist/claim
  completion write transactions. A qualifying day follows the existing
  `is_complete` rule (at least one checklist snapshot exists and every required
  item is complete; optional items never block). Zero-item checklists never
  qualify, and zero/`NULL` token snapshots insert nothing. Once written, an
  award is never reversed or duplicated by unchecking, rechecking, a retry, or
  a takeover; only a new administrator adjustment can correct a balance.
- Reward name, description, and cost are snapshotted at request time. Editing or
  deactivating the catalog reward never rewrites a request. A partial unique
  index allows at most one `pending` request per child and reward.
- Redemptions move through `pending -> approved -> fulfilled -> rejected`,
  `approved -> cancelled`, and `fulfilled -> refunded`. Approval charges the
  snapshotted cost once after rechecking current affordability; cancellation and
  refund both use the same `:refund` key so an approved or fulfilled request can
  never be refunded twice. Repeating the current-state operation returns the
  current record with no new ledger row or event; other stale transitions are
  conflicts. Projection updates and their audit event are committed in one
  `BEGIN IMMEDIATE` transaction.
- Deactivated children retain all ledger and redemption history but cannot start
  child actions or receive automatic awards. Administrators may still resolve a
  redemption that was pending when the child was deactivated.
- Token rewards are distinct from weekly-report reward flags. Report rewards are
  append-only audit marks on immutable report entries; they do not create token
  transactions, and token awards/charges/refunds never modify report snapshots
  or their reward flags.
- Administrator adjustments require a non-zero signed integer amount and a
  trimmed reason, and are appended as `admin_adjustment` rows with the acting
  administrator recorded. Corrections never edit or delete earlier ledger rows.

Completion rows are constrained to the assignment's Monday-Sunday week by
database triggers. Reads do not create completion rows. A date with no saved
row is `not_yet_recorded` in history and `not_recorded` in derived statistics.
Derived statistics, including weighted weekly standings and the family-wide XP
ranking, are computed per request from these rows. XP uses each assignment's
immutable `chore_weight_snapshot` and Quest's documented mapping, never the live
chore catalog; see [the Quest XP mapping](themes.md#quest-xp-mapping). Derived
values are never persisted and never rewrite display ordering.

One-day claims are separate from the weekly assignment tables. A claim names an
active Primary chore, a child, and one local date inside the week; the unique
`(chore_id, claim_date)` constraint makes competing claims safe, and claim rows
are protected against updates and deletes. From 20:00 local time, a chore
weekly-assigned to another active child that is not done today can also be
claimed as a one-day takeover. Claims never create or modify a weekly
assignment, so the rotation and report snapshots keep their current shape.

Marking a claim done writes one append/update-only row in
`daily_chore_claim_completions`; the row can be toggled but never deleted (and
only for the current local date). The claim's weight snapshot then contributes
to the claimant's derived weighted XP for that day, so the child who took over
another child's undone chore earns the XP and the original child's day stays
incomplete. Once such a takeover exists, the original child's checklist writes
for that chore and date are rejected, so the same chore cannot be completed
twice. Claims never write weekly checklist completion rows and are not included
in completion history, weekly day states, or weekly reports.

### Weekly reports

| Table | Purpose |
| --- | --- |
| `weekly_reports` | One immutable report per week with family-wide totals and timestamps |
| `weekly_report_entries` | Per-assignment snapshot: child name, chore name/description, weekly totals |
| `weekly_report_days` | Seven `complete` or `incomplete` statuses per entry |
| `weekly_report_rewards` | One append-only reward audit record per report entry: timestamp and acting administrator |
| `report_deliveries` | Reserved durable per-administrator delivery state; email delivery is optional and not implemented in the MVP |

A report is generated from persisted assignment snapshots and completion rows,
not from the current catalog. It is written in one transaction. Reports and all
descendant rows are immutable. Only finalized reports are readable through the
API.

Reward tracking lives outside the report snapshot. A reward row is inserted at
most once per report entry, records the timestamp and the acting administrator,
and is protected against updates and deletes. Marking a reward never rewrites
report data, so existing report and audit behavior stays compatible. This
report reward flag is an audit record only: it is not a token award, does not
change token balances, and is never read or written by the token economy.

### Rollover state

| Table | Purpose |
| --- | --- |
| `weekly_rollover_state` | Single-row durable checkpoint: newest week whose report and assignments both committed |

The checkpoint cannot move backwards or be deleted. This is what makes missed
Mondays recoverable after a restart.

## Invariants

These contracts are enforced in code, tests, and database triggers.

1. **Assignment snapshots are immutable.** Chore name, description, weight,
   checklist labels, and order remain as assigned even after catalog edits or
   deactivation.
2. **Completion history is append/update-only per item and date.** Unchecking
   one item does not remove other items' records or other dates.
3. **Report snapshots are immutable.** Repeated generation for a week returns
   the existing report; it never replaces data.
4. **Completion dates stay inside the assignment week.** The database rejects
   out-of-week rows. A day is complete when its required snapshot items are
   complete; optional items are tracked but never block completion.
5. **The rotation anchor never changes.** Later weeks use the original anchor
   and the then-current active catalog.
6. **The rollover checkpoint advances only after both steps commit.** A failure
   leaves earlier committed work readable and safely retryable.
7. **A week is generated at most once.** Unique constraints and idempotent
   service behavior prevent duplicate assignments and reports, whether the week
   was generated manually or by the rollover.
8. **Unknown or retired theme ids never block use.** The frontend falls back to
   Homestead; the API returns the raw stored value.
9. **Report rewards are append-only.** At most one reward audit row exists per
   report entry. The first marking is preserved, and the database rejects
   updates and deletes.
10. **One-day chore claims are unique and immutable.** At most one claim exists
    per chore and local date, and claim snapshots are never updated or deleted.
    A claim never creates or changes a weekly assignment. Its done state lives
    in an append/update-only completion row that is never deleted, and only
    that row contributes the claim's weight to derived XP.
11. **Only Primary chores are scheduled.** Only active chores classified as
    Primary are eligible for the weekly rotation and for one-day claims. Each
    child receives at most one Primary chore per week, and each Primary chore
    is assigned to at most one child. When there are fewer eligible chores than
    active children, the remaining children receive no chore for that week
    instead of the week failing. Unclassified chores never participate.
12. **Minimum ages gate automatic generation only.** A chore with a
    minimum age is auto-assigned only to a child who has reached that age
    on the local generation date. One-day claims and any future explicit
    administrator assignment override are not age-gated.
13. **Token balances are derived from an immutable ledger.** Ledger rows and
    redemption audit events are append-only, deletions are rejected, and the
    database backstop prevents negative balances. Automatic awards are
    idempotent per source row and local completion date, and historical `NULL`
    token snapshots never become eligible.
14. **Reward redemption transitions are atomic and single-charge.** Approval
    charges the snapshotted cost once; fulfillment never charges; cancellation
    and refund share one compensating refund key; stale transitions fail
    without ledger or event mutation. Request snapshots are immutable after
    creation.

## Weekly rotation

The full algorithm is in [Weekly rotation policy](weekly-rotation.md). The
short version:

- Active members and eligible Primary chores are ordered case-insensitively by
  name, then ID.
- The anchor is the first Monday on or after the initial generation date.
- For member index `i` and whole weeks since the anchor `W`, the assigned chore
  position is `(W + i) modulo M`, where `M` is the eligible Primary chore
  count.
- Fewer eligible chores than active members produces a partial plan: the
  remaining members get no chore for that week.
- Catalog changes affect the next generated week, never an existing assignment.

## Weekly rollover

The API process owns the schedule. It runs at
`CHORE_TRACKER_REPORT_DELIVERY_TIME` (default Monday 03:00) in
`CHORE_TRACKER_REPORT_TIMEZONE`.

For assignment week `W`:

1. Generate and commit the report for `W - 1`, the week that just ended.
2. Generate and commit the assignment set for `W`.
3. Advance the durable checkpoint to `W`.

Each step has its own SQLite transaction. If a step fails, earlier committed
work remains readable, the checkpoint does not advance, and the next attempt
repeats the failed step. Report and assignment generation return existing
records for an already-processed week rather than duplicating or replacing
them.

Administrator manual generation (`POST /assignments`) calls the same assignment
planning and atomic persistence path for a selected week. It is idempotent and
never creates a report or advances the checkpoint; the scheduled rollover later
reuses those assignments and generates the report for the preceding week. It is
a separate HTTP request path, not a second scheduler owner.

On first run with no checkpoint, only the most recent due Monday is processed.
After later downtime, every unprocessed Monday up to the latest due delivery
time is replayed in order. Failed attempts retry after five minutes while the
process runs; every restart checks for missed weeks again. The scheduler
rechecks the wall clock at least hourly so a suspended process or clock change
does not skip a due Monday.

Only one API process may run this scheduler against a database. If you disable
`CHORE_TRACKER_WEEKLY_ROLLOVER_ENABLED`, another process must own the schedule,
or assignments and reports will not be generated automatically. Manual
generation covers assignments only.

## Health and readiness

- `GET /health/live` reports process liveness and never opens SQLite. Use it for
  container liveness and process supervision.
- `GET /health/ready` (and its alias `GET /health`) checks that the database
  file exists, is accessible, and has the current Alembic revision. It returns
  HTTP 503 with `{"status":"not_ready"}` otherwise.
- A healthy response is HTTP 200 with `{"status":"ok"}`.
- Readiness responses do not expose filesystem paths or database errors.
- Email configuration is optional and is not part of readiness. The startup
  log records whether email delivery is disabled, uses the console transport,
  or uses SMTP.
- Apply migrations before expecting readiness. The application never migrates
  during startup.

## Deployment shape

| Environment | Frontend | Backend | Database |
| --- | --- | --- | --- |
| Development | Vite on port 5173 | Uvicorn on port 8000 with reload | `./data/chore-tracker.db` |
| Compose | nginx on published port 8080 | One container on internal network | Named `chore-tracker-data` volume |
| Kubernetes | nginx Deployment | One backend replica, `Recreate` strategy | ReadWriteOnce PVC |

In Compose and Kubernetes, a one-shot migration step runs before the API:
the Compose `migrate` service and the Kubernetes init container. Both apply
`alembic upgrade head`. See [Deployment](deployment.md).
