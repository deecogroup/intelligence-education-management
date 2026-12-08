"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useTransition } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { childHref } from "@/features/portal-timetable/selection";
import { cn } from "@/lib/utils";

export type ChildOption = { id: string; name: string };

/**
 * Portal child switcher for parents with several children (issue #44 AC1); hidden when there is
 * only one. Choosing a child opens the same page with `?child=<id>` (childHref): the server checks
 * that id against the account's children on every request (unlinked = 404), so the browser holds
 * no trusted state. A visible label names the control; while the chosen child's page loads, the
 * trigger is disabled and dimmed.
 */
export function ChildSwitcher({
  items,
  value,
  label,
  className,
}: {
  items: ChildOption[];
  value?: string;
  /** The control's visible label; default "Đang xem lịch học của". */
  label?: string;
  className?: string;
}) {
  const t = useTranslations("portalHome");
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const id = useId();
  if (items.length < 2) return null;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label ?? t("switcherLabel")}</Label>
      <Select
        value={value ?? items[0].id}
        disabled={pending}
        onValueChange={(child) => startTransition(() => router.push(childHref(pathname, child)))}
      >
        <SelectTrigger
          id={id}
          aria-busy={pending || undefined}
          className="bg-background text-foreground md:h-touch disabled:opacity-60"
          data-testid="child-switcher"
          title={items.find((c) => c.id === (value ?? items[0].id))?.name}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
