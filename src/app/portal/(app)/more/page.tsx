import { BookOpenIcon, ChevronRightIcon, ClipboardCheckIcon, LogOutIcon, ShieldCheckIcon, TicketIcon, UserRoundXIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { consentWithdrawalEnabled } from "@/features/consent-withdrawal/flag";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { CHILD_PARAM, childHref, UUID } from "@/features/portal-timetable/selection";
import { requirePortal } from "@/lib/auth/portal";
import { portalSignOut } from "@/lib/auth/portal/actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalMore");
  return { title: t("metaTitle") };
}

// Portal "Thêm" (issue #176): everything that is not one of the bottom bar's four other entries,
// one tap away: absence report, attendance and make-up credits, test results, the syllabus and
// sign out. Links only, no child data is read here; a `?child=` the family came with is passed on
// (every target checks it against the account's children again). Consent first (#45).
export default function PortalMorePage({ searchParams }: PageProps<"/portal/more">) {
  return (
    <Suspense>
      <PortalMore searchParams={searchParams} />
    </Suspense>
  );
}

const ITEMS: { key: string; path: string; icon: LucideIcon }[] = [
  { key: "absence", path: "/portal/absence", icon: UserRoundXIcon },
  { key: "attendance", path: "/portal/attendance", icon: TicketIcon },
  { key: "results", path: "/portal/learning/results", icon: ClipboardCheckIcon },
  { key: "syllabus", path: "/portal/learning/syllabus", icon: BookOpenIcon },
];
// Behind FEATURE_CONSENT_WITHDRAWAL (#175); the page does not read `?child=`, so no child is passed on.
const CONSENT_ITEM = { key: "consent", path: "/portal/settings/consent", icon: ShieldCheckIcon };

async function PortalMore({ searchParams }: Pick<PageProps<"/portal/more">, "searchParams">) {
  const session = await requirePortal();
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return <SectionPlaceholder shell="portal" segment="more" />;
  const t = await getTranslations("portalMore");
  const child = (await searchParams)[CHILD_PARAM];
  const keep = typeof child === "string" && UUID.test(child) ? child : null;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold" data-testid="portal-more-title">
        {t("title")}
      </h1>
      <ul className="flex flex-col gap-2">
        {(consentWithdrawalEnabled() ? [...ITEMS, CONSENT_ITEM] : ITEMS).map(({ key, path, icon: Icon }) => (
          <li key={key}>
            <Link
              href={keep && key !== "consent" ? childHref(path, keep) : path}
              className="flex min-h-touch items-center gap-3 rounded-lg border bg-card px-4 text-sm font-medium text-card-foreground hover:bg-accent"
              data-testid={`more-${key}`}
            >
              <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              <span className="flex-1">{t(`items.${key}`)}</span>
              <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
      <form action={portalSignOut}>
        <button
          type="submit"
          className="flex min-h-touch w-full items-center gap-3 rounded-lg border bg-card px-4 text-sm font-medium text-destructive hover:bg-accent"
          data-testid="more-sign-out"
        >
          <LogOutIcon aria-hidden className="size-5 shrink-0" />
          {t("signOut")}
        </button>
      </form>
    </div>
  );
}
