import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { referralsEnabled } from "@/features/referrals/flag";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { cn } from "@/lib/utils";

/**
 * Promotions | Vouchers | Referrals (issues #148, #149): links under the page heading; each extra tab appears only
 * while its own flag is on (FEATURE_VOUCHERS, FEATURE_REFERRALS).
 */
export async function PromotionsTabs({ current }: { current: "promotions" | "vouchers" | "referrals" }) {
  const t = await getTranslations("vouchers");
  const tr = await getTranslations("referrals");
  const tab = "inline-flex min-h-touch items-center border-b-2 px-3 text-sm font-medium md:min-h-10";
  const style = (on: boolean) => cn(tab, on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground");
  return (
    <nav aria-label={t("tabsLabel")} className="flex gap-1 border-b" data-testid="promotions-tabs">
      <Link href="/staff/promotions" prefetch={false} aria-current={current === "promotions" ? "page" : undefined} className={style(current === "promotions")}>
        {t("tabPromotions")}
      </Link>
      {vouchersEnabled() && (
        <Link href="/staff/promotions/vouchers" prefetch={false} aria-current={current === "vouchers" ? "page" : undefined} className={style(current === "vouchers")} data-testid="tab-vouchers">
          {t("tabVouchers")}
        </Link>
      )}
      {referralsEnabled() && (
        <Link href="/staff/promotions/referrals" prefetch={false} aria-current={current === "referrals" ? "page" : undefined} className={style(current === "referrals")} data-testid="tab-referrals">
          {tr("tabReferrals")}
        </Link>
      )}
    </nav>
  );
}
