"use client";

import { EllipsisVerticalIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { StaffRole } from "@/db/schema";
import { branchesStillOnProfile, roleHoldsAllBranches, USER_ROLES } from "@/features/users/form";
import type { UserItem, UsersScreen } from "@/features/users/service";
import { formatDateTime } from "@/lib/format/date";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { createUserAction, deactivateUserAction, reactivateUserAction, resendInvitationAction, updateUserAction } from "./actions";

type Dialogs =
  | { kind: "add" }
  | { kind: "edit"; user: UserItem }
  | { kind: "deactivate"; user: UserItem }
  | { kind: "reactivate"; user: UserItem }
  | null;

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";

const STATUS_VARIANT = { invited: "warning", active: "success", disabled: "secondary" } as const;

async function call<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn();
  } catch {
    return { ok: false, error: { code: "internal" } };
  }
}

/** Settings → Users: the list, and the dialogs to add, edit, deactivate and reactivate (owner only). */
export function UsersView({ screen, timeZone, validity }: { screen: UsersScreen; timeZone: string; validity: string }) {
  const t = useTranslations("users");
  const tr = useTranslations("shell.roles");
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [pending, startTransition] = useTransition();
  const te = useTranslations("errors");
  const errorText = (e: AppError) => te((Object.values(e.fields ?? {})[0] ?? e.code) as never);
  const branchName = new Map(screen.branches.map((b) => [b.id, b]));

  const branchesOf = (u: UserItem): string => {
    if (u.role === "owner") return t("allBranches");
    if (u.branchIds.length === 0) return t("noBranches");
    return u.branchIds
      .map((id) => branchName.get(id))
      .filter((b): b is NonNullable<typeof b> => Boolean(b))
      .map((b) => (b.active ? b.name : t("branchClosed", { name: b.name })))
      .join(", ");
  };
  const lastLogin = (u: UserItem) => (u.lastLoginAt ? formatDateTime(new Date(u.lastLoginAt), timeZone) : t("neverSignedIn"));

  function resend(u: UserItem) {
    startTransition(async () => {
      const result = await call(() => resendInvitationAction({ id: u.id, version: u.version }));
      if (!result.ok) {
        toast.error(errorText(result.error));
        return;
      }
      toast.success(t("toast.resent"));
      router.refresh();
    });
  }

  const Actions = ({ u }: { u: UserItem }) => (
    <div className="flex flex-wrap gap-2">
      {u.status !== "disabled" && (
        <Button type="button" variant="outline" size="sm" data-testid="user-edit" aria-label={`${t("actions.edit")}: ${u.fullName}`} onClick={() => setDialog({ kind: "edit", user: u })}>
          {t("actions.edit")}
        </Button>
      )}
      {u.status === "invited" && (
        <Button type="button" variant="outline" size="sm" data-testid="user-resend" aria-label={`${t("actions.resend")}: ${u.fullName}`} disabled={pending} onClick={() => resend(u)}>
          {t("actions.resend")}
        </Button>
      )}
      {u.status !== "disabled" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="user-deactivate"
          aria-label={`${t("actions.deactivate")}: ${u.fullName}`}
          disabled={u.isLastActiveOwner}
          title={u.isLastActiveOwner ? t("lastOwnerHint") : undefined}
          onClick={() => setDialog({ kind: "deactivate", user: u })}
        >
          {t("actions.deactivate")}
        </Button>
      )}
      {u.status === "disabled" && (
        <Button type="button" variant="outline" size="sm" data-testid="user-reactivate" aria-label={`${t("actions.reactivate")}: ${u.fullName}`} onClick={() => setDialog({ kind: "reactivate", user: u })}>
          {t("actions.reactivate")}
        </Button>
      )}
    </div>
  );

  /** The table view (1280 px): one row-action menu with the same actions and visibility rules. */
  const actionsMenu = (u: UserItem) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="icon" data-testid="user-actions" aria-label={`${t("actions.menu")}: ${u.fullName}`}>
          <EllipsisVerticalIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {u.status !== "disabled" && (
          <DropdownMenuItem data-testid="user-edit" onSelect={() => setDialog({ kind: "edit", user: u })}>
            {t("actions.edit")}
          </DropdownMenuItem>
        )}
        {u.status === "invited" && (
          <DropdownMenuItem data-testid="user-resend" disabled={pending} onSelect={() => resend(u)}>
            {t("actions.resend")}
          </DropdownMenuItem>
        )}
        {u.status !== "disabled" && (
          <DropdownMenuItem
            data-testid="user-deactivate"
            disabled={u.isLastActiveOwner}
            title={u.isLastActiveOwner ? t("lastOwnerHint") : undefined}
            onSelect={() => setDialog({ kind: "deactivate", user: u })}
          >
            {t("actions.deactivate")}
          </DropdownMenuItem>
        )}
        {u.status === "disabled" && (
          <DropdownMenuItem data-testid="user-reactivate" onSelect={() => setDialog({ kind: "reactivate", user: u })}>
            {t("actions.reactivate")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const statusBadge = (u: UserItem) => (
    <Badge variant={STATUS_VARIANT[u.status]} data-testid="user-status" data-status={u.status}>
      {t(`status.${u.status}`)}
    </Badge>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button size="lg" className="max-md:w-full md:h-10 md:px-4 md:text-sm" data-testid="user-add" onClick={() => setDialog({ kind: "add" })}>
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      </div>

      <div className="hidden lg:block" data-testid="users-table">
        <Table aria-label={t("listLabel")}>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-normal">{t("columns.name")}</TableHead>
              <TableHead className="whitespace-normal">{t("columns.email")}</TableHead>
              <TableHead className="whitespace-normal">{t("columns.role")}</TableHead>
              <TableHead className="whitespace-normal">{t("columns.branches")}</TableHead>
              <TableHead className="whitespace-normal">{t("columns.status")}</TableHead>
              <TableHead className="whitespace-normal">{t("columns.lastLogin")}</TableHead>
              <TableHead className="whitespace-nowrap">{t("columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {screen.users.map((u) => (
              <TableRow key={u.id} data-testid="user-row" data-email={u.email}>
                <TableCell className="align-top whitespace-normal">
                  <span className="font-medium">{u.fullName}</span>
                  {u.isSelf && <span className="block text-xs text-muted-foreground">{t("currentUser")}</span>}
                </TableCell>
                <TableCell className="align-top whitespace-nowrap">{u.email}</TableCell>
                <TableCell className="align-top whitespace-normal">{tr(u.role)}</TableCell>
                <TableCell className="align-top whitespace-normal">{branchesOf(u)}</TableCell>
                <TableCell className="align-top">{statusBadge(u)}</TableCell>
                <TableCell className="align-top tabular-nums">{lastLogin(u)}</TableCell>
                <TableCell className="align-top whitespace-nowrap">
                  {actionsMenu(u)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col gap-3 lg:hidden" data-testid="users-cards" aria-label={t("listLabel")}>
        {screen.users.map((u) => (
          <li key={u.id} className="flex flex-col gap-2 rounded-lg border p-3" data-testid="user-card" data-email={u.email}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium break-words">{u.fullName}</p>
                <p className="text-sm text-muted-foreground break-all">{u.email}</p>
                {u.isSelf && <p className="text-xs text-muted-foreground">{t("currentUser")}</p>}
              </div>
              {statusBadge(u)}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t("columns.role")}</dt>
              <dd>{tr(u.role)}</dd>
              <dt className="text-muted-foreground">{t("columns.branches")}</dt>
              <dd className="break-words">{branchesOf(u)}</dd>
              <dt className="text-muted-foreground">{t("columns.lastLogin")}</dt>
              <dd className="tabular-nums">{lastLogin(u)}</dd>
            </dl>
            <Actions u={u} />
          </li>
        ))}
      </ul>

      {(dialog?.kind === "add" || dialog?.kind === "edit") && (
        <UserFormDialog
          key={dialog.kind === "edit" ? dialog.user.id : "add"}
          screen={screen}
          user={dialog.kind === "edit" ? dialog.user : null}
          validity={validity}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === "deactivate" || dialog?.kind === "reactivate") && (
        <ConfirmDialog key={dialog.kind + dialog.user.id} kind={dialog.kind} user={dialog.user} validity={validity} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

/** Add (user = null) or edit one login. */
function UserFormDialog({ screen, user, validity, onClose }: { screen: UsersScreen; user: UserItem | null; validity: string; onClose: () => void }) {
  const t = useTranslations("users");
  const tr = useTranslations("shell.roles");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [fullName, setFullName] = useState(user?.fullName ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [role, setRole] = useState<StaffRole>(user?.role ?? "branch_manager");
  const [branchIds, setBranchIds] = useState<string[]>(user?.branchIds ?? []);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const allBranches = roleHoldsAllBranches(role);
  // A closed branch is offered only to a login that still holds it.
  const choices = screen.branches.filter((b) => b.active || user?.branchIds.includes(b.id));
  const profile = user?.teacherProfile ?? null;
  const droppedFromProfile = profile ? branchesStillOnProfile(branchIds, profile.branchIds, user?.branchIds ?? []) : [];
  const droppedNames = droppedFromProfile.map((id) => screen.branches.find((b) => b.id === id)?.name).filter((n): n is string => Boolean(n));
  const emailChangeNote = user?.status === "invited" && email.trim().toLowerCase() !== user.email;

  const clear = (key: string) => setFieldErrors((prev) => (key in prev ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)) : prev));
  const fieldError = (key: string) =>
    fieldErrors[key] && (
      <p id={`${ids}-${key}-error`} className="text-xs text-destructive" data-testid={`user-${key}-error`}>
        {te(fieldErrors[key] as never)}
      </p>
    );
  const describedBy = (key: string) => (fieldErrors[key] ? `${ids}-${key}-error` : undefined);

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const body = { fullName, email, role, branchIds: allBranches ? [] : branchIds };
    startTransition(async () => {
      const result = await call(() => (user ? updateUserAction({ ...body, id: user.id, version: user.version }) : createUserAction(body)));
      if (!result.ok) {
        setFieldErrors(result.error.fields ?? {});
        return setError(result.error);
      }
      toast.success(user ? t("toast.saved") : t("toast.added"));
      onClose();
      router.refresh();
    });
  }

  const summary = error && !Object.keys(error.fields ?? {}).length ? te(error.code as never) : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl grid-cols-[minmax(0,1fr)]" data-testid="user-dialog">
        <DialogHeader>
          <DialogTitle>{user ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
          <DialogDescription>{user ? t("form.editIntro") : t("form.addIntro", { validity })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
          {summary && (
            <p role="alert" data-testid="user-error" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {summary}
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-name`}>{t("form.fullName")}</Label>
            <Input
              id={`${ids}-name`}
              data-testid="user-fullName"
              autoComplete="off"
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                clear("fullName");
              }}
              aria-invalid={fieldErrors.fullName ? true : undefined}
              aria-describedby={describedBy("fullName")}
            />
            {fieldError("fullName")}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-email`}>{t("form.email")}</Label>
            <Input
              id={`${ids}-email`}
              data-testid="user-email"
              type="email"
              inputMode="email"
              autoComplete="off"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clear("email");
              }}
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={describedBy("email")}
            />
            {fieldError("email")}
            {emailChangeNote && <p className="text-xs text-muted-foreground">{t("form.emailChangeNote")}</p>}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-role`}>{t("form.role")}</Label>
            <select
              id={`${ids}-role`}
              data-testid="user-role"
              className={nativeSelect}
              value={role}
              onChange={(e) => {
                setRole(e.target.value as StaffRole);
                clear("role");
                clear("branchIds");
              }}
              aria-invalid={fieldErrors.role ? true : undefined}
              aria-describedby={describedBy("role")}
              disabled={user?.isLastActiveOwner || Boolean(profile)}
            >
              {USER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {tr(r)}
                </option>
              ))}
            </select>
            {fieldError("role")}
            {user?.isLastActiveOwner && <p className="text-xs text-muted-foreground">{t("lastOwnerHint")}</p>}
            {profile && (
              <p className="text-xs text-muted-foreground" data-testid="user-teacher-note">
                {t("form.teacherLinkedNote")}
              </p>
            )}
          </div>
          {allBranches ? (
            <p className="text-sm" data-testid="user-all-branches">
              {t("form.ownerBranches")}
            </p>
          ) : (
            <fieldset className="flex flex-col gap-1" aria-describedby={[describedBy("branchIds"), profile ? `${ids}-profile-warning` : undefined].filter(Boolean).join(" ") || undefined}>
              <legend className="mb-1 text-sm font-medium">{t("form.branches")}</legend>
              <p className="text-xs text-muted-foreground">{t("form.branchesHelp")}</p>
              {choices.map((b) => (
                <label key={b.id} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                  <input
                    type="checkbox"
                    className="size-5 accent-primary md:size-4"
                    data-testid="user-branch"
                    checked={branchIds.includes(b.id)}
                    onChange={(e) => {
                      setBranchIds((all) => (e.target.checked ? [...all, b.id] : all.filter((x) => x !== b.id)));
                      clear("branchIds");
                    }}
                  />
                  {b.active ? b.name : t("branchClosed", { name: b.name })}
                </label>
              ))}
              {fieldError("branchIds")}
              {profile && (
                <div id={`${ids}-profile-warning`} role="status" aria-live="polite">
                  {droppedNames.length > 0 && (
                    <p className="rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm" data-testid="user-teacher-branch-warning">
                      {t("form.teacherBranchRemovedWarning", { branches: droppedNames.join(", ") })}
                    </p>
                  )}
                </div>
              )}
            </fieldset>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
              {t("form.cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="user-save" disabled={pending} aria-busy={pending || undefined}>
              {pending ? t("form.saving") : user ? t("form.save") : t("form.saveAdd")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Deactivate (sessions end) or reactivate (a new invitation) after a confirmation. */
function ConfirmDialog({ kind, user, validity, onClose }: { kind: "deactivate" | "reactivate"; user: UserItem; validity: string; onClose: () => void }) {
  const t = useTranslations("users");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      const ref = { id: user.id, version: user.version };
      if (kind === "deactivate") {
        const result = await call(() => deactivateUserAction(ref));
        if (!result.ok) return setError(result.error);
        toast.success(t("toast.deactivated", { count: result.data.devicesSignedOut }));
      } else {
        const result = await call(() => reactivateUserAction(ref));
        if (!result.ok) return setError(result.error);
        toast.success(t("toast.reactivated"));
      }
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="user-confirm">
        <DialogHeader>
          <DialogTitle>{t(`confirm.${kind}Title`)}</DialogTitle>
          <DialogDescription>{kind === "deactivate" ? t("confirm.deactivateBody") : t("confirm.reactivateBody", { validity })}</DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium break-words">{user.fullName}</p>
        {error && (
          <p role="alert" data-testid="user-error" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {te(error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button
            type="button"
            variant={kind === "deactivate" ? "destructive" : "default"}
            size="lg"
            className="md:h-10 md:px-4 md:text-sm"
            data-testid="user-confirm-yes"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={confirm}
          >
            {t(`confirm.${kind}Confirm`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
