import { ShieldCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SupportAccessItem } from "@/features/support-access/center/service";
import { formatDateTime, formatTime } from "@/lib/format/date";
import { CancelApprovalButton, DecideButtons, EndNowButton } from "./support-access-actions";

// Requests waiting, approved requests, the open visit and the history (approved demo screens 9 and 10).

const STATE_BADGE = {
  requested: "warning",
  approved: "success",
  declined: "destructive",
  lapsed: "outline",
  withdrawn: "outline",
  approval_cancelled: "outline",
  open: "warning",
  ended: "outline",
  expired: "outline",
} as const;

const VISIBLE = ["overview", "delivery", "imports"] as const;
const HIDDEN = ["people", "records", "money", "content"] as const;

export function SupportAccessView({ items, timeZone }: { items: SupportAccessItem[]; timeZone: string }) {
  const t = useTranslations("supportAccess");
  if (items.length === 0) return <EmptyState icon={<ShieldCheckIcon aria-hidden />} title={t("emptyTitle")} description={t("emptyBody")} />;
  const current = items.filter((i) => i.state === "open" || i.state === "requested" || i.state === "approved");
  const history = items.filter((i) => !current.includes(i));
  return (
    <>
      {current.map((item) =>
        item.state === "open" ? (
          <OpenVisit key={item.id} item={item} timeZone={timeZone} />
        ) : item.state === "approved" ? (
          <Approved key={item.id} item={item} timeZone={timeZone} />
        ) : (
          <Waiting key={item.id} item={item} timeZone={timeZone} />
        ),
      )}
      {history.length > 0 && <History items={history} timeZone={timeZone} />}
    </>
  );
}

function Facts({ item, extra }: { item: SupportAccessItem; extra: [string, string][] }) {
  const t = useTranslations("supportAccess");
  const rows: [string, string][] = [
    [t("who"), t("whoValue", { code: item.supportCode })],
    [t("reasonLabel"), t(`reason.${item.reasonCode}`)],
    [t("length"), t("minutes", { n: item.minutes })],
    ...extra,
  ];
  return (
    <>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium break-words tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="text-sm">
        <p className="text-muted-foreground">{t("description")}</p>
        <blockquote className="mt-1 rounded-md bg-muted p-3 break-words">{item.reasonText}</blockquote>
      </div>
    </>
  );
}

const asked = (t: ReturnType<typeof useTranslations<"supportAccess">>, item: SupportAccessItem, timeZone: string): [string, string][] => [
  [t("asked"), formatDateTime(item.createdAt, timeZone)],
  [t("lapses"), formatDateTime(item.requestExpiresAt, timeZone)],
];

function Waiting({ item, timeZone }: { item: SupportAccessItem; timeZone: string }) {
  const t = useTranslations("supportAccess");
  return (
    <section className="flex flex-col gap-4" data-testid="support-request" data-code={item.supportCode} data-state="requested">
      <p>
        <Badge variant={STATE_BADGE.requested}>{t("state.requestedByYou")}</Badge>
      </p>
      <Card>
        <CardHeader>
          <CardTitle>{t("requestTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Facts item={item} extra={asked(t, item, timeZone)} />
          <p className="text-xs text-muted-foreground max-sm:text-sm">{t("codeHint")}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("sees")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <ul className="list-disc space-y-1 pl-5">
            {VISIBLE.map((k) => (
              <li key={k}>{t(`visible.${k}`)}</li>
            ))}
          </ul>
          <p className="font-medium">{t("notSees")}</p>
          <ul className="list-disc space-y-1 pl-5">
            {HIDDEN.map((k) => (
              <li key={k}>{t(`hidden.${k}`)}</li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <p className="text-sm text-muted-foreground">{t("approveNote")}</p>
      <DecideButtons id={item.id} />
    </section>
  );
}

function Approved({ item, timeZone }: { item: SupportAccessItem; timeZone: string }) {
  const t = useTranslations("supportAccess");
  return (
    <Card data-testid="support-request" data-code={item.supportCode} data-state="approved">
      <CardHeader>
        <CardTitle>{t("approvedState")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Facts item={item} extra={asked(t, item, timeZone)} />
        <p className="text-sm text-muted-foreground">{t("approveNote")}</p>
        <CancelApprovalButton id={item.id} />
      </CardContent>
    </Card>
  );
}

function OpenVisit({ item, timeZone }: { item: SupportAccessItem; timeZone: string }) {
  const t = useTranslations("supportAccess");
  const screens = item.screens.map((s) => `${t(`view.${s.view}`)} (${formatTime(s.at, timeZone)})`).join(", ");
  return (
    <Card className="border-2 border-warning" data-testid="support-request" data-code={item.supportCode} data-state="open">
      <CardHeader>
        <CardTitle>{t("openNow")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Facts
          item={item}
          extra={[
            [t("opened"), formatDateTime(item.openedAt!, timeZone)],
            [t("ends"), formatDateTime(item.expiresAt!, timeZone)],
            [t("screens"), screens || t("noScreens")],
          ]}
        />
        <EndNowButton id={item.id} code={item.supportCode} />
      </CardContent>
    </Card>
  );
}

function History({ items, timeZone }: { items: SupportAccessItem[]; timeZone: string }) {
  const t = useTranslations("supportAccess");
  const seen = (i: SupportAccessItem) => [...new Set(i.screens.map((s) => s.view))].map((v) => t(`view.${v}`)).join(", ") || "—";
  const columns = ["asked", "code", "reasonLabel", "description", "length", "stateLabel", "screens"] as const;
  const cells = (i: SupportAccessItem) => ({
    asked: <span className="tabular-nums">{formatDateTime(i.createdAt, timeZone)}</span>,
    code: i.supportCode,
    reasonLabel: t(`reason.${i.reasonCode}`),
    description: i.reasonText,
    length: t("minutes", { n: i.minutes }),
    stateLabel: <Badge variant={STATE_BADGE[i.state]}>{t(`state.${i.state}`)}</Badge>,
    screens: seen(i),
  });
  return (
    <Card data-testid="support-history">
      <CardHeader>
        <CardTitle>{t("history")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="hidden lg:block">
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((c) => (
                  <TableHead key={c} className="whitespace-normal">
                    {t(c)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((i) => {
                const v = cells(i);
                return (
                  <TableRow key={i.id} data-testid="support-history-row" data-code={i.supportCode} data-state={i.state}>
                    {columns.map((c) => (
                      <TableCell key={c} className={c === "description" ? "min-w-48 align-top break-words whitespace-normal" : "align-top whitespace-normal"}>
                        {v[c]}
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        <ul className="flex flex-col gap-3 lg:hidden">
          {items.map((i) => {
            const v = cells(i);
            return (
              <li key={i.id} className="rounded-lg border p-3" data-testid="support-history-card" data-code={i.supportCode} data-state={i.state}>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  {columns.map((c) =>
                    c === "description" ? (
                      <div key={c} className="col-span-2">
                        <dt className="text-muted-foreground">{t(c)}</dt>
                        <dd className="break-words">{v[c]}</dd>
                      </div>
                    ) : (
                      <div key={c} className="col-span-2 grid grid-cols-subgrid">
                        <dt className="text-muted-foreground">{t(c)}</dt>
                        <dd className="text-right break-words">{v[c]}</dd>
                      </div>
                    ),
                  )}
                </dl>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
