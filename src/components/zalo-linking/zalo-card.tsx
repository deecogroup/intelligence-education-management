"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ParentZalo, type ParentZaloProps } from "./parent-zalo";

export type ZaloCardParent = Pick<ParentZaloProps, "guardianId" | "guardianName" | "state" | "since">;

/** The "Zalo" card of the enrolment page (ADR 0029, "Screens" 1). */
export function ZaloCard({
  studentId,
  parents,
  canWrite,
  connected,
  testMode,
}: {
  studentId: string;
  parents: ZaloCardParent[];
  canWrite: boolean;
  /** The center has an Official Account. */
  connected: boolean;
  /** Not production: a code can be tried with the simulator without an account. */
  testMode: boolean;
}) {
  const t = useTranslations("zaloLinking");
  return (
    <Card data-testid="enrolment-zalo">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {!connected ? (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="zalo-not-connected">
            {t(testMode ? "testMode" : "notConnected")}
          </p>
        ) : null}
        {parents.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="zalo-no-parent">
            {t("noParents")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {parents.map((p) => (
              <li key={p.guardianId} className="flex flex-col gap-2 rounded-lg border p-3">
                <span className="font-medium break-words">{p.guardianName}</span>
                <ParentZalo variant="button" studentId={studentId} canWrite={canWrite} canMakeCode={connected || testMode} {...p} />
              </li>
            ))}
          </ul>
        )}
        {!canWrite && parents.length > 0 ? <p className="text-xs text-muted-foreground">{t("readOnly")}</p> : null}
      </CardContent>
    </Card>
  );
}
