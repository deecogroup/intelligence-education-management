// Merging duplicate records (#171): the shapes the service returns and the screens show.
// architecture.md "Migrated: merging duplicate records". No money anywhere in them.
import type { GuardianMergeField, StudentMergeField } from "@/lib/audit/actions";
import type { StudentStatus } from "@/db/schema";

export type RecordMergeKind = "student" | "guardian";
export type MergeChoice = "kept" | "merged";
export type StudentMergeChoices = Partial<Record<StudentMergeField, MergeChoice>>;
export type GuardianMergeChoices = Partial<Record<GuardianMergeField, MergeChoice>>;

export type MergeConflictSeverity = "block" | "choose" | "notice";
export type MergeConflict = { code: string; severity: MergeConflictSeverity; refId: string | null };

export type MergeFieldRow<F extends string = StudentMergeField | GuardianMergeField> = {
  field: F;
  kept: string | null;
  merged: string | null;
  same: boolean;
};

export type MergeCounts = { enrolments: number; classPlaces: number; attendance: number; messages: number; parents: number; consents: number };

export type StudentMergeSide = { id: string; version: number; studentCode: string; fullName: string; status: StudentStatus; branchId: string };

export type StudentMergePreview = {
  kept: StudentMergeSide;
  merged: StudentMergeSide;
  fields: MergeFieldRow<StudentMergeField>[];
  counts: { kept: MergeCounts; merged: MergeCounts };
  conflicts: MergeConflict[];
  canConfirm: boolean;
};

export type GuardianMergeSide = { id: string; version: number; fullName: string };
export type MergeChild = { studentId: string; name: string };

export type GuardianMergePreview = {
  kept: GuardianMergeSide;
  merged: GuardianMergeSide;
  fields: MergeFieldRow<GuardianMergeField>[];
  children: { kept: MergeChild[]; merged: MergeChild[] };
  conflicts: MergeConflict[];
  canConfirm: boolean;
};

export type StudentMergeResult = { mergeId: string; keptId: string; fieldsFromMerged: StudentMergeField[]; moved: Record<string, number> };
export type GuardianMergeResult = { mergeId: string; keptId: string; fieldsFromMerged: GuardianMergeField[]; moved: Record<string, number> };

export type StudentCandidate = { id: string; fullName: string; studentCode: string; dateOfBirth: string | null; parentPhone: string | null };
export type GuardianCandidate = { id: string; fullName: string; phone: string; sharedChild: boolean };

export type MergeHistoryItem = { mergeId: string; mergedId: string; mergedCode: string | null; mergedAt: string; mergedBy: { id: string; name: string } };
