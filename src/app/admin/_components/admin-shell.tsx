import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Header and column of the support host. `account` shows the support code and the sign-out form. */
export async function AdminShell({
  children,
  account,
}: {
  children: ReactNode;
  account?: { supportCode: string; signOut: () => Promise<void> };
}) {
  const t = await getTranslations("supportAdmin");
  return (
    <>
      <header className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <strong>{t("title")}</strong>
        {account && (
          <form action={account.signOut} className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground" data-testid="support-code">
              {account.supportCode}
            </span>
            <Button type="submit" variant="outline" size="sm" className="min-h-touch">
              {t("signOut")}
            </Button>
          </form>
        )}
      </header>
      <main id="main" className={cn("mx-auto flex w-full flex-col gap-4 px-4 pt-4 pb-16 md:px-6 md:pt-6", account ? "max-w-[62rem]" : "max-w-md")}>
        {children}
      </main>
    </>
  );
}
