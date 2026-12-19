import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { ownerApprovalsEnabled } from "@/features/owner-approvals/flag";
import { amountLabel, branchText, itemSub, itemTitle, keyAmountText } from "@/features/owner-approvals/labels";
import { listOwnerApprovals } from "@/features/owner-approvals/service";
import { OWNER_APPROVAL_TYPES, type OwnerApprovalType } from "@/features/owner-approvals/types";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { checkPageAccess, getBranchScope } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { cn } from "@/lib/utils";

// "Cần duyệt" (issue #163): the owner's inbox of everything waiting for a decision, oldest first, made for the phone
// (one tap opens the decision screen). Owner only: every other role gets the refusal page (403, audited) before
// anything is looked up. The branch follows the shell's branch switcher. Behind FEATURE_OWNER_APPROVALS (off: not found).
export default function OwnerApprovalsPage({ searchParams }: PageProps<"/staff/approvals/m">) {
  return (
    <Suspense>
      <OwnerApprovalsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function OwnerApprovalsContent({ searchParams }: Pick<PageProps<"/staff/approvals/m">, "searchParams">) {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!ownerApprovalsEnabled()) notFound();
  const t = await getTranslations("ownerApprovals");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "owner_approvals"))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const q = await searchParams;
  const rawType = typeof q.type === "string" ? q.type : "";
  const type = (OWNER_APPROVAL_TYPES as readonly string[]).includes(rawType) ? (rawType as OwnerApprovalType) : undefined;
  const scope = await getBranchScope();
  const branchId = scope.switchable && scope.selected && scope.selected !== "all" ? scope.selected : undefined;
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listOwnerApprovals({ tx }, session, { ...(type ? { type } : {}), ...(branchId ? { branchId } : {}) });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return { result, timeZone };
  });
  if (!data.result.ok) throw new Error(`owner approvals failed: ${data.result.error.code}`);
  const { items, counts, more } = data.result.data;
  const total = OWNER_APPROVAL_TYPES.reduce((n, k) => n + counts[k], 0);
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);
  const href = (k?: OwnerApprovalType) => (k ? `/staff/approvals/m?type=${k}` : "/staff/approvals/m");
  const chip = (k: OwnerApprovalType | undefined, label: string, n: number) => (
    <Button key={k ?? "all"} asChild variant={k === type ? "default" : "outline"} size="sm" className="h-touch md:h-9">
      <Link href={href(k)} aria-current={k === type ? "page" : undefined} data-testid={`approvals-m-filter-${k ?? "all"}`}>
        {label} <b>{n}</b>
      </Link>
    </Button>
  );
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4" data-testid="owner-approvals">
      <div className="flex flex-col gap-1">
        {heading}
        <p className="text-sm text-muted-foreground">
          {total === 0 ? t("waitingNone") : `${t("waiting", { n: total })}. ${t("oldestFirst")}`}
        </p>
      </div>
      <nav aria-label={t("filterLabel")} className="flex flex-wrap gap-2" data-testid="approvals-m-filters">
        {chip(undefined, t("filterAll"), total)}
        {OWNER_APPROVAL_TYPES.map((k) => chip(k, t(`types.${k}`), counts[k]))}
      </nav>
      {items.length === 0 ? (
        <EmptyState
          title={t("empty.title")}
          description={type ? t("empty.filter") : t("empty.text")}
          action={
            <Button asChild variant="outline" size="lg">
              <Link href="/staff">{t("empty.action")}</Link>
            </Button>
          }
        />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="approvals-m-list">
          {items.map((i) => (
            <li key={`${i.type}-${i.id}`}>
              <Link
                href={i.href}
                className="flex min-h-touch items-center gap-3 rounded-lg border bg-card p-3 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                data-testid="approvals-m-item"
                data-type={i.type}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-xs font-medium text-primary-text">{t(`types.${i.type}`)}</span>
                  <span className="font-medium break-words">{itemTitle(tr, i)}</span>
                  {itemSub(tr, i) ? <span className="text-sm text-muted-foreground break-words">{itemSub(tr, i)}</span> : null}
                  <span className="text-xs text-muted-foreground">
                    {branchText(tr, i)}
                    {i.requestedByName ? ` · ${i.requestedByName}` : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(new Date(i.requestedAt), data.timeZone)}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end">
                  <span className="font-semibold" aria-label={`${amountLabel(tr, i)}: ${keyAmountText(i)}`}>
                    {keyAmountText(i)}
                  </span>
                </span>
                <ChevronRightIcon className={cn("size-5 shrink-0 text-muted-foreground")} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {more.length > 0 ? <p className="text-sm text-muted-foreground" data-testid="approvals-m-more">{t("moreOnDesktop")}</p> : null}
    </div>
  );
}
