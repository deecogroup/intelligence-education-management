"use client";

import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type ChildOption = { id: string; name: string };

/**
 * Portal child switcher for parents with several children. Hidden when there is
 * only one. TODO: load the parent's children once portal sign-in exists.
 */
export function ChildSwitcher({ items, value }: { items: ChildOption[]; value?: string }) {
  const t = useTranslations("shell.portal.child");
  if (items.length < 2) return null;
  return (
    <Select defaultValue={value ?? items[0].id}>
      <SelectTrigger aria-label={t("label")} className="w-40 bg-background text-foreground">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {items.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {c.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
