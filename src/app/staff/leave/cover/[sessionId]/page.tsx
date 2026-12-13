import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { sessionWhen } from "@/features/leave/format";
import { substitutesEnabled } from "@/features/substitutes/flag";
import { getSubstitutePicker } from "@/features/substitutes/service";
import { PICKER_QUERY_MAX } from "@/features/substitutes/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { auditForbidden, checkPageAccess, isForbiddenError } from "@/lib/permissions";
import { PickerView } from "./picker-view";

// The substitute picker (issue #106 AC1-AC4): opened from a row of the needs-substitute list. Suggested
// teachers of the center first (free, available, teaching the course's level), the others with their
// reasons; teachers of other branches are labelled. Assign, change or remove with a confirmation. Owner and
// branch managers of the lesson's branch; HR, accountants, sales and teachers are refused. A lesson the
// caller cannot see (another branch, another center, unknown) is a 404. Desktop-first, usable at 375 px.
// Behind FEATURE_SUBSTITUTES.
export default function SubstitutePickerPage({ params, searchParams }: PageProps<"/staff/leave/cover/[sessionId]">) {
  return (
    <Suspense>
      <SubstitutePickerPageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function SubstitutePickerPageContent({ params, searchParams }: Pick<PageProps<"/staff/leave/cover/[sessionId]">, "params" | "searchParams">) {
  const session = await requireStaff();
  if (!substitutesEnabled()) notFound();
  const t = await getTranslations("substitutes");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const forbidden = (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "substitutes"))) return forbidden;
  const id = z.uuid().safeParse((await params).sessionId);
  if (!id.success) notFound();
  // `?q=`: a name search (server side, without accents); a repeated or oversized value is ignored.
  const rawQ = (await searchParams).q;
  const q = typeof rawQ === "string" ? rawQ.trim().slice(0, PICKER_QUERY_MAX) : "";
  let data;
  try {
    data = await withTenant(session.ctx, async (tx) => {
      const result = await getSubstitutePicker(tx, session, { sessionId: id.data.toLowerCase(), ...(q ? { q } : {}) });
      return result.ok ? result.data : null;
    });
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return forbidden;
  }
  if (!data) notFound();
  const w = sessionWhen(data.session.startsAt, data.session.endsAt, data.timeZone);
  const when = t("session", { date: w.date, start: w.start, end: w.end });
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/leave/cover" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0" data-testid="picker-back">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        {heading}
      </div>
      <PickerView data={data} when={when} sessionId={id.data.toLowerCase()} />
    </div>
  );
}
