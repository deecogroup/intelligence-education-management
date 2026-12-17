"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { ageBucketOf, FOLLOW_UP_OUTCOME_MAX } from "@/modules/records/overdue-params";
import type { AssignableUser, FollowUpTaskRow } from "@/modules/records";
import { updateFollowUpTaskAction } from "./actions";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";
const NONE = "";

// Follow-up task cards (issue #118). One card per task on every width (phone first: a salesperson
// works through these between calls): who, what is overdue, the last outcome with its date, and
// the actions. Marking done is final and does not clear overdue (the card says so).
export function TaskList({
  tasks,
  assignable,
  canReassign,
  showBranch,
  showAssignee,
}: {
  tasks: FollowUpTaskRow[];
  assignable: AssignableUser[];
  canReassign: boolean;
  showBranch: boolean;
  showAssignee: boolean;
}) {
  return (
    <ul className="flex flex-col gap-3" data-testid="task-list">
      {tasks.map((task) => (
        <li key={task.id}>
          <TaskCard
            task={task}
            assignees={assignable.filter((a) => a.branchId === task.branchId)}
            canReassign={canReassign}
            showBranch={showBranch}
            showAssignee={showAssignee}
          />
        </li>
      ))}
    </ul>
  );
}

function TaskCard({
  task,
  assignees,
  canReassign,
  showBranch,
  showAssignee,
}: {
  task: FollowUpTaskRow;
  assignees: AssignableUser[];
  canReassign: boolean;
  showBranch: boolean;
  showAssignee: boolean;
}) {
  const t = useTranslations("followUpTasks");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState("");
  const [assignee, setAssignee] = useState(task.assignedUserId ?? NONE);
  const [error, setError] = useState<AppError | null>(null);
  const outcomeId = useId();
  const assigneeId = useId();
  const open = task.status === "open";
  const name = task.studentName ?? t("unknownStudent");

  function submit(body: { outcome?: string; markDone?: boolean; assignedUserId?: string | null }, done: string) {
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string; status: "open" | "done" | "closed" }>;
      try {
        result = await updateFollowUpTaskAction({ id: task.id, version: task.version, ...body });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(done);
      if (body.outcome !== undefined) setOutcome("");
      router.refresh();
    });
  }

  const message = error ? (error.fields?.outcome ? te(error.fields.outcome as never) : te(error.code as never)) : null;
  const reassigned = assignee !== (task.assignedUserId ?? NONE);

  return (
    <article className="flex flex-col gap-3 rounded-lg border p-4" data-testid="task-card" aria-label={name}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/staff/students/${task.studentId}/enrolments/${task.enrolmentId}`} className="font-medium break-words text-primary-text underline-offset-4 hover:underline">
            {name}
          </Link>
          <p className="text-sm text-muted-foreground break-words">
            {task.studentCode ? `${task.studentCode} · ` : ""}
            {task.courseName}
            {showBranch && task.branchName ? ` · ${task.branchName}` : ""}
          </p>
        </div>
        <Badge variant={open ? "warning" : "success"}>{t(`status.${task.status}`)}</Badge>
      </header>
      {task.referral ? (
        <div className="text-sm" data-testid="task-referral">
          <p className="font-medium">{t("referral.title")}</p>
          <p className="break-words text-muted-foreground">{t("referral.summary", { referrer: task.referral.referrerName ?? t("referral.referrerHidden"), student: name })}</p>
          <p className="text-xs text-muted-foreground">{t("referral.hint")}</p>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("fields.dueOn")}</dt>
        <dd className="text-right tabular-nums">{formatDate(task.dueOn)}</dd>
        {task.referral ? (
          <>
            <dt className="text-muted-foreground">{t("referral.reward")}</dt>
            <dd className="text-right break-words" data-testid="task-referral-reward">
              {task.referral.rewardKind === "discount"
                ? task.referral.voucherCode
                  ? t("referral.discount", { code: task.referral.voucherCode, amount: formatVnd(task.referral.rewardValueVnd) })
                  : t("referral.discountNoCode", { amount: formatVnd(task.referral.rewardValueVnd) })
                : t("referral.gift")}
              {task.referral.voucherExpiresOn ? <span className="block text-xs text-muted-foreground">{t("referral.expires", { date: formatDate(task.referral.voucherExpiresOn) })}</span> : null}
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">{t("fields.amount")}</dt>
            <dd className="text-right tabular-nums" data-testid="task-amount">
              {task.overdueVnd === null ? t("notOverdue") : formatVnd(task.overdueVnd)}
            </dd>
          </>
        )}
        {task.daysOverdue !== null ? (
          <>
            <dt className="text-muted-foreground">{t("fields.days")}</dt>
            <dd className="text-right">
              <Badge variant={ageBucketOf(task.daysOverdue) === "0-7" ? "warning" : "destructive"}>{t("days", { count: task.daysOverdue })}</Badge>
            </dd>
          </>
        ) : null}
        {showAssignee ? (
          <>
            <dt className="text-muted-foreground">{t("fields.assignee")}</dt>
            <dd className="text-right break-words">{task.assignedUserName ?? t("unassigned")}</dd>
          </>
        ) : null}
      </dl>
      <div className="text-sm">
        <span className="text-muted-foreground">{t("fields.outcome")}: </span>
        {task.outcome ? (
          <>
            <span className="break-words" data-testid="task-outcome">
              {task.outcome}
            </span>
            {task.outcomeOn ? <span className="block text-xs text-muted-foreground">{t("outcomeOn", { date: formatDate(task.outcomeOn) })}</span> : null}
          </>
        ) : (
          <span className="text-muted-foreground">{t("noOutcome")}</span>
        )}
      </div>

      {open ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (outcome.trim() !== "") submit({ outcome }, t("savedOutcome"));
          }}
        >
          <Label htmlFor={outcomeId}>{t("form.outcome")}</Label>
          <Textarea
            id={outcomeId}
            name="outcome"
            value={outcome}
            maxLength={FOLLOW_UP_OUTCOME_MAX}
            rows={3}
            placeholder={t("form.outcomePlaceholder")}
            onChange={(e) => setOutcome(e.target.value)}
            aria-invalid={error?.fields?.outcome ? true : undefined}
            disabled={pending}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || outcome.trim() === ""} className="min-h-touch md:min-h-0">
              {t("form.saveOutcome")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              className="min-h-touch md:min-h-0"
              onClick={() => submit(outcome.trim() !== "" ? { outcome, markDone: true } : { markDone: true }, t("savedDone"))}
            >
              {t("form.markDone")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("form.doneHint")}</p>
          {canReassign ? (
            <div className="flex flex-col gap-1.5 border-t pt-3">
              <Label htmlFor={assigneeId}>{t("form.assignee")}</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <select id={assigneeId} value={assignee} onChange={(e) => setAssignee(e.target.value)} className={`${nativeSelect} min-w-0 flex-1`} disabled={pending}>
                  <option value={NONE}>{t("unassigned")}</option>
                  {task.assignedUserId && !assignees.some((a) => a.userId === task.assignedUserId) ? (
                    <option value={task.assignedUserId}>{task.assignedUserName ?? t("unassigned")}</option>
                  ) : null}
                  {assignees.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <Button type="button" variant="outline" disabled={pending || !reassigned} className="min-h-touch w-full sm:w-auto md:min-h-0" onClick={() => submit({ assignedUserId: assignee === NONE ? null : assignee }, t("savedAssignee"))}>
                  {t("form.assign")}
                </Button>
              </div>
            </div>
          ) : null}
          {message ? (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {message}
            </p>
          ) : null}
        </form>
      ) : null}
    </article>
  );
}
