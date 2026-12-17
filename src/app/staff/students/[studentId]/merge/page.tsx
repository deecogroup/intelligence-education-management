import { ArrowLeftIcon } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { recordMergeEnabled } from "@/features/record-merge/flag";
import { previewGuardianMerge, previewStudentMerge, searchGuardianCandidates, searchStudentCandidates } from "@/features/record-merge/service";
import type { GuardianCandidate, GuardianMergePreview, StudentCandidate, StudentMergePreview } from "@/features/record-merge/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { auditForbidden, checkPageAccess, isForbiddenError } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { MergeCompare, type CompareRow } from "./merge-compare";

// Merge duplicate records (issue #171, behind FEATURE_RECORD_MERGE): "Gộp hồ sơ" from a student's profile, and
// "Gộp phụ huynh" from one of the parent cards (?parent=<id>). Step 1 picks the other record (?q= searches), step 2
// (?with= / ?other=) is the side-by-side view. Owner and branch managers only; everyone else gets the refusal
// (403, audited) before any record is read. A record outside the user's branches is refused too (403, audited).
export default function MergePage({ params, searchParams }: PageProps<"/staff/students/[studentId]/merge">) {
  return (
    <Suspense>
      <MergeContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const uuid = z.uuid();

type View =
  | { kind: "student-pick"; name: string; candidates: StudentCandidate[]; q: string }
  | { kind: "student-compare"; keptName: string; mergedName: string; preview: StudentMergePreview }
  | { kind: "guardian-pick"; name: string; candidates: GuardianCandidate[]; q: string; error: AppError | null }
  | { kind: "guardian-compare"; preview: GuardianMergePreview }
  | { kind: "error"; error: AppError };

async function MergeContent({ params, searchParams }: Pick<PageProps<"/staff/students/[studentId]/merge">, "params" | "searchParams">) {
  const session = await requireStaff();
  if (!recordMergeEnabled()) notFound();
  const t = await getTranslations("recordMerge");
  const te = await getTranslations("errors");
  const ts = await getTranslations("students");
  const sp = await searchParams;
  const studentId = z.uuid().safeParse((await params).studentId);
  if (!studentId.success) notFound();
  const id = studentId.data.toLowerCase();
  if (!(await checkPageAccess(session, "write", "record_merge"))) return <ForbiddenState />;
  const parentRaw = first(sp.parent);
  const parent = parentRaw === undefined ? null : uuid.safeParse(parentRaw);
  if (parent && !parent.success) notFound();
  const withRaw = first(parent ? sp.other : sp.with);
  const other = withRaw === undefined || withRaw === "" ? null : uuid.safeParse(withRaw);
  if (other && !other.success) notFound();
  const q = (first(sp.q) ?? "").slice(0, 100);
  const guardianId = parent?.success ? parent.data.toLowerCase() : null;
  const otherId = other?.success ? other.data.toLowerCase() : null;

  let view: View;
  try {
    const out = await withTenant(session.ctx, async (tx) => {
      const [s] = (await tx.execute(sql`select s.full_name, s.status, s.merged_into_id::text from student s where s.id = ${id}::uuid`)) as unknown as {
        full_name: string;
        status: string;
        merged_into_id: string | null;
      }[];
      if (!s) return null;
      if (s.status === "merged" && s.merged_into_id) return { redirectTo: s.merged_into_id };
      const deps = { tx, request: auditRequestFromHeaders(await headers()) };
      if (guardianId) {
        const [link] = (await tx.execute(sql`select 1 as x from student_guardian where student_id = ${id}::uuid and guardian_id = ${guardianId}::uuid`)) as unknown as unknown[];
        if (!link) return null;
        if (otherId) {
          const r = await previewGuardianMerge(deps, session, { keptId: guardianId, mergedId: otherId });
          return { view: (r.ok ? { kind: "guardian-compare", preview: r.data } : { kind: "error", error: r.error }) satisfies View };
        }
        const r: Result<GuardianCandidate[]> = q === "" ? await searchGuardianCandidates(deps, session, { id: guardianId, q: "" }) : await searchGuardianCandidates(deps, session, { id: guardianId, q });
        return {
          view: { kind: "guardian-pick", name: s.full_name, candidates: r.ok ? r.data : [], q, error: r.ok ? null : r.error } satisfies View,
        };
      }
      if (otherId) {
        const r = await previewStudentMerge(deps, session, { keptId: id, mergedId: otherId });
        return {
          view: (r.ok ? { kind: "student-compare", keptName: r.data.kept.fullName, mergedName: r.data.merged.fullName, preview: r.data } : { kind: "error", error: r.error }) satisfies View,
        };
      }
      const r = await searchStudentCandidates(deps, session, { id, q });
      return { view: { kind: "student-pick", name: s.full_name, candidates: r.ok ? r.data : [], q } satisfies View };
    });
    if (!out) notFound();
    if ("redirectTo" in out) redirect(`/staff/students/${out.redirectTo}`);
    view = out.view;
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    // Only the render that answers the request writes the entry (see checkPageAccess).
    await connection();
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return <ForbiddenState />;
  }

  const back = `/staff/students/${id}`;
  const title = guardianId ? t("guardianTitle") : t("studentTitle");
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={back} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl">{title}</h1>
        <p className="text-sm text-muted-foreground">{guardianId ? t("introGuardian") : t("intro")}</p>
      </div>
      {view.kind === "error" ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert" data-testid="merge-page-error">
          {te(view.error.code as never)}
        </p>
      ) : null}
      {view.kind === "student-pick" ? (
        <Card data-testid="merge-pick">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t("pick.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <SearchForm q={view.q} placeholder={t("pick.placeholder")} label={t("pick.label")} submit={t("pick.submit")} />
            {view.q !== "" && view.candidates.length === 0 ? <p className="text-sm text-muted-foreground">{t("pick.empty")}</p> : null}
            <ul className="flex flex-col divide-y rounded-lg border">
              {view.candidates.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium break-words">{c.fullName}</span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {c.studentCode}
                      {c.dateOfBirth ? ` · ${formatDate(c.dateOfBirth)}` : ""}
                      {c.parentPhone ? ` · ${formatVnPhone(c.parentPhone)}` : ""}
                    </span>
                  </span>
                  <Button asChild variant="outline" className="h-touch md:h-10">
                    <Link href={`/staff/students/${id}/merge?with=${c.id}`} data-testid="merge-pick-choose">
                      {t("pick.choose")}
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      {view.kind === "guardian-pick" ? (
        <Card data-testid="merge-pick">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t("pick.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <SearchForm q={view.q} placeholder={t("pick.placeholderGuardian")} label={t("pick.label")} submit={t("pick.submit")} extra={{ parent: guardianId! }} />
            {view.error ? <p className="text-sm text-destructive">{t("pick.badPhone")}</p> : null}
            {!view.error && view.q !== "" && view.candidates.length === 0 ? <p className="text-sm text-muted-foreground">{t("pick.empty")}</p> : null}
            <ul className="flex flex-col divide-y rounded-lg border">
              {view.candidates.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium break-words">{c.fullName}</span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {formatVnPhone(c.phone)}
                      {c.sharedChild ? ` · ${t("pick.siblingsHeading")}` : ""}
                    </span>
                  </span>
                  <Button asChild variant="outline" className="h-touch md:h-10">
                    <Link href={`/staff/students/${id}/merge?parent=${guardianId}&other=${c.id}`} data-testid="merge-pick-choose">
                      {t("pick.choose")}
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      {view.kind === "student-compare" ? (
        <MergeCompare
          kind="student"
          keptId={view.preview.kept.id}
          mergedId={view.preview.merged.id}
          keptVersion={view.preview.kept.version}
          mergedVersion={view.preview.merged.version}
          keptName={`${view.keptName} (${view.preview.kept.studentCode})`}
          mergedName={`${view.mergedName} (${view.preview.merged.studentCode})`}
          rows={view.preview.fields.map((f): CompareRow => {
            const show = (v: string | null) => {
              if (v === null || v === "") return null;
              switch (f.field) {
                case "date_of_birth":
                  return formatDate(v);
                case "phone":
                  return formatVnPhone(v);
                case "message_recipient":
                  return ts(`profile.messageRecipient.${v}` as never);
                case "status":
                  return ts(`status.${v}` as never);
                case "portal_access":
                  return t(v === "true" ? "values.on" : "values.off");
                default:
                  return v;
              }
            };
            return { field: f.field, label: t(`fields.${f.field}`), keptText: show(f.kept), mergedText: show(f.merged), same: f.same };
          })}
          counts={(["enrolments", "classPlaces", "attendance", "messages", "parents", "consents"] as const).map((k) => ({
            key: k,
            label: t(`counts.${k}`),
            kept: view.preview.counts.kept[k],
            merged: view.preview.counts.merged[k],
          }))}
          kids={null}
          conflicts={view.preview.conflicts}
          canConfirm={view.preview.canConfirm}
          profileHref={`/staff/students/${view.preview.kept.id}`}
        />
      ) : null}
      {view.kind === "guardian-compare" ? (
        <MergeCompare
          kind="guardian"
          keptId={view.preview.kept.id}
          mergedId={view.preview.merged.id}
          keptVersion={view.preview.kept.version}
          mergedVersion={view.preview.merged.version}
          keptName={view.preview.kept.fullName}
          mergedName={view.preview.merged.fullName}
          rows={view.preview.fields.map(
            (f): CompareRow => ({
              field: f.field,
              label: t(`fields.${f.field}`),
              keptText: f.field === "phone" && f.kept ? formatVnPhone(f.kept) : f.kept || null,
              mergedText: f.field === "phone" && f.merged ? formatVnPhone(f.merged) : f.merged || null,
              same: f.same,
            }),
          )}
          counts={null}
          kids={view.preview.children}
          conflicts={view.preview.conflicts}
          canConfirm={view.preview.canConfirm}
          profileHref={back}
        />
      ) : null}
    </div>
  );
}

function SearchForm({ q, placeholder, label, submit, extra }: { q: string; placeholder: string; label: string; submit: string; extra?: Record<string, string> }) {
  return (
    <form method="get" className="flex flex-col gap-2 sm:flex-row sm:items-end" role="search">
      {Object.entries(extra ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="flex flex-1 flex-col gap-1.5">
        <Label htmlFor="merge-q">{label}</Label>
        <Input id="merge-q" name="q" defaultValue={q} placeholder={placeholder} maxLength={100} autoComplete="off" />
      </div>
      <Button type="submit" className="h-touch md:h-10">
        {submit}
      </Button>
    </form>
  );
}
