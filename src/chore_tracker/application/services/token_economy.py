"""Persistent family token economy use cases and policy.

Tokens are a separate integer ledger, never derived from chore weight, Quest
XP, levels, or weekly report reward flags. Application services own input
validation and transition policy; the persistence port owns atomic revalidation
against current persisted state.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from typing import Any, Protocol
from uuid import uuid4
from zoneinfo import ZoneInfo

TOKEN_VALUE_MIN = 0
TOKEN_VALUE_MAX = 2**63 - 1
DEFAULT_TOKEN_PAGE_SIZE = 50
MAX_TOKEN_PAGE_SIZE = 100
REWARD_NAME_MAX_LENGTH = 200
REWARD_DESCRIPTION_MAX_LENGTH = 2000
ADJUSTMENT_REASON_MAX_LENGTH = 500
DECISION_REASON_MAX_LENGTH = 500


class TokenTransactionType(StrEnum):
    """Supported immutable ledger entry types."""

    CHORE_AWARD = "chore_award"
    REWARD_REDEMPTION = "reward_redemption"
    ADMIN_ADJUSTMENT = "admin_adjustment"
    REDEMPTION_REFUND = "redemption_refund"


class RedemptionStatus(StrEnum):
    """Redemption lifecycle states."""

    PENDING = "pending"
    APPROVED = "approved"
    FULFILLED = "fulfilled"
    REJECTED = "rejected"
    CANCELLED = "cancelled"
    REFUNDED = "refunded"


class RedemptionTransition(StrEnum):
    """Administrator redemption transition operations."""

    APPROVAL = "approval"
    REJECTION = "rejection"
    FULFILLMENT = "fulfillment"
    CANCELLATION = "cancellation"
    REFUND = "refund"


class TokenEconomyError(Exception):
    """Typed token economy failure translated by the HTTP adapter."""

    code = "token_error"
    status_code = 400
    detail = "The token request could not be completed."

    def __init__(self, detail: str | None = None, *, code: str | None = None) -> None:
        if detail is not None:
            self.detail = detail
        if code is not None:
            self.code = code
        super().__init__(self.detail)


class TokenFamilyMemberNotFound(TokenEconomyError):
    code = "family_member_missing"
    status_code = 404
    detail = "Family member was not found"


class TokenFamilyMemberInactive(TokenEconomyError):
    code = "family_member_inactive"
    status_code = 409
    detail = "Family member is inactive"


class TokenRewardNotFound(TokenEconomyError):
    code = "reward_missing"
    status_code = 404
    detail = "Reward was not found"


class TokenRewardInactive(TokenEconomyError):
    code = "reward_inactive"
    status_code = 409
    detail = "Reward is not active"


class TokenInsufficientBalance(TokenEconomyError):
    code = "insufficient_tokens"
    status_code = 409
    detail = "Not enough tokens"


class DuplicatePendingRedemption(TokenEconomyError):
    code = "duplicate_pending_redemption"
    status_code = 409
    detail = "A request for this reward is already pending"


class TokenRedemptionNotFound(TokenEconomyError):
    code = "redemption_missing"
    status_code = 404
    detail = "Reward redemption was not found"


class StaleRedemptionTransition(TokenEconomyError):
    code = "stale_redemption_transition"
    status_code = 409
    detail = "That redemption cannot change from its current status"


class InvalidTokenInput(TokenEconomyError):
    code = "invalid_token_input"
    status_code = 422
    detail = "The token request is not valid"


@dataclass(frozen=True, slots=True)
class TokenSummary:
    """Derived child balance and household-local weekly earnings."""

    family_member_id: int
    display_name: str
    balance: int
    tokens_earned_this_week: int
    week_start: date
    week_end: date


@dataclass(frozen=True, slots=True)
class TokenTransactionRecord:
    """One immutable ledger row with a derived running balance."""

    id: int
    family_member_id: int
    amount: int
    transaction_type: TokenTransactionType
    description: str
    activity_date: date
    created_at: datetime
    source_type: str | None
    source_id: str | None
    actor_administrator_id: int | None
    actor_administrator_email: str | None
    balance_after: int


@dataclass(frozen=True, slots=True)
class TokenTransactionPage:
    """A deterministic page of ledger entries."""

    items: tuple[TokenTransactionRecord, ...]
    total: int
    limit: int
    offset: int


@dataclass(frozen=True, slots=True)
class Reward:
    """A mutable reward catalog item."""

    id: int
    name: str
    description: str
    token_cost: int
    is_active: bool
    sort_order: int


@dataclass(frozen=True, slots=True)
class RedemptionEvent:
    """One immutable audit event for a reward redemption."""

    id: int
    reward_redemption_id: int
    from_status: RedemptionStatus | None
    to_status: RedemptionStatus
    administrator_id: int | None
    administrator_email: str | None
    reason: str | None
    created_at: datetime


@dataclass(frozen=True, slots=True)
class RewardRedemption:
    """Current redemption projection with its ordered audit events."""

    id: int
    family_member_id: int
    family_member_name: str
    reward_id: int
    reward_name: str
    reward_description: str
    token_cost: int
    status: RedemptionStatus
    requested_at: datetime
    updated_at: datetime
    approved_at: datetime | None
    rejected_at: datetime | None
    fulfilled_at: datetime | None
    cancelled_at: datetime | None
    refunded_at: datetime | None
    decision_reason: str | None
    decision_administrator_id: int | None
    events: tuple[RedemptionEvent, ...]


@dataclass(frozen=True, slots=True)
class RewardRedemptionPage:
    """A deterministic page of reward redemptions."""

    items: tuple[RewardRedemption, ...]
    total: int
    limit: int
    offset: int


@dataclass(frozen=True, slots=True)
class FamilyMemberBalance:
    """An active child's derived token balance."""

    family_member_id: int
    display_name: str
    balance: int


@dataclass(frozen=True, slots=True)
class TokenAdjustmentResult:
    """Committed administrator adjustment with previous and new balances."""

    transaction: TokenTransactionRecord
    previous_balance: int
    new_balance: int
    reason: str


class TokenEconomyPersistence(Protocol):
    """Persistence port for atomic ledger, reward, and redemption operations."""

    def member_status(self, family_member_id: int) -> str | None: ...

    def token_summary(
        self, family_member_id: int, week_start: date, week_end: date
    ) -> dict[str, Any] | None: ...

    def child_transactions(
        self, family_member_id: int, limit: int, offset: int
    ) -> dict[str, Any] | None: ...

    def active_rewards(self) -> tuple[Reward, ...]: ...

    def child_redemptions(
        self, family_member_id: int, limit: int, offset: int
    ) -> dict[str, Any] | None: ...

    def create_redemption(
        self, family_member_id: int, reward_id: int, requested_at: datetime
    ) -> dict[str, Any] | None: ...

    def active_balances(self) -> tuple[FamilyMemberBalance, ...]: ...

    def admin_transactions(
        self,
        family_member_id: int | None,
        start_date: date | None,
        end_date: date | None,
        transaction_type: TokenTransactionType | None,
        limit: int,
        offset: int,
    ) -> dict[str, Any] | None: ...

    def list_rewards(self) -> tuple[Reward, ...]: ...

    def create_reward(
        self, name: str, description: str, token_cost: int, is_active: bool
    ) -> Reward: ...

    def update_reward(
        self, reward_id: int, changes: dict[str, Any]
    ) -> Reward | None: ...

    def reorder_rewards(self, ordered_reward_ids: list[int]) -> dict[str, Any]: ...

    def apply_adjustment(
        self,
        family_member_id: int,
        amount: int,
        reason: str,
        administrator_id: int,
        activity_date: date,
        created_at: datetime,
        idempotency_key: str,
    ) -> dict[str, Any] | None: ...

    def admin_redemptions(
        self,
        family_member_id: int | None,
        status: RedemptionStatus | None,
        limit: int,
        offset: int,
    ) -> dict[str, Any] | None: ...

    def transition_redemption(
        self,
        redemption_id: int,
        transition: RedemptionTransition,
        administrator_id: int,
        reason: str | None,
        activity_date: date,
        created_at: datetime,
    ) -> dict[str, Any] | None: ...


def _require_aware(now: datetime) -> datetime:
    if not isinstance(now, datetime):
        raise TypeError("now must be a timezone-aware datetime")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must be a timezone-aware datetime")
    return now


def _validate_page(limit: int, offset: int) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int):
        raise InvalidTokenInput("limit must be an integer")
    if not 1 <= limit <= MAX_TOKEN_PAGE_SIZE:
        raise InvalidTokenInput(f"limit must be between 1 and {MAX_TOKEN_PAGE_SIZE}")
    if isinstance(offset, bool) or not isinstance(offset, int):
        raise InvalidTokenInput("offset must be an integer")
    if offset < 0:
        raise InvalidTokenInput("offset must not be negative")


def _clean_text(
    value: Any,
    field: str,
    maximum: int,
    *,
    required: bool,
) -> str:
    if not isinstance(value, str):
        raise InvalidTokenInput(f"{field} must be text")
    cleaned = value.strip()
    if required and not cleaned:
        raise InvalidTokenInput(f"{field} must not be blank")
    if len(cleaned) > maximum:
        raise InvalidTokenInput(f"{field} must be at most {maximum} characters")
    return cleaned


def _strict_integer(value: Any, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise InvalidTokenInput(f"{field} must be a whole number")
    if not TOKEN_VALUE_MIN <= value <= TOKEN_VALUE_MAX:
        raise InvalidTokenInput(f"{field} is outside the supported integer range")
    return value


def _positive_cost(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise InvalidTokenInput("Reward cost must be a positive whole number")
    if not 1 <= value <= TOKEN_VALUE_MAX:
        raise InvalidTokenInput("Reward cost must be a positive whole number")
    return value


def _positive_id(value: Any, field: str) -> int:
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or not 1 <= value <= TOKEN_VALUE_MAX
    ):
        raise InvalidTokenInput(f"{field} must be a positive integer")
    return value


class TokenEconomyService:
    """Coordinate token reads, reward requests, and administrator mutations."""

    def __init__(
        self,
        persistence: TokenEconomyPersistence,
        timezone_name: str,
    ) -> None:
        self._persistence = persistence
        self._timezone = ZoneInfo(timezone_name)

    def _local_context(
        self, now: datetime
    ) -> tuple[datetime, datetime, date, date, date]:
        """Return local now, UTC now, local today, and the local week bounds."""
        aware = _require_aware(now)
        local_now = aware.astimezone(self._timezone)
        utc_now = aware.astimezone(UTC)
        today = local_now.date()
        week_start = today - timedelta(days=today.weekday())
        return local_now, utc_now, today, week_start, week_start + timedelta(days=6)

    def get_token_summary(self, family_member_id: int, now: datetime) -> TokenSummary:
        _, _, _, week_start, week_end = self._local_context(now)
        result = self._persistence.token_summary(family_member_id, week_start, week_end)
        if result is None:
            raise TokenFamilyMemberNotFound
        if result.get("inactive"):
            raise TokenFamilyMemberInactive
        return result["summary"]

    def list_child_transactions(
        self, family_member_id: int, limit: int, offset: int
    ) -> TokenTransactionPage:
        _validate_page(limit, offset)
        result = self._persistence.child_transactions(family_member_id, limit, offset)
        if result is None:
            raise TokenFamilyMemberNotFound
        if result.get("inactive"):
            raise TokenFamilyMemberInactive
        return result["page"]

    def list_available_rewards(self, family_member_id: int) -> tuple[Reward, ...]:
        _positive_id(family_member_id, "family_member_id")
        status = self._persistence.member_status(family_member_id)
        if status is None:
            raise TokenFamilyMemberNotFound
        if status == "inactive":
            raise TokenFamilyMemberInactive
        return self._persistence.active_rewards()

    def list_child_redemptions(
        self, family_member_id: int, limit: int, offset: int
    ) -> RewardRedemptionPage:
        _validate_page(limit, offset)
        result = self._persistence.child_redemptions(family_member_id, limit, offset)
        if result is None:
            raise TokenFamilyMemberNotFound
        if result.get("inactive"):
            raise TokenFamilyMemberInactive
        return result["page"]

    def request_redemption(
        self, family_member_id: int, reward_id: int, now: datetime
    ) -> RewardRedemption:
        _positive_id(family_member_id, "family_member_id")
        _positive_id(reward_id, "reward_id")
        _, utc_now, _, _, _ = self._local_context(now)
        result = self._persistence.create_redemption(
            family_member_id, reward_id, utc_now
        )
        if result is None:
            raise TokenFamilyMemberNotFound
        if result.get("inactive"):
            raise TokenFamilyMemberInactive
        if result.get("reward_missing"):
            raise TokenRewardNotFound
        if result.get("reward_inactive"):
            raise TokenRewardInactive
        if result.get("duplicate_pending"):
            raise DuplicatePendingRedemption
        if result.get("insufficient"):
            raise TokenInsufficientBalance
        return result["redemption"]

    def list_active_balances(self) -> tuple[FamilyMemberBalance, ...]:
        return self._persistence.active_balances()

    def list_transactions(
        self,
        *,
        family_member_id: int | None,
        start_date: date | None,
        end_date: date | None,
        transaction_type: str | None,
        limit: int = DEFAULT_TOKEN_PAGE_SIZE,
        offset: int = 0,
    ) -> TokenTransactionPage:
        _validate_page(limit, offset)
        if family_member_id is not None:
            _positive_id(family_member_id, "family_member_id")
        if start_date is not None and end_date is not None and start_date > end_date:
            raise InvalidTokenInput("start_date must not be after end_date")
        parsed_type = None
        if transaction_type is not None:
            try:
                parsed_type = TokenTransactionType(transaction_type)
            except ValueError:
                raise InvalidTokenInput(
                    "transaction_type must be one of "
                    + ", ".join(item.value for item in TokenTransactionType)
                ) from None
        result = self._persistence.admin_transactions(
            family_member_id,
            start_date,
            end_date,
            parsed_type,
            limit,
            offset,
        )
        if result is None:
            raise TokenFamilyMemberNotFound
        return result["page"]

    def list_rewards(self) -> tuple[Reward, ...]:
        return self._persistence.list_rewards()

    def create_reward(
        self,
        *,
        name: Any,
        description: Any,
        token_cost: Any,
        is_active: Any = True,
    ) -> Reward:
        cleaned_name = _clean_text(
            name, "Reward name", REWARD_NAME_MAX_LENGTH, required=True
        )
        cleaned_description = _clean_text(
            description,
            "Reward description",
            REWARD_DESCRIPTION_MAX_LENGTH,
            required=False,
        )
        if not isinstance(is_active, bool):
            raise InvalidTokenInput("is_active must be true or false")
        return self._persistence.create_reward(
            cleaned_name,
            cleaned_description,
            _positive_cost(token_cost),
            is_active,
        )

    def update_reward(self, reward_id: int, changes: dict[str, Any]) -> Reward:
        _positive_id(reward_id, "reward_id")
        if not changes:
            raise InvalidTokenInput("At least one field is required")
        if any(value is None for value in changes.values()):
            raise InvalidTokenInput("Fields cannot be null")
        cleaned: dict[str, Any] = {}
        if "name" in changes:
            cleaned["name"] = _clean_text(
                changes["name"], "Reward name", REWARD_NAME_MAX_LENGTH, required=True
            )
        if "description" in changes:
            cleaned["description"] = _clean_text(
                changes["description"],
                "Reward description",
                REWARD_DESCRIPTION_MAX_LENGTH,
                required=False,
            )
        if "token_cost" in changes:
            cleaned["token_cost"] = _positive_cost(changes["token_cost"])
        if "is_active" in changes:
            if not isinstance(changes["is_active"], bool):
                raise InvalidTokenInput("is_active must be true or false")
            cleaned["is_active"] = changes["is_active"]
        reward = self._persistence.update_reward(reward_id, cleaned)
        if reward is None:
            raise TokenRewardNotFound
        return reward

    def reorder_rewards(self, ordered_reward_ids: list[int]) -> tuple[Reward, ...]:
        if len(set(ordered_reward_ids)) != len(ordered_reward_ids):
            raise InvalidTokenInput("Reward IDs must be unique")
        for reward_id in ordered_reward_ids:
            _positive_id(reward_id, "reward_id")
        result = self._persistence.reorder_rewards(ordered_reward_ids)
        if result.get("invalid_order"):
            raise InvalidTokenInput(
                "The order must contain every reward for this household exactly once"
            )
        return result["rewards"]

    def create_adjustment(
        self,
        *,
        family_member_id: int,
        amount: Any,
        reason: Any,
        administrator_id: int,
        now: datetime,
        idempotency_key: str | None = None,
    ) -> TokenAdjustmentResult:
        _positive_id(family_member_id, "family_member_id")
        _positive_id(administrator_id, "administrator_id")
        if isinstance(amount, bool) or not isinstance(amount, int):
            raise InvalidTokenInput("Amount must be a non-zero whole number")
        if amount == 0 or not -TOKEN_VALUE_MAX <= amount <= TOKEN_VALUE_MAX:
            raise InvalidTokenInput("Amount must be a non-zero whole number")
        cleaned_reason = _clean_text(
            reason,
            "Reason",
            ADJUSTMENT_REASON_MAX_LENGTH,
            required=True,
        )
        _, utc_now, today, _, _ = self._local_context(now)
        result = self._persistence.apply_adjustment(
            family_member_id,
            amount,
            cleaned_reason,
            administrator_id,
            today,
            utc_now,
            idempotency_key or f"admin_adjustment:{uuid4()}",
        )
        if result is None:
            raise TokenFamilyMemberNotFound
        if result.get("inactive"):
            raise TokenFamilyMemberInactive
        if result.get("insufficient"):
            raise TokenInsufficientBalance
        return result["result"]

    def list_redemptions(
        self,
        *,
        family_member_id: int | None,
        status: str | None,
        limit: int = DEFAULT_TOKEN_PAGE_SIZE,
        offset: int = 0,
    ) -> RewardRedemptionPage:
        _validate_page(limit, offset)
        if family_member_id is not None:
            _positive_id(family_member_id, "family_member_id")
        parsed_status = None
        if status is not None:
            try:
                parsed_status = RedemptionStatus(status)
            except ValueError:
                raise InvalidTokenInput(
                    "status must be one of "
                    + ", ".join(item.value for item in RedemptionStatus)
                ) from None
        result = self._persistence.admin_redemptions(
            family_member_id, parsed_status, limit, offset
        )
        if result is None:
            raise TokenFamilyMemberNotFound
        return result["page"]

    def transition_redemption(
        self,
        redemption_id: int,
        transition: RedemptionTransition,
        administrator_id: int,
        *,
        reason: Any = None,
        now: datetime,
    ) -> RewardRedemption:
        _positive_id(redemption_id, "redemption_id")
        _positive_id(administrator_id, "administrator_id")
        cleaned_reason = None
        if transition is RedemptionTransition.REJECTION:
            cleaned_reason = _clean_text(
                reason,
                "Rejection explanation",
                DECISION_REASON_MAX_LENGTH,
                required=True,
            )
        elif reason is not None:
            cleaned_reason = _clean_text(
                reason,
                "Reason",
                DECISION_REASON_MAX_LENGTH,
                required=False,
            )
        _, utc_now, today, _, _ = self._local_context(now)
        result = self._persistence.transition_redemption(
            redemption_id,
            transition,
            administrator_id,
            cleaned_reason,
            today,
            utc_now,
        )
        if result is None:
            raise TokenRedemptionNotFound
        if result.get("stale"):
            raise StaleRedemptionTransition
        if result.get("insufficient"):
            raise TokenInsufficientBalance
        return result["redemption"]
