import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL } from "../config/api";
import {
  approveRewardRedemption,
  cancelRewardRedemption,
  createChore,
  createReward,
  createTokenAdjustment,
  fulfillRewardRedemption,
  listRewardRedemptions,
  listRewards,
  listTokenBalances,
  listTokenTransactions,
  markReportEntryRewarded,
  refundRewardRedemption,
  rejectRewardRedemption,
  reorderRewards,
  updateChore,
  updateReward,
} from "./api";

const REWARD = {
  rewarded_at: "2026-11-26T15:30:00Z",
  rewarded_by: {
    administrator_id: 1,
    email: "admin@example.test",
  },
};

function captureFetch(status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({}), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("markReportEntryRewarded", () => {
  it("PUTs to the entry reward endpoint and returns the persisted audit record", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(REWARD), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const reward = await markReportEntryRewarded("2026-11-16", 12);

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/reports/2026-11-16/entries/12/reward`,
      expect.objectContaining({ method: "PUT", credentials: "include" }),
    );
    expect(reward).toEqual(REWARD);
  });
});

describe("createChore", () => {
  it("POSTs the classification and token value to /chores", async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({}), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await createChore({
      name: "Garage",
      description: "Park and sweep.",
      weight: 2,
      tokenValue: 4,
      classification: "secondary",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/chores`,
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(JSON.parse(bodies[0])).toEqual({
      name: "Garage",
      description: "Park and sweep.",
      weight: 2,
      token_value: 4,
      classification: "secondary",
    });
  });
});

describe("updateChore", () => {
  it("PATCHes a classification and token value change to /chores/{id}", async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await updateChore(7, { classification: "tertiary", token_value: 6 });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/chores/7`,
      expect.objectContaining({ method: "PATCH", credentials: "include" }),
    );
    expect(JSON.parse(bodies[0])).toEqual({
      classification: "tertiary",
      token_value: 6,
    });
  });
});

describe("administrator token API", () => {
  it("GETs balances and filtered ledger pages", async () => {
    const { fetchMock } = captureFetch();

    await listTokenBalances();
    await listTokenTransactions({
      familyMemberId: 3,
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      transactionType: "chore_award",
      limit: 25,
      offset: 50,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/token-balances`,
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/token-transactions?limit=25&offset=50&family_member_id=3&start_date=2026-11-01&end_date=2026-11-30&transaction_type=chore_award`,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("reads and mutates the reward catalog with exact methods and bodies", async () => {
    const { fetchMock, calls } = captureFetch();

    await listRewards();
    await createReward({
      name: "Movie night",
      description: "Pick a film.",
      tokenCost: 5,
      isActive: true,
    });
    await updateReward(4, { name: "Renamed", is_active: false });
    await reorderRewards([3, 1, 2]);

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/rewards`,
      expect.objectContaining({ credentials: "include" }),
    );
    expect(calls[1].url).toBe(`${API_BASE_URL}/rewards`);
    expect(calls[1].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({
      name: "Movie night",
      description: "Pick a film.",
      token_cost: 5,
      is_active: true,
    });
    expect(calls[2].url).toBe(`${API_BASE_URL}/rewards/4`);
    expect(calls[2].init?.method).toBe("PATCH");
    expect(JSON.parse(String(calls[2].init?.body))).toEqual({
      name: "Renamed",
      is_active: false,
    });
    expect(calls[3].url).toBe(`${API_BASE_URL}/rewards/order`);
    expect(calls[3].init?.method).toBe("PUT");
    expect(JSON.parse(String(calls[3].init?.body))).toEqual({
      ordered_reward_ids: [3, 1, 2],
    });
  });

  it("POSTs token adjustments with child, signed amount, and reason", async () => {
    const { calls } = captureFetch(201);

    await createTokenAdjustment({
      familyMemberId: 2,
      amount: -4,
      reason: "Correction",
    });

    expect(calls[0].url).toBe(`${API_BASE_URL}/token-adjustments`);
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      family_member_id: 2,
      amount: -4,
      reason: "Correction",
    });
  });

  it("filters reward redemptions and posts every transition to its endpoint", async () => {
    const { fetchMock, calls } = captureFetch();

    await listRewardRedemptions({
      familyMemberId: 2,
      status: "pending",
      limit: 25,
      offset: 25,
    });
    await approveRewardRedemption(9);
    await rejectRewardRedemption(9, "Not this week");
    await fulfillRewardRedemption(9);
    await cancelRewardRedemption(9);
    await refundRewardRedemption(9);

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/reward-redemptions?limit=25&offset=25&family_member_id=2&status=pending`,
      expect.objectContaining({ credentials: "include" }),
    );
    const expected = [
      ["approval", "POST", undefined],
      ["rejection", "POST", { reason: "Not this week" }],
      ["fulfillment", "POST", undefined],
      ["cancellation", "POST", undefined],
      ["refund", "POST", undefined],
    ];
    expected.forEach(([action, method, body], index) => {
      const call = calls[index + 1];
      expect(call.url).toBe(
        `${API_BASE_URL}/reward-redemptions/9/${action}`,
      );
      expect(call.init?.method).toBe(method);
      if (body === undefined) {
        expect(call.init?.body).toBeUndefined();
      } else {
        expect(JSON.parse(String(call.init?.body))).toEqual(body);
      }
    });
  });
});

describe("minimum age payloads", () => {
  it("POSTs a minimum age on create and null when cleared", async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({}), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await createChore({
      name: "Bathroom",
      description: "Clean the bathroom.",
      weight: 1,
      tokenValue: 0,
      classification: "primary",
      minimumAge: 12,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/chores`,
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(JSON.parse(bodies[0]).minimum_age).toBe(12);

    await updateChore(3, { minimum_age: null });
    expect(JSON.parse(bodies[1])).toEqual({ minimum_age: null });
  });
});
