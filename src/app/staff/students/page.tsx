import { headers } from "next/headers";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { requireStaff } from "@/lib/auth";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import { formatDate } from "@/lib/format/date";
import { can, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { listCourseOptions, listStudents, type StudentListItem } from "@/modules/records/students";
import { parseStudentListParams, studentListQuery } from "@/modules/records/student-list-params";
import { STUDENT_STATUSES } from "@/db/schema";
import { STATUS_BADGE } from "./status-badge";

// Student list (issue #32). Office staff screen: desktop-first table, cards below lg so it
// stays usable at 375 px. Owner, branch manager, sales and accountant, in their branches; HR
// and teachers see a refusal (403, audited). Filters live in the URL (a plain GET form, so it
// works before JavaScript loads).
export default function StudentsPage({ searchParams }: PageProps<"/staff/students">) {
  return (
    <Suspense>
      <StudentsPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function StudentsPageContent({ searchParams }: Pick<PageProps<"/staff/students">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("students");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const params = parseStudentListParams(await searchParams);
  // A branch named in the URL must be one of the user's (403 and audited otherwise, issue #6);
  // without one, the branch switcher's choice applies.
  if (!(await checkPageAccess(session, "read", "students", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = params.branchId ? [params.branchId] : scope.branchIds;
  const request = auditRequestFromHeaders(await headers());
  const [branches, { page, courses }] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const page = await listStudents(tx, { ...params, branchIds });
      const courses = await listCourseOptions(tx);
      // One entry per list load (ADR 0007 step 5): names, birth dates and parent phones of minors.
      await writeAudit(tx, {
        action: "student.list_viewed",
        entityType: branchIds.length === 1 ? "branch" : "tenant",
        entityId: branchIds.length === 1 ? branchIds[0] : session.ctx.tenantId,
        branchId: branchIds.length === 1 ? branchIds[0] : null,
        metadata: { rows: page.items.length, searched: params.q !== null },
        request,
      });
      return { page, courses };
    }),
  ]);
  const filtered = params.q !== null || params.status !== null || params.courseId !== null || params.branchId !== null;
  const showBranch = session.branchIds.length > 1;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {can(session, "write", "students") ? (
          <Button asChild>
            <Link href="/staff/students/new">{t("add")}</Link>
          </Button>
        ) : null}
      </div>
      <form method="get" action="/staff/students" role="search" className="grid gap-3 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="student-search">{t("search.label")}</Label>
          <Input id="student-search" name="q" type="search" defaultValue={params.q ?? ""} placeholder={t("search.placeholder")} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="student-status">{t("filters.status")}</Label>
          <select id="student-status" name="status" defaultValue={params.status ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {STUDENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="student-course">{t("filters.course")}</Label>
          <select id="student-course" name="course" defaultValue={params.courseId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        {showBranch ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="student-branch">{t("filters.branch")}</Label>
            <select id="student-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.any")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="hidden lg:block" />
        )}
        <div className="flex gap-2">
          <Button type="submit">{t("search.submit")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href="/staff/students">{t("search.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>

      {page.items.length === 0 ? (
        filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <>
          <StudentTable items={page.items} showBranch={showBranch} t={t} />
          <StudentCards items={page.items} showBranch={showBranch} t={t} />
        </>
      )}

      {page.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/students${studentListQuery(params)}`}>{t("firstPage")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/students${studentListQuery({ ...params, after: page.nextCursor })}`}>{t("nextPage")}</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}

type ListProps = {
  items: StudentListItem[];
  showBranch: boolean;
  t: Awaited<ReturnType<typeof getTranslations<"students">>>;
};

function StudentTable({ items, showBranch, t }: ListProps) {
  return (
    <div className="hidden lg:block" data-testid="student-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("columns.name")}</TableHead>
            <TableHead>{t("columns.code")}</TableHead>
            <TableHead>{t("columns.dateOfBirth")}</TableHead>
            <TableHead>{t("columns.parentPhone")}</TableHead>
            <TableHead>{t("columns.status")}</TableHead>
            {showBranch ? <TableHead>{t("columns.branch")}</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((s) => (
            <TableRow key={s.id}>
              <TableCell>
                <Link href={`/staff/students/${s.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                  {s.fullName}
                </Link>
              </TableCell>
              <TableCell className="tabular-nums">{s.studentCode}</TableCell>
              <TableCell className="tabular-nums">{formatDate(s.dateOfBirth)}</TableCell>
              <TableCell className="tabular-nums whitespace-nowrap">{s.parentPhone ? formatVnPhone(s.parentPhone) : ""}</TableCell>
              <TableCell>
                <Badge variant={STATUS_BADGE[s.status]}>{t(`status.${s.status}`)}</Badge>
              </TableCell>
              {showBranch ? <TableCell>{s.branchName}</TableCell> : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function StudentCards({ items, showBranch, t }: ListProps) {
  return (
    <ul className="flex flex-col gap-3 lg:hidden" data-testid="student-cards">
      {items.map((s) => (
        <li key={s.id}>
          <Link
            href={`/staff/students/${s.id}`}
            className="flex flex-col gap-1 rounded-lg border p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="font-medium text-primary">{s.fullName}</span>
              <Badge variant={STATUS_BADGE[s.status]}>{t(`status.${s.status}`)}</Badge>
            </span>
            <span className="text-sm text-muted-foreground tabular-nums">
              {s.studentCode}
              {s.dateOfBirth ? ` · ${formatDate(s.dateOfBirth)}` : ""}
            </span>
            {s.parentPhone ? <span className="text-sm tabular-nums">{formatVnPhone(s.parentPhone)}</span> : null}
            {showBranch ? <span className="text-sm text-muted-foreground">{s.branchName}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
