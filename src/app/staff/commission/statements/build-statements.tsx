"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import type { AppError, Result } from "@/lib/errors";
import { buildStatementsAction } from "./actions";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

// "Tạo bảng hoa hồng" (issue #153): confirm, then build or rebuild the month's drafts of one branch.
// The server checks the role, the branch, the month and the "earlier draft" and "skipped month"
// rules again (the skipped month comes back in error.meta as { month, year }).
export function BuildStatements({ month, monthText, branches, defaultBranchId }: { month: string; monthText: string; branches: { id: string; name: string }[]; defaultBranchId: string | null }) {
  const t = useTranslations("commissionStatements");
  const te = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [branchId, setBranchId] = useState(defaultBranchId && branches.some((b) => b.id === defaultBranchId) ? defaultBranchId : branches[0]?.id ?? "");
  const [error, setError] = useState<AppError | null>(null);
  const [busy, startTransition] = useTransition();
  const branch = branches.find((b) => b.id === branchId);

  function run() {
    setError(null);
    startTransition(async () => {
      let result: Result<{ statements: { created: boolean; addedLineCount: number }[] }>;
      try {
        result = await buildStatementsAction({ month, branchId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const list = result.data.statements;
      const created = list.filter((s) => s.created).length;
      const added = list.reduce((n, s) => n + s.addedLineCount, 0);
      if (list.length === 0) toast.info(t("build.nothing"));
      else toast.success(t("build.done", { created, rebuilt: list.length - created, added }));
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" data-testid="build-statements">
          {t("build.button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="build-dialog">
        <DialogHeader>
          <DialogTitle>{t("build.title", { month: monthText })}</DialogTitle>
          <DialogDescription>{t("build.intro", { branch: branch?.name ?? "", month: monthText })}</DialogDescription>
        </DialogHeader>
        {branches.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="build-branch">{t("build.branch")}</Label>
            <select id="build-branch" className={nativeSelect} value={branchId} onChange={(e) => setBranchId(e.target.value)} data-testid="build-branch">
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="build-error">
            {te(error.code as never, (error.meta ?? {}) as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
            {t("build.cancel")}
          </Button>
          <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy || !branchId} onClick={run} data-testid="build-confirm">
            {busy ? t("build.working") : t("build.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
