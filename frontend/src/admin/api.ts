import { ApiError, apiRequest } from "../api/client";

export type FamilyMember = {
  id: number;
  display_name: string;
  is_active: boolean;
  date_of_birth: string | null;
};

export type ManagedChecklistItem = {
  id: number;
  label: string;
  position: number;
  is_active: boolean;
  is_required: boolean;
};

export type ChoreClassification = "primary" | "secondary" | "tertiary";

export type ManagedChore = {
  id: number;
  name: string;
  description: string;
  weight: number;
  token_value: number;
  is_active: boolean;
  classification: ChoreClassification | null;
  minimum_age: number | null;
  checklist_items: ManagedChecklistItem[];
};

export function isUnauthorized(reason: unknown): boolean {
  return reason instanceof ApiError && reason.status === 401;
}

export function listFamilyMembers(signal?: AbortSignal): Promise<FamilyMember[]> {
  return apiRequest<FamilyMember[]>("/family-members", { signal });
}

export function createFamilyMember(args: {
  displayName: string;
  isActive: boolean;
  dateOfBirth?: string | null;
}): Promise<FamilyMember> {
  return apiRequest<FamilyMember>("/family-members", {
    method: "POST",
    body: JSON.stringify({
      display_name: args.displayName,
      is_active: args.isActive,
      ...(args.dateOfBirth !== undefined
        ? { date_of_birth: args.dateOfBirth }
        : {}),
    }),
  });
}

export function updateFamilyMember(
  familyMemberId: number,
  changes: {
    display_name?: string;
    is_active?: boolean;
    date_of_birth?: string | null;
  },
): Promise<FamilyMember> {
  return apiRequest<FamilyMember>(`/family-members/${familyMemberId}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function listChores(): Promise<ManagedChore[]> {
  return apiRequest<ManagedChore[]>("/chores");
}

export function createChore(args: {
  name: string;
  description: string;
  weight: number;
  tokenValue: number;
  classification: ChoreClassification;
  minimumAge?: number | null;
}): Promise<ManagedChore> {
  return apiRequest<ManagedChore>("/chores", {
    method: "POST",
    body: JSON.stringify({
      name: args.name,
      description: args.description,
      weight: args.weight,
      token_value: args.tokenValue,
      classification: args.classification,
      ...(args.minimumAge !== undefined
        ? { minimum_age: args.minimumAge }
        : {}),
    }),
  });
}

export function updateChore(
  choreId: number,
  changes: {
    name?: string;
    description?: string;
    weight?: number;
    token_value?: number;
    is_active?: boolean;
    classification?: ChoreClassification;
    minimum_age?: number | null;
  },
): Promise<ManagedChore> {
  return apiRequest<ManagedChore>(`/chores/${choreId}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function addChecklistItem(
  choreId: number,
  label: string,
  isRequired: boolean,
): Promise<ManagedChecklistItem> {
  return apiRequest<ManagedChecklistItem>(`/chores/${choreId}/checklist-items`, {
    method: "POST",
    body: JSON.stringify({ label, is_required: isRequired }),
  });
}

export function updateChecklistItem(
  choreId: number,
  itemId: number,
  changes: { label?: string; is_active?: boolean; is_required?: boolean },
): Promise<ManagedChecklistItem> {
  return apiRequest<ManagedChecklistItem>(
    `/chores/${choreId}/checklist-items/${itemId}`,
    {
      method: "PATCH",
      body: JSON.stringify(changes),
    },
  );
}

export function deleteChecklistItem(
  choreId: number,
  itemId: number,
): Promise<void> {
  return apiRequest<void>(`/chores/${choreId}/checklist-items/${itemId}`, {
    method: "DELETE",
  });
}

export function reorderChecklist(
  choreId: number,
  orderedItemIds: number[],
): Promise<ManagedChore> {
  return apiRequest<ManagedChore>(`/chores/${choreId}/checklist-order`, {
    method: "PUT",
    body: JSON.stringify({ ordered_item_ids: orderedItemIds }),
  });
}

export type WeeklyReportSummary = {
  family_member_count: number;
  total_days: number;
  completed_days: number;
  incomplete_days: number;
};

export type WeeklyReportListItem = {
  id: number;
  week_start: string;
  week_end: string;
  generated_at: string;
  summary: WeeklyReportSummary;
};

export type ReportDayStatus = "complete" | "incomplete";

export type WeeklyReportDay = {
  date: string;
  status: ReportDayStatus;
};

export type WeeklyReportReward = {
  rewarded_at: string;
  rewarded_by: {
    administrator_id: number;
    email: string;
  };
};

export type WeeklyReportEntry = {
  id: number;
  family_member_name: string;
  chore_name: string;
  chore_description: string;
  completed_days: number;
  incomplete_days: number;
  days: WeeklyReportDay[];
  reward: WeeklyReportReward | null;
};

export type WeeklyReportDetail = WeeklyReportListItem & {
  entries: WeeklyReportEntry[];
  total: number;
  limit: number;
  offset: number;
};

export function listReports(): Promise<WeeklyReportListItem[]> {
  return apiRequest<WeeklyReportListItem[]>("/reports");
}

export type WeeklyAssignmentSummary = {
  id: number;
  family_member_id: number;
  family_member_name: string;
  chore_id: number;
  chore_name: string;
  chore_weight: number;
  week_start: string;
  week_end: string;
};

export type AssignmentGenerationResult = {
  week_start: string;
  week_end: string;
  status: "generated" | "already_exists";
  assignment_count: number;
  assignments: WeeklyAssignmentSummary[];
};

export function generateAssignments(
  week: string,
): Promise<AssignmentGenerationResult> {
  return apiRequest<AssignmentGenerationResult>("/assignments", {
    method: "POST",
    body: JSON.stringify({ week }),
  });
}

export function markReportEntryRewarded(
  weekStart: string,
  entryId: number,
): Promise<WeeklyReportReward> {
  return apiRequest<WeeklyReportReward>(
    `/reports/${encodeURIComponent(weekStart)}/entries/${entryId}/reward`,
    { method: "PUT" },
  );
}

export function getReport(
  weekStart: string,
  options: {
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {},
): Promise<WeeklyReportDetail> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 25),
    offset: String(options.offset ?? 0),
  });
  return apiRequest<WeeklyReportDetail>(
    `/reports/${encodeURIComponent(weekStart)}?${params}`,
    { signal: options.signal },
  );
}

export type TokenTransactionType =
  | "chore_award"
  | "reward_redemption"
  | "admin_adjustment"
  | "redemption_refund";

export type AdminTokenTransaction = {
  id: number;
  family_member_id: number;
  amount: number;
  transaction_type: TokenTransactionType;
  description: string;
  activity_date: string;
  created_at: string;
  source_type: string | null;
  source_id: string | null;
  actor_administrator_id: number | null;
  actor_administrator_email: string | null;
  balance_after: number;
};

export type AdminTokenTransactionPage = {
  items: AdminTokenTransaction[];
  total: number;
  limit: number;
  offset: number;
};

export type TokenBalance = {
  family_member_id: number;
  display_name: string;
  balance: number;
};

export type AdminReward = {
  id: number;
  name: string;
  description: string;
  token_cost: number;
  is_active: boolean;
  sort_order: number;
};

export type AdminRedemptionStatus =
  | "pending"
  | "approved"
  | "fulfilled"
  | "rejected"
  | "cancelled"
  | "refunded";

export type AdminRedemptionEvent = {
  id: number;
  reward_redemption_id: number;
  from_status: AdminRedemptionStatus | null;
  to_status: AdminRedemptionStatus;
  administrator_id: number | null;
  administrator_email: string | null;
  reason: string | null;
  created_at: string;
};

export type AdminRewardRedemption = {
  id: number;
  family_member_id: number;
  family_member_name: string;
  reward_id: number;
  reward_name: string;
  reward_description: string;
  token_cost: number;
  status: AdminRedemptionStatus;
  requested_at: string;
  updated_at: string;
  approved_at: string | null;
  rejected_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  refunded_at: string | null;
  decision_reason: string | null;
  decision_administrator_id: number | null;
  events: AdminRedemptionEvent[];
};

export type AdminRewardRedemptionPage = {
  items: AdminRewardRedemption[];
  total: number;
  limit: number;
  offset: number;
};

export type TokenAdjustmentResult = {
  transaction: AdminTokenTransaction;
  previous_balance: number;
  new_balance: number;
  reason: string;
};

export function listTokenBalances(
  signal?: AbortSignal,
): Promise<TokenBalance[]> {
  return apiRequest<TokenBalance[]>("/token-balances", { signal });
}

export function listTokenTransactions(
  filters: {
    familyMemberId?: number;
    startDate?: string;
    endDate?: string;
    transactionType?: TokenTransactionType;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {},
): Promise<AdminTokenTransactionPage> {
  const params = new URLSearchParams({
    limit: String(filters.limit ?? 50),
    offset: String(filters.offset ?? 0),
  });
  if (filters.familyMemberId !== undefined) {
    params.set("family_member_id", String(filters.familyMemberId));
  }
  if (filters.startDate) params.set("start_date", filters.startDate);
  if (filters.endDate) params.set("end_date", filters.endDate);
  if (filters.transactionType) {
    params.set("transaction_type", filters.transactionType);
  }
  return apiRequest<AdminTokenTransactionPage>(
    `/token-transactions?${params}`,
    { signal: filters.signal },
  );
}

export function listRewards(signal?: AbortSignal): Promise<AdminReward[]> {
  return apiRequest<AdminReward[]>("/rewards", { signal });
}

export function createReward(args: {
  name: string;
  description: string;
  tokenCost: number;
  isActive: boolean;
}): Promise<AdminReward> {
  return apiRequest<AdminReward>("/rewards", {
    method: "POST",
    body: JSON.stringify({
      name: args.name,
      description: args.description,
      token_cost: args.tokenCost,
      is_active: args.isActive,
    }),
  });
}

export function updateReward(
  rewardId: number,
  changes: {
    name?: string;
    description?: string;
    token_cost?: number;
    is_active?: boolean;
  },
): Promise<AdminReward> {
  return apiRequest<AdminReward>(`/rewards/${rewardId}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function reorderRewards(
  orderedRewardIds: number[],
): Promise<AdminReward[]> {
  return apiRequest<AdminReward[]>("/rewards/order", {
    method: "PUT",
    body: JSON.stringify({ ordered_reward_ids: orderedRewardIds }),
  });
}

export function createTokenAdjustment(args: {
  familyMemberId: number;
  amount: number;
  reason: string;
}): Promise<TokenAdjustmentResult> {
  return apiRequest<TokenAdjustmentResult>("/token-adjustments", {
    method: "POST",
    body: JSON.stringify({
      family_member_id: args.familyMemberId,
      amount: args.amount,
      reason: args.reason,
    }),
  });
}

export function listRewardRedemptions(
  filters: {
    familyMemberId?: number;
    status?: AdminRedemptionStatus;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {},
): Promise<AdminRewardRedemptionPage> {
  const params = new URLSearchParams({
    limit: String(filters.limit ?? 50),
    offset: String(filters.offset ?? 0),
  });
  if (filters.familyMemberId !== undefined) {
    params.set("family_member_id", String(filters.familyMemberId));
  }
  if (filters.status) params.set("status", filters.status);
  return apiRequest<AdminRewardRedemptionPage>(
    `/reward-redemptions?${params}`,
    { signal: filters.signal },
  );
}

export function approveRewardRedemption(
  redemptionId: number,
): Promise<AdminRewardRedemption> {
  return apiRequest<AdminRewardRedemption>(
    `/reward-redemptions/${redemptionId}/approval`,
    { method: "POST" },
  );
}

export function rejectRewardRedemption(
  redemptionId: number,
  reason: string,
): Promise<AdminRewardRedemption> {
  return apiRequest<AdminRewardRedemption>(
    `/reward-redemptions/${redemptionId}/rejection`,
    { method: "POST", body: JSON.stringify({ reason }) },
  );
}

export function fulfillRewardRedemption(
  redemptionId: number,
): Promise<AdminRewardRedemption> {
  return apiRequest<AdminRewardRedemption>(
    `/reward-redemptions/${redemptionId}/fulfillment`,
    { method: "POST" },
  );
}

export function cancelRewardRedemption(
  redemptionId: number,
): Promise<AdminRewardRedemption> {
  return apiRequest<AdminRewardRedemption>(
    `/reward-redemptions/${redemptionId}/cancellation`,
    { method: "POST" },
  );
}

export function refundRewardRedemption(
  redemptionId: number,
): Promise<AdminRewardRedemption> {
  return apiRequest<AdminRewardRedemption>(
    `/reward-redemptions/${redemptionId}/refund`,
    { method: "POST" },
  );
}
