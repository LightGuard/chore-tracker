"""Child-facing and administrator token economy endpoints."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field

from chore_tracker.api.routes.auth import require_admin, require_same_origin
from chore_tracker.application.services.token_economy import (
    ADJUSTMENT_REASON_MAX_LENGTH,
    DECISION_REASON_MAX_LENGTH,
    DEFAULT_TOKEN_PAGE_SIZE,
    MAX_TOKEN_PAGE_SIZE,
    REWARD_DESCRIPTION_MAX_LENGTH,
    REWARD_NAME_MAX_LENGTH,
    TOKEN_VALUE_MAX,
    RedemptionEvent,
    RedemptionStatus,
    RedemptionTransition,
    Reward,
    RewardRedemption,
    RewardRedemptionPage,
    TokenAdjustmentResult,
    TokenEconomyError,
    TokenEconomyService,
    TokenSummary,
    TokenTransactionPage,
    TokenTransactionRecord,
    TokenTransactionType,
)

child_router = APIRouter(prefix="/family-members", tags=["token economy"])
admin_router = APIRouter(tags=["token economy"])
Admin = Annotated[dict[str, Any], Depends(require_admin)]
SameOrigin = Annotated[None, Depends(require_same_origin)]
PositivePath = Annotated[int, Path(ge=1, le=2**63 - 1)]

# Keep the integration-test seam without a settings route dependency.
globals()["get_settings"] = None


def _service(request: Request) -> TokenEconomyService:
    settings_provider = globals().get("get_settings")
    if settings_provider is not None:
        return request.app.state.token_economy_service_factory(settings_provider())
    return request.app.state.token_economy_service


def _now(request: Request) -> datetime:
    settings_provider = globals().get("get_settings")
    if settings_provider is not None:
        return datetime.now(ZoneInfo(settings_provider().report_timezone))
    return request.app.state.token_economy_now()


def _invoke(operation):
    try:
        return operation()
    except TokenEconomyError as error:
        raise HTTPException(
            status_code=error.status_code, detail=error.detail
        ) from error


class TokenSummaryResponse(BaseModel):
    """Derived child balance and local-week earnings."""

    model_config = ConfigDict(extra="forbid")
    family_member_id: int
    display_name: str
    balance: int
    tokens_earned_this_week: int
    week_start: date
    week_end: date


class TokenTransactionResponse(BaseModel):
    """One immutable ledger entry with derived running balance."""

    model_config = ConfigDict(extra="forbid")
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


class TokenTransactionPageResponse(BaseModel):
    """A paginated page of ledger entries."""

    model_config = ConfigDict(extra="forbid")
    items: list[TokenTransactionResponse]
    total: int
    limit: int
    offset: int


class RewardResponse(BaseModel):
    """A reward catalog item."""

    model_config = ConfigDict(extra="forbid")
    id: int
    name: str
    description: str
    token_cost: int
    is_active: bool
    sort_order: int


class AvailableRewardsResponse(BaseModel):
    """Active reward catalog for one child."""

    model_config = ConfigDict(extra="forbid")
    rewards: list[RewardResponse]


class RedemptionEventResponse(BaseModel):
    """One immutable redemption audit event."""

    model_config = ConfigDict(extra="forbid")
    id: int
    reward_redemption_id: int
    from_status: RedemptionStatus | None
    to_status: RedemptionStatus
    administrator_id: int | None
    administrator_email: str | None
    reason: str | None
    created_at: datetime


class RewardRedemptionResponse(BaseModel):
    """Current redemption projection and ordered audit events."""

    model_config = ConfigDict(extra="forbid")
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
    events: list[RedemptionEventResponse]


class RewardRedemptionPageResponse(BaseModel):
    """A paginated page of reward redemptions."""

    model_config = ConfigDict(extra="forbid")
    items: list[RewardRedemptionResponse]
    total: int
    limit: int
    offset: int


class RewardRedemptionRequest(BaseModel):
    """The catalog reward a child asks to redeem."""

    model_config = ConfigDict(extra="forbid")
    reward_id: int = Field(ge=1, le=TOKEN_VALUE_MAX, strict=True)


class RewardCreateRequest(BaseModel):
    """Create a mutable reward catalog entry."""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=REWARD_NAME_MAX_LENGTH)
    description: str = Field(default="", max_length=REWARD_DESCRIPTION_MAX_LENGTH)
    token_cost: int = Field(ge=1, le=TOKEN_VALUE_MAX, strict=True)
    is_active: bool = Field(default=True, strict=True)


class RewardUpdateRequest(BaseModel):
    """Edit a reward catalog entry."""

    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(
        default=None, min_length=1, max_length=REWARD_NAME_MAX_LENGTH
    )
    description: str | None = Field(
        default=None, max_length=REWARD_DESCRIPTION_MAX_LENGTH
    )
    token_cost: int | None = Field(default=None, ge=1, le=TOKEN_VALUE_MAX, strict=True)
    is_active: bool | None = Field(default=None, strict=True)


class RewardOrderRequest(BaseModel):
    """Complete ordered list of reward IDs."""

    model_config = ConfigDict(extra="forbid")
    ordered_reward_ids: list[int] = Field(default_factory=list)


class TokenAdjustmentRequest(BaseModel):
    """Administrator ledger adjustment with required reason."""

    model_config = ConfigDict(extra="forbid")
    family_member_id: int = Field(ge=1, le=TOKEN_VALUE_MAX, strict=True)
    amount: int = Field(ge=-(TOKEN_VALUE_MAX), le=TOKEN_VALUE_MAX, strict=True)
    reason: str = Field(min_length=1, max_length=ADJUSTMENT_REASON_MAX_LENGTH)


class TokenAdjustmentResponse(BaseModel):
    """Committed adjustment with previous and new balances."""

    model_config = ConfigDict(extra="forbid")
    transaction: TokenTransactionResponse
    previous_balance: int
    new_balance: int
    reason: str


class RejectionRequest(BaseModel):
    """Required explanation for rejecting a pending request."""

    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=DECISION_REASON_MAX_LENGTH)


def _summary_record(summary: TokenSummary) -> dict[str, Any]:
    return {
        "family_member_id": summary.family_member_id,
        "display_name": summary.display_name,
        "balance": summary.balance,
        "tokens_earned_this_week": summary.tokens_earned_this_week,
        "week_start": summary.week_start,
        "week_end": summary.week_end,
    }


def _transaction_record(record: TokenTransactionRecord) -> dict[str, Any]:
    return {
        "id": record.id,
        "family_member_id": record.family_member_id,
        "amount": record.amount,
        "transaction_type": record.transaction_type,
        "description": record.description,
        "activity_date": record.activity_date,
        "created_at": record.created_at,
        "source_type": record.source_type,
        "source_id": record.source_id,
        "actor_administrator_id": record.actor_administrator_id,
        "actor_administrator_email": record.actor_administrator_email,
        "balance_after": record.balance_after,
    }


def _transaction_page(page: TokenTransactionPage) -> dict[str, Any]:
    return {
        "items": [_transaction_record(item) for item in page.items],
        "total": page.total,
        "limit": page.limit,
        "offset": page.offset,
    }


def _reward_record(reward: Reward) -> dict[str, Any]:
    return {
        "id": reward.id,
        "name": reward.name,
        "description": reward.description,
        "token_cost": reward.token_cost,
        "is_active": reward.is_active,
        "sort_order": reward.sort_order,
    }


def _event_record(event: RedemptionEvent) -> dict[str, Any]:
    return {
        "id": event.id,
        "reward_redemption_id": event.reward_redemption_id,
        "from_status": event.from_status,
        "to_status": event.to_status,
        "administrator_id": event.administrator_id,
        "administrator_email": event.administrator_email,
        "reason": event.reason,
        "created_at": event.created_at,
    }


def _redemption_record(redemption: RewardRedemption) -> dict[str, Any]:
    return {
        "id": redemption.id,
        "family_member_id": redemption.family_member_id,
        "family_member_name": redemption.family_member_name,
        "reward_id": redemption.reward_id,
        "reward_name": redemption.reward_name,
        "reward_description": redemption.reward_description,
        "token_cost": redemption.token_cost,
        "status": redemption.status,
        "requested_at": redemption.requested_at,
        "updated_at": redemption.updated_at,
        "approved_at": redemption.approved_at,
        "rejected_at": redemption.rejected_at,
        "fulfilled_at": redemption.fulfilled_at,
        "cancelled_at": redemption.cancelled_at,
        "refunded_at": redemption.refunded_at,
        "decision_reason": redemption.decision_reason,
        "decision_administrator_id": redemption.decision_administrator_id,
        "events": [_event_record(event) for event in redemption.events],
    }


def _redemption_page(page: RewardRedemptionPage) -> dict[str, Any]:
    return {
        "items": [_redemption_record(item) for item in page.items],
        "total": page.total,
        "limit": page.limit,
        "offset": page.offset,
    }


def _adjustment_record(result: TokenAdjustmentResult) -> dict[str, Any]:
    return {
        "transaction": _transaction_record(result.transaction),
        "previous_balance": result.previous_balance,
        "new_balance": result.new_balance,
        "reason": result.reason,
    }


@child_router.get(
    "/{family_member_id}/tokens",
    response_model=TokenSummaryResponse,
    responses={
        404: {"description": "Family member was not found."},
        409: {"description": "The selected family member is inactive."},
    },
    summary="Get a child's token balance and weekly earnings",
)
def get_child_tokens(
    family_member_id: PositivePath, request: Request
) -> dict[str, Any]:
    return _invoke(
        lambda: _summary_record(
            _service(request).get_token_summary(family_member_id, _now(request))
        )
    )


@child_router.get(
    "/{family_member_id}/token-transactions",
    response_model=TokenTransactionPageResponse,
    responses={
        404: {"description": "Family member was not found."},
        409: {"description": "The selected family member is inactive."},
    },
    summary="List a child's ledger history newest first",
)
def list_child_token_transactions(
    family_member_id: PositivePath,
    request: Request,
    limit: Annotated[
        int, Query(ge=1, le=MAX_TOKEN_PAGE_SIZE)
    ] = DEFAULT_TOKEN_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    return _invoke(
        lambda: _transaction_page(
            _service(request).list_child_transactions(family_member_id, limit, offset)
        )
    )


@child_router.get(
    "/{family_member_id}/available-rewards",
    response_model=AvailableRewardsResponse,
    responses={
        404: {"description": "Family member was not found."},
        409: {"description": "The selected family member is inactive."},
    },
    summary="List active rewards a child can request",
)
def list_available_rewards(
    family_member_id: PositivePath, request: Request
) -> dict[str, Any]:
    return _invoke(
        lambda: {
            "rewards": [
                _reward_record(reward)
                for reward in _service(request).list_available_rewards(family_member_id)
            ]
        }
    )


@child_router.get(
    "/{family_member_id}/reward-redemptions",
    response_model=RewardRedemptionPageResponse,
    responses={
        404: {"description": "Family member was not found."},
        409: {"description": "The selected family member is inactive."},
    },
    summary="List a child's reward requests newest first",
)
def list_child_redemptions(
    family_member_id: PositivePath,
    request: Request,
    limit: Annotated[
        int, Query(ge=1, le=MAX_TOKEN_PAGE_SIZE)
    ] = DEFAULT_TOKEN_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    return _invoke(
        lambda: _redemption_page(
            _service(request).list_child_redemptions(family_member_id, limit, offset)
        )
    )


@child_router.post(
    "/{family_member_id}/reward-redemptions",
    response_model=RewardRedemptionResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        404: {"description": "Family member or reward was not found."},
        409: {
            "description": (
                "The family member or reward is inactive, the balance is "
                "insufficient, or a request is already pending."
            )
        },
    },
    summary="Request a reward for a child without charging tokens",
)
def create_child_redemption(
    family_member_id: PositivePath,
    body: RewardRedemptionRequest,
    request: Request,
) -> dict[str, Any]:
    return _invoke(
        lambda: _redemption_record(
            _service(request).request_redemption(
                family_member_id, body.reward_id, _now(request)
            )
        )
    )


@admin_router.get("/token-balances")
def list_token_balances(request: Request, administrator: Admin) -> list[dict[str, Any]]:
    """List active children with their derived token balances."""
    return [
        {
            "family_member_id": row.family_member_id,
            "display_name": row.display_name,
            "balance": row.balance,
        }
        for row in _service(request).list_active_balances()
    ]


@admin_router.get("/token-transactions", response_model=TokenTransactionPageResponse)
def list_admin_token_transactions(
    request: Request,
    administrator: Admin,
    family_member_id: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
    start_date: date | None = None,
    end_date: date | None = None,
    transaction_type: Literal[
        "chore_award",
        "reward_redemption",
        "admin_adjustment",
        "redemption_refund",
    ]
    | None = None,
    limit: Annotated[
        int, Query(ge=1, le=MAX_TOKEN_PAGE_SIZE)
    ] = DEFAULT_TOKEN_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    """Browse ledger history with child, local-date, and type filters."""
    return _invoke(
        lambda: _transaction_page(
            _service(request).list_transactions(
                family_member_id=family_member_id,
                start_date=start_date,
                end_date=end_date,
                transaction_type=transaction_type,
                limit=limit,
                offset=offset,
            )
        )
    )


@admin_router.post(
    "/token-adjustments",
    response_model=TokenAdjustmentResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_token_adjustment(
    body: TokenAdjustmentRequest,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Atomically insert a reasoned administrator ledger adjustment."""
    return _invoke(
        lambda: _adjustment_record(
            _service(request).create_adjustment(
                family_member_id=body.family_member_id,
                amount=body.amount,
                reason=body.reason,
                administrator_id=administrator["id"],
                now=_now(request),
            )
        )
    )


@admin_router.get("/rewards", response_model=list[RewardResponse])
def list_admin_rewards(request: Request, administrator: Admin) -> list[dict[str, Any]]:
    """List the full reward catalog, including inactive rewards."""
    return [_reward_record(reward) for reward in _service(request).list_rewards()]


@admin_router.post(
    "/rewards", response_model=RewardResponse, status_code=status.HTTP_201_CREATED
)
def create_reward(
    body: RewardCreateRequest,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Create a reward catalog entry."""
    return _invoke(
        lambda: _reward_record(
            _service(request).create_reward(
                name=body.name,
                description=body.description,
                token_cost=body.token_cost,
                is_active=body.is_active,
            )
        )
    )


@admin_router.put("/rewards/order", response_model=list[RewardResponse])
def reorder_rewards(
    body: RewardOrderRequest,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> list[dict[str, Any]]:
    """Reorder the complete reward catalog."""
    return _invoke(
        lambda: [
            _reward_record(reward)
            for reward in _service(request).reorder_rewards(body.ordered_reward_ids)
        ]
    )


@admin_router.patch("/rewards/{reward_id}", response_model=RewardResponse)
def update_reward(
    reward_id: PositivePath,
    body: RewardUpdateRequest,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Edit or deactivate a reward without rewriting existing requests."""
    return _invoke(
        lambda: _reward_record(
            _service(request).update_reward(
                reward_id, body.model_dump(exclude_unset=True)
            )
        )
    )


@admin_router.get("/reward-redemptions", response_model=RewardRedemptionPageResponse)
def list_admin_redemptions(
    request: Request,
    administrator: Admin,
    family_member_id: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
    status_filter: Annotated[
        Literal[
            "pending",
            "approved",
            "fulfilled",
            "rejected",
            "cancelled",
            "refunded",
        ]
        | None,
        Query(alias="status"),
    ] = None,
    limit: Annotated[
        int, Query(ge=1, le=MAX_TOKEN_PAGE_SIZE)
    ] = DEFAULT_TOKEN_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    """Browse the redemption queue with child and status filters."""
    return _invoke(
        lambda: _redemption_page(
            _service(request).list_redemptions(
                family_member_id=family_member_id,
                status=status_filter,
                limit=limit,
                offset=offset,
            )
        )
    )


@admin_router.post(
    "/reward-redemptions/{redemption_id}/approval",
    response_model=RewardRedemptionResponse,
)
def approve_redemption(
    redemption_id: PositivePath,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Approve a pending request and atomically charge its snapshotted cost."""
    return _invoke(
        lambda: _redemption_record(
            _service(request).transition_redemption(
                redemption_id,
                RedemptionTransition.APPROVAL,
                administrator["id"],
                now=_now(request),
            )
        )
    )


@admin_router.post(
    "/reward-redemptions/{redemption_id}/rejection",
    response_model=RewardRedemptionResponse,
)
def reject_redemption(
    redemption_id: PositivePath,
    body: RejectionRequest,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Reject a pending request with a required explanation and no charge."""
    return _invoke(
        lambda: _redemption_record(
            _service(request).transition_redemption(
                redemption_id,
                RedemptionTransition.REJECTION,
                administrator["id"],
                reason=body.reason,
                now=_now(request),
            )
        )
    )


@admin_router.post(
    "/reward-redemptions/{redemption_id}/fulfillment",
    response_model=RewardRedemptionResponse,
)
def fulfill_redemption(
    redemption_id: PositivePath,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Mark an approved request fulfilled without a second charge."""
    return _invoke(
        lambda: _redemption_record(
            _service(request).transition_redemption(
                redemption_id,
                RedemptionTransition.FULFILLMENT,
                administrator["id"],
                now=_now(request),
            )
        )
    )


@admin_router.post(
    "/reward-redemptions/{redemption_id}/cancellation",
    response_model=RewardRedemptionResponse,
)
def cancel_redemption(
    redemption_id: PositivePath,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Cancel an approved request with one compensating refund."""
    return _invoke(
        lambda: _redemption_record(
            _service(request).transition_redemption(
                redemption_id,
                RedemptionTransition.CANCELLATION,
                administrator["id"],
                now=_now(request),
            )
        )
    )


@admin_router.post(
    "/reward-redemptions/{redemption_id}/refund",
    response_model=RewardRedemptionResponse,
)
def refund_redemption(
    redemption_id: PositivePath,
    request: Request,
    administrator: Admin,
    origin: SameOrigin,
) -> dict[str, Any]:
    """Refund a fulfilled request with one compensating refund."""
    return _invoke(
        lambda: _redemption_record(
            _service(request).transition_redemption(
                redemption_id,
                RedemptionTransition.REFUND,
                administrator["id"],
                now=_now(request),
            )
        )
    )
