import type { BillingUnit, EnrolmentStatus, GuardianRelationship } from "@/db";

// Pure mapping of the app_registration_form_detail() row to the form the print page shows
// (issue #88; architecture.md §4). No database access, so it is unit tested directly.

export type RegistrationForm = {
  enrolmentId: string;
  status: EnrolmentStatus;
  startDate: string;
  endDate: string | null;
  enrolledAt: Date;
  /** Today in the center's time zone, `YYYY-MM-DD`. */
  printedOn: string;
  /** The logo is rendered only through safeLogoUrl (src/lib/tenancy/brand). */
  center: {
    name: string;
    logoUrl: string | null;
    primaryColor: string | null;
    timeZone: string;
  };
  branch: { id: string; code: string; name: string; address: string | null };
  student: { id: string; code: string; fullName: string };
  guardians: {
    id: string;
    fullName: string;
    phone: string;
    relationship: GuardianRelationship;
    isPrimary: boolean;
  }[];
  salespersonName: string | null;
  course: {
    id: string;
    name: string;
    level: string | null;
    billingUnit: BillingUnit;
    sessionMinutes: number;
  };
  quantity: { unit: "sessions" | "months"; count: number };
  /** Null when the enrolment has no agreed price (blocked). Whole VND. */
  price: {
    revision: number;
    listPriceVnd: number | null;
    agreedPriceVnd: number;
    discountVnd: number | null;
  } | null;
  schedule: {
    isDefault: boolean;
    instalments: { sequence: number; dueDate: string; amountVnd: number }[];
  };
  /** `text` is "" when the center has not written one (the built-in placeholder is printed). */
  policy: { text: string; isPlaceholder: boolean };
  blockedBy:
    | "registration_form.no_price"
    | "registration_form.schedule_mismatch"
    | null;
};

export type RegistrationFormRow = {
  enrolment_id: string;
  enrolment_status: EnrolmentStatus;
  start_date: string;
  end_date: string | null;
  sessions_purchased: number | null;
  enrolled_at: string | Date;
  salesperson_name: string | null;
  tenant_name: string;
  tenant_logo_url: string | null;
  tenant_primary_color: string | null;
  time_zone: string;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_address: string | null;
  student_id: string;
  student_code: string;
  student_name: string;
  course_id: string;
  course_name: string;
  course_level: string | null;
  billing_unit: BillingUnit;
  course_session_count: number | null;
  course_month_count: number | null;
  session_minutes: number;
  price_revision: number | null;
  list_price_vnd: string | number | null;
  agreed_price_vnd: string | number | null;
  price_set_at: string | Date | null;
  scheduled_vnd: string | number | null;
  schedule_status: "no_price" | "none" | "matches" | "mismatch";
  instalments:
    | { sequence: number; dueDate: string; amountVnd: number | string }[]
    | null;
  guardians:
    | {
        guardianId: string;
        fullName: string;
        phone: string;
        relationship: GuardianRelationship;
        isPrimary: boolean;
      }[]
    | null;
};

const num = (v: string | number | null): number | null =>
  v === null ? null : Number(v);

/** list - agreed when the list price is known and above the agreed price, else null (no discount line). */
export function discountOf(
  listPriceVnd: number | null,
  agreedPriceVnd: number,
): number | null {
  return listPriceVnd !== null && listPriceVnd > agreedPriceVnd
    ? listPriceVnd - agreedPriceVnd
    : null;
}

/** Sessions for a course sold by sessions (the enrolment's own count wins), months otherwise. */
export function quantityOf(
  billingUnit: BillingUnit,
  sessionsPurchased: number | null,
  courseSessionCount: number | null,
  courseMonthCount: number | null,
): { unit: "sessions" | "months"; count: number } {
  return billingUnit === "months"
    ? { unit: "months", count: courseMonthCount ?? 0 }
    : { unit: "sessions", count: sessionsPurchased ?? courseSessionCount ?? 0 };
}

export function buildRegistrationForm(
  row: RegistrationFormRow,
  policyText: string,
  printedOn: string,
): RegistrationForm {
  const agreed = num(row.agreed_price_vnd);
  const list = num(row.list_price_vnd);
  const saved = (row.instalments ?? []).map((i) => ({
    sequence: i.sequence,
    dueDate: i.dueDate,
    amountVnd: Number(i.amountVnd),
  }));
  const blockedBy =
    row.schedule_status === "no_price" || agreed === null
      ? ("registration_form.no_price" as const)
      : row.schedule_status === "mismatch"
        ? ("registration_form.schedule_mismatch" as const)
        : null;
  const isDefault = row.schedule_status === "none";
  const text = policyText.trim() === "" ? "" : policyText;
  return {
    enrolmentId: row.enrolment_id,
    status: row.enrolment_status,
    startDate: row.start_date,
    endDate: row.end_date,
    enrolledAt: new Date(row.enrolled_at),
    printedOn,
    center: {
      name: row.tenant_name,
      logoUrl: row.tenant_logo_url,
      primaryColor: row.tenant_primary_color,
      timeZone: row.time_zone,
    },
    branch: {
      id: row.branch_id,
      code: row.branch_code,
      name: row.branch_name,
      address: row.branch_address,
    },
    student: {
      id: row.student_id,
      code: row.student_code,
      fullName: row.student_name,
    },
    guardians: (row.guardians ?? []).map((g) => ({
      id: g.guardianId,
      fullName: g.fullName,
      phone: g.phone,
      relationship: g.relationship,
      isPrimary: g.isPrimary,
    })),
    salespersonName: row.salesperson_name,
    course: {
      id: row.course_id,
      name: row.course_name,
      level: row.course_level,
      billingUnit: row.billing_unit,
      sessionMinutes: row.session_minutes,
    },
    quantity: quantityOf(
      row.billing_unit,
      row.sessions_purchased,
      row.course_session_count,
      row.course_month_count,
    ),
    price:
      agreed === null
        ? null
        : {
            revision: row.price_revision ?? 0,
            listPriceVnd: list,
            agreedPriceVnd: agreed,
            discountVnd: discountOf(list, agreed),
          },
    schedule:
      agreed !== null && isDefault
        ? {
            isDefault: true,
            instalments: [
              { sequence: 1, dueDate: row.start_date, amountVnd: agreed },
            ],
          }
        : { isDefault: false, instalments: blockedBy ? [] : saved },
    policy: { text, isPlaceholder: text === "" },
    blockedBy,
  };
}
