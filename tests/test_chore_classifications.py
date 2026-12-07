"""Integration tests for administrator chore classification management."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

import chore_tracker.api.routes.auth as auth
from chore_tracker.adapters.sqlite import connect
from chore_tracker.adapters.sqlite.family_chore_management import (
    SQLiteFamilyChoreManagementPersistence,
)
from chore_tracker.application.services.family_chore_management import (
    FamilyChoreManagementService,
    ManagementError,
)
from chore_tracker.main import app

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost:5173"
CLASSIFICATIONS = ("primary", "secondary", "tertiary")


def prepare_client(tmp_path, monkeypatch):
    database_path = tmp_path / "chore-classifications.db"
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
        app.state,
        "management_service_factory",
        lambda: FamilyChoreManagementService(
            SQLiteFamilyChoreManagementPersistence(database_path)
        ),
    )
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


def admin_headers():
    return {"Origin": ORIGIN}


def create_chore(client: TestClient, name: str, classification: str):
    return client.post(
        "/chores",
        json={"name": name, "classification": classification},
        headers=admin_headers(),
    )


def test_chores_are_created_with_each_classification(tmp_path, monkeypatch):
    client, _ = prepare_client(tmp_path, monkeypatch)

    for classification in CLASSIFICATIONS:
        response = create_chore(client, f"{classification} chore", classification)

        assert response.status_code == 201, classification
        assert response.json()["classification"] == classification


def test_classification_is_required_when_creating_a_chore(tmp_path, monkeypatch):
    client, _ = prepare_client(tmp_path, monkeypatch)

    response = client.post(
        "/chores", json={"name": "Unclassified"}, headers=admin_headers()
    )

    assert response.status_code == 422


def test_classification_is_persisted_and_returned_by_the_api(tmp_path, monkeypatch):
    client, database_path = prepare_client(tmp_path, monkeypatch)

    created = create_chore(client, "Kitchen", "secondary")
    chore_id = created.json()["id"]

    with connect(database_path) as connection:
        stored = connection.execute(
            "SELECT classification FROM chores WHERE id = ?", (chore_id,)
        ).fetchone()
    assert stored["classification"] == "secondary"

    listed = {
        chore["id"]: chore["classification"]
        for chore in client.get(
            "/chores",
            headers=admin_headers(),
        ).json()
    }
    assert listed[chore_id] == "secondary"

    fetched = client.get(f"/chores/{chore_id}", headers=admin_headers())
    assert fetched.status_code == 200
    assert fetched.json()["classification"] == "secondary"


def test_classification_can_be_changed_with_a_patch(tmp_path, monkeypatch):
    client, _ = prepare_client(tmp_path, monkeypatch)
    chore_id = create_chore(client, "Kitchen", "primary").json()["id"]

    for classification in CLASSIFICATIONS:
        response = client.patch(
            f"/chores/{chore_id}",
            json={"classification": classification},
            headers=admin_headers(),
        )

        assert response.status_code == 200, classification
        assert response.json()["classification"] == classification

    assert (
        client.get(f"/chores/{chore_id}", headers=admin_headers()).json()[
            "classification"
        ]
        == "tertiary"
    )


def test_invalid_classifications_are_rejected(tmp_path, monkeypatch):
    client, _ = prepare_client(tmp_path, monkeypatch)

    for invalid in ("Primary", "urgent", "", 1, None):
        response = create_chore(client, "Invalid classification", invalid)
        assert response.status_code == 422, invalid

    chore_id = create_chore(client, "Kitchen", "primary").json()["id"]
    for invalid in ("Primary", "urgent", ""):
        response = client.patch(
            f"/chores/{chore_id}",
            json={"classification": invalid},
            headers=admin_headers(),
        )
        assert response.status_code == 422, invalid

    assert (
        client.get(f"/chores/{chore_id}", headers=admin_headers()).json()[
            "classification"
        ]
        == "primary"
    )


def test_legacy_chores_without_a_classification_are_returned_as_null(
    tmp_path, monkeypatch
):
    client, database_path = prepare_client(tmp_path, monkeypatch)
    with connect(database_path) as connection:
        legacy_id = connection.execute(
            "INSERT INTO chores (name, description) VALUES ('Legacy', 'Old chore')"
        ).lastrowid

    listed = {
        chore["id"]: chore["classification"]
        for chore in client.get(
            "/chores",
            headers=admin_headers(),
        ).json()
    }
    assert listed[legacy_id] is None

    fetched = client.get(f"/chores/{legacy_id}", headers=admin_headers())
    assert fetched.status_code == 200
    assert fetched.json()["classification"] is None

    with connect(database_path) as connection:
        stored = connection.execute(
            "SELECT classification FROM chores WHERE id = ?", (legacy_id,)
        ).fetchone()
    assert stored["classification"] is None


def test_the_service_rejects_unknown_classifications_for_direct_callers(
    tmp_path, monkeypatch
):
    _, database_path = prepare_client(tmp_path, monkeypatch)
    service = FamilyChoreManagementService(
        SQLiteFamilyChoreManagementPersistence(database_path)
    )

    chore = service.create_chore("Kitchen", "", False, classification="primary")
    assert chore["classification"] == "primary"

    for invalid in ("Primary", "urgent", ""):
        try:
            service.create_chore("Invalid", "", False, classification=invalid)
        except ManagementError as error:
            assert error.code == "invalid_classification"
        else:
            raise AssertionError(
                f"classification {invalid!r} must be rejected by the service"
            )

    for invalid in ("Primary", "urgent", ""):
        try:
            service.update_chore(chore["id"], {"classification": invalid})
        except ManagementError as error:
            assert error.code == "invalid_classification"
        else:
            raise AssertionError(
                f"classification {invalid!r} must be rejected by the service"
            )

    assert service.get_chore(chore["id"])["classification"] == "primary"
