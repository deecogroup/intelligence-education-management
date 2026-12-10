// Portal results (issue #174): a child's class test scores, levels and teacher comments. Runs as
// the anonymous actor of the center with the signed-in portal account id (ADR 0010), only through
// app_portal_student_assessments (migration 0116, architecture.md "Migrated: class test sheets
// and scores"): class tests only (never a placement, defaults row 252), never who entered a
// result, empty for a student the account may not see. The child is first checked against
// app_portal_children, so another family's child or an unknown id is not_found (AC2: 404).
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { portalChildren } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import { toResult, type PortalResult, type ResultRow } from "./format";

export type { PortalResult } from "./format";

type Account = { portalAccountId: string; kind: "guardian" | "student" };

export type PortalResults =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      /** Newest first. */
      items: PortalResult[];
    };

export async function loadPortalResults(tx: Tx, account: Account, requested: string | string[] | undefined): Promise<PortalResults> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const base = { status: "ok" as const, kind: account.kind, children, showSwitcher: showChildSwitcher(account.kind, children) };
  if (selection.status === "none") return { ...base, child: null, items: [] };
  const { child } = selection;
  const rows = (await tx.execute(sql`
    select assessment_id, kind, assessed_on, class_id, class_code, class_name, score, max_score, scale, level, teacher_comment
      from app_portal_student_assessments(${account.portalAccountId}::uuid, ${child.studentId}::uuid)`)) as unknown as ResultRow[];
  return { ...base, child, items: rows.map(toResult) };
}
