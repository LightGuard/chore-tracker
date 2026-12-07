"""Add explicit chore classifications without classifying existing chores.

Revision ID: 0014_chore_classifications
Revises: 0013_claim_completions
"""

from __future__ import annotations

from alembic import op

revision = "0014_chore_classifications"
down_revision = "0013_claim_completions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The column is nullable on purpose. Existing chores keep no classification
    # until an administrator picks one, so no legacy chore is silently treated
    # as Primary and no historical row is rewritten. Adding the column without
    # a default leaves every existing row untouched.
    op.execute(
        "ALTER TABLE chores ADD COLUMN classification TEXT "
        "CHECK (classification IS NULL "
        "OR classification IN ('primary', 'secondary', 'tertiary'))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE chores DROP COLUMN classification")
