"""Tests for child age calculation and minimum-age generation eligibility."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

from chore_tracker.adapters.sqlite import connect
from chore_tracker.adapters.sqlite.family_chore_management import (
    SQLiteFamilyChoreManagementPersistence,
)
from chore_tracker.adapters.sqlite.weekly_assignments import (
    SQLiteWeeklyAssignmentPersistence,
)
from chore_tracker.application.services.age_eligibility import (
    calculate_age,
    is_age_eligible,
)
from chore_tracker.application.services.chore_classification import (
    ChoreClassification,
)
from chore_tracker.application.services.family_chore_management import (
    FamilyChoreManagementService,
    ManagementError,
)
from chore_tracker.application.services.weekly_assignment_generation import (
    WeeklyAssignmentGenerationService,
)
from chore_tracker.application.services.weekly_rotation import (
    RotationChore,
    RotationFamilyMember,
    plan_weekly_assignments,
)

ROOT = Path(__file__).resolve().parents[1]
FIRST_WEEK = date(2026, 11, 16)
GENERATION_DATE = date(2026, 11, 25)
TODAY = date(2026, 11, 25)


@pytest.mark.parametrize(
    ("date_of_birth", "on_date", "expected"),
    [
        (date(2018, 11, 25), date(2026, 11, 25), 8),
        (date(2018, 11, 26), date(2026, 11, 25), 7),
        (date(2018, 11, 24), date(2026, 11, 25), 8),
        (date(2020, 2, 29), date(2028, 2, 29), 8),
        (date(2020, 2, 29), date(2028, 2, 28), 7),
        (date(2020, 2, 29), date(2028, 3, 1), 8),
        (date(2026, 11, 25), date(2026, 11, 25), 0),
        (date(2030, 1, 1), date(2026, 11, 25), -4),
    ],
)
def test_calculate_age_handles_birthday_boundaries(date_of_birth, on_date, expected):
    assert calculate_age(date_of_birth, on_date) == expected


@pytest.mark.parametrize(
    ("date_of_birth", "minimum_age", "expected"),
    [
        (None, None, True),
        (date(2024, 1, 1), None, True),
        (None, 8, False),
        (date(2018, 11, 25), 8, True),
        (date(2018, 11, 26), 8, False),
        (date(2010, 1, 1), 8, True),
    ],
)
def test_is_age_eligible_combinations(date_of_birth, minimum_age, expected):
    assert is_age_eligible(date_of_birth, minimum_age, GENERATION_DATE) is expected


def _member(member_id, name, date_of_birth=None):
    return RotationFamilyMember(
        id=member_id, display_name=name, date_of_birth=date_of_birth
    )


def _chore(chore_id, name, minimum_age=None):
    return RotationChore(
        id=chore_id,
        name=name,
        classification=ChoreClassification.PRIMARY,
        minimum_age=minimum_age,
    )


def _pairs(members, chores, *, week_start=FIRST_WEEK, generation_date=GENERATION_DATE):
    plan = plan_weekly_assignments(
        members, chores, week_start, FIRST_WEEK, generation_date=generation_date
    )
    return [(item.family_member_id, item.chore_id) for item in plan]


def test_planner_never_assigns_below_minimum_age():
    members = [
        _member(1, "Alex", date(2012, 1, 1)),
        _member(2, "Zoe", date(2020, 1, 1)),
    ]
    chores = [_chore(1, "Bathroom", 12), _chore(2, "Kitchen")]

    assert _pairs(members, chores) == [(1, 1), (2, 2)]


def test_planner_leaves_chore_unassigned_when_no_child_is_old_enough():
    members = [_member(1, "Alex", date(2020, 1, 1))]
    chores = [_chore(1, "Bathroom", 12)]

    assert _pairs(members, chores) == []


def test_planner_keeps_legacy_rotation_when_no_minimum_ages_are_set():
    members = [_member(1, "Alex"), _member(2, "Zoe"), _member(3, "Sam")]
    chores = [_chore(1, "Bathroom"), _chore(2, "Kitchen"), _chore(3, "Yard")]

    assert _pairs(members, chores) == [(1, 1), (3, 2), (2, 3)]


def test_planner_treats_missing_date_of_birth_as_ineligible_only_when_minimum_set():
    members = [_member(1, "Alex", date(2010, 1, 1)), _member(2, "Zoe")]
    chores = [_chore(1, "Bathroom", 10), _chore(2, "Kitchen")]

    assert _pairs(members, chores) == [(1, 1), (2, 2)]


def test_planner_respects_one_chore_per_child_and_one_child_per_chore():
    members = [
        _member(1, "Alex", date(2012, 1, 1)),
        _member(2, "Sam", date(2012, 1, 1)),
        _member(3, "Zoe", date(2020, 1, 1)),
    ]
    chores = [_chore(1, "Bathroom", 12), _chore(2, "Kitchen", 12), _chore(3, "Yard")]

    result = _pairs(members, chores)

    assert len({member for member, _ in result}) == len(result)
    assert len({chore for _, chore in result}) == len(result)
    assert result == [(1, 1), (2, 2), (3, 3)]


def test_planner_never_duplicates_chore_when_children_outnumber_chores_with_ages():
    members = [
        _member(1, "Alex", date(2012, 1, 1)),
        _member(2, "Sam", date(2012, 1, 1)),
        _member(3, "Zoe", date(2012, 1, 1)),
    ]
    chores = [_chore(1, "Bathroom", 12), _chore(2, "Kitchen", 12)]

    result = _pairs(members, chores)

    assert result == [(1, 1), (2, 2)]
    assert len({chore for _, chore in result}) == len(result)


def test_planner_birthday_on_generation_date_meets_minimum_age():
    members = [_member(1, "Alex", date(2018, 11, 25))]
    chores = [_chore(1, "Bathroom", 8)]

    assert _pairs(members, chores) == [(1, 1)]
    assert _pairs(members, chores, generation_date=date(2026, 11, 24)) == []


def _database(tmp_path: Path) -> Path:
    database_path = tmp_path / "age-generation.db"
    config = Config(str(ROOT / "alembic.ini"))
    config.attributes["database_path"] = str(database_path)
    command.upgrade(config, "head")
    return database_path


def _seed_aged_catalog(database_path: Path) -> None:
    with connect(database_path) as connection:
        connection.executemany(
            "INSERT INTO family_members (display_name, is_active, date_of_birth) "
            "VALUES (?, 1, ?)",
            [("Alex", "2012-01-01"), ("Zoe", "2020-01-01")],
        )
        connection.executemany(
            """
            INSERT INTO chores (
                name, description, is_active, classification, minimum_age
            ) VALUES (?, ?, 1, 'primary', ?)
            """,
            [
                ("Bathroom", "Clean the bathroom", 12),
                ("Kitchen", "Clean the kitchen", None),
            ],
        )
        connection.executemany(
            "INSERT INTO chore_checklist_items (chore_id, label, position, is_active) "
            "VALUES (?, ?, 0, 1)",
            [(1, "Clean sink"), (2, "Sweep floor")],
        )


def _service(
    database_path: Path, *, today: date = TODAY
) -> WeeklyAssignmentGenerationService:
    return WeeklyAssignmentGenerationService(
        SQLiteWeeklyAssignmentPersistence(database_path),
        "America/Denver",
        today=lambda: today,
    )


def _generated_pairs(result):
    return [
        (assignment.family_member_name, assignment.chore_name)
        for assignment in result.assignments
    ]


def test_scheduled_generation_enforces_minimum_age(tmp_path):
    database_path = _database(tmp_path)
    _seed_aged_catalog(database_path)

    result = _service(database_path).generate(
        FIRST_WEEK, generated_on=FIRST_WEEK, generation_date=FIRST_WEEK
    )

    assert result.created is True
    assert _generated_pairs(result) == [("Alex", "Bathroom"), ("Zoe", "Kitchen")]


def test_manual_generation_uses_today_not_selected_week_for_age(tmp_path):
    database_path = _database(tmp_path)
    _seed_aged_catalog(database_path)
    service = _service(database_path, today=date(2026, 11, 24))

    # Zoe turns 7 on 2027-01-01 and Alex is 14 throughout; generating the
    # current week on 2026-11-24 must still keep Bathroom (min 12) with Alex.
    result = service.generate_selected_week(date(2026, 11, 24))

    assert _generated_pairs(result) == [("Alex", "Bathroom"), ("Zoe", "Kitchen")]


def test_generation_succeeds_when_no_child_meets_minimum_age(tmp_path):
    database_path = _database(tmp_path)
    _seed_aged_catalog(database_path)
    with connect(database_path) as connection:
        connection.execute("UPDATE chores SET minimum_age = 18 WHERE name = 'Bathroom'")
        connection.execute("UPDATE chores SET minimum_age = 18 WHERE name = 'Kitchen'")

    result = _service(database_path).generate(
        FIRST_WEEK, generated_on=FIRST_WEEK, generation_date=FIRST_WEEK
    )

    assert result.created is True
    assert result.assignments == ()
    with connect(database_path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM weekly_assignment_generations"
            ).fetchone()[0]
            == 1
        )


def test_catalog_age_changes_affect_only_later_weeks(tmp_path):
    database_path = _database(tmp_path)
    _seed_aged_catalog(database_path)
    service = _service(database_path)

    first = service.generate(FIRST_WEEK, generated_on=FIRST_WEEK)
    with connect(database_path) as connection:
        connection.execute(
            "UPDATE family_members SET date_of_birth = '2008-01-01' "
            "WHERE display_name = 'Zoe'"
        )

    repeated = service.generate(FIRST_WEEK, generated_on=date(2026, 12, 1))
    later = service.generate(
        FIRST_WEEK + timedelta(days=7),
        generated_on=FIRST_WEEK + timedelta(days=7),
    )

    assert repeated.created is False
    assert repeated.assignments == first.assignments
    assert _generated_pairs(first) == [("Alex", "Bathroom"), ("Zoe", "Kitchen")]
    assert _generated_pairs(later) == [("Alex", "Kitchen"), ("Zoe", "Bathroom")]


def test_management_rejects_invalid_date_of_birth_and_minimum_age(tmp_path):
    database_path = _database(tmp_path)
    service = FamilyChoreManagementService(
        SQLiteFamilyChoreManagementPersistence(database_path)
    )

    with pytest.raises(ManagementError) as invalid_dob:
        service.create_family_member("Alex", True, "not-a-date")
    assert invalid_dob.value.code == "invalid_date_of_birth"

    member = service.create_family_member("Zoe", True, "2020-01-01")
    updated = service.update_family_member(
        member["id"], {"date_of_birth": date(2019, 6, 15)}
    )
    assert updated["date_of_birth"] == "2019-06-15"

    with pytest.raises(ManagementError) as bad_minimum:
        service.create_chore(
            "Kitchen", "", False, 1, classification="primary", minimum_age=121
        )
    assert bad_minimum.value.code == "invalid_minimum_age"

    with pytest.raises(ManagementError) as bool_minimum:
        service.create_chore(
            "Kitchen", "", False, 1, classification="primary", minimum_age=True
        )
    assert bool_minimum.value.code == "invalid_minimum_age"


def test_management_round_trips_date_of_birth_and_clears_minimum_age(tmp_path):
    database_path = _database(tmp_path)
    service = FamilyChoreManagementService(
        SQLiteFamilyChoreManagementPersistence(database_path)
    )

    member = service.create_family_member("Alex", True, "2018-11-25")
    assert member["date_of_birth"] == "2018-11-25"

    updated = service.update_family_member(
        member["id"], {"date_of_birth": "2019-01-01"}
    )
    assert updated["date_of_birth"] == "2019-01-01"

    chore = service.create_chore(
        "Kitchen", "", False, 1, classification="primary", minimum_age=10
    )
    assert chore["minimum_age"] == 10

    cleared = service.update_chore(chore["id"], {"minimum_age": None})
    assert cleared["minimum_age"] is None

    changed = service.update_chore(chore["id"], {"minimum_age": 5})
    assert changed["minimum_age"] == 5

    with pytest.raises(ManagementError) as null_name:
        service.update_chore(chore["id"], {"name": None})
    assert null_name.value.code == "null_field"
