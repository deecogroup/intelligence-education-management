import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { ReferralReward } from "@/features/referrals/types";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

/**
 * The reward of a rewarded referral (issue #149): "Quà tặng", or "Mã ưu đãi {code} · {amount}" with its
 * expiry and whether it was used. Plain markup usable from server and client components.
 */
export function RewardSummary({ reward, assignee }: { reward: ReferralReward | null; assignee?: { name: string | null } | null }) {
  const t = useTranslations("referrals.reward");
  if (!reward) return <span className="text-muted-foreground">{t("none")}</span>;
  const amount = formatVnd(reward.valueVnd);
  return (
    <div className="flex flex-col gap-1" data-testid="referral-reward" data-reward-kind={reward.kind}>
      <span className="font-medium">
        {reward.kind === "gift" ? t("gift") : reward.voucherCode ? t("discount", { code: reward.voucherCode, amount }) : t("discountNoCode", { amount })}
      </span>
      {reward.kind === "discount" && reward.voucherExpiresOn ? (
        <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t("expires", { date: formatDate(reward.voucherExpiresOn) })}
          {reward.voucherUsed !== null ? <Badge variant={reward.voucherUsed ? "secondary" : "success"}>{reward.voucherUsed ? t("used") : t("unused")}</Badge> : null}
        </span>
      ) : null}
      {assignee ? <span className="text-sm text-muted-foreground">{assignee.name ? t("assignee", { name: assignee.name }) : t("unassigned")}</span> : null}
    </div>
  );
}
