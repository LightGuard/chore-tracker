import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Reshaped } from "reshaped";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TokenRewardsManager } from "./TokenRewardsManager";
import type {
  AdminRedemptionStatus,
  AdminReward,
  AdminRewardRedemption,
  AdminTokenTransaction,
  FamilyMember,
  TokenBalance,
} from "./api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const MEMBERS: FamilyMember[] = [
  { id: 1, display_name: "Alex", is_active: true, date_of_birth: null },
  { id: 2, display_name: "Zoe", is_active: true, date_of_birth: null },
];

function reward(
  id: number,
  name: string,
  cost: number,
  options: { active?: boolean; description?: string } = {},
): AdminReward {
  return {
    id,
    name,
    description: options.description ?? `${name} description`,
    token_cost: cost,
    is_active: options.active ?? true,
    sort_order: id,
  };
}

function redemption(
  id: number,
  status: AdminRedemptionStatus,
  overrides: Partial<AdminRewardRedemption> = {},
): AdminRewardRedemption {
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
    approved_at:
      status === "approved" ||
      status === "fulfilled" ||
      status === "cancelled" ||
      status === "refunded"
        ? "2026-11-24T11:00:00Z"
        : null,
    rejected_at: status === "rejected" ? "2026-11-24T11:00:00Z" : null,
    fulfilled_at:
      status === "fulfilled" || status === "refunded"
        ? "2026-11-24T12:00:00Z"
        : null,
    cancelled_at: status === "cancelled" ? "2026-11-24T12:00:00Z" : null,
    refunded_at: status === "refunded" ? "2026-11-24T13:00:00Z" : null,
    decision_reason: null,
    decision_administrator_id: status === "pending" ? null : 1,
    events: [
      {
        id: id * 10,
        reward_redemption_id: id,
        from_status: null,
        to_status: "pending",
        administrator_id: null,
        administrator_email: null,
        reason: null,
        created_at: "2026-11-24T10:00:00Z",
      },
    ],
    ...overrides,
  };
}

function transaction(
  id: number,
  amount: number,
  type: AdminTokenTransaction["transaction_type"],
  activityDate: string,
  actor: { id: number; email: string } | null = null,
): AdminTokenTransaction {
  return {
    id,
    family_member_id: id % 2 === 0 ? 2 : 1,
    amount,
    transaction_type: type,
    description: `${type} row`,
    activity_date: activityDate,
    created_at: `${activityDate}T18:00:00Z`,
    source_type: type === "chore_award" ? "weekly_assignment" : null,
    source_id: type === "chore_award" ? "1" : null,
    actor_administrator_id: actor?.id ?? null,
    actor_administrator_email: actor?.email ?? null,
    balance_after: 5,
  };
}

type MockOptions = {
  balances?: TokenBalance[];
  rewards?: AdminReward[];
  redemptions?: AdminRewardRedemption[];
  transactions?: AdminTokenTransaction[];
  override?: (
    url: string,
    init: RequestInit | undefined,
    method: string,
  ) => Response | undefined;
};

function installAdminTokenFetch(options: MockOptions = {}) {
  const members = MEMBERS;
  const balances = options.balances ?? [
    { family_member_id: 1, display_name: "Alex", balance: 7 },
    { family_member_id: 2, display_name: "Zoe", balance: 2 },
  ];
  const rewards = options.rewards ?? [
    reward(1, "Movie night", 5),
    reward(2, "Ice cream", 3, { active: false }),
  ];
  const redemptions =
    options.redemptions ?? [redemption(1, "pending")];
  const transactions =
    options.transactions ?? [
      transaction(1, 5, "chore_award", "2026-11-20"),
      transaction(2, 4, "admin_adjustment", "2026-11-21", {
        id: 1,
        email: "admin@example.test",
      }),
    ];
  let nextRewardId = Math.max(...rewards.map((item) => item.id), 0) + 1;
  let nextTransactionId =
    Math.max(...transactions.map((item) => item.id), 0) + 1;
  const calls: Array<{ url: string; init?: RequestInit }> = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, init });
    const override = options.override?.(url, init, method);
    if (override) return override;

    if (url.endsWith("/token-balances")) return jsonResponse(balances);
    if (url.endsWith("/family-members")) return jsonResponse(members);
    if (url.endsWith("/rewards") && method === "GET") {
      return jsonResponse([...rewards].sort((a, b) => a.sort_order - b.sort_order));
    }
    if (url.endsWith("/rewards") && method === "POST") {
      const body = JSON.parse(String(init?.body));
      const created: AdminReward = {
        id: nextRewardId++,
        name: body.name,
        description: body.description,
        token_cost: body.token_cost,
        is_active: body.is_active,
        sort_order: Math.max(...rewards.map((item) => item.sort_order), -1) + 1,
      };
      rewards.push(created);
      return jsonResponse(created, 201);
    }
    if (url.endsWith("/rewards/order") && method === "PUT") {
      const body = JSON.parse(String(init?.body));
      const byId = new Map(rewards.map((item) => [item.id, item]));
      rewards.splice(
        0,
        rewards.length,
        ...body.ordered_reward_ids.map((id: number, index: number) => ({
          ...byId.get(id)!,
          sort_order: index,
        })),
      );
      return jsonResponse([...rewards]);
    }
    const rewardMatch = url.match(/\/rewards\/(\d+)$/);
    if (rewardMatch && method === "PATCH") {
      const item = rewards.find((entry) => entry.id === Number(rewardMatch[1]));
      if (!item) return jsonResponse({ detail: "Reward was not found" }, 404);
      Object.assign(item, JSON.parse(String(init?.body)));
      return jsonResponse(item);
    }
    if (url.includes("/token-transactions")) {
      const query = new URLSearchParams(url.split("?")[1] ?? "");
      let filtered = [...transactions];
      if (query.get("family_member_id")) {
        filtered = filtered.filter(
          (item) =>
            item.family_member_id === Number(query.get("family_member_id")),
        );
      }
      if (query.get("transaction_type")) {
        filtered = filtered.filter(
          (item) => item.transaction_type === query.get("transaction_type"),
        );
      }
      if (query.get("start_date")) {
        filtered = filtered.filter(
          (item) => item.activity_date >= String(query.get("start_date")),
        );
      }
      if (query.get("end_date")) {
        filtered = filtered.filter(
          (item) => item.activity_date <= String(query.get("end_date")),
        );
      }
      const limit = Number(query.get("limit") ?? 50);
      const offset = Number(query.get("offset") ?? 0);
      return jsonResponse({
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
      });
    }
    if (
      url.includes("/reward-redemptions") &&
      method === "GET" &&
      !url.match(/\/reward-redemptions\/\d+/)
    ) {
      const query = new URLSearchParams(url.split("?")[1] ?? "");
      let filtered = [...redemptions];
      if (query.get("family_member_id")) {
        filtered = filtered.filter(
          (item) =>
            item.family_member_id === Number(query.get("family_member_id")),
        );
      }
      if (query.get("status")) {
        filtered = filtered.filter(
          (item) => item.status === query.get("status"),
        );
      }
      const limit = Number(query.get("limit") ?? 50);
      const offset = Number(query.get("offset") ?? 0);
      return jsonResponse({
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
      });
    }
    const transitionMatch = url.match(
      /\/reward-redemptions\/(\d+)\/(approval|rejection|fulfillment|cancellation|refund)$/,
    );
    if (transitionMatch && method === "POST") {
      const item = redemptions.find(
        (entry) => entry.id === Number(transitionMatch[1]),
      );
      if (!item) {
        return jsonResponse({ detail: "Reward redemption was not found" }, 404);
      }
      const action = transitionMatch[2];
      const nextStatus: Record<string, AdminRedemptionStatus> = {
        approval: "approved",
        rejection: "rejected",
        fulfillment: "fulfilled",
        cancellation: "cancelled",
        refund: "refunded",
      };
      item.status = nextStatus[action];
      if (action === "rejection") {
        item.decision_reason = JSON.parse(String(init?.body)).reason;
      }
      return jsonResponse(item);
    }
    if (url.endsWith("/token-adjustments") && method === "POST") {
      const body = JSON.parse(String(init?.body));
      const balance = balances.find(
        (entry) => entry.family_member_id === body.family_member_id,
      );
      const previous = balance?.balance ?? 0;
      const newBalance = previous + body.amount;
      if (newBalance < 0) {
        return jsonResponse({ detail: "Not enough tokens" }, 409);
      }
      if (balance) balance.balance = newBalance;
      const created: AdminTokenTransaction = {
        id: nextTransactionId++,
        family_member_id: body.family_member_id,
        amount: body.amount,
        transaction_type: "admin_adjustment",
        description: body.reason,
        activity_date: "2026-11-25",
        created_at: "2026-11-25T12:00:00Z",
        source_type: null,
        source_id: null,
        actor_administrator_id: 1,
        actor_administrator_email: "admin@example.test",
        balance_after: newBalance,
      };
      transactions.push(created);
      return jsonResponse(
        {
          transaction: created,
          previous_balance: previous,
          new_balance: newBalance,
          reason: body.reason,
        },
        201,
      );
    }
    return jsonResponse({ detail: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls, state: { balances, rewards, redemptions, transactions } };
}

function renderManager(onSessionExpired = vi.fn()) {
  render(
    <Reshaped theme="slate">
      <TokenRewardsManager onSessionExpired={onSessionExpired} />
    </Reshaped>,
  );
  return onSessionExpired;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TokenRewardsManager", () => {
  it("renders balances, filtered ledger, reward catalog, and requests", async () => {
    const { fetchMock } = installAdminTokenFetch();
    renderManager();

    expect(
      await screen.findByRole("heading", { name: "Household token economy" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("list", { name: "Active token balances" }),
    ).toHaveTextContent("Alex");
    expect(screen.getByText("7 tokens")).toBeInTheDocument();

    expect(await screen.findByRole("heading", { name: "Reward catalog" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Reward Movie night" })).toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();

    expect(
      await screen.findByRole("heading", { name: "Reward requests" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Reward request 1" }),
    ).toHaveTextContent("Pending");

    expect(
      await screen.findByRole("list", { name: "Token ledger history" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("chore_award row").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Filter ledger by child"), {
      target: { value: "2" },
    });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes("family_member_id=2"),
        ),
      ).toBe(true),
    );
    fireEvent.change(screen.getByLabelText("Filter ledger by transaction type"), {
      target: { value: "chore_award" },
    });
    fireEvent.change(screen.getByLabelText("Start activity date"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(screen.getByLabelText("End activity date"), {
      target: { value: "2026-11-30" },
    });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url]) =>
            String(url).includes("transaction_type=chore_award") &&
            String(url).includes("start_date=2026-11-01") &&
            String(url).includes("end_date=2026-11-30"),
        ),
      ).toBe(true),
    );
  });

  it("validates and creates a reward from the catalog", async () => {
    const { fetchMock, calls } = installAdminTokenFetch();
    renderManager();

    await screen.findByRole("article", { name: "Reward Movie night" });
    const nameInput = screen.getByLabelText("Reward name");
    const costInput = screen.getByLabelText("Reward cost (tokens)");
    const descriptionInput = screen.getByLabelText("Reward description");
    const createButton = screen.getByRole("button", { name: "Create reward" });

    fireEvent.change(nameInput, { target: { value: "   " } });
    fireEvent.click(createButton);
    expect(
      screen.getByText("Reward name must not be blank."),
    ).toBeInTheDocument();
    fireEvent.change(nameInput, { target: { value: "New reward" } });
    for (const invalidCost of ["0", "-2", "2.5", ""]) {
      fireEvent.change(costInput, { target: { value: invalidCost } });
      fireEvent.click(createButton);
      expect(
        screen.getByText(
          "Reward cost must be a whole number that is 1 or more.",
        ),
      ).toBeInTheDocument();
    }
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/rewards") && init?.method === "POST",
      ),
    ).toBe(false);

    fireEvent.change(costInput, { target: { value: "9" } });
    fireEvent.change(descriptionInput, { target: { value: "Something fun." } });
    fireEvent.click(createButton);
    await screen.findByRole("article", { name: "Reward New reward" });
    expect(
      calls.some(
        (call) =>
          call.url.endsWith("/rewards") &&
          call.init?.method === "POST" &&
          JSON.parse(String(call.init.body)).token_cost === 9 &&
          JSON.parse(String(call.init.body)).description === "Something fun.",
      ),
    ).toBe(true);
  }, 10_000);

  it("edits and deactivates a reward", async () => {
    const { calls } = installAdminTokenFetch();
    renderManager();

    const movie = await screen.findByRole("article", {
      name: "Reward Movie night",
    });
    fireEvent.change(within(movie).getByLabelText("Reward name for Movie night"), {
      target: { value: "Family movie" },
    });
    fireEvent.change(within(movie).getByLabelText("Reward cost for Movie night"), {
      target: { value: "6" },
    });
    fireEvent.click(within(movie).getByRole("button", { name: "Save reward" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/rewards/1") &&
            call.init?.method === "PATCH" &&
            JSON.parse(String(call.init.body)).name === "Family movie" &&
            JSON.parse(String(call.init.body)).token_cost === 6,
        ),
      ).toBe(true),
    );

    const updatedMovie = await screen.findByRole("article", {
      name: "Reward Family movie",
    });
    fireEvent.click(
      within(updatedMovie).getByRole("button", { name: "Deactivate reward" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/rewards/1") &&
            call.init?.method === "PATCH" &&
            JSON.parse(String(call.init.body)).is_active === false,
        ),
      ).toBe(true),
    );
  });

  it("reorders the reward catalog", async () => {
    const { calls } = installAdminTokenFetch({
      rewards: [
        reward(1, "Movie night", 5),
        reward(2, "Ice cream", 3),
        reward(3, "New reward", 9),
      ],
    });
    renderManager();

    const firstReward = await screen.findByRole("article", {
      name: "Reward Movie night",
    });
    fireEvent.click(
      within(firstReward).getAllByRole("button", { name: "Move down" })[0],
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/rewards/order") &&
            call.init?.method === "PUT" &&
            JSON.stringify(JSON.parse(String(call.init.body))) ===
              JSON.stringify({ ordered_reward_ids: [2, 1, 3] }),
        ),
      ).toBe(true),
    );
  });

  it("requires a rejection explanation and runs every redemption transition", async () => {
    const { calls } = installAdminTokenFetch({
      redemptions: [
        redemption(1, "pending", { reward_name: "Pending reward" }),
        redemption(2, "pending", { reward_name: "Reject me" }),
        redemption(3, "approved", { reward_name: "Approved fulfill" }),
        redemption(4, "approved", { reward_name: "Approved cancel" }),
        redemption(5, "fulfilled", { reward_name: "Fulfilled refund" }),
      ],
    });
    renderManager();

    const pendingRow = await screen.findByRole("article", {
      name: "Reward request 1",
    });
    expect(pendingRow).toHaveTextContent("Approving charges 5 tokens.");
    expect(pendingRow).toHaveTextContent(
      "Rejecting does not charge tokens.",
    );
    fireEvent.click(within(pendingRow).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/reward-redemptions/1/approval") &&
            call.init?.method === "POST",
        ),
      ).toBe(true),
    );
    expect(
      await screen.findByText("Approved Pending reward for Alex."),
    ).toBeInTheDocument();

    const rejectRow = screen.getByRole("article", { name: "Reward request 2" });
    const rejectButton = within(rejectRow).getByRole("button", {
      name: "Reject",
    });
    expect(rejectButton).toBeDisabled();
    fireEvent.change(within(rejectRow).getByLabelText("Rejection explanation"), {
      target: { value: "  Not this week  " },
    });
    expect(rejectButton).toBeEnabled();
    fireEvent.click(rejectButton);
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/reward-redemptions/2/rejection") &&
            call.init?.method === "POST" &&
            JSON.parse(String(call.init.body)).reason === "Not this week",
        ),
      ).toBe(true),
    );

    const fulfillRow = screen.getByRole("article", { name: "Reward request 3" });
    expect(fulfillRow).toHaveTextContent("Fulfilling does not charge again.");
    fireEvent.click(within(fulfillRow).getByRole("button", { name: "Fulfill" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/reward-redemptions/3/fulfillment") &&
            call.init?.method === "POST",
        ),
      ).toBe(true),
    );

    const cancelRow = screen.getByRole("article", { name: "Reward request 4" });
    expect(cancelRow).toHaveTextContent("Cancelling refunds 5 tokens once.");
    fireEvent.click(
      within(cancelRow).getByRole("button", { name: "Cancel and refund" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/reward-redemptions/4/cancellation") &&
            call.init?.method === "POST",
        ),
      ).toBe(true),
    );

    const refundRow = screen.getByRole("article", { name: "Reward request 5" });
    expect(refundRow).toHaveTextContent("Refunding returns 5 tokens once.");
    fireEvent.click(within(refundRow).getByRole("button", { name: "Refund" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/reward-redemptions/5/refund") &&
            call.init?.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("filters the redemption queue and handles stale 409 errors without implying success", async () => {
    let redemptionsCalls = 0;
    const { calls } = installAdminTokenFetch({
      redemptions: [redemption(1, "pending")],
      override: (url, _init, method) => {
        if (
          url.includes("/reward-redemptions") &&
          method === "GET" &&
          !url.match(/\/reward-redemptions\/\d+/)
        ) {
          redemptionsCalls += 1;
          return jsonResponse({
            items: [redemption(1, "pending")],
            total: 1,
            limit: 25,
            offset: 0,
          });
        }
        if (url.endsWith("/reward-redemptions/1/approval") && method === "POST") {
          return jsonResponse(
            { detail: "That redemption cannot change from its current status" },
            409,
          );
        }
        return undefined;
      },
    });
    renderManager();

    await screen.findByRole("article", { name: "Reward request 1" });
    fireEvent.change(screen.getByLabelText("Filter requests by child"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("Filter requests by status"), {
      target: { value: "pending" },
    });
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.includes("family_member_id=1") &&
            call.url.includes("status=pending"),
        ),
      ).toBe(true),
    );
    const beforeFailure = redemptionsCalls;
    fireEvent.click(
      within(screen.getByRole("article", { name: "Reward request 1" })).getByRole(
        "button",
        { name: "Approve" },
      ),
    );
    expect(
      await screen.findByText(
        "That redemption cannot change from its current status",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Approved .* for Alex/),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(redemptionsCalls).toBeGreaterThan(beforeFailure));
  });

  it("requires confirmation for adjustments, traps focus, supports Escape, and shows returned balances after commit", async () => {
    const { fetchMock, calls } = installAdminTokenFetch({
      balances: [{ family_member_id: 1, display_name: "Alex", balance: 7 }],
    });
    renderManager();

    await screen.findByRole("heading", { name: "Manual token adjustment" });
    const review = screen.getByRole("button", { name: "Review adjustment" });

    fireEvent.click(review);
    expect(
      await screen.findByText("Choose a child before reviewing an adjustment."),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Child"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Token amount"), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Correction" },
    });
    fireEvent.click(review);
    expect(
      await screen.findByText("Amount must be a whole number that is 1 or more."),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Token amount"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "   " },
    });
    fireEvent.click(review);
    expect(
      await screen.findByText("Reason is required before adjusting tokens."),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/token-adjustments"),
      ),
    ).toBe(false);

    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "  Correction  " },
    });
    fireEvent.click(screen.getByLabelText("Deduct tokens"));
    review.focus();
    fireEvent.click(review);

    const dialog = await screen.findByRole("dialog", {
      name: "Confirm token adjustment",
    });
    expect(dialog).toHaveTextContent("Alex");
    expect(dialog).toHaveTextContent("-5 tokens");
    expect(dialog).toHaveTextContent("Reason: Correction");
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/token-adjustments"),
      ),
    ).toBe(false);

    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    const confirm = within(dialog).getByRole("button", {
      name: "Confirm adjustment",
    });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(cancel).toHaveFocus();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Confirm token adjustment" }),
      ).not.toBeInTheDocument(),
    );
    expect(review).toHaveFocus();
    expect(
      screen.queryByText(/Adjustment saved/),
    ).not.toBeInTheDocument();

    fireEvent.click(review);
    const reopened = await screen.findByRole("dialog", {
      name: "Confirm token adjustment",
    });
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Confirm adjustment" }),
    );

    expect(
      await screen.findByText(
        /Adjustment saved for Alex: previous balance 7 tokens, new balance 2 tokens \(-5 tokens\)\./,
      ),
    ).toBeInTheDocument();
    expect(
      calls.some(
        (call) =>
          call.url.endsWith("/token-adjustments") &&
          call.init?.method === "POST" &&
          JSON.stringify(JSON.parse(String(call.init.body))) ===
            JSON.stringify({
              family_member_id: 1,
              amount: -5,
              reason: "Correction",
            }),
      ),
    ).toBe(true);
    expect(
      await waitFor(() => {
        expect(screen.getByText("2 tokens")).toBeInTheDocument();
        return true;
      }),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith("/token-balances"),
      ).length,
    ).toBeGreaterThan(1);
  });

  it("shows a 409 adjustment error and refreshes without success", async () => {
    let balanceCalls = 0;
    installAdminTokenFetch({
      balances: [{ family_member_id: 1, display_name: "Alex", balance: 1 }],
      override: (url, _init, method) => {
        if (url.endsWith("/token-balances")) {
          balanceCalls += 1;
          return jsonResponse([
            { family_member_id: 1, display_name: "Alex", balance: 1 },
          ]);
        }
        if (url.endsWith("/token-adjustments") && method === "POST") {
          return jsonResponse({ detail: "Not enough tokens" }, 409);
        }
        return undefined;
      },
    });
    renderManager();

    await screen.findByRole("heading", { name: "Manual token adjustment" });
    fireEvent.change(screen.getByLabelText("Child"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Token amount"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Too much" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review adjustment" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Confirm token adjustment",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm adjustment" }),
    );

    expect(await screen.findByText("Not enough tokens")).toBeInTheDocument();
    expect(screen.queryByText(/Adjustment saved/)).not.toBeInTheDocument();
    await waitFor(() => expect(balanceCalls).toBeGreaterThan(1));
  });

  it("notifies the shell on session expiry and shows load failures with retry", async () => {
    let rewardAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/token-balances")) return jsonResponse([]);
        if (url.endsWith("/family-members")) return jsonResponse(MEMBERS);
        if (url.includes("/token-transactions")) {
          return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 });
        }
        if (url.includes("/reward-redemptions")) {
          return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 });
        }
        if (url.endsWith("/rewards")) {
          rewardAttempts += 1;
          return jsonResponse({ detail: "Reward service unavailable" }, 500);
        }
        return jsonResponse({ detail: "Not found" }, 404);
      }),
    );
    renderManager();
    expect(
      await screen.findByText("Reward service unavailable"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rewardAttempts).toBeGreaterThanOrEqual(2));
    cleanup();

    const onSessionExpired = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/token-balances")) {
          return jsonResponse({ detail: "Authentication required" }, 401);
        }
        if (url.endsWith("/family-members")) return jsonResponse(MEMBERS);
        if (url.endsWith("/rewards")) return jsonResponse([]);
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 });
      }),
    );
    render(
      <Reshaped theme="slate">
        <TokenRewardsManager onSessionExpired={onSessionExpired} />
      </Reshaped>,
    );
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled());
  });
});
