import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Loader, Text, View } from "reshaped";
import { ApiError } from "../api/client";
import {
  createTokenAdjustment,
  isUnauthorized,
  listTokenBalances,
  type TokenBalance,
} from "./api";

type Props = {
  refreshKey: number;
  onChanged: () => void;
  onSessionExpired: () => void;
};

const LOAD_ERROR = "We couldn't load children for adjustments. Try again.";
const AMOUNT_ERROR = "Amount must be a whole number that is 1 or more.";
const REASON_ERROR = "Reason is required before adjusting tokens.";

type PendingAdjustment = {
  familyMemberId: number;
  childName: string;
  signedAmount: number;
  reason: string;
};

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof ApiError ? reason.message : fallback;
}

function parseAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

function signedLabel(amount: number): string {
  return `${amount > 0 ? "+" : ""}${amount} tokens`;
}

export function TokenAdjustmentForm({
  refreshKey,
  onChanged,
  onSessionExpired,
}: Props) {
  const [balances, setBalances] = useState<TokenBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [familyMemberId, setFamilyMemberId] = useState("");
  const [direction, setDirection] = useState<"add" | "deduct">("add");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState<PendingAdjustment | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const loaded = await listTokenBalances(signal);
        setBalances(loaded);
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

  useEffect(() => {
    if (!pending) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    );
    if (focusable.length > 0) {
      focusable[0].focus();
    } else {
      dialog.focus();
    }
  }, [pending]);

  function restoreFocus() {
    const target = previousFocus.current;
    previousFocus.current = null;
    if (target && typeof target.focus === "function") {
      target.focus();
    }
  }

  function closeDialog() {
    if (submitting) return;
    setPending(null);
    restoreFocus();
  }

  function handleReview() {
    const selected = balances.find(
      (balance) => String(balance.family_member_id) === familyMemberId,
    );
    if (!selected) {
      setFormError("Choose a child before reviewing an adjustment.");
      return;
    }
    const parsed = parseAmount(amount);
    if (parsed === null) {
      setFormError(AMOUNT_ERROR);
      return;
    }
    const cleanedReason = reason.trim();
    if (!cleanedReason) {
      setFormError(REASON_ERROR);
      return;
    }
    setFormError("");
    setError("");
    setSuccess("");
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : triggerRef.current;
    setPending({
      familyMemberId: selected.family_member_id,
      childName: selected.display_name,
      signedAmount: direction === "add" ? parsed : -parsed,
      reason: cleanedReason,
    });
  }

  async function handleConfirm() {
    if (!pending || submitting) return;
    setSubmitting(true);
    setError("");
    setSuccess("");
    try {
      const result = await createTokenAdjustment({
        familyMemberId: pending.familyMemberId,
        amount: pending.signedAmount,
        reason: pending.reason,
      });
      setSuccess(
        `Adjustment saved for ${pending.childName}: previous balance ${result.previous_balance} tokens, new balance ${result.new_balance} tokens (${signedLabel(result.transaction.amount)}).`,
      );
      setPending(null);
      restoreFocus();
      setReason("");
      setAmount("");
      setDirection("add");
      onChanged();
    } catch (reason) {
      if (isUnauthorized(reason)) {
        setPending(null);
        restoreFocus();
        onSessionExpired();
        return;
      }
      const message = errorMessage(
        reason,
        "The token adjustment could not be completed.",
      );
      setPending(null);
      restoreFocus();
      setError(message);
      if (reason instanceof ApiError && reason.status === 409) {
        onChanged();
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeDialog();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <Card
      as="section"
      padding={5}
      borderRadius="large"
      className="admin-panel admin-adjustment-panel"
      attributes={{
        "aria-labelledby": "admin-token-adjustment-heading",
        id: "token-adjustments",
      }}
    >
      <View gap={4}>
        <View gap={1}>
          <Text
            as="h2"
            variant="headline-2"
            attributes={{ id: "admin-token-adjustment-heading" }}
          >
            Manual token adjustment
          </Text>
          <Text color="neutral-faded">
            Administrator adjustments correct the ledger for reasons such as a
            bonus or correction. Every adjustment needs a reason and is kept
            forever. Existing balances are never overwritten.
          </Text>
        </View>

        {success && (
          <Alert color="positive" title="Token adjustment saved">
            {success}
          </Alert>
        )}

        {loadError && (
          <Alert
            color="critical"
            title="Adjustment options are unavailable"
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
            title="Token adjustment failed"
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

        {formError && (
          <Alert color="critical" title="Check the adjustment form">
            {formError}
          </Alert>
        )}

        {loading ? (
          <View align="center" gap={2} padding={4} attributes={{ role: "status" }}>
            <Loader ariaLabel="Loading children for adjustments" />
            <Text color="neutral-faded">Loading children&hellip;</Text>
          </View>
        ) : balances.length === 0 ? (
          <Alert color="neutral" title="No active children">
            Add an active family member before making token adjustments.
          </Alert>
        ) : (
          <View gap={3} className="admin-adjustment-form">
            <div className="admin-form-grid">
              <label className="admin-field">
                <span>Child</span>
                <select
                  name="adjustment-child"
                  value={familyMemberId}
                  onChange={(event) => setFamilyMemberId(event.target.value)}
                >
                  <option value="">Choose a child</option>
                  {balances.map((balance) => (
                    <option
                      key={balance.family_member_id}
                      value={balance.family_member_id}
                    >
                      {balance.display_name} ({balance.balance} tokens)
                    </option>
                  ))}
                </select>
              </label>
              <label className="admin-field">
                <span>Token amount</span>
                <input
                  type="number"
                  name="adjustment-amount"
                  min="1"
                  step="1"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </label>
            </div>

            <fieldset className="admin-radio-group">
              <legend>Adjustment direction</legend>
              <label>
                <input
                  type="radio"
                  name="adjustment-direction"
                  value="add"
                  checked={direction === "add"}
                  onChange={() => setDirection("add")}
                />
                <span>Add tokens</span>
              </label>
              <label>
                <input
                  type="radio"
                  name="adjustment-direction"
                  value="deduct"
                  checked={direction === "deduct"}
                  onChange={() => setDirection("deduct")}
                />
                <span>Deduct tokens</span>
              </label>
            </fieldset>

            <label className="admin-field">
              <span>Reason</span>
              <textarea
                name="adjustment-reason"
                rows={2}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>

            <View direction="row">
              <Button
                ref={triggerRef}
                disabled={submitting}
                onClick={handleReview}
              >
                Review adjustment
              </Button>
            </View>
          </View>
        )}

        {pending && (
          <div
            className="chore-claim-dialog-backdrop"
            onClick={(event) => {
              if (event.target === event.currentTarget) closeDialog();
            }}
          >
            <div
              ref={dialogRef}
              className="chore-claim-dialog admin-confirm-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="adjustment-dialog-title"
              aria-describedby="adjustment-dialog-description"
              tabIndex={-1}
              onKeyDown={handleDialogKeyDown}
            >
              <Text
                as="h2"
                variant="headline-3"
                attributes={{ id: "adjustment-dialog-title" }}
              >
                Confirm token adjustment
              </Text>
              <Text attributes={{ id: "adjustment-dialog-description" }}>
                Confirm this adjustment for {pending.childName}:{" "}
                <strong>{signedLabel(pending.signedAmount)}</strong>.
              </Text>
              <Text variant="caption-1">Reason: {pending.reason}</Text>
              <View direction="row" gap={2} justify="end">
                <Button
                  variant="outline"
                  disabled={submitting}
                  onClick={closeDialog}
                >
                  Cancel
                </Button>
                <Button
                  disabled={submitting}
                  loading={submitting}
                  loadingAriaLabel="Saving token adjustment"
                  onClick={() => void handleConfirm()}
                >
                  Confirm adjustment
                </Button>
              </View>
            </div>
          </div>
        )}
      </View>
    </Card>
  );
}
