"use client";

import { LogOutIcon, UserIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { signOut } from "@/lib/auth/actions";
import { userInitial } from "./user-initial";

/** Header user menu: the signed-in user's name and role, profile, sign-out. */
export function UserMenu({
  userName,
  roleLabel,
  onSignOut = signOut,
  showProfile = true,
}: {
  userName?: string;
  roleLabel?: string;
  /** Server Action that ends the session: staff sign-out unless given (portal: portalSignOut). */
  onSignOut?: () => Promise<void>;
  /** The profile item; hidden in the portal until a portal profile exists. */
  showProfile?: boolean;
}) {
  const t = useTranslations("shell.userMenu");
  const [signingOut, startSignOut] = useTransition();
  const initial = userInitial(userName);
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
        <DropdownMenuLabel data-testid="user-menu-label" className="flex flex-col gap-0.5">
          <span>{userName ?? t("label")}</span>
          {roleLabel && <span className="text-xs font-normal text-muted-foreground">{roleLabel}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {showProfile && (
          <DropdownMenuItem>
            <UserIcon aria-hidden />
            {t("profile")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          disabled={signingOut}
          onSelect={() => startSignOut(() => onSignOut())}
        >
          <LogOutIcon aria-hidden />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
