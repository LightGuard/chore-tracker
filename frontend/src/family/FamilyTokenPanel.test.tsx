import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Reshaped } from "reshaped";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FamilyTokenPanel } from "./FamilyTokenPanel";
import type {
  RedemptionStatus,
  Reward,
  RewardRedemption,
  TokenSummary,
} from "./api";

const SUMMARY: TokenSummary = {
  family_member_id: 1,
  display_name: "Alex",
  balance: 7,
  tokens_earned_this_week: 4,
  week_start: "2026-11-23",
  week_end: "2026-11-29",
};

const REWARDS: Reward[] = [
  {
    id: 1,
    name: "Movie night",
    description: "Pick a film.",
    token_cost: 5,
    is_active: true,
    sort_order: 0,
  },
  {
    id: 2,
    name: "Big prize",
    description: "Too expensive.",
    token_cost: 12,
    is_active: true,
    sort_order: 1,
  },
];

function redemption(
  id: number,
  status: RedemptionStatus,
  overrides: Partial<RewardRedemption> = {},
): RewardRedemption {
  return {
    id,
    family_member_id: 1,
    family_member_name: "Alex",
    reward_id: 1,
    reward_name: "Movie night",
    reward_description: "Pick a film.",
    token_cost: 5,
    status,
    requested_at: "2026-11-24T10:00:00Z",
    updated_at: "2026-11-24T10:00:00Z",
    approved_at: status === "approved" || status === "fulfilled" || status === "cancelled" || status === "refunded" ? "2026-11-24T11:00:00Z" : null,
    rejected_at: status === "rejected" ? "2026-11-24T11:00:00Z" : null,
    fulfilled_at: status === "fulfilled" || status === "refunded" ? "2026-11-24T12:00:00Z" : null,
    cancelled_at: status === "cancelled" ? "2026-11-24T12:00:00Z" : null,
    refunded_at: status === "refunded" ? "2026-11-24T13:00:00Z" : null,
    decision_reason: status === "rejected" ? "Not this week" : null,
    decision_administrator_id: status === "pending" ? null : 1,
    events: [],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  data: {
    summary?: TokenSummary;
    rewards?: Reward[];
    redemptions?: RewardRedemption[];
    transactions?: {
      items: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
    };
  } = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/family-members/1/tokens")) {
      return jsonResponse(data.summary ?? SUMMARY);
    }
    if (url.endsWith("/family-members/1/available-rewards")) {
      return jsonResponse({ rewards: data.rewards ?? REWARDS });
    }
    if (url.includes("/family-members/1/reward-redemptions") && method === "GET") {
      return jsonResponse({
        items: data.redemptions ?? [],
        total: (data.redemptions ?? []).length,
        limit: 50,
        offset: 0,
      });
    }
    if (url.includes("/family-members/1/token-transactions")) {
      return jsonResponse(
        data.transactions ?? { items: [], total: 0, limit: 20, offset: 0 },
      );
    }
    return handler(url, init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPanel() {
  return render(
    <Reshaped theme="slate">
      <FamilyTokenPanel familyMemberId={1} displayName="Alex" />
    </Reshaped>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FamilyTokenPanel", () => {
  it("shows loading, then balance, weekly earnings, rewards, requests, and history", async () => {
    installFetch(() => jsonResponse({ detail: "Unexpected" }, 500), {
      redemptions: [redemption(1, "pending")],
    });

    renderPanel();

    expect(
      screen.getByRole("progressbar", { name: "Loading tokens and rewards" }),
    ).toBeInTheDocument();

    expect(
      await screen.findByRole("heading", {
        name: "Tokens & rewards for Alex",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/not money or account value/i).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("7 tokens")).toBeInTheDocument();
    expect(screen.getByText("Earned this week: 4 tokens")).toBeInTheDocument();

    const rewards = screen.getByRole("list", { name: "Available rewards" });
    expect(within(rewards).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("You need 5 more tokens for this reward.")).toBeInTheDocument();
    const bigPrize = screen.getByRole("listitem", { name: "Big prize" });
    expect(bigPrize.querySelector("button")).toBeDisabled();

    const requests = screen.getByRole("list", {
      name: "Reward requests for Alex",
    });
    expect(within(requests).getByText("Pending")).toBeInTheDocument();
    expect(within(requests).getByText("Movie night")).toBeInTheDocument();
    expect(within(requests).getByText("5 tokens")).toBeInTheDocument();
    expect(await screen.findByText("No token history yet")).toBeInTheDocument();
  });

  it("renders every redemption status with text, non-color cues, and reasons without a cancel action", async () => {
    const statuses: RedemptionStatus[] = [
      "pending",
      "approved",
      "fulfilled",
      "rejected",
      "cancelled",
      "refunded",
    ];
    const redemptions = statuses.map((status, index) =>
      redemption(index + 1, status, {
        reward_name: `Reward ${status}`,
        token_cost: index + 1,
      }),
    );
    installFetch(() => jsonResponse({ detail: "Unexpected" }, 500), {
      redemptions,
    });

    renderPanel();

    const requests = await screen.findByRole("list", {
      name: "Reward requests for Alex",
    });
    for (const status of statuses) {
      const item = within(requests).getByRole("listitem", {
        name: `Request: Reward ${status}`,
      });
      expect(item).toHaveTextContent(
        status.charAt(0).toUpperCase() + status.slice(1),
      );
      expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull();
      expect(within(item).queryByRole("button")).not.toBeInTheDocument();
    }
    const rejected = within(requests).getByRole("listitem", {
      name: "Request: Reward rejected",
    });
    expect(rejected).toHaveTextContent("Reason: Not this week");
  });

  it("requests a reward, shows waiting for an administrator, and keeps the balance unchanged", async () => {
    let summaryCalls = 0;
    let requestBody: string | null = null;
    const fetchMock = installFetch((url, init) => {
      if (url.endsWith("/reward-redemptions") && init?.method === "POST") {
        requestBody = String(init.body);
        return jsonResponse(redemption(9, "pending"), 201);
      }
      return jsonResponse({ detail: "Unexpected" }, 500);
    }, {
      redemptions: [],
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/family-members/1/tokens")) {
        summaryCalls += 1;
        return jsonResponse(SUMMARY);
      }
      if (url.endsWith("/family-members/1/available-rewards")) {
        return jsonResponse({ rewards: REWARDS });
      }
      if (url.includes("/family-members/1/reward-redemptions") && init?.method === "POST") {
        requestBody = String(init.body);
        return jsonResponse(redemption(9, "pending"), 201);
      }
      if (url.includes("/family-members/1/reward-redemptions")) {
        return jsonResponse({
          items: summaryCalls > 1 ? [redemption(9, "pending")] : [],
          total: summaryCalls > 1 ? 1 : 0,
          limit: 50,
          offset: 0,
        });
      }
      return jsonResponse({ items: [], total: 0, limit: 20, offset: 0 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPanel();

    const rewards = await screen.findByRole("list", {
      name: "Available rewards",
    });
    const movieRow = within(rewards).getByRole("listitem", {
      name: "Movie night",
    });
    fireEvent.click(within(movieRow).getByRole("button", {
      name: "Request reward",
    }));

    expect(
      await screen.findByText("Waiting for an administrator."),
    ).toBeInTheDocument();
    expect(requestBody).toBe(JSON.stringify({ reward_id: 1 }));
    expect(summaryCalls).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("7 tokens")).toBeInTheDocument();
    expect(
      await screen.findByRole("list", { name: "Reward requests for Alex" }),
    ).toHaveTextContent("Pending");
  });

  it("shows duplicate and insufficient server errors and refreshes without success", async () => {
    for (const detail of [
      "A request for this reward is already pending",
      "Not enough tokens",
    ]) {
      let summaryCalls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/family-members/1/tokens")) {
            summaryCalls += 1;
            return jsonResponse(SUMMARY);
          }
          if (url.endsWith("/family-members/1/available-rewards")) {
            return jsonResponse({ rewards: REWARDS });
          }
          if (
            url.includes("/family-members/1/reward-redemptions") &&
            init?.method === "POST"
          ) {
            return jsonResponse({ detail }, 409);
          }
          if (url.includes("/family-members/1/reward-redemptions")) {
            return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 });
          }
          return jsonResponse({ items: [], total: 0, limit: 20, offset: 0 });
        }),
      );

      renderPanel();
      const rewards = await screen.findByRole("list", {
        name: "Available rewards",
      });
      const movieRow = within(rewards).getByRole("listitem", {
        name: "Movie night",
      });
      fireEvent.click(
        within(movieRow).getByRole("button", { name: "Request reward" }),
      );

      expect(await screen.findByText(detail)).toBeInTheDocument();
      expect(
        screen.queryByText("Waiting for an administrator."),
      ).not.toBeInTheDocument();
      await waitFor(() => expect(summaryCalls).toBeGreaterThanOrEqual(2));
      cleanup();
    }
  });

  it("shows a load error with retry, empty states, and server request failure", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        attempts += 1;
        if (url.endsWith("/family-members/1/tokens") && attempts === 1) {
          return jsonResponse({ detail: "Token service unavailable" }, 500);
        }
        if (url.endsWith("/family-members/1/tokens")) {
          return jsonResponse(SUMMARY);
        }
        if (url.endsWith("/family-members/1/available-rewards")) {
          return jsonResponse({ rewards: [] });
        }
        if (
          url.includes("/family-members/1/reward-redemptions") &&
          init?.method === "POST"
        ) {
          return jsonResponse({ detail: "Request service unavailable" }, 500);
        }
        if (url.includes("/family-members/1/reward-redemptions")) {
          return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 });
        }
        return jsonResponse({ items: [], total: 0, limit: 20, offset: 0 });
      }),
    );

    renderPanel();
    expect(
      await screen.findByText("Token service unavailable"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText("No rewards are available right now."),
    ).toBeInTheDocument();
    expect(screen.getByText("No reward requests yet.")).toBeInTheDocument();
  });

  it("shows a generic request failure without implying success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/family-members/1/tokens")) {
          return jsonResponse(SUMMARY);
        }
        if (url.endsWith("/family-members/1/available-rewards")) {
          return jsonResponse({ rewards: REWARDS });
        }
        if (
          url.includes("/family-members/1/reward-redemptions") &&
          init?.method === "POST"
        ) {
          return jsonResponse({ detail: "Request service unavailable" }, 500);
        }
        if (url.includes("/family-members/1/reward-redemptions")) {
          return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 });
        }
        return jsonResponse({ items: [], total: 0, limit: 20, offset: 0 });
      }),
    );

    renderPanel();
    const rewards = await screen.findByRole("list", {
      name: "Available rewards",
    });
    const movieRow = within(rewards).getByRole("listitem", {
      name: "Movie night",
    });
    fireEvent.click(
      within(movieRow).getByRole("button", { name: "Request reward" }),
    );
    expect(
      await screen.findByText("Request service unavailable"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Waiting for an administrator."),
    ).not.toBeInTheDocument();
  });
});
