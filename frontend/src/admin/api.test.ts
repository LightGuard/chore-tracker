import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL } from "../config/api";
import { createChore, markReportEntryRewarded, updateChore } from "./api";

const REWARD = {
  rewarded_at: "2026-11-26T15:30:00Z",
  rewarded_by: {
    administrator_id: 1,
    email: "admin@example.test",
  },
};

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
  it("POSTs the classification to /chores", async () => {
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
      classification: "secondary",
    });
  });
});

describe("updateChore", () => {
  it("PATCHes a classification change to /chores/{id}", async () => {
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

    await updateChore(7, { classification: "tertiary" });

    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/chores/7`,
      expect.objectContaining({ method: "PATCH", credentials: "include" }),
    );
    expect(JSON.parse(bodies[0])).toEqual({ classification: "tertiary" });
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
