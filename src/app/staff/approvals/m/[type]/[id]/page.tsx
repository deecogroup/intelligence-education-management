import { ChevronLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { withTenant } from "@/db";
import { ownerApprovalsEnabled } from "@/features/owner-approvals/flag";
import { amountLabel, branchText, itemSub, itemTitle, keyAmountText, monthLabel, percentLabel } from "@/features/owner-approvals/labels";
import { getOwnerApproval } from "@/features/owner-approvals/service";
import { OWNER_APPROVAL_TYPES, type ApprovalFact } from "@/features/owner-approvals/types";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateRange, formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { DecisionScreen } from "./decision-screen";

// The decision screen of one waiting item (issue #163): what it is, who asked and when, the key figures, and the
// actions its module allows. Owner only (403, audited, before anything is looked up). An item that is no longer waiting
// (decided meanwhile) says so and leads back to the list. Behind FEATURE_OWNER_APPROVALS (off: not found).
export default function OwnerApprovalPage({ params }: PageProps<"/staff/approvals/m/[type]/[id]">) {
  return (
    <Suspense>
      <OwnerApprovalContent params={params} />
    </Suspense>
  );
}

async function OwnerApprovalContent({ params }: Pick<PageProps<"/staff/approvals/m/[type]/[id]">, "params">) {
  const session = await requireStaff();
  if (!ownerApprovalsEnabled()) notFound();
  const t = await getTranslations("ownerApprovals");
  if (!(await checkPageAccess(session, "read", "owner_approvals"))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const { type, id } = await params;
  if (!(OWNER_APPROVAL_TYPES as readonly string[]).includes(type)) notFound();
  const result = await withTenant(session.ctx, (tx) => getOwnerApproval({ tx }, session, { type, id }));
  const back = (
    <Link href="/staff/approvals/m" className="inline-flex min-h-touch items-center gap-1 text-sm text-primary-text hover:underline">
      <ChevronLeftIcon className="size-4" aria-hidden />
      {t("back")}
    </Link>
  );
  if (!result.ok) {
    if (result.error.code !== "not_found") throw new Error(`owner approval failed: ${result.error.code}`);
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4" data-testid="approval-gone">
        {back}
        <h1 className="text-xl font-semibold lg:text-2xl">{t("gone.title")}</h1>
        <p className="text-muted-foreground">{t("gone.text")}</p>
        <Button asChild size="lg">
          <Link href="/staff/approvals/m">{t("done.toList")}</Link>
        </Button>
      </div>
    );
  }
  const { item, reason, facts, discount, payParts, today, timeZone } = result.data;
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);
  const factValue = (f: ApprovalFact): string => {
    switch (f.format) {
      case "vnd":
        return formatVnd(Number(f.value));
      case "date":
        return formatDate(String(f.value));
      case "dateRange": {
        const [from, to] = String(f.value).split("|");
        return to ? formatDateRange(from, to) : t("d.from", { date: formatDate(from) });
      }
      case "yesNo":
        return f.value ? t("d.yes") : t("d.no");
      case "month":
        return monthLabel(String(f.value));
      case "count":
        return String(f.value);
      case "percentOrVnd": {
        const [kind, n] = String(f.value).split(":");
        return kind === "p" ? percentLabel(Number(n)) : formatVnd(Number(n));
      }
      case "text":
        if (f.key === "scope") return f.value === "" ? t("d.allBranches") : String(f.value);
        if (f.key === "limit") return f.value === "" ? t("d.noLimit") : String(f.value);
        return String(f.value);
    }
  };
  const rows: [string, string][] = [
    ...(item.requestedByName ? ([[item.type === "promotion_draft" ? t("byCreated") : t("by"), item.requestedByName]] as [string, string][]) : []),
    [t("branch"), branchText(tr, item)],
    [t("when"), formatDateTime(new Date(item.requestedAt), timeZone)],
    ...facts.map((f): [string, string] => [t(`d.${f.key}` as never), factValue(f)]),
  ];
  const sub = itemSub(tr, item);
  const notice = item.type === "commission_statement" || item.type === "pay_statement" ? t("a.cannotDecline") : item.type === "promotion_draft" ? t("d.statusNote") : null;
  return (
    <DecisionScreen item={item} discount={discount} payParts={payParts} today={today} timeZone={timeZone}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-40 lg:pb-6" data-testid="approval-detail" data-type={item.type}>
        <div className="flex flex-col gap-2">
          {back}
          <Badge variant="secondary" className="w-fit">{t(`types.${item.type}`)}</Badge>
          <h1 className="text-xl font-semibold break-words lg:text-2xl">{itemTitle(tr, item)}</h1>
          {sub ? <p className="text-sm text-muted-foreground">{sub}</p> : null}
          <p className="text-3xl font-semibold" data-testid="approval-amount" aria-label={`${amountLabel(tr, item)}: ${keyAmountText(item)}`}>
            {keyAmountText(item)} <span className="text-sm font-normal text-muted-foreground">{amountLabel(tr, item).toLowerCase()}</span>
          </p>
        </div>
        {reason ? (
          <Card>
            <CardContent className="flex flex-col gap-1 pt-4 md:pt-6">
              <h2 className="text-sm font-semibold">{t("d.reason")}</h2>
              <p className="break-words whitespace-pre-wrap" data-testid="approval-reason">{reason}</p>
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardContent className="pt-4 md:pt-6">
            <dl className="grid gap-3 sm:grid-cols-2">
              {rows.map(([k, v]) => (
                <div key={k} className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="font-medium break-words">{v}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        {notice ? <p className="rounded-md border bg-muted p-3 text-sm" data-testid="approval-notice">{notice}</p> : null}
      </div>
    </DecisionScreen>
  );
}
