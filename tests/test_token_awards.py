"""Integration tests for exactly-once automatic token awards."""

from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

import chore_tracker.adapters.sqlite.child_views as child_views_adapter
import chore_tracker.api.routes.auth as auth
import chore_tracker.api.routes.child_views as child_views
import chore_tracker.api.routes.token_economy as token_routes
from chore_tracker.adapters.sqlite import connect
from chore_tracker.adapters.sqlite.child_views import SQLiteChildViewsPersistence
from chore_tracker.adapters.sqlite.weekly_assignments import (
    SQLiteWeeklyAssignmentPersistence,
)
from chore_tracker.adapters.sqlite.weekly_reports import SQLiteWeeklyReportPersistence
from chore_tracker.application.services.child_views import ChildViewsService
from chore_tracker.application.services.weekly_assignment_generation import (
    WeeklyAssignmentGenerationService,
)
from chore_tracker.application.services.weekly_reports import WeeklyReportService
from chore_tracker.main import app

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost:5173"
DEFAULT_NOW = datetime(2026, 11, 12, 12, tzinfo=ZoneInfo("America/Denver"))
CLAIM_NOW = datetime(2026, 11, 25, 12, tzinfo=ZoneInfo("America/Denver"))
WEEK_START = "2026-11-09"
WEEK_END = "2026-11-15"
CLAIM_WEEK_START = "2026-11-23"
CLAIM_WEEK_END = "2026-11-29"


def frozen_datetime(moment: datetime) -> type[datetime]:
    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(moment.timestamp(), tz=tz)

    return FrozenDateTime


def set_clock(monkeypatch, moment: datetime = DEFAULT_NOW) -> None:
    monkeypatch.setattr(child_views, "datetime", frozen_datetime(moment))
    monkeypatch.setattr(token_routes, "datetime", frozen_datetime(moment))
    monkeypatch.setattr(child_views_adapter, "datetime", frozen_datetime(moment))


def prepare_client(tmp_path, monkeypatch):
    database_path = tmp_path / "token-awards.db"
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
        child_views,
        "get_settings",
        lambda: SimpleNamespace(
            database_path=database_path,
            report_timezone="America/Denver",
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


def seed_member(connection, name: str = "Alex", *, active: bool = True) -> int:
    return connection.execute(
        "INSERT INTO family_members (display_name, is_active) VALUES (?, ?)",
        (name, int(active)),
    ).lastrowid


def seed_chore(
    connection,
    name: str = "Kitchen",
    *,
    token_value: int = 0,
    weight: int = 1,
    label: str = "Wipe counters",
    is_required: bool = True,
) -> tuple[int, int]:
    chore_id = connection.execute(
        """INSERT INTO chores (
               name, description, weight, token_value, is_active, classification
           )
           VALUES (?, 'Clean', ?, ?, 1, 'primary')""",
        (name, weight, token_value),
    ).lastrowid
    item_id = connection.execute(
        """INSERT INTO chore_checklist_items (
               chore_id, label, position, is_active, is_required
           )
           VALUES (?, ?, 0, 1, ?)""",
        (chore_id, label, int(is_required)),
    ).lastrowid
    return chore_id, item_id


def create_assignment(
    connection,
    member_id: int,
    chore_id: int,
    *,
    token_value: int | None,
    week_start: str = WEEK_START,
    week_end: str = WEEK_END,
    weight: int = 1,
    items: tuple[tuple[str, bool], ...] = (("Wipe counters", True),),
) -> tuple[int, list[int]]:
    assignment_id = connection.execute(
        """INSERT INTO weekly_assignments (
               family_member_id, chore_id, week_start, week_end,
               chore_name_snapshot, chore_description_snapshot,
               chore_weight_snapshot, chore_token_value_snapshot
           )
           VALUES (?, ?, ?, ?, 'Kitchen', 'Clean', ?, ?)""",
        (
            member_id,
            chore_id,
            week_start,
            week_end,
            weight,
            token_value,
        ),
    ).lastrowid
    item_ids = []
    for position, (label, is_required) in enumerate(items):
        item_ids.append(
            connection.execute(
                """INSERT INTO assignment_checklist_items (
                       weekly_assignment_id, label_snapshot, position,
                       is_required
                   )
                   VALUES (?, ?, ?, ?)""",
                (assignment_id, label, position, int(is_required)),
            ).lastrowid
        )
    return assignment_id, item_ids


def complete_item(
    client: TestClient,
    member_id: int,
    assignment_id: int,
    item_id: int,
    completion_date: str = "2026-11-12",
    is_completed: bool = True,
):
    return client.put(
        f"/family-members/{member_id}/assignments/{assignment_id}/"
        f"checklist-items/{item_id}/completion",
        json={"completion_date": completion_date, "is_completed": is_completed},
    )


def ledger_rows(database_path: Path) -> list[dict]:
    with connect(database_path) as connection:
        return [
            dict(row)
            for row in connection.execute(
                "SELECT * FROM token_transactions ORDER BY id"
            ).fetchall()
        ]


def test_required_completion_creates_one_exact_award_and_retries_are_idempotent(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=3)
        assignment_id, item_ids = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=3,
            items=(("Wipe counters", True), ("Sweep floor", True)),
        )

    first = complete_item(client, member_id, assignment_id, item_ids[0])
    assert first.status_code == 200
    assert ledger_rows(database_path) == []

    second = complete_item(client, member_id, assignment_id, item_ids[1])
    assert second.status_code == 200
    assert second.json()["is_complete"] is True

    rows = ledger_rows(database_path)
    assert len(rows) == 1
    row = rows[0]
    assert row["family_member_id"] == member_id
    assert row["amount"] == 3
    assert row["transaction_type"] == "chore_award"
    assert row["source_type"] == "weekly_assignment"
    assert row["source_id"] == str(assignment_id)
    assert row["idempotency_key"] == (
        f"chore_award:weekly_assignment:{assignment_id}:2026-11-12"
    )
    assert "Kitchen" in row["description"]
    assert "2026-11-12" in row["description"]
    assert row["activity_date"] == "2026-11-12"
    assert row["created_at"].endswith("Z")
    assert row["actor_administrator_id"] is None

    retry = complete_item(client, member_id, assignment_id, item_ids[1])
    assert retry.status_code == 200
    unchecked = complete_item(
        client, member_id, assignment_id, item_ids[1], is_completed=False
    )
    rechecked = complete_item(client, member_id, assignment_id, item_ids[1])
    assert unchecked.status_code == rechecked.status_code == 200
    assert len(ledger_rows(database_path)) == 1

    summary = client.get(f"/family-members/{member_id}/tokens")
    assert summary.status_code == 200
    assert summary.json()["balance"] == 3
    assert summary.json()["tokens_earned_this_week"] == 3


def test_optional_items_do_not_block_and_all_optional_awards_only_on_write(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=2)
        mixed_id, mixed_items = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=2,
            items=(("Required step", True), ("Optional step", False)),
        )
        optional_id, optional_items = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=2,
            week_start="2026-11-16",
            week_end="2026-11-22",
            items=(("Optional one", False), ("Optional two", False)),
        )
        zero_id, _ = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=2,
            week_start="2026-11-23",
            week_end="2026-11-29",
            items=(),
        )

    completed = complete_item(client, member_id, mixed_id, mixed_items[0])
    assert completed.status_code == 200
    assert completed.json()["is_complete"] is True
    assert len(ledger_rows(database_path)) == 1
    optional = complete_item(client, member_id, mixed_id, mixed_items[1])
    assert optional.status_code == 200
    assert len(ledger_rows(database_path)) == 1

    read = client.get(
        f"/family-members/{member_id}/assignments/{optional_id}/completion",
        params={"completion_date": "2026-11-16"},
    )
    assert read.status_code == 200
    assert read.json()["is_complete"] is True
    assert len(ledger_rows(database_path)) == 1

    first_optional = complete_item(
        client, member_id, optional_id, optional_items[0], "2026-11-16"
    )
    assert first_optional.json()["is_complete"] is True
    assert len(ledger_rows(database_path)) == 2
    second_optional = complete_item(
        client, member_id, optional_id, optional_items[1], "2026-11-16"
    )
    assert second_optional.status_code == 200
    assert len(ledger_rows(database_path)) == 2

    zero_read = client.get(
        f"/family-members/{member_id}/assignments/{zero_id}/completion",
        params={"completion_date": "2026-11-23"},
    )
    assert zero_read.status_code == 200
    assert zero_read.json()["is_complete"] is False
    assert len(ledger_rows(database_path)) == 2


def test_zero_and_null_snapshots_never_create_awards(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=0)
        zero_id, zero_items = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=0,
            week_start="2026-11-16",
            week_end="2026-11-22",
        )
        legacy_id, legacy_items = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=None,
            week_start="2026-11-23",
            week_end="2026-11-29",
        )

    assert len(ledger_rows(database_path)) == 0
    zero = complete_item(client, member_id, zero_id, zero_items[0], "2026-11-16")
    legacy = complete_item(client, member_id, legacy_id, legacy_items[0], "2026-11-23")
    assert zero.status_code == legacy.status_code == 200
    assert zero.json()["is_complete"] is True
    assert legacy.json()["is_complete"] is True
    assert ledger_rows(database_path) == []


def test_two_days_award_separately_with_exact_per_day_keys(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=2)
        assignment_id, item_ids = create_assignment(
            connection, member_id, chore_id, token_value=2
        )

    assert (
        complete_item(
            client, member_id, assignment_id, item_ids[0], "2026-11-10"
        ).status_code
        == 200
    )
    assert (
        complete_item(
            client, member_id, assignment_id, item_ids[0], "2026-11-11"
        ).status_code
        == 200
    )
    assert (
        complete_item(
            client, member_id, assignment_id, item_ids[0], "2026-11-10"
        ).status_code
        == 200
    )

    rows = ledger_rows(database_path)
    assert [row["idempotency_key"] for row in rows] == [
        f"chore_award:weekly_assignment:{assignment_id}:2026-11-10",
        f"chore_award:weekly_assignment:{assignment_id}:2026-11-11",
    ]
    assert [row["activity_date"] for row in rows] == ["2026-11-10", "2026-11-11"]
    assert [row["amount"] for row in rows] == [2, 2]


def test_concurrent_completion_requests_create_exactly_one_award(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=4)
        assignment_id, item_ids = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=4,
            items=(("Step one", True), ("Step two", True)),
        )

    def complete(item_id: int):
        return complete_item(client, member_id, assignment_id, item_id)

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(executor.map(complete, item_ids))

    assert [response.status_code for response in responses] == [200, 200]
    rows = ledger_rows(database_path)
    assert len(rows) == 1
    assert rows[0]["amount"] == 4
    assert rows[0]["idempotency_key"] == (
        f"chore_award:weekly_assignment:{assignment_id}:2026-11-12"
    )


def test_snapshot_value_survives_catalog_edits_and_reads_never_backfill(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=2, weight=2)
        assignment_id, item_ids = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=2,
            weight=2,
            items=(("Wipe counters", True),),
        )
        connection.execute(
            "UPDATE chores SET token_value = 9, weight = 7, name = 'Kitchen v2' "
            "WHERE id = ?",
            (chore_id,),
        )

    for path in (
        f"/family-members/{member_id}/current-assignment",
        f"/family-members/{member_id}/completion-history",
        f"/family-members/{member_id}/derived-stats",
    ):
        assert client.get(path).status_code == 200
    assert ledger_rows(database_path) == []

    generated = WeeklyAssignmentGenerationService(
        SQLiteWeeklyAssignmentPersistence(database_path),
        "America/Denver",
        today=lambda: date(2026, 11, 12),
    ).generate(date(2026, 11, 16), generated_on=date(2026, 11, 16))
    assert generated.created is True
    assert [item.chore_token_value for item in generated.assignments] == [9]
    assert ledger_rows(database_path) == []

    report = WeeklyReportService(
        SQLiteWeeklyReportPersistence(database_path), "America/Denver"
    ).generate(
        date(2026, 11, 9),
        generated_at=datetime(2026, 11, 16, 3, tzinfo=ZoneInfo("America/Denver")),
    )
    assert report.summary.completed_days == 0
    assert ledger_rows(database_path) == []

    completed = complete_item(client, member_id, assignment_id, item_ids[0])
    assert completed.status_code == 200
    assert [row["amount"] for row in ledger_rows(database_path)] == [2]


def test_claim_award_once_and_uncheck_recheck_is_idempotent(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    set_clock(monkeypatch, CLAIM_NOW)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=4)
        legacy_id = connection.execute(
            """INSERT INTO daily_chore_claims (
                   family_member_id, chore_id, claim_date, week_start,
                   week_end, chore_name_snapshot, chore_description_snapshot,
                   chore_weight_snapshot, chore_token_value_snapshot,
                   claimed_at
               )
               VALUES (?, ?, '2026-11-24', ?, ?, 'Kitchen', 'Clean', 1,
                       NULL, '2026-11-24T10:00:00Z')""",
            (
                member_id,
                chore_id,
                CLAIM_WEEK_START,
                CLAIM_WEEK_END,
            ),
        ).lastrowid

    claim = client.post(
        f"/family-members/{member_id}/claimed-chores",
        json={"chore_id": chore_id},
    )
    assert claim.status_code == 201
    claim_payload = claim.json()
    assert claim_payload["chore_token_value"] == 4
    claim_id = claim_payload["id"]

    done = client.put(
        f"/family-members/{member_id}/claimed-chores/{claim_id}/completion",
        json={"is_completed": True},
    )
    assert done.status_code == 200
    rows = ledger_rows(database_path)
    assert len(rows) == 1
    assert rows[0]["family_member_id"] == member_id
    assert rows[0]["amount"] == 4
    assert rows[0]["transaction_type"] == "chore_award"
    assert rows[0]["source_type"] == "daily_chore_claim"
    assert rows[0]["source_id"] == str(claim_id)
    assert rows[0]["idempotency_key"] == (
        f"chore_award:daily_chore_claim:{claim_id}:2026-11-25"
    )
    assert rows[0]["activity_date"] == "2026-11-25"

    repeat = client.put(
        f"/family-members/{member_id}/claimed-chores/{claim_id}/completion",
        json={"is_completed": True},
    )
    undone = client.put(
        f"/family-members/{member_id}/claimed-chores/{claim_id}/completion",
        json={"is_completed": False},
    )
    rechecked = client.put(
        f"/family-members/{member_id}/claimed-chores/{claim_id}/completion",
        json={"is_completed": True},
    )
    assert repeat.status_code == undone.status_code == rechecked.status_code == 200
    assert len(ledger_rows(database_path)) == 1

    legacy_done = client.put(
        f"/family-members/{member_id}/claimed-chores/{legacy_id}/completion",
        json={"is_completed": True},
    )
    assert legacy_done.status_code == 409  # stale claim on a prior day
    set_clock(
        monkeypatch, datetime(2026, 11, 24, 12, tzinfo=ZoneInfo("America/Denver"))
    )
    legacy_today = client.put(
        f"/family-members/{member_id}/claimed-chores/{legacy_id}/completion",
        json={"is_completed": True},
    )
    assert legacy_today.status_code == 200
    assert len(ledger_rows(database_path)) == 1


def test_takeover_pays_claimant_and_no_original_child_award(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    set_clock(
        monkeypatch, datetime(2026, 11, 25, 21, tzinfo=ZoneInfo("America/Denver"))
    )
    with connect(database_path) as connection:
        alex = seed_member(connection, "Alex")
        zoe = seed_member(connection, "Zoe")
        chore_id, owner_item = seed_chore(connection, "Yard", token_value=3)
        owner_assignment, _ = create_assignment(
            connection,
            zoe,
            chore_id,
            token_value=2,
            week_start=CLAIM_WEEK_START,
            week_end=CLAIM_WEEK_END,
            items=(("Rake leaves", True),),
        )

    claim = client.post(
        f"/family-members/{alex}/claimed-chores",
        json={"chore_id": chore_id},
    )
    assert claim.status_code == 201
    claim_payload = claim.json()
    assert claim_payload["chore_token_value"] == 3
    claim_id = claim_payload["id"]

    done = client.put(
        f"/family-members/{alex}/claimed-chores/{claim_id}/completion",
        json={"is_completed": True},
    )
    assert done.status_code == 200
    rows = ledger_rows(database_path)
    assert len(rows) == 1
    assert rows[0]["family_member_id"] == alex
    assert rows[0]["amount"] == 3
    assert rows[0]["source_type"] == "daily_chore_claim"
    assert rows[0]["activity_date"] == "2026-11-25"

    blocked = client.put(
        f"/family-members/{zoe}/assignments/{owner_assignment}/"
        f"checklist-items/{owner_item}/completion",
        json={"completion_date": "2026-11-25", "is_completed": True},
    )
    assert blocked.status_code == 409
    assert blocked.json()["detail"] == "This chore was claimed by another child today"
    assert len(ledger_rows(database_path)) == 1
    zoe_summary = client.get(f"/family-members/{zoe}/tokens").json()
    alex_summary = client.get(f"/family-members/{alex}/tokens").json()
    assert zoe_summary["balance"] == 0
    assert alex_summary["balance"] == 3
    assert alex_summary["tokens_earned_this_week"] == 3


def test_household_local_activity_date_versus_utc_created_at_boundary(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    boundary_utc = datetime(2026, 11, 11, 3, 0, tzinfo=ZoneInfo("UTC"))
    set_clock(monkeypatch, boundary_utc)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=6)
        assignment_id, item_ids = create_assignment(
            connection, member_id, chore_id, token_value=6
        )

    response = complete_item(
        client, member_id, assignment_id, item_ids[0], "2026-11-10"
    )
    assert response.status_code == 200
    rows = ledger_rows(database_path)
    assert len(rows) == 1
    assert rows[0]["activity_date"] == "2026-11-10"
    assert rows[0]["created_at"] == "2026-11-11T03:00:00.000Z"

    summary = client.get(f"/family-members/{member_id}/tokens").json()
    assert summary["week_start"] == "2026-11-09"
    assert summary["week_end"] == "2026-11-15"
    assert summary["tokens_earned_this_week"] == 6


def test_award_failure_rolls_back_completion_and_balance_backstop_remains(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=2)
        assignment_id, item_ids = create_assignment(
            connection, member_id, chore_id, token_value=2
        )
        connection.execute(
            """CREATE TRIGGER fail_token_award
               BEFORE INSERT ON token_transactions
               BEGIN
                   SELECT RAISE(ABORT, 'injected award failure');
               END"""
        )

    service = ChildViewsService(SQLiteChildViewsPersistence(database_path))
    with pytest.raises(sqlite3.IntegrityError, match="injected award failure"):
        service.update_assignment_checklist_completion(
            member_id, assignment_id, item_ids[0], date(2026, 11, 12), True
        )
    with connect(database_path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM daily_checklist_completions"
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute("SELECT COUNT(*) FROM token_transactions").fetchone()[0]
            == 0
        )
        connection.execute("DROP TRIGGER fail_token_award")

    completed = complete_item(client, member_id, assignment_id, item_ids[0])
    assert completed.status_code == 200
    assert len(ledger_rows(database_path)) == 1

    with connect(database_path) as connection:
        connection.execute(
            "INSERT INTO administrators (email) VALUES ('admin@example.test')"
        )
        with pytest.raises(sqlite3.IntegrityError, match="balance cannot be negative"):
            connection.execute(
                """INSERT INTO token_transactions (
                       family_member_id, amount, transaction_type, source_type,
                       source_id, idempotency_key, description, created_at,
                       activity_date, actor_administrator_id
                   )
                   VALUES (?, -3, 'admin_adjustment', NULL, NULL,
                           'overdraft', 'Too much', '2026-11-12T18:00:00Z',
                           '2026-11-12', 1)""",
                (member_id,),
            )


def test_tokens_do_not_change_xp_history_reports_or_rotation(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        member_id = seed_member(connection)
        chore_id, _ = seed_chore(connection, token_value=5, weight=2)
        assignment_id, item_ids = create_assignment(
            connection,
            member_id,
            chore_id,
            token_value=5,
            weight=2,
            items=(("Wipe counters", True),),
        )

    completed = complete_item(client, member_id, assignment_id, item_ids[0])
    assert completed.status_code == 200
    assert ledger_rows(database_path)[0]["amount"] == 5

    stats = client.get(f"/family-members/{member_id}/derived-stats").json()
    assert stats["lifetime"]["xp"] == 20
    assert stats["current_week"]["xp"] == 20
    assert stats["lifetime"]["completed_checklist_items"] == 1
    assert stats["current_week"]["complete_days"] == 1

    history = client.get(f"/family-members/{member_id}/completion-history").json()
    assert history["total"] == 7
    assert all(item["chore_weight"] == 2 for item in history["items"])
    assert all("token" not in item for item in history["items"])

    report = WeeklyReportService(
        SQLiteWeeklyReportPersistence(database_path), "America/Denver"
    ).generate(
        date(2026, 11, 9),
        generated_at=datetime(2026, 11, 16, 3, tzinfo=ZoneInfo("America/Denver")),
    )
    assert report.summary.completed_days == 1
    assert report.summary.incomplete_days == 6

    generated = WeeklyAssignmentGenerationService(
        SQLiteWeeklyAssignmentPersistence(database_path),
        "America/Denver",
        today=lambda: date(2026, 11, 12),
    ).generate(date(2026, 11, 16), generated_on=date(2026, 11, 16))
    assert generated.created is True
    assignment = next(
        item for item in generated.assignments if item.family_member_id == member_id
    )
    assert assignment.chore_weight == 2
    assert assignment.chore_token_value == 5
    assert len(ledger_rows(database_path)) == 1
