import { useCallback, useEffect, useId, useState } from "react";
import { Alert, Badge, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  getAvailableRewards,
  getRewardRedemptions,
  getTokenSummary,
  requestReward,
  type RedemptionStatus,
  type Reward,
  type RewardRedemption,
  type TokenSummary,
} from "./api";
import { RewardList } from "./RewardList";
import { TokenHistory } from "./TokenHistory";

const LOAD_ERROR =
  "We couldn't load tokens and rewards. Check your connection and try again.";
const REQUEST_ERROR =
  "We couldn't send that reward request. Check your connection and try again.";

type StatusDetails = {
  label: string;
  mark: string;
  color: "positive" | "warning" | "neutral";
};

const STATUS: Record<RedemptionStatus, StatusDetails> = {
  pending: { label: "Pending", mark: "…", color: "warning" },
  approved: { label: "Approved", mark: "✓", color: "positive" },
  fulfilled: { label: "Fulfilled", mark: "★", color: "positive" },
  rejected: { label: "Rejected", mark: "✕", color: "neutral" },
  cancelled: { label: "Cancelled", mark: "—", color: "neutral" },
  refunded: { label: "Refunded", mark: "↺", color: "positive" },
};

const dateFormatter = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function formatDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return dateFormatter.format(new Date(Date.UTC(year, month - 1, day)));
}

function messageFor(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

type Props = {
  familyMemberId: number;
  displayName: string;
};

export function FamilyTokenPanel({ familyMemberId, displayName }: Props) {
  const headingId = useId();
  const requestsId = useId();
  const [summary, setSummary] = useState<TokenSummary | null>(null);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [redemptions, setRedemptions] = useState<RewardRedemption[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busyRewardId, setBusyRewardId] = useState<number | null>(null);
  const [success, setSuccess] = useState("");
  const [requestError, setRequestError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setSummary(null);
    setRewards([]);
    setRedemptions([]);
    setStatus("loading");
    setError("");
    setSuccess("");
    setRequestError("");

    Promise.all([
      getTokenSummary(familyMemberId, controller.signal),
      getAvailableRewards(familyMemberId, controller.signal),
      getRewardRedemptions(familyMemberId, {
        limit: 50,
        offset: 0,
        signal: controller.signal,
      }),
    ])
      .then(([loadedSummary, loadedRewards, loadedRedemptions]) => {
        if (controller.signal.aborted) return;
        setSummary(loadedSummary);
        setRewards(loadedRewards.rewards);
        setRedemptions(loadedRedemptions.items);
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(messageFor(reason, LOAD_ERROR));
        setStatus("error");
      });

    return () => controller.abort();
  }, [familyMemberId, reloadKey]);

  const refresh = useCallback(async () => {
    const [loadedSummary, loadedRewards, loadedRedemptions] = await Promise.all([
      getTokenSummary(familyMemberId),
      getAvailableRewards(familyMemberId),
      getRewardRedemptions(familyMemberId, { limit: 50, offset: 0 }),
    ]);
    setSummary(loadedSummary);
    setRewards(loadedRewards.rewards);
    setRedemptions(loadedRedemptions.items);
    setRefreshKey((value) => value + 1);
  }, [familyMemberId]);

  async function handleRequest(reward: Reward) {
    if (busyRewardId !== null) return;
    setBusyRewardId(reward.id);
    setRequestError("");
    setSuccess("");
    try {
      await requestReward({ familyMemberId, rewardId: reward.id });
      setSuccess("Waiting for an administrator.");
      try {
        await refresh();
      } catch (reason) {
        setRequestError(
          messageFor(
            reason,
            "The request was sent, but the latest tokens could not be refreshed.",
          ),
        );
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        setRequestError(reason.message);
        try {
          await refresh();
        } catch {
          // Keep the server error visible even if the refresh fails.
        }
      } else if (reason instanceof ApiError && reason.status === 401) {
        setRequestError(reason.message);
      } else {
        setRequestError(messageFor(reason, REQUEST_ERROR));
      }
    } finally {
      setBusyRewardId(null);
    }
  }

  return (
    <View
      as="section"
      gap={4}
      className="token-panel"
      attributes={{ "aria-labelledby": headingId }}
    >
      <View gap={1}>
        <div className="section-kicker">Family points</div>
        <Text as="h2" variant="headline-2" attributes={{ id: headingId }}>
          Tokens &amp; rewards for {displayName}
        </Text>
        <Text color="neutral-faded">
          Tokens are family points for rewards, not money or account value.
        </Text>
      </View>

      {success && (
        <Alert color="positive" title="Reward request sent">
          {success}
        </Alert>
      )}

      {requestError && (
        <Alert color="critical" title="Reward request failed">
          {requestError}
        </Alert>
      )}

      {status === "loading" && (
        <View
          align="center"
          gap={2}
          padding={6}
          attributes={{ role: "status" }}
          className="homestead-status-card"
        >
          <Loader ariaLabel="Loading tokens and rewards" />
          <Text color="neutral-faded">Loading tokens and rewards&hellip;</Text>
        </View>
      )}

      {status === "error" && (
        <Alert
          color="critical"
          title="Tokens and rewards are unavailable"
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

      {status === "ready" && summary && (
        <>
          <Card
            as="section"
            padding={4}
            borderRadius="large"
            className="token-balance-card"
          >
            <View gap={2}>
              <Text variant="caption-1" color="neutral-faded">
                Token balance
              </Text>
              <Text as="p" variant="headline-1" className="token-balance-figure">
                <strong>
                  {summary.balance} token
                  {summary.balance === 1 ? "" : "s"}
                </strong>
              </Text>
              <Text>
                Earned this week: {summary.tokens_earned_this_week} token
                {summary.tokens_earned_this_week === 1 ? "" : "s"}
              </Text>
              <Text variant="caption-1" color="neutral-faded">
                Week of {formatDate(summary.week_start)} &ndash;{" "}
                {formatDate(summary.week_end)}
              </Text>
            </View>
          </Card>

          <RewardList
            rewards={rewards}
            balance={summary.balance}
            busyRewardId={busyRewardId}
            onRequest={(reward) => void handleRequest(reward)}
          />

          <Card
            as="section"
            padding={4}
            borderRadius="large"
            className="token-requests-card"
            attributes={{ "aria-labelledby": requestsId }}
          >
            <View gap={3}>
              <Text as="h3" variant="headline-3" attributes={{ id: requestsId }}>
                Your reward requests
              </Text>
              {redemptions.length === 0 ? (
                <Text className="token-empty-state">
                  No reward requests yet.
                </Text>
              ) : (
                <View
                  as="ol"
                  gap={2}
                  className="token-request-list"
                  attributes={{
                    "aria-label": `Reward requests for ${displayName}`,
                  }}
                >
                  {redemptions.map((redemption) => {
                    const statusDetails = STATUS[redemption.status];
                    return (
                      <View.Item
                        as="li"
                        key={redemption.id}
                        attributes={{
                          "aria-label": `Request: ${redemption.reward_name}`,
                        }}
                      >
                        <div className="token-request-row">
                          <div className="token-request-copy">
                            <Text weight="medium">
                              {redemption.reward_name}
                            </Text>
                            <Text variant="caption-1" color="neutral-faded">
                              {redemption.token_cost} token
                              {redemption.token_cost === 1 ? "" : "s"}
                            </Text>
                            {redemption.reward_description && (
                              <Text
                                variant="caption-1"
                                color="neutral-faded"
                              >
                                {redemption.reward_description}
                              </Text>
                            )}
                            <Text variant="caption-1" color="neutral-faded">
                              Requested{" "}
                              <time dateTime={redemption.requested_at}>
                                {redemption.requested_at.slice(0, 10)}
                              </time>
                            </Text>
                            {redemption.decision_reason && (
                              <Text variant="caption-1">
                                Reason: {redemption.decision_reason}
                              </Text>
                            )}
                          </div>
                          <Badge
                            color={statusDetails.color}
                            variant="faded"
                          >
                            <span aria-hidden="true">
                              {statusDetails.mark}{" "}
                            </span>
                            {statusDetails.label}
                          </Badge>
                        </div>
                      </View.Item>
                    );
                  })}
                </View>
              )}
            </View>
          </Card>

          <TokenHistory
            familyMemberId={familyMemberId}
            displayName={displayName}
            refreshKey={refreshKey}
          />
        </>
      )}
    </View>
  );
}
