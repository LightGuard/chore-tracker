import { useId } from "react";
import { Button, Text, View } from "reshaped";
import type { Reward } from "./api";

type Props = {
  rewards: Reward[];
  balance: number;
  busyRewardId: number | null;
  onRequest: (reward: Reward) => void;
};

export function RewardList({
  rewards,
  balance,
  busyRewardId,
  onRequest,
}: Props) {
  const headingId = useId();
  return (
    <View
      as="section"
      gap={3}
      className="token-rewards-section"
      attributes={{ "aria-labelledby": headingId }}
    >
      <View gap={1}>
        <Text as="h3" variant="headline-3" attributes={{ id: headingId }}>
          Rewards
        </Text>
        <Text color="neutral-faded">
          Tokens are family points for rewards. They are not money or account
          value.
        </Text>
      </View>

      {rewards.length === 0 ? (
        <Text className="token-empty-state">
          No rewards are available right now.
        </Text>
      ) : (
        <View
          as="ul"
          gap={2}
          className="token-reward-list"
          attributes={{ "aria-label": "Available rewards" }}
        >
          {rewards.map((reward) => {
            const affordable = balance >= reward.token_cost;
            const needed = reward.token_cost - balance;
            const helpId = `reward-affordability-${reward.id}`;
            return (
              <View.Item as="li" key={reward.id} attributes={{ "aria-label": reward.name }}>
                <div className="token-reward-row">
                  <div className="token-reward-copy">
                    <Text weight="medium">{reward.name}</Text>
                    {reward.description && (
                      <Text variant="caption-1" color="neutral-faded">
                        {reward.description}
                      </Text>
                    )}
                    <Text variant="caption-1" color="neutral-faded">
                      {reward.token_cost} token{reward.token_cost === 1 ? "" : "s"}
                    </Text>
                    {!affordable && (
                      <Text
                        variant="caption-1"
                        className="token-affordability-note"
                        attributes={{ id: helpId }}
                      >
                        You need {needed} more token{needed === 1 ? "" : "s"} for
                        this reward.
                      </Text>
                    )}
                  </div>
                  <Button
                    variant="solid"
                    disabled={!affordable || busyRewardId === reward.id}
                    attributes={{ "aria-describedby": affordable ? undefined : helpId }}
                    onClick={() => onRequest(reward)}
                  >
                    Request reward
                  </Button>
                </div>
              </View.Item>
            );
          })}
        </View>
      )}
    </View>
  );
}
