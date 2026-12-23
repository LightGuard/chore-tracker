"""Add the persistent family token economy.

Revision ID: 0015_token_economy
Revises: 0014_chore_classifications
"""

from __future__ import annotations

from alembic import op

revision = "0016_token_economy"
down_revision = "0015_age_eligibility"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Live catalog token values default to zero, meaning ordinary family
    # responsibility rather than a paid chore. Historical assignment and claim
    # snapshots stay NULL so pre-existing rows never become automatically
    # eligible for an award.
    op.execute(
        "ALTER TABLE chores ADD COLUMN token_value INTEGER NOT NULL DEFAULT 0 "
        "CHECK (typeof(token_value) = 'integer' AND token_value >= 0)"
    )
    op.execute(
        "ALTER TABLE weekly_assignments ADD COLUMN chore_token_value_snapshot "
        "INTEGER NULL CHECK (chore_token_value_snapshot IS NULL OR "
        "(typeof(chore_token_value_snapshot) = 'integer' "
        "AND chore_token_value_snapshot >= 0))"
    )
    op.execute(
        "ALTER TABLE daily_chore_claims ADD COLUMN chore_token_value_snapshot "
        "INTEGER NULL CHECK (chore_token_value_snapshot IS NULL OR "
        "(typeof(chore_token_value_snapshot) = 'integer' "
        "AND chore_token_value_snapshot >= 0))"
    )

    op.execute(
        """
        CREATE TABLE token_transactions (
            id INTEGER PRIMARY KEY,
            family_member_id INTEGER NOT NULL
                REFERENCES family_members(id) ON DELETE RESTRICT,
            amount INTEGER NOT NULL
                CHECK (typeof(amount) = 'integer' AND amount != 0),
            transaction_type TEXT NOT NULL
                CHECK (transaction_type IN (
                    'chore_award', 'reward_redemption',
                    'admin_adjustment', 'redemption_refund'
                )),
            source_type TEXT,
            source_id TEXT,
            idempotency_key TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL CHECK (length(trim(description)) > 0),
            created_at TEXT NOT NULL CHECK (
                created_at GLOB '????-??-??T??:??:??*Z'
            ),
            activity_date TEXT NOT NULL CHECK (date(activity_date) IS NOT NULL),
            actor_administrator_id INTEGER
                REFERENCES administrators(id) ON DELETE RESTRICT,
            CHECK (length(trim(idempotency_key)) > 0),
            CHECK (
                (source_type IS NULL AND source_id IS NULL)
                OR (source_type IS NOT NULL AND source_id IS NOT NULL
                    AND length(trim(source_id)) > 0)
            ),
            CHECK (
                source_type IS NULL
                OR source_type IN (
                    'weekly_assignment', 'daily_chore_claim',
                    'reward_redemption'
                )
            ),
            CHECK (
                (transaction_type = 'chore_award'
                    AND amount > 0
                    AND source_type IN (
                        'weekly_assignment', 'daily_chore_claim'
                    )
                    AND actor_administrator_id IS NULL)
                OR (transaction_type = 'reward_redemption'
                    AND amount < 0
                    AND source_type = 'reward_redemption')
                OR (transaction_type = 'redemption_refund'
                    AND amount > 0
                    AND source_type = 'reward_redemption')
                OR (transaction_type = 'admin_adjustment'
                    AND amount != 0
                    AND actor_administrator_id IS NOT NULL
                    AND source_type IS NULL)
            )
        )
        """
    )
    op.execute(
        "CREATE INDEX ix_token_transactions_member_created "
        "ON token_transactions(family_member_id, created_at, id)"
    )
    op.execute(
        "CREATE INDEX ix_token_transactions_member_activity "
        "ON token_transactions(family_member_id, activity_date, transaction_type)"
    )
    op.execute(
        "CREATE INDEX ix_token_transactions_source "
        "ON token_transactions(source_type, source_id)"
    )
    op.execute(
        """
        CREATE TRIGGER trg_token_transactions_immutable_update
        BEFORE UPDATE ON token_transactions
        BEGIN
            SELECT RAISE(ABORT, 'token transactions are immutable');
        END
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_token_transactions_immutable_delete
        BEFORE DELETE ON token_transactions
        BEGIN
            SELECT RAISE(ABORT, 'token transactions cannot be deleted');
        END
        """
    )
    # Backstop for the derived balance: adapters check affordability first so
    # callers get a useful domain error, while the trigger guarantees no ledger
    # write can push a child below zero.
    op.execute(
        """
        CREATE TRIGGER trg_token_transactions_nonnegative_balance
        BEFORE INSERT ON token_transactions
        WHEN (
            SELECT COALESCE(SUM(amount), 0) FROM token_transactions
            WHERE family_member_id = NEW.family_member_id
        ) + NEW.amount < 0
        BEGIN
            SELECT RAISE(ABORT, 'token balance cannot be negative');
        END
        """
    )

    op.execute(
        """
        CREATE TABLE rewards (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL CHECK (length(trim(name)) > 0),
            description TEXT NOT NULL DEFAULT '',
            token_cost INTEGER NOT NULL
                CHECK (typeof(token_cost) = 'integer' AND token_cost > 0),
            is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
            sort_order INTEGER NOT NULL DEFAULT 0
                CHECK (typeof(sort_order) = 'integer' AND sort_order >= 0),
            created_at TEXT NOT NULL DEFAULT (
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ),
            updated_at TEXT NOT NULL DEFAULT (
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
        )
        """
    )
    op.execute(
        "CREATE INDEX ix_rewards_active_order ON rewards(is_active, sort_order, id)"
    )

    op.execute(
        """
        CREATE TABLE reward_redemptions (
            id INTEGER PRIMARY KEY,
            family_member_id INTEGER NOT NULL
                REFERENCES family_members(id) ON DELETE RESTRICT,
            reward_id INTEGER NOT NULL
                REFERENCES rewards(id) ON DELETE RESTRICT,
            reward_name_snapshot TEXT NOT NULL
                CHECK (length(trim(reward_name_snapshot)) > 0),
            reward_description_snapshot TEXT NOT NULL DEFAULT '',
            token_cost_snapshot INTEGER NOT NULL
                CHECK (typeof(token_cost_snapshot) = 'integer'
                       AND token_cost_snapshot > 0),
            status TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN (
                    'pending', 'approved', 'fulfilled',
                    'rejected', 'cancelled', 'refunded'
                )),
            requested_at TEXT NOT NULL CHECK (
                requested_at GLOB '????-??-??T??:??:??*Z'
            ),
            updated_at TEXT NOT NULL CHECK (
                updated_at GLOB '????-??-??T??:??:??*Z'
            ),
            approved_at TEXT,
            rejected_at TEXT,
            fulfilled_at TEXT,
            cancelled_at TEXT,
            refunded_at TEXT,
            decision_reason TEXT,
            decision_administrator_id INTEGER
                REFERENCES administrators(id) ON DELETE RESTRICT,
            CHECK (
                (status = 'pending'
                    AND approved_at IS NULL AND rejected_at IS NULL
                    AND fulfilled_at IS NULL AND cancelled_at IS NULL
                    AND refunded_at IS NULL)
                OR (status = 'approved'
                    AND approved_at IS NOT NULL AND rejected_at IS NULL
                    AND fulfilled_at IS NULL AND cancelled_at IS NULL
                    AND refunded_at IS NULL)
                OR (status = 'fulfilled'
                    AND approved_at IS NOT NULL AND rejected_at IS NULL
                    AND fulfilled_at IS NOT NULL AND cancelled_at IS NULL
                    AND refunded_at IS NULL)
                OR (status = 'rejected'
                    AND approved_at IS NULL AND rejected_at IS NOT NULL
                    AND fulfilled_at IS NULL AND cancelled_at IS NULL
                    AND refunded_at IS NULL
                    AND length(trim(COALESCE(decision_reason, ''))) > 0)
                OR (status = 'cancelled'
                    AND approved_at IS NOT NULL AND rejected_at IS NULL
                    AND fulfilled_at IS NULL AND cancelled_at IS NOT NULL
                    AND refunded_at IS NULL)
                OR (status = 'refunded'
                    AND approved_at IS NOT NULL AND rejected_at IS NULL
                    AND fulfilled_at IS NOT NULL AND cancelled_at IS NULL
                    AND refunded_at IS NOT NULL)
            )
        )
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_reward_redemptions_immutable_request_update
        BEFORE UPDATE ON reward_redemptions
        WHEN NEW.id IS NOT OLD.id
          OR NEW.family_member_id IS NOT OLD.family_member_id
          OR NEW.reward_id IS NOT OLD.reward_id
          OR NEW.reward_name_snapshot IS NOT OLD.reward_name_snapshot
          OR NEW.reward_description_snapshot IS NOT OLD.reward_description_snapshot
          OR NEW.token_cost_snapshot IS NOT OLD.token_cost_snapshot
          OR NEW.requested_at IS NOT OLD.requested_at
        BEGIN
            SELECT RAISE(ABORT, 'reward redemption request details are immutable');
        END
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_reward_redemptions_immutable_delete
        BEFORE DELETE ON reward_redemptions
        BEGIN
            SELECT RAISE(ABORT, 'reward redemptions cannot be deleted');
        END
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX ux_reward_redemptions_pending "
        "ON reward_redemptions(family_member_id, reward_id) "
        "WHERE status = 'pending'"
    )
    op.execute(
        "CREATE INDEX ix_reward_redemptions_member_requested "
        "ON reward_redemptions(family_member_id, requested_at DESC, id DESC)"
    )
    op.execute(
        "CREATE INDEX ix_reward_redemptions_status_requested "
        "ON reward_redemptions(status, requested_at DESC, id DESC)"
    )
    op.execute(
        "CREATE INDEX ix_reward_redemptions_reward ON reward_redemptions(reward_id)"
    )

    op.execute(
        """
        CREATE TABLE reward_redemption_events (
            id INTEGER PRIMARY KEY,
            reward_redemption_id INTEGER NOT NULL
                REFERENCES reward_redemptions(id) ON DELETE RESTRICT,
            from_status TEXT CHECK (
                from_status IS NULL OR from_status IN (
                    'pending', 'approved', 'fulfilled',
                    'rejected', 'cancelled', 'refunded'
                )
            ),
            to_status TEXT NOT NULL CHECK (to_status IN (
                'pending', 'approved', 'fulfilled',
                'rejected', 'cancelled', 'refunded'
            )),
            administrator_id INTEGER
                REFERENCES administrators(id) ON DELETE RESTRICT,
            reason TEXT,
            created_at TEXT NOT NULL CHECK (
                created_at GLOB '????-??-??T??:??:??*Z'
            ),
            CHECK (from_status IS NULL OR from_status != to_status),
            CHECK (
                (from_status IS NULL AND to_status = 'pending'
                    AND administrator_id IS NULL)
                OR (from_status IS NOT NULL AND administrator_id IS NOT NULL)
            ),
            UNIQUE (reward_redemption_id, to_status)
        )
        """
    )
    op.execute(
        "CREATE INDEX ix_reward_redemption_events_redemption "
        "ON reward_redemption_events(reward_redemption_id, created_at, id)"
    )
    op.execute(
        """
        CREATE TRIGGER trg_reward_redemption_events_immutable_update
        BEFORE UPDATE ON reward_redemption_events
        BEGIN
            SELECT RAISE(ABORT, 'reward redemption events are immutable');
        END
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_reward_redemption_events_immutable_delete
        BEFORE DELETE ON reward_redemption_events
        BEGIN
            SELECT RAISE(ABORT, 'reward redemption events cannot be deleted');
        END
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER trg_reward_redemption_events_immutable_delete")
    op.execute("DROP TRIGGER trg_reward_redemption_events_immutable_update")
    op.execute("DROP INDEX ix_reward_redemption_events_redemption")
    op.execute("DROP TABLE reward_redemption_events")
    op.execute("DROP INDEX ix_reward_redemptions_reward")
    op.execute("DROP INDEX ix_reward_redemptions_status_requested")
    op.execute("DROP INDEX ix_reward_redemptions_member_requested")
    op.execute("DROP INDEX ux_reward_redemptions_pending")
    op.execute("DROP TRIGGER trg_reward_redemptions_immutable_delete")
    op.execute("DROP TRIGGER trg_reward_redemptions_immutable_request_update")
    op.execute("DROP TABLE reward_redemptions")
    op.execute("DROP INDEX ix_rewards_active_order")
    op.execute("DROP TABLE rewards")
    op.execute("DROP TRIGGER trg_token_transactions_nonnegative_balance")
    op.execute("DROP TRIGGER trg_token_transactions_immutable_delete")
    op.execute("DROP TRIGGER trg_token_transactions_immutable_update")
    op.execute("DROP INDEX ix_token_transactions_source")
    op.execute("DROP INDEX ix_token_transactions_member_activity")
    op.execute("DROP INDEX ix_token_transactions_member_created")
    op.execute("DROP TABLE token_transactions")
    op.execute("ALTER TABLE daily_chore_claims DROP COLUMN chore_token_value_snapshot")
    op.execute("ALTER TABLE weekly_assignments DROP COLUMN chore_token_value_snapshot")
    op.execute("ALTER TABLE chores DROP COLUMN token_value")
