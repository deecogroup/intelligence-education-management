"use client";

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
import type { RoomView } from "@/features/rooms/service";
import type { AppError, Result } from "@/lib/errors";
import { createRoomAction, deleteRoomAction, updateRoomAction } from "./actions";

type BranchOption = { id: string; name: string };

/** Row buttons: at least 44 x 44 px on phones (cards), compact in the desktop table. */
const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";

// Room list and form (issue #35). Desktop: a table; below the md breakpoint each room is a
// card. Edit and delete buttons exist only for rooms the server says the user may manage.
export function RoomsView({
  rooms,
  branches,
  addBranches,
  showBranch,
}: {
  rooms: RoomView[];
  branches: BranchOption[];
  /** Branches where the user may add a room (empty: no add button). */
  addBranches: BranchOption[];
  showBranch: boolean;
}) {
  const t = useTranslations("rooms");
  const [editing, setEditing] = useState<RoomView | "new" | null>(null);
  const [deleting, setDeleting] = useState<RoomView | null>(null);
  const order = new Map(branches.map((b, i) => [b.id, i]));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const sorted = [...rooms].sort((a, b) => (order.get(a.branchId) ?? 0) - (order.get(b.branchId) ?? 0) || a.name.localeCompare(b.name, "vi"));
  const addButton =
    addBranches.length > 0 ? (
      <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setEditing("new")}>
        {t("add")}
      </Button>
    ) : null;
  const status = (r: RoomView) => (
    <Badge variant={r.isActive ? "success" : "outline"}>{r.isActive ? t("status.active") : t("status.inactive")}</Badge>
  );
  const actions = (r: RoomView, className?: string) =>
    r.canEdit && (
      <div className={className}>
        <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("editLabel", { name: r.name })} onClick={() => setEditing(r)}>
          {t("edit")}
        </Button>
        <Button type="button" variant="ghost" size="sm" className={ROW_BUTTON} aria-label={t("deleteLabel", { name: r.name })} onClick={() => setDeleting(r)}>
          <span className="md:hidden">{t("deleteShort")}</span>
          <span className="hidden md:inline">{t("delete")}</span>
        </Button>
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      {addButton ? (
        sorted.length > 0 && <div className="flex justify-end">{addButton}</div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="rooms-read-only">
          {t("readOnly")}
        </p>
      )}
      {sorted.length === 0 ? (
        <EmptyState title={t("empty.title")} description={addButton ? t("empty.body") : undefined} action={addButton} />
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.name")}</TableHead>
                  {showBranch && <TableHead>{t("table.branch")}</TableHead>}
                  <TableHead className="text-right">{t("table.capacity")}</TableHead>
                  <TableHead>{t("table.equipment")}</TableHead>
                  <TableHead>{t("table.status")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("edit")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((r) => (
                  <TableRow key={r.id} data-room={r.name}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    {showBranch && <TableCell>{branchName.get(r.branchId) ?? "—"}</TableCell>}
                    <TableCell className="text-right tabular-nums">{t("capacityValue", { count: r.capacity })}</TableCell>
                    <TableCell>{r.equipmentNote ?? "—"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {status(r)}
                        {r.inUse && <Badge variant="secondary">{t("inUse")}</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">{actions(r, "flex justify-end gap-1")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("table.caption")}>
            {sorted.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-room-card={r.name}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{r.name}</span>
                  <div className="flex flex-wrap justify-end gap-1">
                    {status(r)}
                    {r.inUse && <Badge variant="secondary">{t("inUse")}</Badge>}
                  </div>
                </div>
                <span className="text-muted-foreground">
                  {[showBranch ? branchName.get(r.branchId) : null, t("capacityValue", { count: r.capacity })].filter(Boolean).join(" · ")}
                </span>
                {r.equipmentNote && <span>{r.equipmentNote}</span>}
                {actions(r, "flex gap-2 pt-1")}
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null && (
          <RoomForm
            key={editing === "new" ? "new" : editing.id}
            room={editing === "new" ? null : editing}
            addBranches={addBranches}
            branchName={editing === "new" ? undefined : branchName.get(editing.branchId)}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        {deleting !== null && <DeleteRoom key={deleting.id} room={deleting} onDone={() => setDeleting(null)} />}
      </Dialog>
    </div>
  );
}

function useErrorText() {
  const t = useTranslations("rooms");
  const te = useTranslations("errors");
  return (field: string, code: string) => {
    // Field-specific wording for the generic validation code (copy guidelines: errors).
    if (code === "validation.invalid" && field === "name") return t("form.nameError");
    if (code === "validation.invalid" && field === "capacity") return t("form.capacityError");
    return te(code as never);
  };
}

function RoomForm({
  room,
  addBranches,
  branchName,
  onDone,
}: {
  room: RoomView | null;
  addBranches: BranchOption[];
  branchName?: string;
  onDone: () => void;
}) {
  const t = useTranslations("rooms");
  const errorText = useErrorText();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [branchId, setBranchId] = useState(addBranches[0]?.id ?? "");
  const [active, setActive] = useState<"active" | "inactive">(room?.isActive === false ? "inactive" : "active");
  const [error, setError] = useState<AppError | null>(null);
  const fieldError = (field: string) => error?.fields?.[field];
  // Fields this form shows; an error on any other field (or none) goes to the general box.
  const shown = new Set(["name", "capacity", "equipmentNote", ...(room ? ["isActive"] : addBranches.length > 1 ? ["branchId"] : [])]);
  const generalError = error && (!error.fields || Object.keys(error.fields).some((f) => !shown.has(f)));

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      name: String(form.get("name") ?? ""),
      capacity: String(form.get("capacity") ?? ""),
      equipmentNote: String(form.get("equipmentNote") ?? ""),
    };
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = room
          ? await updateRoomAction({ ...input, id: room.id, version: room.version, isActive: active === "active" })
          : await createRoomAction({ ...input, branchId });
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
          {errorText(name, fieldError(name)!)}
        </p>
      )}
    </div>
  );
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{room ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
        <DialogDescription className="sr-only">{t("intro")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {room
          ? branchName && <p className="text-sm text-muted-foreground">{t("form.branchValue", { name: branchName })}</p>
          : addBranches.length > 1 &&
            field(
              "branchId",
              t("form.branch"),
              <Select value={branchId} onValueChange={setBranchId}>
                <SelectTrigger id={`${ids}-branchId`} {...invalid("branchId")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {addBranches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>,
            )}
        {field(
          "name",
          t("form.name"),
          <Input id={`${ids}-name`} name="name" required maxLength={60} defaultValue={room?.name} {...invalid("name")} />,
          t("form.nameHint"),
        )}
        {field(
          "capacity",
          t("form.capacity"),
          <Input
            id={`${ids}-capacity`}
            name="capacity"
            type="number"
            inputMode="numeric"
            min={1}
            max={500}
            step={1}
            required
            defaultValue={room?.capacity}
            {...invalid("capacity")}
          />,
          t("form.capacityHint"),
        )}
        {field(
          "equipmentNote",
          t("form.equipment"),
          <Input id={`${ids}-equipmentNote`} name="equipmentNote" maxLength={200} defaultValue={room?.equipmentNote ?? ""} {...invalid("equipmentNote")} />,
          t("form.equipmentHint"),
        )}
        {room &&
          field(
            "isActive",
            t("form.status"),
            <Select value={active} onValueChange={(v) => setActive(v as "active" | "inactive")}>
              <SelectTrigger id={`${ids}-isActive`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t("status.active")}</SelectItem>
                <SelectItem value="inactive">{t("status.inactive")}</SelectItem>
              </SelectContent>
            </Select>,
            t("form.statusHint"),
          )}
        {room?.inUse && <p className="text-sm text-muted-foreground">{t("form.inUseHint")}</p>}
        {error && generalError && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorText("form", error.code)}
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

function DeleteRoom({ room, onDone }: { room: RoomView; onDone: () => void }) {
  const t = useTranslations("rooms");
  const errorText = useErrorText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = await deleteRoomAction({ id: room.id, version: room.version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("deleteDialog.done"));
      onDone();
      router.refresh();
    });
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{room.inUse ? t("deleteDialog.inUseTitle", { name: room.name }) : t("deleteDialog.title", { name: room.name })}</DialogTitle>
        <DialogDescription>{room.inUse ? t("deleteDialog.inUseBody") : t("deleteDialog.body")}</DialogDescription>
      </DialogHeader>
      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {errorText("form", error.code)}
        </p>
      )}
      <DialogFooter>
        {room.inUse ? (
          // Used by a class: nothing to confirm (the server refuses it too, with rooms.in_use).
          <Button type="button" variant="outline" onClick={onDone}>
            {t("deleteDialog.close")}
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
              {t("deleteDialog.cancel")}
            </Button>
            <Button type="button" variant="destructive" onClick={confirm} disabled={pending}>
              {pending ? t("deleteDialog.deleting") : t("deleteDialog.confirm")}
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}
