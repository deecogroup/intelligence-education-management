import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { cache } from "react";
import { withTenant } from "@/db";
import { teachingMarginAccess } from "@/features/owner-overview/margin-service";
import type { StaffSession } from "@/lib/auth/session";
import { allowedBranchIdsFor, can } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { OverviewTabsReveal } from "./overview-tabs-reveal";

// Owner > Business performance: the section tabs (issues #156, #157, #158, #160). One entry per section page; a section shows only
// for roles that may read it (the same check as the page and the nav item). Server component, plain links; a tiny client part scrolls the
// strip so the active tab is inside it on a phone (#643), and a CSS-only shade shows on the side that still has tabs.
const SCROLL_SHADOW =
  "linear-gradient(to right, var(--background) 30%, transparent) left center / 2rem 100% no-repeat local, linear-gradient(to left, var(--background) 30%, transparent) right center / 2rem 100% no-repeat local, linear-gradient(to right, rgb(15 23 42 / .22), transparent) left center / .75rem 100% no-repeat scroll, linear-gradient(to left, rgb(15 23 42 / .22), transparent) right center / .75rem 100% no-repeat scroll";
export const OVERVIEW_SECTIONS = [
  { key: "money", path: "/staff/overview/money", action: "read", resource: "finance_reports" },
  { key: "students", path: "/staff/overview/students", action: "read", resource: "finance_reports" },
  // Teaching and parents (issue #158): the same roles as the money figures.
  { key: "teaching", path: "/staff/overview/teaching", action: "read", resource: "finance_reports" },
  // Branch comparison (issue #160): only for someone who holds the finance figures of two or more branches (defaults row 386).
  { key: "compare", path: "/staff/overview/compare", action: "read", resource: "finance_reports", minBranches: 2 },
  // Costs and teaching margin (issue #159, ADR 0024), after Teaching and parents: the owner always; a branch manager or accountant only when the tenant
  // setting reports.teaching_margin_roles names the role (`margin`), otherwise the tab is not drawn at all and the page refuses (403, audited).
  { key: "costs", path: "/staff/overview/costs", action: "read", resource: "teaching_margin", margin: true },
] as const;

/** The costs tab's second check, read once per request: the permission map says yes, the tenant setting says whether this role is named. */
const marginAccess = cache(async (session: StaffSession): Promise<boolean> => withTenant(session.ctx, (tx) => teachingMarginAccess(tx, session.ctx)));

export async function OverviewTabs({ session, current, query }: { session: StaffSession; current: (typeof OVERVIEW_SECTIONS)[number]["key"]; query?: string }) {
  const t = await getTranslations("ownerOverview.sections");
  const financeBranches = allowedBranchIdsFor(session, "read", "finance_reports").length;
  const marginAllowed = can(session, "read", "teaching_margin") && (session.role === "owner" || (await marginAccess(session)));
  const sections = OVERVIEW_SECTIONS.filter((s) => ("margin" in s ? marginAllowed : can(session, s.action, s.resource) && financeBranches >= (("minBranches" in s ? s.minBranches : 0) as number)));
  if (sections.length < 2) return null;
  return (
    <nav aria-label={t("label")} className="flex max-w-full min-w-0 gap-1 overflow-x-auto border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ background: SCROLL_SHADOW }} data-testid="overview-tabs">
      <OverviewTabsReveal />
      {sections.map((s) => (
        <Link
          key={s.key}
          href={`${s.path}${query ?? ""}`}
          aria-current={s.key === current ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex min-h-touch shrink-0 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10",
            s.key === current ? "border-primary-text text-primary-text" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
          data-testid={`overview-tab-${s.key}`}
        >
          {t(s.key)}
        </Link>
      ))}
    </nav>
  );
}
