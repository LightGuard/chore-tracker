# Weekly assignment rotation policy

## Week initialization

The first assignment week is the first Monday on or after the date the initial
assignment is generated. That Monday is the rotation anchor. The anchor must be
retained as rotation state and supplied when planning later weeks; it must not
be recalculated for every week. The scheduled rollover generates week `W` with
`W` as its initialization date. Manual generation has the additional rules
described in [Manual generation](#manual-generation).

A week is identified by its Monday week_start. Assignment generation is
deterministic for the same active family members, eligible chores, week start,
and rotation anchor.

## Chore classifications

Every chore carries one of three classifications:

- **Primary** chores take part in the weekly assignment rotation and in
  one-day chore claims.
- **Secondary** and **Tertiary** chores are catalog-only. Administrators
  classify and manage them, but they are never scheduled or assigned.

Chores created before classifications existed have no classification. The
migration that adds the column does not set one, so a pre-existing chore stays
unclassified instead of silently becoming Primary. An unclassified chore is
excluded from the rotation and from one-day claims until an administrator
classifies it.

Changing a classification never rewrites an existing weekly assignment. The
new classification applies to the weeks generated after the change.

## Minimum-age eligibility

A chore may carry an optional minimum age (0-120). A chore with no minimum
age remains eligible for every active child, including a child with no
recorded date of birth. Once a minimum age is set, automatic generation
assigns the chore only to a child whose calculated age on the generation
date is at least the minimum. A child whose birthday falls on the
generation date has reached the new age that day. A child with no date of
birth is never auto-assigned a chore that sets a minimum age.

The generation date is the actual local calendar date in
`CHORE_TRACKER_REPORT_TIMEZONE` when generation runs:

- the scheduled Monday rollover uses its run date;
- manual generation uses the day the administrator requests it, never the
  selected week's Monday. Generating a past or future week by hand therefore
  still judges age as of today.

When at least one child meets a chore's minimum age, the planner may assign
that chore only to an eligible child while preserving one Primary chore per
child and one child per chore per week. When no active child meets the
minimum, the chore remains unassigned for that week and generation still
succeeds; other eligible assignments are generated normally. When no
eligible chore sets a minimum age, the plan is exactly the legacy rotation
described below.

Age restrictions apply to automatic weekly assignment generation only.
They do not prevent a child from claiming an unassigned chore for one day,
and they do not block any explicit administrator assignment made outside
generation; such an override would not change the generation rules.
Changing a date of birth or a minimum age affects only weeks generated
afterwards. Existing assignments and snapshots are never rewritten, and a
later birthday never retroactively changes a generated week.

## Stable ordering

Only active family members and eligible chores participate. A chore is
eligible when it is active and classified as Primary and, when it sets a
minimum age, the child being paired meets it on the generation date (see
[Minimum-age eligibility](#minimum-age-eligibility)). Family members are
ordered by display_name using case-insensitive comparison, then by ascending
database ID. Chores are ordered by name using case-insensitive comparison,
then by ascending database ID. IDs break ties, including names that differ only
by case.

## Assignment algorithm

Let N be the number of active family members, M the number of eligible
(Primary) chores, W the number of whole weeks since the rotation anchor, and i
a family member's zero-based position in stable member order.

The assigned chore position for member i is:

    (W + i) modulo M

Each active child receives at most one Primary chore, and each Primary chore is
assigned to at most one child in the same week. When there are more eligible
chores than children, remaining chores are unassigned for that week. The
starting position advances by one chore each week, so the unassigned chores
enter the rotation over time. When the counts are equal, every child advances
to the next chore each week.

When M is less than N, generation still succeeds with a partial plan: the
children beyond the available chores receive no chore for that week. Planning
does not fail because the catalog is too small, and it never assigns the same
chore to two children or reuses a chore inside one week.

If there are no active family members or no eligible chores, the plan is empty.

## Manual generation

An authenticated administrator can generate a selected week from
**Weekly assignments** on `/admin` or `POST /assignments`. Manual generation
calls the same planning function and atomic persistence as the scheduled
rollover, so the same catalog state, week start, and rotation anchor produce the
same assignments. Minimum-age eligibility is judged on the day the manual
request runs, not on the selected week (see
[Minimum-age eligibility](#minimum-age-eligibility)).

The selected local date is normalized to its Monday in the reporting timezone.
The operation is idempotent: requesting an already-generated week returns its
existing assignments with an `already_exists` result and never replaces rows or
snapshots.

On a database with no rotation anchor yet:

- the current week or an earlier week can be generated and becomes the anchor;
- a future week is rejected until the anchor exists, so a manual request cannot
  prevent the scheduled rollover from generating the current week.

After the anchor exists, any week at or after it, including past and future
weeks, can be generated. A week before the anchor is rejected.

Manual generation does not create a weekly report and does not advance the
durable rollover checkpoint. When the scheduled rollover later reaches that
assignment week, it reuses the existing assignments and generates the report for
the preceding week.

## Catalog changes

Family-member and chore activation changes affect the next generated weekly
plan. Chore weight edits behave the same way: the weight captured at generation
stays with that week, and a new weight applies to the next generated week.
Classification changes behave the same way: a chore's classification applies
from the next generated week, and existing assignments keep the chore they were
generated with. Date-of-birth and minimum-age edits behave the same way:
they apply from the next generated week and never alter an existing
assignment. None of these changes cause an already-started week's
assignments to be regenerated. Weekly
assignment rows and their checklist snapshots are historical records: the
assignment row keeps the chore weight captured at generation, and each item
keeps its required/optional flag. The database's immutable-history constraints
protect existing assignments.

The next week's plan uses the then-current active members and chores, ordered by
the rules above, and the same original rotation anchor. Existing assignments
must be retained rather than replaced when a week is already generated.

## One-day claims

A child can claim an active Primary chore that the rotation did not assign
for the current Monday-Sunday week, for the current local date only. Secondary,
Tertiary, and unclassified chores are never offered and never claimed. A claim
creates an immutable one-day record outside `weekly_assignments`; it never
adds, replaces, or regenerates a weekly assignment and never moves the rotation
anchor.
Availability is evaluated per local date, so a claimed chore is no longer
available for that date but can be claimed again on a later date while it
remains unassigned for the week.

From 20:00 local time until the end of the day, a chore weekly-assigned to a
different active child that is not done today also becomes claimable as a
one-day takeover. The child's own weekly chore and chores that are already
complete are never offered. A takeover still creates only the one-day claim
record: it never edits the original weekly assignment, its checklist snapshots,
or its completion rows. If the claiming child marks the claim done, they earn
its weight-derived XP and the originally assigned child's day is not counted as
complete: that child's checklist writes for the chore and day are rejected so
the chore cannot be completed twice. See
[available chores and claims](api.md#list-chores-available-to-claim).

## Implementation boundary

The plan_weekly_assignments function is a pure planning function. It does not
read the system clock, access SQLite, create assignment records, or mutate
existing assignments. The caller supplies the week being planned, the
retained rotation anchor, and the generation date used for minimum-age
checks. Persistence and weekly rollover orchestration are
separate responsibilities.
