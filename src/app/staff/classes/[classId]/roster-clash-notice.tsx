"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { AppError } from "@/lib/errors";
import type { ClassClashesDetails } from "@/features/clashes/types";

/** The students named in a `classes.clashes` answer of a roster add (each once, by name and code). */
export function clashingStudents(error: AppError): string[] {
  const details = error.details as ClassClashesDetails | undefined;
  const seen = new Map<string, string>();
  for (const c of details?.clashes ?? []) {
    if (c.kind === "student" && !seen.has(c.studentId)) seen.set(c.studentId, `${c.fullName} (${c.studentCode})`);
  }
  return [...seen.values()];
}

/**
 * Placing from the transfer or next-level screens (#604): names who clashes and sends the user to the class's
 * "Danh sách lớp" tab, where a manager gives the reason in the add dialog.
 */
export function RosterClashNotice({ classId, names, testId }: { classId: string; names: string[]; testId?: string }) {
  const t = useTranslations("classes.rosterClash");
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid={testId}>
      {t("message", { names: names.join(", ") })}{" "}
      <Link href={`/staff/classes/${classId}?tab=roster`} className="font-medium underline underline-offset-2">
        {t("link")}
      </Link>
    </p>
  );
}
