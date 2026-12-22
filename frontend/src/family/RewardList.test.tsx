import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Reshaped } from "reshaped";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RewardList } from "./RewardList";
import type { Reward } from "./api";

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
    name: "Ice cream",
    description: "",
    token_cost: 3,
    is_active: true,
    sort_order: 1,
  },
];

afterEach(() => {
  cleanup();
});

describe("RewardList", () => {
  it("renders ordered rewards with affordability and accessible explanations", () => {
    render(
      <Reshaped theme="slate">
        <RewardList
          rewards={REWARDS}
          balance={4}
          busyRewardId={null}
          onRequest={() => undefined}
        />
      </Reshaped>,
    );

    const list = screen.getByRole("list", { name: "Available rewards" });
    const rows = list.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAccessibleName("Movie night");
    expect(rows[1]).toHaveAccessibleName("Ice cream");

    expect(screen.getByText("You need 1 more token for this reward.")).toBeInTheDocument();
    const movieRow = screen.getByRole("listitem", { name: "Movie night" });
    const movieButton = movieRow.querySelector("button");
    expect(movieButton).toBeDisabled();
    expect(movieButton).toHaveAttribute(
      "aria-describedby",
      "reward-affordability-1",
    );

    const iceCreamRow = screen.getByRole("listitem", { name: "Ice cream" });
    const iceCreamButton = iceCreamRow.querySelector("button");
    expect(iceCreamButton).toBeEnabled();
    expect(iceCreamButton).toHaveTextContent("Request reward");
  });

  it("calls onRequest without deducting or writing locally", () => {
    const onRequest = vi.fn();
    render(
      <Reshaped theme="slate">
        <RewardList
          rewards={REWARDS}
          balance={10}
          busyRewardId={null}
          onRequest={onRequest}
        />
      </Reshaped>,
    );

    const iceCreamRow = screen.getByRole("listitem", { name: "Ice cream" });
    fireEvent.click(iceCreamRow.querySelector("button")!);

    expect(onRequest).toHaveBeenCalledWith(REWARDS[1]);
    expect(screen.queryByText(/You have/)).not.toBeInTheDocument();
  });

  it("shows an empty state and respects the busy reward id", () => {
    const { rerender } = render(
      <Reshaped theme="slate">
        <RewardList
          rewards={[]}
          balance={0}
          busyRewardId={null}
          onRequest={() => undefined}
        />
      </Reshaped>,
    );
    expect(
      screen.getByText("No rewards are available right now."),
    ).toBeInTheDocument();

    rerender(
      <Reshaped theme="slate">
        <RewardList
          rewards={REWARDS}
          balance={10}
          busyRewardId={1}
          onRequest={() => undefined}
        />
      </Reshaped>,
    );
    const movieRow = screen.getByRole("listitem", { name: "Movie night" });
    const iceCreamRow = screen.getByRole("listitem", { name: "Ice cream" });
    expect(movieRow.querySelector("button")).toBeDisabled();
    expect(iceCreamRow.querySelector("button")).toBeEnabled();
  });
});
