import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { cn } from "@/lib/utils";

/** Promotions | Vouchers (issue #148): two links under the page heading; Vouchers appear only while FEATURE_VOUCHERS is on. */
export async function PromotionsTabs({ current }: { current: "promotions" | "vouchers" }) {
  const t = await getTranslations("vouchers");
  const tab = "inline-flex min-h-touch items-center border-b-2 px-3 text-sm font-medium md:min-h-10";
  return (
    <nav aria-label={t("tabsLabel")} className="flex gap-1 border-b" data-testid="promotions-tabs">
      <Link href="/staff/promotions" prefetch={false} aria-current={current === "promotions" ? "page" : undefined} className={cn(tab, current === "promotions" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
        {t("tabPromotions")}
      </Link>
      <Link href="/staff/promotions/vouchers" prefetch={false} aria-current={current === "vouchers" ? "page" : undefined} className={cn(tab, current === "vouchers" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")} data-testid="tab-vouchers">
        {t("tabVouchers")}
      </Link>
    </nav>
  );
}
