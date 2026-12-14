"""Add child dates of birth and chore minimum ages for eligibility.

Revision ID: 0015_age_eligibility
Revises: 0014_chore_classifications
"""

from __future__ import annotations

from alembic import op

revision = "0015_age_eligibility"
down_revision = "0014_chore_classifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Both columns are nullable on purpose. Existing children keep no date of
    # birth and existing chores keep no minimum age, so no catalog row is
    # rewritten and nothing becomes ineligible on upgrade: a chore without a
    # minimum age stays eligible for every active child, and a child without
    # a date of birth is only excluded from chores that set a minimum age.
    op.execute("ALTER TABLE family_members ADD COLUMN date_of_birth TEXT")
    op.execute(
        "ALTER TABLE chores ADD COLUMN minimum_age INTEGER "
        "CHECK (minimum_age IS NULL "
        "OR (typeof(minimum_age) = 'integer' AND minimum_age BETWEEN 0 AND 120))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE chores DROP COLUMN minimum_age")
    op.execute("ALTER TABLE family_members DROP COLUMN date_of_birth")
