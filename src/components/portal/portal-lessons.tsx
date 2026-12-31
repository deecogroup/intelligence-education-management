import {
  ArrowLeftIcon,
  BookOpenCheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  NotebookTextIcon,
  UserRoundXIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AiNoteLabel } from "@/components/portal/ai-note-label";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { CONTENT_PARTS } from "@/features/lesson-reports/form";
import {
  cursorParam,
  type AttendanceStatus,
  type PortalLessonDetail,
  type PortalLessons,
  type PortalProgress,
  type PortalProgressClass,
} from "@/features/portal-lessons/service";
import { childHref } from "@/features/portal-timetable/selection";
import type { PortalChild } from "@/features/portal-timetable/selection";
import { formatDate } from "@/lib/format/date";
import { cn } from "@/lib/utils";

// Portal "Học tập" (issue #95), phone-first, one column, read-only: the child's lessons with a
// saved report (AC1), one lesson's content, materials, teacher's note and homework (AC2, AC4),
// and the syllabus progress of each current class (AC3). A parent with several children picks
// one with the switcher; a student sees only themself. Parents are "Phụ huynh", a student "bạn".

const BADGE: Record<
  AttendanceStatus,
  "success" | "destructive" | "warning" | "default"
> = {
  present: "success",
  absent: "destructive",
  late: "warning",
  excused: "default",
};

type Kind = "guardian" | "student";
type Header = {
  kind: Kind;
  children: PortalChild[];
  showSwitcher: boolean;
  child: PortalChild | null;
};

/** `href` keeping the selected child (`?child=`) when the parent picked one. */
const withChild = (
  href: string,
  child: PortalChild | null,
  children: PortalChild[],
) => (child && children.length > 1 ? childHref(href, child.studentId) : href);

export function Tabs({ active, h }: { active: "lessons" | "syllabus" | "results"; h: Header }) {
  const t = useTranslations("portalLessons.tabs");
  const tabs = [
    { key: "lessons", href: "/portal/learning" },
    { key: "syllabus", href: "/portal/learning/syllabus" },
    { key: "results", href: "/portal/learning/results" },
  ] as const;
  return (
    <nav
      aria-label={t("label")}
      className="flex min-w-0 gap-1 overflow-x-auto rounded-lg bg-muted p-1"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={withChild(tab.href, h.child, h.children)}
          aria-current={active === tab.key ? "page" : undefined}
          className={cn(
            "flex min-h-touch flex-auto items-center justify-center rounded-md px-2 text-center text-sm font-medium whitespace-nowrap",
            active === tab.key
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t(tab.key)}
        </Link>
      ))}
    </nav>
  );
}

function Heading({
  h,
  titles,
}: {
  h: Header;
  titles: { child: string; self: string; many: string };
}) {
  return (
    <div className="flex flex-col gap-3">
      <h1
        className="text-xl font-semibold break-words"
        data-testid="portal-learning-title"
      >
        {h.kind === "student"
          ? titles.self
          : h.showSwitcher
            ? titles.many
            : titles.child}
      </h1>
      {h.showSwitcher && h.child && (
        <ChildSwitcher
          items={h.children.map((c) => ({ id: c.studentId, name: c.fullName }))}
          value={h.child.studentId}
        />
      )}
    </div>
  );
}

function NoChildren() {
  const t = useTranslations("portalHome.noChildren");
  return (
    <EmptyState
      icon={<UserRoundXIcon aria-hidden />}
      title={t("title")}
      description={t("body")}
    />
  );
}

export function PortalLessonsView({
  data,
}: {
  data: Extract<PortalLessons, { status: "ok" }>;
}) {
  const t = useTranslations("portalLessons");
  const ta = useTranslations("attendance.status");
  const name = data.child?.fullName ?? "";
  return (
    <div className="flex flex-col gap-4">
      <Heading
        h={data}
        titles={{
          child: t("titleChild", { name }),
          self: t("titleSelf"),
          many: t("titleMany"),
        }}
      />
      <Tabs active="lessons" h={data} />
      {data.child && (
        <Link
          href={childHref("/portal/attendance", data.child.studentId)}
          className="inline-flex min-h-touch items-center justify-between gap-2 rounded-lg border bg-card px-4 text-sm font-medium text-card-foreground hover:bg-accent"
          data-testid="portal-attendance-link"
        >
          {t("attendanceLink")}
          <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
        </Link>
      )}
      {!data.child ? (
        <NoChildren />
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={<NotebookTextIcon aria-hidden />}
          title={t("empty.title")}
          description={
            data.kind === "student" ? t("empty.self") : t("empty.child")
          }
        />
      ) : (
        <ol className="flex flex-col gap-2">
          {data.items.map((item) => (
            <li key={item.sessionId}>
              <Link
                href={withChild(
                  `/portal/learning/${item.sessionId}`,
                  data.child,
                  data.children,
                )}
                className="flex min-h-touch items-center gap-3 rounded-lg border bg-card p-3 text-card-foreground hover:bg-accent"
                data-testid="portal-lesson"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="font-semibold tabular-nums">
                      {formatDate(item.date)}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {item.time}
                    </span>
                    {item.attendance && item.attendance !== "present" && (
                      <Badge variant={BADGE[item.attendance]}>
                        {ta(item.attendance)}
                      </Badge>
                    )}
                  </span>
                  <span className="font-medium break-words">{item.topic}</span>
                  <span className="text-sm break-words text-muted-foreground">
                    {[
                      item.className,
                      t("item.exercises", { count: item.exerciseCount }),
                      item.partial ? t("item.partial") : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-5 shrink-0 text-muted-foreground"
                />
                <span className="sr-only">{t("item.open")}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
      {data.next && (
        <Link
          href={`${withChild("/portal/learning", data.child, data.children)}${data.child && data.children.length > 1 ? "&" : "?"}before=${encodeURIComponent(cursorParam(data.next))}`}
          className="inline-flex min-h-touch items-center justify-center self-center rounded-md border px-4 text-sm font-medium hover:bg-accent"
          data-testid="portal-lessons-older"
        >
          {t("older")}
        </Link>
      )}
    </div>
  );
}

export function PortalLessonDetailView({
  kind,
  child,
  siblings,
  lesson,
}: {
  kind: Kind;
  child: PortalChild;
  siblings: PortalChild[];
  lesson: PortalLessonDetail;
}) {
  const t = useTranslations("portalLessons.detail");
  const ta = useTranslations("attendance.status");
  const tp = useTranslations("lessonReport.part");
  const coveredParts = CONTENT_PARTS.filter((p) => lesson.covered[p]);
  const leftParts = lesson.left
    ? CONTENT_PARTS.filter((p) => lesson.left!.parts[p])
    : [];
  const missed =
    lesson.attendance === "absent" || lesson.attendance === "excused";
  return (
    <article className="flex flex-col gap-5" data-testid="portal-lesson-detail">
      <div className="flex flex-col gap-1">
        <Link
          href={withChild("/portal/learning", child, siblings)}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold break-words">{lesson.topic}</h1>
        {lesson.lesson && (
          <p className="text-sm break-words text-muted-foreground">
            {t("lesson", {
              number: lesson.lesson.sequenceNo,
              title: lesson.lesson.title,
            })}
          </p>
        )}
        <p className="text-sm break-words">
          <span className="font-medium tabular-nums">
            {formatDate(lesson.date)}
          </span>{" "}
          · <span className="tabular-nums">{lesson.time}</span> ·{" "}
          {lesson.className}
        </p>
        <p
          className="flex flex-wrap items-center gap-2 text-sm"
          data-testid="portal-lesson-attendance"
        >
          <span className="text-muted-foreground">{t("attendance")}:</span>
          {lesson.attendance ? (
            <Badge variant={BADGE[lesson.attendance]}>
              {ta(lesson.attendance)}
            </Badge>
          ) : (
            <span>{t("notRecorded")}</span>
          )}
        </p>
      </div>
      {missed && (
        <p
          className="rounded-md border border-warning bg-warning/10 p-3 text-sm"
          role="status"
        >
          {kind === "student" ? t("missedSelf") : t("missed")}
        </p>
      )}

      {coveredParts.length > 0 && (
        <Section title={t("covered")}>
          <dl className="flex flex-col gap-2 text-sm">
            {coveredParts.map((p) => (
              <div key={p} className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">{tp(p)}</dt>
                <dd className="break-words whitespace-pre-line">
                  {lesson.covered[p]}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {lesson.left && (
        <Section title={t("left")}>
          <dl className="flex flex-col gap-2 text-sm">
            {leftParts.map((p) => (
              <div key={p} className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">{tp(p)}</dt>
                <dd className="break-words whitespace-pre-line">
                  {lesson.left!.parts[p]}
                </dd>
              </div>
            ))}
          </dl>
          {lesson.left.note && (
            <p className="text-sm break-words whitespace-pre-line">
              {t("leftNote", { note: lesson.left.note })}
            </p>
          )}
        </Section>
      )}

      {lesson.materials.length > 0 && (
        <Section title={t("materials")}>
          <ul className="flex flex-col gap-1">
            {lesson.materials.map((m, i) => (
              <li key={i}>
                <ExternalLink href={m.url} label={m.label || m.url} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {lesson.teacherNote && (
        <Section title={t("teacherNote")}>
          <p
            className="text-sm break-words whitespace-pre-line"
            data-testid="portal-lesson-note"
          >
            {lesson.teacherNote}
          </p>
          {lesson.aiAssisted && <AiNoteLabel testId="portal-lesson-ai-label" />}
        </Section>
      )}

      <Section title={t("exercises")}>
        {lesson.exercises.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noExercises")}</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {lesson.exercises.map((e, i) => (
              <li
                key={i}
                className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm text-card-foreground"
                data-testid="portal-exercise"
              >
                <span className="font-medium break-words">{e.title}</span>
                {e.instructions && (
                  <span className="break-words text-muted-foreground">
                    {e.instructions}
                  </span>
                )}
                {e.link && <ExternalLink href={e.link} label={t("openLink")} />}
                <span className="font-medium tabular-nums">
                  {t("due", { date: formatDate(e.dueDate) })}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </article>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A stored link (http(s) only, checked when read), opened in a new tab (AC2). */
function ExternalLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex min-h-touch items-center gap-1 text-sm break-all text-primary underline"
    >
      {label}
      <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0" />
    </a>
  );
}

export function PortalProgressView({
  data,
}: {
  data: Extract<PortalProgress, { status: "ok" }>;
}) {
  const t = useTranslations("portalLessons.progress");
  const name = data.child?.fullName ?? "";
  return (
    <div className="flex flex-col gap-4">
      <Heading
        h={data}
        titles={{
          child: t("titleChild", { name }),
          self: t("titleSelf"),
          many: t("titleMany"),
        }}
      />
      <Tabs active="syllabus" h={data} />
      {!data.child ? (
        <NoChildren />
      ) : data.classes.length === 0 ? (
        <EmptyState
          icon={<BookOpenCheckIcon aria-hidden />}
          title={t("empty.title")}
          description={
            data.kind === "student" ? t("empty.self") : t("empty.child")
          }
        />
      ) : (
        data.classes.map((c) => <ProgressClass key={c.classId} item={c} />)
      )}
    </div>
  );
}

const MARK_BADGE = {
  done: "success",
  next: "default",
  upcoming: "secondary",
} as const;

function ProgressClass({ item }: { item: PortalProgressClass }) {
  const t = useTranslations("portalLessons.progress");
  return (
    <section
      className="flex flex-col gap-2"
      data-testid="portal-progress-class"
      aria-labelledby={`progress-${item.classId}`}
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={`progress-${item.classId}`}
          className="text-base font-semibold break-words"
        >
          {item.courseName}
        </h2>
        <p className="text-sm break-words text-muted-foreground">
          {item.className}
        </p>
        <p className="text-sm font-medium tabular-nums">
          {t("summary", { done: item.doneCount, total: item.lessons.length })}
        </p>
      </div>
      <ol className="flex flex-col divide-y rounded-lg border">
        {item.lessons.map((l) => (
          <li
            key={l.lessonId}
            className={cn(
              "flex min-h-touch items-center gap-3 px-3 py-2 text-sm",
              l.mark === "next" && "bg-primary/5",
            )}
            data-mark={l.mark}
            aria-current={l.mark === "next" ? "step" : undefined}
          >
            <span className="w-7 shrink-0 text-right text-muted-foreground tabular-nums">
              {l.sequenceNo}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "break-words",
                  l.mark === "upcoming" && "text-muted-foreground",
                )}
              >
                {l.title}
              </span>
              {l.doneOn && (
                <span className="text-xs max-sm:text-sm text-muted-foreground tabular-nums">
                  {t("doneOn", { date: formatDate(l.doneOn) })}
                </span>
              )}
            </span>
            <Badge variant={MARK_BADGE[l.mark]}>{t(`mark.${l.mark}`)}</Badge>
          </li>
        ))}
      </ol>
    </section>
  );
}
