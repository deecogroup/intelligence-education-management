"use client";

import { LogOutIcon, UserIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** TODO(#5): show the signed-in user's name and wire sign-out. */
export function UserMenu({ userName }: { userName?: string }) {
  const t = useTranslations("shell.userMenu");
  const initial = userName?.trim().split(/\s+/).at(-1)?.[0]?.toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("label")}
        className="inline-flex size-touch shrink-0 items-center justify-center rounded-full hover:bg-primary-foreground/15 focus-visible:ring-2 focus-visible:ring-primary-foreground focus-visible:outline-none"
      >
        <span className="flex size-8 items-center justify-center rounded-full bg-primary-foreground text-sm font-semibold text-primary">
          {initial ?? <UserIcon className="size-4" aria-hidden />}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{userName ?? t("label")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <UserIcon aria-hidden />
          {t("profile")}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive">
          <LogOutIcon aria-hidden />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
