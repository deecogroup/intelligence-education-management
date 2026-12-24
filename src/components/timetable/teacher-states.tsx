import { UserXIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** A login with the role teacher but no active teacher profile linked to it (issue #40 AC8). */
export function NoTeacherProfileState() {
  const t = useTranslations("timetable.noProfile");
  return <EmptyState icon={<UserXIcon aria-hidden />} title={t("title")} description={t("body")} className="text-balance" />;
}

/**
 * An office role that reads teacher pay (owner, branch manager, accountant, HR) on "Lương của tôi" (#317): their way in is
 * the payroll screen, which all four may open (accountants may not open the teacher list).
 */
export function NotTeacherPayState() {
  const t = useTranslations("myPay.notTeacher");
  return (
    <EmptyState
      title={t("title")}
      description={t("body")}
      action={
        <Button asChild variant="outline" size="lg">
          <Link href="/staff/payroll">{t("link")}</Link>
        </Button>
      }
    />
  );
}

/**
 * An office role that reads teacher pay on "Đơn giá dạy của tôi" (#317): their way in is Đơn giá dạy (/staff/payroll/rates),
 * which the pay roles may open (accountants may not open the teacher list).
 */
export function NotTeacherRatesState() {
  const t = useTranslations("payRates.notTeacher");
  return (
    <EmptyState
      title={t("title")}
      description={t("body")}
      action={
        <Button asChild variant="outline" size="lg">
          <Link href="/staff/payroll/rates">{t("link")}</Link>
        </Button>
      }
    />
  );
}

/** The owner or a branch manager on a teacher screen: their way in is the teacher list. */
export function NotTeacherState() {
  const t = useTranslations("timetable.notTeacher");
  return (
    <EmptyState
      title={t("title")}
      description={t("body")}
      action={
        <Button asChild variant="outline" size="lg">
          <Link href="/staff/teachers">{t("link")}</Link>
        </Button>
      }
    />
  );
}
