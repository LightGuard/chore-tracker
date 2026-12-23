"""Application use cases for family-member and chore management."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Protocol

from chore_tracker.application.services.chore_classification import (
    CLASSIFICATION_VALUES,
    ChoreClassification,
)

CHORE_WEIGHT_MIN = 0
CHORE_WEIGHT_MAX = 10
DEFAULT_CHORE_WEIGHT = 1
MINIMUM_AGE_MIN = 0
MINIMUM_AGE_MAX = 120
CLEARABLE_FIELDS = frozenset({"minimum_age", "date_of_birth"})
CHORE_TOKEN_VALUE_MIN = 0
CHORE_TOKEN_VALUE_MAX = 2**63 - 1
DEFAULT_CHORE_TOKEN_VALUE = 0


class ManagementError(Exception):
    """A management use case could not be completed."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class ManagementPersistence(Protocol):
    def list_family_members(self) -> list[dict[str, Any]]: ...
    def create_family_member(
        self, display_name: str, is_active: bool, date_of_birth: str | None
    ) -> dict[str, Any]: ...
    def get_family_member(self, family_member_id: int) -> dict[str, Any] | None: ...
    def update_family_member(
        self, family_member_id: int, changes: dict[str, Any]
    ) -> dict[str, Any] | None: ...
    def list_chores(self) -> list[dict[str, Any]]: ...
    def create_chore(
        self,
        name: str,
        description: str,
        weight: int,
        classification: str,
        minimum_age: int | None,
        token_value: int,
    ) -> dict[str, Any]: ...
    def get_chore(self, chore_id: int) -> dict[str, Any] | None: ...
    def update_chore(
        self, chore_id: int, changes: dict[str, Any]
    ) -> dict[str, Any] | None: ...
    def add_checklist_item(
        self, chore_id: int, label: str, is_required: bool
    ) -> dict[str, Any] | None: ...
    def update_checklist_item(
        self, chore_id: int, item_id: int, changes: dict[str, Any]
    ) -> dict[str, Any] | None: ...
    def delete_checklist_item(self, chore_id: int, item_id: int) -> str | None: ...
    def reorder_checklist(
        self, chore_id: int, ordered_item_ids: list[int]
    ) -> dict[str, Any] | None: ...


class FamilyChoreManagementService:
    """Own management validation and use-case policy; delegate storage to a port."""

    def __init__(self, persistence: ManagementPersistence) -> None:
        self._persistence = persistence

    @staticmethod
    def _clean(value: str, field: str, maximum: int) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ManagementError("blank_value", f"{field} must not be blank")
        if len(cleaned) > maximum:
            raise ManagementError(
                "value_too_long", f"{field} must be at most {maximum} characters"
            )
        return cleaned

    @staticmethod
    def _weight(value: Any) -> int:
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not CHORE_WEIGHT_MIN <= value <= CHORE_WEIGHT_MAX
        ):
            raise ManagementError(
                "invalid_weight",
                f"Weight must be a whole number between {CHORE_WEIGHT_MIN} "
                f"and {CHORE_WEIGHT_MAX}",
            )
        return value

    @staticmethod
    def _token_value(value: Any) -> int:
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not CHORE_TOKEN_VALUE_MIN <= value <= CHORE_TOKEN_VALUE_MAX
        ):
            raise ManagementError(
                "invalid_token_value",
                "Token value must be a whole number that is 0 or more",
            )
        return value

    @staticmethod
    def _classification(value: Any) -> str:
        """Return the stored value of a valid classification."""
        try:
            return ChoreClassification(value).value
        except ValueError:
            raise ManagementError(
                "invalid_classification",
                "Classification must be one of " + ", ".join(CLASSIFICATION_VALUES),
            ) from None

    @staticmethod
    def _date_of_birth(value: Any) -> str | None:
        """Return the ISO date of birth, or None when unset."""
        if value is None:
            return None
        if isinstance(value, datetime):
            raise ManagementError(
                "invalid_date_of_birth", "Date of birth must be a date"
            )
        if isinstance(value, date):
            return value.isoformat()
        if isinstance(value, str):
            try:
                return date.fromisoformat(value.strip()).isoformat()
            except ValueError:
                raise ManagementError(
                    "invalid_date_of_birth",
                    "Date of birth must be a valid YYYY-MM-DD date",
                ) from None
        raise ManagementError(
            "invalid_date_of_birth", "Date of birth must be a valid YYYY-MM-DD date"
        )

    @staticmethod
    def _minimum_age(value: Any) -> int:
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not MINIMUM_AGE_MIN <= value <= MINIMUM_AGE_MAX
        ):
            raise ManagementError(
                "invalid_minimum_age",
                f"Minimum age must be a whole number between {MINIMUM_AGE_MIN} "
                f"and {MINIMUM_AGE_MAX}",
            )
        return value

    @staticmethod
    def _changes(changes: dict[str, Any]) -> None:
        if not changes:
            raise ManagementError("empty_update", "At least one field is required")
        if any(
            value is None and field not in CLEARABLE_FIELDS
            for field, value in changes.items()
        ):
            raise ManagementError("null_field", "Fields cannot be null")

    def list_family_members(self) -> list[dict[str, Any]]:
        return self._persistence.list_family_members()

    def create_family_member(
        self,
        display_name: str,
        is_active: bool,
        date_of_birth: Any = None,
    ) -> dict[str, Any]:
        name = self._clean(display_name, "Display name", 100)
        cleaned_dob = self._date_of_birth(date_of_birth)
        return self._persistence.create_family_member(name, is_active, cleaned_dob)

    def get_family_member(self, family_member_id: int) -> dict[str, Any]:
        member = self._persistence.get_family_member(family_member_id)
        if member is None:
            raise ManagementError(
                "family_member_missing", "Family member was not found"
            )
        return member

    def update_family_member(
        self, family_member_id: int, changes: dict[str, Any]
    ) -> dict[str, Any]:
        self._changes(changes)
        if "display_name" in changes:
            changes["display_name"] = self._clean(
                changes["display_name"], "Display name", 100
            )
        if "date_of_birth" in changes:
            changes["date_of_birth"] = self._date_of_birth(changes["date_of_birth"])
        member = self._persistence.update_family_member(family_member_id, changes)
        if member is None:
            raise ManagementError(
                "family_member_missing", "Family member was not found"
            )
        return member

    def list_chores(self) -> list[dict[str, Any]]:
        return self._persistence.list_chores()

    def create_chore(
        self,
        name: str,
        description: str,
        is_active: bool,
        weight: int = DEFAULT_CHORE_WEIGHT,
        token_value: int = DEFAULT_CHORE_TOKEN_VALUE,
        *,
        classification: str,
        minimum_age: int | None = None,
    ) -> dict[str, Any]:
        cleaned_name = self._clean(name, "Name", 200)
        validated_weight = self._weight(weight)
        validated_token_value = self._token_value(token_value)
        validated_classification = self._classification(classification)
        validated_minimum_age = (
            None if minimum_age is None else self._minimum_age(minimum_age)
        )
        if is_active:
            raise ManagementError(
                "chore_requires_checklist",
                "A chore must have an active checklist item before it can be activated",
            )
        return self._persistence.create_chore(
            cleaned_name,
            description.strip(),
            validated_weight,
            validated_classification,
            validated_minimum_age,
            validated_token_value,
        )

    def get_chore(self, chore_id: int) -> dict[str, Any]:
        chore = self._persistence.get_chore(chore_id)
        if chore is None:
            raise ManagementError("chore_missing", "Chore was not found")
        return chore

    def update_chore(self, chore_id: int, changes: dict[str, Any]) -> dict[str, Any]:
        self._changes(changes)
        if "name" in changes:
            changes["name"] = self._clean(changes["name"], "Name", 200)
        if "description" in changes:
            changes["description"] = changes["description"].strip()
        if "weight" in changes:
            changes["weight"] = self._weight(changes["weight"])
        if "minimum_age" in changes and changes["minimum_age"] is not None:
            changes["minimum_age"] = self._minimum_age(changes["minimum_age"])
        if "token_value" in changes:
            changes["token_value"] = self._token_value(changes["token_value"])
        if "classification" in changes:
            changes["classification"] = self._classification(changes["classification"])
        chore = self._persistence.update_chore(chore_id, changes)
        if chore is None:
            raise ManagementError("chore_missing", "Chore was not found")
        if chore == {"conflict": "active_checklist_required"}:
            raise ManagementError(
                "active_checklist_required",
                "A chore needs at least one active checklist item before activation",
            )
        return chore

    def add_checklist_item(
        self, chore_id: int, label: str, is_required: bool
    ) -> dict[str, Any]:
        cleaned = self._clean(label, "Checklist label", 500)
        item = self._persistence.add_checklist_item(chore_id, cleaned, is_required)
        if item is None:
            raise ManagementError("chore_missing", "Chore was not found")
        return item

    def update_checklist_item(
        self, chore_id: int, item_id: int, changes: dict[str, Any]
    ) -> dict[str, Any]:
        self._changes(changes)
        if "label" in changes:
            changes["label"] = self._clean(changes["label"], "Checklist label", 500)
        item = self._persistence.update_checklist_item(chore_id, item_id, changes)
        if item is None or item == {"missing": "item"}:
            raise ManagementError(
                "checklist_item_missing", "Checklist item was not found"
            )
        if item == {"missing": "chore"}:
            raise ManagementError("chore_missing", "Chore was not found")
        if item == {"conflict": "last_active_item"}:
            raise ManagementError(
                "last_active_item",
                "Deactivate the chore before removing its last active checklist item",
            )
        return item

    def delete_checklist_item(self, chore_id: int, item_id: int) -> None:
        result = self._persistence.delete_checklist_item(chore_id, item_id)
        if result == "chore_missing":
            raise ManagementError("chore_missing", "Chore was not found")
        if result == "item_missing":
            raise ManagementError(
                "checklist_item_missing", "Checklist item was not found"
            )
        if result == "last_active_item":
            raise ManagementError(
                "last_active_item",
                "Deactivate the chore before removing its last active checklist item",
            )

    def reorder_checklist(
        self, chore_id: int, ordered_item_ids: list[int]
    ) -> dict[str, Any]:
        if len(set(ordered_item_ids)) != len(ordered_item_ids):
            raise ManagementError(
                "duplicate_order_ids", "Checklist item IDs must be unique"
            )
        chore = self._persistence.reorder_checklist(chore_id, ordered_item_ids)
        if chore is None:
            raise ManagementError("chore_missing", "Chore was not found")
        if chore == {"invalid_order": True}:
            raise ManagementError(
                "invalid_order",
                "The order must contain every checklist item "
                "for this chore exactly once",
            )
        return chore
