import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Reshaped } from "reshaped";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TokenHistory } from "./TokenHistory";
import type { TokenTransactionPage } from "./api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function transaction(
  id: number,
  amount: number,
  transactionType: TokenTransactionPage["items"][number]["transaction_type"],
  description: string,
  activityDate: string,
  balanceAfter: number,
) {
  return {
    id,
    family_member_id: 1,
    amount,
    transaction_type: transactionType,
    description,
    activity_date: activityDate,
    created_at: `${activityDate}T18:00:00Z`,
    source_type: null,
    source_id: null,
    actor_administrator_id: null,
    actor_administrator_email: null,
    balance_after: balanceAfter,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TokenHistory", () => {
  it("shows a loading state while transactions are fetched", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    render(
      <Reshaped theme="slate">
        <TokenHistory familyMemberId={1} displayName="Alex" />
      </Reshaped>,
    );
    expect(
      screen.getByRole("progressbar", { name: "Loading token history" }),
    ).toBeInTheDocument();
  });

  it("renders newest-first signed rows, activity dates, balances, and paging", async () => {
    const pageOne: TokenTransactionPage = {
      items: [
        transaction(3, 5, "chore_award", "Kitchen completed", "2026-11-25", 12),
        transaction(
          2,
          -4,
          "reward_redemption",
          "Reward redeemed: Movie night",
          "2026-11-24",
          7,
        ),
      ],
      total: 3,
      limit: 2,
      offset: 0,
    };
    const pageTwo: TokenTransactionPage = {
      items: [
        transaction(1, 7, "admin_adjustment", "Birthday bonus", "2026-11-23", 11),
      ],
      total: 3,
      limit: 2,
      offset: 2,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return url.includes("offset=2")
        ? jsonResponse(pageTwo)
        : jsonResponse(pageOne);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <Reshaped theme="slate">
        <TokenHistory familyMemberId={1} displayName="Alex" />
      </Reshaped>,
    );

    expect(
      await screen.findByRole("heading", { name: "Token history" }),
    ).toBeInTheDocument();
    const list = screen.getByRole("list", {
      name: "Token transactions for Alex",
    });
    const rows = list.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("+5 tokens");
    expect(rows[0]).toHaveTextContent("Chore award");
    expect(rows[0]).toHaveTextContent("Kitchen completed");
    expect(rows[0]).toHaveTextContent("Balance after: 12 tokens");
    expect(rows[0].querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-11-25",
    );
    expect(rows[1]).toHaveTextContent("-4 tokens");
    expect(rows[1]).toHaveTextContent("Reward redemption");

    fireEvent.click(screen.getByRole("button", { name: "Load more history" }));

    await waitFor(() =>
      expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(3),
    );
    expect(screen.getByText("Birthday bonus")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "/family-members/1/token-transactions?limit=20&offset=2",
      ),
      expect.anything(),
    );
    expect(
      screen.queryByRole("button", { name: "Load more history" }),
    ).not.toBeInTheDocument();
  });

  it("shows an empty state, an error state with retry, and load-more failures", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse({ detail: "Token ledger unavailable" }, 500);
        }
        if (attempts === 2) {
          return jsonResponse({
            items: [],
            total: 0,
            limit: 20,
            offset: 0,
          });
        }
        return jsonResponse({
          items: [
            transaction(1, 2, "chore_award", "Kitchen completed", "2026-11-25", 2),
          ],
          total: 2,
          limit: 20,
          offset: 0,
        });
      }),
    );

    const { unmount } = render(
      <Reshaped theme="slate">
        <TokenHistory familyMemberId={1} />
      </Reshaped>,
    );

    expect(
      await screen.findByText("Token ledger unavailable"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText("No token history yet"),
    ).toBeInTheDocument();
    unmount();

    render(
      <Reshaped theme="slate">
        <TokenHistory familyMemberId={1} />
      </Reshaped>,
    );
    expect(await screen.findByText("Kitchen completed")).toBeInTheDocument();
  });

  it("shows a load-more error without losing the first page", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return jsonResponse({
            items: [
              transaction(
                2,
                3,
                "chore_award",
                "Kitchen completed",
                "2026-11-25",
                3,
              ),
            ],
            total: 2,
            limit: 20,
            offset: 0,
          });
        }
        return jsonResponse({ detail: "More history failed" }, 500);
      }),
    );

    render(
      <Reshaped theme="slate">
        <TokenHistory familyMemberId={1} />
      </Reshaped>,
    );
    expect(await screen.findByText("Kitchen completed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more history" }));
    expect(
      await screen.findByText("More history failed"),
    ).toBeInTheDocument();
    expect(screen.getByText("Kitchen completed")).toBeInTheDocument();
  });
});
