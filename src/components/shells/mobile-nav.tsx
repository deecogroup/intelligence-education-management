"use client";

import { MenuIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SideNav } from "./nav";

/** Staff navigation collapsed into a menu on phones and tablets. */
export function MobileNav({ branchSwitcher, hiddenSegments }: { branchSwitcher?: ReactNode; hiddenSegments?: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const t = useTranslations("shell");
  const tu = useTranslations("ui");
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={tu("openMenu")}
        className="inline-flex size-touch shrink-0 items-center justify-center rounded-md hover:bg-primary-foreground/15 focus-visible:ring-2 focus-visible:ring-primary-foreground focus-visible:outline-none lg:hidden"
      >
        <MenuIcon className="size-6" aria-hidden />
      </SheetTrigger>
      <SheetContent side="left" className="p-3 pt-14">
        <SheetTitle className="sr-only">{t("mainNav")}</SheetTitle>
        <SheetDescription>{t("mainNav")}</SheetDescription>
        {branchSwitcher}
        <SideNav onNavigate={() => setOpen(false)} hiddenSegments={hiddenSegments} />
      </SheetContent>
    </Sheet>
  );
}
