# Operations

This is the runbook for the household operator. It covers administrator setup,
family and chore configuration, the weekly report cycle, recovery, upgrades, and
the deployment contracts that keep history safe. For installation, see
[Deployment](deployment.md).

## Access model

| Audience | Entry point | Authentication |
| --- | --- | --- |
| Children and family | `/` | None; profile selection under the household trust model |
| Administrators | `/admin`, `/admin/tokens`, `/admin/reports` | Passkey session |
| Monitoring | `/health/live`, `/health/ready` | None |

The child-facing side is intentionally unauthenticated. Anyone who can reach
the app can choose a profile and change that day's checklist. Run the app on a
trusted home network, or put it behind TLS plus network-level access control if
it is reachable from outside the home.

Administrator routes, management APIs, and reports require a signed-in
administrator. There is no shared administrator password and no administrator
account supplied by environment variables.

## Administrator bootstrap and passkeys

### Before you begin

1. Apply migrations with `alembic upgrade head`.
2. Start the API and frontend.
3. Reach the app through the exact browser origin configured in
   `CHORE_TRACKER_APP_ORIGIN` and `CHORE_TRACKER_PASSKEY_ORIGIN`. For local
   development that is `http://localhost:5173`; use `localhost`, not
   `127.0.0.1`.
4. Make sure the browser supports passkeys/WebAuthn and the device has a
   platform authenticator, security key, or phone-based passkey available.

WebAuthn requires HTTPS except on `localhost`. For a LAN or public hostname,
terminate TLS in front of the app and set:

```bash
CHORE_TRACKER_APP_ORIGIN=https://chores.example.test
CHORE_TRACKER_PASSKEY_ORIGIN=https://chores.example.test
CHORE_TRACKER_PASSKEY_RP_ID=chores.example.test
```

`CHORE_TRACKER_PASSKEY_RP_ID` is the hostname only: no scheme, port, or path.

### Claim the first administrator

1. Open `/admin` in the browser.
2. If no administrator exists, the setup form asks for an email address.
3. Enter the address the administrator will use as their account identifier.
   The application does not send email at this stage; the address is a label and
   sign-in identifier.
4. Follow the browser's passkey prompt to create the credential.
5. The application creates the administrator and signs them in.

The initial claim is serialized by SQLite, so concurrent first visits cannot
create competing initial administrators. If registration is interrupted,
returning to setup with the same email resumes the pending enrollment; a
different email cannot take over it.

Do not put the administrator email or any credential in a committed file. The
only durable credential material is the passkey on the authenticator and the
non-secret credential metadata stored in SQLite.

### Invite the second administrator

The application supports at most two administrator records.

1. Sign in and open `/admin#administrator-access` (Administrator access).
2. Enter the second administrator's email.
3. Copy the one-time enrollment link immediately. The application displays the
   link; it does not send it by email.
4. Send the link to the second administrator through a channel you trust.
5. The second administrator opens the link, follows the passkey prompt, and is
   signed in.

The link expires after 24 hours and can be used once. The second administrator
should enroll before the link expires. If you lose the link before enrollment,
there is no reissue flow for that unenrolled record; restoring the database from
before the invitation, or an operator intervention in SQLite, is required. In
practice, create the invitation while the second administrator is ready.

### Sign in, session expiry, and sign out

- Sign-in uses the registered email plus the passkey. Challenges expire after
  five minutes and are consumed once.
- A session is an opaque token stored hashed in SQLite and sent as an
  `HttpOnly`, `SameSite=Strict` cookie. The cookie is `Secure` when the passkey
  origin uses HTTPS.
- When the session expires or is rejected, the administrator screen returns to
  sign-in with an explanation. Sign in again.
- Sign out deletes the session and clears the cookie. The saved theme
  preference is retained, but the unsigned-in view renders Homestead with the
  theme control disabled.

### Lost passkeys

There is no self-service passkey reset and no administrator password. Plan for
recovery:

- Enroll the second administrator before you need it, so one lost device does
  not lock out the household.
- Keep the backup procedure in [Backup and restore](backup-restore.md)
  practiced. Restoring a backup from before a lost credential restores the
  administrator rows and historical data to that point.
- If both passkeys are lost, the supported recovery is restoring a known-good
  backup or operator intervention in the SQLite database. Do not edit
  `administrator_passkey_credentials` or session rows without a backup and a
  clear understanding of the schema.

## Family and chore setup

Administrator setup and catalog changes happen at `/admin` under
**Family & chores**. All changes are administrator-only.

### Add family members

1. Open `/admin` and find **Family members**.
2. Enter a display name and choose whether the profile is active.
3. Save. Duplicate display names are allowed; the profile ID distinguishes
   them.

Inactive profiles are excluded from the child selector and from weekly
assignment generation. They keep their historical assignments and completion
records. Deactivating a profile is the supported way to retire it; there is no
delete operation.

### Add chores and checklist items

Only chores classified as **Primary** take part in the weekly rotation. When
there are fewer active Primary chores than active children, the week is
generated as a partial plan and the remaining children get no chore.

1. In **Chores**, create a chore with a name, optional description,
   **New chore weight (0–10)**, and **New chore classification**. New chores
   start inactive. The Weekly catalog shows one chore at a time: use
   **Previous** and **Next**, swipe, or the **Choose chore** selector to move
   between chores. Selector entries are numbered (for example `1. Garage`)
   so duplicate names stay distinguishable. Creating a chore jumps to it,
   and unsaved edits are kept while switching slides until saved or
   reloaded.
2. Add at least one checklist item. Items are required by default; leave
   **Required** on for steps that must be done, or switch it off for optional
   guidance.
3. Activate the chore. A chore cannot be activated without an active checklist
   item.
4. Repeat for each chore that should participate in the rotation. Choose
   **Primary** for chores the rotation should schedule, and **Secondary** or
   **Tertiary** for catalog-only chores.

Each chore has a reward-neutral weight from 0 to 10, defaulting to 1, edited
with the per-chore **Weight (0–10)** field and saved with **Save chore details**.
Zero means no reward weight and 1 is the baseline. The weight is copied into the
immutable weekly assignment snapshot when a week is generated, so changing it
affects the next generated week and never existing assignments. Each consuming
frontend is responsible for mapping the weight to its own rewards; the chore
catalog only stores it. Sticker Club v2's mapping is documented in
[Sticker Club v2](themes.md#sticker-club-v2). Optional checklist items have no
separate weight.

Every chore carries a classification. It shows in the chore list and is edited
with **Classification** in the chore's details, saved with **Save chore
details**. **Primary** chores are scheduled by the weekly rotation and can be
claimed for a single day. **Secondary** and **Tertiary** chores are catalog-only:
administrators classify and manage them, but they are never scheduled or
assigned. Chores created before classifications existed show as
**Unclassified**, and an unclassified chore is skipped until an administrator
classifies it. Unclassified is not treated as Primary.

Every chore also carries an integer **Token value**, defaulting to `0`, edited
with the per-chore **Token value** field or **New chore token value** on create.
`0` earns no tokens and means ordinary family responsibility; use a positive
whole number when completing that chore should earn family points. The token
value is copied into the immutable weekly assignment or one-day claim snapshot at
creation. Changing it affects later generated weeks and new claims, never
existing snapshots, so **0 earns no tokens; existing assignments keep their saved
value**. Assignments and claims that predate tokens keep a `NULL` snapshot and
never earn automatic tokens. Token values are independent of chore weight, Quest
XP, Sticker Club counts, and weekly report reward flags.

The rotation uses only active Primary chores and active checklist items. To
retire a chore, deactivate it. An active chore must be deactivated before its
last active checklist item can be deactivated or removed. Deletion of a catalog
item is allowed only when it is not the last active item of an active chore;
the historical snapshot keeps its label and completion rows.

Checklist order matters: the child sees the immutable snapshot order that was
captured when the weekly assignment was generated. Reordering later affects the
next generated week, not history.

Required and optional flags are part of that snapshot. Optional items remain
visible and independently checkable for the child, but they never block daily
completion; a chore with only optional items is complete from the start of the
day. Changing an item's Required setting later affects only future generated
weeks, never an existing assignment or completion history.

### Initial setup order

Assignments are generated by the weekly rollover or manually from
**Weekly assignments** on `/admin`; they are not created when you save a profile
or chore. Configure the family and catalog first:

1. Apply migrations and start the application.
2. Claim the administrator.
3. Add every active family member.
4. Add every chore and its checklist items, then activate the chores.
5. Confirm every chore that should be scheduled is classified as Primary. Add
   more Primary chores if there are fewer of them than active children and
   every child should get one.
6. Let the Monday rollover run, or generate the current week manually from
   **Weekly assignments**.

If the application has already advanced the rollover checkpoint for a week,
catalog changes apply to the next generated week. To avoid the first-week gap on
a new deployment, either complete setup before the first scheduled Monday 03:00,
or start with `CHORE_TRACKER_WEEKLY_ROLLOVER_ENABLED=false`, configure the
catalog, then generate the current week manually or enable the scheduler and
restart. On a fresh database with no checkpoint, the restart processes the most
recent due Monday and generates that week.

Manual generation creates assignments only. It does not create a report or
advance the rollover checkpoint; a later rollover reuses the generated
assignments and still creates the report for the preceding week.

### Themes

Children choose a theme from the family flow; the choice is saved per profile.
Administrators choose a signed-in theme from the header. Theme preferences are
presentation-only and can be changed at any time. See [Themes](themes.md).

## Tokens and rewards

Tokens are a household-local integer economy for family rewards. They are
family points, never money or account value, and never convert to Quest XP,
levels, or Sticker Club stickers. Token activity dates are household-local dates
in `CHORE_TRACKER_REPORT_TIMEZONE` (the completion date for chore awards and the
local creation date for other entries), while ledger `created_at` timestamps are
UTC. "Tokens earned this week" counts only positive `chore_award` entries whose
activity date is in the current local Monday-Sunday week; adjustments, charges,
and refunds do not count as earnings. Token rewards are distinct from the
weekly-report reward flag described under [Record a report reward](#record-a-report-reward).

### Configure the reward catalog

1. Sign in and open **Tokens & rewards** (`/admin/tokens`).
2. In **Reward catalog**, enter a reward name, optional description, positive
   whole-number token cost, and whether it is active.
3. Use **Save reward**, **Activate/Deactivate reward**, and **Move up/Move down**
   to maintain the catalog. The child Rewards view lists only active rewards in
   saved order.
4. Editing or deactivating a reward never rewrites an existing request: request
   snapshots keep their original name, description, and cost. An already-pending
   request may still be approved after the reward is deactivated. There is no
   reward delete operation.

### Automatic chore awards

- Completing a required checklist item to the existing daily completion rule
  inserts one chore award for that child, assignment (or claim), and local
  completion date. Optional items never block completion; an all-optional
  checklist qualifies only when a completion write occurs, and a zero-item
  checklist never qualifies.
- Completing a claim or a takeover marks the claim's snapshotted token value as
  an award for the claimant. The originally assigned child receives no award
  after a takeover and their checklist writes for that chore/day are rejected.
- Zero or `NULL` snapshots, and old assignments/claims from before tokens
  existed, never create automatic awards. Once an award is written, unchecking,
  rechecking, retrying, or a takeover never deletes or duplicates it; only a
  reasoned administrator adjustment can correct a balance.

### Child reward requests and administrator resolution

1. On the child Rewards view, a child can request an active reward only when
   their current balance covers its cost. Requesting does not deduct or reserve
   tokens; it creates a pending request with an initial audit event. A child can
   have at most one pending request for the same reward; resolved requests do
   not block a new one.
2. In **Reward requests** on `/admin/tokens`, review pending requests:
   - **Approve** rechecks current affordability and charges the snapshotted cost
     once, atomically.
   - **Reject** requires a trimmed explanation and never charges tokens.
   - **Fulfill** marks an approved request fulfilled without charging again.
   - **Cancel and refund** cancels an approved request and appends one
     compensating refund.
   - **Refund** refunds a fulfilled request once.
3. Repeating the current-state action returns the current record without
   another charge, refund, or event. Other stale transitions show a conflict
   error and refresh current state; they never imply success or mutate the
   ledger. There is no child-cancellation endpoint.
4. Deactivated children keep all ledger and redemption history, cannot start new
   child actions or receive automatic awards, and administrators may still
   resolve a request that was already pending when the child was deactivated.

### Correct balances with reasoned adjustments

1. Open **Manual token adjustment** on `/admin/tokens`.
2. Choose an active child, choose **Add tokens** or **Deduct tokens**, enter a
   positive whole number, and provide a required reason.
3. Select **Review adjustment** to open the confirmation dialog, which names the
   child, signed amount, and reason. Nothing is sent before you confirm.
4. Confirm to append one `admin_adjustment` ledger row with the acting
   administrator and local activity date. The response shows the previous and
   new balances. A deduction that would make the balance negative is rejected
   with a conflict and inserts no ledger row.
5. **Correction procedure:** ledger entries are append-only and cannot be edited
   or deleted, and automatic awards are never reversed. To correct a mistaken
   award or balance, append a new reasoned adjustment (or use the appropriate
   redemption refund transition). Do not edit or delete rows in
   `token_transactions`, `rewards`, `reward_redemptions`, or
   `reward_redemption_events` directly.

## Weekly cycle and reports

### What runs automatically

The API process owns the durable Monday rollover. By default it runs Monday at
03:00 in `CHORE_TRACKER_REPORT_TIMEZONE` (default `America/Denver`).

For assignment week `W` it:

1. generates the report for the week that just ended (`W - 1`);
2. generates assignments for `W`;
3. advances the durable checkpoint to `W`.

Reports are built from the persisted assignment snapshots and daily completion
rows. They are immutable snapshots, not live queries over current household
data. A report day is complete when its required checklist snapshot items are
complete; optional items do not affect the day status. Report email is not
implemented in the MVP; email configuration is optional, and administrators view
reports in the UI.

### Generate assignments manually

Use **Weekly assignments** on `/admin`, or `POST /assignments`, to generate one
Monday-Sunday week immediately. Sign in, choose any date in the target week, and
select **Generate assignments**. The result states whether assignments were
generated or already existed, and lists the child/chore pairs for that week.

- The date is interpreted in `CHORE_TRACKER_REPORT_TIMEZONE` and normalized to
  Monday. The response shows the resolved `week_start` and `week_end`.
- Manual generation uses the same rotation, active catalog ordering, and
  immutable snapshots as the scheduled rollover.
- Repeating a generated week returns the existing assignments without changing
  them.
- Before any rotation anchor exists, generate the current week or an earlier
  week first. A future week is rejected until an anchor exists.
- After the anchor exists, you can generate past or future weeks at or after
  the anchor. Weeks before the anchor are rejected.
- Manual generation does not create a weekly report or advance the durable
  rollover checkpoint. The scheduled rollover later reuses the generated
  assignments and still creates the report for the preceding week.
- Generation fails with HTTP 409 when the week is before the anchor, a future
  week is requested before the anchor exists, or there are fewer active chores
  than active children.

### View reports

1. Sign in at `/admin`.
2. Open **Reports** (`/admin/reports`).
3. Select a week to see the summary, each child's assigned chore, all seven
   daily statuses, weekly totals, and each child's reward state.
4. Use Previous/Next when a report has more than five entries.

The report list is newest week first. An empty state means no report has been
generated yet; it is expected before the first rollover completes.

Reports are readable only by authenticated administrators. The API returns HTTP
401 without a session. The records are persisted in SQLite and are included in
every database backup.

### Record a report reward

Each child's row in a report detail view has a **Reward** column:

- An unrewarded child shows **Not rewarded** with a **Mark rewarded** button.
- Selecting the button records the reward and replaces the row state with
  **Rewarded**, the recorded timestamp, and the administrator's email address.
- Reloading the page or returning to the report shows the persisted state.

The reward is tracked independently for each child and reporting week. The
action is available only in the report detail view; the report history does not
offer a list-level shortcut. Marking cannot be undone through the application,
and the record is append-only: it keeps the timestamp and administrator identity
without modifying the immutable report snapshot. If a request fails, a
child-specific alert leaves the row **Not rewarded**; if the session has
expired, the administrator is signed out instead and no reward is recorded.

The corresponding API request has no body and is idempotent: repeating it
returns the original audit record instead of creating a conflicting duplicate.

```http
PUT /reports/{week_start}/entries/{entry_id}/reward
```

See [API](api.md#mark-a-report-entry-rewarded) for payloads, status codes, and
audit details.

### Inspect persisted reports from the database

If the UI is unavailable, inspect the database read-only. Use the `sqlite3` CLI
on the configured database, or an equivalent read-only connection:

```bash
sqlite3 ./data/chore-tracker.db "
  SELECT week_start, week_end, generated_at,
         family_member_count, completed_days, total_days
  FROM weekly_reports
  ORDER BY week_start DESC;
"
```

```bash
sqlite3 ./data/chore-tracker.db "
  SELECT r.week_start, e.family_member_name_snapshot, e.chore_name_snapshot,
         e.completed_days, e.incomplete_days
  FROM weekly_report_entries e
  JOIN weekly_reports r ON r.id = e.report_id
  WHERE r.week_start = '2026-11-16'
  ORDER BY e.position;
"
```

```bash
sqlite3 ./data/chore-tracker.db "
  SELECT r.week_start, e.family_member_name_snapshot,
         w.rewarded_at, a.email
  FROM weekly_report_rewards w
  JOIN weekly_report_entries e ON e.id = w.weekly_report_entry_id
  JOIN weekly_reports r ON r.id = e.report_id
  JOIN administrators a ON a.id = w.rewarded_by_administrator_id
  ORDER BY r.week_start DESC, e.position;
"
```

```bash
sqlite3 ./data/chore-tracker.db "
  SELECT week_start, COUNT(*) AS assignments
  FROM weekly_assignments
  GROUP BY week_start
  ORDER BY week_start DESC;
"
```

```bash
sqlite3 ./data/chore-tracker.db "
  SELECT last_completed_week_start, completed_at
  FROM weekly_rollover_state;
"
```

These queries are read-only. Do not update or delete rows in
`weekly_assignments`, `assignment_checklist_items`,
`daily_checklist_completions`, `daily_chore_claims`, `weekly_reports`,
`weekly_report_entries`, `weekly_report_days`, or
`weekly_report_rewards`; triggers and application contracts assume they are
immutable. Do not delete the rollover checkpoint to force a rerun.

## Recovering a missed or failed rollover

### How the scheduler recovers itself

The scheduler is restart-safe:

- The checkpoint is durable in SQLite. It is not an in-memory timer.
- On startup, it checks the checkpoint and processes every unprocessed Monday up
  to the most recent due delivery time, in order.
- A failed attempt retries after five minutes while the process remains
  running.
- Every process restart checks for missed weeks again.
- Report and assignment generation are idempotent: an already-processed week
  returns existing records instead of creating duplicates.
- If the report step succeeds and the assignment step fails, the finalized
  report remains readable, the checkpoint does not advance, and the retry
  resumes safely. If the report step fails, no partial report is committed.

On a fresh database with no checkpoint, only the most recent due Monday is
processed. This is intentional first-run behavior, not a missed-week replay.

### Symptoms

- The expected report is missing from `/admin/reports`.
- The current week shows no assignment for an active child.
- Readiness is failing, so the scheduler has no valid schema to work against.
- Logs contain a rollover failure for a reporting or assignment week.

### Recovery procedure

1. **Check readiness.** `GET /health/ready` must return 200. If it returns 503,
   fix the database/migration problem first:
   - confirm `CHORE_TRACKER_DATABASE_PATH` points at the persistent database;
   - confirm the volume is mounted and writable;
   - run `alembic upgrade head` (the migration service or init container does
     this in container deployments);
   - then restart or let the process recover.
2. **Confirm the scheduler is enabled.** Check
   `CHORE_TRACKER_WEEKLY_ROLLOVER_ENABLED`; it must be `true` on the one process
   that owns the schedule.
3. **Read the logs.** Rollover logs include `reporting_week=`,
   `assignment_week=`, and `outcome=` values and do not include family member
   names. A failed outcome leaves earlier committed work intact.
4. **Restart the process.** Starting the API re-runs the startup catch-up:
   - host process: stop it and run `python -m chore_tracker` again;
   - Compose: `docker compose --env-file .env.docker restart backend`;
   - Kubernetes: `kubectl --namespace chore-tracker rollout restart
     deployment/chore-tracker-backend`.
5. **Wait for retry or startup catch-up.** While running, a failed attempt
   retries after five minutes. Startup catch-up runs immediately.
6. **Verify.** Use the admin report page and the read-only queries above to
   confirm:
   - the report row for `W - 1` exists and has entries/days;
   - the assignment rows for `W` exist for the expected children;
   - `weekly_rollover_state.last_completed_week_start` is at least `W`.
7. **Do not delete or rewrite history.** If the retry still fails, preserve the
   database, capture logs, and restore a backup only if the database is damaged.
   Deleting reports, assignments, or the checkpoint is not a supported repair.

### Recovery matrix

| Situation | Safe action |
| --- | --- |
| Report missing; process running | Wait for the five-minute retry, then restart if it still fails |
| Report missing; process restarted | Startup catch-up replays unprocessed Mondays |
| Report exists, current assignments missing | Checkpoint should not have advanced; restart to retry the assignment step |
| Readiness 503 | Fix the database/migrations first; the scheduler cannot safely run |
| Checkpoint at `W`, but assignments for `W` missing because the catalog was empty | Configure the catalog, then use **Weekly assignments** to generate `W`; the retry or next rollover reuses those assignments. This is the catalog-timing limitation, not a failed retry |
| Database damaged | Restore the latest verified backup; see [Backup and restore](backup-restore.md) |
| Scheduler intentionally disabled | Re-enable it on exactly one process and restart; another process must not also run it |

## Upgrades and migrations

Alembic migrations are explicit, versioned, and forward-only. The application
never migrates automatically at startup, and readiness fails until the schema
is current.

### Before every upgrade

1. Take a verified backup. See [Backup and restore](backup-restore.md).
2. Note the current application version/commit and `alembic current` output.
3. Read the migration revisions being deployed.
4. Upgrade in a maintenance window. The backend must be single-instance, so
   there is no rolling backend upgrade.

### After the chore classification upgrade

The migration that adds chore classifications leaves every existing chore
unclassified. After the upgrade, open **Family & chores** and set the
**Classification** of each chore. Unclassified chores are skipped by the weekly
rotation and cannot be claimed, so a catalog that has not been classified
produces empty or partial weeks until it is.

### After the token economy upgrade

The token economy migration adds live `chores.token_value` defaulting to `0` and
nullable token snapshots to weekly assignments, one-day claims, and the new
ledger/reward/redemption tables without rewriting history. Existing live chores
earn no tokens until an administrator sets positive token values, and existing
assignments or claims keep `NULL` snapshots so they are permanently ineligible
for automatic awards. After upgrading, review the catalog at `/admin`, set token
values as needed, and create rewards at `/admin/tokens`. No historical rows are
backfilled, no ledger entries are generated by migration, and old assignments
keep their saved snapshots.

### Host process

```bash
# Stop the API first if it is running.
alembic current
alembic upgrade head
alembic current
python -m chore_tracker
```

Then check `/health/ready` and open the admin report page.

### Docker Compose

The one-shot `migrate` service applies `alembic upgrade head` before the backend
starts. The backend waits for it to complete successfully.

```bash
docker compose --env-file .env.docker up --detach --build
docker compose --env-file .env.docker ps
curl --fail http://localhost:8080/health/ready
```

### Kubernetes

The chart runs migrations in an init container before the backend starts. Take a
backup first, update the image tags in your values file, then:

```bash
helm upgrade --install chore-tracker ./deploy/kubernetes/chore-tracker \
  --namespace chore-tracker \
  --values my-values.yaml \
  --wait --timeout 5m

kubectl --namespace chore-tracker rollout status deployment/chore-tracker-backend
```

If the init container or readiness probe fails, inspect the migration logs:

```bash
kubectl --namespace chore-tracker logs deployment/chore-tracker-backend -c migrate
```

Helm rollback rolls back Kubernetes objects, not the SQLite schema. If a newer
schema is incompatible with the older image, restore the pre-upgrade backup or
deploy an image that understands the newer schema. Practice this on a test
cluster before a homelab upgrade.

## Health and readiness

| Endpoint | Checks | Use |
| --- | --- | --- |
| `GET /health/live` | Process only; no SQLite access | Container liveness, process supervision |
| `GET /health/ready` | SQLite file exists, is accessible, and schema revision matches the current head | Traffic readiness, deploy gates, monitoring |
| `GET /health` | Alias for readiness | Backward-compatible checks |

Healthy responses are HTTP 200 `{"status":"ok"}`. Readiness returns HTTP 503
`{"status":"not_ready"}` when the database is unavailable or not migrated. The
response never includes paths or database errors.

The Docker image's own `HEALTHCHECK` uses liveness. Compose overrides it with
readiness so dependent services wait for migrations. Kubernetes uses liveness
and readiness probes against the matching endpoints. The frontend exposes
`/healthz` for its own static health and proxies `/health` and `/health/*` to
the API.

Recommended monitoring:

- alert when readiness has been failing for more than a few minutes;
- alert on container restart loops and disk pressure on the database volume;
- watch rollover logs for failed outcomes;
- watch the backend startup log for the resolved email state;
- verify backups are recent and restorable, not merely present.

## Email delivery (optional)

Email delivery is optional. The application starts and remains fully usable
without SMTP settings, and readiness never depends on email configuration. The
MVP does not send report email, so a configured transport currently provides
configuration validation and diagnostics only.

The backend logs the resolved state once at startup:

| Startup log | Meaning |
| --- | --- |
| `Email delivery is disabled: ...` | No email transport or SMTP settings are configured. This is intentional and does not affect readiness. |
| `Email delivery uses the console transport; ...` | The console transport is explicitly selected; no external email is sent. |
| `Email delivery is enabled with SMTP host ...` | SMTP is configured, either explicitly or inferred from the SMTP host and sender. |

Supplying `CHORE_TRACKER_SMTP_HOST` and
`CHORE_TRACKER_EMAIL_FROM_ADDRESS` enables SMTP without setting
`CHORE_TRACKER_EMAIL_TRANSPORT`. A startup validation error naming one or more
`CHORE_TRACKER_*` variables means the integration is misconfigured rather than
intentionally disabled: set the named variables, or remove the SMTP settings to
run without email. Credentials and secret values never appear in those
messages.

## Backup, restore, and rollback

The SQLite database contains the entire application state:

- family and chore catalog, including live chore token values;
- administrator records and passkey metadata (not private keys);
- the rotation anchor and weekly assignments, including nullable token snapshots;
- checklist snapshots and daily completion history;
- immutable weekly reports and day snapshots;
- append-only weekly report reward records;
- the token ledger, reward catalog, reward redemption projections, and ordered
  redemption audit events;
- the durable rollover checkpoint.

Back it up before every upgrade or risky operation. Full procedures, including
the tested verification script, are in
[Backup and restore](backup-restore.md).

## Known limitations

- **Unauthenticated children.** Child-facing endpoints have no authentication.
  Profile selection is a household convenience. Any client that can reach the
  app can act as any active child.
- **Single SQLite writer.** Run exactly one backend process. Do not run multiple
  Uvicorn workers, scale the backend above one replica, or point multiple
  instances at the same SQLite file. Kubernetes uses `Recreate` and a
  ReadWriteOnce volume for this reason.
- **No backend high availability.** An upgrade or pod replacement is a short
  outage. SQLite and the in-process rollover scheduler are not clustered.
- **No report email delivery.** Email/SMTP configuration is optional and is
  validated and logged at startup, but the MVP does not send reports.
  Administrators read reports in the UI.
- **No manual rollover or report trigger.** Weekly assignments can be generated
  manually for a selected week from **Weekly assignments**, but reports are still
  created only by the Monday rollover. Configure the catalog before the first
  rollover.
- **At most two administrators and no passkey reset.** Enroll the second
  administrator as a recovery path. Lost invitations and lost passkeys require a
  backup restore or operator intervention.
- **Immutable history.** Assignments, their checklist snapshots, completions,
  reports, report reward records, token ledger rows, and redemption audit events
  cannot be edited or deleted through the application. This is a deliberate
  auditability property; recovery is retry- and backup-based, and token
  correction is append-only through reasoned adjustments or redemption refunds.
- **Reward marking cannot be undone.** Recording a report reward is append-only;
  the database blocks updates and deletes, and there is no unmark flow. Report
  reward flags are separate from the token economy.
- **Tokens are family points only.** The token economy has no real-money value,
  no external purchases, no child accounts, no reward-reservation holds, no
  child-cancellation endpoint, and no conversion to Quest XP, levels, or Sticker
  Club stickers. The ledger is inert without administrator configuration of
  chore token values and rewards.
- **No email-based account recovery, no multi-family tenancy, no child
  identities.** These are out of scope for the MVP.
- **Themes are presentation only.** XP, levels, streaks, stickers, standings,
  and the family-wide XP ranking are derived from completion facts and are not
  persisted game state.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Admin page asks for setup when an administrator exists | Inspect `administrators` and the enrollment state; setup is required only when there is no administrator or an unenrolled first administrator |
| Passkey prompt does not appear | Use HTTPS or `localhost`; check browser/device support and exact origin/RP ID |
| `Request origin is not allowed` | Browser origin must exactly match `CHORE_TRACKER_PASSKEY_ORIGIN` |
| Empty report history | The rollover has not completed yet, or the report step failed; check readiness and logs |
| Child sees "no assignment" | The week has not been generated. Use **Weekly assignments** to generate it, or check the checkpoint, active member/chore counts, and whether the catalog was configured after the checkpoint advanced |
| Readiness 503 after deploy | Migration service/init container failed, database path is wrong, volume is not mounted, or schema is not at head |
| Manual generation says the rotation anchor is required | A future week was selected before any week had been generated. Generate the current week or an earlier week first |
| Manual generation is rejected for a week before the rotation anchor | Choose the anchor week or a later week; the anchor is immutable |
| Some children have no assignment for a week | There are fewer active Primary chores than active children. The week is a partial plan; classify or add more Primary chores to cover them |
| A chore never appears in the rotation or in the claim list | It is inactive, or it is not classified as Primary. Unclassified chores are skipped until an administrator classifies them |
| Backend log says "Email delivery is disabled" | Intentional when no email settings are configured. Set the SMTP host and sender to enable email, or leave it disabled |
| Backend exits with an SMTP configuration error | Set the named `CHORE_TRACKER_*` variables, or remove the SMTP settings to run without email |
| A chore never earns tokens | Its live **Token value** is 0, or the assignment/claim snapshot predates tokens (`NULL`). Set a positive token value and generate a later week or create a new claim |
| A reward request fails with 409 | Check whether the child is inactive, the reward is inactive, the child already has a pending request for that reward, or the current balance is below the cost |
| A redemption transition says it cannot change status | The request changed since the page loaded. The queue refreshes; take the action allowed for its current status. Repeating the current-state action is a safe no-op |
| A token balance seems wrong | Inspect immutable ledger history and append a reasoned adjustment if needed. Never edit `token_transactions` rows |
| Rollover keeps failing | Check readiness and logs; preserve the database and retry after the five-minute backoff. Restore only if the database is damaged |
| Database disk full | Free space on the volume, verify a recent backup, and restart after space is available |
| Report history is empty after restoring a backup | The backup predates the report; restore a later backup or accept the data loss point |

For setup and test commands, see [Development](development.md). For container
and cluster installation, see [Deployment](deployment.md).
