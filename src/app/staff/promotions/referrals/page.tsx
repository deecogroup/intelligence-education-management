import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { REFERRAL_STATUSES } from "@/db/schema";
import { referralsEnabled } from "@/features/referrals/flag";
import { listReferrals } from "@/features/referrals/service";
import type { ReferralListInput } from "@/features/referrals/types";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { PromotionsTabs } from "../promotions-tabs";
import { ReferralsView } from "./referrals-view";

// Promotions > Referrals (issue #149, defaults row 10): who referred which student, the status and the reward
// the reward job recorded (a gift, or a voucher code with its expiry and whether it was used). The owner, branch
// managers, accountants and sales of the branch read; HR and teachers are refused (403, audited). Read-only: a
// referral is recorded and corrected on the lead's page. Behind FEATURE_REFERRALS (off: not found).
export default function ReferralsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense>
      <ReferralsPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseParams(raw: Record<string, string | string[] | undefined>): ReferralListInput {
  const input: ReferralListInput = {};
  const branch = one(raw.branch);
  if (branch && UUID.test(branch)) input.branchId = branch.toLowerCase();
  const status = one(raw.status);
  if ((REFERRAL_STATUSES as readonly string[]).includes(status ?? "")) input.status = status as ReferralListInput["status"];
  const page = Number(one(raw.page));
  if (Number.isInteger(page) && page >= 1 && page <= 10_000) input.page = page;
  return input;
}

async function ReferralsPageContent({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!referralsEnabled()) notFound();
  const t = await getTranslations("referrals");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const refused = (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "referrals"))) return refused;
  const input = parseParams(await searchParams);
  const loaded = await withTenant(session.ctx, async (tx) => ({ result: await listReferrals({ tx }, session, input), zone: await tenantToday({ tx }, session.ctx.tenantId) }));
  if (!loaded.result.ok) return refused;
  const screen = loaded.result.data;
  const nativeSelect =
    "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";
  const filtered = Boolean(input.branchId || input.status);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <PromotionsTabs current="referrals" />
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form method="get" action="/staff/promotions/referrals" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="referral-filters">
        {screen.branches.length > 1 ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="referral-branch">{t("filters.branch")}</Label>
            <select id="referral-branch" name="branch" defaultValue={input.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {screen.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="referral-status">{t("filters.status")}</Label>
          <select id="referral-status" name="status" defaultValue={input.status ?? ""} className={nativeSelect}>
            <option value="">{t("filters.statusAny")}</option>
            {REFERRAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href="/staff/promotions/referrals">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      <ReferralsView screen={screen} timeZone={loaded.zone.timeZone} filtered={filtered} query={{ branch: input.branchId, status: input.status }} />
    </div>
  );
}
