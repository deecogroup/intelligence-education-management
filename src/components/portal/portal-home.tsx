import { BookOpenCheckIcon, CalendarClockIcon, ChevronRightIcon, NotebookPenIcon, TicketIcon, UserRoundXIcon, WalletIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import type { HomeworkDue } from "@/features/portal-home/format";
import type { PortalHome } from "@/features/portal-home/service";
import { childHref } from "@/features/portal-timetable/selection";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Portal home (issue #176): a summary of the selected child, phone-first, one column (two from the
// `sm` width), server-rendered with no client code except the child switcher. Cards: next session,
// newest lesson report, homework due this week, make-up credits and, only where the account may
// see payments (defaults row 31), the balance. Every card with nothing to show says why, in plain
// words, instead of disappearing (AC2). Parents are addressed as "Phụ huynh", a student as "bạn".

type Ready = Extract<PortalHome, { status: "ok" }>;

/** The most homework items listed on the card; the rest are counted. */
const HOMEWORK_SHOWN = 3;

export function PortalHomeView({ data }: { data: Ready }) {
  const t = useTranslations("portalHome");
  const th = useTranslations("portalHome.summary");
  if (!data.child) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("metaTitle")}</h1>
        <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("noChildren.title")} description={t("noChildren.body")} />
      </div>
    );
  }
  const self = data.kind === "student";
  const to = (path: string) => (data.showSwitcher ? childHref(path, data.child!.studentId) : path);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold break-words" data-testid="portal-home-title">
          {t("metaTitle")}
        </h1>
        {data.showSwitcher ? (
          <ChildSwitcher items={data.children.map((c) => ({ id: c.studentId, name: c.fullName }))} value={data.child.studentId} label={th("switcherLabel")} />
        ) : (
          !self && (
            <p className="text-sm break-words text-muted-foreground" data-testid="portal-home-child">
              {th("child", { name: data.child.fullName })}
            </p>
          )
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <NextSessionCard data={data} href={to("/portal/schedule")} self={self} />
        <LatestLessonCard data={data} href={to("/portal/learning")} self={self} to={to} />
        <HomeworkCard data={data} href={to("/portal/learning")} self={self} />
        <CreditsCard data={data} href={to("/portal/attendance")} self={self} />
        {data.balanceVisible && <BalanceCard data={data} href={to("/portal/payments")} />}
      </div>
      <Link
        href={to("/portal/absence")}
        className="inline-flex min-h-touch items-center justify-between gap-2 rounded-lg border bg-card px-4 text-sm font-medium text-card-foreground hover:bg-accent"
        data-testid="portal-home-absence"
      >
        {th("absenceLink")}
        <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
      </Link>
    </div>
  );
}

function Card({ id, title, icon, href, linkLabel, children }: { id: string; title: string; icon: ReactNode; href: string; linkLabel: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`home-${id}`} className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground" data-testid={`home-card-${id}`}>
      <h2 id={`home-${id}`} className="flex items-center gap-2 text-base font-semibold">
        <span className="text-muted-foreground [&_svg]:size-5" aria-hidden>
          {icon}
        </span>
        {title}
      </h2>
      <div className="flex flex-1 flex-col gap-1 text-sm">{children}</div>
      <Link href={href} className="inline-flex min-h-touch items-center justify-between gap-2 border-t pt-1 text-sm font-medium text-primary-text">
        {linkLabel}
        <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
      </Link>
    </section>
  );
}

/** Why a card is empty, in a sentence: the card keeps its heading and link. */
function Why({ title, text }: { title: string; text: string }) {
  return (
    <div data-testid="home-card-empty" className="flex flex-col gap-1">
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground">{text}</p>
    </div>
  );
}

function NextSessionCard({ data, href, self }: { data: Ready; href: string; self: boolean }) {
  const t = useTranslations("portalHome.summary.next");
  const tw = useTranslations("timetable.weekday");
  const tp = useTranslations("portalHome");
  const ts = useTranslations("portalSchedule");
  const s = data.nextSession;
  return (
    <Card id="next" title={t("title")} icon={<CalendarClockIcon />} href={href} linkLabel={t("link")}>
      {s ? (
        <>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold">
            <span>{ts("sessions.date", { weekday: tw(String(s.weekday)), date: s.date })}</span>
            <span className="tabular-nums">{`${s.startTime}–${s.endTime}`}</span>
            {s.moved && <Badge variant="warning">{ts("sessions.moved")}</Badge>}
            {s.makeup && <Badge variant="secondary">{ts("sessions.makeup")}</Badge>}
          </p>
          <p className="break-words">{s.className}</p>
          <p className="break-words text-muted-foreground">{[s.roomName ?? tp("noRoom"), s.branchName].join(" · ")}</p>
        </>
      ) : (
        <Why title={t("emptyTitle")} text={self ? t("emptySelf") : t("emptyChild")} />
      )}
    </Card>
  );
}

function LatestLessonCard({ data, href, self, to }: { data: Ready; href: string; self: boolean; to: (path: string) => string }) {
  const t = useTranslations("portalHome.summary.lesson");
  const l = data.latestLesson;
  const detail = l ? childHref(`/portal/learning/${l.sessionId}`, data.child!.studentId) : href;
  return (
    <Card id="lesson" title={t("title")} icon={<BookOpenCheckIcon />} href={l ? detail : to("/portal/learning")} linkLabel={l ? t("open") : t("link")}>
      {l ? (
        <>
          <p className="text-base font-semibold break-words">{l.topic}</p>
          <p className="break-words">{l.className}</p>
          <p className="tabular-nums text-muted-foreground">{t("when", { date: formatDate(l.date), time: l.time })}</p>
          {l.partial && <Badge variant="secondary" className="self-start">{t("partial")}</Badge>}
        </>
      ) : (
        <Why title={t("emptyTitle")} text={self ? t("emptySelf") : t("emptyChild")} />
      )}
    </Card>
  );
}

function HomeworkCard({ data, href, self }: { data: Ready; href: string; self: boolean }) {
  const t = useTranslations("portalHome.summary.homework");
  const list = data.homework;
  return (
    <Card id="homework" title={t("title")} icon={<NotebookPenIcon />} href={href} linkLabel={t("link")}>
      {list.length > 0 ? (
        <>
          <ul className="flex flex-col gap-2">
            {list.slice(0, HOMEWORK_SHOWN).map((h, i) => (
              <HomeworkItem key={`${h.sessionId}-${i}`} item={h} />
            ))}
          </ul>
          {list.length > HOMEWORK_SHOWN && <p className="text-muted-foreground">{t("more", { count: list.length - HOMEWORK_SHOWN })}</p>}
        </>
      ) : (
        <Why title={t("emptyTitle")} text={self ? t("emptySelf") : t("emptyChild")} />
      )}
    </Card>
  );
}

function HomeworkItem({ item }: { item: HomeworkDue }) {
  const t = useTranslations("portalHome.summary.homework");
  const due = item.inDays === 0 ? t("dueToday") : item.inDays === 1 ? t("dueTomorrow") : t("due", { date: formatDate(item.dueDate) });
  return (
    <li className="flex flex-col" data-testid="home-homework">
      <span className="font-medium break-words">{item.title}</span>
      <span className="text-muted-foreground break-words">{`${item.className} · ${due}`}</span>
    </li>
  );
}

function CreditsCard({ data, href, self }: { data: Ready; href: string; self: boolean }) {
  const t = useTranslations("portalHome.summary.credits");
  const c = data.credits;
  return (
    <Card id="credits" title={t("title")} icon={<TicketIcon />} href={href} linkLabel={t("link")}>
      {c.available > 0 ? (
        <>
          <p className="text-base font-semibold" data-testid="home-credits-count">
            {t("available", { count: c.available })}
          </p>
          {c.soonestValidUntil && <p className="text-muted-foreground">{t("validUntil", { date: formatDate(c.soonestValidUntil) })}</p>}
        </>
      ) : (
        <Why title={t("emptyTitle")} text={self ? t("emptySelf") : t("emptyChild")} />
      )}
    </Card>
  );
}

function BalanceCard({ data, href }: { data: Ready; href: string }) {
  const t = useTranslations("portalHome.summary.balance");
  const b = data.balance;
  return (
    <Card id="balance" title={t("title")} icon={<WalletIcon />} href={href} linkLabel={t("link")}>
      {!b ? (
        <Why title={t("emptyTitle")} text={t("empty")} />
      ) : b.noPrice ? (
        <Why title={t("noPriceTitle")} text={t("noPrice")} />
      ) : (
        <>
          <p className={cn("text-base font-semibold tabular-nums", b.overdueVnd > 0 && "text-destructive")} data-testid="home-balance">
            {b.owedVnd > 0 ? t("owed", { amount: formatVnd(b.owedVnd) }) : b.creditVnd > 0 ? t("credit", { amount: formatVnd(b.creditVnd) }) : t("settled")}
          </p>
          {b.owedVnd > 0 && b.creditVnd > 0 && (
            <p className="tabular-nums" data-testid="home-balance-credit">
              {t("credit", { amount: formatVnd(b.creditVnd) })}
            </p>
          )}
          {b.overdueVnd > 0 && (
            <p className="font-medium text-destructive" data-testid="home-balance-overdue">
              {t("overdue", { amount: formatVnd(b.overdueVnd) })}
            </p>
          )}
          {b.nextDue && <p className="text-muted-foreground">{t("nextDue", { amount: formatVnd(b.nextDue.amountVnd), date: formatDate(b.nextDue.date) })}</p>}
        </>
      )}
    </Card>
  );
}
