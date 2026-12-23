"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type { SessionGuest } from "@/features/classes/session-guests-types";

/** What the change does to the lesson of the guests: it moves or is cancelled, or the class timetable is rebuilt. */
export type GuestsAction = "move" | "cancel" | "regenerate";

const tagVariant = (g: SessionGuest) => (g.kind === "makeup" ? "success" : "warning");

/** Where staff pick a new day: the student's page (make-up credits) or the lead board (trial lessons). */
export const guestFollowUpHref = (g: SessionGuest) => (g.kind === "makeup" ? `/staff/students/${g.studentId}` : "/staff/leads");

/** The number of bookings a save undoes (a trial that keeps its place is not counted). */
export const releasedCount = (guests: SessionGuest[]) => guests.filter((g) => g.outcome === "released").length;

function Tag({ guest }: { guest: SessionGuest }) {
  const t = useTranslations("sessionGuests");
  return <Badge variant={tagVariant(guest)}>{guest.kind === "makeup" ? t("makeup") : t("trial")}</Badge>;
}

/**
 * Before the save (#399): the one-day guests (a student on a make-up credit, a lead on a trial lesson)
 * of the lessons that change. Their bookings are undone on a cancel or a move to another day; no
 * message goes to them, so staff call the families. A trial with another lesson that day keeps its place.
 */
export function SessionGuestsWarning({ guests, action }: { guests: SessionGuest[]; action: GuestsAction }) {
  const t = useTranslations("sessionGuests");
  if (guests.length === 0) return null;
  const released = releasedCount(guests);
  const kept = guests.length - released;
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="session-guests-warning">
      <p className="font-medium">{t(action === "regenerate" ? "warnTitleRegenerate" : "warnTitle", { count: guests.length })}</p>
      <GuestList guests={guests} />
      {released > 0 && <p>{t("releaseBody", { action: t(`action.${action}`) })}</p>}
      {kept > 0 && <p>{t("keptBody")}</p>}
      <p>{t("contact")}</p>
    </div>
  );
}

function GuestList({ guests, withActions = false }: { guests: SessionGuest[]; withActions?: boolean }) {
  const t = useTranslations("sessionGuests");
  return (
    <ul className="flex flex-col gap-2" data-testid="session-guests-list">
      {guests.map((g) => {
        const action = g.kind === "makeup" ? t("scheduleMakeup") : t("bookTrial");
        const note = g.outcome === "kept" ? t("noteKept") : withActions ? t(g.kind === "makeup" ? "resultMakeup" : "resultTrial") : t(g.kind === "makeup" ? "noteMakeup" : "noteTrial");
        return (
          <li key={`${g.kind}-${g.placeId ?? g.creditId ?? g.studentId}-${g.classSessionId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1" data-guest-kind={g.kind} data-guest-outcome={g.outcome}>
            <span className="font-medium">{g.studentName}</span>
            <Tag guest={g} />
            <span className="text-xs text-muted-foreground">{note}</span>
            {withActions && g.outcome === "released" && (
              <Link href={guestFollowUpHref(g)} className={buttonVariants({ variant: "outline", size: "sm" })} aria-label={t("actionLabel", { action, name: g.studentName })}>
                {action}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** After the save (#399): who to contact, each with the next step. */
export function SessionGuestsResult({ guests }: { guests: SessionGuest[] }) {
  const t = useTranslations("sessionGuests");
  if (guests.length === 0) return null;
  const released = releasedCount(guests);
  return (
    <section className="flex flex-col gap-2 text-sm" aria-label={t("resultTitle")} data-testid="session-guests-result">
      <h3 className="font-medium">{t("resultTitle")}</h3>
      <p>{released > 0 ? t("resultBody", { count: released }) : t("resultBodyKept")}</p>
      <GuestList guests={guests} withActions />
      <p className="text-muted-foreground">{t("contact")}</p>
    </section>
  );
}
