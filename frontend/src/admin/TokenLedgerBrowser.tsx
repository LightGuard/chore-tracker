import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  isUnauthorized,
  listFamilyMembers,
  listTokenBalances,
  listTokenTransactions,
  type AdminTokenTransaction,
  type FamilyMember,
  type TokenBalance,
  type TokenTransactionType,
} from "./api";

type Props = {
  refreshKey: number;
  onSessionExpired: () => void;
};

const PAGE_SIZE = 25;
const LOAD_ERROR = "We couldn't load the token ledger. Try again.";

const TYPE_LABELS: Record<TokenTransactionType, string> = {
  chore_award: "Chore award",
  reward_redemption: "Reward redemption",
  admin_adjustment: "Admin adjustment",
  redemption_refund: "Refund",
};

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

export function TokenLedgerBrowser({ refreshKey, onSessionExpired }: Props) {
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [balances, setBalances] = useState<TokenBalance[]>([]);
  const [items, setItems] = useState<AdminTokenTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [childFilter, setChildFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [offset, setOffset] = useState(0);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [loadedBalances, loadedMembers, loadedPage] = await Promise.all([
          listTokenBalances(signal),
          listFamilyMembers(signal),
          listTokenTransactions({
            familyMemberId: childFilter ? Number(childFilter) : undefined,
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            transactionType:
              (typeFilter as TokenTransactionType) || undefined,
            limit: PAGE_SIZE,
            offset,
            signal,
          }),
        ]);
        setBalances(loadedBalances);
        setMembers(loadedMembers);
        setItems(loadedPage.items);
        setTotal(loadedPage.total);
        setError("");
      } catch (reason) {
        if (signal?.aborted) return;
        if (isUnauthorized(reason)) {
          onSessionExpired();
          return;
        }
        setError(errorMessage(reason, LOAD_ERROR));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [
      childFilter,
      endDate,
      onSessionExpired,
      offset,
      startDate,
      typeFilter,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey, reloadKey]);

  const memberNames = new Map(
    members.map((member) => [member.id, member.display_name]),
  );
  const pageNumber = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Card
      as="section"
      padding={5}
      borderRadius="large"
      className="admin-panel admin-ledger-panel"
      attributes={{
        "aria-labelledby": "admin-token-ledger-heading",
        id: "token-ledger",
      }}
    >
      <View gap={4}>
        <View gap={1}>
          <Text
            as="h2"
            variant="headline-2"
            attributes={{ id: "admin-token-ledger-heading" }}
          >
            Token balances &amp; ledger
          </Text>
          <Text color="neutral-faded">
            Balances are derived from the immutable ledger, never stored as a
            separate number. Activity dates use the household-local calendar;
            timestamps are UTC.
          </Text>
        </View>

        {error && (
          <Alert
            color="critical"
            title="Token ledger is unavailable"
            actionsSlot={
              <Button
                variant="outline"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                Try again
              </Button>
            }
          >
            {error}
          </Alert>
        )}

        <View gap={2}>
          <Text as="h3" variant="headline-3">
            Active balances
          </Text>
          {balances.length === 0 ? (
            <Text className="admin-empty-state">
              No active children have balances yet.
            </Text>
          ) : (
            <View
              as="ul"
              gap={2}
              className="admin-balance-list"
              attributes={{ "aria-label": "Active token balances" }}
            >
              {balances.map((balance) => (
                <View.Item as="li" key={balance.family_member_id}>
                  <div className="admin-balance-row">
                    <Text weight="medium">{balance.display_name}</Text>
                    <Text>
                      <strong>
                        {balance.balance} token
                        {balance.balance === 1 ? "" : "s"}
                      </strong>
                    </Text>
                  </div>
                </View.Item>
              ))}
            </View>
          )}
        </View>

        <div className="admin-filter-grid">
          <label className="admin-field">
            <span>Filter ledger by child</span>
            <select
              name="ledger-child"
              value={childFilter}
              onChange={(event) => {
                setChildFilter(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All children</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.display_name}
                  {member.is_active ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Filter ledger by transaction type</span>
            <select
              name="ledger-type"
              value={typeFilter}
              onChange={(event) => {
                setTypeFilter(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All types</option>
              {Object.entries(TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Start activity date</span>
            <input
              type="date"
              name="ledger-start"
              value={startDate}
              onChange={(event) => {
                setStartDate(event.target.value);
                setOffset(0);
              }}
            />
          </label>
          <label className="admin-field">
            <span>End activity date</span>
            <input
              type="date"
              name="ledger-end"
              value={endDate}
              onChange={(event) => {
                setEndDate(event.target.value);
                setOffset(0);
              }}
            />
          </label>
        </div>

        {loading ? (
          <View align="center" gap={2} padding={4} attributes={{ role: "status" }}>
            <Loader ariaLabel="Loading token ledger" />
            <Text color="neutral-faded">Loading token ledger&hellip;</Text>
          </View>
        ) : items.length === 0 ? (
          <Alert color="neutral" title="No ledger entries match">
            Adjust the filters or wait for a chore award or reward action.
          </Alert>
        ) : (
          <View
            as="ol"
            gap={2}
            className="admin-ledger-list"
            attributes={{ "aria-label": "Token ledger history" }}
          >
            {items.map((item) => (
              <View.Item as="li" key={item.id}>
                <div className="admin-ledger-row">
                  <div className="admin-ledger-copy">
                    <Text weight="medium">
                      {memberNames.get(item.family_member_id) ??
                        `Child #${item.family_member_id}`}
                      {" · "}
                      <span
                        className={
                          item.amount >= 0
                            ? "token-amount-positive"
                            : "token-amount-negative"
                        }
                      >
                        {item.amount > 0 ? `+${item.amount}` : item.amount} tokens
                      </span>
                      {" · "}
                      {TYPE_LABELS[item.transaction_type]}
                    </Text>
                    <Text variant="caption-1">{item.description}</Text>
                    <Text variant="caption-1" color="neutral-faded">
                      Activity date{" "}
                      <time dateTime={item.activity_date}>
                        {item.activity_date}
                      </time>{" "}
                      · Created{" "}
                      <time dateTime={item.created_at}>
                        {item.created_at}
                      </time>
                    </Text>
                    <Text variant="caption-1" color="neutral-faded">
                      {item.actor_administrator_id !== null
                        ? `Actor: administrator #${item.actor_administrator_id}${
                            item.actor_administrator_email
                              ? ` (${item.actor_administrator_email})`
                              : ""
                          }`
                        : "Actor: system"}
                    </Text>
                  </div>
                  <Text variant="caption-1" color="neutral-faded">
                    Balance after: {item.balance_after} tokens
                  </Text>
                </div>
              </View.Item>
            ))}
          </View>
        )}

        <View direction="row" align="center" justify="space-between" gap={2} wrap>
          <Text variant="caption-1" color="neutral-faded">
            Page {pageNumber} of {pageCount} · {total} entr
            {total === 1 ? "y" : "ies"}
          </Text>
          <View direction="row" gap={2}>
            <Button
              variant="outline"
              size="small"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              Previous entries
            </Button>
            <Button
              variant="outline"
              size="small"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Next entries
            </Button>
          </View>
        </View>
      </View>
    </Card>
  );
}
