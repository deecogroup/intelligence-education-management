"use client";

import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type BranchOption = { id: string; name: string };

export const ALL_BRANCHES = "all";

/**
 * Branch switcher slot. Shows "All branches" plus the branches the user may see.
 * TODO(#6): load the user's allowed branches and keep the choice in the session.
 */
export function BranchSwitcher({
  branches = [],
  value,
  onValueChange,
}: {
  branches?: BranchOption[];
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  const t = useTranslations("shell.branch");
  return (
    <Select defaultValue={value ?? ALL_BRANCHES} onValueChange={onValueChange}>
      <SelectTrigger aria-label={t("label")} className="bg-background text-foreground">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_BRANCHES}>{t("all")}</SelectItem>
        {branches.map((b) => (
          <SelectItem key={b.id} value={b.id}>
            {b.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
