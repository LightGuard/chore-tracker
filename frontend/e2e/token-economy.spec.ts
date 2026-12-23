import { expect, test, type Browser, type Page } from "@playwright/test";
import { resetFixture, selectChild, switchChild } from "./test-control";
import { enableVirtualAuthenticator } from "./web-authn";

const BASE_URL = "http://localhost:5174";
const FIRST_ADMIN = "first@example.test";
const E2E_TODAY = "2026-11-09";

type TokenFixture = {
  members: Record<string, number>;
  chores: Record<string, number>;
  rewards: Record<string, number>;
  assignments: Record<
    string,
    { assignment_id: number; items: number[]; old_assignment_id?: number; old_items?: number[] }
  >;
};

async function resetTokenFixture(playwright: {
  request: {
    newContext(options: { baseURL: string }): Promise<{
      post(path: string): Promise<{ ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<unknown> }>;
      dispose(): Promise<void>;
    }>;
  };
}): Promise<TokenFixture> {
  const request = await playwright.request.newContext({ baseURL: BASE_URL });
  try {
    const response = await request.post("/api/__test__/scenario/tokens");
    if (!response.ok()) {
      throw new Error(
        `Token fixture reset failed: ${response.status()} ${await response.text()}`,
      );
    }
    return (await response.json()) as TokenFixture;
  } finally {
    await request.dispose();
  }
}

async function setupAdmin(browser: Browser) {
  const context = await browser.newContext({ baseURL: BASE_URL });
  const page = await context.newPage();
  await enableVirtualAuthenticator(page);
  await page.goto("/admin");
  const setup = page.getByRole("region", {
    name: "Initial administrator setup",
  });
  await expect(setup).toBeVisible();
  await setup.getByLabel("Administrator email").fill(FIRST_ADMIN);
  await setup
    .getByRole("button", { name: "Create administrator and register passkey" })
    .click();
  await expect(
    page.getByRole("heading", { name: `Signed in as ${FIRST_ADMIN}` }),
  ).toBeVisible();
  return { context, page };
}

async function adminJson(page: Page, path: string, init?: { method?: string; data?: unknown; origin?: string }) {
  const headers: Record<string, string> = {};
  if (init?.origin) headers.Origin = init.origin;
  else if (init?.origin === undefined && (init?.method ?? "GET") !== "GET") {
    headers.Origin = BASE_URL;
  }
  return page.request.fetch(path, {
    method: init?.method ?? "GET",
    headers,
    ...(init?.data !== undefined ? { data: init.data as object } : {}),
  });
}

async function tokenSummary(page: Page, memberName: string) {
  const fixture = await page.request.get("/api/family-members/active");
  const members = (await fixture.json()) as Array<{
    id: number;
    display_name: string;
  }>;
  const member = members.find((entry) => entry.display_name === memberName);
  if (!member) throw new Error(`Missing member ${memberName}`);
  const response = await page.request.get(
    `/api/family-members/${member.id}/tokens`,
  );
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<{
    family_member_id: number;
    display_name: string;
    balance: number;
    tokens_earned_this_week: number;
  }>;
}

test.describe.serial("token economy end-to-end", () => {
  test("configures chore token values and rewards, generates assignments, and awards a completed chore", async ({
    browser,
    playwright,
  }) => {
    await resetFixture(playwright, "/api/__test__/scenario/rotation");
    const { context, page } = await setupAdmin(browser);

    const choreRegion = page.getByRole("region", { name: "Chore catalog" });
    await expect(choreRegion).toBeVisible();
    for (const [index, name, tokenValue] of [
      [1, "Bathroom", "3"],
      [2, "Kitchen", "2"],
      [3, "Yard", "1"],
    ] as const) {
      await choreRegion
        .getByLabel("Choose chore")
        .selectOption({ label: `${index}. ${name}` });
      const card = choreRegion.getByRole("article", { name: `Chore ${name}` });
      await expect(card).toBeVisible();
      await card.getByLabel("Token value").fill(tokenValue);
      await card.getByRole("button", { name: "Save chore details" }).click();
    }
    await expect
      .poll(async () => {
        const response = await page.request.get("/api/chores");
        const chores = (await response.json()) as Array<{
          name: string;
          token_value: number;
        }>;
        return chores
          .map((chore) => [chore.name, chore.token_value])
          .sort();
      })
      .toEqual([
        ["Bathroom", 3],
        ["Kitchen", 2],
        ["Yard", 1],
      ]);

    await page
      .getByRole("link", { name: "Tokens & rewards", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Household token economy" }),
    ).toBeVisible();
    const catalog = page.getByRole("region", { name: "Reward catalog" });
    await catalog.getByLabel("Reward name").fill("Movie night");
    await catalog.getByLabel("Reward description").fill("Pick a film.");
    await catalog.getByLabel("Reward cost (tokens)").fill("2");
    await catalog.getByRole("button", { name: "Create reward" }).click();
    await expect(
      page.getByRole("article", { name: "Reward Movie night" }),
    ).toBeVisible();

    await page.getByRole("link", { name: /Weekly assignments/ }).click();
    const assignments = page.getByRole("region", {
      name: "Weekly assignments",
    });
    await assignments.getByLabel("Target week").fill(E2E_TODAY);
    await assignments
      .getByRole("button", { name: "Generate assignments" })
      .click();
    await expect(assignments.getByText("Assignments generated")).toBeVisible();

    await page.goto("/");
    await selectChild(page, "Alex");
    await expect(
      page.getByRole("heading", { level: 2, name: "Bathroom" }),
    ).toBeVisible();
    await page.getByText("Clean sink", { exact: true }).click();
    await expect(page.getByText("All done for today")).toBeVisible();
    await expect.poll(async () => (await tokenSummary(page, "Alex")).balance).toBe(3);

    await page.getByRole("button", { name: "Rewards" }).click();
    await expect(
      page.getByRole("heading", { name: "Tokens & rewards for Alex" }),
    ).toBeVisible();
    await expect(page.locator(".token-balance-figure strong")).toHaveText("3 tokens");
    const movieReward = page.getByRole("listitem", { name: "Movie night" });
    await expect(
      movieReward.getByRole("button", { name: "Request reward" }),
    ).toBeEnabled();

    await context.close();
  });

  test("awards exactly once per day for completions and claims, keeps old snapshots ineligible, and shows the balance", async ({
    browser,
    playwright,
  }) => {
    const fixture = await resetTokenFixture(playwright);
    const context = await browser.newContext({ baseURL: BASE_URL });
    const page = await context.newPage();
    await page.goto("/");
    await selectChild(page, "Alex");
    await expect(
      page.getByRole("heading", { level: 2, name: "Kitchen" }),
    ).toBeVisible();

    const reportBefore = await (
      await page.request.get("/api/__test__/report/2026-11-02")
    ).json();

    await page.getByText("Wipe counters", { exact: true }).click();
    await expect(page.getByText("All done for today")).toBeVisible();
    await expect.poll(async () => (await tokenSummary(page, "Alex")).balance).toBe(2);
    const transactionsAfterFirst = await (
      await page.request.get("/api/family-members/1/token-transactions")
    ).json();
    expect(transactionsAfterFirst.total).toBe(1);
    expect(transactionsAfterFirst.items[0]).toMatchObject({
      amount: 2,
      transaction_type: "chore_award",
      source_type: "weekly_assignment",
      source_id: String(fixture.assignments.Alex.assignment_id),
      activity_date: E2E_TODAY,
    });

    // Uncheck, recheck, retry: no additional ledger rows are created.
    await page.getByText("Wipe counters", { exact: true }).click();
    await page.getByText("Wipe counters", { exact: true }).click();
    await expect
      .poll(async () => (await tokenSummary(page, "Alex")).balance)
      .toBe(2);
    const countsAfterRecheck = await (
      await page.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterRecheck.token_transactions).toBe(1);

    // A pre-token assignment snapshot stays permanently ineligible.
    const oldAssignment = fixture.assignments.Sam;
    const oldCompletion = await page.request.put(
      `/api/family-members/${fixture.members.Sam}/assignments/${oldAssignment.old_assignment_id}/checklist-items/${oldAssignment.old_items?.[0]}/completion`,
      { data: { completion_date: "2026-11-03", is_completed: true } },
    );
    expect(oldCompletion.ok()).toBeTruthy();
    const countsAfterOld = await (
      await page.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterOld.token_transactions).toBe(1);
    expect((await tokenSummary(page, "Sam")).balance).toBe(0);
    const reportAfter = await (
      await page.request.get("/api/__test__/report/2026-11-02")
    ).json();
    expect(reportAfter).toEqual(reportBefore);
    expect(countsAfterOld.weekly_report_rewards).toBe(0);

    await switchChild(page, "Sam");
    await page.getByText("Clean sink", { exact: true }).click();
    await expect.poll(async () => (await tokenSummary(page, "Sam")).balance).toBe(3);
    const laundryRow = page
      .locator(".chore-claims-item")
      .filter({ hasText: "Laundry" });
    await laundryRow.getByRole("button", { name: "Claim" }).click();
    await page.getByRole("button", { name: "Confirm claim" }).click();
    await page.getByText("Mark done", { exact: true }).click();
    await expect.poll(async () => (await tokenSummary(page, "Sam")).balance).toBe(8);
    const samStats = await (
      await page.request.get(
        `/api/family-members/${fixture.members.Sam}/derived-stats`,
      )
    ).json();
    expect(samStats.current_week.xp).toBe(20);

    // After 20:00 Alex takes over Riley's undone Yard chore and earns its tokens.
    const hourResponse = await page.request.post("/api/__test__/hour", {
      data: { hour: 21 },
    });
    expect(hourResponse.ok()).toBeTruthy();
    await switchChild(page, "Alex");
    const yardRow = page
      .locator(".chore-claims-item")
      .filter({ hasText: "Yard" });
    await expect(yardRow).toContainText("Riley's unfinished chore");
    await yardRow.getByRole("button", { name: "Claim" }).click();
    await page.getByRole("button", { name: "Confirm claim" }).click();
    await page.getByText("Mark done", { exact: true }).click();
    await expect.poll(async () => (await tokenSummary(page, "Alex")).balance).toBe(6);

    const countsAfterTakeover = await (
      await page.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterTakeover.token_transactions).toBe(4);
    expect(countsAfterTakeover.weekly_report_rewards).toBe(0);
    expect(
      await (await page.request.get("/api/__test__/report/2026-11-02")).json(),
    ).toEqual(reportBefore);

    const originalChildCompletion = await page.request.put(
      `/api/family-members/${fixture.members.Riley}/assignments/${fixture.assignments.Riley.assignment_id}/checklist-items/${fixture.assignments.Riley.items[0]}/completion`,
      { data: { completion_date: E2E_TODAY, is_completed: true } },
    );
    expect(originalChildCompletion.status()).toBe(409);
    expect(
      await (
        await page.request.get("/api/family-members/3/token-transactions")
      ).json(),
    ).toMatchObject({ total: 0 });
    expect((await tokenSummary(page, "Riley")).balance).toBe(0);

    await page.getByRole("button", { name: "Rewards" }).click();
    await expect(
      page.getByRole("heading", { name: "Tokens & rewards for Alex" }),
    ).toBeVisible();
    await expect(page.locator(".token-balance-figure strong")).toHaveText("6 tokens");
    await expect(page.locator(".token-balance-card")).toContainText(
      "Earned this week: 6 tokens",
    );
    await expect(
      page.getByRole("list", { name: "Token transactions for Alex" }),
    ).toContainText("+4 tokens");
    await expect(
      page.getByRole("list", { name: "Token transactions for Alex" }),
    ).toContainText("+2 tokens");

    await context.close();
  });

  test("requests a reward without deduction, rejects without charge, then approves once and fulfills without charge", async ({
    browser,
    playwright,
  }) => {
    const fixture = await resetTokenFixture(playwright);
    const childContext = await browser.newContext({ baseURL: BASE_URL });
    const childPage = await childContext.newPage();
    await childPage.goto("/");
    await selectChild(childPage, "Sam");
    await childPage.getByText("Clean sink", { exact: true }).click();
    await expect
      .poll(async () => (await tokenSummary(childPage, "Sam")).balance)
      .toBe(3);
    await childPage.getByRole("button", { name: "Rewards" }).click();
    const iceCream = childPage.getByRole("listitem", { name: "Ice cream" });
    await iceCream.getByRole("button", { name: "Request reward" }).click();
    await expect(
      childPage.getByText("Waiting for an administrator."),
    ).toBeVisible();
    expect((await tokenSummary(childPage, "Sam")).balance).toBe(3);
    const countsAfterRequest = await (
      await childPage.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterRequest.token_transactions).toBe(1);

    const { context: adminContext, page: adminPage } = await setupAdmin(browser);
    await adminPage.goto("/admin/tokens");
    await expect(
      adminPage.getByRole("heading", { name: "Household token economy" }),
    ).toBeVisible();

    const pendingRow = adminPage
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Pending" })
      .filter({ hasText: "Ice cream" });
    const rejectButton = pendingRow.getByRole("button", { name: "Reject" });
    await expect(rejectButton).toBeDisabled();
    await pendingRow.getByLabel("Rejection explanation").fill("Not today");
    await rejectButton.click();
    await expect(
      adminPage.getByText("Rejected Ice cream for Sam."),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await (
              await adminPage.request.get(
                "/api/reward-redemptions?status=rejected",
              )
            ).json()
          ).items.length,
      )
      .toBe(1);
    expect((await tokenSummary(childPage, "Sam")).balance).toBe(3);
    expect(
      (await (await childPage.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(1);

    // A resolved request does not block a new request.
    await childPage.reload();
    await selectChild(childPage, "Sam");
    await childPage.getByRole("button", { name: "Rewards" }).click();
    const iceCreamAgain = childPage.getByRole("listitem", { name: "Ice cream" });
    await iceCreamAgain.getByRole("button", { name: "Request reward" }).click();
    await expect(
      childPage.getByText("Waiting for an administrator."),
    ).toBeVisible();
    expect((await tokenSummary(childPage, "Sam")).balance).toBe(3);

    await adminPage.reload();
    await expect(
      adminPage.getByRole("heading", { name: "Household token economy" }),
    ).toBeVisible();
    const newPending = adminPage
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Pending" })
      .filter({ hasText: "Ice cream" });
    await newPending.getByRole("button", { name: "Approve" }).click();
    await expect(
      adminPage.getByText("Approved Ice cream for Sam."),
    ).toBeVisible();
    await expect.poll(async () => (await tokenSummary(childPage, "Sam")).balance).toBe(0);
    const pendingId = await (
      await adminPage.request.get("/api/reward-redemptions?status=approved")
    ).json();
    expect(pendingId.total).toBe(1);
    const approvedId = pendingId.items[0].id;
    const repeatApproval = await adminJson(
      adminPage,
      `/api/reward-redemptions/${approvedId}/approval`,
      { method: "POST" },
    );
    expect(repeatApproval.status()).toBe(200);

    const countsAfterApproval = await (
      await adminPage.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterApproval.token_transactions).toBe(2);
    const ledger = await (
      await adminPage.request.get(
        `/api/token-transactions?family_member_id=${fixture.members.Sam}`,
      )
    ).json();
    expect(ledger.total).toBe(2);
    expect(ledger.items.map((item: { amount: number }) => item.amount).sort()).toEqual(
      [-3, 3],
    );
    const ledgerList = adminPage.getByRole("list", {
      name: "Token ledger history",
    });
    await expect(ledgerList).toContainText("+3 tokens");
    await expect(ledgerList).toContainText("-3 tokens");

    const approvedRow = adminPage
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Approved" })
      .filter({ hasText: "Ice cream" });
    await approvedRow.getByRole("button", { name: "Fulfill" }).click();
    await expect(
      adminPage.getByText("Fulfilled Ice cream for Sam."),
    ).toBeVisible();
    const countsAfterFulfill = await (
      await adminPage.request.get("/api/__test__/counts")
    ).json();
    expect(countsAfterFulfill.token_transactions).toBe(2);
    expect((await tokenSummary(childPage, "Sam")).balance).toBe(0);

    await adminContext.close();
    await childContext.close();
  });

  test("cancels an approved request with one compensating refund", async ({
    browser,
    playwright,
  }) => {
    const fixture = await resetTokenFixture(playwright);
    const { context, page } = await setupAdmin(browser);
    const adjustment = await adminJson(page, "/api/token-adjustments", {
      method: "POST",
      data: {
        family_member_id: fixture.members.Alex,
        amount: 10,
        reason: "Seed allowance",
      },
    });
    expect(adjustment.status()).toBe(201);
    const request = await page.request.post(
      `/api/family-members/${fixture.members.Alex}/reward-redemptions`,
      { data: { reward_id: fixture.rewards["Movie night"] } },
    );
    expect(request.status()).toBe(201);
    const redemptionId = (await request.json()).id as number;

    await page.goto("/admin/tokens");
    const pendingRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Pending" })
      .filter({ hasText: "Movie night" });
    await pendingRow.getByRole("button", { name: "Approve" }).click();
    await expect(
      page.getByText("Approved Movie night for Alex."),
    ).toBeVisible();
    await expect
      .poll(async () => (await tokenSummary(page, "Alex")).balance)
      .toBe(5);

    const approvedRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Approved" })
      .filter({ hasText: "Movie night" });
    await approvedRow.getByRole("button", { name: "Cancel and refund" }).click();
    await expect(
      page.getByText("Cancelled Movie night and refunded 5 tokens."),
    ).toBeVisible();
    await expect
      .poll(async () => (await tokenSummary(page, "Alex")).balance)
      .toBe(10);
    await expect
      .poll(async () =>
        (
          await page.request.get("/api/reward-redemptions?status=cancelled")
        ).json(),
      )
      .toMatchObject({
        total: 1,
        items: [
          expect.objectContaining({
            id: redemptionId,
            status: "cancelled",
            token_cost: 5,
          }),
        ],
      });

    const counts = await (
      await page.request.get("/api/__test__/counts")
    ).json();
    expect(counts.token_transactions).toBe(3);
    expect(counts.reward_redemptions).toBe(1);
    expect(counts.reward_redemption_events).toBe(3);
    const ledger = await (
      await page.request.get(
        `/api/token-transactions?family_member_id=${fixture.members.Alex}`,
      )
    ).json();
    expect(ledger.total).toBe(3);
    expect(
      ledger.items.map(
        (item: { amount: number; transaction_type: string }) => [
          item.transaction_type,
          item.amount,
        ],
      ),
    ).toEqual(
      expect.arrayContaining([
        ["admin_adjustment", 10],
        ["reward_redemption", -5],
        ["redemption_refund", 5],
      ]),
    );
    const cancelledRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Cancelled" })
      .filter({ hasText: "Movie night" });
    await expect(cancelledRow).toBeVisible();
    await expect(
      cancelledRow.getByRole("button", { name: "Refund" }),
    ).toHaveCount(0);
    await context.close();
  });

  test("refunds a fulfilled request once and preserves compensating entries", async ({
    browser,
    playwright,
  }) => {
    const fixture = await resetTokenFixture(playwright);
    const { context, page } = await setupAdmin(browser);
    const adjustment = await adminJson(page, "/api/token-adjustments", {
      method: "POST",
      data: {
        family_member_id: fixture.members.Alex,
        amount: 10,
        reason: "Seed allowance",
      },
    });
    expect(adjustment.status()).toBe(201);
    const request = await page.request.post(
      `/api/family-members/${fixture.members.Alex}/reward-redemptions`,
      { data: { reward_id: fixture.rewards["Movie night"] } },
    );
    expect(request.status()).toBe(201);
    const redemptionId = (await request.json()).id as number;

    await page.goto("/admin/tokens");
    const pendingRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Pending" })
      .filter({ hasText: "Movie night" });
    await pendingRow.getByRole("button", { name: "Approve" }).click();
    await expect(
      page.getByText("Approved Movie night for Alex."),
    ).toBeVisible();
    const approvedRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Approved" })
      .filter({ hasText: "Movie night" });
    await approvedRow.getByRole("button", { name: "Fulfill" }).click();
    await expect(
      page.getByText("Fulfilled Movie night for Alex."),
    ).toBeVisible();
    const fulfilledRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Fulfilled" })
      .filter({ hasText: "Movie night" });
    await fulfilledRow.getByRole("button", { name: "Refund" }).click();
    await expect(
      page.getByText("Refunded 5 tokens for Movie night."),
    ).toBeVisible();
    await expect
      .poll(async () => (await tokenSummary(page, "Alex")).balance)
      .toBe(10);
    await expect
      .poll(async () =>
        (
          await page.request.get(
            `/api/reward-redemptions?status=refunded`,
          )
        ).json(),
      )
      .toMatchObject({
        total: 1,
        items: [
          expect.objectContaining({
            id: redemptionId,
            status: "refunded",
            token_cost: 5,
            decision_reason: null,
          }),
        ],
      });
    const counts = await (
      await page.request.get("/api/__test__/counts")
    ).json();
    expect(counts.token_transactions).toBe(3);
    expect(counts.reward_redemption_events).toBe(4);
    const refunded = await (
      await page.request.get("/api/reward-redemptions?status=refunded")
    ).json();
    expect(
      refunded.items[0].events.map((event: { to_status: string }) => event.to_status),
    ).toEqual(["pending", "approved", "fulfilled", "refunded"]);
    await expect(
      page
        .locator("article.admin-redemption-row")
        .filter({ hasText: "Refunded" })
        .filter({ hasText: "Movie night" }),
    ).toBeVisible();
    await context.close();
  });

  test("adjusts with confirmation, rejects overdrafts and stale actions without ledger mutation, and enforces admin boundaries", async ({
    browser,
    playwright,
  }) => {
    const fixture = await resetTokenFixture(playwright);
    const anonymous = await browser.newContext({ baseURL: BASE_URL });
    const anonymousPage = await anonymous.newPage();
    expect((await anonymousPage.request.get("/api/token-balances")).status()).toBe(
      401,
    );
    expect(
      (
        await anonymousPage.request.post("/api/token-adjustments", {
          headers: { Origin: BASE_URL },
          data: { family_member_id: fixture.members.Alex, amount: 1, reason: "No" },
        })
      ).status(),
    ).toBe(401);
    expect(
      (
        await anonymousPage.request.get(
          `/api/family-members/${fixture.members.Alex}/tokens`,
        )
      ).status(),
    ).toBe(200);
    await anonymous.close();

    const { context, page } = await setupAdmin(browser);
    expect(
      (
        await adminJson(page, "/api/token-adjustments", {
          method: "POST",
          data: { family_member_id: fixture.members.Alex, amount: 1, reason: "No origin" },
          origin: "",
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await adminJson(page, "/api/token-adjustments", {
          method: "POST",
          data: { family_member_id: fixture.members.Alex, amount: 1, reason: "Bad origin" },
          origin: "http://evil.test",
        })
      ).status(),
    ).toBe(403);

    await page.goto("/admin/tokens");
    await expect(
      page.getByRole("heading", { name: "Household token economy" }),
    ).toBeVisible();
    await expect(page.getByText("No reward requests match")).toBeVisible();
    await expect(page.getByText("No ledger entries match")).toBeVisible();

    const form = page.locator(".admin-adjustment-form");
    await form.getByLabel("Child").selectOption(String(fixture.members.Alex));
    await form.getByLabel("Token amount").fill("5");
    await form.getByLabel("Add tokens").check();
    await form.getByLabel("Reason").fill("  Seed allowance  ");
    await form.getByRole("button", { name: "Review adjustment" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Confirm token adjustment",
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Alex");
    await expect(dialog).toContainText("+5 tokens");
    await expect(dialog).toContainText("Reason: Seed allowance");
    expect(
      (await (await page.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(
      (await (await page.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(0);

    await form.getByRole("button", { name: "Review adjustment" }).click();
    await page
      .getByRole("dialog", { name: "Confirm token adjustment" })
      .getByRole("button", { name: "Confirm adjustment" })
      .click();
    await expect(
      page.getByText(
        "Adjustment saved for Alex: previous balance 0 tokens, new balance 5 tokens (+5 tokens).",
      ),
    ).toBeVisible();
    await expect.poll(async () => (await tokenSummary(page, "Alex")).balance).toBe(5);
    expect(
      (await (await page.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(1);

    await form.getByLabel("Child").selectOption(String(fixture.members.Alex));
    await form.getByLabel("Token amount").fill("6");
    await form.getByLabel("Deduct tokens").check();
    await form.getByLabel("Reason").fill("Too much");
    await form.getByRole("button", { name: "Review adjustment" }).click();
    const overdraftDialog = page.getByRole("dialog", {
      name: "Confirm token adjustment",
    });
    await expect(overdraftDialog).toContainText("-6 tokens");
    await overdraftDialog
      .getByRole("button", { name: "Confirm adjustment" })
      .click();
    await expect(page.getByText("Not enough tokens")).toBeVisible();
    await expect(page.getByText(/Adjustment saved/)).toHaveCount(0);
    expect(
      (await (await page.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(1);
    expect((await tokenSummary(page, "Alex")).balance).toBe(5);

    const pending = await page.request.post(
      `/api/family-members/${fixture.members.Alex}/reward-redemptions`,
      { data: { reward_id: fixture.rewards["Movie night"] } },
    );
    expect(pending.status()).toBe(201);
    const redemptionId = (await pending.json()).id as number;
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Household token economy" }),
    ).toBeVisible();
    const staleRow = page
      .locator("article.admin-redemption-row")
      .filter({ hasText: "Pending" })
      .filter({ hasText: "Movie night" });
    await expect(staleRow).toBeVisible();
    const externalRejection = await adminJson(
      page,
      `/api/reward-redemptions/${redemptionId}/rejection`,
      { method: "POST", data: { reason: "Not this week" } },
    );
    expect(externalRejection.status()).toBe(200);
    await staleRow.getByRole("button", { name: "Approve" }).click();
    await expect(
      page.getByText("That redemption cannot change from its current status"),
    ).toBeVisible();
    await expect(
      page.getByText("Approved Movie night for Alex."),
    ).toHaveCount(0);
    await expect
      .poll(async () =>
        (
          await (
            await page.request.get(`/api/reward-redemptions?status=rejected`)
          ).json()
        ).total,
      )
      .toBe(1);
    await expect(
      page
        .locator("article.admin-redemption-row")
        .filter({ hasText: "Rejected" })
        .filter({ hasText: "Movie night" }).getByRole("button", { name: "Approve" }),
    ).toHaveCount(0);
    expect(
      (await (await page.request.get("/api/__test__/counts")).json())
        .token_transactions,
    ).toBe(1);
    expect((await tokenSummary(page, "Alex")).balance).toBe(5);
    await context.close();
  });

  test("supports keyboard interaction, narrow viewports, long reward text, and theme switching on the rewards view", async ({
    browser,
    playwright,
  }) => {
    await resetTokenFixture(playwright);
    const context = await browser.newContext({
      baseURL: BASE_URL,
      viewport: { width: 320, height: 720 },
    });
    const page = await context.newPage();
    await page.goto("/");
    await selectChild(page, "Alex");

    const checkbox = page.getByRole("checkbox", { name: "Wipe counters" });
    await checkbox.focus();
    await page.keyboard.press("Space");
    await expect(checkbox).toBeChecked();
    await expect(page.getByText("All done for today")).toBeVisible();

    const rewardsButton = page.getByRole("button", { name: "Rewards" });
    await rewardsButton.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Tokens & rewards for Alex" }),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    const longReward = page.getByRole("listitem", {
      name: "A very long family adventure reward with extra words for narrow screens",
    });
    await expect(longReward).toBeVisible();
    await expect(longReward).toContainText("A detailed description");
    await expect(
      longReward.getByRole("button", { name: "Request reward" }),
    ).toBeEnabled();
    const rewardOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(rewardOverflow).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Theme" }).click();
    await page.getByRole("option", { name: /Quest/ }).click();
    await expect(page.locator(".theme-scope")).toHaveAttribute(
      "data-theme",
      "quest",
    );
    await expect(
      page.getByRole("heading", { name: "Tokens & rewards for Alex" }),
    ).toBeVisible();
    await expect(page.locator(".token-balance-figure strong")).toHaveText("2 tokens");
    await context.close();
  });
});
