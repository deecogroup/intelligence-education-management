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
import { splitLevels } from "@/features/teachers/levels";
import type { LinkedUser, TeacherView } from "@/features/teachers/service";
import type { AppError, Result } from "@/lib/errors";
import { createTeacherAction, updateTeacherAction } from "./actions";

type BranchOption = { id: string; name: string; writable: boolean };
type EmploymentType = "full_time" | "part_time";
const NO_USER = "none";
/** Row buttons: 44 px tap targets on phones, compact in the desktop table. */
const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";

// Teacher list and form (issue #36). Desktop: a table; below the md breakpoint each teacher is
// a card. Branches outside the user's own are counted, not named. No pay data (AC7).
export function TeachersView({
  teachers,
  branches,
  linkableUsers,
  canCreate,
  canViewTimetable = false,
}: {
  teachers: TeacherView[];
  branches: BranchOption[];
  linkableUsers: LinkedUser[];
  canCreate: boolean;
  /** Owner and branch managers open a teacher's timetable (issue #40); HR does not. */
  canViewTimetable?: boolean;
}) {
  const t = useTranslations("teachers");
  const [editing, setEditing] = useState<TeacherView | "new" | null>(null);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const names = (x: TeacherView) => {
    const own = x.branchIds.flatMap((id) => (branchName.has(id) ? [branchName.get(id)!] : []));
    const others = x.otherBranchCount + x.branchIds.length - own.length;
    return [...own, ...(others > 0 ? [t("otherBranches", { count: others })] : [])].join(", ") || t("notSet");
  };
  const home = (x: TeacherView) => branchName.get(x.homeBranchId) ?? t("otherBranch");
  const employment = (x: TeacherView) => (x.employmentType ? t(`employment.${x.employmentType}`) : t("notSet"));
  const login = (x: TeacherView) => (x.linkedUser ? x.linkedUser.email : t("noUser"));
  const status = (x: TeacherView) => (
    <Badge variant={x.isActive ? "success" : "outline"}>{t(x.isActive ? "status.active" : "status.inactive")}</Badge>
  );
  const timetableLink = (x: TeacherView, className?: string) =>
    canViewTimetable ? (
      <Button asChild variant="outline" size="sm" className={className}>
        <Link href={`/staff/teachers/${x.id}/timetable`} aria-label={t("timetableLabel", { name: x.fullName })}>
          {t("timetable")}
        </Link>
      </Button>
    ) : null;
  const payRatesLink = (x: TeacherView, className?: string) =>
    x.canViewPayRates ? (
      <Button asChild variant="outline" size="sm" className={className}>
        <Link href={`/staff/teachers/${x.id}/pay-rates`} aria-label={t("payRatesLabel", { name: x.fullName })}>
          {t("payRates")}
        </Link>
      </Button>
    ) : null;
  const addButton = canCreate ? (
    <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setEditing("new")}>
      {t("add")}
    </Button>
  ) : null;

  return (
    <div className="flex flex-col gap-4">
      {teachers.length > 0 && addButton && <div className="flex justify-end">{addButton}</div>}
      {teachers.length === 0 ? (
        <EmptyState title={t("empty.title")} description={canCreate ? t("empty.body") : t("empty.bodyReadOnly")} action={addButton} />
      ) : (
        <>
          {/* Long headers wrap, so the table fits next to the side menu at 1280 px. */}
          <Table className="hidden md:table">
            <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead className="min-w-24 whitespace-normal">{t("table.homeBranch")}</TableHead>
                <TableHead>{t("table.branches")}</TableHead>
                <TableHead className="whitespace-normal">{t("table.levelsEmployment")}</TableHead>
                <TableHead className="whitespace-normal">{t("table.user")}</TableHead>
                <TableHead>{t("table.status")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("edit")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teachers.map((x) => (
                <TableRow key={x.id} data-teacher={x.fullName}>
                  <TableCell className="min-w-32">
                    <div className="font-medium">{x.fullName}</div>
                    {x.displayName && <div className="text-xs text-muted-foreground">{t("shownAs", { name: x.displayName })}</div>}
                  </TableCell>
                  <TableCell>{home(x)}</TableCell>
                  <TableCell>{names(x)}</TableCell>
                  <TableCell>
                    <div className="whitespace-nowrap">{x.levels.join(", ") || t("notSet")}</div>
                    <div className="text-xs text-muted-foreground">{employment(x)}</div>
                  </TableCell>
                  <TableCell className="max-w-28 truncate" title={x.linkedUser?.email}>
                    {login(x)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{status(x)}</TableCell>
                  <TableCell className="w-px text-right whitespace-nowrap">
                    <div className="flex flex-nowrap items-center justify-end gap-1.5">
                      {timetableLink(x)}
                      {payRatesLink(x)}
                      {x.canEdit ? (
                        <Button type="button" variant="outline" size="sm" aria-label={t("editLabel", { name: x.fullName })} onClick={() => setEditing(x)}>
                          {t("edit")}
                        </Button>
                      ) : (
                        <span className="block text-left text-xs text-muted-foreground">{t("readOnly")}</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("table.caption")}>
            {teachers.map((x) => (
              <li key={x.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-teacher-card={x.fullName}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{x.fullName}</span>
                  {status(x)}
                </div>
                {x.displayName && <span className="text-xs text-muted-foreground">{t("shownAs", { name: x.displayName })}</span>}
                <span>{t("card.home", { branch: home(x) })}</span>
                <span className="text-muted-foreground">{t("card.branches", { branches: names(x) })}</span>
                <span className="text-muted-foreground">{[x.levels.join(", "), employment(x)].filter(Boolean).join(" · ")}</span>
                <span className="truncate text-muted-foreground">{t("card.user", { user: login(x) })}</span>
                {timetableLink(x, `self-start ${ROW_BUTTON}`)}
                {payRatesLink(x, `self-start ${ROW_BUTTON}`)}
                {x.canEdit ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={`self-start ${ROW_BUTTON}`}
                    aria-label={t("editLabel", { name: x.fullName })}
                    onClick={() => setEditing(x)}
                  >
                    {t("edit")}
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">{t("readOnly")}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null && (
          <TeacherForm
            key={editing === "new" ? "new" : editing.id}
            teacher={editing === "new" ? null : editing}
            branches={branches}
            linkableUsers={linkableUsers}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

function TeacherForm({
  teacher,
  branches,
  linkableUsers,
  onDone,
}: {
  teacher: TeacherView | null;
  branches: BranchOption[];
  linkableUsers: LinkedUser[];
  onDone: () => void;
}) {
  const t = useTranslations("teachers");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const writable = branches.filter((b) => b.writable);
  const [homeBranchId, setHomeBranchId] = useState<string>(teacher?.homeBranchId ?? (writable.length === 1 ? writable[0].id : ""));
  const [employmentType, setEmploymentType] = useState<EmploymentType | "">(teacher?.employmentType ?? "");
  const [appUserId, setAppUserId] = useState<string>(teacher?.linkedUser?.id ?? NO_USER);
  const [isActive, setIsActive] = useState(teacher?.isActive ?? true);
  const [taught, setTaught] = useState<Set<string>>(new Set(teacher?.branchIds ?? []));
  const [error, setError] = useState<AppError | null>(null);

  // Home branch: one the user manages (or the current one). Branches: the user's own, of which
  // only those they manage can be changed; others of the teacher are kept and counted.
  const homeOptions = branches.filter((b) => b.writable || b.id === teacher?.homeBranchId);
  const branchOptions = branches.filter((b) => b.writable || taught.has(b.id));
  const otherCount = teacher ? teacher.otherBranchCount + teacher.branchIds.filter((id) => !branches.some((b) => b.id === id)).length : 0;
  const users = teacher?.linkedUser && !linkableUsers.some((u) => u.id === teacher.linkedUser!.id) ? [teacher.linkedUser, ...linkableUsers] : linkableUsers;

  // The teacher's own phone and email are read and edited by the owner, HR and branch managers of the teacher's branches.
  const showContact = teacher === null || teacher.contact !== null;
  const message = (code: string) => te(code as never);
  const fieldError = (field: string) => error?.fields?.[field];

  function toggle(id: string, on: boolean) {
    setTaught((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      fullName: String(form.get("fullName") ?? ""),
      displayName: String(form.get("displayName") ?? ""),
      homeBranchId,
      branchIds: [...new Set([homeBranchId, ...taught])].filter(Boolean),
      levels: splitLevels(String(form.get("levels") ?? "")),
      employmentType,
      appUserId: appUserId === NO_USER ? null : appUserId,
      // Contact (#177): sent only when the user may read it (a new profile, or contact is not null); absent keeps what is stored.
      ...(showContact ? { phone: String(form.get("phone") ?? ""), email: String(form.get("email") ?? "") } : {}),
    };
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = teacher ? await updateTeacherAction({ ...input, id: teacher.id, version: teacher.version, isActive }) : await createTeacherAction(input);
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
        <DialogTitle>{teacher ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
        <DialogDescription>{t("form.description")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {field("fullName", t("form.fullName"), <Input id={`${ids}-fullName`} name="fullName" required maxLength={120} autoComplete="off" defaultValue={teacher?.fullName} {...invalid("fullName")} />)}
        {field(
          "displayName",
          t("form.displayName"),
          <Input id={`${ids}-displayName`} name="displayName" maxLength={60} autoComplete="off" defaultValue={teacher?.displayName ?? ""} {...invalid("displayName")} />,
          t("form.displayNameHint"),
        )}
        {showContact &&
          field(
            "phone",
            t("form.phone"),
            <Input id={`${ids}-phone`} name="phone" type="tel" inputMode="tel" maxLength={20} autoComplete="off" defaultValue={teacher?.contact?.phone ?? ""} {...invalid("phone")} />,
            t("form.phoneHint"),
          )}
        {showContact &&
          field(
            "email",
            t("form.email"),
            <Input id={`${ids}-email`} name="email" type="email" inputMode="email" maxLength={254} autoComplete="off" defaultValue={teacher?.contact?.email ?? ""} {...invalid("email")} />,
            t("form.emailHint"),
          )}
        {field(
          "homeBranchId",
          t("form.homeBranch"),
          <Select
            value={homeBranchId}
            onValueChange={(v) => {
              setHomeBranchId(v);
              toggle(v, true);
            }}
          >
            <SelectTrigger id={`${ids}-homeBranchId`} aria-required="true" {...invalid("homeBranchId")}>
              <SelectValue placeholder={t("form.chooseBranch")} />
            </SelectTrigger>
            <SelectContent>
              {homeOptions.map((b) => (
                <SelectItem key={b.id} value={b.id} disabled={!b.writable}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>,
        )}
        <fieldset className="flex flex-col gap-2" aria-describedby={fieldError("branchIds") ? `${ids}-branchIds-error` : undefined}>
          <legend className="text-sm font-medium">{t("form.branches")}</legend>
          {branchOptions.map((b) => (
            <label key={b.id} className="flex min-h-touch items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5"
                aria-invalid={fieldError("branchIds") ? true : undefined}
                checked={taught.has(b.id) || b.id === homeBranchId}
                disabled={!b.writable || b.id === homeBranchId}
                onChange={(e) => toggle(b.id, e.currentTarget.checked)}
              />
              {b.name}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">{t("form.branchesHint")}</p>
          {otherCount > 0 && <p className="text-xs text-muted-foreground">{t("form.otherBranchesKept", { count: otherCount })}</p>}
          {fieldError("branchIds") && (
            <p className="text-xs text-destructive" id={`${ids}-branchIds-error`}>
              {message(fieldError("branchIds")!)}
            </p>
          )}
        </fieldset>
        {field(
          "levels",
          t("form.levels"),
          <Input id={`${ids}-levels`} name="levels" autoComplete="off" defaultValue={teacher?.levels.join(", ") ?? ""} {...invalid("levels")} />,
          t("form.levelsHint"),
        )}
        {field(
          "employmentType",
          t("form.employment"),
          <Select value={employmentType} onValueChange={(v) => setEmploymentType(v as EmploymentType)}>
            <SelectTrigger id={`${ids}-employmentType`} aria-required="true" {...invalid("employmentType")}>
              <SelectValue placeholder={t("form.chooseEmployment")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="full_time">{t("employment.full_time")}</SelectItem>
              <SelectItem value="part_time">{t("employment.part_time")}</SelectItem>
            </SelectContent>
          </Select>,
        )}
        {field(
          "appUserId",
          t("form.user"),
          <Select value={appUserId} onValueChange={setAppUserId}>
            <SelectTrigger id={`${ids}-appUserId`} {...invalid("appUserId")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_USER}>{t("noUser")}</SelectItem>
              {users.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {t("form.userOption", { name: u.fullName, email: u.email })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>,
          t("form.userHint"),
        )}
        {teacher &&
          field(
            "isActive",
            t("form.status"),
            <Select value={isActive ? "active" : "inactive"} onValueChange={(v) => setIsActive(v === "active")}>
              <SelectTrigger id={`${ids}-isActive`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t("status.active")}</SelectItem>
                <SelectItem value="inactive">{t("status.inactive")}</SelectItem>
              </SelectContent>
            </Select>,
            t("form.inactiveHint"),
          )}
        {error && !error.fields && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {message(error.code)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-touch md:min-h-0" onClick={onDone} disabled={pending}>
            {t("form.cancel")}
          </Button>
          <Button type="submit" className="min-h-touch md:min-h-0" disabled={pending}>
            {pending ? t("form.saving") : t("form.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
