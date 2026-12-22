// Pay and commission per person (issue #414, migration 0157). Pure: the service reads the rows of
// app_pay_report_people / app_commission_report_people (one per person and month that has anything)
// and this adds up each person's months, ranks them and cuts the list to the panel's top N plus
// "the rest" (docs/design/report-dashboards.md section 6: at most 6 rows, then the folded table).
//
// Approved amounts are final and are the bar; provisional amounts (draft statements, and for
// commission what is not on a statement yet) stay in their own fields and are never added into an
// approved figure (defaults row 240). The panel carries no person id: only a display name, a rank
// and figures, so nothing in it identifies a colleague's account (ids are used here only to keep
// the order stable and are dropped before returning).

/** Most people a panel shows before "the rest" (report-dashboards.md section 6). */
export const PEOPLE_PANEL_LIMIT = 6;

/** One row of app_pay_report_people as the service reads it (amounts already numbers). */
export type PayPersonDbRow = {
  personId: string;
  name: string | null;
  month: string;
  approvedVnd: number;
  approvedStatementCount: number;
  draftVnd: number;
  draftStatementCount: number;
  /** Draft session lines without a rate: their amount is not in `draftVnd`. */
  unpricedLineCount: number;
};

/** One row of app_commission_report_people as the service reads it. */
export type CommissionPersonDbRow = {
  personId: string;
  name: string | null;
  month: string;
  approvedVnd: number;
  approvedStatementCount: number;
  draftVnd: number;
  draftStatementCount: number;
  unfiledVnd: number;
  unfiledLineCount: number;
};

/** One person of a panel, over the report's months and branches. No id. */
export type RankedPerson = {
  /** 1 = largest approved amount. */
  rank: number;
  /** Display name; null when the person's record could not be read (the UI shows its placeholder). */
  name: string | null;
  /** Approved (final): the only amount drawn as the bar. */
  approvedVnd: number;
  /** Provisional: pay = draft; commission = draft + not yet on a statement. Accessible name and table only. */
  provisionalVnd: number;
  /** Something of this person may still change (a draft, unfiled commission or an unpriced line). */
  provisional: boolean;
  /** Share of the panel's approved total, whole percent; null when that total is not above 0 or this amount is negative. */
  sharePercent: number | null;
  /** Pay only (0 for commission): draft session lines without a rate, not in `provisionalVnd`. */
  unpricedLineCount: number;
};

/** The people after the top N, summed. */
export type PeopleRest = {
  count: number;
  approvedVnd: number;
  provisionalVnd: number;
  provisional: boolean;
  sharePercent: number | null;
};

export type PeoplePanel = {
  /** "Theo giáo viên" (pay) or "Theo tư vấn viên" (commission). */
  kind: "teacher" | "salesperson";
  /** At most `limit` people, largest approved first. */
  top: RankedPerson[];
  /** Everyone after the top, summed; null when nobody is left over. */
  rest: PeopleRest | null;
  /** Every person in rank order, for the folded table ("Xem tất cả"). */
  all: RankedPerson[];
  totalApprovedVnd: number;
  totalProvisionalVnd: number;
  personCount: number;
};

/**
 * The per-person part of the report. A section is null when the caller may not see it per person
 * (HR for commission; sales and teachers never reach the report; the readers the center's settings
 * `pay.report_people_roles` / `commission.report_people_roles` leave out): the page then renders no
 * panel and the payload carries no per-person figure.
 */
export type PayCommissionPeople = {
  pay: PeoplePanel | null;
  commission: PeoplePanel | null;
};

type Acc = { personId: string; name: string | null; approvedVnd: number; provisionalVnd: number; provisional: boolean; unpricedLineCount: number };

function share(part: number, total: number): number | null {
  return total > 0 && part >= 0 ? Math.round((part / total) * 100) : null;
}

function rank(kind: PeoplePanel["kind"], people: Iterable<Acc>, limit: number): PeoplePanel {
  const sorted = [...people].sort(
    (a, b) =>
      b.approvedVnd - a.approvedVnd ||
      b.provisionalVnd - a.provisionalVnd ||
      (a.name ?? "").localeCompare(b.name ?? "", "vi") ||
      (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0),
  );
  const totalApprovedVnd = sorted.reduce((n, p) => n + p.approvedVnd, 0);
  const totalProvisionalVnd = sorted.reduce((n, p) => n + p.provisionalVnd, 0);
  const all: RankedPerson[] = sorted.map((p, i) => ({
    rank: i + 1,
    name: p.name,
    approvedVnd: p.approvedVnd,
    provisionalVnd: p.provisionalVnd,
    provisional: p.provisional,
    sharePercent: share(p.approvedVnd, totalApprovedVnd),
    unpricedLineCount: p.unpricedLineCount,
  }));
  const cut = Math.max(0, Math.floor(limit));
  const left = all.slice(cut);
  const restApproved = left.reduce((n, p) => n + p.approvedVnd, 0);
  return {
    kind,
    top: all.slice(0, cut),
    rest:
      left.length > 0
        ? {
            count: left.length,
            approvedVnd: restApproved,
            provisionalVnd: left.reduce((n, p) => n + p.provisionalVnd, 0),
            provisional: left.some((p) => p.provisional),
            sharePercent: share(restApproved, totalApprovedVnd),
          }
        : null,
    all,
    totalApprovedVnd,
    totalProvisionalVnd,
    personCount: all.length,
  };
}

function accumulate<R extends { personId: string; name: string | null }>(rows: readonly R[], add: (acc: Acc, row: R) => void): Map<string, Acc> {
  const byPerson = new Map<string, Acc>();
  for (const r of rows) {
    let acc = byPerson.get(r.personId);
    if (!acc) {
      acc = { personId: r.personId, name: r.name, approvedVnd: 0, provisionalVnd: 0, provisional: false, unpricedLineCount: 0 };
      byPerson.set(r.personId, acc);
    }
    if (acc.name === null && r.name !== null) acc.name = r.name;
    add(acc, r);
  }
  return byPerson;
}

/** Teachers by approved pay over the rows' months, top `limit` plus the rest. */
export function buildPayPeoplePanel(rows: readonly PayPersonDbRow[], limit: number = PEOPLE_PANEL_LIMIT): PeoplePanel {
  const people = accumulate(rows, (acc, r) => {
    acc.approvedVnd += r.approvedVnd;
    acc.provisionalVnd += r.draftVnd;
    acc.unpricedLineCount += r.unpricedLineCount;
    acc.provisional ||= r.draftStatementCount > 0 || r.unpricedLineCount > 0;
  });
  return rank("teacher", people.values(), limit);
}

/** Salespeople by approved commission over the rows' months, top `limit` plus the rest. */
export function buildCommissionPeoplePanel(rows: readonly CommissionPersonDbRow[], limit: number = PEOPLE_PANEL_LIMIT): PeoplePanel {
  const people = accumulate(rows, (acc, r) => {
    acc.approvedVnd += r.approvedVnd;
    acc.provisionalVnd += r.draftVnd + r.unfiledVnd;
    acc.provisional ||= r.draftStatementCount > 0 || r.unfiledLineCount > 0;
  });
  return rank("salesperson", people.values(), limit);
}
