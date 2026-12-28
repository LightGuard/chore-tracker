"""Deterministic weekly chore rotation planning."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime

from chore_tracker.application.services.age_eligibility import calculate_age
from chore_tracker.application.services.chore_classification import (
    ChoreClassification,
)


class WeekBeforeRotationAnchorError(ValueError):
    """Raised when a requested week precedes the immutable rotation anchor."""

    def __init__(self, week_start: date, rotation_anchor: date) -> None:
        self.week_start = week_start
        self.rotation_anchor = rotation_anchor
        super().__init__(
            "Cannot generate weekly assignments for "
            f"{week_start.isoformat()}: the rotation anchor is "
            f"{rotation_anchor.isoformat()}. Generate that week or a later week."
        )


@dataclass(frozen=True, slots=True)
class RotationFamilyMember:
    """Family member fields used to establish deterministic ordering."""

    id: int
    display_name: str
    is_active: bool = True
    date_of_birth: date | None = None


@dataclass(frozen=True, slots=True)
class RotationChore:
    """Chore fields used to establish deterministic ordering."""

    id: int
    name: str
    is_active: bool = True
    classification: ChoreClassification | None = None
    minimum_age: int | None = None


@dataclass(frozen=True, slots=True)
class WeeklyAssignmentPlan:
    """One planned chore assignment for a family member."""

    family_member_id: int
    chore_id: int


def first_assignment_week(today: date) -> date:
    """Return the first Monday on or after today."""
    return date.fromordinal(today.toordinal() + (7 - today.weekday()) % 7)


def plan_weekly_assignments(
    family_members: Sequence[RotationFamilyMember],
    chores: Sequence[RotationChore],
    week_start: date,
    first_week_start: date,
    *,
    generation_date: date,
) -> tuple[WeeklyAssignmentPlan, ...]:
    """Plan one deterministic weekly assignment set.

    Active members and eligible chores are ordered by case-insensitive display
    name/name, then by database ID. Each week advances the starting chore by
    one position.

    Only Primary chores are eligible. Each child receives at most one Primary
    chore, and each Primary chore is assigned to at most one child. When there
    are fewer eligible chores than active children, the remaining children
    receive no chore for that week.

    ``generation_date`` is the local calendar date on which generation runs.
    It is used only for minimum-age eligibility: a chore with a minimum age is
    assigned only to a child who has reached that age on ``generation_date``.
    It is never derived from ``week_start``, so generating a past or future
    week by hand still judges age as of the day the request runs. When no
    eligible chore sets a minimum age, the plan is exactly the legacy
    rotation.
    """
    if isinstance(generation_date, datetime):
        raise TypeError("generation_date must be a date, not a datetime")
    if week_start.weekday() != 0:
        raise ValueError("week_start must be a Monday")
    if first_week_start.weekday() != 0:
        raise ValueError("first_week_start must be a Monday")
    if week_start < first_week_start:
        raise WeekBeforeRotationAnchorError(week_start, first_week_start)

    active_members = sorted(
        (member for member in family_members if member.is_active),
        key=lambda member: (member.display_name.casefold(), member.id),
    )
    eligible_chores = sorted(
        (
            chore
            for chore in chores
            if chore.is_active and chore.classification is ChoreClassification.PRIMARY
        ),
        key=lambda chore: (chore.name.casefold(), chore.id),
    )

    if not active_members or not eligible_chores:
        return ()

    week_index = (week_start - first_week_start).days // 7
    chore_count = len(eligible_chores)

    if all(chore.minimum_age is None for chore in eligible_chores):
        return tuple(
            WeeklyAssignmentPlan(
                family_member_id=member.id,
                chore_id=eligible_chores[(week_index + index) % chore_count].id,
            )
            for index, member in enumerate(active_members[:chore_count])
        )

    ages = {
        member.id: (
            calculate_age(member.date_of_birth, generation_date)
            if member.date_of_birth is not None
            else None
        )
        for member in active_members
    }

    def is_eligible(member: RotationFamilyMember, chore: RotationChore) -> bool:
        if chore.minimum_age is None:
            return True
        age = ages[member.id]
        return age is not None and age >= chore.minimum_age

    # First pass: keep the legacy rotation pairing wherever it is age-eligible.
    planned: dict[int, int] = {}
    assigned_chore_ids: set[int] = set()
    deferred: list[tuple[RotationFamilyMember, int]] = []
    for index, member in enumerate(active_members):
        preferred_index = (week_index + index) % chore_count
        preferred = eligible_chores[preferred_index]
        if preferred.id not in assigned_chore_ids and is_eligible(member, preferred):
            planned[member.id] = preferred.id
            assigned_chore_ids.add(preferred.id)
        else:
            deferred.append((member, preferred_index))

    # Second pass: each skipped child takes the first still-unassigned chore
    # that is age-eligible for them, scanning forward from their rotation slot.
    for member, preferred_index in deferred:
        for offset in range(chore_count):
            candidate = eligible_chores[(preferred_index + offset) % chore_count]
            if candidate.id in assigned_chore_ids:
                continue
            if not is_eligible(member, candidate):
                continue
            planned[member.id] = candidate.id
            assigned_chore_ids.add(candidate.id)
            break

    return tuple(
        WeeklyAssignmentPlan(family_member_id=member.id, chore_id=planned[member.id])
        for member in active_members
        if member.id in planned
    )
