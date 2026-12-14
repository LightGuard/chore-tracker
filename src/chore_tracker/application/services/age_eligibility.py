"""Age calculation and minimum-age eligibility for weekly generation."""

from __future__ import annotations

from datetime import date, datetime

MINIMUM_AGE_MIN = 0
MINIMUM_AGE_MAX = 120


def calculate_age(date_of_birth: date, on_date: date) -> int:
    """Return the completed years of age on ``on_date``.

    A birthday falling exactly on ``on_date`` counts as reached, so a child
    meets a minimum age on their birthday. Dates before birth yield a
    negative age rather than raising, which keeps eligibility checks total.
    """
    if isinstance(date_of_birth, datetime) or isinstance(on_date, datetime):
        raise TypeError("age dates must be dates, not datetimes")
    years = on_date.year - date_of_birth.year
    if (on_date.month, on_date.day) < (date_of_birth.month, date_of_birth.day):
        years -= 1
    return years


def is_age_eligible(
    date_of_birth: date | None,
    minimum_age: int | None,
    on_date: date,
) -> bool:
    """Return whether a child may be auto-assigned a chore on ``on_date``.

    A chore without a minimum age is eligible for every child, including a
    child with no recorded date of birth. Once a minimum age is set, a child
    needs a date of birth and must have reached that age on ``on_date``.
    """
    if minimum_age is None:
        return True
    if date_of_birth is None:
        return False
    return calculate_age(date_of_birth, on_date) >= minimum_age
