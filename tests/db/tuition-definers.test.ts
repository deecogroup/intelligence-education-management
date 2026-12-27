// Blast radius of the owner-role tuition twins (0050, ADR 0006 §2 amended). Since 0050 the
// restrictive `restricted_tuition_owner_select` policies (and the `*_portal_read` permissive
// ones) let ANY SECURITY DEFINER function running as the anonymous (portal) or system (job) actor
// read tuition rows of its tenant, and the invoker readers admit those actors inside a definer
// (app_tuition_definer_read). Every such definer must filter what it returns itself, so each one
// is reviewed and listed here. The test reads the catalog: a definer that reaches a restricted
// tuition table (directly, or through any chain of public functions) and does not refuse every
// actor but a signed-in user must be on the allowlist, or CI fails.
//
// Detection is textual (function sources with SQL comments stripped), on purpose conservative:
// table names after FROM/JOIN/UPDATE/INTO (quoted or schema-qualified too), function names
// followed by "(". A definer counts as gated to signed-in users only when the FIRST statement of
// its PL/pgSQL body is `IF ... THEN RAISE` whose condition is an OR chain with
// `app_current_actor_type() IS DISTINCT FROM 'user'` as one top-level term; a gate in a comment,
// later in the body, or under an AND does not count. (DECLARE initialisers run before that gate;
// none of ours reads tuition, and a reviewer must keep it so.) Probe definers created in a
// rolled-back transaction prove the detector flags new ungated readers.
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Definers that may run as the anonymous or system actor and reach tuition rows, each reviewed:
 * what it returns and why that is safe.
 */
const ALLOWLIST: Record<string, string> = {
  // 0155 (#161): the owner alerts job's measures, system actor only (42501 for every other actor);
  // returns per-branch overdue and refund-wait aggregates to the job, never to a signed-in user.
  app_owner_alert_measures: "system job only: per-branch aggregates for the alert rules",
  // 0176 (#162): the weekly owner summary, system actor only (42501 for every other actor); returns
  // center-wide aggregates to the message worker, which mails them to active owners.
  app_owner_weekly_summary_measures: "system job only: center-wide aggregates for the owner's email",
  // 0055 (#117 AC4): the commission accrual job, system actor only; reads payment, refund and
  // enrolment money to write commission lines, returns request ids, events and outcomes only.
  app_commission_accrue_pending: "system job: returns request ids and outcomes only",
  // 0050 (#118): system job or owner/branch manager/accountant; returns task ids and changes,
  // never an amount (reads overdue amounts to decide only).
  app_follow_up_overdue_sync: "returns task ids only",
  // 0073 (#257): the statement trigger of the money tables; refreshes the stored overdue state
  // (enrolment_overdue_state) of the enrolments a statement touched. A trigger: returns nothing.
  app_enrolment_overdue_state_sync: "trigger: writes the stored overdue state, returns nothing",
  // 0073 (#257 AC1): system job or a tuition writer (owner, branch manager, accountant, sales) for
  // the enrolments given, in their branches; returns task ids and changes, never an amount.
  app_follow_up_overdue_sync_enrolments: "returns task ids only",
  // 0063 (#127 AC2): system job or owner/branch manager; reads transfer_amount only to know that an
  // enrolment came from a transfer (app_enrolment_is_transfer_target); returns renewal and task ids.
  app_renewal_sync: "returns renewal and task ids only; reads no amount",
  // 0125 (#146 AC2): owner or branch manager; reads transfer_amount only through
  // app_enrolment_is_transfer_target (as app_renewal_sync); returns renewal and task ids.
  app_renewal_open_next_level: "returns renewal and task ids only; reads no amount",
  // 0050 (#114 AC5): anonymous portal only, after app_portal_tuition_allowed() (the account's
  // own eligible children, and portal.students_see_payments for a student account).
  app_portal_student_instalments: "portal: own children only",
  app_portal_student_payments: "portal: own children only; no reasons, no staff names",
  app_portal_student_tuition: "portal: own children only",
  // 0119 (#132 AC2): anonymous portal only; one receipt of the account's own child (same rule as
  // above), never a voided payment, without staff names or the void reason.
  app_portal_receipt_detail: "portal: own children only; not voided; no staff names, no reasons",
  // 0136 (#119 AC1, AC2): the worker's render read, system actor only (42501 otherwise); for a
  // payment or overdue reminder it returns the open amount and due date of the message's own
  // enrolment, which the message tells that student's family (ADR 0011 §3g); nothing for other types.
  app_message_render_values: "system worker only: the amount of the message's own enrolment, for its family",
  // 0136 (#119): the reminder job's list, system actor only; returns enrolment, branch, student and
  // occasion (a due date), never an amount.
  app_tuition_reminders_due: "system job: ids and occasions only; reads amounts to decide only",
  // 0139 (#128 AC1): the renewal reminder job's list, system actor only; returns renewal, enrolment,
  // branch, student and occasion (a reminder day), never an amount (reads fees and payments to decide only).
  app_renewal_reminders_due: "system job: ids and occasions only; reads fees and payments to decide only",
  // 0139 (#128 AC1, AC3): the price inputs of a renewal (list price of its next course at its branch
  // and the promotions applicable there), for the system worker (that family's reminder) or the
  // owner, a branch manager or a salesperson of the renewal's branch (who may quote the same price
  // with quotePrice); the accountant, HR, teachers and the portal get 42501.
  app_renewal_offer_inputs: "system worker or quoting staff of the branch: the renewal's own offer price",
  // 0149 (#149 AC2): the referral reward job, system actor only; reads payments only to find the
  // referred student's first one (not voided, not imported) and enrolments for the salesperson;
  // returns ids, the reward kind and the configured reward value, never a payment amount.
  app_referral_reward_pending: "system job: ids and the reward setting's value only; reads payments to decide only",
};

type Fn = { name: string; src: string; definer: boolean };

const GATE_TERM = /^\(*\s*(public\s*\.\s*)?"?app_current_actor_type"?\s*\(\s*\)\s+IS\s+DISTINCT\s+FROM\s+'user'\s*\)*$/i;

/** The source with -- and block comments removed; string literals and quoted names kept. */
function stripSqlComments(src: string): string {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === c && src[j + 1] === c) j += 2;
        else if (src[j] === c) break;
        else j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" && src[i + 1] === "-") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === "/" && src[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (src[i] === "*" && src[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      out += " ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Top-level OR terms of a condition (parentheses and string literals respected). */
function orTerms(cond: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < cond.length; i++) {
    const c = cond[i];
    if (c === "'") {
      i++;
      while (i < cond.length && !(cond[i] === "'" && cond[i + 1] !== "'")) i += cond[i] === "'" ? 2 : 1;
    } else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /^or\b/i.test(cond.slice(i)) && /\s/.test(cond[i - 1] ?? " ")) {
      terms.push(cond.slice(start, i));
      start = i + 2;
    }
  }
  terms.push(cond.slice(start));
  return terms.map((t) => t.trim());
}

/**
 * True when the first statement of the (comment-free) PL/pgSQL body refuses every actor but a
 * user. Compiler directives (#variable_conflict) may come first, and the gate may follow early
 * exits that read nothing (`IF v_tenant IS NULL THEN RETURN; END IF;`).
 */
function gatedToUsers(src: string): boolean {
  const body = /^\s*(?:#[^\n]*\n\s*)*(?:DECLARE\b[\s\S]*?)?\bBEGIN\b([\s\S]*)$/i.exec(src);
  if (!body) return false;
  let rest = body[1];
  for (let m; (m = /^\s*IF\s+([^;]*?)\s+THEN\s+RETURN(\s+NULL)?\s*;\s*END\s+IF\s*;/i.exec(rest)); ) {
    if (/\b(select|from)\b|\(/i.test(m[1])) return false;
    rest = rest.slice(m[0].length);
  }
  const first = /^\s*IF\s+([\s\S]*?)\s+THEN\s+RAISE\b/i.exec(rest);
  return !!first && orTerms(first[1]).some((t) => GATE_TERM.test(t));
}

/** Definers that reach a tuition table and are not gated to signed-in users, sorted. */
function ungatedTuitionDefiners(fns: Fn[], tables: string[]): string[] {
  const tableRe = new RegExp(
    `\\b(from|join|update|into)\\s+(only\\s+)?("?public"?\\s*\\.\\s*)?"?(${tables.join("|")})("|\\b)`,
    "i",
  );
  const byName = new Map<string, string[]>();
  for (const f of fns) byName.set(f.name, [...(byName.get(f.name) ?? []), stripSqlComments(f.src)]);
  const names = [...byName.keys()];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const calls = new Map(
    names.map((n) => [
      n,
      names.filter((g) => g !== n && byName.get(n)!.some((s) => new RegExp(`(\\b|")${escape(g)}"?\\s*\\(`).test(s))),
    ]),
  );
  const reaches = new Map(names.map((n) => [n, byName.get(n)!.some((s) => tableRe.test(s))]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of names) {
      if (!reaches.get(n) && calls.get(n)!.some((g) => reaches.get(g))) {
        reaches.set(n, true);
        changed = true;
      }
    }
  }
  const definers = new Set(fns.filter((f) => f.definer).map((f) => f.name));
  return [...definers]
    .filter((n) => reaches.get(n) && !byName.get(n)!.every((s) => gatedToUsers(s)))
    .sort();
}

let pg: postgres.Sql;
beforeAll(() => {
  pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await pg?.end({ timeout: 5 });
});

async function catalog(tx: postgres.Sql | postgres.TransactionSql): Promise<{ fns: Fn[]; tables: string[] }> {
  const fns = (await tx`select p.proname as name, p.prosrc as src, p.prosecdef as definer
                          from pg_proc p where p.pronamespace = 'public'::regnamespace`) as unknown as Fn[];
  const tables = (
    (await tx`select distinct tablename from pg_policies
               where schemaname = 'public' and policyname like 'restricted_tuition%' order by 1`) as unknown as { tablename: string }[]
  ).map((r) => r.tablename);
  return { fns, tables };
}

describe("SECURITY DEFINER functions that read tuition outside a staff user's context", () => {
  it("the tuition family is the tables with restricted_tuition policies", async () => {
    const { tables } = await catalog(pg);
    expect(tables).toEqual(expect.arrayContaining(["enrolment_price", "payment", "payment_schedule", "receipt", "refund", "transfer_amount"]));
  });

  it("are exactly the reviewed allowlist", async () => {
    const { fns, tables } = await catalog(pg);
    expect(ungatedTuitionDefiners(fns, tables)).toEqual(Object.keys(ALLOWLIST).sort());
  });

  it("a new ungated definer reaching tuition through a helper is caught (probe, rolled back)", async () => {
    class Done extends Error {}
    let found: string[] = [];
    await pg
      .begin(async (tx) => {
        await tx.unsafe(`CREATE FUNCTION zz_probe_helper(p uuid) RETURNS bigint LANGUAGE sql STABLE
                           AS $$ SELECT m.paid_vnd FROM public.app_enrolment_money_rows(ARRAY[p]) m $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_definer(p uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$ SELECT public.zz_probe_helper(p) $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_gated(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           BEGIN
                             IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RAISE EXCEPTION 'no'; END IF;
                             RETURN (SELECT sum(amount_vnd) FROM public.payment WHERE enrolment_id = p);
                           END $$`);
        // Not gated: the gate only in a comment; the gate after a read; the gate under AND; a
        // quoted, schema-qualified table name.
        await tx.unsafe(`CREATE FUNCTION zz_probe_comment(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           BEGIN
                             -- IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RAISE EXCEPTION 'no'; END IF;
                             RETURN (SELECT sum(amount_vnd) FROM public.payment WHERE enrolment_id = p);
                           END $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_late(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           DECLARE v bigint;
                           BEGIN
                             SELECT sum(amount_vnd) INTO v FROM public.payment WHERE enrolment_id = p;
                             IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RETURN v; END IF;
                             RETURN 0;
                           END $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_and(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           BEGIN
                             IF p IS NULL AND public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RAISE EXCEPTION 'no'; END IF;
                             RETURN (SELECT sum(amount_vnd) FROM public.payment WHERE enrolment_id = p);
                           END $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_quoted(p uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp
                           AS $$ SELECT sum(amount_vnd) FROM "public"."payment" WHERE enrolment_id = p $$`);
        // Gated: an OR chain with the gate as a top-level term.
        await tx.unsafe(`CREATE FUNCTION zz_probe_or(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           BEGIN
                             IF p IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RAISE EXCEPTION 'no'; END IF;
                             RETURN (SELECT sum(amount_vnd) FROM public.payment WHERE enrolment_id = p);
                           END $$`);
        const { fns, tables } = await catalog(tx);
        found = ungatedTuitionDefiners(fns, tables);
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(found).toContain("zz_probe_definer");
    expect(found).not.toContain("zz_probe_gated");
    expect(found).not.toContain("zz_probe_or");
    for (const f of ["zz_probe_comment", "zz_probe_late", "zz_probe_and", "zz_probe_quoted"]) expect(found).toContain(f);
    expect(found).not.toContain("zz_probe_helper"); // not a definer
  });
});
