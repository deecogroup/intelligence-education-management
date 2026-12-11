"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { CourseView } from "@/features/courses/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { createCourseAction, updateCourseAction } from "./actions";

type BranchOption = { id: string; name: string; writable: boolean };

// Course list and form (issue #29). Desktop: a table; below the md breakpoint each course is a
// card. The fee column and field exist only when the server says the role may see fees.
export function CoursesView({
  courses,
  branches,
  canCreate,
  showFees,
  canSetFee,
  showRenewalRules,
}: {
  courses: CourseView[];
  branches: BranchOption[];
  canCreate: boolean;
  showFees: boolean;
  canSetFee: boolean;
  /** The user reads renewal rules (owner, branch managers, sales, accountant; issue #127). */
  showRenewalRules: boolean;
}) {
  const t = useTranslations("courses");
  const [editing, setEditing] = useState<CourseView | "new" | null>(null);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const names = (ids: string[]) => {
    const own = ids.flatMap((id) => (branchName.has(id) ? [branchName.get(id)!] : []));
    const others = ids.length - own.length;
    return [...own, ...(others > 0 ? [t("otherBranches", { count: others })] : [])].join(", ") || "—";
  };
  const billing = (c: CourseView) => t(`billing.${c.billingUnit}`, { count: c.length });
  // No fee field: a price this user may not read (offered only at other branches) shows "—".
  const feeText = (c: CourseView) => (c.feeVnd === undefined ? "—" : c.feeVnd === null ? t("noFee") : formatVnd(c.feeVnd));
  const addButton = canCreate ? (
    <Button type="button" onClick={() => setEditing("new")}>
      {t("add")}
    </Button>
  ) : null;

  return (
    <div className="flex flex-col gap-4">
      {courses.length > 0 && addButton && <div className="flex justify-end">{addButton}</div>}
      {courses.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} action={addButton} />
      ) : (
        <>
          <Table className="hidden md:table">
            <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead>{t("table.level")}</TableHead>
                <TableHead>{t("table.billing")}</TableHead>
                <TableHead>{t("table.sessionMinutes")}</TableHead>
                <TableHead>{t("table.branches")}</TableHead>
                {showFees && <TableHead className="text-right">{t("table.fee")}</TableHead>}
                <TableHead>{t("table.status")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("edit")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {courses.map((c) => (
                <TableRow key={c.id} data-course={c.name}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell>{c.level ?? "—"}</TableCell>
                  <TableCell>{billing(c)}</TableCell>
                  <TableCell>{t("minutes", { count: c.sessionMinutes })}</TableCell>
                  <TableCell>{names(c.branchIds)}</TableCell>
                  {showFees && (
                    <TableCell className="text-right tabular-nums" data-fee>
                      {feeText(c)}
                    </TableCell>
                  )}
                  <TableCell>
                    <Badge variant={c.status === "active" ? "success" : "outline"}>{t(`status.${c.status}`)}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="inline-flex flex-wrap justify-end gap-2">
                      <Button asChild variant="ghost" size="sm">
                        <Link href={`/staff/courses/${c.id}/syllabus`} aria-label={t("syllabus.linkLabel", { name: c.name })}>
                          {t("syllabus.link")}
                        </Link>
                      </Button>
                      {showRenewalRules && (
                        <Button asChild variant="ghost" size="sm">
                          <Link href={`/staff/courses/${c.id}/renewal`} aria-label={t("renewalRule.linkLabel", { name: c.name })}>
                            {t("renewalRule.link")}
                          </Link>
                        </Button>
                      )}
                      {c.canEdit && (
                        <Button type="button" variant="outline" size="sm" aria-label={t("editLabel", { name: c.name })} onClick={() => setEditing(c)}>
                          {t("edit")}
                        </Button>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("table.caption")}>
            {courses.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-course-card={c.name}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{c.name}</span>
                  <Badge variant={c.status === "active" ? "success" : "outline"}>{t(`status.${c.status}`)}</Badge>
                </div>
                <span className="text-muted-foreground">
                  {[c.level, billing(c), t("minutes", { count: c.sessionMinutes })].filter(Boolean).join(" · ")}
                </span>
                <span>{names(c.branchIds)}</span>
                {showFees && <span className="tabular-nums">{feeText(c)}</span>}
                <span className="flex flex-wrap gap-2">
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`/staff/courses/${c.id}/syllabus`} aria-label={t("syllabus.linkLabel", { name: c.name })}>
                      {t("syllabus.link")}
                    </Link>
                  </Button>
                  {showRenewalRules && (
                    <Button asChild variant="ghost" size="sm">
                      <Link href={`/staff/courses/${c.id}/renewal`} aria-label={t("renewalRule.linkLabel", { name: c.name })}>
                        {t("renewalRule.link")}
                      </Link>
                    </Button>
                  )}
                  {c.canEdit && (
                    <Button type="button" variant="outline" size="sm" aria-label={t("editLabel", { name: c.name })} onClick={() => setEditing(c)}>
                      {t("edit")}
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null && (
          <CourseForm
            key={editing === "new" ? "new" : editing.id}
            course={editing === "new" ? null : editing}
            branches={branches}
            showFees={showFees}
            canSetFee={canSetFee}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

function CourseForm({
  course,
  branches,
  showFees,
  canSetFee,
  onDone,
}: {
  course: CourseView | null;
  branches: BranchOption[];
  showFees: boolean;
  canSetFee: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("courses");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [billingUnit, setBillingUnit] = useState<"sessions" | "months">(course?.billingUnit ?? "sessions");
  const [status, setStatus] = useState<"active" | "retired">(course?.status ?? "active");
  const [error, setError] = useState<AppError | null>(null);
  const selectable = branches.filter((b) => b.writable || course?.branchIds.includes(b.id));

  const message = (code: string) => te(code as never);
  const fieldError = (field: string) => error?.fields?.[field];

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      name: String(form.get("name") ?? ""),
      level: String(form.get("level") ?? ""),
      billingUnit,
      length: String(form.get("length") ?? ""),
      sessionMinutes: String(form.get("sessionMinutes") ?? ""),
      branchIds: form.getAll("branchIds").map(String),
      ...(canSetFee ? { feeVnd: String(form.get("feeVnd") ?? "") } : {}),
    };
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = course
          ? await updateCourseAction({ ...input, id: course.id, version: course.version, status })
          : await createCourseAction(input);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("form.saved"));
      onDone();
      router.refresh();
    });
  }

  const field = (name: string, label: string, input: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {fieldError(name) && (
        <p className="text-xs text-destructive" id={`${ids}-${name}-error`}>
          {message(fieldError(name)!)}
        </p>
      )}
    </div>
  );
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{course ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
        <DialogDescription className="sr-only">{t("intro")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {field("name", t("form.name"), <Input id={`${ids}-name`} name="name" required maxLength={120} defaultValue={course?.name} {...invalid("name")} />)}
        {field("level", t("form.level"), <Input id={`${ids}-level`} name="level" maxLength={60} defaultValue={course?.level ?? ""} />, t("form.levelHint"))}
        {field(
          "billingUnit",
          t("form.billingUnit"),
          <Select value={billingUnit} onValueChange={(v) => setBillingUnit(v as "sessions" | "months")}>
            <SelectTrigger id={`${ids}-billingUnit`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sessions">{t("form.sessions")}</SelectItem>
              <SelectItem value="months">{t("form.months")}</SelectItem>
            </SelectContent>
          </Select>,
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {field(
            "length",
            billingUnit === "sessions" ? t("form.lengthSessions") : t("form.lengthMonths"),
            <Input id={`${ids}-length`} name="length" type="number" inputMode="numeric" min={1} required defaultValue={course?.length} {...invalid("length")} />,
          )}
          {field(
            "sessionMinutes",
            t("form.sessionMinutes"),
            <Input id={`${ids}-sessionMinutes`} name="sessionMinutes" type="number" inputMode="numeric" min={1} required defaultValue={course?.sessionMinutes ?? 90} {...invalid("sessionMinutes")} />,
          )}
        </div>
        <fieldset className="flex flex-col gap-2" {...invalid("branchIds")}>
          <legend className="text-sm font-medium">{t("form.branches")}</legend>
          {selectable.map((b) => (
            <label key={b.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="branchIds"
                value={b.id}
                className="size-4"
                defaultChecked={course ? course.branchIds.includes(b.id) : selectable.length === 1}
                disabled={!b.writable}
              />
              {b.name}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">{t("form.branchesHint")}</p>
          {fieldError("branchIds") && (
            <p className="text-xs text-destructive" id={`${ids}-branchIds-error`}>
              {message(fieldError("branchIds")!)}
            </p>
          )}
        </fieldset>
        {canSetFee
          ? field(
              "feeVnd",
              t("form.fee"),
              <Input id={`${ids}-feeVnd`} name="feeVnd" inputMode="numeric" defaultValue={course?.feeVnd != null ? String(course.feeVnd) : ""} {...invalid("feeVnd")} />,
              t("form.feeHint"),
            )
          : showFees && <p className="text-sm text-muted-foreground">{t("form.feeOwnerOnly")}</p>}
        {course &&
          field(
            "status",
            t("form.status"),
            <Select value={status} onValueChange={(v) => setStatus(v as "active" | "retired")}>
              <SelectTrigger id={`${ids}-status`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t("status.active")}</SelectItem>
                <SelectItem value="retired">{t("status.retired")}</SelectItem>
              </SelectContent>
            </Select>,
            t("form.retireHint"),
          )}
        {error && !error.fields && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {message(error.code)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
            {t("form.cancel")}
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? t("form.saving") : t("form.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
