import { useEffect, useId, useState } from "react";
import { Alert, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  getTokenTransactions,
  type TokenTransaction,
  type TokenTransactionType,
} from "./api";

const PAGE_SIZE = 20;
const LOAD_ERROR =
  "We couldn't load the token history. Check your connection and try again.";

const TYPE_LABELS: Record<TokenTransactionType, string> = {
  chore_award: "Chore award",
  reward_redemption: "Reward redemption",
  admin_adjustment: "Admin adjustment",
  redemption_refund: "Refund",
};

const activityFormatter = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function formatActivityDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return activityFormatter.format(new Date(Date.UTC(year, month - 1, day)));
}

function messageFor(reason: unknown): string {
  return reason instanceof ApiError ? reason.message : LOAD_ERROR;
}

type Props = {
  familyMemberId: number;
  displayName?: string;
  refreshKey?: number;
};

export function TokenHistory({
  familyMemberId,
  displayName,
  refreshKey = 0,
}: Props) {
  const headingId = useId();
  const [items, setItems] = useState<TokenTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setItems([]);
    setTotal(0);
    setStatus("loading");
    setError("");
    setLoadMoreError("");
    getTokenTransactions(familyMemberId, {
      limit: PAGE_SIZE,
      offset: 0,
      signal: controller.signal,
    })
      .then((page) => {
        setItems(page.items);
        setTotal(page.total);
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(messageFor(reason));
        setStatus("error");
      });
    return () => controller.abort();
  }, [familyMemberId, refreshKey, reloadKey]);

  async function loadMore() {
    setLoadingMore(true);
    setLoadMoreError("");
    try {
      const page = await getTokenTransactions(familyMemberId, {
        limit: PAGE_SIZE,
        offset: items.length,
      });
      setItems((current) => [...current, ...page.items]);
      setTotal(page.total);
    } catch (reason) {
      setLoadMoreError(messageFor(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  const hasMore = items.length < total;

  return (
    <Card
      as="section"
      padding={4}
      borderRadius="large"
      attributes={{ "aria-labelledby": headingId }}
      className="token-history"
    >
      <View gap={3}>
        <View gap={1}>
          <Text as="h3" variant="headline-3" attributes={{ id: headingId }}>
            Token history
          </Text>
          <Text color="neutral-faded">
            Every token entry is kept in order, newest first. Activity dates use
            this household&rsquo;s local calendar.
          </Text>
        </View>

        {status === "loading" && (
          <View
            align="center"
            gap={2}
            padding={4}
            attributes={{ role: "status" }}
          >
            <Loader ariaLabel="Loading token history" />
            <Text color="neutral-faded">Loading token history&hellip;</Text>
          </View>
        )}

        {status === "error" && (
          <Alert
            color="critical"
            title="Token history is unavailable"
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

        {status === "ready" && items.length === 0 && (
          <Alert color="neutral" title="No token history yet">
            Completed chores with token values will appear here.
          </Alert>
        )}

        {status === "ready" && items.length > 0 && (
          <View
            as="ol"
            gap={2}
            className="token-history-list"
            attributes={{
              "aria-label": displayName
                ? `Token transactions for ${displayName}`
                : "Token transactions",
            }}
          >
            {items.map((item) => (
              <View.Item as="li" key={item.id}>
                <div className="token-history-row">
                  <div className="token-history-copy">
                    <Text weight="medium">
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
                        {formatActivityDate(item.activity_date)}
                      </time>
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

        {loadMoreError && (
          <Alert color="critical" title="More history could not be loaded">
            {loadMoreError}
          </Alert>
        )}

        {status === "ready" && hasMore && (
          <View direction="row" justify="center">
            <Button
              variant="outline"
              loading={loadingMore}
              loadingAriaLabel="Loading more token history"
              onClick={() => void loadMore()}
            >
              Load more history
            </Button>
          </View>
        )}
      </View>
    </Card>
  );
}
