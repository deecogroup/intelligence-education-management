import { and, asc, desc, eq, inArray, isNull, like } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { nativeSelect } from "@/components/ui/native-select";
import { guardian, guardianChannelLink, inboundMessage, student, studentGuardian, withSystemActor, withTenant } from "@/db";
import { REASON_CHOICES } from "@/features/portal-absence/schema";
import { requireStaff } from "@/lib/auth";
import { STAFF_HOME } from "@/lib/auth/config";
import { env } from "@/lib/env";
import { formatDate, formatDateTime } from "@/lib/format/date";
import type { AbsenceQuickReplyPayload } from "@/lib/messaging/inbound/quick-reply";
import type { ContactProblem, LinkCodeProblem } from "@/lib/messaging/inbound/store";
import { SIM_PREFIX, simulatorOpen } from "@/lib/messaging/inbound/simulator";
import { checkPageAccess } from "@/lib/permissions";
import { ZALO_SIMULATOR_PATH } from "@/lib/tenancy/routes";
import { tenantToday } from "@/lib/tenancy/today";
import { LinkForm, SendForm } from "./forms";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const MAX_PARENTS = 200;
const MAX_MESSAGES = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Simulator of incoming Zalo messages (issue #135, ADR 0028 §7): development, test and staging, for a signed-in
 * owner of this center. proxy.ts answers 404 in production; this page and every action check again.
 */
export default function ZaloSimulatorPage({ searchParams }: { searchParams: Promise<{ guardian?: string | string[] }> }) {
  return (
    <Suspense>
      <Simulator searchParams={searchParams} />
    </Suspense>
  );
}

async function Simulator({ searchParams }: { searchParams: Promise<{ guardian?: string | string[] }> }) {
  // requireStaff reads the request first, so the deployment is never read while building.
  const session = await requireStaff();
  if (!simulatorOpen()) notFound();
  const t = await getTranslations("devZaloInbound");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "write", "settings"))) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 lg:p-8">
        {heading}
        <ForbiddenState />
      </main>
    );
  }
  const wanted = (await searchParams).guardian;
  const tReasons = await getTranslations("portalAbsence.reasons");

  const data = await withTenant(session.ctx, async (tx) => {
    const columns = { id: guardian.id, name: guardian.fullName };
    const parents = await tx.select(columns).from(guardian).where(isNull(guardian.mergedIntoId)).orderBy(asc(guardian.fullName), asc(guardian.id)).limit(MAX_PARENTS);
    let selected = parents.find((p) => p.id === wanted) ?? null;
    if (!selected && typeof wanted === "string" && UUID.test(wanted)) {
      const [found] = await tx.select(columns).from(guardian).where(and(eq(guardian.id, wanted), isNull(guardian.mergedIntoId)));
      if (found) {
        parents.unshift(found);
        selected = found;
      }
    }
    selected ??= parents[0] ?? null;
    const children = selected
      ? await tx
          .select({ id: student.id, name: student.fullName })
          .from(studentGuardian)
          .innerJoin(student, eq(student.id, studentGuardian.studentId))
          .where(eq(studentGuardian.guardianId, selected.id))
          .orderBy(asc(student.fullName), asc(student.id))
      : [];
    const messages = await tx
      .select({
        id: inboundMessage.id,
        body: inboundMessage.body,
        payload: inboundMessage.payload,
        status: inboundMessage.status,
        receivedAt: inboundMessage.receivedAt,
        parentName: guardian.fullName,
      })
      .from(inboundMessage)
      .leftJoin(guardian, eq(guardian.id, inboundMessage.matchedGuardianId))
      .where(like(inboundMessage.senderZaloUserId, `${SIM_PREFIX}%`))
      .orderBy(desc(inboundMessage.createdAt), desc(inboundMessage.id))
      .limit(MAX_MESSAGES);
    const childIds = messages.flatMap((m) => {
      const p = m.payload as AbsenceQuickReplyPayload | null;
      return p?.kind === "absence" && p.studentId ? [p.studentId] : [];
    });
    const named = childIds.length ? await tx.select({ id: student.id, name: student.fullName }).from(student).where(inArray(student.id, childIds)) : [];
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { parents, selected, children, messages, childNames: new Map(named.map((s) => [s.id, s.name])), timeZone };
  });

  // Links are the system actor's only: ask only about this parent's own test senders.
  const links = data.selected
    ? await withSystemActor(session.ctx.tenantId, (tx) =>
        tx
          .select({ unfollowedAt: guardianChannelLink.unfollowedAt })
          .from(guardianChannelLink)
          .where(and(eq(guardianChannelLink.channel, "zalo"), eq(guardianChannelLink.guardianId, data.selected!.id), like(guardianChannelLink.externalUserId, `${SIM_PREFIX}%`))),
      )
    : [];
  const linked = links.length > 0;
  const unfollowed = linked && links.every((l) => l.unfollowedAt !== null);
  const linking = env().FEATURE_ZALO_LINKING === "on";

  const content = (m: (typeof data.messages)[number]) => {
    const payload = m.payload as
      | AbsenceQuickReplyPayload
      | { kind: "unsupported" }
      | { kind: "link_code"; outcome: LinkCodeProblem }
      | { kind: "contact"; outcome: ContactProblem }
      | null;
    if (payload?.kind === "link_code") return t(`messages.linkCode.${payload.outcome}`);
    if (payload?.kind === "contact") return t(`messages.contact.${payload.outcome}`);
    if (payload?.kind === "unsupported") return m.body ? `${t("messages.unsupported")}: ${m.body}` : t("messages.unsupported");
    if (payload?.kind !== "absence") return m.body;
    return [
      t("messages.absence"),
      payload.studentId && (data.childNames.get(payload.studentId) ?? t("messages.unknownChild")),
      payload.fromDate && formatDate(payload.fromDate),
      payload.toDate && formatDate(payload.toDate),
      payload.reason && tReasons(payload.reason),
    ]
      .filter(Boolean)
      .join(" · ");
  };

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 lg:p-8">
      <header className="flex flex-col gap-1">
        <Link href={STAFF_HOME} className="text-primary-text flex min-h-touch items-center self-start text-sm underline-offset-4 hover:underline">
          {t("back")}
        </Link>
        {heading}
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </header>

      {!data.selected ? (
        <p className="text-muted-foreground text-sm">{t("noParents")}</p>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 pt-4 md:pt-6">
              <form method="get" action={ZALO_SIMULATOR_PATH} className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <Label htmlFor="sim-parent">{t("parent")}</Label>
                  <select key={data.selected.id} id="sim-parent" name="guardian" defaultValue={data.selected.id} className={nativeSelect}>
                    {data.parents.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" variant="outline">
                  {t("choose")}
                </Button>
              </form>
              <LinkForm key={data.selected.id} guardianId={data.selected.id} linked={linked} unfollowed={unfollowed} />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 md:pt-6">
              <SendForm
                key={data.selected.id}
                guardianId={data.selected.id}
                linking={linking}
                students={data.children}
                reasons={REASON_CHOICES.map((value) => ({ value, label: tReasons(value) }))}
              />
            </CardContent>
          </Card>
        </>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="sim-messages-title">
        <h2 id="sim-messages-title" className="text-lg font-semibold">
          {t("messages.title")}
        </h2>
        {data.messages.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="sim-messages-empty">
            {t("messages.empty")}
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {data.messages.map((m) => (
              <li key={m.id}>
                <Card data-testid="sim-message" data-status={m.status} data-matched={m.parentName !== null}>
                  <CardContent className="flex flex-col gap-2 pt-4 text-sm md:pt-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium break-words">{m.parentName ?? t("messages.unmatched")}</span>
                      <Badge variant="outline">{t(`messages.status.${m.status}`)}</Badge>
                    </div>
                    <p className="break-words whitespace-pre-line" data-testid="sim-message-content">
                      {content(m)}
                    </p>
                    <time className="text-muted-foreground text-xs" dateTime={m.receivedAt.toISOString()}>
                      {formatDateTime(m.receivedAt, data.timeZone)}
                    </time>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
