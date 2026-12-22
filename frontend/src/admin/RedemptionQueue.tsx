import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  approveRewardRedemption,
  cancelRewardRedemption,
  fulfillRewardRedemption,
  isUnauthorized,
  listFamilyMembers,
  listRewardRedemptions,
  refundRewardRedemption,
  rejectRewardRedemption,
  type AdminRedemptionStatus,
  type AdminRewardRedemption,
  type FamilyMember,
} from "./api";

type Props = {
  refreshKey: number;
  onChanged: () => void;
  onSessionExpired: () => void;
};

const PAGE_SIZE = 25;
const LOAD_ERROR = "We couldn't load reward requests. Try again.";

type StatusDetails = {
  label: string;
  mark: string;
  color: "positive" | "warning" | "neutral";
};

const STATUS: Record<AdminRedemptionStatus, StatusDetails> = {
  pending: { label: "Pending", mark: "…", color: "warning" },
  approved: { label: "Approved", mark: "✓", color: "positive" },
  fulfilled: { label: "Fulfilled", mark: "★", color: "positive" },
  rejected: { label: "Rejected", mark: "✕", color: "neutral" },
  cancelled: { label: "Cancelled", mark: "—", color: "neutral" },
  refunded: { label: "Refunded", mark: "↺", color: "positive" },
};

const STATUS_FILTERS: AdminRedemptionStatus[] = [
  "pending",
  "approved",
  "fulfilled",
  "rejected",
  "cancelled",
  "refunded",
];

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

export function RedemptionQueue({
  refreshKey,
  onChanged,
  onSessionExpired,
}: Props) {
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [items, setItems] = useState<AdminRewardRedemption[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [childFilter, setChildFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [rejectedReasons, setRejectedReasons] = useState<Record<number, string>>(
    {},
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [loadedMembers, loadedPage] = await Promise.all([
          listFamilyMembers(signal),
          listRewardRedemptions({
            familyMemberId: childFilter ? Number(childFilter) : undefined,
            status: (statusFilter as AdminRedemptionStatus) || undefined,
            limit: PAGE_SIZE,
            offset,
            signal,
          }),
        ]);
        setMembers(loadedMembers);
        setItems(loadedPage.items);
        setTotal(loadedPage.total);
        setLoadError("");
      } catch (reason) {
        if (signal?.aborted) return;
        if (isUnauthorized(reason)) {
          onSessionExpired();
          return;
        }
        setLoadError(errorMessage(reason, LOAD_ERROR));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [childFilter, offset, onSessionExpired, statusFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey, reloadKey]);

  const isBusy = useCallback((key: string) => busyKeys.has(key), [busyKeys]);

  async function runAction(
    key: string,
    operation: () => Promise<unknown>,
    successMessage: string,
  ) {
    if (busyKeys.has(key)) return;
    setBusyKeys((current) => new Set(current).add(key));
    setError("");
    setSuccess("");
    try {
      await operation();
      setSuccess(successMessage);
      onChanged();
    } catch (reason) {
      if (isUnauthorized(reason)) {
        onSessionExpired();
        return;
      }
      setError(errorMessage(reason, "The reward request could not be updated."));
      if (reason instanceof ApiError && reason.status === 409) {
        onChanged();
      }
    } finally {
      setBusyKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  const pageNumber = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Card
      as="section"
      padding={5}
      borderRadius="large"
      className="admin-panel admin-redemption-panel"
      attributes={{
        "aria-labelledby": "admin-redemption-queue-heading",
        id: "reward-redemptions",
      }}
    >
      <View gap={4}>
        <View gap={1}>
          <Text
            as="h2"
            variant="headline-2"
            attributes={{ id: "admin-redemption-queue-heading" }}
          >
            Reward requests
          </Text>
          <Text color="neutral-faded">
            Approval charges the snapshotted request cost once. Fulfillment
            never charges again. Cancelling an approved request or refunding a
            fulfilled request returns the same cost once. Rejection never
            charges tokens and requires an explanation.
          </Text>
        </View>

        {success && (
          <Alert color="positive" title="Reward request updated">
            {success}
          </Alert>
        )}

        {loadError && (
          <Alert
            color="critical"
            title="Reward requests are unavailable"
            actionsSlot={
              <Button
                variant="outline"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                Try again
              </Button>
            }
          >
            {loadError}
          </Alert>
        )}

        {error && (
          <Alert
            color="critical"
            title="Reward request update failed"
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

        <div className="admin-filter-grid">
          <label className="admin-field">
            <span>Filter requests by child</span>
            <select
              name="redemption-child"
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
            <span>Filter requests by status</span>
            <select
              name="redemption-status"
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All statuses</option>
              {STATUS_FILTERS.map((status) => (
                <option key={status} value={status}>
                  {STATUS[status].label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loading ? (
          <View align="center" gap={2} padding={4} attributes={{ role: "status" }}>
            <Loader ariaLabel="Loading reward requests" />
            <Text color="neutral-faded">Loading reward requests&hellip;</Text>
          </View>
        ) : items.length === 0 ? (
          <Alert color="neutral" title="No reward requests match">
            Child requests will appear here for administrator review.
          </Alert>
        ) : (
          <div className="admin-redemption-list">
            {items.map((item) => {
              const statusDetails = STATUS[item.status];
              const approveKey = `${item.id}:approve`;
              const rejectKey = `${item.id}:reject`;
              const fulfillKey = `${item.id}:fulfill`;
              const cancelKey = `${item.id}:cancel`;
              const refundKey = `${item.id}:refund`;
              const reason = rejectedReasons[item.id] ?? "";
              return (
                <Card
                  as="article"
                  key={item.id}
                  padding={4}
                  borderRadius="medium"
                  className="admin-subpanel admin-redemption-row"
                  attributes={{ "aria-label": `Reward request ${item.id}` }}
                >
                  <View gap={3}>
                    <View
                      direction="row"
                      align="center"
                      justify="space-between"
                      gap={2}
                      wrap
                    >
                      <Text as="h3" variant="headline-3">
                        {item.reward_name}
                      </Text>
                      <Badge
                        color={statusDetails.color}
                        variant="faded"
                      >
                        <span aria-hidden="true">{statusDetails.mark} </span>
                        {statusDetails.label}
                      </Badge>
                    </View>
                    <View gap={1}>
                      <Text>
                        <strong>{item.family_member_name}</strong> requested{" "}
                        {item.reward_name} for {item.token_cost} token
                        {item.token_cost === 1 ? "" : "s"}.
                      </Text>
                      {item.reward_description && (
                        <Text variant="caption-1" color="neutral-faded">
                          {item.reward_description}
                        </Text>
                      )}
                      <Text variant="caption-1" color="neutral-faded">
                        Requested{" "}
                        <time dateTime={item.requested_at}>
                          {item.requested_at}
                        </time>{" "}
                        · Updated{" "}
                        <time dateTime={item.updated_at}>
                          {item.updated_at}
                        </time>
                      </Text>
                      {item.decision_reason && (
                        <Text variant="caption-1">
                          Decision reason: {item.decision_reason}
                        </Text>
                      )}
                      <Text variant="caption-1" color="neutral-faded">
                        {item.status === "pending" &&
                          `Approving charges ${item.token_cost} tokens. Rejecting does not charge tokens.`}
                        {item.status === "approved" &&
                          `Fulfilling does not charge again. Cancelling refunds ${item.token_cost} tokens once.`}
                        {item.status === "fulfilled" &&
                          `Refunding returns ${item.token_cost} tokens once.`}
                      </Text>
                    </View>

                    {item.events.length > 0 && (
                      <ol
                        className="admin-redemption-events"
                        aria-label={`Audit events for request ${item.id}`}
                      >
                        {item.events.map((event) => (
                          <li key={event.id}>
                            <Text variant="caption-1" color="neutral-faded">
                              {event.from_status
                                ? `${event.from_status} → ${event.to_status}`
                                : `Requested (${event.to_status})`}
                              {event.administrator_email
                                ? ` by ${event.administrator_email}`
                                : ""}
                              {event.reason ? ` — ${event.reason}` : ""} at{" "}
                              <time dateTime={event.created_at}>
                                {event.created_at}
                              </time>
                            </Text>
                          </li>
                        ))}
                      </ol>
                    )}

                    {item.status === "pending" && (
                      <div className="admin-redemption-actions">
                        <View direction="row" gap={2} wrap align="center">
                          <Button
                            disabled={isBusy(approveKey)}
                            loading={isBusy(approveKey)}
                            onClick={() =>
                              void runAction(
                                approveKey,
                                () => approveRewardRedemption(item.id),
                                `Approved ${item.reward_name} for ${item.family_member_name}.`,
                              )
                            }
                          >
                            Approve
                          </Button>
                        </View>
                        <div className="admin-rejection-form">
                          <label className="admin-field">
                            <span>Rejection explanation</span>
                            <input
                              type="text"
                              name={`rejection-reason-${item.id}`}
                              value={reason}
                              placeholder="Tell the child why this request was rejected."
                              onChange={(event) =>
                                setRejectedReasons((current) => ({
                                  ...current,
                                  [item.id]: event.target.value,
                                }))
                              }
                            />
                          </label>
                          <Button
                            variant="outline"
                            color="critical"
                            disabled={
                              isBusy(rejectKey) || reason.trim().length === 0
                            }
                            loading={isBusy(rejectKey)}
                            attributes={{
                              "aria-describedby": `rejection-help-${item.id}`,
                            }}
                            onClick={() =>
                              void runAction(
                                rejectKey,
                                () =>
                                  rejectRewardRedemption(item.id, reason.trim()),
                                `Rejected ${item.reward_name} for ${item.family_member_name}.`,
                              )
                            }
                          >
                            Reject
                          </Button>
                          <Text
                            variant="caption-1"
                            color="neutral-faded"
                            attributes={{ id: `rejection-help-${item.id}` }}
                          >
                            An explanation is required before rejecting.
                          </Text>
                        </div>
                      </div>
                    )}

                    {item.status === "approved" && (
                      <View direction="row" gap={2} wrap>
                        <Button
                          disabled={isBusy(fulfillKey)}
                          loading={isBusy(fulfillKey)}
                          onClick={() =>
                            void runAction(
                              fulfillKey,
                              () => fulfillRewardRedemption(item.id),
                              `Fulfilled ${item.reward_name} for ${item.family_member_name}.`,
                            )
                          }
                        >
                          Fulfill
                        </Button>
                        <Button
                          variant="outline"
                          color="critical"
                          disabled={isBusy(cancelKey)}
                          loading={isBusy(cancelKey)}
                          onClick={() =>
                            void runAction(
                              cancelKey,
                              () => cancelRewardRedemption(item.id),
                              `Cancelled ${item.reward_name} and refunded ${item.token_cost} tokens.`,
                            )
                          }
                        >
                          Cancel and refund
                        </Button>
                      </View>
                    )}

                    {item.status === "fulfilled" && (
                      <View direction="row" gap={2} wrap>
                        <Button
                          variant="outline"
                          disabled={isBusy(refundKey)}
                          loading={isBusy(refundKey)}
                          onClick={() =>
                            void runAction(
                              refundKey,
                              () => refundRewardRedemption(item.id),
                              `Refunded ${item.token_cost} tokens for ${item.reward_name}.`,
                            )
                          }
                        >
                          Refund
                        </Button>
                      </View>
                    )}
                  </View>
                </Card>
              );
            })}
          </div>
        )}

        <View direction="row" align="center" justify="space-between" gap={2} wrap>
          <Text variant="caption-1" color="neutral-faded">
            Page {pageNumber} of {pageCount} · {total} request
            {total === 1 ? "" : "s"}
          </Text>
          <View direction="row" gap={2}>
            <Button
              variant="outline"
              size="small"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              Previous requests
            </Button>
            <Button
              variant="outline"
              size="small"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Next requests
            </Button>
          </View>
        </View>
      </View>
    </Card>
  );
}
