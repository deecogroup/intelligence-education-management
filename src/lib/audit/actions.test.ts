import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_RESTRICTED_ACTIONS, AUDIT_RESTRICTED_CATEGORIES, auditActionCategory } from "./actions";
import { AUDIT_METADATA_SCHEMAS } from "./metadata";

// Issue #227: entries whose metadata carries restricted figures are hidden by the database from
// roles that may not read them (policy audit_log_restricted_read, migration 0034). These tests
// keep AUDIT_RESTRICTED_ACTIONS complete; tests/db/audit-restricted.test.ts keeps it equal to
// app_audit_action_category() in the database.

/** Money keys carry `Vnd` (amounts in VND are integers, CLAUDE.md). */
const MONEY_KEY = /vnd$/i;
/** Words that suggest a figure of a restricted family (tuition, pay, commission). */
const SUSPECT_KEY = /price|fee|amount|tuition|salary|wage|pay|commission|rate|bonus|discount|target/i;
/**
 * Keys of unrestricted actions that match SUSPECT_KEY but carry no figure, each reviewed.
 * Adding a key here means deciding it reveals no price, fee, amount, pay or commission.
 */
const REVIEWED_NON_FIGURE_KEYS: Record<string, string> = {
  "import.committed.pricesUnknown": "a count of enrolments saved without a price",
  "import.committed.paymentsCreated": "a count of payments a payment-history import wrote (#87), never an amount",
  "import.undone.paymentsRemoved": "a count of imported payments an undo deleted (#87), never an amount",
  "student.viewed.tuitionShown": "a boolean: whether prices were in the response, not the prices",
};

const entries = () =>
  AUDIT_ACTIONS.flatMap((action) => Object.keys(AUDIT_METADATA_SCHEMAS[action]).map((key) => ({ action, key })));

describe("AUDIT_RESTRICTED_ACTIONS", () => {
  it("lists only known actions and families", () => {
    for (const [action, category] of Object.entries(AUDIT_RESTRICTED_ACTIONS)) {
      expect(AUDIT_ACTIONS, action).toContain(action);
      expect(AUDIT_RESTRICTED_CATEGORIES, action).toContain(category);
    }
  });

  it("classifies every action whose metadata has a VND amount", () => {
    for (const { action, key } of entries()) {
      if (MONEY_KEY.test(key)) expect(auditActionCategory(action), `${action}.${key}`).not.toBeNull();
    }
  });

  it("leaves no unreviewed figure-like key on an unrestricted action", () => {
    const unreviewed = entries()
      .filter(({ action, key }) => auditActionCategory(action) === null && SUSPECT_KEY.test(key))
      .map(({ action, key }) => `${action}.${key}`)
      .filter((k) => !(k in REVIEWED_NON_FIGURE_KEYS));
    expect(unreviewed).toEqual([]);
  });

  it("keeps the reviewed list current", () => {
    const present = new Set(entries().map(({ action, key }) => `${action}.${key}`));
    for (const k of Object.keys(REVIEWED_NON_FIGURE_KEYS)) expect(present.has(k), k).toBe(true);
  });

  it("covers the tuition and commission actions of issues #227, #83, #85, #89, #88, #114, #120, #151, #270 and #125", () => {
    expect(Object.keys(AUDIT_RESTRICTED_ACTIONS).sort()).toEqual(
      [
        "course.fee_changed",
        "enrolment.created",
        "payment.recorded",
        "payment.voided",
        "payment_schedule.changed",
        "receipt.downloaded",
        "ledger.exported",
        // 0070 (#270): finance report exports, row counts under a tuition report.
        "finance_report.exported",
        "registration_form.printed",
        // 0050 (#114): refunds, transfers and follow-up tasks carry amounts or reveal debts;
        // pauses (enrolment.paused / pause_changed) carry dates only and stay unrestricted.
        "refund.requested",
        "refund.approved",
        "refund.rejected",
        "enrolment.transferred",
        "follow_up_task.created",
        "follow_up_task.updated",
        "follow_up_task.closed",
        // 0136 (#119): the escalation of an overdue task.
        "follow_up_task.escalated",
        // 0056 (#120): an override names the student's overdue amount.
        "enrolment.overdue_override",
        // 0057 (#151): commission rules carry rates and amounts (commission family).
        "commission_rule.created",
        "commission_rule.ended",
        "commission_rule.deleted",
        // 0068 (#127): renewal entries are read by the renewal readers, who are the tuition readers.
        "renewal_rule.saved",
        "renewal_rule.deleted",
        "renewal.list_viewed",
        "renewal.created",
        "renewal.renewed",
        "renewal.marked_lost",
        "renewal.reopened",
        "renewal.closed",
        "renewal.contacted",
        "renewal.updated",
        // 0139 (#128 AC3): the reminder preview shows the renewal price.
        "renewal.reminder_previewed",
        // 0072 (#153): statements carry commission totals (commission family).
        "commission_statement.built",
        "commission_statement.discarded",
        "commission_statement.approved",
        "commission_statement.exported",
        // 0075 (#150): targets are sales figures (commission family).
        "sales_target.set",
        "sales_target.cleared",
        // 0077 (#169): the students report's lists and file, read by the same readers as renewals.
        "student_report.list_viewed",
        "student_report.exported",
        // 0079 (#110): promotion entries carry a promotion's value; the owner reads them.
        "promotion.created",
        "promotion.updated",
        "promotion.activated",
        "promotion.withdrawn",
        "promotion.deleted",
        // 0082 (#125): make-up credits are read by the student-records roles, the tuition readers.
        "makeup_credit.created",
        "makeup_credit.withheld",
        "makeup_credit.granted",
        "makeup_credit.expired",
        "makeup_credit.cancelled",
        // 0132 (#126): make-up scheduling, the same readers.
        "makeup_credit.scheduled",
        "makeup_credit.unscheduled",
        "makeup_credit.used",
        "makeup_credit.released",
        // 0089 (#141): pay rates carry a teacher's rate (pay family).
        "pay_rate.created",
        "pay_rate.changed",
        "pay_rate.deleted",
        // 0093 (#142): payroll periods (pay activity, center-wide) and pay statements (totals).
        "payroll_period.created",
        "payroll_period.status_changed",
        "payroll_period.deleted",
        "pay_statement.built",
        "pay_statement.rebuilt",
        "pay_statement.discarded",
        // 0097 (#143): approval, adjustments and exports carry statement totals and amounts.
        "pay_statement.approved",
        "pay_statement.adjustment_added",
        "pay_statement.adjustment_removed",
        "pay_statement.exported",
        // 0099 (#170): report exports, each in its section's family (HR reads the pay one only).
        "pay_report.exported",
        "commission_report.exported",
        // 0157 (#414): the per-person breakdown views, each in its section's family.
        "pay_report.people_viewed",
        "commission_report.people_viewed",
        // 0148 (#148): vouchers and gifts carry values; their readers are the tuition readers.
        "voucher.created",
        "voucher.updated",
        "voucher.withdrawn",
        "voucher.deleted",
        "enrolment_gift.recorded",
        "enrolment_gift.given",
        "enrolment_gift.removed",
        // 0149 (#149): referrals carry reward values; their readers are the tuition readers.
        "referral.recorded",
        "referral.guardian_changed",
        "referral.removed",
        "referral.rewarded",
        "referral.list_viewed",
        // 0151 (#147): manual discount requests carry amounts; owner, branch manager and accountant.
        "discount_request.proposed",
        "discount_request.approved",
        "discount_request.declined",
        "discount_request.withdrawn",
        "discount_request.closed",
        // 0194 (#185): platform support access; the owner only.
        "support.requested",
        "support.withdrawn",
        "support.approved",
        "support.declined",
        "support.approval_cancelled",
        "support.opened",
        "support.viewed",
        "support.refused",
        "support.ended",
      ].sort(),
    );
    expect(auditActionCategory("auth.sign_in")).toBeNull();
  });

  it("leaves the lead actions of #108 and #109 unrestricted (stages, reason codes and ids only; 0059, 0061)", () => {
    for (const action of ["lead.created", "lead.moved", "lead.list_viewed", "lead.assigned"] as const) {
      expect(AUDIT_ACTIONS).toContain(action);
      expect(auditActionCategory(action), action).toBeNull();
    }
  });

  it("restricts every renewal action of #127 and #128 to the tuition readers (= the renewal readers; 0068, 0139)", () => {
    const renewal = AUDIT_ACTIONS.filter((a) => a.startsWith("renewal.") || a.startsWith("renewal_rule."));
    expect(renewal).toHaveLength(11);
    for (const action of renewal) expect(auditActionCategory(action), action).toBe("tuition");
  });

  it("restricts every pay rate action of #141 to the `pay` family (0089)", () => {
    const pay = AUDIT_ACTIONS.filter((a) => a.startsWith("pay_rate."));
    expect(pay).toEqual(["pay_rate.created", "pay_rate.changed", "pay_rate.deleted"]);
    for (const action of pay) expect(auditActionCategory(action), action).toBe("pay");
  });

  it("restricts every payroll period and pay statement action of #142 and #143 to the `pay` family (0093, 0097)", () => {
    const pay = AUDIT_ACTIONS.filter((a) => a.startsWith("payroll_period.") || a.startsWith("pay_statement."));
    expect(pay).toEqual([
      "payroll_period.created",
      "payroll_period.status_changed",
      "payroll_period.deleted",
      "pay_statement.built",
      "pay_statement.rebuilt",
      "pay_statement.discarded",
      "pay_statement.approved",
      "pay_statement.adjustment_added",
      "pay_statement.adjustment_removed",
      "pay_statement.exported",
    ]);
    for (const action of pay) expect(auditActionCategory(action), action).toBe("pay");
  });

  it("restricts each pay and commission report export of #170 to its section's family, never tuition (0099)", () => {
    expect(auditActionCategory("pay_report.exported")).toBe("pay");
    expect(auditActionCategory("commission_report.exported")).toBe("commission");
  });

  it("restricts every promotion action of #110 to the `promotion` family (owner only; 0079)", () => {
    const promotion = AUDIT_ACTIONS.filter((a) => a.startsWith("promotion."));
    expect(promotion).toHaveLength(5);
    for (const action of promotion) expect(auditActionCategory(action), action).toBe("promotion");
  });
});
