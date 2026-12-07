"""Chore classification policy shared by the application and API layers.

A chore is classified as exactly one of three tiers:

- ``Primary`` chores take part in the weekly assignment rotation and in
  one-day chore claims.
- ``Secondary`` and ``Tertiary`` chores are catalog-only. Administrators
  classify and manage them, but they are never scheduled or assigned.
- Chores created before classifications existed have no classification at all.
  They stay unclassified until an administrator classifies them explicitly, so
  a legacy chore never silently behaves like a Primary chore.
"""

from __future__ import annotations

from enum import StrEnum


class ChoreClassification(StrEnum):
    """The three chore tiers an administrator can assign to a chore."""

    PRIMARY = "primary"
    SECONDARY = "secondary"
    TERTIARY = "tertiary"


CLASSIFICATION_VALUES: tuple[str, ...] = tuple(
    classification.value for classification in ChoreClassification
)
"""The stored classification values, in administrator-facing order."""


def parse_classification(value: str | None) -> ChoreClassification | None:
    """Return the classification for a stored value.

    A missing value means the chore was never classified; it is not an implicit
    Primary classification.
    """
    if value is None:
        return None
    try:
        return ChoreClassification(value)
    except ValueError as error:
        raise ValueError(f"Unknown chore classification: {value!r}") from error
