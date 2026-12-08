"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type ChildOption = { id: string; name: string };

/**
 * Portal child switcher for parents with several children (issue #44 AC1); hidden when there is
 * only one. Choosing a child opens the same page with `?child=<id>`: the server checks that id
 * against the account's children on every request (unlinked = 404), so the browser holds no
 * trusted state.
 */
export function ChildSwitcher({
  items,
  value,
  param = "child",
  className,
}: {
  items: ChildOption[];
  value?: string;
  /** Query parameter that carries the selected child. */
  param?: string;
  className?: string;
}) {
  const t = useTranslations("portalHome");
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  if (items.length < 2) return null;
  return (
    <Select
      value={value ?? items[0].id}
      onValueChange={(id) =>
        startTransition(() => router.push(`${pathname}?${new URLSearchParams({ [param]: id }).toString()}`))
      }
    >
      <SelectTrigger
        aria-label={t("switcher")}
        aria-busy={pending || undefined}
        className={cn("bg-background text-foreground", className)}
        data-testid="child-switcher"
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
  );
}
