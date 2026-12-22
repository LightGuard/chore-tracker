"""Integration tests for administrator token economy APIs."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

import chore_tracker.api.routes.auth as auth
import chore_tracker.api.routes.token_economy as token_routes
from chore_tracker.adapters.sqlite import connect
from chore_tracker.adapters.sqlite.token_economy import SQLiteTokenEconomyPersistence
from chore_tracker.application.services.token_economy import (
    RedemptionTransition,
    StaleRedemptionTransition,
    TokenEconomyService,
)
from chore_tracker.main import app

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost:5173"
NOW = datetime(2026, 11, 25, 12, tzinfo=ZoneInfo("America/Denver"))


def frozen_datetime(moment: datetime = NOW) -> type[datetime]:
    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(moment.timestamp(), tz=tz)

    return FrozenDateTime


def prepare_admin(tmp_path, monkeypatch):
    database_path = tmp_path / "admin-token-api.db"
    config = Config(str(ROOT / "alembic.ini"))
    config.attributes["database_path"] = str(database_path)
    command.upgrade(config, "head")
    monkeypatch.setattr(
        auth,
        "get_settings",
        lambda: SimpleNamespace(
            database_path=database_path,
            passkey_rp_id="localhost",
            passkey_origin=ORIGIN,
        ),
    )
    monkeypatch.setattr(
        token_routes,
        "get_settings",
        lambda: SimpleNamespace(
            database_path=database_path,
            report_timezone="America/Denver",
        ),
    )
    monkeypatch.setattr(token_routes, "datetime", frozen_datetime())
    client = TestClient(app)
    started = client.post(
        "/auth/setup/start",
        json={"email": "admin@example.test"},
        headers={"Origin": ORIGIN},
    )
    monkeypatch.setattr(
        auth,
        "_verify_registration",
        lambda _challenge, _credential: SimpleNamespace(
            credential_id=b"admin-credential",
            credential_public_key=b"public-key",
            sign_count=0,
        ),
    )
    finished = client.post(
        "/auth/setup/finish",
        json={
            "challenge_id": started.json()["challenge_id"],
            "credential": {
                "id": "YWRtaW4tY3JlZGVudGlhbA",
                "response": {"transports": ["internal"]},
            },
        },
        headers={"Origin": ORIGIN},
    )
    assert finished.status_code == 200
    return client, database_path


def headers() -> dict[str, str]:
    return {"Origin": ORIGIN}


def seed_member(connection, name: str = "Alex", *, active: bool = True) -> int:
    return connection.execute(
        "INSERT INTO family_members (display_name, is_active) VALUES (?, ?)",
        (name, int(active)),
    ).lastrowid


def seed_reward(
    connection,
    name: str,
    *,
    token_cost: int = 5,
    description: str = "Reward description",
    is_active: bool = True,
    sort_order: int | None = None,
) -> int:
    if sort_order is None:
        sort_order = connection.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM rewards"
        ).fetchone()[0]
    return connection.execute(
        """INSERT INTO rewards (name, description, token_cost, is_active, sort_order)
           VALUES (?, ?, ?, ?, ?)""",
        (name, description, token_cost, int(is_active), sort_order),
    ).lastrowid


def insert_ledger(
    connection,
    *,
    member_id: int,
    amount: int,
    transaction_type: str,
    key: str,
    description: str | None = None,
    activity_date: str = "2026-11-20",
    created_at: str = "2026-11-20T12:00:00Z",
    source_type: str | None = None,
    source_id: str | None = None,
    actor_id: int | None = None,
) -> int:
    if transaction_type == "chore_award":
        source_type = source_type or "weekly_assignment"
        source_id = source_id or "1"
        actor_id = None
    elif transaction_type in ("reward_redemption", "redemption_refund"):
        source_type = "reward_redemption"
        source_id = source_id or "1"
    elif transaction_type == "admin_adjustment":
        source_type = None
        source_id = None
        actor_id = actor_id or 1
    return connection.execute(
        """INSERT INTO token_transactions (
               family_member_id, amount, transaction_type, source_type,
               source_id, idempotency_key, description, created_at,
               activity_date, actor_administrator_id
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            member_id,
            amount,
            transaction_type,
            source_type,
            source_id,
            key,
            description or f"{transaction_type} row",
            created_at,
            activity_date,
            actor_id,
        ),
    ).lastrowid


def insert_pending_redemption(
    connection,
    *,
    member_id: int,
    reward_id: int,
    name: str = "Movie night",
    description: str = "Pick a film",
    cost: int = 5,
    requested_at: str = "2026-11-24T10:00:00Z",
) -> int:
    redemption_id = connection.execute(
        """INSERT INTO reward_redemptions (
               family_member_id, reward_id, reward_name_snapshot,
               reward_description_snapshot, token_cost_snapshot,
               status, requested_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)""",
        (member_id, reward_id, name, description, cost, requested_at, requested_at),
    ).lastrowid
    connection.execute(
        """INSERT INTO reward_redemption_events (
               reward_redemption_id, from_status, to_status,
               administrator_id, reason, created_at
           )
           VALUES (?, NULL, 'pending', NULL, NULL, ?)""",
        (redemption_id, requested_at),
    )
    return redemption_id


def ledger_count(database_path: Path, table: str = "token_transactions") -> int:
    with connect(database_path) as connection:
        return connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def balance_rows(client: TestClient) -> list[dict]:
    response = client.get("/token-balances")
    assert response.status_code == 200
    return response.json()


def test_admin_token_routes_require_session_and_trusted_origin(tmp_path, monkeypatch):
    client, database_path = prepare_admin(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        reward_id = seed_reward(connection, "Movie night", token_cost=5)
        redemption_id = insert_pending_redemption(
            connection, member_id=member_id, reward_id=reward_id
        )
    unauthenticated = TestClient(app)
    admin_gets = [
        "/token-balances",
        "/token-transactions",
        "/rewards",
        "/reward-redemptions",
    ]
    for path in admin_gets:
        assert client.get(path).status_code == 200
        assert unauthenticated.get(path).status_code == 401

    mutation_requests = [
        ("POST", "/rewards", {"name": "New", "token_cost": 2}),
        ("PATCH", f"/rewards/{reward_id}", {"name": "Edited"}),
        ("PUT", "/rewards/order", {"ordered_reward_ids": [reward_id]}),
        (
            "POST",
            "/token-adjustments",
            {"family_member_id": member_id, "amount": 1, "reason": "Bonus"},
        ),
        ("POST", f"/reward-redemptions/{redemption_id}/approval", None),
        (
            "POST",
            f"/reward-redemptions/{redemption_id}/rejection",
            {"reason": "No"},
        ),
        ("POST", f"/reward-redemptions/{redemption_id}/fulfillment", None),
        ("POST", f"/reward-redemptions/{redemption_id}/cancellation", None),
        ("POST", f"/reward-redemptions/{redemption_id}/refund", None),
    ]
    for method, path, body in mutation_requests:
        kwargs = {} if body is None else {"json": body}
        missing_origin = client.request(method, path, **kwargs)
        assert missing_origin.status_code == 403, (method, path)
        wrong_origin = client.request(
            method, path, headers={"Origin": "http://evil.test"}, **kwargs
        )
        assert wrong_origin.status_code == 403, (method, path)
        unauth = unauthenticated.request(method, path, headers=headers(), **kwargs)
        assert unauth.status_code == 401, (method, path)

    # Child-facing token endpoints keep the household-trust model and never
    # require an administrator session.
    assert unauthenticated.get(f"/family-members/{member_id}/tokens").status_code == 200
    assert (
        unauthenticated.get(
            f"/family-members/{member_id}/available-rewards"
        ).status_code
        == 200
    )
    assert (
        unauthenticated.get(
            f"/family-members/{member_id}/reward-redemptions"
        ).status_code
        == 200
    )
    assert (
        unauthenticated.get(
            f"/family-members/{member_id}/token-transactions"
        ).status_code
        == 200
    )


def test_reward_catalog_crud_validation_and_reordering(tmp_path, monkeypatch):
    client, database_path = prepare_admin(tmp_path, monkeypatch)
    first = client.post(
        "/rewards",
        json={
            "name": "  Movie night  ",
            "description": "  Pick a film  ",
            "token_cost": 5,
        },
        headers=headers(),
    )
    assert first.status_code == 201
    movie = first.json()
    assert movie["name"] == "Movie night"
    assert movie["description"] == "Pick a film"
    assert movie["token_cost"] == 5
    assert movie["is_active"] is True
    assert movie["sort_order"] == 0

    second = client.post(
        "/rewards",
        json={
            "name": "Ice cream",
            "token_cost": 3,
            "is_active": False,
        },
        headers=headers(),
    )
    assert second.status_code == 201
    ice_cream = second.json()
    assert ice_cream["sort_order"] == 1
    assert ice_cream["is_active"] is False

    listed = client.get("/rewards").json()
    assert [reward["id"] for reward in listed] == [movie["id"], ice_cream["id"]]

    for invalid in (
        {"name": "   ", "token_cost": 5},
        {"name": "Missing cost"},
        {"name": "Zero", "token_cost": 0},
        {"name": "Negative", "token_cost": -1},
        {"name": "Fractional", "token_cost": 2.5},
        {"name": "Bool", "token_cost": True},
        {"name": "String", "token_cost": "5"},
        {"name": "Too big", "token_cost": 2**63},
        {"name": "Null", "token_cost": None},
        {"name": "Bad flag", "token_cost": 2, "is_active": "yes"},
        {"name": "x" * 201, "token_cost": 2},
        {"name": "Extra", "token_cost": 2, "extra": True},
    ):
        assert (
            client.post("/rewards", json=invalid, headers=headers()).status_code == 422
        ), invalid
    assert ledger_count(database_path, "rewards") == 2

    updated = client.patch(
        f"/rewards/{movie['id']}",
        json={
            "name": "Family movie night",
            "description": "Popcorn included",
            "token_cost": 8,
            "is_active": False,
        },
        headers=headers(),
    )
    assert updated.status_code == 200
    assert updated.json() == {
        **movie,
        "name": "Family movie night",
        "description": "Popcorn included",
        "token_cost": 8,
        "is_active": False,
    }
    assert client.get("/rewards").json()[0]["sort_order"] == 0

    for invalid in (
        {"name": "   "},
        {"token_cost": 0},
        {"token_cost": -1},
        {"token_cost": 2.5},
        {"token_cost": True},
        {"token_cost": None},
        {"name": None},
        {"is_active": "yes"},
        {},
    ):
        assert (
            client.patch(
                f"/rewards/{movie['id']}", json=invalid, headers=headers()
            ).status_code
            == 422
        ), invalid
    assert (
        client.patch(
            "/rewards/999", json={"name": "Ghost"}, headers=headers()
        ).status_code
        == 404
    )
    assert (
        client.patch("/rewards/0", json={"name": "Bad"}, headers=headers()).status_code
        == 422
    )

    reordered = client.put(
        "/rewards/order",
        json={"ordered_reward_ids": [ice_cream["id"], movie["id"]]},
        headers=headers(),
    )
    assert reordered.status_code == 200
    assert [reward["id"] for reward in reordered.json()] == [
        ice_cream["id"],
        movie["id"],
    ]
    assert [reward["sort_order"] for reward in reordered.json()] == [0, 1]
    assert [reward["id"] for reward in client.get("/rewards").json()] == [
        ice_cream["id"],
        movie["id"],
    ]

    for invalid_order in (
        [movie["id"], movie["id"]],
        [movie["id"]],
        [movie["id"], 999],
        [],
        [0, movie["id"]],
    ):
        assert (
            client.put(
                "/rewards/order",
                json={"ordered_reward_ids": invalid_order},
                headers=headers(),
            ).status_code
            == 422
        ), invalid_order


def test_active_balances_ledger_filters_and_adjustments(tmp_path, monkeypatch):
    client, database_path = prepare_admin(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        alex = seed_member(connection, "Alex")
        zoe = seed_member(connection, "Zoe")
        inactive = seed_member(connection, "Quinn", active=False)
        insert_ledger(
            connection,
            member_id=inactive,
            amount=4,
            transaction_type="admin_adjustment",
            key="inactive-row",
            description="Historical adjustment",
        )

    initial_balances = balance_rows(client)
    assert initial_balances == [
        {"family_member_id": alex, "display_name": "Alex", "balance": 0},
        {"family_member_id": zoe, "display_name": "Zoe", "balance": 0},
    ]

    added = client.post(
        "/token-adjustments",
        json={"family_member_id": alex, "amount": 10, "reason": "  Birthday  "},
        headers=headers(),
    )
    assert added.status_code == 201
    payload = added.json()
    assert payload["previous_balance"] == 0
    assert payload["new_balance"] == 10
    assert payload["reason"] == "Birthday"
    transaction = payload["transaction"]
    assert transaction["family_member_id"] == alex
    assert transaction["amount"] == 10
    assert transaction["transaction_type"] == "admin_adjustment"
    assert transaction["description"] == "Birthday"
    with connect(database_path) as connection:
        stored = connection.execute(
            "SELECT idempotency_key FROM token_transactions WHERE id = ?",
            (transaction["id"],),
        ).fetchone()
    assert stored["idempotency_key"].startswith("admin_adjustment:")
    assert transaction["source_type"] is None
    assert transaction["source_id"] is None
    assert transaction["actor_administrator_id"] == 1
    assert transaction["actor_administrator_email"] == "admin@example.test"
    assert transaction["activity_date"] == "2026-11-25"
    assert transaction["created_at"].endswith("Z")
    assert transaction["balance_after"] == 10

    def adjust(member_id: int, amount, reason="Adjustment", origin=ORIGIN):
        return client.post(
            "/token-adjustments",
            json={
                "family_member_id": member_id,
                "amount": amount,
                "reason": reason,
            },
            headers={"Origin": origin},
        )

    exact = adjust(alex, -10)
    assert exact.status_code == 201
    assert exact.json()["previous_balance"] == 10
    assert exact.json()["new_balance"] == 0
    before_failures = ledger_count(database_path)

    overdraft = adjust(alex, -1)
    assert overdraft.status_code == 409
    assert overdraft.json()["detail"] == "Not enough tokens"
    assert adjust(inactive, 1).status_code == 409
    assert adjust(999, 1).status_code == 404
    for invalid_amount in (0, 2.5, True, "5", None, 2**63, -(2**63)):
        assert adjust(alex, invalid_amount).status_code == 422, invalid_amount
    for invalid_reason in ("   ", "", "x" * 501, None):
        assert adjust(alex, 1, reason=invalid_reason).status_code == 422, invalid_reason
    assert adjust(0, 1).status_code == 422
    assert adjust(-1, 1).status_code == 422
    assert adjust(alex, 1, origin="http://evil.test").status_code == 403
    assert ledger_count(database_path) == before_failures

    with connect(database_path) as connection:
        insert_ledger(
            connection,
            member_id=alex,
            amount=7,
            transaction_type="admin_adjustment",
            key="bonus",
            description="Bonus",
            activity_date="2026-11-25",
            created_at="2026-11-25T13:00:00Z",
        )
        insert_ledger(
            connection,
            member_id=alex,
            amount=5,
            transaction_type="chore_award",
            key="alex-award",
            description="Kitchen completed",
            activity_date="2026-11-20",
            created_at="2026-11-20T18:00:00Z",
            source_id="10",
        )
        insert_ledger(
            connection,
            member_id=alex,
            amount=-4,
            transaction_type="reward_redemption",
            key="alex-charge",
            description="Reward redeemed: Movie",
            activity_date="2026-11-21",
            created_at="2026-11-21T18:00:00Z",
            source_id="3",
        )
        insert_ledger(
            connection,
            member_id=zoe,
            amount=3,
            transaction_type="admin_adjustment",
            key="zoe-adjust",
            description="Allowance",
            activity_date="2026-11-25",
            created_at="2026-11-25T14:00:00Z",
        )
        insert_ledger(
            connection,
            member_id=zoe,
            amount=2,
            transaction_type="chore_award",
            key="zoe-award",
            description="Yard completed",
            activity_date="2026-11-22",
            created_at="2026-11-22T18:00:00Z",
            source_id="11",
        )

    assert balance_rows(client) == [
        {"family_member_id": alex, "display_name": "Alex", "balance": 8},
        {"family_member_id": zoe, "display_name": "Zoe", "balance": 5},
    ]

    all_rows = client.get("/token-transactions")
    assert all_rows.status_code == 200
    page = all_rows.json()
    assert page["total"] == 8
    assert all(item["created_at"].endswith("Z") for item in page["items"])
    adjustments = [
        item for item in page["items"] if item["transaction_type"] == "admin_adjustment"
    ]
    assert all(
        item["actor_administrator_email"] == "admin@example.test"
        for item in adjustments
    )
    awards = [
        item for item in page["items"] if item["transaction_type"] == "chore_award"
    ]
    assert all(item["actor_administrator_id"] is None for item in awards)

    alex_rows = client.get(
        "/token-transactions", params={"family_member_id": alex}
    ).json()
    assert alex_rows["total"] == 5
    assert all(item["family_member_id"] == alex for item in alex_rows["items"])
    assert [item["balance_after"] for item in alex_rows["items"]] == [8, 18, 8, 1, 5]
    zoe_rows = client.get(
        "/token-transactions", params={"family_member_id": zoe}
    ).json()
    assert zoe_rows["total"] == 2
    inactive_rows = client.get(
        "/token-transactions", params={"family_member_id": inactive}
    ).json()
    assert inactive_rows["total"] == 1
    assert (
        inactive_rows["items"][0]["actor_administrator_email"] == "admin@example.test"
    )
    assert (
        client.get("/token-transactions", params={"family_member_id": 999}).status_code
        == 404
    )

    ranged = client.get(
        "/token-transactions",
        params={"start_date": "2026-11-20", "end_date": "2026-11-21"},
    ).json()
    assert ranged["total"] == 3
    assert {item["activity_date"] for item in ranged["items"]} == {
        "2026-11-20",
        "2026-11-21",
    }
    assert (
        client.get(
            "/token-transactions",
            params={"start_date": "2026-11-22", "end_date": "2026-11-21"},
        ).status_code
        == 422
    )
    assert (
        client.get(
            "/token-transactions", params={"start_date": "not-a-date"}
        ).status_code
        == 422
    )

    by_type = client.get(
        "/token-transactions", params={"transaction_type": "chore_award"}
    ).json()
    assert by_type["total"] == 2
    assert {item["transaction_type"] for item in by_type["items"]} == {"chore_award"}
    assert (
        client.get(
            "/token-transactions", params={"transaction_type": "invalid"}
        ).status_code
        == 422
    )

    paged = client.get("/token-transactions", params={"limit": 2, "offset": 1}).json()
    assert paged["total"] == 8
    assert paged["limit"] == 2
    assert paged["offset"] == 1
    assert len(paged["items"]) == 2
    for query in ("limit=0", "limit=101", "offset=-1"):
        assert client.get(f"/token-transactions?{query}").status_code == 422


def test_redemption_queue_transitions_compensation_and_snapshots(tmp_path, monkeypatch):
    client, database_path = prepare_admin(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection, "Alex")
        movie_id = seed_reward(
            connection, "Movie night", token_cost=5, description="Pick a film"
        )
        ice_cream_id = seed_reward(connection, "Ice cream", token_cost=3)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=20,
            transaction_type="chore_award",
            key="seed-award",
            description="Seed award",
        )

    child_url = f"/family-members/{member_id}/reward-redemptions"

    # -- Pending -> rejected with required explanation; repeat no-ops. --
    rejected_request = client.post(child_url, json={"reward_id": ice_cream_id}).json()
    rejected_id = rejected_request["id"]
    rejection_url = f"/reward-redemptions/{rejected_id}/rejection"
    assert (
        client.post(
            rejection_url, json={"reason": "   "}, headers=headers()
        ).status_code
        == 422
    )
    assert client.post(rejection_url, json={}, headers=headers()).status_code == 422
    rejected = client.post(
        rejection_url, json={"reason": "  Maybe later  "}, headers=headers()
    )
    assert rejected.status_code == 200
    rejected_body = rejected.json()
    assert rejected_body["status"] == "rejected"
    assert rejected_body["rejected_at"].endswith("Z")
    assert rejected_body["approved_at"] is None
    assert rejected_body["decision_reason"] == "Maybe later"
    assert rejected_body["decision_administrator_id"] == 1
    assert [event["to_status"] for event in rejected_body["events"]] == [
        "pending",
        "rejected",
    ]
    last_event = rejected_body["events"][1]
    assert last_event["from_status"] == "pending"
    assert last_event["administrator_id"] == 1
    assert last_event["administrator_email"] == "admin@example.test"
    assert last_event["reason"] == "Maybe later"
    assert ledger_count(database_path) == 1
    repeat_rejection = client.post(
        rejection_url, json={"reason": "Another reason"}, headers=headers()
    )
    assert repeat_rejection.status_code == 200
    assert repeat_rejection.json()["decision_reason"] == "Maybe later"
    assert len(repeat_rejection.json()["events"]) == 2
    assert ledger_count(database_path) == 1
    for path, body in (
        (f"/reward-redemptions/{rejected_id}/approval", None),
        (f"/reward-redemptions/{rejected_id}/fulfillment", None),
        (f"/reward-redemptions/{rejected_id}/cancellation", None),
        (f"/reward-redemptions/{rejected_id}/refund", None),
    ):
        kwargs = {} if body is None else {"json": body}
        assert client.post(path, headers=headers(), **kwargs).status_code == 409, path

    # A resolved request does not block a new one for the same reward.
    second_request = client.post(child_url, json={"reward_id": ice_cream_id})
    assert second_request.status_code == 201
    assert second_request.json()["status"] == "pending"

    # -- Pending -> approved -> fulfilled -> refunded. --
    request = client.post(child_url, json={"reward_id": movie_id}).json()
    redemption_id = request["id"]
    approval_url = f"/reward-redemptions/{redemption_id}/approval"
    assert client.post(approval_url, headers=headers()).status_code == 200
    approved = client.get("/reward-redemptions", params={"status": "approved"}).json()
    assert approved["total"] == 1
    approved_item = approved["items"][0]
    assert approved_item["id"] == redemption_id
    assert approved_item["approved_at"].endswith("Z")
    assert approved_item["decision_administrator_id"] == 1
    assert [event["to_status"] for event in approved_item["events"]] == [
        "pending",
        "approved",
    ]
    with connect(database_path) as connection:
        charges = connection.execute(
            """SELECT amount, transaction_type, source_type, source_id,
                      idempotency_key, description, activity_date,
                      actor_administrator_id
               FROM token_transactions WHERE transaction_type = 'reward_redemption'"""
        ).fetchall()
    assert len(charges) == 1
    charge = charges[0]
    assert charge["amount"] == -5
    assert charge["source_type"] == "reward_redemption"
    assert charge["source_id"] == str(redemption_id)
    assert charge["idempotency_key"] == f"reward_redemption:{redemption_id}:charge"
    assert "Movie night" in charge["description"]
    assert charge["activity_date"] == "2026-11-25"
    assert charge["actor_administrator_id"] == 1
    assert client.get(f"/family-members/{member_id}/tokens").json()["balance"] == 15
    repeat_approval = client.post(approval_url, headers=headers())
    assert repeat_approval.status_code == 200
    assert len(repeat_approval.json()["events"]) == 2
    assert ledger_count(database_path) == 2  # seed award + one charge

    fulfilled = client.post(
        f"/reward-redemptions/{redemption_id}/fulfillment", headers=headers()
    )
    assert fulfilled.status_code == 200
    assert fulfilled.json()["status"] == "fulfilled"
    assert fulfilled.json()["fulfilled_at"].endswith("Z")
    assert [event["to_status"] for event in fulfilled.json()["events"]] == [
        "pending",
        "approved",
        "fulfilled",
    ]
    assert ledger_count(database_path) == 2
    assert client.get(f"/family-members/{member_id}/tokens").json()["balance"] == 15
    assert (
        client.post(
            f"/reward-redemptions/{redemption_id}/fulfillment", headers=headers()
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/reward-redemptions/{redemption_id}/cancellation", headers=headers()
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/reward-redemptions/{redemption_id}/rejection",
            json={"reason": "No"},
            headers=headers(),
        ).status_code
        == 409
    )

    refunded = client.post(
        f"/reward-redemptions/{redemption_id}/refund", headers=headers()
    )
    assert refunded.status_code == 200
    assert refunded.json()["status"] == "refunded"
    assert refunded.json()["refunded_at"].endswith("Z")
    with connect(database_path) as connection:
        refunds = connection.execute(
            """SELECT amount, transaction_type, source_id, idempotency_key,
                      description
               FROM token_transactions
               WHERE transaction_type = 'redemption_refund'"""
        ).fetchall()
    assert len(refunds) == 1
    assert refunds[0]["amount"] == 5
    assert refunds[0]["source_id"] == str(redemption_id)
    assert refunds[0]["idempotency_key"] == f"reward_redemption:{redemption_id}:refund"
    assert "Movie night" in refunds[0]["description"]
    assert client.get(f"/family-members/{member_id}/tokens").json()["balance"] == 20
    repeat_refund = client.post(
        f"/reward-redemptions/{redemption_id}/refund", headers=headers()
    )
    assert repeat_refund.status_code == 200
    assert len(repeat_refund.json()["events"]) == 4
    assert ledger_count(database_path) == 3

    # -- Pending -> approved -> cancelled shares the refund key. --
    cancel_request = client.post(child_url, json={"reward_id": movie_id}).json()
    cancel_id = cancel_request["id"]
    assert (
        client.post(
            f"/reward-redemptions/{cancel_id}/approval", headers=headers()
        ).status_code
        == 200
    )
    cancelled = client.post(
        f"/reward-redemptions/{cancel_id}/cancellation", headers=headers()
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["cancelled_at"].endswith("Z")
    assert [event["to_status"] for event in cancelled.json()["events"]] == [
        "pending",
        "approved",
        "cancelled",
    ]
    with connect(database_path) as connection:
        cancel_refunds = connection.execute(
            """SELECT amount, idempotency_key FROM token_transactions
               WHERE idempotency_key = ?""",
            (f"reward_redemption:{cancel_id}:refund",),
        ).fetchall()
    assert len(cancel_refunds) == 1
    assert cancel_refunds[0]["amount"] == 5
    assert client.get(f"/family-members/{member_id}/tokens").json()["balance"] == 20
    repeat_cancel = client.post(
        f"/reward-redemptions/{cancel_id}/cancellation", headers=headers()
    )
    assert repeat_cancel.status_code == 200
    assert len(repeat_cancel.json()["events"]) == 3
    assert (
        client.post(
            f"/reward-redemptions/{cancel_id}/refund", headers=headers()
        ).status_code
        == 409
    )
    assert ledger_count(database_path) == 5

    # -- Pending request snapshots survive catalog edits and deactivation;
    #    an already-pending request may still be approved. --
    with connect(database_path) as connection:
        snapshot_reward_id = seed_reward(
            connection, "Snapshot reward", token_cost=4, description="Original copy"
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=4,
            transaction_type="chore_award",
            key="snapshot-seed",
            description="Seed snapshot balance",
            activity_date="2026-11-25",
        )
    snapshot_request = client.post(
        child_url, json={"reward_id": snapshot_reward_id}
    ).json()
    assert snapshot_request["token_cost"] == 4
    assert snapshot_request["reward_name"] == "Snapshot reward"
    edited = client.patch(
        f"/rewards/{snapshot_reward_id}",
        json={
            "name": "Renamed reward",
            "description": "Changed",
            "token_cost": 99,
            "is_active": False,
        },
        headers=headers(),
    )
    assert edited.status_code == 200
    queued = client.get(
        "/reward-redemptions",
        params={"status": "pending", "family_member_id": member_id},
    ).json()
    by_id = {item["id"]: item for item in queued["items"]}
    assert by_id[snapshot_request["id"]]["reward_name"] == "Snapshot reward"
    assert by_id[snapshot_request["id"]]["reward_description"] == "Original copy"
    assert by_id[snapshot_request["id"]]["token_cost"] == 4
    assert by_id[snapshot_request["id"]]["family_member_name"] == "Alex"
    approved_after = client.post(
        f"/reward-redemptions/{snapshot_request['id']}/approval",
        headers=headers(),
    )
    assert approved_after.status_code == 200
    with connect(database_path) as connection:
        snapshot_charge = connection.execute(
            """SELECT amount, description, activity_date FROM token_transactions
               WHERE idempotency_key = ?""",
            (f"reward_redemption:{snapshot_request['id']}:charge",),
        ).fetchone()
    assert snapshot_charge["amount"] == -4
    assert "Snapshot reward" in snapshot_charge["description"]
    assert snapshot_charge["activity_date"] == "2026-11-25"

    # Queue filters and pagination validation.
    assert (
        client.get("/reward-redemptions", params={"status": "invalid"}).status_code
        == 422
    )
    assert (
        client.get("/reward-redemptions", params={"family_member_id": 999}).status_code
        == 404
    )
    assert client.get("/reward-redemptions", params={"limit": 0}).status_code == 422
    assert client.get("/reward-redemptions", params={"offset": -1}).status_code == 422
    assert client.get("/reward-redemptions/999/approval").status_code == 405
    for action in ("approval", "fulfillment", "cancellation", "refund"):
        assert (
            client.post(
                f"/reward-redemptions/999/{action}", headers=headers()
            ).status_code
            == 404
        )
    assert (
        client.post("/reward-redemptions/0/approval", headers=headers()).status_code
        == 422
    )


def test_approval_rechecks_balance_and_rejection_requires_reason(tmp_path, monkeypatch):
    client, database_path = prepare_admin(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        reward_id = seed_reward(connection, "Expensive", token_cost=8)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="seed",
            description="Seed",
        )
    request = client.post(
        f"/family-members/{member_id}/reward-redemptions",
        json={"reward_id": reward_id},
    )
    # Request checks affordability at request time.
    assert request.status_code == 409

    with connect(database_path) as connection:
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="seed-two",
            description="Second seed",
        )
    request = client.post(
        f"/family-members/{member_id}/reward-redemptions",
        json={"reward_id": reward_id},
    )
    assert request.status_code == 201
    redemption_id = request.json()["id"]

    # Balance is spent between request and approval.
    deducted = client.post(
        "/token-adjustments",
        json={"family_member_id": member_id, "amount": -10, "reason": "Spend"},
        headers=headers(),
    )
    assert deducted.status_code == 201
    assert deducted.json()["new_balance"] == 0

    failed = client.post(
        f"/reward-redemptions/{redemption_id}/approval", headers=headers()
    )
    assert failed.status_code == 409
    assert failed.json()["detail"] == "Not enough tokens"
    with connect(database_path) as connection:
        assert (
            connection.execute(
                """SELECT status FROM reward_redemptions WHERE id = ?""",
                (redemption_id,),
            ).fetchone()[0]
            == "pending"
        )
        assert (
            connection.execute(
                """SELECT COUNT(*) FROM reward_redemption_events
                   WHERE reward_redemption_id = ? AND to_status = 'approved'""",
                (redemption_id,),
            ).fetchone()[0]
            == 0
        )
    assert (
        client.get(
            "/token-transactions", params={"transaction_type": "reward_redemption"}
        ).json()["total"]
        == 0
    )

    added = client.post(
        "/token-adjustments",
        json={"family_member_id": member_id, "amount": 8, "reason": "Top up"},
        headers=headers(),
    )
    assert added.status_code == 201
    approved = client.post(
        f"/reward-redemptions/{redemption_id}/approval", headers=headers()
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved"
    assert client.get(f"/family-members/{member_id}/tokens").json()["balance"] == 0


def test_concurrent_approvals_and_races_charge_once(tmp_path):
    database_path = tmp_path / "approval-race.db"
    config = Config(str(ROOT / "alembic.ini"))
    config.attributes["database_path"] = str(database_path)
    command.upgrade(config, "head")
    with connect(database_path) as connection:
        admin_id = connection.execute(
            "INSERT INTO administrators (email) VALUES ('admin@example.test')"
        ).lastrowid
        member_id = seed_member(connection)
        reward_id = seed_reward(connection, "Movie night", token_cost=5)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="seed",
            description="Seed",
        )
        race_id = insert_pending_redemption(
            connection, member_id=member_id, reward_id=reward_id, cost=5
        )

    barrier = threading.Barrier(2)

    def approve(redemption_id: int):
        barrier.wait(timeout=5)
        service = TokenEconomyService(
            SQLiteTokenEconomyPersistence(database_path), "America/Denver"
        )
        try:
            return service.transition_redemption(
                redemption_id,
                RedemptionTransition.APPROVAL,
                admin_id,
                now=NOW,
            ).status
        except StaleRedemptionTransition:
            return "stale"

    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = [
            future.result(timeout=15)
            for future in (
                executor.submit(approve, race_id),
                executor.submit(approve, race_id),
            )
        ]
    assert statuses == ["approved", "approved"]
    with connect(database_path) as connection:
        assert (
            connection.execute(
                """SELECT COUNT(*) FROM token_transactions
                   WHERE transaction_type = 'reward_redemption'"""
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                """SELECT COUNT(*) FROM reward_redemption_events
                   WHERE reward_redemption_id = ? AND to_status = 'approved'""",
                (race_id,),
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT status FROM reward_redemptions WHERE id = ?", (race_id,)
            ).fetchone()[0]
            == "approved"
        )

    # Approval versus rejection on a pending request: exactly one wins.
    with connect(database_path) as connection:
        conflict_member = seed_member(connection, "Zoe")
        conflict_reward = seed_reward(connection, "Conflict reward", token_cost=1)
        insert_ledger(
            connection,
            member_id=conflict_member,
            amount=1,
            transaction_type="chore_award",
            key="conflict-seed",
            description="Seed",
        )
        conflict_id = insert_pending_redemption(
            connection,
            member_id=conflict_member,
            reward_id=conflict_reward,
            cost=1,
            requested_at="2026-11-24T12:00:00Z",
        )

    barrier = threading.Barrier(2)

    def run_transition(transition: RedemptionTransition):
        barrier.wait(timeout=5)
        service = TokenEconomyService(
            SQLiteTokenEconomyPersistence(database_path), "America/Denver"
        )
        kwargs = (
            {"reason": "No thanks"}
            if transition is RedemptionTransition.REJECTION
            else {}
        )
        try:
            return service.transition_redemption(
                conflict_id,
                transition,
                admin_id,
                now=NOW,
                **kwargs,
            ).status
        except StaleRedemptionTransition:
            return "stale"

    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = [
            future.result(timeout=15)
            for future in (
                executor.submit(run_transition, RedemptionTransition.APPROVAL),
                executor.submit(run_transition, RedemptionTransition.REJECTION),
            )
        ]
    assert "stale" in outcomes
    winner_status = next(outcome for outcome in outcomes if outcome != "stale")
    assert winner_status in {"approved", "rejected"}
    with connect(database_path) as connection:
        status = connection.execute(
            "SELECT status FROM reward_redemptions WHERE id = ?", (conflict_id,)
        ).fetchone()[0]
        charges = connection.execute(
            """SELECT COUNT(*) FROM token_transactions
               WHERE idempotency_key = ?""",
            (f"reward_redemption:{conflict_id}:charge",),
        ).fetchone()[0]
        events = connection.execute(
            """SELECT COUNT(*) FROM reward_redemption_events
               WHERE reward_redemption_id = ?""",
            (conflict_id,),
        ).fetchone()[0]
    assert status == winner_status
    assert charges == (1 if winner_status == "approved" else 0)
    assert events == 2

    # Approval versus cancellation: cancellation is only valid from approved.
    with connect(database_path) as connection:
        mix_member = seed_member(connection, "Riley")
        insert_ledger(
            connection,
            member_id=mix_member,
            amount=5,
            transaction_type="chore_award",
            key="mix-seed",
            description="Seed",
        )
        mix_reward = seed_reward(connection, "Mix", token_cost=5)
        mix_id = insert_pending_redemption(
            connection,
            member_id=mix_member,
            reward_id=mix_reward,
            cost=5,
            requested_at="2026-11-24T13:00:00Z",
        )
    barrier = threading.Barrier(2)

    def run_mix(transition: RedemptionTransition):
        barrier.wait(timeout=5)
        service = TokenEconomyService(
            SQLiteTokenEconomyPersistence(database_path), "America/Denver"
        )
        try:
            return service.transition_redemption(
                mix_id, transition, admin_id, now=NOW
            ).status
        except StaleRedemptionTransition:
            return "stale"

    with ThreadPoolExecutor(max_workers=2) as executor:
        mix_outcomes = [
            future.result(timeout=15)
            for future in (
                executor.submit(run_mix, RedemptionTransition.APPROVAL),
                executor.submit(run_mix, RedemptionTransition.CANCELLATION),
            )
        ]
    with connect(database_path) as connection:
        mix_status = connection.execute(
            "SELECT status FROM reward_redemptions WHERE id = ?", (mix_id,)
        ).fetchone()[0]
        charge_count = connection.execute(
            """SELECT COUNT(*) FROM token_transactions
               WHERE idempotency_key = ?""",
            (f"reward_redemption:{mix_id}:charge",),
        ).fetchone()[0]
        refund_count = connection.execute(
            """SELECT COUNT(*) FROM token_transactions
               WHERE idempotency_key = ?""",
            (f"reward_redemption:{mix_id}:refund",),
        ).fetchone()[0]
    assert mix_status in {"approved", "cancelled"}
    if mix_status == "cancelled":
        assert charge_count == 1 and refund_count == 1
        assert mix_outcomes == ["approved", "cancelled"]
    else:
        assert charge_count == 1 and refund_count == 0
        assert mix_outcomes == ["approved", "stale"]
