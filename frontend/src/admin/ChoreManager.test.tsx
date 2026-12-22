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
import { ChoreManager } from "./ChoreManager";
import type { ManagedChore } from "./api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetch(
  handler: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response>,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderManager(onSessionExpired = vi.fn()) {
  render(
    <Reshaped theme="slate">
      <ChoreManager onSessionExpired={onSessionExpired} />
    </Reshaped>,
  );
  return onSessionExpired;
}

const INITIAL_CHORES: ManagedChore[] = [
  {
    id: 1,
    name: "Kitchen",
    description: "Clean the kitchen.",
    weight: 2,
    token_value: 0,
    is_active: true,
    classification: "primary",
    minimum_age: null,
    checklist_items: [
      { id: 11, label: "Sweep floor", position: 0, is_active: true, is_required: true },
      { id: 12, label: "Wipe counters", position: 1, is_active: true, is_required: true },
    ],
  },
];

const UNCLASSIFIED_CHORES: ManagedChore[] = [
  {
    id: 7,
    name: "Attic",
    description: "Sort the attic boxes.",
    weight: 1,
    token_value: 0,
    is_active: true,
    classification: null,
    minimum_age: null,
    checklist_items: [],
  },
];

const CAROUSEL_CHORES: ManagedChore[] = [
  {
    id: 1,
    name: "Kitchen",
    description: "Clean the kitchen.",
    weight: 2,
    is_active: true,
    classification: "primary",
    minimum_age: null,
    token_value: 0,
    checklist_items: [],
  },
  {
    id: 2,
    name: "Laundry",
    description: "Wash clothes.",
    weight: 1,
    is_active: false,
    classification: "primary",
    minimum_age: null,
    token_value: 0,
    checklist_items: [
      { id: 21, label: "Load washer", position: 0, is_active: true, is_required: true },
    ],
  },
  {
    id: 3,
    name: "Laundry",
    description: "Fold clothes.",
    weight: 1,
    is_active: false,
    classification: "primary",
    minimum_age: null,
    token_value: 0,
    checklist_items: [],
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("chore manager", () => {
  it("creates, edits, activates, reorders, and removes catalog entries", async () => {
    let chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    let nextChoreId = 2;
    let nextItemId = 21;

    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      if (url.endsWith("/chores") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        const created: ManagedChore = {
          id: nextChoreId++,
          name: body.name,
          description: body.description,
          weight: body.weight ?? 1,
          token_value: body.token_value ?? 0,
          is_active: false,
          classification: body.classification ?? null,
          minimum_age: body.minimum_age ?? null,
          checklist_items: [],
        };
        chores = [...chores, created];
        return jsonResponse(created, 201);
      }

      const itemMatch = url.match(/\/chores\/(\d+)\/checklist-items$/);
      if (itemMatch && method === "POST") {
        const chore = chores.find((entry) => entry.id === Number(itemMatch[1]));
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        const body = JSON.parse(String(init?.body));
        const item = {
          id: nextItemId++,
          label: body.label,
          position: chore.checklist_items.length,
          is_active: true,
          is_required: body.is_required ?? true,
        };
        chore.checklist_items.push(item);
        return jsonResponse(item, 201);
      }

      if (url.endsWith("/checklist-order") && method === "PUT") {
        const choreId = Number(url.match(/\/chores\/(\d+)\//)?.[1]);
        const chore = chores.find((entry) => entry.id === choreId);
        const body = JSON.parse(String(init?.body));
        if (chore) {
          chore.checklist_items = body.ordered_item_ids.map(
            (id: number, position: number) => ({
              ...chore.checklist_items.find((item) => item.id === id)!,
              position,
            }),
          );
        }
        return jsonResponse(chore);
      }

      const itemIdMatch = url.match(/\/checklist-items\/(\d+)$/);
      if (itemIdMatch) {
        const itemId = Number(itemIdMatch[1]);
        for (const chore of chores) {
          const item = chore.checklist_items.find((entry) => entry.id === itemId);
          if (!item) continue;
          if (method === "DELETE") {
            chore.checklist_items = chore.checklist_items.filter(
              (entry) => entry.id !== itemId,
            );
            return new Response(null, { status: 204 });
          }
          if (method === "PATCH") {
            Object.assign(item, JSON.parse(String(init?.body)));
            return jsonResponse(item);
          }
        }
        return jsonResponse({ detail: "Not found" }, 404);
      }

      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find(
          (entry) => entry.id === Number(choreIdMatch[1]),
        );
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }

      return jsonResponse({ detail: "Not found" }, 404);
    });

    renderManager();

    expect(await screen.findByRole("heading", { name: "Kitchen" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    fireEvent.change(screen.getByLabelText("New chore description"), {
      target: { value: "Park and sweep." },
    });
    fireEvent.change(screen.getByLabelText("New chore weight (0–10)"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create chore" }));

    const garage = await screen.findByRole("article", { name: "Chore Garage" });
    expect(screen.getByText("Chore 2 of 2")).toBeInTheDocument();

    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/chores") &&
          init?.method === "POST" &&
          JSON.parse(String(init.body)).weight === 4,
      ),
    ).toBe(true);

    fireEvent.change(within(garage).getByLabelText("Add checklist item"), {
      target: { value: "Sweep garage" },
    });
    fireEvent.click(within(garage).getByRole("switch", { name: "Required" }));
    fireEvent.click(within(garage).getByRole("button", { name: "Add item" }));

    const garageItem = await screen.findByRole("listitem", {
      name: "Sweep garage",
    });
    expect(garageItem).toBeInTheDocument();
    const itemRequired = within(garageItem).getByRole("switch", {
      name: "Required",
    });
    expect(itemRequired).not.toBeChecked();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/checklist-items") &&
          init?.method === "POST" &&
          JSON.parse(String(init.body)).is_required === false,
      ),
    ).toBe(true);
    fireEvent.click(itemRequired);
    await waitFor(() =>
      expect(
        within(garageItem).getByRole("switch", { name: "Required" }),
      ).toBeChecked(),
    );

    fireEvent.click(
      within(garage).getByRole("button", { name: "Activate chore" }),
    );
    expect(
      await within(garage).findByRole("button", { name: "Deactivate chore" }),
    ).toBeInTheDocument();

    fireEvent.change(
      within(garageItem).getByLabelText("Checklist item 1 for Garage"),
      { target: { value: "Sweep garage floor" } },
    );
    fireEvent.click(
      within(garageItem).getByRole("button", { name: "Save item" }),
    );

    expect(
      await screen.findByRole("listitem", { name: "Sweep garage floor" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByText("Chore 1 of 2")).toBeInTheDocument();
    const kitchen = screen.getByRole("article", { name: "Chore Kitchen" });
    expect(within(kitchen).getByLabelText("Weight (0–10)")).toHaveValue(2);
    fireEvent.change(within(kitchen).getByLabelText("Weight (0–10)"), {
      target: { value: "3" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/chores/1") &&
            init?.method === "PATCH" &&
            JSON.parse(String(init.body)).weight === 3,
        ),
      ).toBe(true),
    );
    fireEvent.click(
      within(kitchen).getAllByRole("button", { name: "Move down" })[0],
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/chores/1/checklist-order") &&
            init?.method === "PUT" &&
            init.body === JSON.stringify({ ordered_item_ids: [12, 11] }),
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Chore 2 of 2")).toBeInTheDocument();
    const garageActive = screen.getByRole("article", {
      name: "Chore Garage",
    });
    fireEvent.click(
      within(garageActive).getByRole("button", { name: "Deactivate chore" }),
    );
    await within(garageActive).findByRole("button", {
      name: "Activate chore",
    });
    fireEvent.click(
      within(
        screen.getByRole("listitem", { name: "Sweep garage floor" }),
      ).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("listitem", { name: "Sweep garage floor" }),
      ).not.toBeInTheDocument(),
    );
  }, 15_000);

  it("shows API failures", async () => {
    installFetch(() =>
      jsonResponse({ detail: "Chore service unavailable" }, 500),
    );

    renderManager();

    expect(
      await screen.findByText("Chore service unavailable"),
    ).toBeInTheDocument();
  });

  it("notifies the shell when the session expires", async () => {
    installFetch(() =>
      jsonResponse({ detail: "Authentication required" }, 401),
    );
    const onSessionExpired = renderManager();

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1));
  });
  it("rejects invalid create weights before calling the API", async () => {
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("heading", { name: "Kitchen" });

    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    for (const invalid of ["11", "2.5", ""]) {
      fireEvent.change(screen.getByLabelText("New chore weight (0–10)"), {
        target: { value: invalid },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create chore" }));

      expect(
        await screen.findByText(
          "Weight must be a whole number between 0 and 10.",
        ),
      ).toBeInTheDocument();
    }
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/chores") && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("rejects invalid edit weights before calling the API", async () => {
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", {
      name: "Chore Kitchen",
    });
    const weightInput = within(kitchen).getByLabelText("Weight (0–10)");
    fireEvent.change(weightInput, { target: { value: "-1" } });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );

    expect(
      await screen.findByText(
        "Weight must be a whole number between 0 and 10.",
      ),
    ).toBeInTheDocument();
    expect(weightInput).toHaveValue(-1);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/chores/1") && init?.method === "PATCH",
      ),
    ).toBe(false);
  });

  it("sends the default weight when the create field is untouched", async () => {
    let posted: unknown = null;
    let chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      if (url.endsWith("/chores") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        posted = body;
        const created: ManagedChore = {
          id: 2,
          name: "Garage",
          description: "",
          weight: 1,
          token_value: 0,
          is_active: false,
          classification: body.classification ?? null,
          minimum_age: body.minimum_age ?? null,
          checklist_items: [],
        };
        chores = [...chores, created];
        return jsonResponse(created, 201);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("heading", { name: "Kitchen" });
    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create chore" }));

    await screen.findByRole("article", { name: "Chore Garage" });
    expect(posted).toEqual({
      name: "Garage",
      description: "",
      weight: 1,
      token_value: 0,
      classification: "primary",
      minimum_age: null,
    });
  });

  it("creates a chore with the chosen classification", async () => {
    let posted: unknown = null;
    let chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      if (url.endsWith("/chores") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        posted = body;
        const created: ManagedChore = {
          id: 2,
          name: body.name,
          description: body.description,
          weight: body.weight,
          token_value: body.token_value,
          is_active: false,
          classification: body.classification,
          minimum_age: body.minimum_age ?? null,
          checklist_items: [],
        };
        chores = [...chores, created];
        return jsonResponse(created, 201);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("heading", { name: "Kitchen" });

    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    fireEvent.change(screen.getByLabelText("New chore classification"), {
      target: { value: "secondary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create chore" }));

    await screen.findByRole("article", { name: "Chore Garage" });
    expect(posted).toEqual({
      name: "Garage",
      description: "",
      weight: 1,
      token_value: 0,
      classification: "secondary",
      minimum_age: null,
    });
  });

  it("saves a changed classification with the chore details", async () => {
    const chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find(
          (entry) => entry.id === Number(choreIdMatch[1]),
        );
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", { name: "Chore Kitchen" });
    fireEvent.change(within(kitchen).getByLabelText("Classification"), {
      target: { value: "tertiary" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/chores/1") &&
            init?.method === "PATCH" &&
            JSON.parse(String(init.body)).classification === "tertiary",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        within(kitchen).getByLabelText("Classification"),
      ).toHaveValue("tertiary"),
    );
  });

  it("classifies a chore that was never classified", async () => {
    const chores: ManagedChore[] = JSON.parse(JSON.stringify(UNCLASSIFIED_CHORES));
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find(
          (entry) => entry.id === Number(choreIdMatch[1]),
        );
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const attic = await screen.findByRole("article", { name: "Chore Attic" });
    expect(within(attic).getByText("Unclassified")).toBeInTheDocument();

    fireEvent.change(within(attic).getByLabelText("Classification"), {
      target: { value: "primary" },
    });
    fireEvent.click(
      within(attic).getByRole("button", { name: "Save chore details" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/chores/7") &&
            init?.method === "PATCH" &&
            JSON.parse(String(init.body)).classification === "primary",
        ),
      ).toBe(true),
    );
  });

  it("marks chores without a classification as unclassified", async () => {
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(UNCLASSIFIED_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();

    const attic = await screen.findByRole("article", { name: "Chore Attic" });
    expect(within(attic).getByText("Unclassified")).toBeInTheDocument();
    expect(
      screen.getByText(
        /left out of the weekly rotation until an administrator classifies it/,
      ),
    ).toBeInTheDocument();
  });

  it("shows the API weight validation error", async () => {
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      if (url.endsWith("/chores/1") && method === "PATCH") {
        return jsonResponse(
          { detail: "Weight must be a whole number between 0 and 10" },
          422,
        );
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", { name: "Chore Kitchen" });
    fireEvent.change(within(kitchen).getByLabelText("Weight (0–10)"), {
      target: { value: "5" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );

    expect(
      await screen.findByText("Weight must be a whole number between 0 and 10"),
    ).toBeInTheDocument();
  });

  it("sets, changes, and clears a chore minimum age", async () => {
    const chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") return jsonResponse(chores);
      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find((entry) => entry.id === Number(choreIdMatch[1]));
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", { name: "Chore Kitchen" });
    expect(within(kitchen).getByText("No minimum age")).toBeInTheDocument();

    fireEvent.change(within(kitchen).getByLabelText("Minimum age (optional)"), {
      target: { value: "10" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );
    await within(kitchen).findByText("Minimum age 10");
    expect(
      fetchMock.mock.calls.some(([url, init]) => {
        return (
          String(url).endsWith("/chores/1") &&
          init?.method === "PATCH" &&
          JSON.parse(String(init.body)).minimum_age === 10
        );
      }),
    ).toBe(true);

    fireEvent.change(within(kitchen).getByLabelText("Minimum age (optional)"), {
      target: { value: "" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );
    await within(kitchen).findByText("No minimum age");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url, init]) => {
          if (!String(url).endsWith("/chores/1")) return false;
          if (init?.method !== "PATCH") return false;
          const body = JSON.parse(String(init.body));
          return "minimum_age" in body && body.minimum_age === null;
        }),
      ).toBe(true),
    );
  });

  it("rejects an invalid edit minimum age before calling the API", async () => {
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", {
      name: "Chore Kitchen",
    });
    fireEvent.change(within(kitchen).getByLabelText("Minimum age (optional)"), {
      target: { value: "121" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );

    expect(
      await screen.findByText(
        "Minimum age must be a whole number between 0 and 120, or left empty for no minimum.",
      ),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH"),
    ).toBe(false);
  });

  it("shows one chore slide at a time with bounded Previous and Next", async () => {
    installFetch((url, init) => {
      if (url.endsWith("/chores") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(CAROUSEL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("article", { name: "Chore Kitchen" });
    expect(
      screen.getByRole("navigation", { name: "Chore navigation" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Chore 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
    expect(
      screen.queryByRole("article", { name: "Chore Laundry" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Chore Laundry" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Chore 3 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("jumps with the numbered selector and disambiguates duplicate names", async () => {
    installFetch((url, init) => {
      if (url.endsWith("/chores") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(CAROUSEL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("article", { name: "Chore Kitchen" });
    const selector = screen.getByLabelText("Choose chore");
    expect(
      screen.getByRole("option", { name: "1. Kitchen" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "2. Laundry" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "3. Laundry" }),
    ).toBeInTheDocument();

    fireEvent.change(selector, { target: { value: "3" } });
    expect(screen.getByText("Chore 3 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();

    fireEvent.change(selector, { target: { value: "1" } });
    expect(screen.getByText("Chore 1 of 3")).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Chore Kitchen" }),
    ).toBeInTheDocument();
  });

  it("keeps unsaved chore edits while switching slides", async () => {
    installFetch((url, init) => {
      if (url.endsWith("/chores") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(CAROUSEL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", {
      name: "Chore Kitchen",
    });
    fireEvent.change(within(kitchen).getByLabelText("Weight (0–10)"), {
      target: { value: "7" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByText("Chore 1 of 3")).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("article", { name: "Chore Kitchen" }),
      ).getByLabelText("Weight (0–10)"),
    ).toHaveValue(7);
  });

  it("keeps the active slide after a save and a toggle", async () => {
    const chores: ManagedChore[] = JSON.parse(JSON.stringify(CAROUSEL_CHORES));
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find(
          (entry) => entry.id === Number(choreIdMatch[1]),
        );
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("article", { name: "Chore Kitchen" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();

    const laundry = screen.getByRole("article", { name: "Chore Laundry" });
    fireEvent.change(within(laundry).getByLabelText("Weight (0–10)"), {
      target: { value: "4" },
    });
    fireEvent.click(
      within(laundry).getByRole("button", { name: "Save chore details" }),
    );
    await waitFor(() =>
      expect(within(laundry).getByLabelText("Weight (0–10)")).toHaveValue(4),
    );
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();

    fireEvent.click(
      within(laundry).getByRole("button", { name: "Activate chore" }),
    );
    await waitFor(() =>
      expect(
        within(laundry).getByRole("button", { name: "Deactivate chore" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();
  });

  it("shows a single chore with both navigation buttons disabled", async () => {
    installFetch((url, init) => {
      if (url.endsWith("/chores") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("article", { name: "Chore Kitchen" });
    expect(screen.getByText("Chore 1 of 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    expect(screen.getByLabelText("Choose chore")).toHaveValue("1");
  });

  it("shows the empty state without carousel navigation", async () => {
    installFetch(() => jsonResponse([]));

    renderManager();
    expect(await screen.findByText("No chores yet")).toBeInTheDocument();
    expect(screen.queryByLabelText("Choose chore")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();
  });

  it("shows loading without carousel navigation until chores arrive", async () => {
    let resolveChores: ((response: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveChores = resolve;
    });
    installFetch(() => pending);

    renderManager();
    expect(await screen.findByText("Loading chores…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();

    resolveChores?.(jsonResponse(INITIAL_CHORES));
    await screen.findByRole("article", { name: "Chore Kitchen" });
    expect(screen.getByText("Chore 1 of 1")).toBeInTheDocument();
  });

  it("shows errors without carousel navigation", async () => {
    installFetch(() =>
      jsonResponse({ detail: "Chore service unavailable" }, 500),
    );

    renderManager();
    await screen.findByText("Chore service unavailable");
    expect(
      screen.queryByRole("button", { name: "Previous" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Choose chore")).not.toBeInTheDocument();
  });

  it("moves with touch swipe and ignores swipes starting on form controls", async () => {
    installFetch((url, init) => {
      if (url.endsWith("/chores") && (init?.method ?? "GET") === "GET") {
        return jsonResponse(CAROUSEL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("article", { name: "Chore Kitchen" });
    const carousel = document.querySelector(".admin-chore-carousel");
    expect(carousel).not.toBeNull();
    if (!carousel) return;

    fireEvent.touchStart(carousel, {
      touches: [{ clientX: 300, clientY: 100 }],
    });
    fireEvent.touchEnd(carousel, {
      changedTouches: [{ clientX: 200, clientY: 100 }],
    });
    expect(screen.getByText("Chore 2 of 3")).toBeInTheDocument();

    fireEvent.touchStart(carousel, {
      touches: [{ clientX: 200, clientY: 100 }],
    });
    fireEvent.touchEnd(carousel, {
      changedTouches: [{ clientX: 300, clientY: 100 }],
    });
    expect(screen.getByText("Chore 1 of 3")).toBeInTheDocument();

    const weightInput = within(
      screen.getByRole("article", { name: "Chore Kitchen" }),
    ).getByLabelText("Weight (0–10)");
    fireEvent.touchStart(weightInput, {
      touches: [{ clientX: 300, clientY: 100 }],
    });
    fireEvent.touchEnd(weightInput, {
      changedTouches: [{ clientX: 100, clientY: 100 }],
    });
    expect(screen.getByText("Chore 1 of 3")).toBeInTheDocument();
  });
});

describe("chore token values", () => {
  it("defaults new token values to 0 with clear helper text and creates independently of weight", async () => {
    let posted: unknown = null;
    let nextId = 2;
    let chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      if (url.endsWith("/chores") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        posted = body;
        const created: ManagedChore = {
          id: nextId++,
          name: body.name,
          description: body.description,
          weight: body.weight,
          token_value: body.token_value,
          is_active: false,
          classification: body.classification,
          minimum_age: body.minimum_age,
          checklist_items: [],
        };
        chores = [...chores, created];
        return jsonResponse(created, 201);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("heading", { name: "Kitchen" });
    expect(
      screen.getAllByText(
        "0 earns no tokens; existing assignments keep their saved value.",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText("New chore token value")).toHaveValue(0);

    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    fireEvent.change(screen.getByLabelText("New chore weight (0–10)"), {
      target: { value: "8" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create chore" }));
    await screen.findByRole("article", { name: "Chore Garage" });
    expect(posted).toEqual({
      name: "Garage",
      description: "",
      weight: 8,
      token_value: 0,
      classification: "primary",
      minimum_age: null,
    });

    fireEvent.change(screen.getByLabelText("New chore token value"), {
      target: { value: "6" },
    });
    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Laundry" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create chore" }));
    await screen.findByRole("article", { name: "Chore Laundry" });
    expect(posted).toEqual({
      name: "Laundry",
      description: "",
      weight: 1,
      token_value: 6,
      classification: "primary",
      minimum_age: null,
    });
  });

  it("rejects invalid token values before calling the API", async () => {
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(INITIAL_CHORES);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    await screen.findByRole("heading", { name: "Kitchen" });

    fireEvent.change(screen.getByLabelText("New chore name"), {
      target: { value: "Garage" },
    });
    for (const invalid of ["-1", "2.5", "", "abc"]) {
      fireEvent.change(screen.getByLabelText("New chore token value"), {
        target: { value: invalid },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create chore" }));
      expect(
        await screen.findByText(
          "Token value must be a whole number that is 0 or more.",
        ),
      ).toBeInTheDocument();
    }
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/chores") && init?.method === "POST",
      ),
    ).toBe(false);

    const kitchen = screen.getByRole("article", { name: "Chore Kitchen" });
    fireEvent.change(within(kitchen).getByLabelText("Token value"), {
      target: { value: "-2" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );
    expect(
      await screen.findByText(
        "Token value must be a whole number that is 0 or more.",
      ),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/chores/1") && init?.method === "PATCH",
      ),
    ).toBe(false);
  });

  it("saves token value on an existing chore without changing weight or classification", async () => {
    const chores: ManagedChore[] = JSON.parse(JSON.stringify(INITIAL_CHORES));
    const fetchMock = installFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/chores") && method === "GET") {
        return jsonResponse(chores);
      }
      const choreIdMatch = url.match(/\/chores\/(\d+)$/);
      if (choreIdMatch && method === "PATCH") {
        const chore = chores.find(
          (entry) => entry.id === Number(choreIdMatch[1]),
        );
        if (!chore) return jsonResponse({ detail: "Not found" }, 404);
        Object.assign(chore, JSON.parse(String(init?.body)));
        return jsonResponse(chore);
      }
      return jsonResponse({ detail: "Unexpected request" }, 500);
    });

    renderManager();
    const kitchen = await screen.findByRole("article", {
      name: "Chore Kitchen",
    });
    expect(within(kitchen).getByLabelText("Token value")).toHaveValue(0);
    fireEvent.change(within(kitchen).getByLabelText("Token value"), {
      target: { value: "6" },
    });
    fireEvent.click(
      within(kitchen).getByRole("button", { name: "Save chore details" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/chores/1") &&
            init?.method === "PATCH" &&
            JSON.parse(String(init.body)).token_value === 6 &&
            JSON.parse(String(init.body)).weight === 2 &&
            JSON.parse(String(init.body)).classification === "primary",
        ),
      ).toBe(true),
    );
    expect(
      screen.getAllByText(
        "0 earns no tokens; existing assignments keep their saved value.",
      ).length,
    ).toBeGreaterThanOrEqual(2);
  });
});
