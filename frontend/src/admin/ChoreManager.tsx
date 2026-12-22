import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type TouchEvent,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  FormControl,
  Loader,
  Select,
  Switch,
  Text,
  TextArea,
  TextField,
  View,
} from "reshaped";
import { ApiError } from "../api/client";
import { minimumAgeLabel } from "./age";
import {
  addChecklistItem,
  createChore,
  deleteChecklistItem,
  isUnauthorized,
  listChores,
  reorderChecklist,
  updateChecklistItem,
  updateChore,
  type ChoreClassification,
  type ManagedChecklistItem,
  type ManagedChore,
} from "./api";

type Props = {
  onSessionExpired: () => void;
};

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

const CHORE_WEIGHT_MIN = 0;
const CHORE_WEIGHT_MAX = 10;
const CHORE_WEIGHT_ERROR =
  `Weight must be a whole number between ${CHORE_WEIGHT_MIN} ` +
  `and ${CHORE_WEIGHT_MAX}.`;
const TOKEN_VALUE_ERROR = "Token value must be a whole number that is 0 or more.";
const TOKEN_VALUE_HELP =
  "0 earns no tokens; existing assignments keep their saved value.";

const MINIMUM_AGE_MIN = 0;
const MINIMUM_AGE_MAX = 120;
const MINIMUM_AGE_ERROR =
  `Minimum age must be a whole number between ${MINIMUM_AGE_MIN} ` +
  `and ${MINIMUM_AGE_MAX}, or left empty for no minimum.`;

const CLASSIFICATION_OPTIONS: { value: ChoreClassification; label: string }[] = [
  { value: "primary", label: "Primary" },
  { value: "secondary", label: "Secondary" },
  { value: "tertiary", label: "Tertiary" },
];

function isChoreClassification(value: string): value is ChoreClassification {
  return CLASSIFICATION_OPTIONS.some((option) => option.value === value);
}

function classificationLabel(classification: ChoreClassification | null): string {
  if (!classification) return "Unclassified";
  return (
    CLASSIFICATION_OPTIONS.find((option) => option.value === classification)?.label ??
    "Unclassified"
  );
}

function parseMinimumAge(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (
    !Number.isInteger(value) ||
    value < MINIMUM_AGE_MIN ||
    value > MINIMUM_AGE_MAX
  ) {
    return undefined;
  }
  return value;
}

function parseWeight(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (
    !Number.isInteger(value) ||
    value < CHORE_WEIGHT_MIN ||
    value > CHORE_WEIGHT_MAX
  ) {
    return null;
  }
  return value;
}

function parseTokenValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

export function ChoreManager({ onSessionExpired }: Props) {
  const [chores, setChores] = useState<ManagedChore[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [weight, setWeight] = useState("1");
  const [tokenValue, setTokenValue] = useState("0");
  const [classification, setClassification] = useState<ChoreClassification>(
    "primary",
  );
  const [minimumAge, setMinimumAge] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const rawIndex = chores.findIndex((c) => c.id === selectedId);
  const activeIndex =
    chores.length === 0 || selectedId === null || rawIndex === -1 ? 0 : rawIndex;
  const activeChore = chores[activeIndex];

  const refresh = useCallback(async () => {
    try {
      setChores(await listChores());
    } catch (reason) {
      if (isUnauthorized(reason)) {
        onSessionExpired();
        return;
      }
      setError(errorMessage(reason, "Chores could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (chores.length === 0) return;
    if (selectedId === null || !chores.some((c) => c.id === selectedId)) {
      setSelectedId(chores[0].id);
    }
  }, [chores, selectedId]);

  async function run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError("");
    try {
      const result = await operation();
      await refresh();
      return result;
    } catch (reason) {
      if (isUnauthorized(reason)) {
        onSessionExpired();
        return undefined;
      }
      setError(errorMessage(reason, "The chore update failed."));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      typeof target.closest === "function" &&
      target.closest(
        'input, textarea, select, button, a, [role=switch], [role=button], [contenteditable]',
      )
    ) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    if (touch) {
      touchStart.current = { x: touch.clientX, y: touch.clientY };
    }
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) <= 50) return;
    if (Math.abs(dx) <= 1.5 * Math.abs(dy)) return;
    // Instant switching with no animation, so prefers-reduced-motion is
    // trivially satisfied.
    if (dx < 0) {
      if (activeIndex < chores.length - 1) {
        setSelectedId(chores[activeIndex + 1].id);
      }
    } else if (activeIndex > 0) {
      setSelectedId(chores[activeIndex - 1].id);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) {
      setError("Chore name must not be blank.");
      return;
    }
    const parsedWeight = parseWeight(weight);
    if (parsedWeight === null) {
      setError(CHORE_WEIGHT_ERROR);
      return;
    }
    const parsedMinimumAge = parseMinimumAge(minimumAge);
    if (parsedMinimumAge === undefined) {
      setError(MINIMUM_AGE_ERROR);
      return;
    }
    const parsedTokenValue = parseTokenValue(tokenValue);
    if (parsedTokenValue === null) {
      setError(TOKEN_VALUE_ERROR);
      return;
    }
    const created = await run(() =>
      createChore({
        name: cleaned,
        description: description.trim(),
        weight: parsedWeight,
        tokenValue: parsedTokenValue,
        classification,
        minimumAge: parsedMinimumAge,
      }),
    );
    if (created) {
      setSelectedId(created.id);
      setName("");
      setDescription("");
      setWeight("1");
      setMinimumAge("");
      setTokenValue("0");
    }
  }

  async function saveChore(
    chore: ManagedChore,
    changes: {
      name: string;
      description: string;
      weight: string;
      tokenValue: string;
      classification: string;
      minimumAge: string;
    },
  ) {
    const cleaned = changes.name.trim();
    if (!cleaned) {
      setError("Chore name must not be blank.");
      return;
    }
    const parsedWeight = parseWeight(changes.weight);
    if (parsedWeight === null) {
      setError(CHORE_WEIGHT_ERROR);
      return;
    }
    const parsedMinimumAge = parseMinimumAge(changes.minimumAge);
    if (parsedMinimumAge === undefined) {
      setError(MINIMUM_AGE_ERROR);
      return;
    }
    const parsedTokenValue = parseTokenValue(changes.tokenValue);
    if (parsedTokenValue === null) {
      setError(TOKEN_VALUE_ERROR);
      return;
    }
    const nextClassification = isChoreClassification(changes.classification)
      ? changes.classification
      : null;
    await run(() =>
      updateChore(chore.id, {
        name: cleaned,
        description: changes.description.trim(),
        weight: parsedWeight,
        minimum_age: parsedMinimumAge,
        token_value: parsedTokenValue,
        ...(nextClassification ? { classification: nextClassification } : {}),
      }),
    );
  }

  async function toggleChore(chore: ManagedChore) {
    await run(() => updateChore(chore.id, { is_active: !chore.is_active }));
  }

  async function addItem(
    chore: ManagedChore,
    label: string,
    isRequired: boolean,
  ) {
    const cleaned = label.trim();
    if (!cleaned) {
      setError("Checklist label must not be blank.");
      return;
    }
    await run(() => addChecklistItem(chore.id, cleaned, isRequired));
  }

  async function updateItem(
    chore: ManagedChore,
    item: ManagedChecklistItem,
    changes: {
      label?: string;
      is_active?: boolean;
      is_required?: boolean;
    },
  ) {
    const cleaned = changes.label?.trim();
    if (cleaned !== undefined && !cleaned) {
      setError("Checklist label must not be blank.");
      return;
    }
    await run(() =>
      updateChecklistItem(chore.id, item.id, {
        ...(cleaned !== undefined ? { label: cleaned } : {}),
        ...(changes.is_active !== undefined
          ? { is_active: changes.is_active }
          : {}),
        ...(changes.is_required !== undefined
          ? { is_required: changes.is_required }
          : {}),
      }),
    );
  }

  async function removeItem(chore: ManagedChore, item: ManagedChecklistItem) {
    await run(() => deleteChecklistItem(chore.id, item.id));
  }

  async function moveItem(chore: ManagedChore, index: number, offset: number) {
    const target = index + offset;
    if (target < 0 || target >= chore.checklist_items.length) return;
    const ordered = chore.checklist_items.map((item) => item.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    await run(() => reorderChecklist(chore.id, ordered));
  }

  return (
    <Card
      as="section"
      padding={5}
      borderRadius="large"
      className="admin-panel admin-chore-panel"
      attributes={{
        "aria-labelledby": "chore-catalog-heading",
        id: "chore-catalog",
      }}
    >
      <View gap={4}>
        <View gap={1}>
          <Text
            as="h2"
            variant="headline-2"
            attributes={{ id: "chore-catalog-heading" }}
          >
            Chore catalog
          </Text>
          <Text color="neutral-faded">
            New chores start inactive. Add at least one active checklist item
            before activating a chore. Mark an item optional when it is guidance
            rather than required for daily completion. Primary chores join the
            weekly rotation; secondary and tertiary chores stay in the catalog
            only. A chore marked Unclassified is left out of the weekly
            rotation until an administrator classifies it. A minimum age limits
            automatic weekly generation to children who have reached it; leave
            it empty for no minimum. Catalog edits never rewrite historical
            assignments.
          </Text>
        </View>

        {error && (
          <Alert color="critical" title="Chore update failed">
            {error}
          </Alert>
        )}

        <div className="admin-split admin-chore-grid">
          <Card
            as="section"
            padding={4}
            borderRadius="medium"
            className="admin-subpanel admin-form-panel"
          >
            <form onSubmit={(event) => void handleCreate(event)}>
              <View gap={3}>
                <Text as="h3" variant="headline-3">
                  Add a chore
                </Text>
                <FormControl id="new-chore-name">
                  <FormControl.Label>New chore name</FormControl.Label>
                  <TextField
                    name="name"
                    value={name}
                    onChange={({ value }) => setName(value)}
                    inputAttributes={{ required: true }}
                  />
                </FormControl>
                <FormControl id="new-chore-description">
                  <FormControl.Label>New chore description</FormControl.Label>
                  <TextArea
                    name="description"
                    value={description}
                    onChange={({ value }) => setDescription(value)}
                    resize="auto"
                  />
                </FormControl>
                <FormControl id="new-chore-weight">
                  <FormControl.Label>New chore weight (0–10)</FormControl.Label>
                  <TextField
                    name="weight"
                    value={weight}
                    onChange={({ value }) => setWeight(value)}
                    inputAttributes={{ type: "number", step: "any" }}
                  />
                  <Text variant="caption-1" color="neutral-faded">
                    0 means no reward weight; 1 is the baseline.
                  </Text>
                </FormControl>
                <FormControl id="new-chore-minimum-age">
                  <FormControl.Label>
                    New chore minimum age (optional)
                  </FormControl.Label>
                  <TextField
                    name="minimum_age"
                    value={minimumAge}
                    onChange={({ value }) => setMinimumAge(value)}
                    inputAttributes={{ type: "number", step: "any" }}
                  />
                  <Text variant="caption-1" color="neutral-faded">
                    Leave empty for no minimum age. Generation judges age on
                    the day it runs.
                  </Text>
                </FormControl>
                <FormControl id="new-chore-token-value">
                  <FormControl.Label>New chore token value</FormControl.Label>
                  <TextField
                    name="token_value"
                    value={tokenValue}
                    onChange={({ value }) => setTokenValue(value)}
                    inputAttributes={{ type: "number", step: "any" }}
                  />
                  <Text variant="caption-1" color="neutral-faded">
                    {TOKEN_VALUE_HELP}
                  </Text>
                </FormControl>
                <FormControl id="new-chore-classification">
                  <FormControl.Label>New chore classification</FormControl.Label>
                  <Select
                    name="classification"
                    value={classification}
                    onChange={({ value }) => {
                      if (isChoreClassification(value)) {
                        setClassification(value);
                      }
                    }}
                  >
                    {CLASSIFICATION_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                  <Text variant="caption-1" color="neutral-faded">
                    Primary chores join the weekly rotation. Secondary and
                    tertiary chores stay in the catalog only.
                  </Text>
                </FormControl>
                <View direction="row">
                  <Button type="submit" disabled={busy}>
                    Create chore
                  </Button>
                </View>
              </View>
            </form>
          </Card>

          <div className="admin-list-panel">
            <div className="admin-list-heading">
              <Text as="h3" variant="headline-3">
                Weekly catalog
              </Text>
            </div>

            {loading ? (
              <View
                align="center"
                gap={2}
                padding={4}
                attributes={{ role: "status" }}
              >
                <Loader ariaLabel="Loading chores" />
                <Text color="neutral-faded">Loading chores…</Text>
              </View>
            ) : chores.length === 0 ? (
              <Alert color="neutral" title="No chores yet">
                Add the first chore using the form above.
              </Alert>
            ) : (
              <View gap={2}>
                <View
                  as="nav"
                  direction="row"
                  align="center"
                  justify="space-between"
                  gap={2}
                  wrap
                  className="admin-chore-carousel-nav"
                  attributes={{ "aria-label": "Chore navigation" }}
                >
                  <Button
                    variant="outline"
                    disabled={activeIndex === 0}
                    onClick={() => {
                      if (activeIndex > 0) {
                        setSelectedId(chores[activeIndex - 1].id);
                      }
                    }}
                  >
                    Previous
                  </Button>
                  <Text attributes={{ role: "status", "aria-live": "polite" }}>
                    Chore {activeIndex + 1} of {chores.length}
                  </Text>
                  <Button
                    variant="outline"
                    disabled={activeIndex === chores.length - 1}
                    onClick={() => {
                      if (activeIndex < chores.length - 1) {
                        setSelectedId(chores[activeIndex + 1].id);
                      }
                    }}
                  >
                    Next
                  </Button>
                </View>
                <FormControl id="chore-selector">
                  <FormControl.Label>Choose chore</FormControl.Label>
                  <Select
                    name="chore-selector"
                    value={activeChore ? String(activeChore.id) : ""}
                    onChange={({ value }) => {
                      const id = Number(value);
                      if (!Number.isNaN(id)) {
                        setSelectedId(id);
                      }
                    }}
                  >
                    {chores.map((chore, index) => (
                      <option key={chore.id} value={String(chore.id)}>
                        {index + 1}. {chore.name}
                      </option>
                    ))}
                  </Select>
                </FormControl>
                <div
                  className="admin-chore-list admin-chore-carousel"
                  onTouchStart={handleTouchStart}
                  onTouchEnd={handleTouchEnd}
                >
                  {chores.map((chore, index) => (
                    <div key={chore.id} hidden={index !== activeIndex}>
                      <ChoreCard
                        chore={chore}
                        busy={busy}
                        onSave={(changes) => void saveChore(chore, changes)}
                        onToggle={() => void toggleChore(chore)}
                        onAddItem={(label, isRequired) =>
                          void addItem(chore, label, isRequired)
                        }
                        onUpdateItem={(item, changes) =>
                          void updateItem(chore, item, changes)
                        }
                        onRemoveItem={(item) => void removeItem(chore, item)}
                        onMoveItem={(index, offset) =>
                          void moveItem(chore, index, offset)
                        }
                      />
                    </div>
                  ))}
                </div>
              </View>
            )}
          </div>
        </div>
      </View>
    </Card>
  );
}

type ChoreCardProps = {
  chore: ManagedChore;
  busy: boolean;
  onSave: (changes: {
    name: string;
    description: string;
    weight: string;
    tokenValue: string;
    classification: string;
    minimumAge: string;
  }) => void;
  onToggle: () => void;
  onAddItem: (label: string, isRequired: boolean) => void;
  onUpdateItem: (
    item: ManagedChecklistItem,
    changes: { label?: string; is_active?: boolean; is_required?: boolean },
  ) => void;
  onRemoveItem: (item: ManagedChecklistItem) => void;
  onMoveItem: (index: number, offset: number) => void;
};

function ChoreCard({
  chore,
  busy,
  onSave,
  onToggle,
  onAddItem,
  onUpdateItem,
  onRemoveItem,
  onMoveItem,
}: ChoreCardProps) {
  const [name, setName] = useState(chore.name);
  const [description, setDescription] = useState(chore.description);
  const [weight, setWeight] = useState(String(chore.weight));
  const [tokenValue, setTokenValue] = useState(String(chore.token_value));
  const [classification, setClassification] = useState(chore.classification ?? "");
  const [minimumAge, setMinimumAge] = useState(
    chore.minimum_age === null ? "" : String(chore.minimum_age),
  );
  const [newItemLabel, setNewItemLabel] = useState("");
  const [newItemRequired, setNewItemRequired] = useState(true);

  useEffect(() => setName(chore.name), [chore.name]);
  useEffect(() => setDescription(chore.description), [chore.description]);
  useEffect(() => setWeight(String(chore.weight)), [chore.weight]);
  useEffect(
    () => setTokenValue(String(chore.token_value)),
    [chore.token_value],
  );
  useEffect(
    () => setClassification(chore.classification ?? ""),
    [chore.classification],
  );
  useEffect(
    () => setMinimumAge(chore.minimum_age === null ? "" : String(chore.minimum_age)),
    [chore.minimum_age],
  );

  const activeItems = chore.checklist_items.filter((item) => item.is_active);

  return (
    <Card
      as="article"
      padding={4}
      borderRadius="medium"
      className="admin-subpanel admin-chore-card"
      attributes={{ "aria-label": `Chore ${chore.name}` }}
    >
      <View gap={3}>
        <View
          direction="row"
          align="center"
          justify="space-between"
          gap={2}
          wrap
        >
          <Text as="h3" variant="headline-3">
            {chore.name}
          </Text>
          <View direction="row" gap={2} align="center" wrap>
            <Badge
              color={chore.is_active ? "positive" : "neutral"}
              variant="faded"
            >
              {chore.is_active ? "Active" : "Inactive"}
            </Badge>
            <Badge
              color={chore.classification ? "primary" : "warning"}
              variant="faded"
            >
              {classificationLabel(chore.classification)}
            </Badge>
            <Badge color="neutral" variant="faded">
              {minimumAgeLabel(chore.minimum_age)}
            </Badge>
          </View>
        </View>

        <View gap={2}>
          <FormControl id={`chore-name-${chore.id}`}>
            <FormControl.Label>Chore name</FormControl.Label>
            <TextField
              name="name"
              value={name}
              onChange={({ value }) => setName(value)}
            />
          </FormControl>
          <FormControl id={`chore-description-${chore.id}`}>
            <FormControl.Label>Description</FormControl.Label>
            <TextArea
              name="description"
              value={description}
              onChange={({ value }) => setDescription(value)}
              resize="auto"
            />
          </FormControl>
          <FormControl id={`chore-weight-${chore.id}`}>
            <FormControl.Label>Weight (0–10)</FormControl.Label>
            <TextField
              name="weight"
              value={weight}
              onChange={({ value }) => setWeight(value)}
              inputAttributes={{ type: "number", step: "any" }}
            />
            <Text variant="caption-1" color="neutral-faded">
              0 means no reward weight; 1 is the baseline.
            </Text>
          </FormControl>
          <FormControl id={`chore-minimum-age-${chore.id}`}>
            <FormControl.Label>Minimum age (optional)</FormControl.Label>
            <TextField
              name={`minimum-age-${chore.id}`}
              value={minimumAge}
              onChange={({ value }) => setMinimumAge(value)}
              inputAttributes={{ type: "number", step: "any" }}
            />
            <Text variant="caption-1" color="neutral-faded">
              Leave empty for no minimum age. Applies to later generated weeks
              only.
            </Text>
          </FormControl>
          <FormControl id={`chore-token-value-${chore.id}`}>
            <FormControl.Label>Token value</FormControl.Label>
            <TextField
              name="token_value"
              value={tokenValue}
              onChange={({ value }) => setTokenValue(value)}
              inputAttributes={{ type: "number", step: "any" }}
            />
            <Text variant="caption-1" color="neutral-faded">
              {TOKEN_VALUE_HELP}
            </Text>
          </FormControl>
          <FormControl id={`chore-classification-${chore.id}`}>
            <FormControl.Label>Classification</FormControl.Label>
            <Select
              name={`classification-${chore.id}`}
              value={classification}
              placeholder="Choose a classification"
              onChange={({ value }) => setClassification(value)}
            >
              {CLASSIFICATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Text variant="caption-1" color="neutral-faded">
              Primary chores join the weekly rotation. Secondary and tertiary
              chores stay in the catalog only.
            </Text>
          </FormControl>
          <View direction="row" gap={2} wrap>
            <Button
              disabled={busy}
              onClick={() =>
                onSave({
                  name,
                  description,
                  weight,
                  tokenValue,
                  classification,
                  minimumAge,
                })
              }
            >
              Save chore details
            </Button>
            <Button
              variant="outline"
              disabled={busy || (!chore.is_active && activeItems.length === 0)}
              onClick={onToggle}
            >
              {chore.is_active ? "Deactivate chore" : "Activate chore"}
            </Button>
          </View>
        </View>

        <FormControl id={`new-checklist-item-${chore.id}`}>
          <FormControl.Label>Add checklist item</FormControl.Label>
          <View direction="row" gap={2} align="end" wrap>
            <View grow>
              <TextField
                name="label"
                value={newItemLabel}
                onChange={({ value }) => setNewItemLabel(value)}
              />
            </View>
            <Switch
              name={`new-checklist-required-${chore.id}`}
              checked={newItemRequired}
              onChange={({ checked }) => setNewItemRequired(checked)}
              size="small"
            >
              Required
            </Switch>
            <Button
              disabled={busy}
              onClick={() => {
                onAddItem(newItemLabel, newItemRequired);
                setNewItemLabel("");
                setNewItemRequired(true);
              }}
            >
              Add item
            </Button>
          </View>
        </FormControl>

        {chore.checklist_items.length === 0 ? (
          <Alert color="neutral" title="No checklist items">
            Add at least one checklist item before activating this chore.
          </Alert>
        ) : (
          <View
            as="ol"
            gap={2}
            className="admin-checklist-list"
            attributes={{ "aria-label": `Checklist for ${chore.name}` }}
          >
            {chore.checklist_items.map((item, index) => (
              <ChecklistItemRow
                key={`${item.id}-${item.label}-${item.is_active}`}
                chore={chore}
                item={item}
                index={index}
                activeItemCount={activeItems.length}
                busy={busy}
                onSave={(label) => onUpdateItem(item, { label })}
                onToggle={(isActive) =>
                  onUpdateItem(item, { is_active: isActive })
                }
                onToggleRequired={(isRequired) =>
                  onUpdateItem(item, { is_required: isRequired })
                }
                onMove={(offset) => onMoveItem(index, offset)}
                onRemove={() => onRemoveItem(item)}
              />
            ))}
          </View>
        )}
      </View>
    </Card>
  );
}

type ChecklistRowProps = {
  chore: ManagedChore;
  item: ManagedChecklistItem;
  index: number;
  activeItemCount: number;
  busy: boolean;
  onSave: (label: string) => void;
  onToggle: (isActive: boolean) => void;
  onToggleRequired: (isRequired: boolean) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
};

function ChecklistItemRow({
  chore,
  item,
  index,
  activeItemCount,
  busy,
  onSave,
  onToggle,
  onToggleRequired,
  onMove,
  onRemove,
}: ChecklistRowProps) {
  const [label, setLabel] = useState(item.label);

  useEffect(() => setLabel(item.label), [item.label]);

  const removeBlocked =
    chore.is_active && item.is_active && activeItemCount <= 1;

  return (
    <View.Item as="li" attributes={{ "aria-label": item.label }}>
      <Card padding={3} borderRadius="medium" className="admin-checklist-row">
        <View gap={2}>
          <TextField
            name={`checklist-label-${item.id}`}
            value={label}
            onChange={({ value }) => setLabel(value)}
            inputAttributes={{
              "aria-label": `Checklist item ${index + 1} for ${chore.name}`,
            }}
          />
          <View direction="row" gap={2} align="center" wrap>
            <Button disabled={busy} onClick={() => onSave(label)}>
              Save item
            </Button>
            <Switch
              name={`checklist-active-${item.id}`}
              checked={item.is_active}
              onChange={({ checked }) => onToggle(checked)}
              size="small"
            >
              Active
            </Switch>
            <Switch
              name={`checklist-required-${item.id}`}
              checked={item.is_required}
              onChange={({ checked }) => onToggleRequired(checked)}
              size="small"
            >
              Required
            </Switch>
            <Button
              variant="outline"
              size="small"
              disabled={busy || index === 0}
              onClick={() => onMove(-1)}
            >
              Move up
            </Button>
            <Button
              variant="outline"
              size="small"
              disabled={busy || index === chore.checklist_items.length - 1}
              onClick={() => onMove(1)}
            >
              Move down
            </Button>
            <Button
              variant="ghost"
              color="critical"
              size="small"
              disabled={busy || removeBlocked}
              onClick={onRemove}
            >
              Remove
            </Button>
          </View>
        </View>
      </Card>
    </View.Item>
  );
}
