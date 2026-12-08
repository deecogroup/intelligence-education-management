import { describe, expect, it } from "vitest";
import {
  buildRegistrationForm,
  discountOf,
  quantityOf,
  type RegistrationFormRow,
} from "./registration-form-model";
import { policyBlocks } from "./registration-form-policy";

const row = (over: Partial<RegistrationFormRow> = {}): RegistrationFormRow => ({
  enrolment_id: "e1",
  enrolment_status: "active",
  start_date: "2026-03-01",
  end_date: null,
  sessions_purchased: 24,
  enrolled_at: "2026-02-20T03:00:00Z",
  salesperson_name: "Sales A",
  tenant_name: "Center",
  tenant_logo_url: null,
  tenant_primary_color: null,
  time_zone: "Asia/Ho_Chi_Minh",
  branch_id: "b1",
  branch_code: "CN1",
  branch_name: "Branch 1",
  branch_address: null,
  student_id: "s1",
  student_code: "HV1",
  student_name: "Student A",
  course_id: "c1",
  course_name: "Course",
  course_level: null,
  billing_unit: "sessions",
  course_session_count: 36,
  course_month_count: null,
  session_minutes: 90,
  price_revision: 2,
  list_price_vnd: "10000000",
  agreed_price_vnd: "9000000",
  price_set_at: "2026-02-20T03:00:00Z",
  scheduled_vnd: null,
  schedule_status: "none",
  instalments: [],
  guardians: [],
  ...over,
});

describe("policyBlocks", () => {
  it("keeps leading spaces of indented lines for the page to render", () => {
    const blocks = policyBlocks("Rules:\n    - indented item\n  two spaces");
    expect(blocks).toEqual([
      {
        type: "paragraph",
        lines: ["Rules:", "    - indented item", "  two spaces"],
      },
    ]);
  });

  it("splits paragraphs on blank lines and keeps line breaks", () => {
    expect(policyBlocks("A1\nA2\n\n\nB")).toEqual([
      { type: "paragraph", lines: ["A1", "A2"] },
      { type: "paragraph", lines: ["B"] },
    ]);
  });
  it("groups consecutive '- ' lines into one list", () => {
    expect(policyBlocks("Intro\n- one\n- two\nAfter")).toEqual([
      { type: "paragraph", lines: ["Intro"] },
      { type: "list", items: ["one", "two"] },
      { type: "paragraph", lines: ["After"] },
    ]);
  });
  it("returns text as plain strings (markup is not interpreted) and nothing for blank text", () => {
    expect(policyBlocks("<b>x</b>")).toEqual([
      { type: "paragraph", lines: ["<b>x</b>"] },
    ]);
    expect(policyBlocks("  \n\n")).toEqual([]);
  });
  it("handles CRLF", () => {
    expect(policyBlocks("a\r\n\r\n- b")).toEqual([
      { type: "paragraph", lines: ["a"] },
      { type: "list", items: ["b"] },
    ]);
  });
});

describe("quantity and discount", () => {
  it("uses the enrolment's sessions, then the course's; months for monthly courses", () => {
    expect(quantityOf("sessions", 24, 36, null)).toEqual({
      unit: "sessions",
      count: 24,
    });
    expect(quantityOf("sessions", null, 36, null)).toEqual({
      unit: "sessions",
      count: 36,
    });
    expect(quantityOf("months", null, null, 3)).toEqual({
      unit: "months",
      count: 3,
    });
  });
  it("shows a discount only when the list price is known and above the agreed price", () => {
    expect(discountOf(10_000_000, 9_000_000)).toBe(1_000_000);
    expect(discountOf(9_000_000, 9_000_000)).toBeNull();
    expect(discountOf(8_000_000, 9_000_000)).toBeNull();
    expect(discountOf(null, 9_000_000)).toBeNull();
  });
});

describe("buildRegistrationForm", () => {
  it("flags the default one-instalment schedule on the start date", () => {
    const f = buildRegistrationForm(row(), "", "2026-02-21");
    expect(f.blockedBy).toBeNull();
    expect(f.schedule).toEqual({
      isDefault: true,
      instalments: [
        { sequence: 1, dueDate: "2026-03-01", amountVnd: 9_000_000 },
      ],
    });
    expect(f.price).toEqual({
      revision: 2,
      listPriceVnd: 10_000_000,
      agreedPriceVnd: 9_000_000,
      discountVnd: 1_000_000,
    });
    expect(f.policy).toEqual({ text: "", isPlaceholder: true });
  });
  it("uses the saved schedule when it matches", () => {
    const f = buildRegistrationForm(
      row({
        schedule_status: "matches",
        instalments: [
          { sequence: 1, dueDate: "2026-03-01", amountVnd: "4000000" },
          { sequence: 2, dueDate: "2026-04-01", amountVnd: 5000000 },
        ],
      }),
      "Rules",
      "2026-02-21",
    );
    expect(f.schedule.isDefault).toBe(false);
    expect(f.schedule.instalments.map((i) => i.amountVnd)).toEqual([
      4_000_000, 5_000_000,
    ]);
    expect(f.policy).toEqual({ text: "Rules", isPlaceholder: false });
  });
  it("blocks without a price and on a mismatching schedule", () => {
    const none = buildRegistrationForm(
      row({
        schedule_status: "no_price",
        agreed_price_vnd: null,
        list_price_vnd: null,
      }),
      "",
      "d",
    );
    expect(none.blockedBy).toBe("registration_form.no_price");
    expect(none.price).toBeNull();
    const mis = buildRegistrationForm(
      row({ schedule_status: "mismatch" }),
      "",
      "d",
    );
    expect(mis.blockedBy).toBe("registration_form.schedule_mismatch");
    expect(mis.price?.agreedPriceVnd).toBe(9_000_000);
  });
});
