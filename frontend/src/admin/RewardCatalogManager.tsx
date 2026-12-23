import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  createReward,
  isUnauthorized,
  listRewards,
  reorderRewards,
  updateReward,
  type AdminReward,
} from "./api";

type Props = {
  refreshKey: number;
  onChanged: () => void;
  onSessionExpired: () => void;
};

const LOAD_ERROR = "We couldn't load the reward catalog. Try again.";
const COST_ERROR = "Reward cost must be a whole number that is 1 or more.";

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

function parseCost(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

export function RewardCatalogManager({
  refreshKey,
  onChanged,
  onSessionExpired,
}: Props) {
  const [rewards, setRewards] = useState<AdminReward[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [cost, setCost] = useState("5");
  const [isActive, setIsActive] = useState(true);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const loadedRewards = await listRewards(signal);
        setRewards(loadedRewards);
        setLoadError("");
      } catch (reason) {
        if (signal?.aborted) return;
        if (isUnauthorized(reason)) {
          onSessionExpired();
          return;
        }
        setLoadError(errorMessage(reason, LOAD_ERROR));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [onSessionExpired],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey, reloadKey]);

  const isBusy = useCallback((key: string) => busyKeys.has(key), [busyKeys]);

  async function run(key: string, operation: () => Promise<unknown>) {
    if (busyKeys.has(key)) return;
    setBusyKeys((current) => new Set(current).add(key));
    setError("");
    try {
      await operation();
      onChanged();
    } catch (reason) {
      if (isUnauthorized(reason)) {
        onSessionExpired();
        return;
      }
      setError(errorMessage(reason, "The reward update failed."));
    } finally {
      setBusyKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  async function handleCreate() {
    const cleaned = name.trim();
    if (!cleaned) {
      setError("Reward name must not be blank.");
      return;
    }
    const parsedCost = parseCost(cost);
    if (parsedCost === null) {
      setError(COST_ERROR);
      return;
    }
    await run("create", async () => {
      await createReward({
        name: cleaned,
        description: description.trim(),
        tokenCost: parsedCost,
        isActive,
      });
      setName("");
      setDescription("");
      setCost("5");
      setIsActive(true);
    });
  }

  async function moveReward(index: number, offset: number) {
    const target = index + offset;
    if (target < 0 || target >= rewards.length) return;
    const ordered = rewards.map((reward) => reward.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    await run(`move-${rewards[index].id}`, () =>
      reorderRewards(ordered),
    );
  }

  return (
    <Card
      as="section"
      padding={5}
      borderRadius="large"
      className="admin-panel admin-reward-panel"
      attributes={{
        "aria-labelledby": "admin-reward-catalog-heading",
        id: "reward-catalog",
      }}
    >
      <View gap={4}>
        <View gap={1}>
          <Text
            as="h2"
            variant="headline-2"
            attributes={{ id: "admin-reward-catalog-heading" }}
          >
            Reward catalog
          </Text>
          <Text color="neutral-faded">
            Rewards are family points, never money or account value. Editing or
            deactivating a reward never rewrites an existing request; request
            snapshots keep their name, description, and cost.
          </Text>
        </View>

        {loadError && (
          <Alert
            color="critical"
            title="Reward catalog is unavailable"
            actionsSlot={
              <Button
                variant="outline"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                Try again
              </Button>
            }
          >
            {loadError}
          </Alert>
        )}

        {error && (
          <Alert
            color="critical"
            title="Reward catalog update failed"
            actionsSlot={
              <Button
                variant="outline"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                Try again
              </Button>
            }
          >
            {error}
          </Alert>
        )}

        <Card
          as="section"
          padding={4}
          borderRadius="medium"
          className="admin-subpanel admin-form-panel"
        >
          <View gap={3}>
            <Text as="h3" variant="headline-3">
              Add a reward
            </Text>
            <div className="admin-form-grid">
              <label className="admin-field">
                <span>Reward name</span>
                <input
                  type="text"
                  name="reward-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="admin-field">
                <span>Reward cost (tokens)</span>
                <input
                  type="number"
                  name="reward-cost"
                  min="1"
                  step="1"
                  value={cost}
                  onChange={(event) => setCost(event.target.value)}
                />
              </label>
            </div>
            <label className="admin-field">
              <span>Reward description</span>
              <textarea
                name="reward-description"
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label className="admin-checkbox-field">
              <input
                type="checkbox"
                name="reward-active"
                checked={isActive}
                onChange={(event) => setIsActive(event.target.checked)}
              />
              <span>Active in the child reward list</span>
            </label>
            <View direction="row">
              <Button
                disabled={isBusy("create")}
                loading={isBusy("create")}
                onClick={() => void handleCreate()}
              >
                Create reward
              </Button>
            </View>
          </View>
        </Card>

        {loading ? (
          <View align="center" gap={2} padding={4} attributes={{ role: "status" }}>
            <Loader ariaLabel="Loading rewards" />
            <Text color="neutral-faded">Loading rewards&hellip;</Text>
          </View>
        ) : rewards.length === 0 ? (
          <Alert color="neutral" title="No rewards yet">
            Create the first reward using the form above.
          </Alert>
        ) : (
          <div className="admin-reward-list">
            {rewards.map((reward, index) => (
              <RewardRow
                key={`${reward.id}-${reward.name}-${reward.token_cost}-${reward.is_active}`}
                reward={reward}
                index={index}
                total={rewards.length}
                isBusy={isBusy}
                onSave={(changes) =>
                  void run(`save-${reward.id}`, () =>
                    updateReward(reward.id, changes),
                  )
                }
                onToggle={() =>
                  void run(`toggle-${reward.id}`, () =>
                    updateReward(reward.id, { is_active: !reward.is_active }),
                  )
                }
                onMove={(offset) => void moveReward(index, offset)}
              />
            ))}
          </div>
        )}
      </View>
    </Card>
  );
}

type RewardRowProps = {
  reward: AdminReward;
  index: number;
  total: number;
  isBusy: (key: string) => boolean;
  onSave: (changes: {
    name: string;
    description: string;
    token_cost: number;
  }) => void;
  onToggle: () => void;
  onMove: (offset: number) => void;
};

function RewardRow({
  reward,
  index,
  total,
  isBusy,
  onSave,
  onToggle,
  onMove,
}: RewardRowProps) {
  const [name, setName] = useState(reward.name);
  const [description, setDescription] = useState(reward.description);
  const [cost, setCost] = useState(String(reward.token_cost));
  const [localError, setLocalError] = useState("");

  useEffect(() => setName(reward.name), [reward.name]);
  useEffect(() => setDescription(reward.description), [reward.description]);
  useEffect(() => setCost(String(reward.token_cost)), [reward.token_cost]);

  const saveKey = `save-${reward.id}`;
  const toggleKey = `toggle-${reward.id}`;
  const moveKey = `move-${reward.id}`;

  function handleSave() {
    const cleaned = name.trim();
    if (!cleaned) {
      setLocalError("Reward name must not be blank.");
      return;
    }
    const parsedCost = parseCost(cost);
    if (parsedCost === null) {
      setLocalError(COST_ERROR);
      return;
    }
    setLocalError("");
    onSave({
      name: cleaned,
      description: description.trim(),
      token_cost: parsedCost,
    });
  }

  return (
    <Card
      as="article"
      padding={4}
      borderRadius="medium"
      className="admin-subpanel admin-reward-row"
      attributes={{ "aria-label": `Reward ${reward.name}` }}
    >
      <View gap={3}>
        <View direction="row" align="center" justify="space-between" gap={2} wrap>
          <Text as="h3" variant="headline-3">
            {reward.name}
          </Text>
          <Badge
            color={reward.is_active ? "positive" : "neutral"}
            variant="faded"
          >
            {reward.is_active ? "Active" : "Inactive"}
          </Badge>
        </View>
        {localError && (
          <Alert color="critical" title="Reward details are invalid">
            {localError}
          </Alert>
        )}
        <div className="admin-form-grid">
          <label className="admin-field">
            <span>Reward name for {reward.name}</span>
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="admin-field">
            <span>Reward cost for {reward.name}</span>
            <input
              type="number"
              min="1"
              step="1"
              value={cost}
              onChange={(event) => setCost(event.target.value)}
            />
          </label>
        </div>
        <label className="admin-field">
          <span>Reward description for {reward.name}</span>
          <textarea
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <View direction="row" gap={2} wrap>
          <Button
            disabled={isBusy(saveKey)}
            loading={isBusy(saveKey)}
            onClick={handleSave}
          >
            Save reward
          </Button>
          <Button
            variant="outline"
            disabled={isBusy(toggleKey)}
            loading={isBusy(toggleKey)}
            onClick={onToggle}
          >
            {reward.is_active ? "Deactivate reward" : "Activate reward"}
          </Button>
          <Button
            variant="outline"
            size="small"
            disabled={isBusy(moveKey) || index === 0}
            onClick={() => onMove(-1)}
          >
            Move up
          </Button>
          <Button
            variant="outline"
            size="small"
            disabled={isBusy(moveKey) || index === total - 1}
            onClick={() => onMove(1)}
          >
            Move down
          </Button>
        </View>
      </View>
    </Card>
  );
}
