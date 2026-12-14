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
  is_active: boolean;
  classification: ChoreClassification | null;
  minimum_age: number | null;
  checklist_items: ManagedChecklistItem[];
};

export function isUnauthorized(reason: unknown): boolean {
  return reason instanceof ApiError && reason.status === 401;
}

export function listFamilyMembers(): Promise<FamilyMember[]> {
  return apiRequest<FamilyMember[]>("/family-members");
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
  classification: ChoreClassification;
  minimumAge?: number | null;
}): Promise<ManagedChore> {
  return apiRequest<ManagedChore>("/chores", {
    method: "POST",
    body: JSON.stringify({
      name: args.name,
      description: args.description,
      weight: args.weight,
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
