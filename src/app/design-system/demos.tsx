"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TimeInput } from "@/components/ui/time-input";
import { toast } from "@/components/ui/toaster";

export function FormDemo() {
  const t = useTranslations("designSystem.sample");
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <Label htmlFor="ds-name">{t("fullName")}</Label>
        <Input id="ds-name" placeholder={t("fullNamePlaceholder")} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="ds-course">{t("course")}</Label>
        <Select>
          <SelectTrigger id="ds-course">
            <SelectValue placeholder={t("coursePlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">{t("courseA")}</SelectItem>
            <SelectItem value="b">{t("courseB")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

export function DateTimeDemo() {
  const t = useTranslations("designSystem.sample");
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <Label htmlFor="ds-date">{t("dateLabel")}</Label>
        <DateInput id="ds-date" name="date" defaultValue="2026-09-05" data-testid="ds-date" />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="ds-time">{t("timeLabel")}</Label>
        <TimeInput id="ds-time" name="time" defaultValue="18:30" data-testid="ds-time" />
      </div>
    </div>
  );
}

export function DialogDemo() {
  const t = useTranslations("designSystem.sample");
  const tu = useTranslations("ui");
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">{t("dialogTrigger")}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{tu("cancel")}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button>{tu("save")}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ToastDemo() {
  const t = useTranslations("designSystem.sample");
  return (
    <Button variant="secondary" onClick={() => toast.success(t("toastMessage"))}>
      {t("toastTrigger")}
    </Button>
  );
}

export function RetryButton() {
  const tu = useTranslations("ui");
  return <Button variant="outline">{tu("retry")}</Button>;
}
