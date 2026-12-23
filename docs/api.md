# API

The API is a FastAPI application. Interactive documentation is available from a
running instance at `/docs`, and the machine-readable schema is at
`/openapi.json`.

## Conventions

- Paths below are API paths. In development the frontend proxies `/api/*` to
  the API and strips the prefix, so a browser call to `/api/themes` reaches
  `/themes`. In Docker and Kubernetes, nginx performs the same proxy.
- Child-facing endpoints are intentionally unauthenticated. They use the
  household trust model: profile selection is not authentication.
- Administrator endpoints require the `chore_tracker_session` cookie. The
  session token is opaque, stored hashed in SQLite, `HttpOnly`,
  `SameSite=Strict`, and `Secure` when the configured passkey origin uses HTTPS.
- Administrator state-changing requests also require an `Origin` header that
  exactly matches `CHORE_TRACKER_PASSKEY_ORIGIN`. A mismatch returns HTTP 403
  with `{"detail":"Request origin is not allowed"}`.
- Errors use FastAPI's standard shape: `{"detail":"..."}`. Validation errors
  return HTTP 422 with FastAPI's structured detail list.
- Local calendar dates are ISO `YYYY-MM-DD` values interpreted in
  `CHORE_TRACKER_REPORT_TIMEZONE`. Do not send UTC timestamps for completion
  dates. Token ledger rows expose both a UTC `created_at` timestamp and a
  household-local `activity_date`; "tokens earned this week" uses the
  household-local Monday-Sunday week of `activity_date`.
- ISO timestamps in responses are UTC and end in `Z`.
- Pagination parameters are validated: `limit` must be within the documented
  range and `offset` must be non-negative.

## Child-facing endpoints

These endpoints do not create weekly assignments. The assignment and completion
endpoints require the weekly rollover or an administrator's manual generation
request to have created the relevant week first. The claim endpoints below
create only day-scoped claim records and do not require a generated week.

### List active family members

```http
GET /family-members/active
```

Returns active profiles ordered by case-insensitive display name, then ID:

```json
[
  {
    "id": 1,
    "display_name": "Alex",
    "theme_id": null
  },
  {
    "id": 2,
    "display_name": "Sam",
    "theme_id": "quest"
  }
]
```

`theme_id` is the raw saved value or `null` when the child has never saved a
theme. The frontend interprets unknown or unavailable values as Homestead.

### Get the current assignment

```http
GET /family-members/{family_member_id}/current-assignment
```

Returns the selected active child's assignment for the current Monday-Sunday
week, including immutable chore snapshots and today's checklist state:

```json
{
  "id": 42,
  "family_member_id": 1,
  "week_start": "2026-11-23",
  "week_end": "2026-11-29",
  "chore_name": "Kitchen",
  "chore_description": "Reset the kitchen after dinner",
  "chore_weight": 1,
  "chore_token_value": 2,
  "today": "2026-11-25",
  "checklist_items": [
    { "id": 101, "label": "Wipe counters", "position": 0, "is_required": true, "is_completed": true },
    { "id": 102, "label": "Take out trash", "position": 1, "is_required": false, "is_completed": false }
  ],
  "is_complete": false
}
```

`chore_weight` is the immutable weight snapshot captured when the week was
generated (an integer from 0 to 10; see
[chore weights](#chore-weight)). It is reward-neutral: the API stores and
returns it, and consuming frontends decide how it maps to their own rewards.
Later catalog edits do not change the snapshot.

`chore_token_value` is the nullable token-value snapshot captured for that
assignment (`null` means the assignment predates the token economy and is
permanently ineligible for automatic token awards; an integer from 0 upward is
eligible when it exceeds zero). Later catalog edits never change it.

`is_complete` is true when every required checklist item is complete for
`today`. Optional items are returned and tracked independently, but they do not
block completion. A chore whose items are all optional is complete from the
start of the day.
The endpoint returns HTTP 404 when the profile does not exist or has no current
assignment, and HTTP 409 when the profile exists but is inactive.

### List chores available to claim

```http
GET /family-members/{family_member_id}/available-chores
```

Returns the active Primary chores the selected child can claim for the current
local day in `CHORE_TRACKER_REPORT_TIMEZONE`, ordered by case-insensitive name
and then ID. Secondary, Tertiary, and unclassified chores are never listed.

```json
{
  "claim_date": "2026-11-25",
  "chores": [
    {
      "id": 3,
      "name": "Bathroom",
      "description": "Scrub the bathroom",
      "weight": 2,
      "assigned_to": null
    },
    {
      "id": 7,
      "name": "Yard",
      "description": "Rake leaves",
      "weight": 1,
      "assigned_to": "Sam"
    }
  ]
}
```

A chore is available in either of two cases:

- It is an active Primary chore, no weekly assignment for that Monday-Sunday
  week names it, and nobody has claimed it for that date. `assigned_to` is
  `null` for these chores.
- From **20:00 local time** until the end of the day, it is also available when
  a weekly assignment for this week names it for a **different active child**,
  that chore has **not been done today**, and nobody has claimed it for that
  date. `assigned_to` is that child's display name. "Done today" uses the same
  rule as the daily checklist: the assignment has checklist items and every
  required item has a completed completion row for the date.

The child's own weekly chore is never offered. Availability is day-specific, so
a claimed chore is removed for that date but can become available again on a
later date while it remains unassigned for the week. A claim never changes the
rotation, so if claims are made before that week's assignments are generated,
the normal rotation still proceeds unchanged. `weight` is the live chore catalog
weight; the claim endpoint snapshots it.

Child-facing endpoints are unauthenticated by design. The profile comes only
from the path, as in the other child endpoints; this is the household trust
model, not a per-child login. Unknown profiles return HTTP 404 and inactive
profiles return HTTP 409.

### Claim a chore for the current day

```http
POST /family-members/{family_member_id}/claimed-chores
Content-Type: application/json

{ "chore_id": 3 }
```

Creates an immutable one-day assignment record for the child and that local
date. A successful claim returns HTTP 201:

```json
{
  "id": 7,
  "family_member_id": 1,
  "chore_id": 3,
  "claim_date": "2026-11-25",
  "week_start": "2026-11-23",
  "week_end": "2026-11-29",
  "chore_name": "Bathroom",
  "chore_description": "Scrub the bathroom",
  "chore_weight": 2,
  "chore_token_value": 3,
  "claimed_at": "2026-11-25T18:04:12Z",
  "is_completed": false
}
```

The claim snapshots the chore name, description, weight, and token value at
claim time; later catalog edits do not rewrite it. `chore_token_value` is
nullable because pre-token claims keep `NULL` and never create an automatic
award. A claim does not create a weekly assignment, alter the rotation, advance
the rollover checkpoint, generate a weekly report, or affect other days. No
administrator approval is required. The child identity comes only from the
path; a body that names another profile is rejected with HTTP 422.
`is_completed` is the claim's [done state](#mark-a-claimed-chore-done) and starts
`false`.

A claim is a day-scoped assignment record. It does not add checklist snapshot
items or weekly completion rows, and it is not included in completion history,
current-week day states, or weekly reports. Marking a claim done contributes its
weight snapshot to the claimant's derived XP; see
[Quest XP mapping](themes.md#quest-xp-mapping).

Claims are first-come, first-served. The SQLite writer transaction and a unique
`(chore_id, claim_date)` constraint guarantee that only one child creates the
claim for a chore and day, whether the chore was unassigned or taken over. The
losing request returns HTTP 409 with one of:

- `Chore is already assigned for this week` (including a takeover attempted
  before 20:00 or of the child's own chore)
- `Chore is not active`
- `Chore is not available to claim` (the chore is Secondary, Tertiary, or
  unclassified)
- `Chore has already been claimed for this day`
- `Chore has already been completed today` (the takeover chore was finished
  before the claim completed)

An unknown chore returns HTTP 404. Unknown profiles return HTTP 404 and inactive
profiles return HTTP 409.

### List a child's one-day chore claims

```http
GET /family-members/{family_member_id}/claimed-chores
```

Returns the claims the child holds for the current local day, ordered by claim
time and then ID:

```json
{
  "claim_date": "2026-11-25",
  "claims": [
    {
      "id": 7,
      "family_member_id": 1,
      "chore_id": 3,
      "claim_date": "2026-11-25",
      "week_start": "2026-11-23",
      "week_end": "2026-11-29",
      "chore_name": "Bathroom",
      "chore_description": "Scrub the bathroom",
      "chore_weight": 2,
      "chore_token_value": 3,
      "claimed_at": "2026-11-25T18:04:12Z",
      "is_completed": false
    }
  ]
}
```

Only the profile in the path is returned. Claims from other days are excluded,
so the list is empty on a day the child has not claimed anything. Unknown
profiles return HTTP 404 and inactive profiles return HTTP 409.

### Mark a claimed chore done

```http
PUT /family-members/{family_member_id}/claimed-chores/{claim_id}/completion
Content-Type: application/json

{ "is_completed": true }
```

Sets the done state of one of the child's one-day claims and returns the updated
claim with HTTP 200. The claim is day-specific, so no date is needed in the
body; the profile and claim both come from the path. A child can only update
their own claims; another child's claim or an unknown id returns HTTP 404. A
claim whose `claim_date` is not the current local date returns HTTP 409 with
`That claim is not for today`, so a stale claim cannot add retroactive XP. An
inactive profile also returns HTTP 409.

Toggling the done state is append/update-only: one row per claim is kept and is
never deleted. When `is_completed` is `true`, the claim's `chore_weight_snapshot`
is added to the claimant's derived weighted XP for that day; unchecking removes
it. If the claim took over another child's weekly chore, no weekly checklist
completion rows are written for the original child: their day is not counted as
complete, they earn no XP for the claimed chore, and their
[checklist completion endpoint](#set-checklist-completion-for-a-date) rejects
further changes to that chore for the day with HTTP 409.

### Get a child's derived statistics

```http
GET /family-members/{family_member_id}/derived-stats
```

Returns completion facts shared by family-facing themes. The `xp` fields apply
Quest's documented weight mapping; the completion counts and day states stay
theme-neutral. The response is read-only, computed per request, and not cached
or persisted. Unknown profiles return HTTP 404; inactive profiles return HTTP
409, matching current-assignment behavior.

```json
{
  "family_member_id": 1,
  "display_name": "Alex",
  "as_of": "2026-11-25",
  "timezone": "America/Denver",
  "lifetime": {
    "completed_checklist_items": 124,
    "xp": 1240,
    "complete_days": 31,
    "current_streak": 4
  },
  "current_week": {
    "week_start": "2026-11-23",
    "week_end": "2026-11-29",
    "completed_checklist_items": 22,
    "xp": 220,
    "complete_days": 3,
    "days": [
      {
        "date": "2026-11-23",
        "completed_checklist_items": 3,
        "total_checklist_items": 3,
        "state": "complete"
      },
      {
        "date": "2026-11-24",
        "completed_checklist_items": 1,
        "total_checklist_items": 3,
        "state": "incomplete"
      },
      {
        "date": "2026-11-25",
        "completed_checklist_items": 0,
        "total_checklist_items": 3,
        "state": "not_recorded"
      }
    ]
  },
  "household": {
    "active_players": 7,
    "weekly_standings": [
      {
        "family_member_id": 2,
        "display_name": "Sam",
        "completed_checklist_items": 28,
        "xp": 280,
        "complete_days": 4,
        "current_streak": 2
      }
    ],
    "xp_rankings": [
      {
        "family_member_id": 1,
        "display_name": "Alex",
        "total_xp": 1240,
        "rank": 1
      },
      {
        "family_member_id": 2,
        "display_name": "Sam",
        "total_xp": 280,
        "rank": 2
      }
    ]
  }
}
```

Field semantics:

- `lifetime.completed_checklist_items` counts persisted completion rows with
  `is_completed = true` across all assignments, including optional items. It
  does not consult the current catalog.
- `lifetime.xp` and `current_week.xp` apply Quest's documented weight-to-XP
  mapping to the same completion rows: each completed item contributes
  `10 × chore_weight_snapshot` from its assignment. The immutable assignment
  snapshot is used, never the live chore catalog, so changing a chore's weight
  only affects future weeks. Optional items count, a weight of 0 contributes no
  XP, and the default weight of 1 yields `10 × completed_checklist_items`.
  See [the Quest mapping](themes.md#quest-xp-mapping).
- `lifetime.complete_days` counts assignment days where every required
  immutable checklist snapshot item was complete. Optional items do not block a
  day. A chore with no required items is complete for days through the current
  local date.
- `lifetime.current_streak` counts consecutive complete days ending today, or
  ending yesterday when today is not complete. It is zero when neither day is
  complete.
- `current_week.days` always has seven entries. `state` is `complete`,
  `incomplete`, or `not_recorded`. Completion is based on required snapshot
  items only; optional items are reflected in `completed_checklist_items` but do
  not affect `state`. A day with outstanding required items and no persisted
  rows is `not_recorded`. With no required items, days through today are
  `complete` and later days remain `not_recorded`.
- `household.weekly_standings` includes every active child with their
  current-week `xp`. Entries are ordered by current-week XP descending, current
  streak descending, then case-insensitive display name ascending. It has no
  rank field; achievement rank is a separate derived value. This ordering is
  weight-sensitive, so a heavier chore can outrank a larger item count.
- `household.xp_rankings` includes every active child with their family-wide
  achievement `rank` and the `total_xp` it is based on. `total_xp` uses the
  same weighted calculation as `lifetime.xp`: the sum of
  `10 × chore_weight_snapshot` over completed items, including optional items.
  It is not `10 × completed_checklist_items` once weights differ from 1.
  Equal totals share a rank, and the next distinct total skips the occupied
  positions (competition ranking: 1, 1, 3). Entries are ordered by rank
  ascending, then case-insensitive display name and id, making the response
  deterministic; that tie order never changes the rank numbers. Ranking is
  independent of the configured display order and of `weekly_standings`, and it
  changes when lifetime XP totals change. It is computed per request, never
  stored, and never rewrites ordering behavior.
- Weekly values reset at the Monday boundary in the reporting timezone.

Themes map these facts in their presentation layer:

- **Quest** displays the precomputed `lifetime.xp` and `current_week.xp`
  and uses `level = 1 + floor(XP / 500)`. Achievement rank comes from
  `household.xp_rankings`, the player count from
  `household.active_players`, and the XP gap to first is measured against the
  highest `total_xp`; `household.weekly_standings` no longer supplies the
  rank. The mapping is documented in
  [the Quest mapping](themes.md#quest-xp-mapping).
- **Sticker Club v2** uses `current_week.complete_days` as its sticker count and
  `current_week.days` as its seven-slot week rail. It ignores weekly standings.

A theme may read `household.xp_rankings` for the shared family-wide achievement
rank; it is independent of the weekly standings order and of the child display
order. The themes never write derived data.

### Get checklist completion for a date

```http
GET /family-members/{family_member_id}/assignments/{assignment_id}/completion?completion_date=YYYY-MM-DD
```

Returns the assignment's checklist and completion state for one local calendar
date:

```json
{
  "assignment_id": 42,
  "completion_date": "2026-11-25",
  "checklist_items": [
    { "id": 101, "label": "Wipe counters", "position": 0, "is_required": true, "is_completed": true },
    { "id": 102, "label": "Take out trash", "position": 1, "is_required": false, "is_completed": false }
  ],
  "is_complete": false
}
```

`is_complete` follows the required-item rule documented for the current
assignment. Reads do not create completion rows. A date with no saved state returns every
item unchecked. The date must fall within the assignment's Monday-Sunday week,
otherwise the endpoint returns HTTP 422. Unknown family members, assignments, or
checklist items return HTTP 404; an inactive family member returns HTTP 409.

### Set checklist completion for a date

```http
PUT /family-members/{family_member_id}/assignments/{assignment_id}/checklist-items/{checklist_item_id}/completion
Content-Type: application/json

{ "completion_date": "2026-11-25", "is_completed": true }
```

The write is idempotent and returns the updated item plus the aggregate daily
state:

```json
{
  "assignment_id": 42,
  "completion_date": "2026-11-25",
  "checklist_item": {
    "id": 101,
    "label": "Wipe counters",
    "position": 0,
    "is_required": true,
    "is_completed": true
  },
  "is_complete": false
}
```

Unchecking one item updates only that item's row for that date; records for
other items and other dates remain. Completion writes acquire a SQLite write
reservation before reading and updating, so concurrent requests serialize.
Status codes match the read endpoint, with one addition: HTTP 409
`This chore was claimed by another child today` when a
[one-day takeover claim](#mark-a-claimed-chore-done) exists for that chore and
date. The originally assigned child cannot then complete the same chore for that
day, so the day is not counted complete for them and the XP stays with the
claimant.

### Get completion history

```http
GET /family-members/{family_member_id}/completion-history?limit=50&offset=0
```

Returns historical daily records for every persisted weekly assignment
belonging to the profile. Each assignment contributes one record per day in its
week, including days with no saved completion rows.

```json
{
  "items": [
    {
      "assignment_id": 42,
      "week_start": "2026-11-23",
      "week_end": "2026-11-29",
      "chore_name": "Kitchen",
      "chore_description": "Reset the kitchen after dinner",
      "chore_weight": 2,
      "completion_date": "2026-11-25",
      "completion_status": "incomplete"
    }
  ],
  "total": 14,
  "limit": 50,
  "offset": 0
}
```

- Records are ordered newest date first, with assignment ID as a deterministic
  tie-breaker.
- `limit` is 1-100 (default 50); `offset` is non-negative (default 0).
- `completion_status` is `complete` when every required snapshot item has a
  saved completed row, or when the assignment has no required items and the day
  is not in the future. It is `incomplete` when required items remain and at
  least one checklist row exists for the day; otherwise it is
  `not_yet_recorded`. Optional rows are tracked but never block completion.
- Historical records remain available after a profile or chore is deactivated.
  Catalog edits do not change assignment snapshots, including each record's
  `chore_weight` snapshot.
- An unknown profile returns HTTP 404. A known profile with no assignments
  returns HTTP 200 with an empty page.

### Get a child's token balance and weekly earnings

```http
GET /family-members/{family_member_id}/tokens
```

Returns the active child's derived balance and household-local weekly earnings:

```json
{
  "family_member_id": 1,
  "display_name": "Alex",
  "balance": 12,
  "tokens_earned_this_week": 5,
  "week_start": "2026-11-23",
  "week_end": "2026-11-29"
}
```

`balance` is the sum of all ledger amounts for the child and is never stored.
`tokens_earned_this_week` is the sum of positive `chore_award` entries whose
household-local `activity_date` falls in the current Monday-Sunday week in
`CHORE_TRACKER_REPORT_TIMEZONE`; adjustments, reward charges, and refunds do not
count as earnings. Unknown profiles return HTTP 404; inactive profiles return
HTTP 409.

### List a child's token history

```http
GET /family-members/{family_member_id}/token-transactions?limit=50&offset=0
```

Returns ledger entries newest first (`created_at`, then `id`), with
`balance_after` derived from the immutable ordered ledger:

```json
{
  "items": [
    {
      "id": 7,
      "family_member_id": 1,
      "amount": 2,
      "transaction_type": "chore_award",
      "description": "Kitchen completed on 2026-11-25",
      "activity_date": "2026-11-25",
      "created_at": "2026-11-25T18:04:12.000Z",
      "source_type": "weekly_assignment",
      "source_id": "42",
      "actor_administrator_id": null,
      "actor_administrator_email": null,
      "balance_after": 12
    }
  ],
  "total": 5,
  "limit": 50,
  "offset": 0
}
```

`amount` is signed and non-zero. Transaction types are `chore_award`,
`reward_redemption`, `admin_adjustment`, and `redemption_refund`.
`activity_date` is the household-local reporting date; `created_at` is UTC. The
page size is 1-100 (default 50) and `offset` is non-negative. Unknown profiles
return HTTP 404; inactive profiles return HTTP 409.

### List active rewards for a child

```http
GET /family-members/{family_member_id}/available-rewards
```

Returns active catalog rewards ordered by `sort_order` then `id`:

```json
{
  "rewards": [
    {
      "id": 2,
      "name": "Movie night",
      "description": "Pick a film.",
      "token_cost": 5,
      "is_active": true,
      "sort_order": 0
    }
  ]
}
```

Inactive rewards are excluded. Unknown profiles return HTTP 404; inactive
profiles return HTTP 409. Child-facing token endpoints require no administrator
session and keep the household trust model.

### List a child's reward requests

```http
GET /family-members/{family_member_id}/reward-redemptions?limit=50&offset=0
```

Returns the selected child's requests newest first with `items`, `total`,
`limit`, `offset`, and the same redemption shape shown under
[administrator redemption transitions](#administrator-redemption-transitions).
Request snapshots preserve the reward name, description, and cost from request
time; events are ordered oldest first. Unknown profiles return HTTP 404 and
inactive profiles HTTP 409.

### Request a reward

```http
POST /family-members/{family_member_id}/reward-redemptions
Content-Type: application/json

{ "reward_id": 2 }
```

Creates a pending request and its initial audit event in one immediate SQLite
transaction, and returns HTTP 201 with the pending redemption record. Requesting a
reward checks that the child and reward are active and that the current balance
is at least the reward cost, but it neither charges nor reserves tokens; a
successful request leaves the balance unchanged. Reward name, description, and
cost are snapshotted. At most one pending request exists per child and reward: a
repeat while pending returns HTTP 409, while a resolved request does not block a
new one. Unknown child or reward returns HTTP 404; inactive child, inactive
reward, insufficient balance, or duplicate pending request returns HTTP 409;
invalid or extra fields return HTTP 422.

## Theme endpoints

### List the theme catalog

```http
GET /themes
```

Public, ordered catalog:

```json
[
  {
    "id": "homestead",
    "name": "Homestead",
    "preview_image": "/theme-previews/homestead.png"
  },
  {
    "id": "quest",
    "name": "Quest",
    "preview_image": "/theme-previews/quest.png"
  },
  {
    "id": "sticker-club-v2",
    "name": "Sticker Club v2",
    "preview_image": "/theme-previews/sticker-club-v2.png"
  }
]
```

The API is the source of truth for available ids and preview paths. Preview
images are frontend assets. Homestead is the frontend fallback default.

### Set a child's theme

```http
PUT /family-members/{family_member_id}/theme
Content-Type: application/json

{ "theme_id": "quest" }
```

Idempotent. Returns `{"theme_id":"quest"}`. An unknown child returns HTTP 404,
an inactive child HTTP 409, and an unavailable theme HTTP 422. This endpoint
follows the unauthenticated household trust model.

### Set the signed-in administrator's theme

```http
PUT /auth/me/theme
Content-Type: application/json

{ "theme_id": "sticker-club-v2" }
```

Requires an authenticated administrator and the same-origin check. Idempotent;
returns the stored theme id. Preferences are stored per administrator row.
Unavailable themes return HTTP 422. See [Themes](themes.md) for the full
preference and caching behavior.

## Authentication endpoints

All `POST` authentication endpoints require the same-origin check.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/auth/setup` | none | Report `{"setup_required": bool, "enrollment_pending": bool}` |
| `POST` | `/auth/setup/start` | none | Claim the initial administrator and start passkey registration |
| `POST` | `/auth/setup/finish` | none | Verify the registration and create a session |
| `POST` | `/auth/login/options` | none | Start passkey authentication for an email |
| `POST` | `/auth/login/finish` | none | Verify authentication and create a session |
| `GET` | `/auth/me` | admin | Return the signed-in administrator, including `theme_id` |
| `PUT` | `/auth/me/theme` | admin + origin | Save the administrator theme |
| `POST` | `/auth/logout` | origin | Delete the session and clear the cookie |
| `POST` | `/auth/administrators` | admin + origin | Create a second-administrator enrollment invitation |
| `POST` | `/auth/enrollment/options` | origin | Start passkey enrollment from an invitation token |
| `POST` | `/auth/enrollment/finish` | origin | Verify enrollment and create a session |

Request shapes:

```json
{ "email": "admin@example.test" }
```

for setup, login, and administrator creation, and:

```json
{ "token": "one-time-enrollment-token" }
```

for enrollment options.

`setup/start`, `login/options`, and `enrollment/options` return a
`challenge_id` plus WebAuthn `options`. The browser passes the credential to the
matching `finish` endpoint:

```json
{ "challenge_id": "...", "credential": { } }
```

`POST /auth/administrators` returns `{"enrollment_token":"..."}`. The frontend
builds a one-time link at `/admin/enroll#token=...`. The link expires after 24
hours and the application allows at most two administrator records.

Passkey challenges expire after five minutes and are consumed once. The server
validates registration and authentication against the configured relying-party
ID and exact origin. Only credential IDs, public keys, signature counters, and
transport metadata are stored. See
[Administrator bootstrap and passkeys](operations.md#administrator-bootstrap-and-passkeys).

Common authentication errors:

| Status | Meaning |
| --- | --- |
| 401 | Authentication required, no enrolled administrator, or authentication failed |
| 403 | Origin does not match the configured passkey origin |
| 409 | Setup already claimed/completed, duplicate email, credential duplicate, or administrator limit reached |
| 400 | Invalid, expired, reused, or unverifiable challenge/invitation |
| 422 | Invalid email or theme id |

## Administrator family-management endpoints

These require an administrator session; mutations also require the
same-origin check.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/family-members` | List all profiles, including inactive |
| `POST` | `/family-members` | Create a profile |
| `GET` | `/family-members/{family_member_id}` | Read one profile |
| `PATCH` | `/family-members/{family_member_id}` | Rename, activate/deactivate, or set date of birth |

Create body:

```json
{ "display_name": "Alex", "is_active": true, "date_of_birth": "2018-11-25" }
```

`date_of_birth` is optional on create and update. Send an ISO `YYYY-MM-DD`
date to set it; omit it to leave the stored value unchanged. Family-member
responses include `date_of_birth` (`null` when unset). Age is never stored:
the administrator UI calculates the current age from this date, and weekly
generation calculates it again on the generation date. See
[minimum-age eligibility](weekly-rotation.md#minimum-age-eligibility).

Update body accepts any of these fields; at least one is required:

```json
{ "display_name": "Alexandra", "is_active": false }
```

Display names are trimmed and limited to 100 characters. Duplicate display
names are allowed. Inactive profiles keep their historical assignments and
completion records. There is no delete operation.

Status codes: unknown profile 404; blank, too long, empty update, or null field
422.

## Administrator chore-management endpoints

These require an administrator session; mutations also require the
same-origin check.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/chores` | List chores with ordered checklist items |
| `POST` | `/chores` | Create an inactive chore |
| `GET` | `/chores/{chore_id}` | Read one chore |
| `PATCH` | `/chores/{chore_id}` | Update name, description, weight, classification, minimum age, or active state |
| `POST` | `/chores/{chore_id}/checklist-items` | Add a checklist item |
| `PATCH` | `/chores/{chore_id}/checklist-items/{item_id}` | Update label or active state |
| `DELETE` | `/chores/{chore_id}/checklist-items/{item_id}` | Delete a checklist item |
| `PUT` | `/chores/{chore_id}/checklist-order` | Reorder every checklist item |

Create body:

```json
{
  "name": "Kitchen",
  "description": "Reset the kitchen after dinner",
  "weight": 2,
  "classification": "primary",
  "minimum_age": 12,
  "token_value": 2
}
```

`classification` is required on create and must be `primary`, `secondary`, or
`tertiary`. `minimum_age` is optional on create and update: send a whole
number from 0 to 120 to set or change it, and send `null` on update to clear
it (one of the only fields that accepts `null`). Chore responses include `minimum_age` (`null` when unset). Fractions, booleans, strings, and values
outside 0-120 are rejected with HTTP 422. See [minimum-age eligibility](weekly-rotation.md#minimum-age-eligibility).
`token_value` defaults to `0` and must be a non-negative whole number
within the SQLite integer range; booleans, fractions, and negative values
are rejected with HTTP 422. `0` earns no tokens and means ordinary family
responsibility, not a paid chore. Existing assignments keep their saved snapshot
when the live value changes.

New chores are always created inactive. A chore cannot be activated until it has
at least one active checklist item, and an active chore must be deactivated
before its last active checklist item can be deactivated or removed.

Checklist item bodies:

```json
{ "label": "Wipe counters" }
```

`is_required` defaults to `true`. Set it to `false` to mark guidance that does
not block daily completion:

```json
{ "label": "Wipe counters", "is_active": true, "is_required": false }
```

The required/optional flag and the chore weight are copied into the immutable
weekly assignment snapshot when assignments are generated. Later catalog edits
do not rewrite an existing snapshot.

Reorder body must contain every checklist item for the chore exactly once:

```json
{ "ordered_item_ids": [3, 1, 2] }
```

Catalog changes never update assignment snapshots or daily completion records.
Deleting a catalog item only clears the historical snapshot's
`source_checklist_item_id` reference through `ON DELETE SET NULL`; the snapshot
label and completion history remain. There is no chore delete operation;
deactivate instead.

Status codes: unknown chore or item 404; invalid/blank/too-long values,
invalid weight values, invalid classification values, duplicate or incomplete
order 422; activation without an active item 422; removing the last active item
from an active chore 409.

### Chore weight

Every chore carries a reward-neutral weight:

- The value is an integer from 0 to 10. New chores default to 1. Existing
  chores and existing weekly assignment snapshots were backfilled to 1, so
  introducing weights does not change current rewards.
- `0` means no reward weight and `1` is the baseline. Higher values express
  relatively more effort or reward value.
- `POST /chores` and `PATCH /chores/{chore_id}` accept `weight`, and chore
  create, list, get, and update responses include it. Fractions, booleans,
  strings, and values outside 0-10 are rejected with HTTP 422.
- Weight is chore-level. Optional checklist items have no separate weight; the
  chore's weight applies to the chore as a whole.
- The weight is snapshotted into each weekly assignment when assignments are
  generated. Changing a chore's weight affects the next generated week and never
  rewrites existing assignments, completion history, or reports.
- The domain assigns no XP, stickers, or other rewards. Each consuming frontend
  is responsible for mapping the shared weight to its own reward system; this
  domain only stores and returns the value. Sticker Club's mapping lives in
  [Sticker Club v2](themes.md#sticker-club-v2).

### Chore token value

Every chore carries a non-negative integer token value:

- New chores default to `0`. `0` earns no tokens and means ordinary family
  responsibility; it is not an unconfigured or paid chore.
- `POST /chores` and `PATCH /chores/{chore_id}` accept `token_value`; chore
  create, list, get, and update responses include it. Booleans, fractional
  numbers, strings, and negative values are rejected with HTTP 422; values must
  fit SQLite/API integer bounds.
- The live value is copied into the immutable token snapshot when weekly
  assignments are generated or a one-day claim is created. Changing it affects
  later generated weeks and new claims, never existing assignments or claims.
  Assignments and claims created before tokens existed keep `NULL` snapshots and
  never create automatic awards.
- Token value is separate from chore weight, Quest XP, Sticker Club counts, and
  weekly report reward flags.

### Chore classification

Every chore carries one of three classifications:

- `primary` chores take part in the weekly assignment rotation and in one-day
  chore claims.
- `secondary` and `tertiary` chores are catalog-only. They are never scheduled
  or assigned.

`POST /chores` requires `classification`; `PATCH /chores/{chore_id}` accepts it
to change a chore's tier. Chore create, list, get, and update responses include
`classification`. Any value other than `primary`, `secondary`, or `tertiary`
is rejected with HTTP 422.

`classification` is `null` for a chore that was never classified, which
includes every chore created before classifications existed. A `null`
classification is not treated as `primary`: an unclassified chore is excluded
from the weekly rotation and from one-day claims until it is classified.
Changing a classification never rewrites an existing weekly assignment; it
affects only the weeks generated after the change. See
[chore classifications](weekly-rotation.md#chore-classifications).

## Administrator assignment-generation endpoints

These require an administrator session and the same-origin check. Manual
generation uses the same deterministic rotation, active catalog ordering,
validation, and atomic persistence as the scheduled Monday rollover.

### Generate assignments for a week

```http
POST /assignments
Content-Type: application/json

{ "week": "2026-11-23" }
```

`week` is any local calendar date. It is normalized to the Monday-Sunday week in
`CHORE_TRACKER_REPORT_TIMEZONE`, so `2026-11-25` and `2026-11-23` select the same
week. The operation is safe to retry: a week that already has assignments is
returned unchanged. Minimum-age eligibility is calculated from each child's
date of birth on the actual generation date in
`CHORE_TRACKER_REPORT_TIMEZONE` — today for manual generation, never the
selected week's Monday — so generating a past or future week still uses
today's ages. See [minimum-age eligibility](weekly-rotation.md#minimum-age-eligibility).

A newly generated week returns HTTP 201:

```json
{
  "week_start": "2026-11-23",
  "week_end": "2026-11-29",
  "status": "generated",
  "assignment_count": 2,
  "assignments": [
    {
      "id": 12,
      "family_member_id": 1,
      "family_member_name": "Alex",
      "chore_id": 3,
      "chore_name": "Kitchen",
      "chore_weight": 2,
      "chore_token_value": 2,
      "week_start": "2026-11-23",
      "week_end": "2026-11-29"
    }
  ]
}
```

An existing week returns HTTP 200 with the same shape and
`"status": "already_exists"`. No assignment rows or snapshots are changed.

Each assignment echoes the chore weight and nullable `chore_token_value`
snapshots captured for that week. Weight and token-value changes made after
generation affect later weeks only.

Only Primary chores are eligible for the rotation. A chore with a minimum age
is assigned only to an eligible child; when no active child meets it, the
chore remains unassigned and generation still succeeds. When there are fewer eligible
chores than active children, the week is generated as a partial plan: the
children beyond the available chores receive no assignment, and
`assignment_count` is smaller than the number of active children. Generation
does not fail because the catalog is too small.

Manual generation never creates a weekly report and never advances
`weekly_rollover_state`. When the rollover later reaches that week, it reuses the
existing assignments and still generates the report for the preceding week.

The first generated week becomes the immutable rotation anchor. Before an
anchor exists, a manual request can establish it with the current week or an
earlier week; a future week is rejected until an anchor exists. After the
anchor exists, past and future weeks at or after the anchor are accepted.
Weeks before the anchor are rejected.

Status codes: unauthenticated 401; untrusted origin 403; a future week before
the anchor exists or a week before the anchor 409; invalid date, extra fields,
or a date whose week would exceed the supported calendar range 422.

## Weekly report endpoints

These require an administrator session. Reports are created only by the Monday
rollover and their snapshot rows are immutable; the only report write is
recording a reward for one entry. Unauthenticated requests return HTTP 401.

### List report headers

```http
GET /reports
```

Returns finalized report headers newest week first:

```json
[
  {
    "id": 7,
    "week_start": "2026-11-16",
    "week_end": "2026-11-22",
    "generated_at": "2026-11-23T10:00:00Z",
    "summary": {
      "family_member_count": 2,
      "total_days": 14,
      "completed_days": 10,
      "incomplete_days": 4
    }
  }
]
```

### Get one report

```http
GET /reports/{week_start}?limit=25&offset=0
```

Returns one finalized report header plus a bounded page of entries:

```json
{
  "id": 7,
  "week_start": "2026-11-16",
  "week_end": "2026-11-22",
  "generated_at": "2026-11-23T10:00:00Z",
  "summary": {
    "family_member_count": 2,
    "total_days": 14,
    "completed_days": 10,
    "incomplete_days": 4
  },
  "entries": [
    {
      "id": 12,
      "family_member_name": "Alex",
      "chore_name": "Kitchen",
      "chore_description": "Reset the kitchen after dinner",
      "completed_days": 7,
      "incomplete_days": 0,
      "days": [
        { "date": "2026-11-16", "status": "complete" },
        { "date": "2026-11-17", "status": "complete" }
      ],
      "reward": null
    }
  ],
  "total": 2,
  "limit": 25,
  "offset": 0
}
```

`limit` is 1-100 (default 25), and `offset` is non-negative. Each entry always
contains seven day rows. Values are read from the persisted report snapshot,
never recalculated from current household data. An unknown week returns HTTP
404. Invalid pagination returns HTTP 422.

The administrator UI uses five entries per page, but the API allows up to 100.
Each day's `complete` status is calculated from required checklist snapshot
items only; optional items never make a day incomplete.

Each entry's `reward` is `null` until the child's reward is recorded. After
marking, it contains the persisted audit record:

```json
{
  "rewarded_at": "2026-11-26T15:30:00Z",
  "rewarded_by": {
    "administrator_id": 1,
    "email": "admin@example.test"
  }
}
```

### Mark a report entry rewarded

```http
PUT /reports/{week_start}/entries/{entry_id}/reward
```

Records that the reward for one child's reporting week has been given. The path
identifies the immutable report entry, so reward state is tracked independently
for each child and week. The request has no body and returns the persisted
reward:

```json
{
  "rewarded_at": "2026-11-26T15:30:00Z",
  "rewarded_by": {
    "administrator_id": 1,
    "email": "admin@example.test"
  }
}
```

The timestamp is the server time at the first successful marking, and the
administrator identity comes from the authenticated session. Repeated requests
for the same entry are idempotent: they return the original audit record
without creating a conflicting duplicate, and the first recorded action is
preserved even when a different administrator repeats the request. There is no
unmark or acknowledged/reviewed status.

`week_start` is normalized to Monday, and the entry must belong to that week's
finalized report. A successful request returns HTTP 200. Unknown reports,
unknown entries, and out-of-week entries return HTTP 404; malformed dates,
non-positive entry ids, or entry ids beyond SQLite's signed 64-bit range return
HTTP 422. The endpoint requires an administrator session and a trusted origin:
unauthenticated requests return 401 and untrusted origins return 403. Reward
rows are append-only and never modify the report snapshot.

## Administrator token economy endpoints

All administrator token endpoints require the `chore_tracker_session` cookie;
mutations also require the trusted `Origin` header described in
[Conventions](#conventions). Missing or invalid sessions return HTTP 401 and
missing or untrusted origins return HTTP 403.

### List active balances

```http
GET /token-balances
```

Returns active children ordered by case-insensitive display name then ID:

```json
[
  { "family_member_id": 1, "display_name": "Alex", "balance": 8 }
]
```

Inactive children are excluded from active balances but their ledger and
redemption history remains browsable.

### Browse the token ledger

```http
GET /token-transactions?family_member_id=1&start_date=2026-11-01&end_date=2026-11-30&transaction_type=chore_award&limit=50&offset=0
```

Returns the same paginated ledger page shape as the child endpoint, with all
filters optional. `family_member_id` accepts existing active or inactive
children; unknown child filters return HTTP 404. `start_date` and `end_date`
filter the household-local `activity_date` inclusively; a start after end
returns HTTP 422. `transaction_type` accepts the four ledger types. Entries
include administrator actor id and email when an administrator acted. Limit is
1-100 (default 50) and offset is non-negative.

### Reward catalog

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/rewards` | List all rewards, including inactive, ordered by `sort_order`, then `id` |
| `POST` | `/rewards` | Create a reward |
| `PATCH` | `/rewards/{reward_id}` | Edit a reward |
| `PUT` | `/rewards/order` | Reorder the complete reward catalog |

Create body:

```json
{
  "name": "Movie night",
  "description": "Pick a film.",
  "token_cost": 5,
  "is_active": true
}
```

Update body accepts any of `name`, `description`, `token_cost`, and `is_active`;
at least one field is required and nulls are rejected. Reward names are trimmed
and non-empty, descriptions are trimmed, and `token_cost` is a strict positive
integer within SQLite/API bounds; booleans, fractions, strings, zero, and
negative costs are rejected with HTTP 422. New rewards append to the end of the
ordering. A reward response includes `id`, `name`, `description`, `token_cost`,
`is_active`, and `sort_order`.

Reorder body must contain every reward ID exactly once and nothing else:

```json
{ "ordered_reward_ids": [3, 1, 2] }
```

Duplicate, missing, extra, unknown, or non-positive IDs return HTTP 422. Editing
or deactivating a reward never rewrites existing redemption snapshots, and an
already-pending request may still be approved after deactivation. There is no
reward delete path.

### Create a reasoned token adjustment

```http
POST /token-adjustments
Content-Type: application/json

{
  "family_member_id": 1,
  "amount": 5,
  "reason": "Helped with the garage"
}
```

In one immediate transaction, validates an active child, derives the previous
balance, rejects deductions that would make the balance negative, appends a
unique `admin_adjustment:{uuid}` ledger row with the acting administrator and
local activity date, and returns HTTP 201:

```json
{
  "transaction": {
    "id": 9,
    "family_member_id": 1,
    "amount": 5,
    "transaction_type": "admin_adjustment",
    "description": "Helped with the garage",
    "activity_date": "2026-11-25",
    "created_at": "2026-11-25T19:00:00Z",
    "source_type": null,
    "source_id": null,
    "actor_administrator_id": 1,
    "actor_administrator_email": "admin@example.test",
    "balance_after": 12
  },
  "previous_balance": 7,
  "new_balance": 12,
  "reason": "Helped with the garage"
}
```

`amount` is a strict non-zero signed integer within SQLite/API bounds (booleans,
fractions, strings, and zero are rejected with HTTP 422). `reason` is trimmed
and required. Unknown children return HTTP 404; inactive children and
insufficient deductions return HTTP 409. A failed request never inserts a ledger
row. There is no separate preview/commit protocol; the administrator UI confirms
before sending this request.

### List reward redemptions

```http
GET /reward-redemptions?family_member_id=1&status=pending&limit=50&offset=0
```

Returns the queue newest first with `items`, `total`, `limit`, `offset`. Filters
are optional; unknown child filters return HTTP 404, invalid statuses return
HTTP 422, and inactive children remain visible for resolving requests pending
when they were deactivated. Each item includes `id`, `family_member_id`,
`family_member_name`, `reward_id`, snapshotted `reward_name`,
`reward_description`, `token_cost`, `status`, `requested_at`, `updated_at`,
nullable `approved_at`, `rejected_at`, `fulfilled_at`, `cancelled_at`,
`refunded_at`, nullable `decision_reason` and `decision_administrator_id`, and
ordered `events` (`id`, `from_status`, `to_status`, `administrator_id`,
`administrator_email`, `reason`, `created_at`).

### Administrator redemption transitions

| Method | Path | Body | Allowed current state | Effect |
| --- | --- | --- | --- | --- |
| `POST` | `/reward-redemptions/{id}/approval` | none | `pending` | Recheck affordability, append `-token_cost` charge, move to `approved` |
| `POST` | `/reward-redemptions/{id}/rejection` | `{"reason":"..."}` | `pending` | Require trimmed explanation; move to `rejected`, no charge |
| `POST` | `/reward-redemptions/{id}/fulfillment` | none | `approved` | Move to `fulfilled`, no second charge |
| `POST` | `/reward-redemptions/{id}/cancellation` | none | `approved` | Append one `+token_cost` compensating refund, move to `cancelled` |
| `POST` | `/reward-redemptions/{id}/refund` | none | `fulfilled` | Append one `+token_cost` compensating refund, move to `refunded` |

Each transition runs in one `BEGIN IMMEDIATE` transaction that reloads the
current projection, compares state, rechecks balance for approval, appends the
deterministic ledger effect when applicable, updates the projection, and appends
one actor/timestamp/reason event before commit. Ledger keys are
`reward_redemption:{redemption_id}:charge` and
`reward_redemption:{redemption_id}:refund`; cancellation and refund share the
refund key so an approved or fulfilled request can never be refunded twice.
Retaining original ledger rows is required; refunds never delete charges.

Repeating the current-state operation (approval while approved, rejection while
rejected, fulfillment while fulfilled, cancellation while cancelled, refund
while refunded) returns HTTP 200 with the current record and creates no new
ledger entry or event. Other stale transitions return HTTP 409 with
`That redemption cannot change from its current status`. Approving without
enough current tokens returns HTTP 409 without modifying the projection or
ledger. Missing redemptions return HTTP 404, invalid IDs or blank/overlong
rejection explanations return HTTP 422. The endpoints return the updated
redemption record including ordered events.

Token rewards are separate from [weekly report rewards](#mark-a-report-entry-rewarded):
report reward flags are append-only audit records on report entries and never
create or modify token ledger entries.

## Health endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health/live` | Process liveness; does not access SQLite |
| `GET` | `/health/ready` | SQLite accessibility and current Alembic revision |
| `GET` | `/health` | Alias for readiness |

Healthy responses are HTTP 200 `{"status":"ok"}`. Readiness returns HTTP 503
`{"status":"not_ready"}` when the database is unavailable or its schema is not
current. Readiness never exposes paths or database errors. Apply migrations
explicitly with `alembic upgrade head` before expecting readiness.
