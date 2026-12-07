"""Application use cases for unauthenticated child-facing views."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

from chore_tracker.application.services.achievement_rankings import xp_rankings
from chore_tracker.application.services.quest_rewards import xp_for_weighted_items

# From 20:00 in the report timezone, a chore assigned to another child that
# is not done today can be claimed as a one-day takeover. Before that hour a
# chore is claimable only when the weekly rotation left it unassigned.
CLAIM_TAKEOVER_HOUR = 20


class ChildViewError(Exception):
    """Application error translated by the HTTP adapter."""

    status_code = 500
    detail = "The child view request could not be completed."


class FamilyMemberNotFound(ChildViewError):
    status_code = 404
    detail = "Family member was not found"


class FamilyMemberInactive(ChildViewError):
    status_code = 409
    detail = "Family member is inactive"


class WeeklyAssignmentNotFound(ChildViewError):
    status_code = 404
    detail = "Weekly assignment was not found"


class CurrentAssignmentNotFound(ChildViewError):
    status_code = 404
    detail = "No weekly assignment exists for this family member"


class CompletionDateOutsideAssignment(ChildViewError):
    status_code = 422
    detail = "Completion date must be within the weekly assignment"


class ChecklistItemNotFound(ChildViewError):
    status_code = 404
    detail = "Checklist item was not found in the weekly assignment"


class ChoreNotFound(ChildViewError):
    status_code = 404
    detail = "Chore was not found"


class ChoreInactive(ChildViewError):
    status_code = 409
    detail = "Chore is not active"


class ChoreAlreadyAssigned(ChildViewError):
    status_code = 409
    detail = "Chore is already assigned for this week"


class ChoreNotClaimable(ChildViewError):
    status_code = 409
    detail = "Chore is not available to claim"


class ChoreAlreadyClaimed(ChildViewError):
    status_code = 409
    detail = "Chore has already been claimed for this day"


class ChoreAlreadyDone(ChildViewError):
    status_code = 409
    detail = "Chore has already been completed today"


class ClaimNotFound(ChildViewError):
    status_code = 404
    detail = "Chore claim was not found"


class StaleClaim(ChildViewError):
    status_code = 409
    detail = "That claim is not for today"


class ChoreClaimedByAnotherChild(ChildViewError):
    status_code = 409
    detail = "This chore was claimed by another child today"


def _with_quest_xp(member: dict[str, Any]) -> dict[str, Any]:
    """Attach Quest XP derived from the member's weighted completion facts."""
    member["lifetime_xp"] = xp_for_weighted_items(member["lifetime_weighted_items"])
    member["current_week_xp"] = xp_for_weighted_items(
        member["current_week_weighted_items"]
    )
    return member


class ChildViewsService:
    """Coordinate child-facing read and completion use cases."""

    def __init__(self, persistence: Any) -> None:
        self._persistence = persistence

    def list_active_family_members(self) -> list[dict[str, Any]]:
        return self._persistence.list_active_family_members()

    def get_current_assignment(
        self, family_member_id: int, today: date
    ) -> dict[str, Any]:
        result = self._persistence.get_current_assignment(family_member_id, today)
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        if result.get("assignment_missing"):
            raise CurrentAssignmentNotFound
        return result

    def get_assignment_completion(
        self, family_member_id: int, assignment_id: int, completion_date: date
    ) -> dict[str, Any]:
        result = self._persistence.get_assignment_completion(
            family_member_id, assignment_id, completion_date
        )
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        if result.get("assignment_missing"):
            raise WeeklyAssignmentNotFound
        if result.get("date_outside_assignment"):
            raise CompletionDateOutsideAssignment
        return result["completion"]

    @staticmethod
    def _claim_window(now: datetime) -> tuple[date, bool]:
        day = now.date()
        return day, now.hour >= CLAIM_TAKEOVER_HOUR

    def list_claimable_chores(
        self, family_member_id: int, now: datetime
    ) -> dict[str, Any]:
        day, after_takeover_hour = self._claim_window(now)
        result = self._persistence.list_claimable_chores(
            family_member_id, day, after_takeover_hour
        )
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        return result

    def list_claimed_chores(
        self, family_member_id: int, now: datetime
    ) -> dict[str, Any]:
        result = self._persistence.list_claimed_chores(family_member_id, now.date())
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        return result

    def claim_chore(
        self, family_member_id: int, chore_id: int, now: datetime
    ) -> dict[str, Any]:
        day, after_takeover_hour = self._claim_window(now)
        result = self._persistence.claim_chore(
            family_member_id, chore_id, day, after_takeover_hour
        )
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        if result.get("chore_missing"):
            raise ChoreNotFound
        if result.get("chore_inactive"):
            raise ChoreInactive
        if result.get("chore_not_claimable"):
            raise ChoreNotClaimable
        if result.get("assignment_exists"):
            raise ChoreAlreadyAssigned
        if result.get("chore_already_done"):
            raise ChoreAlreadyDone
        if result.get("claim_exists"):
            raise ChoreAlreadyClaimed
        return result["claim"]

    def set_claim_completion(
        self, family_member_id: int, claim_id: int, is_completed: bool, today: date
    ) -> dict[str, Any]:
        result = self._persistence.set_claim_completion(
            family_member_id, claim_id, is_completed, today
        )
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        if result.get("claim_missing"):
            raise ClaimNotFound
        if result.get("stale_claim"):
            raise StaleClaim
        return result["claim"]

    def update_assignment_checklist_completion(
        self,
        family_member_id: int,
        assignment_id: int,
        checklist_item_id: int,
        completion_date: date,
        is_completed: bool,
    ) -> dict[str, Any]:
        result = self._persistence.update_assignment_checklist_completion(
            family_member_id,
            assignment_id,
            checklist_item_id,
            completion_date,
            is_completed,
        )
        if result is None:
            raise FamilyMemberNotFound
        if result.get("inactive"):
            raise FamilyMemberInactive
        if result.get("assignment_missing"):
            raise WeeklyAssignmentNotFound
        if result.get("date_outside_assignment"):
            raise CompletionDateOutsideAssignment
        if result.get("item_missing"):
            raise ChecklistItemNotFound
        if result.get("chore_taken_over"):
            raise ChoreClaimedByAnotherChild
        return result["completion"]

    def get_derived_stats(
        self, family_member_id: int, today: date, timezone_name: str
    ) -> dict[str, Any]:
        week_start = today - timedelta(days=today.weekday())
        week_end = week_start + timedelta(days=6)
        result = self._persistence.get_derived_stats(
            family_member_id, today, week_start, week_end
        )
        if result is None:
            raise FamilyMemberNotFound
        selected = result["selected"]
        if not selected["is_active"]:
            raise FamilyMemberInactive

        selected = _with_quest_xp(selected)
        for member in result["members"]:
            _with_quest_xp(member)

        active_members = [member for member in result["members"] if member["is_active"]]
        active_members.sort(
            key=lambda member: (
                -member["current_week_xp"],
                -member["current_streak"],
                member["display_name"].casefold(),
                member["family_member_id"],
            )
        )
        week_days = [
            {
                "date": row["day"],
                "completed_checklist_items": row["completed_items"],
                "total_checklist_items": row["total_items"],
                "state": row["state"],
            }
            for row in result["current_week_days"]
        ]
        return {
            "family_member_id": selected["family_member_id"],
            "display_name": selected["display_name"],
            "as_of": today.isoformat(),
            "timezone": timezone_name,
            "lifetime": {
                "completed_checklist_items": selected["lifetime_completed_items"],
                "xp": selected["lifetime_xp"],
                "complete_days": selected["lifetime_complete_days"],
                "current_streak": selected["current_streak"],
            },
            "current_week": {
                "week_start": week_start.isoformat(),
                "week_end": week_end.isoformat(),
                "completed_checklist_items": selected["current_week_completed_items"],
                "xp": selected["current_week_xp"],
                "complete_days": selected["current_week_complete_days"],
                "days": week_days,
            },
            "household": {
                "active_players": len(active_members),
                "weekly_standings": [
                    {
                        "family_member_id": member["family_member_id"],
                        "display_name": member["display_name"],
                        "completed_checklist_items": member[
                            "current_week_completed_items"
                        ],
                        "xp": member["current_week_xp"],
                        "complete_days": member["current_week_complete_days"],
                        "current_streak": member["current_streak"],
                    }
                    for member in active_members
                ],
                "xp_rankings": xp_rankings(active_members),
            },
        }

    def get_completion_history(
        self, family_member_id: int, limit: int, offset: int, today: date
    ) -> dict[str, Any]:
        result = self._persistence.get_completion_history(
            family_member_id, limit, offset, today
        )
        if result is None:
            raise FamilyMemberNotFound
        return result
