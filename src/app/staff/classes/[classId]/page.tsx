import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { getClassRoster } from "@/features/classes/roster";
import { getClassDetail, listClassFormOptions } from "@/features/classes/service";
import { getClassChangeHistory } from "@/features/classes/session-changes";
import { studentMoveEnabled } from "@/features/classes/move-flag";
import { sessionChangesEnabled } from "@/features/classes/session-changes-flag";
import { closureReplanEnabled } from "@/features/holidays/flag";
import { flaggedSessionProblems } from "@/features/holidays/replan";
import { getWaitingList } from "@/features/waiting-list/service";
import { waitingListsEnabled } from "@/features/waiting-list/flag";
import type { WaitingList } from "@/features/waiting-list/types";
import { requireStaff } from "@/lib/auth";
import { getTenantSettings } from "@/lib/settings";
import { can, checkPageAccess } from "@/lib/permissions";
import type { ClassChangeHistoryItem } from "@/features/classes/session-changes";
import { ClassDetailView } from "./class-detail-view";
import type { FlagClearOptions } from "./flag-clear";
import type { OpeningOptions } from "./waiting-tab";
import type { SessionEditorOptions } from "./session-editor";

// Class detail (issue #38 AC6, AC8): the class's sessions as a list and a weekly calendar.
// Every staff role that reads classes opens it for the classes of its branches (a teacher: only
// classes they are the class teacher of, with only the sessions they teach); any other class,
// of another branch or center, is a 404 with no hint it exists. Read-only: classes are edited
// from the class list. No tuition figures here. Office screen, desktop-first; at 375 px the
// list is shown and the calendar is hidden.
// Roster tab (`?tab=roster`, issue #39): names, codes and dates of the students in the class;
// planners add and remove students there. A teacher of the class sees names and codes only;
// HR has no roster tab (no student names, roles.md).
// Waiting list tab (`?tab=waiting`, issue #145, FEATURE_WAITING_LISTS): the owner, branch managers and
// sales of the class's branch; the others get no tab and `?tab=waiting` shows the sessions.
export default function ClassDetailPage({ params, searchParams }: PageProps<"/staff/classes/[classId]">) {
  return (
    <Suspense>
      <ClassDetailContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ClassDetailContent({ params, searchParams }: Pick<PageProps<"/staff/classes/[classId]">, "params" | "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("classes");
  if (!(await checkPageAccess(session, "read", "classes"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).classId);
  if (!id.success) notFound();
  const wantsWaiting = (await searchParams).tab === "waiting";
  const found = await withTenant(session.ctx, async (tx) => {
    const detail = await getClassDetail(tx, session, id.data.toLowerCase());
    if (!detail) return null;
    const [b] = await tx
      .select({ name: branch.name })
      .from(branch)
      .where(and(eq(branch.tenantId, session.ctx.tenantId), eq(branch.id, detail.cls.branchId)));
    const roster = await getClassRoster(tx, session, detail.cls);
    // One-off session changes (#101): planners of the class's branch, feature on.
    let editor: { options: SessionEditorOptions; history: ClassChangeHistoryItem[] } | null = null;
    if (sessionChangesEnabled() && detail.cls.canEdit && session.role !== "teacher") {
      const [opts] = await listClassFormOptions(tx, session, [detail.cls.branchId]);
      editor = {
        options: {
          teachers: opts?.teachers ?? [],
          rooms: (opts?.rooms ?? []).map((r) => ({ id: r.id, name: r.name })),
          classTeacherId: detail.cls.teacherId,
          classRoomId: detail.cls.roomId,
        },
        history: await getClassChangeHistory(tx, session, detail.cls.id, detail.cls.branchId),
      };
    }
    // Closure re-plan (#102): the problems of the flagged sessions, for planners of the class's branch.
    let flagClear: FlagClearOptions | null = null;
    if (closureReplanEnabled() && detail.cls.canEdit && session.role !== "teacher" && detail.sessions.some((s) => s.clashFlagged)) {
      const settings = await getTenantSettings(tx, ["schedule.clash_override_roles"]);
      flagClear = {
        problems: Object.fromEntries(await flaggedSessionProblems(tx, session, detail.cls.id)),
        canOverride: (settings["schedule.clash_override_roles"] as readonly string[]).includes(session.role),
      };
    }
    // Waiting list (#145): the data is read only when the tab is open; the tab itself shows for whoever may read it.
    const waitingTab = waitingListsEnabled() && can(session, "read", "waiting_lists", detail.cls.branchId);
    let waiting: { list: WaitingList | null; opening: OpeningOptions | null } | null = null;
    if (waitingTab) {
      waiting = { list: null, opening: null };
      if (wantsWaiting) {
        const list = await getWaitingList(tx, session, { classId: detail.cls.id });
        if (list.ok) {
          waiting.list = list.data;
          if (list.data.canConfirm) {
            const [opts] = await listClassFormOptions(tx, session, [detail.cls.branchId]);
            waiting.opening = { teachers: opts?.teachers ?? [], rooms: opts?.rooms ?? [] };
          }
        }
      }
    }
    return { detail, branchName: b?.name ?? null, roster, editor, flagClear, waiting };
  });
  if (!found) notFound();
  const tab = wantsWaiting && found.waiting?.list ? "waiting" : (await searchParams).tab === "roster" && found.roster ? "roster" : "sessions";
  return (
    <ClassDetailView
      detail={found.detail}
      branchName={found.branchName}
      isTeacher={session.role === "teacher"}
      roster={found.roster}
      tab={tab}
      // Class tests (#173): their own page, a tab for the student-records roles and the class's teachers (not HR).
      assessments={can(session, "read", "class_assessments", found.detail.cls.branchId)}
      sessionEditor={found.editor?.options ?? null}
      history={found.editor?.history ?? null}
      flagClear={found.flagClear}
      canMove={studentMoveEnabled()}
      waiting={found.waiting}
    />
  );
}
