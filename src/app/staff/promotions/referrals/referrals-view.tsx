import Link from "next/link";
import { useTranslations } from "next-intl";
import { RewardSummary } from "@/components/referrals/reward-summary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ReferralItem, ReferralListScreen } from "@/features/referrals/types";
import { formatDate } from "@/lib/format/date";

/** Classes that turn a table into stacked cards on phones, so no column is hidden behind sideways scroll. */
const STACKED_ON_PHONE =
  "max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:items-center max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-2 max-md:[&_tr]:p-3 max-md:[&_td]:p-0";

/** The referral list (issue #149 AC3): read-only; the referred student links to the lead's page, where it is recorded and corrected. */
export function ReferralsView({ screen, timeZone, filtered, query }: { screen: ReferralListScreen; timeZone: string; filtered: boolean; query: { branch?: string; status?: string } }) {
  const t = useTranslations("referrals");
  if (screen.items.length === 0) {
    return <EmptyState title={t("empty.title")} description={filtered ? t("empty.filtered") : t("empty.description")} />;
  }
  const pages = Math.max(1, Math.ceil(screen.total / screen.pageSize));
  const href = (page: number) => {
    const q = new URLSearchParams();
    if (query.branch) q.set("branch", query.branch);
    if (query.status) q.set("status", query.status);
    if (page > 1) q.set("page", String(page));
    const s = q.toString();
    return `/staff/promotions/referrals${s ? `?${s}` : ""}`;
  };
  return (
    <div className="flex flex-col gap-4">
      <Table className={STACKED_ON_PHONE} data-testid="referral-table">
        <TableHeader>
          <TableRow>
            <TableHead>{t("columns.referrer")}</TableHead>
            <TableHead>{t("columns.student")}</TableHead>
            <TableHead>{t("columns.branch")}</TableHead>
            <TableHead>{t("columns.status")}</TableHead>
            <TableHead>{t("columns.reward")}</TableHead>
            <TableHead>{t("columns.createdAt")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {screen.items.map((item) => (
            <ReferralRow key={item.id} item={item} timeZone={timeZone} />
          ))}
        </TableBody>
      </Table>
      <nav aria-label={t("pager.label")} className="flex flex-wrap items-center justify-between gap-2" data-testid="referral-pager">
        <span className="text-sm text-muted-foreground tabular-nums">{t("pager.summary", { page: screen.page, pages, total: screen.total })}</span>
        <span className="flex gap-2">
          {screen.page > 1 ? (
            <Button asChild variant="outline" size="sm" className="min-h-touch md:min-h-0">
              <Link href={href(screen.page - 1)}>{t("pager.prev")}</Link>
            </Button>
          ) : null}
          {screen.page < pages ? (
            <Button asChild variant="outline" size="sm" className="min-h-touch md:min-h-0">
              <Link href={href(screen.page + 1)} data-testid="referral-next">
                {t("pager.next")}
              </Link>
            </Button>
          ) : null}
        </span>
      </nav>
    </div>
  );
}

function ReferralRow({ item, timeZone }: { item: ReferralItem; timeZone: string }) {
  const t = useTranslations("referrals");
  return (
    <TableRow data-testid="referral-row" data-referral-id={item.id} data-status={item.status}>
      <TableCell className="min-w-36 whitespace-normal font-medium max-md:w-full" data-testid="referral-referrer">
        {item.referrer.fullName ?? <span className="text-muted-foreground">{t("referrerHidden")}</span>}
      </TableCell>
      <TableCell className="min-w-36 whitespace-normal max-md:w-full" data-testid="referral-student">
        <Link href={`/staff/students/${item.referredStudent.id}`} className="font-medium text-primary-text underline-offset-4 hover:underline">
          {item.referredStudent.fullName}
        </Link>
        <span className="block text-sm text-muted-foreground tabular-nums">{item.referredStudent.studentCode}</span>
      </TableCell>
      <TableCell className="min-w-24 whitespace-normal">{item.branchName}</TableCell>
      <TableCell>
        <Badge variant={item.status === "rewarded" ? "success" : "secondary"} data-testid="referral-status">
          {t(`status.${item.status}`)}
        </Badge>
      </TableCell>
      <TableCell className="min-w-40 whitespace-normal" data-testid="referral-reward-cell">
        <RewardSummary reward={item.reward} assignee={item.reward ? { name: item.taskAssigneeName } : null} />
      </TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">{formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(item.createdAt)))}</TableCell>
    </TableRow>
  );
}
