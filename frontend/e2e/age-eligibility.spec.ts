import { expect, test } from "@playwright/test";
import { resetFixture } from "./test-control";
import { enableVirtualAuthenticator } from "./web-authn";

const BASE_URL = "http://localhost:5174";
const ADMIN = "first@example.test";

test.describe.serial("minimum-age weekly generation", () => {
  test.beforeAll(async ({ playwright }) => {
    await resetFixture(playwright, "/api/__test__/scenario/age-eligibility");
  });

  test("shows ages and minimum ages, then generates ineligibility-safe assignments", async ({
    browser,
  }) => {
    const context = await browser.newContext({ baseURL: BASE_URL });
    const page = await context.newPage();
    await enableVirtualAuthenticator(page);

    await page.goto("/admin");
    const setup = page.getByRole("region", {
      name: "Initial administrator setup",
    });
    await expect(setup).toBeVisible();
    await setup.getByLabel("Administrator email").fill(ADMIN);
    await setup
      .getByRole("button", {
        name: "Create administrator and register passkey",
      })
      .click();
    await expect(
      page.getByRole("heading", { name: `Signed in as ${ADMIN}` }),
    ).toBeVisible();

    // Family administration: seeded dates of birth surface as current ages.
    await page.goto("/admin#family-members");
    const familyPanel = page.getByRole("region", { name: "Family members" });
    await expect(familyPanel).toBeVisible();
    await expect(familyPanel.getByText("Age 14", { exact: true })).toBeVisible();
    await expect(familyPanel.getByText("Age 6", { exact: true })).toBeVisible();

    // Chore administration: the carousel shows one chore at a time. Bathroom
    // is first and carries the minimum age; Kitchen is next without one.
    await page.goto("/admin#chore-catalog");
    const chorePanel = page.getByRole("region", { name: "Chore catalog" });
    await expect(chorePanel).toBeVisible();
    await expect(chorePanel.getByText("Chore 1 of 2")).toBeVisible();
    await expect(
      chorePanel.getByRole("article", { name: "Chore Bathroom" }),
    ).toBeVisible();
    await expect(chorePanel.getByText("Minimum age 12", { exact: true })).toBeVisible();

    await chorePanel.getByRole("button", { name: "Next" }).click();
    await expect(chorePanel.getByText("Chore 2 of 2")).toBeVisible();
    await expect(
      chorePanel.getByRole("article", { name: "Chore Kitchen" }),
    ).toBeVisible();
    await expect(chorePanel.getByText("No minimum age", { exact: true })).toBeVisible();

    // Manual generation for the current week (frozen today 2026-11-09, a
    // Monday) must keep the age-restricted chore with Alex, never Zoe (6).
    await page.goto("/admin#weekly-assignments");
    const panel = page.getByRole("region", { name: "Weekly assignments" });
    await expect(panel).toBeVisible();
    await panel.getByLabel("Target week").fill("2026-11-09");
    await panel.getByRole("button", { name: "Generate assignments" }).click();

    await expect(
      panel.getByText("Assignments generated", { exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByText("Generated 2 assignments for Nov 9 \u2013 15, 2026."),
    ).toBeVisible();
    await expect(panel.getByText("Alex", { exact: true })).toBeVisible();
    await expect(panel.getByText("Bathroom", { exact: true })).toBeVisible();
    await expect(panel.getByText("Zoe", { exact: true })).toBeVisible();
    await expect(panel.getByText("Kitchen", { exact: true })).toBeVisible();

    await context.close();
  });
});
