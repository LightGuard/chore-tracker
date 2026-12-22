import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL } from "../config/api";
import {
  getAvailableRewards,
  getRewardRedemptions,
  getTokenSummary,
  getTokenTransactions,
  requestReward,
} from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

function ok(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("child token API", () => {
  it("GETs the token summary from /family-members/{id}/tokens", async () => {
    const fetchMock = vi.fn(async () => ok({ balance: 3 }));
    vi.stubGlobal("fetch", fetchMock);

    await getTokenSummary(7);

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/family-members/7/tokens`,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("GETs token transactions with bounded pagination params", async () => {
    const fetchMock = vi.fn(async () => ok({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await getTokenTransactions(7, { limit: 20, offset: 40 });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/family-members/7/token-transactions?limit=20&offset=40`,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("GETs available rewards for the profile", async () => {
    const fetchMock = vi.fn(async () => ok({ rewards: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await getAvailableRewards(7);

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/family-members/7/available-rewards`,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("GETs child reward requests with pagination", async () => {
    const fetchMock = vi.fn(async () => ok({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await getRewardRedemptions(7, { limit: 50, offset: 0 });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/family-members/7/reward-redemptions?limit=50&offset=0`,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("POSTs a reward request to /family-members/{id}/reward-redemptions", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ id: 4 }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await requestReward({ familyMemberId: 7, rewardId: 2 });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/family-members/7/reward-redemptions`,
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ reward_id: 2 }),
      }),
    );
  });
});
