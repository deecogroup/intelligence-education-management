"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { selectBranch } from "@/lib/permissions/actions";
import { ALL_BRANCHES } from "@/lib/permissions/branch-constants";

export type BranchOption = { id: string; name: string };

/**
 * Branch switcher for staff with two or more branches (issue #6): "Tất cả chi nhánh" plus
 * each allowed branch. The staff layout renders it only for such users; with one branch
 * there is no switcher. The choice is stored by the selectBranch Server Action, which
 * checks it against the user's branches on the server, then the page is refreshed.
 */
export function BranchSwitcher({ branches, value }: { branches: BranchOption[]; value: string }) {
  const t = useTranslations("shell.branch");
  const router = useRouter();
  const [current, setCurrent] = useState(value);
  const [pending, startTransition] = useTransition();

  function change(next: string) {
    const previous = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await selectBranch(next);
      if (!result.ok) {
        setCurrent(previous);
        toast.error(t("changeFailed"));
        return;
      }
      router.refresh();
    });
  }

  return (
    <Select value={current} onValueChange={change} disabled={pending}>
      <SelectTrigger aria-label={t("label")} className="bg-background text-foreground" data-testid="branch-switcher-trigger">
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
