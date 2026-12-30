import "server-only";
import type { Tx } from "@/db";
import type { StaffContext } from "@/lib/auth/session";
import { authorize } from "@/lib/permissions/map";
import { getCareMonths } from "@/features/attendance/care-months";
import { getTeachingMonths } from "@/features/classes/teaching-months";
import { getPortalSignInMonths } from "@/features/portal-home/sign-in-months";
import { getConsentCoverageMonths, getZaloLinkCoverage } from "@/features/student-reports/service";
import { getTenantSetting } from "@/lib/settings/read";
import { zaloFigureEnabled } from "./flag";
import { overviewMonths } from "./params";
import type { ParentFlows, TeachingFlows } from "./teaching-model";

// Owner business performance, teaching and parents section (issue #158; architecture.md "Planned: owner teaching and parent figures").
// No SQL of its own: every figure is read through the owning slice's function (slice C teaching months, slice B care months and portal
// sign-ins, slice A consent coverage), which authorizes its own resource and reads as the caller under row security. This service
// authorizes `finance_reports` (the role, then each branch) first, as the money and students sections do, so the page is open to the
// owner, branch managers and accountants of their branches and refused (403) to sales, HR and teachers before anything is looked up.
// The page runs the two reads in one withTenantSnapshot (#603). A fixed number of grouped queries whatever the months or branches.

type Q = { branchIds: string[]; month: string };

function authorizeOverview(ctx: StaffContext, branchIds: readonly string[]): void {
  // The role first, so an empty branch list never turns a refusal into an empty page.
  authorize(ctx, "read", "finance_reports");
  for (const id of branchIds) authorize(ctx, "read", "finance_reports", id);
}

/** Sessions, fill, room use, attendance, cancellations, substitutes, same-day reports and make-up credits for month-12..month. */
export async function getOverviewTeaching(tx: Tx, ctx: StaffContext, q: Q, now: Date = new Date()): Promise<TeachingFlows> {
  authorizeOverview(ctx, q.branchIds);
  const months = overviewMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  const [teaching, care, roomOpenHoursPerWeek] = await Promise.all([getTeachingMonths(tx, ctx, range), getCareMonths(tx, ctx, range, now), getTenantSetting(tx, "schedule.room_open_hours_per_week")]);
  return { teaching, care, roomOpenHoursPerWeek };
}

/** Portal sign-ins and consent coverage for month-12..month, and families linked to Zalo as of now (null while the flag is off). */
export async function getOverviewParents(tx: Tx, ctx: StaffContext, q: Q): Promise<ParentFlows> {
  authorizeOverview(ctx, q.branchIds);
  const months = overviewMonths(q.month);
  const range = { branchIds: q.branchIds, from: months[0], to: q.month };
  const [portal, consent, zalo] = await Promise.all([getPortalSignInMonths(tx, ctx, range), getConsentCoverageMonths(tx, ctx, range), zaloFigureEnabled() ? getZaloLinkCoverage(tx, ctx, q) : null]);
  return { portal, consent, zalo };
}
