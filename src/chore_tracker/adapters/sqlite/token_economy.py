"""SQLite persistence for the persistent family token economy."""

from __future__ import annotations

import sqlite3
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from chore_tracker.adapters.sqlite import transaction
from chore_tracker.application.services.token_economy import (
    FamilyMemberBalance,
    RedemptionEvent,
    RedemptionStatus,
    RedemptionTransition,
    Reward,
    RewardRedemption,
    RewardRedemptionPage,
    TokenAdjustmentResult,
    TokenSummary,
    TokenTransactionPage,
    TokenTransactionRecord,
    TokenTransactionType,
)


def _format_timestamp(value: datetime) -> str:
    return (
        value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    )


def _parse_timestamp(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _transaction_from_row(row: sqlite3.Row) -> TokenTransactionRecord:
    return TokenTransactionRecord(
        id=row["id"],
        family_member_id=row["family_member_id"],
        amount=row["amount"],
        transaction_type=TokenTransactionType(row["transaction_type"]),
        description=row["description"],
        activity_date=date.fromisoformat(row["activity_date"]),
        created_at=_parse_timestamp(row["created_at"]),
        source_type=row["source_type"],
        source_id=row["source_id"],
        actor_administrator_id=row["actor_administrator_id"],
        actor_administrator_email=row["actor_administrator_email"],
        balance_after=row["balance_after"],
    )


def _reward_from_row(row: sqlite3.Row) -> Reward:
    return Reward(
        id=row["id"],
        name=row["name"],
        description=row["description"],
        token_cost=row["token_cost"],
        is_active=bool(row["is_active"]),
        sort_order=row["sort_order"],
    )


def _event_from_row(row: sqlite3.Row) -> RedemptionEvent:
    return RedemptionEvent(
        id=row["id"],
        reward_redemption_id=row["reward_redemption_id"],
        from_status=(
            None if row["from_status"] is None else RedemptionStatus(row["from_status"])
        ),
        to_status=RedemptionStatus(row["to_status"]),
        administrator_id=row["administrator_id"],
        administrator_email=row["administrator_email"],
        reason=row["reason"],
        created_at=_parse_timestamp(row["created_at"]),
    )


def insert_chore_award(
    connection: sqlite3.Connection,
    *,
    family_member_id: int,
    chore_token_value_snapshot: int | None,
    source_type: str,
    source_id: int,
    chore_name: str,
    completion_date: date,
    created_at: datetime,
) -> bool:
    """Insert one idempotent chore award using an existing write connection.

    Zero and NULL snapshots never create a row, and repeating the same source
    day conflicts on the deterministic idempotency key without creating a
    second award.
    """
    if chore_token_value_snapshot is None or chore_token_value_snapshot <= 0:
        return False
    key = f"chore_award:{source_type}:{source_id}:{completion_date.isoformat()}"
    cursor = connection.execute(
        """INSERT INTO token_transactions
           (family_member_id, amount, transaction_type, source_type, source_id,
            idempotency_key, description, created_at, activity_date,
            actor_administrator_id)
           VALUES (?, ?, 'chore_award', ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (idempotency_key) DO NOTHING""",
        (
            family_member_id,
            chore_token_value_snapshot,
            source_type,
            str(source_id),
            key,
            f"{chore_name} completed on {completion_date.isoformat()}",
            _format_timestamp(created_at),
            completion_date.isoformat(),
        ),
    )
    return cursor.rowcount == 1


class SQLiteTokenEconomyPersistence:
    """Own token ledger SQL, transactions, and atomic revalidation."""

    def __init__(self, database_path: str | Path) -> None:
        self._database_path = database_path

    @staticmethod
    def _member_status(connection: sqlite3.Connection, family_member_id: int):
        row = connection.execute(
            "SELECT is_active FROM family_members WHERE id = ?",
            (family_member_id,),
        ).fetchone()
        if row is None:
            return None
        return "active" if row["is_active"] else "inactive"

    def member_status(self, family_member_id: int) -> str | None:
        with transaction(self._database_path) as connection:
            return self._member_status(connection, family_member_id)

    @staticmethod
    def _balance(connection: sqlite3.Connection, family_member_id: int) -> int:
        return connection.execute(
            """SELECT COALESCE(SUM(amount), 0) FROM token_transactions
               WHERE family_member_id = ?""",
            (family_member_id,),
        ).fetchone()[0]

    @staticmethod
    def _transaction_ledger_cte() -> str:
        return """
            WITH ledger AS (
                SELECT tx.id, tx.family_member_id, tx.amount,
                       tx.transaction_type, tx.description,
                       tx.activity_date, tx.created_at,
                       tx.source_type, tx.source_id,
                       tx.actor_administrator_id,
                       SUM(tx.amount) OVER (
                         PARTITION BY tx.family_member_id
                         ORDER BY tx.created_at, tx.id
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                       ) AS balance_after
                FROM token_transactions AS tx
            )
        """

    def token_summary(
        self, family_member_id: int, week_start: date, week_end: date
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            member = connection.execute(
                "SELECT id, display_name, is_active FROM family_members WHERE id = ?",
                (family_member_id,),
            ).fetchone()
            if member is None:
                return None
            if not member["is_active"]:
                return {"inactive": True}
            balance = self._balance(connection, family_member_id)
            earned = connection.execute(
                """SELECT COALESCE(SUM(amount), 0) FROM token_transactions
                   WHERE family_member_id = ?
                     AND transaction_type = 'chore_award'
                     AND amount > 0
                     AND activity_date BETWEEN ? AND ?""",
                (
                    family_member_id,
                    week_start.isoformat(),
                    week_end.isoformat(),
                ),
            ).fetchone()[0]
            return {
                "summary": TokenSummary(
                    family_member_id=member["id"],
                    display_name=member["display_name"],
                    balance=balance,
                    tokens_earned_this_week=earned,
                    week_start=week_start,
                    week_end=week_end,
                )
            }

    def child_transactions(
        self, family_member_id: int, limit: int, offset: int
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            status = self._member_status(connection, family_member_id)
            if status is None:
                return None
            if status == "inactive":
                return {"inactive": True}
            total = connection.execute(
                """SELECT COUNT(*) FROM token_transactions
                   WHERE family_member_id = ?""",
                (family_member_id,),
            ).fetchone()[0]
            rows = connection.execute(
                f"""{self._transaction_ledger_cte()}
                SELECT ledger.id, ledger.family_member_id, ledger.amount,
                       ledger.transaction_type, ledger.description,
                       ledger.activity_date, ledger.created_at,
                       ledger.source_type, ledger.source_id,
                       ledger.actor_administrator_id,
                       administrator.email AS actor_administrator_email,
                       ledger.balance_after
                FROM ledger
                LEFT JOIN administrators AS administrator
                  ON administrator.id = ledger.actor_administrator_id
                WHERE ledger.family_member_id = ?
                ORDER BY ledger.created_at DESC, ledger.id DESC
                LIMIT ? OFFSET ?""",
                (family_member_id, limit, offset),
            ).fetchall()
            return {
                "page": TokenTransactionPage(
                    items=tuple(_transaction_from_row(row) for row in rows),
                    total=total,
                    limit=limit,
                    offset=offset,
                )
            }

    def active_rewards(self) -> tuple[Reward, ...]:
        with transaction(self._database_path) as connection:
            rows = connection.execute(
                """SELECT id, name, description, token_cost, is_active, sort_order
                   FROM rewards WHERE is_active = 1
                   ORDER BY sort_order, id"""
            ).fetchall()
            return tuple(_reward_from_row(row) for row in rows)

    def list_rewards(self) -> tuple[Reward, ...]:
        with transaction(self._database_path) as connection:
            rows = connection.execute(
                """SELECT id, name, description, token_cost, is_active, sort_order
                   FROM rewards ORDER BY sort_order, id"""
            ).fetchall()
            return tuple(_reward_from_row(row) for row in rows)

    def create_reward(
        self, name: str, description: str, token_cost: int, is_active: bool
    ) -> Reward:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            sort_order = connection.execute(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM rewards"
            ).fetchone()[0]
            reward_id = connection.execute(
                """INSERT INTO rewards
                   (name, description, token_cost, is_active, sort_order)
                   VALUES (?, ?, ?, ?, ?)""",
                (name, description, token_cost, int(is_active), sort_order),
            ).lastrowid
            if reward_id is None:
                raise RuntimeError("The reward insert did not return an ID")
            row = connection.execute(
                """SELECT id, name, description, token_cost, is_active, sort_order
                   FROM rewards WHERE id = ?""",
                (reward_id,),
            ).fetchone()
            return _reward_from_row(row)

    def update_reward(self, reward_id: int, changes: dict[str, Any]) -> Reward | None:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute(
                "SELECT id FROM rewards WHERE id = ?", (reward_id,)
            ).fetchone()
            if existing is None:
                return None
            assignments = ", ".join(f"{field} = ?" for field in changes)
            connection.execute(
                f"""UPDATE rewards SET {assignments},
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    WHERE id = ?""",
                (*changes.values(), reward_id),
            )
            row = connection.execute(
                """SELECT id, name, description, token_cost, is_active, sort_order
                   FROM rewards WHERE id = ?""",
                (reward_id,),
            ).fetchone()
            return _reward_from_row(row)

    def reorder_rewards(self, ordered_reward_ids: list[int]) -> dict[str, Any]:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = [
                row["id"]
                for row in connection.execute(
                    "SELECT id FROM rewards ORDER BY sort_order, id"
                ).fetchall()
            ]
            if set(existing) != set(ordered_reward_ids) or len(existing) != len(
                ordered_reward_ids
            ):
                return {"invalid_order": True}
            offset = max(existing, default=-1) + len(existing) + 1
            connection.execute(
                "UPDATE rewards SET sort_order = sort_order + ?", (offset,)
            )
            for position, reward_id in enumerate(ordered_reward_ids):
                connection.execute(
                    """UPDATE rewards SET sort_order = ?,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                       WHERE id = ?""",
                    (position, reward_id),
                )
            rows = connection.execute(
                """SELECT id, name, description, token_cost, is_active, sort_order
                   FROM rewards ORDER BY sort_order, id"""
            ).fetchall()
            return {"rewards": tuple(_reward_from_row(row) for row in rows)}

    def _load_redemption(
        self, connection: sqlite3.Connection, redemption_id: int
    ) -> RewardRedemption | None:
        row = connection.execute(
            """SELECT redemption.id, redemption.family_member_id,
                      member.display_name AS family_member_name,
                      redemption.reward_id,
                      redemption.reward_name_snapshot,
                      redemption.reward_description_snapshot,
                      redemption.token_cost_snapshot,
                      redemption.status, redemption.requested_at,
                      redemption.updated_at, redemption.approved_at,
                      redemption.rejected_at, redemption.fulfilled_at,
                      redemption.cancelled_at, redemption.refunded_at,
                      redemption.decision_reason,
                      redemption.decision_administrator_id
               FROM reward_redemptions AS redemption
               JOIN family_members AS member
                 ON member.id = redemption.family_member_id
               WHERE redemption.id = ?""",
            (redemption_id,),
        ).fetchone()
        if row is None:
            return None
        event_rows = connection.execute(
            """SELECT event.id, event.reward_redemption_id, event.from_status,
                      event.to_status, event.administrator_id,
                      administrator.email AS administrator_email,
                      event.reason, event.created_at
               FROM reward_redemption_events AS event
               LEFT JOIN administrators AS administrator
                 ON administrator.id = event.administrator_id
               WHERE event.reward_redemption_id = ?
               ORDER BY event.created_at, event.id""",
            (redemption_id,),
        ).fetchall()
        return RewardRedemption(
            id=row["id"],
            family_member_id=row["family_member_id"],
            family_member_name=row["family_member_name"],
            reward_id=row["reward_id"],
            reward_name=row["reward_name_snapshot"],
            reward_description=row["reward_description_snapshot"],
            token_cost=row["token_cost_snapshot"],
            status=RedemptionStatus(row["status"]),
            requested_at=_parse_timestamp(row["requested_at"]),
            updated_at=_parse_timestamp(row["updated_at"]),
            approved_at=(
                None
                if row["approved_at"] is None
                else _parse_timestamp(row["approved_at"])
            ),
            rejected_at=(
                None
                if row["rejected_at"] is None
                else _parse_timestamp(row["rejected_at"])
            ),
            fulfilled_at=(
                None
                if row["fulfilled_at"] is None
                else _parse_timestamp(row["fulfilled_at"])
            ),
            cancelled_at=(
                None
                if row["cancelled_at"] is None
                else _parse_timestamp(row["cancelled_at"])
            ),
            refunded_at=(
                None
                if row["refunded_at"] is None
                else _parse_timestamp(row["refunded_at"])
            ),
            decision_reason=row["decision_reason"],
            decision_administrator_id=row["decision_administrator_id"],
            events=tuple(_event_from_row(event) for event in event_rows),
        )

    def _redemption_page(
        self,
        connection: sqlite3.Connection,
        ids: list[int],
        total: int,
        limit: int,
        offset: int,
    ) -> RewardRedemptionPage:
        items = []
        for redemption_id in ids:
            record = self._load_redemption(connection, redemption_id)
            if record is not None:
                items.append(record)
        return RewardRedemptionPage(
            items=tuple(items),
            total=total,
            limit=limit,
            offset=offset,
        )

    def child_redemptions(
        self, family_member_id: int, limit: int, offset: int
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            status = self._member_status(connection, family_member_id)
            if status is None:
                return None
            if status == "inactive":
                return {"inactive": True}
            total = connection.execute(
                """SELECT COUNT(*) FROM reward_redemptions
                   WHERE family_member_id = ?""",
                (family_member_id,),
            ).fetchone()[0]
            ids = [
                row["id"]
                for row in connection.execute(
                    """SELECT id FROM reward_redemptions
                       WHERE family_member_id = ?
                       ORDER BY requested_at DESC, id DESC
                       LIMIT ? OFFSET ?""",
                    (family_member_id, limit, offset),
                ).fetchall()
            ]
            return {
                "page": self._redemption_page(connection, ids, total, limit, offset)
            }

    def admin_redemptions(
        self,
        family_member_id: int | None,
        status: RedemptionStatus | None,
        limit: int,
        offset: int,
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            if family_member_id is not None:
                exists = connection.execute(
                    "SELECT 1 FROM family_members WHERE id = ?",
                    (family_member_id,),
                ).fetchone()
                if exists is None:
                    return None
            filters = ["1 = 1"]
            parameters: list[Any] = []
            if family_member_id is not None:
                filters.append("family_member_id = ?")
                parameters.append(family_member_id)
            if status is not None:
                filters.append("status = ?")
                parameters.append(status.value)
            where = " AND ".join(filters)
            total = connection.execute(
                f"SELECT COUNT(*) FROM reward_redemptions WHERE {where}",
                parameters,
            ).fetchone()[0]
            ids = [
                row["id"]
                for row in connection.execute(
                    f"""SELECT id FROM reward_redemptions WHERE {where}
                        ORDER BY requested_at DESC, id DESC
                        LIMIT ? OFFSET ?""",
                    (*parameters, limit, offset),
                ).fetchall()
            ]
            return {
                "page": self._redemption_page(connection, ids, total, limit, offset)
            }

    def create_redemption(
        self, family_member_id: int, reward_id: int, requested_at: datetime
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            status = self._member_status(connection, family_member_id)
            if status is None:
                return None
            if status == "inactive":
                return {"inactive": True}
            reward = connection.execute(
                """SELECT id, name, description, token_cost, is_active
                   FROM rewards WHERE id = ?""",
                (reward_id,),
            ).fetchone()
            if reward is None:
                return {"reward_missing": True}
            if not reward["is_active"]:
                return {"reward_inactive": True}
            pending = connection.execute(
                """SELECT 1 FROM reward_redemptions
                   WHERE family_member_id = ? AND reward_id = ?
                     AND status = 'pending'""",
                (family_member_id, reward_id),
            ).fetchone()
            if pending is not None:
                return {"duplicate_pending": True}
            balance = self._balance(connection, family_member_id)
            if balance < reward["token_cost"]:
                return {"insufficient": True}
            timestamp = _format_timestamp(requested_at)
            try:
                redemption_id = connection.execute(
                    """INSERT INTO reward_redemptions
                       (family_member_id, reward_id, reward_name_snapshot,
                        reward_description_snapshot, token_cost_snapshot,
                        status, requested_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)""",
                    (
                        family_member_id,
                        reward_id,
                        reward["name"],
                        reward["description"],
                        reward["token_cost"],
                        timestamp,
                        timestamp,
                    ),
                ).lastrowid
            except sqlite3.IntegrityError:
                raced = connection.execute(
                    """SELECT 1 FROM reward_redemptions
                       WHERE family_member_id = ? AND reward_id = ?
                         AND status = 'pending'""",
                    (family_member_id, reward_id),
                ).fetchone()
                if raced is not None:
                    return {"duplicate_pending": True}
                raise
            if redemption_id is None:
                raise RuntimeError("The reward redemption insert did not return an ID")
            connection.execute(
                """INSERT INTO reward_redemption_events
                   (reward_redemption_id, from_status, to_status,
                    administrator_id, reason, created_at)
                   VALUES (?, NULL, 'pending', NULL, NULL, ?)""",
                (redemption_id, timestamp),
            )
            redemption = self._load_redemption(connection, redemption_id)
            if redemption is None:
                raise RuntimeError("The reward redemption could not be read back")
            return {"redemption": redemption}

    def active_balances(self) -> tuple[FamilyMemberBalance, ...]:
        with transaction(self._database_path) as connection:
            rows = connection.execute(
                """SELECT member.id, member.display_name,
                          COALESCE(SUM(tx.amount), 0) AS balance
                   FROM family_members AS member
                   LEFT JOIN token_transactions AS tx
                     ON tx.family_member_id = member.id
                   WHERE member.is_active = 1
                   GROUP BY member.id, member.display_name
                   ORDER BY member.display_name COLLATE NOCASE, member.id"""
            ).fetchall()
            return tuple(
                FamilyMemberBalance(
                    family_member_id=row["id"],
                    display_name=row["display_name"],
                    balance=row["balance"],
                )
                for row in rows
            )

    def admin_transactions(
        self,
        family_member_id: int | None,
        start_date: date | None,
        end_date: date | None,
        transaction_type: TokenTransactionType | None,
        limit: int,
        offset: int,
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            if family_member_id is not None:
                exists = connection.execute(
                    "SELECT 1 FROM family_members WHERE id = ?",
                    (family_member_id,),
                ).fetchone()
                if exists is None:
                    return None
            filters = ["1 = 1"]
            ledger_filters = ["1 = 1"]
            parameters: list[Any] = []
            if family_member_id is not None:
                filters.append("tx.family_member_id = ?")
                ledger_filters.append("ledger.family_member_id = ?")
                parameters.append(family_member_id)
            if start_date is not None:
                filters.append("tx.activity_date >= ?")
                ledger_filters.append("ledger.activity_date >= ?")
                parameters.append(start_date.isoformat())
            if end_date is not None:
                filters.append("tx.activity_date <= ?")
                ledger_filters.append("ledger.activity_date <= ?")
                parameters.append(end_date.isoformat())
            if transaction_type is not None:
                filters.append("tx.transaction_type = ?")
                ledger_filters.append("ledger.transaction_type = ?")
                parameters.append(transaction_type.value)
            where = " AND ".join(filters)
            ledger_where = " AND ".join(ledger_filters)
            total = connection.execute(
                f"""SELECT COUNT(*) FROM token_transactions AS tx
                    WHERE {where}""",
                parameters,
            ).fetchone()[0]
            rows = connection.execute(
                f"""{self._transaction_ledger_cte()}
                SELECT ledger.id, ledger.family_member_id, ledger.amount,
                       ledger.transaction_type, ledger.description,
                       ledger.activity_date, ledger.created_at,
                       ledger.source_type, ledger.source_id,
                       ledger.actor_administrator_id,
                       administrator.email AS actor_administrator_email,
                       ledger.balance_after
                FROM ledger
                LEFT JOIN administrators AS administrator
                  ON administrator.id = ledger.actor_administrator_id
                WHERE {ledger_where}
                ORDER BY ledger.created_at DESC, ledger.id DESC
                LIMIT ? OFFSET ?""",
                (*parameters, limit, offset),
            ).fetchall()
            return {
                "page": TokenTransactionPage(
                    items=tuple(_transaction_from_row(row) for row in rows),
                    total=total,
                    limit=limit,
                    offset=offset,
                )
            }

    def apply_adjustment(
        self,
        family_member_id: int,
        amount: int,
        reason: str,
        administrator_id: int,
        activity_date: date,
        created_at: datetime,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            status = self._member_status(connection, family_member_id)
            if status is None:
                return None
            if status == "inactive":
                return {"inactive": True}
            previous = self._balance(connection, family_member_id)
            new_balance = previous + amount
            if new_balance < 0:
                return {"insufficient": True}
            administrator = connection.execute(
                "SELECT email FROM administrators WHERE id = ?",
                (administrator_id,),
            ).fetchone()
            if administrator is None:
                raise ValueError("Administrator was not found")
            timestamp = _format_timestamp(created_at)
            transaction_id = connection.execute(
                """INSERT INTO token_transactions
                   (family_member_id, amount, transaction_type, source_type,
                    source_id, idempotency_key, description, created_at,
                    activity_date, actor_administrator_id)
                   VALUES (?, ?, 'admin_adjustment', NULL, NULL, ?, ?, ?, ?, ?)""",
                (
                    family_member_id,
                    amount,
                    idempotency_key,
                    reason,
                    timestamp,
                    activity_date.isoformat(),
                    administrator_id,
                ),
            ).lastrowid
            if transaction_id is None:
                raise RuntimeError("The token adjustment insert did not return an ID")
            record = TokenTransactionRecord(
                id=transaction_id,
                family_member_id=family_member_id,
                amount=amount,
                transaction_type=TokenTransactionType.ADMIN_ADJUSTMENT,
                description=reason,
                activity_date=activity_date,
                created_at=_parse_timestamp(timestamp),
                source_type=None,
                source_id=None,
                actor_administrator_id=administrator_id,
                actor_administrator_email=administrator["email"],
                balance_after=new_balance,
            )
            return {
                "result": TokenAdjustmentResult(
                    transaction=record,
                    previous_balance=previous,
                    new_balance=new_balance,
                    reason=reason,
                )
            }

    def transition_redemption(
        self,
        redemption_id: int,
        transition: RedemptionTransition,
        administrator_id: int,
        reason: str | None,
        activity_date: date,
        created_at: datetime,
    ) -> dict[str, Any] | None:
        with transaction(self._database_path) as connection:
            connection.execute("BEGIN IMMEDIATE")
            current_row = connection.execute(
                """SELECT id, family_member_id, reward_name_snapshot,
                          token_cost_snapshot, status
                   FROM reward_redemptions WHERE id = ?""",
                (redemption_id,),
            ).fetchone()
            if current_row is None:
                return None
            current = RedemptionStatus(current_row["status"])
            expected_from, target = {
                RedemptionTransition.APPROVAL: (
                    RedemptionStatus.PENDING,
                    RedemptionStatus.APPROVED,
                ),
                RedemptionTransition.REJECTION: (
                    RedemptionStatus.PENDING,
                    RedemptionStatus.REJECTED,
                ),
                RedemptionTransition.FULFILLMENT: (
                    RedemptionStatus.APPROVED,
                    RedemptionStatus.FULFILLED,
                ),
                RedemptionTransition.CANCELLATION: (
                    RedemptionStatus.APPROVED,
                    RedemptionStatus.CANCELLED,
                ),
                RedemptionTransition.REFUND: (
                    RedemptionStatus.FULFILLED,
                    RedemptionStatus.REFUNDED,
                ),
            }[transition]
            if current is target:
                return {"redemption": self._load_redemption(connection, redemption_id)}
            if current is not expected_from:
                return {"stale": True}
            timestamp = _format_timestamp(created_at)
            if transition is RedemptionTransition.APPROVAL:
                if (
                    self._balance(connection, current_row["family_member_id"])
                    < (current_row["token_cost_snapshot"])
                ):
                    return {"insufficient": True}
                connection.execute(
                    """INSERT INTO token_transactions
                       (family_member_id, amount, transaction_type, source_type,
                        source_id, idempotency_key, description, created_at,
                        activity_date, actor_administrator_id)
                       VALUES (?, ?, 'reward_redemption',
                               'reward_redemption', ?, ?, ?, ?, ?, ?)
                       ON CONFLICT (idempotency_key) DO NOTHING""",
                    (
                        current_row["family_member_id"],
                        -current_row["token_cost_snapshot"],
                        str(redemption_id),
                        f"reward_redemption:{redemption_id}:charge",
                        f"Reward redeemed: {current_row['reward_name_snapshot']}",
                        timestamp,
                        activity_date.isoformat(),
                        administrator_id,
                    ),
                )
            elif transition in (
                RedemptionTransition.CANCELLATION,
                RedemptionTransition.REFUND,
            ):
                connection.execute(
                    """INSERT INTO token_transactions
                       (family_member_id, amount, transaction_type, source_type,
                        source_id, idempotency_key, description, created_at,
                        activity_date, actor_administrator_id)
                       VALUES (?, ?, 'redemption_refund',
                               'reward_redemption', ?, ?, ?, ?, ?, ?)
                       ON CONFLICT (idempotency_key) DO NOTHING""",
                    (
                        current_row["family_member_id"],
                        current_row["token_cost_snapshot"],
                        str(redemption_id),
                        f"reward_redemption:{redemption_id}:refund",
                        f"Reward refund: {current_row['reward_name_snapshot']}",
                        timestamp,
                        activity_date.isoformat(),
                        administrator_id,
                    ),
                )
            timestamp_columns = {
                RedemptionTransition.APPROVAL: ("approved_at", "approved"),
                RedemptionTransition.REJECTION: ("rejected_at", "rejected"),
                RedemptionTransition.FULFILLMENT: ("fulfilled_at", "fulfilled"),
                RedemptionTransition.CANCELLATION: ("cancelled_at", "cancelled"),
                RedemptionTransition.REFUND: ("refunded_at", "refunded"),
            }
            timestamp_column, _ = timestamp_columns[transition]
            connection.execute(
                f"""UPDATE reward_redemptions
                    SET status = ?, {timestamp_column} = ?, updated_at = ?,
                        decision_administrator_id = ?, decision_reason = ?
                    WHERE id = ?""",
                (
                    target.value,
                    timestamp,
                    timestamp,
                    administrator_id,
                    reason if transition is RedemptionTransition.REJECTION else None,
                    redemption_id,
                ),
            )
            connection.execute(
                """INSERT INTO reward_redemption_events
                   (reward_redemption_id, from_status, to_status,
                    administrator_id, reason, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT (reward_redemption_id, to_status) DO NOTHING""",
                (
                    redemption_id,
                    current.value,
                    target.value,
                    administrator_id,
                    reason,
                    timestamp,
                ),
            )
            redemption = self._load_redemption(connection, redemption_id)
            if redemption is None:
                raise RuntimeError("The reward redemption could not be read back")
            return {"redemption": redemption}
