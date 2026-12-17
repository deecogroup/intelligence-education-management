"use client";

import { DownloadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { DataExportRow } from "@/features/data-export/service";
import { formatDateTime } from "@/lib/format/date";
import type { AppError, Result } from "@/lib/errors";
import { requestDataExportAction } from "./actions";

const STATUS_VARIANT = { queued: "warning", running: "warning", ready: "success", failed: "destructive", expired: "secondary" } as const;
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

/** `1,5 MB`, `320 KB`. */
function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${number.format(bytes / (1024 * 1024))} MB`;
  return `${number.format(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

async function call<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn();
  } catch {
    return { ok: false, error: { code: "internal" } };
  }
}

/** Settings → Data export: what the export holds, the request button and the list of past exports (owner only). */
export function DataExportView({ exports, timeZone, hours }: { exports: DataExportRow[]; timeZone: string; hours: number }) {
  const t = useTranslations("dataExport");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const inProgress = exports.some((e) => e.status === "queued" || e.status === "running");
  const errorText = (e: AppError) => te(e.code as never);

  function request() {
    startTransition(async () => {
      const result = await call(() => requestDataExportAction());
      if (!result.ok) {
        toast.error(errorText(result.error));
        // Another export is already running: show it.
        router.refresh();
        return;
      }
      toast.success(t("toast.requested"));
      router.refresh();
    });
  }

  const when = (iso: string) => formatDateTime(new Date(iso), timeZone);
  const statusBadge = (e: DataExportRow) => (
    <Badge variant={STATUS_VARIANT[e.status]} data-testid="data-export-status" data-status={e.status}>
      {t(`status.${e.status}`)}
    </Badge>
  );
  const detail = (e: DataExportRow) =>
    e.status === "failed" && e.errorCode ? t(`error.${e.errorCode}`) : e.tableCount !== null && e.fileCount !== null ? t("list.details", { tables: e.tableCount, files: e.fileCount }) : null;
  const download = (e: DataExportRow) =>
    e.downloadable ? (
      <Button asChild variant="outline" size="sm" data-testid="data-export-download">
        <a href={`/api/data-exports/${e.id}/download`} aria-label={t("list.downloadLabel", { time: when(e.createdAt) })}>
          <DownloadIcon aria-hidden />
          {t("list.download")}
        </a>
      </Button>
    ) : (
      <span className="text-muted-foreground">{t("list.notAvailable")}</span>
    );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3 rounded-lg border p-4" aria-labelledby="data-export-contents">
        <h2 id="data-export-contents" className="text-base font-semibold">
          {t("contents.title")}
        </h2>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>{t("contents.tables")}</li>
          <li>{t("contents.files")}</li>
          <li>{t("contents.manifest")}</li>
          <li>{t("contents.excluded")}</li>
        </ul>
        <p className="text-sm">{t("contents.validity", { hours })}</p>
        <p className="text-sm text-muted-foreground">{t("contents.privacy")}</p>
        <div className="flex flex-col gap-2">
          <Button size="lg" className="max-md:w-full md:h-10 md:w-fit md:px-4 md:text-sm" data-testid="data-export-request" disabled={pending || inProgress} onClick={request}>
            {pending ? t("request.pending") : t("request.button")}
          </Button>
          {inProgress && (
            <p role="status" className="text-sm text-muted-foreground" data-testid="data-export-in-progress">
              {t("request.inProgress")}
            </p>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="data-export-list">
        <h2 id="data-export-list" className="text-base font-semibold">
          {t("list.title")}
        </h2>
        {exports.length === 0 ? (
          <EmptyState title={t("list.empty.title")} description={t("list.empty.description")} />
        ) : (
          <>
            <div className="hidden lg:block" data-testid="data-export-table">
              <Table aria-label={t("list.title")}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-normal">{t("list.columns.requestedAt")}</TableHead>
                    <TableHead className="whitespace-normal">{t("list.columns.status")}</TableHead>
                    <TableHead className="whitespace-normal">{t("list.columns.size")}</TableHead>
                    <TableHead className="whitespace-normal">{t("list.columns.expiresAt")}</TableHead>
                    <TableHead className="whitespace-nowrap">{t("list.columns.download")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {exports.map((e) => (
                    <TableRow key={e.id} data-testid="data-export-row" data-status={e.status}>
                      <TableCell className="align-top tabular-nums">{when(e.createdAt)}</TableCell>
                      <TableCell className="align-top whitespace-normal">
                        {statusBadge(e)}
                        {detail(e) && <span className="mt-1 block text-xs text-muted-foreground">{detail(e)}</span>}
                      </TableCell>
                      <TableCell className="align-top tabular-nums">{e.byteSize !== null ? formatSize(e.byteSize) : t("list.notAvailable")}</TableCell>
                      <TableCell className="align-top tabular-nums">{e.expiresAt ? when(e.expiresAt) : t("list.notAvailable")}</TableCell>
                      <TableCell className="align-top whitespace-nowrap">{download(e)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ul className="flex flex-col gap-3 lg:hidden" data-testid="data-export-cards" aria-label={t("list.title")}>
              {exports.map((e) => (
                <li key={e.id} className="flex flex-col gap-2 rounded-lg border p-3" data-testid="data-export-card" data-status={e.status}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium tabular-nums">{when(e.createdAt)}</p>
                    {statusBadge(e)}
                  </div>
                  {detail(e) && <p className="text-sm text-muted-foreground">{detail(e)}</p>}
                  {e.byteSize !== null && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">{t("list.columns.size")}</dt>
                      <dd className="tabular-nums">{formatSize(e.byteSize)}</dd>
                      {e.expiresAt && (
                        <>
                          <dt className="text-muted-foreground">{t("list.columns.expiresAt")}</dt>
                          <dd className="tabular-nums">{when(e.expiresAt)}</dd>
                        </>
                      )}
                    </dl>
                  )}
                  {e.downloadable && <div>{download(e)}</div>}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
