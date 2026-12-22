"""Integration tests for child token summary and redemption APIs."""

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
    DuplicatePendingRedemption,
    TokenEconomyService,
)
from chore_tracker.main import app

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost:5173"
NOW = datetime(2026, 11, 25, 12, tzinfo=ZoneInfo("America/Denver"))


def frozen_datetime(moment: datetime) -> type[datetime]:
    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(moment.timestamp(), tz=tz)

    return FrozenDateTime


def set_clock(monkeypatch, moment: datetime = NOW) -> None:
    monkeypatch.setattr(token_routes, "datetime", frozen_datetime(moment))


def prepare_client(tmp_path, monkeypatch):
    database_path = tmp_path / "child-token-api.db"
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
    set_clock(monkeypatch)
    return TestClient(app), database_path


def seed_admin(connection, email: str = "admin@example.test") -> int:
    return connection.execute(
        "INSERT INTO administrators (email) VALUES (?)", (email,)
    ).lastrowid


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
    sort_order: int = 0,
) -> int:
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
    activity_date: str = "2026-11-25",
    created_at: str = "2026-11-25T12:00:00Z",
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


def insert_redemption(
    connection,
    *,
    member_id: int,
    reward_id: int,
    name: str = "Movie night",
    description: str = "Pick a film",
    cost: int = 5,
    status: str = "pending",
    requested_at: str = "2026-11-24T10:00:00Z",
):
    if status == "pending":
        return connection.execute(
            """INSERT INTO reward_redemptions (
                   family_member_id, reward_id, reward_name_snapshot,
                   reward_description_snapshot, token_cost_snapshot,
                   status, requested_at, updated_at
               )
               VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)""",
            (
                member_id,
                reward_id,
                name,
                description,
                cost,
                requested_at,
                requested_at,
            ),
        ).lastrowid
    return connection.execute(
        """INSERT INTO reward_redemptions (
               family_member_id, reward_id, reward_name_snapshot,
               reward_description_snapshot, token_cost_snapshot,
               status, requested_at, updated_at, approved_at,
               decision_administrator_id, decision_reason
           )
           VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?, NULL, 1, 'No thanks')""",
        (
            member_id,
            reward_id,
            name,
            description,
            cost,
            requested_at,
            requested_at,
        ),
    ).lastrowid


def test_summary_balance_and_local_week_earnings_with_boundaries(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection, "Alex")
        admin_id = seed_admin(connection)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="award-mon",
            activity_date="2026-11-23",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=3,
            transaction_type="chore_award",
            key="award-sun",
            activity_date="2026-11-29",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=4,
            transaction_type="chore_award",
            key="award-prior",
            activity_date="2026-11-22",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=7,
            transaction_type="chore_award",
            key="award-next",
            activity_date="2026-11-30",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=10,
            transaction_type="admin_adjustment",
            key="adjust",
            activity_date="2026-11-25",
            actor_id=admin_id,
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=-6,
            transaction_type="reward_redemption",
            key="charge",
            activity_date="2026-11-25",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=2,
            transaction_type="redemption_refund",
            key="refund",
            activity_date="2026-11-25",
        )

    response = client.get(f"/family-members/{member_id}/tokens")
    assert response.status_code == 200
    assert response.json() == {
        "family_member_id": member_id,
        "display_name": "Alex",
        "balance": 25,
        "tokens_earned_this_week": 8,
        "week_start": "2026-11-23",
        "week_end": "2026-11-29",
    }

    # Sunday evening in Denver is already Monday in UTC: the local week stays
    # the same and the Sunday award still counts as this week's earnings.
    set_clock(monkeypatch, datetime(2026, 11, 30, 1, 0, tzinfo=ZoneInfo("UTC")))
    boundary = client.get(f"/family-members/{member_id}/tokens").json()
    assert boundary["week_start"] == "2026-11-23"
    assert boundary["week_end"] == "2026-11-29"
    assert boundary["tokens_earned_this_week"] == 8

    assert client.get("/family-members/999/tokens").status_code == 404
    assert client.get("/family-members/0/tokens").status_code == 422
    assert client.get("/family-members/-1/tokens").status_code == 422
    with connect(database_path) as connection:
        inactive = seed_member(connection, "Inactive", active=False)
    inactive_response = client.get(f"/family-members/{inactive}/tokens")
    assert inactive_response.status_code == 409
    assert inactive_response.json()["detail"] == "Family member is inactive"


def test_ledger_history_order_running_balance_and_pagination(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        admin_id = seed_admin(connection)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="a1",
            created_at="2026-11-20T10:00:00Z",
            activity_date="2026-11-20",
            source_id="11",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=2,
            transaction_type="chore_award",
            key="a2",
            created_at="2026-11-21T10:00:00Z",
            activity_date="2026-11-21",
            source_id="12",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=4,
            transaction_type="admin_adjustment",
            key="adj",
            description="Bonus",
            created_at="2026-11-21T10:00:00Z",
            activity_date="2026-11-21",
            actor_id=admin_id,
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=-6,
            transaction_type="reward_redemption",
            key="c1",
            created_at="2026-11-22T10:00:00Z",
            activity_date="2026-11-22",
            source_id="3",
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=1,
            transaction_type="redemption_refund",
            key="r1",
            created_at="2026-11-23T10:00:00Z",
            activity_date="2026-11-23",
            source_id="4",
        )

    first = client.get(f"/family-members/{member_id}/token-transactions")
    assert first.status_code == 200
    page = first.json()
    assert page["total"] == 5
    assert page["limit"] == 50
    assert page["offset"] == 0
    assert [item["amount"] for item in page["items"]] == [1, -6, 4, 2, 5]
    assert [item["balance_after"] for item in page["items"]] == [6, 5, 11, 7, 5]
    assert [item["transaction_type"] for item in page["items"]] == [
        "redemption_refund",
        "reward_redemption",
        "admin_adjustment",
        "chore_award",
        "chore_award",
    ]
    bonus = page["items"][2]
    assert bonus["id"] == 3
    assert bonus["description"] == "Bonus"
    assert bonus["activity_date"] == "2026-11-21"
    assert bonus["created_at"] == "2026-11-21T10:00:00Z"
    assert bonus["source_type"] is None
    assert bonus["source_id"] is None
    assert bonus["actor_administrator_id"] == admin_id
    assert bonus["actor_administrator_email"] == "admin@example.test"
    assert page["items"][0]["created_at"].endswith("Z")
    assert page["items"][3]["source_type"] == "weekly_assignment"
    assert page["items"][3]["source_id"] == "12"
    assert page["items"][4]["source_id"] == "11"

    second = client.get(
        f"/family-members/{member_id}/token-transactions",
        params={"limit": 2, "offset": 2},
    ).json()
    assert [item["amount"] for item in second["items"]] == [4, 2]
    assert second["total"] == 5
    assert second["limit"] == 2
    assert second["offset"] == 2

    for query in ("limit=0", "limit=101", "offset=-1", "limit=2.5"):
        assert (
            client.get(
                f"/family-members/{member_id}/token-transactions?{query}"
            ).status_code
            == 422
        )
    assert client.get("/family-members/999/token-transactions").status_code == 404
    with connect(database_path) as connection:
        inactive = seed_member(connection, "Inactive", active=False)
    assert (
        client.get(f"/family-members/{inactive}/token-transactions").status_code == 409
    )


def test_available_rewards_are_active_sorted_and_profile_scoped(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection, "Alex")
        inactive_member = seed_member(connection, "Inactive", active=False)
        a = seed_reward(connection, "A", token_cost=3, sort_order=2)
        seed_reward(connection, "B", token_cost=1, is_active=False, sort_order=0)
        c = seed_reward(connection, "C", token_cost=2, sort_order=0)
        d = seed_reward(connection, "D", token_cost=4, sort_order=2)

    response = client.get(f"/family-members/{member_id}/available-rewards")
    assert response.status_code == 200
    rewards = response.json()["rewards"]
    assert [reward["id"] for reward in rewards] == [c, a, d]
    assert rewards[0] == {
        "id": c,
        "name": "C",
        "description": "Reward description",
        "token_cost": 2,
        "is_active": True,
        "sort_order": 0,
    }

    assert client.get("/family-members/999/available-rewards").status_code == 404
    assert (
        client.get(f"/family-members/{inactive_member}/available-rewards").status_code
        == 409
    )


def test_request_creates_pending_projection_and_event_without_balance_change(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection, "Alex")
        admin_id = seed_admin(connection)
        reward_id = seed_reward(
            connection, "Movie night", token_cost=4, description="Pick a film"
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=10,
            transaction_type="chore_award",
            key="award",
        )
        assert admin_id == 1

    before = client.get(f"/family-members/{member_id}/tokens").json()
    empty = client.get(f"/family-members/{member_id}/reward-redemptions").json()
    assert empty == {"items": [], "total": 0, "limit": 50, "offset": 0}

    created = client.post(
        f"/family-members/{member_id}/reward-redemptions",
        json={"reward_id": reward_id},
    )
    assert created.status_code == 201
    payload = created.json()
    assert payload["family_member_id"] == member_id
    assert payload["family_member_name"] == "Alex"
    assert payload["reward_id"] == reward_id
    assert payload["reward_name"] == "Movie night"
    assert payload["reward_description"] == "Pick a film"
    assert payload["token_cost"] == 4
    assert payload["status"] == "pending"
    assert payload["requested_at"].endswith("Z")
    assert payload["updated_at"].endswith("Z")
    assert payload["approved_at"] is None
    assert payload["rejected_at"] is None
    assert payload["fulfilled_at"] is None
    assert payload["cancelled_at"] is None
    assert payload["refunded_at"] is None
    assert payload["decision_reason"] is None
    assert payload["decision_administrator_id"] is None
    assert len(payload["events"]) == 1
    event = payload["events"][0]
    assert event["from_status"] is None
    assert event["to_status"] == "pending"
    assert event["administrator_id"] is None
    assert event["administrator_email"] is None
    assert event["reason"] is None
    assert event["created_at"].endswith("Z")

    after = client.get(f"/family-members/{member_id}/tokens").json()
    assert after["balance"] == before["balance"] == 10
    assert after["tokens_earned_this_week"] == before["tokens_earned_this_week"]
    with connect(database_path) as connection:
        assert (
            connection.execute("SELECT COUNT(*) FROM token_transactions").fetchone()[0]
            == 1
        )

    listed = client.get(f"/family-members/{member_id}/reward-redemptions")
    assert listed.status_code == 200
    assert listed.json()["total"] == 1
    assert listed.json()["items"][0]["id"] == payload["id"]

    duplicate = client.post(
        f"/family-members/{member_id}/reward-redemptions",
        json={"reward_id": reward_id},
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == (
        "A request for this reward is already pending"
    )

    with connect(database_path) as connection:
        connection.execute(
            """UPDATE reward_redemptions
               SET status = 'rejected', rejected_at = '2026-11-25T12:05:00Z',
                   decision_reason = 'Not now', decision_administrator_id = ?
               WHERE id = ?""",
            (admin_id, payload["id"]),
        )

    second = client.post(
        f"/family-members/{member_id}/reward-redemptions",
        json={"reward_id": reward_id},
    )
    assert second.status_code == 201
    assert second.json()["id"] != payload["id"]
    assert second.json()["status"] == "pending"


def test_request_validates_profile_reward_affordability_and_snapshots(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection, "Alex")
        inactive_member = seed_member(connection, "Inactive", active=False)
        exact_reward = seed_reward(connection, "Exact", token_cost=4, sort_order=0)
        expensive_reward = seed_reward(
            connection, "Expensive", token_cost=5, sort_order=1
        )
        inactive_reward = seed_reward(
            connection, "Retired", token_cost=4, is_active=False, sort_order=2
        )
        insert_ledger(
            connection,
            member_id=member_id,
            amount=4,
            transaction_type="chore_award",
            key="award",
        )

    url = f"/family-members/{member_id}/reward-redemptions"
    assert client.post(url, json={"reward_id": 999}).status_code == 404
    assert client.post(url, json={"reward_id": inactive_reward}).status_code == 409
    assert (
        client.post(url, json={"reward_id": inactive_reward}).json()["detail"]
        == "Reward is not active"
    )
    insufficient = client.post(url, json={"reward_id": expensive_reward})
    assert insufficient.status_code == 409
    assert insufficient.json()["detail"] == "Not enough tokens"

    exact = client.post(url, json={"reward_id": exact_reward})
    assert exact.status_code == 201
    assert exact.json()["token_cost"] == 4

    # Snapshot fields are insulated from catalog edits and deactivation.
    with connect(database_path) as connection:
        connection.execute(
            """UPDATE rewards SET name = 'Changed name',
                   description = 'Changed', token_cost = 99, is_active = 0
               WHERE id = ?""",
            (exact_reward,),
        )
    preserved = client.get(url).json()["items"][0]
    assert preserved["reward_name"] == "Exact"
    assert preserved["reward_description"] == "Reward description"
    assert preserved["token_cost"] == 4

    assert (
        client.post(
            f"/family-members/{inactive_member}/reward-redemptions",
            json={"reward_id": exact_reward},
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/family-members/999/reward-redemptions",
            json={"reward_id": exact_reward},
        ).status_code
        == 404
    )
    for invalid in (0, -1, 2.5, True, "1", None):
        assert client.post(url, json={"reward_id": invalid}).status_code == 422, invalid
    assert (
        client.post(url, json={"reward_id": exact_reward, "extra": 1}).status_code
        == 422
    )


def test_duplicate_pending_request_race_is_resolved_atomically(tmp_path):
    database_path = tmp_path / "request-race.db"
    config = Config(str(ROOT / "alembic.ini"))
    config.attributes["database_path"] = str(database_path)
    command.upgrade(config, "head")
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        reward_id = seed_reward(connection, "Movie night", token_cost=5)
        insert_ledger(
            connection,
            member_id=member_id,
            amount=5,
            transaction_type="chore_award",
            key="award",
        )
    barrier = threading.Barrier(2)

    def attempt():
        barrier.wait(timeout=5)
        service = TokenEconomyService(
            SQLiteTokenEconomyPersistence(database_path), "America/Denver"
        )
        try:
            service.request_redemption(member_id, reward_id, NOW)
        except DuplicatePendingRedemption:
            return "conflict"
        return "created"

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = [
            future.result(timeout=15)
            for future in (executor.submit(attempt), executor.submit(attempt))
        ]
    assert sorted(results) == ["conflict", "created"]
    with connect(database_path) as connection:
        assert (
            connection.execute("SELECT COUNT(*) FROM reward_redemptions").fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM reward_redemption_events"
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute("SELECT COUNT(*) FROM token_transactions").fetchone()[0]
            == 1
        )


def test_request_does_not_charge_and_zero_balance_reward_is_unaffordable(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        reward_id = seed_reward(connection, "Small", token_cost=1)

    assert (
        client.post(
            f"/family-members/{member_id}/reward-redemptions",
            json={"reward_id": reward_id},
        ).status_code
        == 409
    )
    assert (
        client.get(f"/family-members/{member_id}/reward-redemptions").json()["total"]
        == 0
    )
    with connect(database_path) as connection:
        assert (
            connection.execute("SELECT COUNT(*) FROM reward_redemptions").fetchone()[0]
            == 0
        )
