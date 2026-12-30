import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "./actions";
import { AUDIT_METADATA_SCHEMAS, validateAuditMetadata } from "./metadata";
import { isForbiddenMetadataKey } from "./sanitize";

describe("AUDIT_METADATA_SCHEMAS", () => {
  it("has an allowlist for every audit action, and nothing else", () => {
    expect(Object.keys(AUDIT_METADATA_SCHEMAS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it("allows no key that the generic sanitiser would drop", () => {
    for (const shape of Object.values(AUDIT_METADATA_SCHEMAS)) {
      for (const key of Object.keys(shape)) expect(isForbiddenMetadataKey(key), key).toBe(false);
    }
  });
});

describe("validateAuditMetadata", () => {
  it("keeps the portal download keys of receipt.downloaded (#132) and refuses another source", () => {
    const base = { paymentId: "11111111-1111-4111-8111-111111111111", enrolmentId: "22222222-2222-4222-8222-222222222222", voided: false };
    const portal = { ...base, source: "portal", portalAccountId: "33333333-3333-4333-8333-333333333333" };
    expect(validateAuditMetadata("receipt.downloaded", portal)).toEqual({ data: portal, dropped: [] });
    expect(validateAuditMetadata("receipt.downloaded", base).dropped).toEqual([]);
    expect(validateAuditMetadata("receipt.downloaded", { ...base, source: "staff" }).data).toEqual(base);
  });

  it("keeps listed keys with valid values", () => {
    expect(validateAuditMetadata("auth.sign_in_failed", { reason: "wrong_password", method: "password" })).toEqual({
      data: { reason: "wrong_password", method: "password" },
      dropped: [],
    });
    expect(validateAuditMetadata("permission.denied", { permission: "import.upload", role: null })).toEqual({
      data: { permission: "import.upload", role: null },
      dropped: [],
    });
  });

  it("drops keys the action does not list, even harmless-looking ones", () => {
    const { data, dropped } = validateAuditMetadata("auth.sign_in", {
      method: "password",
      student: "Nguyễn Văn An",
      requestedBranchId: "3f2a1c4e-0000-4000-8000-000000000001",
      smsCode: "123456",
    });
    expect(data).toEqual({ method: "password" });
    expect(dropped.sort()).toEqual(["requestedBranchId", "smsCode", "student"]);
  });

  it("drops listed keys whose value has the wrong shape", () => {
    const { data, dropped } = validateAuditMetadata("permission.denied", {
      permission: "0100 123 456",
      role: "superuser",
    });
    expect(data).toEqual({});
    expect(dropped.sort()).toEqual(["permission", "role"]);
  });

  it("allows no metadata for actions without a list", () => {
    expect(validateAuditMetadata("auth.sign_out", { reason: "x" }).dropped).toEqual(["reason"]);
    expect(validateAuditMetadata("seed.created", undefined)).toEqual({ data: {}, dropped: [] });
  });

  it("does not echo malformed keys and refuses non-object input", () => {
    expect(validateAuditMetadata("auth.sign_in", { "Nguyễn Văn An": 1 }).dropped).toEqual(["<invalid key>"]);
    expect(validateAuditMetadata("auth.sign_in", "0100123456").dropped).toEqual(["<root>"]);
    expect(validateAuditMetadata("auth.sign_in", ["x"]).dropped).toEqual(["<root>"]);
  });

  it("ignores inherited properties such as __proto__ or toString", () => {
    const input = JSON.parse('{"__proto__": {"method": "password"}, "toString": "x"}');
    expect(validateAuditMetadata("auth.sign_in", input).data).toEqual({});
  });
});

describe("portal sign-in metadata (issue #43)", () => {
  it("keeps the method, the reason and a masked recipient", () => {
    expect(
      validateAuditMetadata("portal.sign_in_failed", {
        reason: "phone_conflict",
        method: "otp_sms",
        recipientMasked: "*******123",
      }),
    ).toEqual({ data: { reason: "phone_conflict", method: "otp_sms", recipientMasked: "*******123" }, dropped: [] });
    expect(validateAuditMetadata("portal.sign_in", { method: "otp_zalo", recipientMasked: "*******001" }).dropped).toEqual([]);
  });

  it("drops an unmasked phone, a staff-only method value and anything on sign-out", () => {
    const { data, dropped } = validateAuditMetadata("portal.sign_in", {
      method: "one_time_code",
      recipientMasked: "0100123456",
    });
    expect(data).toEqual({});
    expect(dropped.sort()).toEqual(["method", "recipientMasked"]);
    expect(validateAuditMetadata("portal.sign_out", { recipientMasked: "*******123" }).dropped).toEqual(["recipientMasked"]);
  });
});

describe("portal phone move and detach metadata (issue #64)", () => {
  it("keeps masked old and new phones only", () => {
    expect(
      validateAuditMetadata("portal.phone_moved", {
        method: "otp_sms",
        previousMasked: "*******456",
        recipientMasked: "*******123",
      }),
    ).toEqual({ data: { method: "otp_sms", previousMasked: "*******456", recipientMasked: "*******123" }, dropped: [] });
    expect(validateAuditMetadata("portal.account_detached", { previousMasked: "*******123" })).toEqual({
      data: { previousMasked: "*******123" },
      dropped: [],
    });
  });

  it("drops unmasked phones and keys the action does not list", () => {
    const moved = validateAuditMetadata("portal.phone_moved", { previousMasked: "0100456456", recipientMasked: "*******123" });
    expect(moved).toEqual({ data: { recipientMasked: "*******123" }, dropped: ["previousMasked"] });
    const detached = validateAuditMetadata("portal.account_detached", { previousMasked: "*******123", recipientMasked: "*******123" });
    expect(detached.dropped).toEqual(["recipientMasked"]);
  });
});

describe("portal link sign-in metadata (issue #79)", () => {
  it("keeps the method portal_link and the masked phone only; no token, hash or path", () => {
    expect(
      validateAuditMetadata("portal.link_sign_in", {
        method: "portal_link",
        recipientMasked: "*******123",
        token: "Xy7mauXy7mauXy7mauXy7mauXy7mauXy7mauXy7mauX",
        tokenHash: "ab".repeat(32),
        targetPath: "/portal/learning",
      }),
    ).toEqual({
      data: { method: "portal_link", recipientMasked: "*******123" },
      dropped: ["token", "tokenHash", "targetPath"],
    });
    expect(validateAuditMetadata("portal.link_sign_in", { method: "otp_sms", recipientMasked: "0100456123" })).toEqual({
      data: {},
      dropped: ["method", "recipientMasked"],
    });
  });
});

describe("import commit metadata (issue #28)", () => {
  const jobId = "3f2a1c4e-0000-4000-8000-000000000001";

  it("keeps the commit counts and drops anything else", () => {
    const counts = { created: 3, filled: 1, skipped: 2, familiesCreated: 2, familiesReused: 1, lookups: 4 };
    expect(validateAuditMetadata("import.committed", { ...counts, guardiansCreated: 2 })).toEqual({
      data: counts,
      dropped: ["guardiansCreated"],
    });
    expect(validateAuditMetadata("import.committed", { created: -1 }).dropped).toEqual(["created"]);
  });

  it("keeps the job id and the names of filled fields, never values or unknown fields", () => {
    expect(validateAuditMetadata("import.student_filled", { importJobId: jobId, fields: ["school", "phone"] })).toEqual({
      data: { importJobId: jobId, fields: ["school", "phone"] },
      dropped: [],
    });
    const bad = validateAuditMetadata("import.student_filled", {
      importJobId: "job-1",
      fields: ["school", "0912345678"],
      school: "Trường Mẫu",
    });
    expect(bad.data).toEqual({});
    expect(bad.dropped.sort()).toEqual(["fields", "importJobId", "school"]);
    expect(validateAuditMetadata("import.student_filled", { fields: [] }).dropped).toEqual(["fields"]);
    expect(validateAuditMetadata("import.student_filled", { fields: ["school", "school"] }).dropped).toEqual(["fields"]);
  });
});

describe("course metadata (issue #29)", () => {
  it("keeps the branch count, the changed field names and the old and new fee", () => {
    expect(validateAuditMetadata("course.created", { branchCount: 2 })).toEqual({ data: { branchCount: 2 }, dropped: [] });
    expect(validateAuditMetadata("course.updated", { fields: ["name", "branches", "status"] })).toEqual({
      data: { fields: ["name", "branches", "status"] },
      dropped: [],
    });
    expect(validateAuditMetadata("course.fee_changed", { oldFeeVnd: 3_000_000, newFeeVnd: 3_500_000 })).toEqual({
      data: { oldFeeVnd: 3_000_000, newFeeVnd: 3_500_000 },
      dropped: [],
    });
    expect(validateAuditMetadata("course.fee_changed", { oldFeeVnd: null, newFeeVnd: 0 }).data).toEqual({
      oldFeeVnd: null,
      newFeeVnd: 0,
    });
  });

  it("drops field values, unknown or repeated field names, and fees that are not whole VND", () => {
    expect(validateAuditMetadata("course.updated", { fields: ["name"], name: "Tiếng Anh" }).dropped).toEqual(["name"]);
    expect(validateAuditMetadata("course.updated", { fields: ["fee"] }).dropped).toEqual(["fields"]);
    expect(validateAuditMetadata("course.updated", { fields: ["name", "name"] }).dropped).toEqual(["fields"]);
    expect(validateAuditMetadata("course.updated", { fields: [] }).dropped).toEqual(["fields"]);
    const { data, dropped } = validateAuditMetadata("course.fee_changed", { oldFeeVnd: 1.5, newFeeVnd: -1 });
    expect(data).toEqual({});
    expect(dropped.sort()).toEqual(["newFeeVnd", "oldFeeVnd"]);
    expect(validateAuditMetadata("course.fee_changed", { newFeeVnd: "3000000" }).dropped).toEqual(["newFeeVnd"]);
  });
});

describe("enrolment.created metadata (issue #34)", () => {
  const ids = {
    studentId: "3f2a1c4e-0000-4000-8000-000000000001",
    courseId: "3f2a1c4e-0000-4000-8000-000000000002",
    salespersonUserId: "3f2a1c4e-0000-4000-8000-000000000003",
  };

  it("keeps ids, amounts, the reason code and the previous status, through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const input = {
      ...ids,
      purchasedCount: 24,
      startDate: "2027-01-04",
      priceSet: true,
      listPriceVnd: 6_000_000,
      agreedPriceVnd: 5_400_000,
      priceOverridden: true,
      reasonCode: "agreed_discount",
      previousStatus: "lead",
      duplicateOverridden: false,
    };
    const v = validateAuditMetadata("enrolment.created", input);
    expect(v).toEqual({ data: input, dropped: [] });
    expect(sanitizeAuditMetadata(v.data)).toEqual({ data: input, dropped: [] });
  });

  it("allows null counts and prices, and drops free-text reasons, floats and the old key names", () => {
    const { data, dropped } = validateAuditMetadata("enrolment.created", {
      ...ids,
      salespersonUserId: null,
      purchasedCount: null,
      listPriceVnd: null,
      agreedPriceVnd: 1_500_000.5,
      reasonCode: "khách quen",
      sessionsPurchased: 24,
      previousStudentStatus: "lead",
    });
    expect(data).toEqual({ ...ids, salespersonUserId: null, purchasedCount: null, listPriceVnd: null });
    expect(dropped.sort()).toEqual(["agreedPriceVnd", "previousStudentStatus", "reasonCode", "sessionsPurchased"]);
  });
});

describe("portal absence metadata (issue #97)", () => {
  const id = "00000000-0000-4000-8000-000000000097";
  it("keeps the source and the portal account, never the reason", () => {
    const r = validateAuditMetadata("absence.recorded", {
      studentId: id,
      fromDate: "2027-01-04",
      toDate: "2027-01-05",
      mergedCount: 0,
      mergedIds: [],
      lessonCount: 2,
      source: "portal",
      portalAccountId: id,
      reason: "Bé bị sốt (mẫu)",
    });
    expect(r.data).toEqual({
      studentId: id,
      fromDate: "2027-01-04",
      toDate: "2027-01-05",
      mergedCount: 0,
      mergedIds: [],
      lessonCount: 2,
      source: "portal",
      portalAccountId: id,
    });
    expect(r.dropped).toEqual(["reason"]);
  });

  it("drops an unknown source and a malformed account id", () => {
    const r = validateAuditMetadata("absence.recorded", { source: "sms", portalAccountId: "acc-1" });
    expect(r.data).toEqual({});
    expect(r.dropped).toEqual(["source", "portalAccountId"]);
  });
});

describe("enrolment.transferred lead flags (issue #122)", () => {
  it("keeps enquiryMoved and enquiryUnassigned through both layers and drops non-booleans", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const id = "3f2a1c4e-0000-4000-8000-000000000001";
    const input = {
      fromEnrolmentId: id,
      toEnrolmentId: id,
      kind: "branch",
      toBranchId: id,
      courseId: id,
      carriedVnd: 1_000_000,
      releasedVnd: 0,
      transferOn: "2027-01-04",
      carriedCount: null,
      enquiryMoved: true,
      enquiryUnassigned: false,
    };
    const v = validateAuditMetadata("enrolment.transferred", input);
    expect(v).toEqual({ data: input, dropped: [] });
    expect(sanitizeAuditMetadata(v.data)).toEqual({ data: input, dropped: [] });
    expect(validateAuditMetadata("enrolment.transferred", { ...input, enquiryMoved: "yes" }).dropped).toEqual(["enquiryMoved"]);
  });
});

describe("lead pipeline metadata (issue #108)", () => {
  const id = "3f2a1c4e-0000-4000-8000-000000000001";

  it("keeps lead.created, lead.moved and lead.list_viewed through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      ["lead.created", { stage: "enquiry", sourceId: id, assignedUserId: null, followUpSet: true, memoSet: false, assignment: "none" }],
      [
        "lead.moved",
        { eventId: id, fromStage: "enquiry", toStage: "lost", lostReason: "price", automatic: false, memoSet: true, followUpChanged: false },
      ],
      ["lead.moved", { eventId: id, fromStage: "trial", toStage: "enrolled", lostReason: null, automatic: true, memoSet: false, followUpChanged: false }],
      ["lead.list_viewed", { rows: 12, view: "board", filtered: false }],
    ] as const;
    for (const [action, input] of cases) {
      const v = validateAuditMetadata(action, input);
      expect(v, action).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data), action).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops names, phones, the note text and unknown stages or reasons", () => {
    const r = validateAuditMetadata("lead.created", {
      stage: "won",
      studentFullName: "Nguyễn Văn An",
      guardianPhone: "0901234567",
      note: "Gọi lại sau",
      memoSet: true,
    });
    expect(r.data).toEqual({ memoSet: true });
    expect(r.dropped.sort()).toEqual(["guardianPhone", "note", "stage", "studentFullName"]);
    expect(validateAuditMetadata("lead.moved", { lostReason: "too_far" }).dropped).toEqual(["lostReason"]);
    expect(validateAuditMetadata("lead.list_viewed", { view: "table" }).dropped).toEqual(["view"]);
  });
});

describe("lead assignment metadata (issue #109)", () => {
  const id = "3f2a1c4e-0000-4000-8000-000000000001";
  const id2 = "3f2a1c4e-0000-4000-8000-000000000002";

  it("keeps lead.assigned and lead.created's assignment through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      ["lead.assigned", { eventId: id, fromUserId: id, toUserId: id2, mode: "manual", memoSet: true }],
      ["lead.assigned", { eventId: id, fromUserId: id, toUserId: null, mode: "manual", memoSet: false }],
      ["lead.assigned", { eventId: id, fromUserId: null, toUserId: id2, mode: "round_robin", memoSet: false }],
      ["lead.assigned", { eventId: id, fromUserId: null, toUserId: id2, mode: "take", memoSet: false }],
      ["lead.assigned", { eventId: id, fromUserId: id, toUserId: null, mode: "transfer", memoSet: false }],
      ["lead.created", { stage: "enquiry", sourceId: null, assignedUserId: id2, followUpSet: false, memoSet: false, assignment: "round_robin" }],
      ["lead.created", { stage: "enquiry", sourceId: null, assignedUserId: id2, followUpSet: false, memoSet: false, assignment: "self" }],
      ["lead.created", { stage: "enquiry", sourceId: null, assignedUserId: id2, followUpSet: false, memoSet: false, assignment: "chosen" }],
    ] as const;
    for (const [action, input] of cases) {
      const v = validateAuditMetadata(action, input);
      expect(v, action).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data), action).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops unknown modes, names and the note text", () => {
    const r = validateAuditMetadata("lead.assigned", {
      eventId: id,
      mode: "steal",
      toUserFullName: "Trần Thị Bình",
      note: "Chuyển cho chị Bình",
      memoSet: true,
    });
    expect(r.data).toEqual({ eventId: id, memoSet: true });
    expect(r.dropped.sort()).toEqual(["mode", "note", "toUserFullName"]);
    expect(validateAuditMetadata("lead.created", { assignment: "auto" }).dropped).toEqual(["assignment"]);
  });
});

describe("finance report export metadata (issue #270, migration 0070)", () => {
  const branch = "3f2a1c4e-0000-4000-8000-000000000003";

  it("keeps both reports' keys through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      { report: "earned_outstanding", month: "2026-01", rows: 4, truncated: false, branchCount: 2 },
      { report: "cash_collected", month: "2026-01", toMonth: "2026-03", rows: 0, truncated: true, branchCount: 1 },
      { report: "promotion_usage", part: "referrals", month: "2026-01", toMonth: "2026-03", rows: 3, truncated: false, branchCount: 2 },
      { report: "owner_comparison", month: "2026-11", rows: 1, truncated: false, branchCount: 2 },
      { report: "owner_comparison", month: "2026-11", by: "level", rows: 4, truncated: false, branchCount: 2 },
    ] as const;
    for (const input of cases) {
      const v = validateAuditMetadata("finance_report.exported", input);
      expect(v).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data)).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops amounts, names, ledger filters and unknown reports", () => {
    const r = validateAuditMetadata("finance_report.exported", {
      report: "payroll",
      month: "2026-13",
      totalVnd: 1000000,
      branchName: "Chi nhánh 1",
      courseId: branch,
      rows: 3,
    });
    expect(r.data).toEqual({ rows: 3 });
    expect(r.dropped.sort()).toEqual(["branchName", "courseId", "month", "report", "totalVnd"]);
  });

  it("no longer takes the report keys on ledger.exported (the tuition ledger only)", () => {
    const r = validateAuditMetadata("ledger.exported", { report: "earned_outstanding", month: "2026-01", toMonth: "2026-02", rows: 1 });
    expect(r.data).toEqual({ rows: 1 });
    expect(r.dropped.sort()).toEqual(["month", "report", "toMonth"]);
  });
});

describe("renewal metadata (issue #127)", () => {
  const id = "3f2a1c4e-0000-4000-8000-000000000001";
  const id2 = "3f2a1c4e-0000-4000-8000-000000000002";

  it("keeps every renewal action's metadata through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      ["renewal_rule.saved", { courseId: id, daysBeforeEnd: 14, leftThreshold: null, nextCourseId: id2, created: true }],
      ["renewal_rule.saved", { courseId: id, daysBeforeEnd: null, leftThreshold: 3, nextCourseId: null, created: false }],
      ["renewal_rule.deleted", { courseId: id, daysBeforeEnd: null, leftThreshold: 3, nextCourseId: null }],
      ["renewal.list_viewed", { rows: 25, filtered: true }],
      ["renewal.created", { enrolmentId: id, dueOn: "2026-12-09", dueReason: "sessions_left", salespersonUserId: id2, nextCourseId: null }],
      ["renewal.renewed", { enrolmentId: id, renewedEnrolmentId: id2, automatic: true }],
      ["renewal.marked_lost", { enrolmentId: id, lostReason: "other", memoSet: true }],
      ["renewal.reopened", { enrolmentId: id, fromStatus: "renewed", automatic: false, detachedEnrolmentId: id2 }],
      ["renewal.reopened", { enrolmentId: id, fromStatus: "lost", automatic: false, detachedEnrolmentId: null }],
      ["renewal.closed", { enrolmentId: id }],
      ["renewal.contacted", { enrolmentId: id, memoSet: true, taskDone: false }],
      ["renewal.updated", { enrolmentId: id, fields: ["nextCourseId", "salespersonUserId"], nextCourseId: id2, salespersonUserId: null }],
    ] as const;
    for (const [action, input] of cases) {
      const v = validateAuditMetadata(action, input);
      expect(v, action).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data), action).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops the note text, names, unknown reasons and out-of-range thresholds", () => {
    const r = validateAuditMetadata("renewal.marked_lost", {
      enrolmentId: id,
      lostReason: "too_far",
      lostNote: "Gia đình chuyển nhà",
      studentFullName: "Học Viên Mẫu (mẫu)",
      memoSet: true,
    });
    expect(r.data).toEqual({ enrolmentId: id, memoSet: true });
    expect(r.dropped.sort()).toEqual(["lostNote", "lostReason", "studentFullName"]);
    expect(validateAuditMetadata("renewal_rule.saved", { daysBeforeEnd: 0 }).dropped).toEqual(["daysBeforeEnd"]);
    expect(validateAuditMetadata("renewal.reopened", { fromStatus: "closed" }).dropped).toEqual(["fromStatus"]);
    expect(validateAuditMetadata("renewal.updated", { fields: ["status"] }).dropped).toEqual(["fields"]);
  });
});

describe("pay_rate.* metadata (#141, migration 0089)", () => {
  const teacherId = "3f2a1c4e-0000-4000-8000-000000000011";
  const courseId = "3f2a1c4e-0000-4000-8000-000000000012";

  it("keeps scope, ids, units, whole-đồng amounts and days", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      ["pay_rate.created", { teacherId, scope: "course", courseId, unit: "per_hour", amountVnd: 250000, effectiveFrom: "2027-01-01", allBranches: true, branchCount: 2 }],
      ["pay_rate.changed", { teacherId, scope: "general", courseId: null, previousUnit: "per_session", unit: "per_hour", previousAmountVnd: 200000, amountVnd: 210000, previousEffectiveFrom: "2027-01-01", effectiveFrom: "2027-02-01" }],
      ["pay_rate.deleted", { teacherId, scope: "level", courseId: null, unit: "per_session", amountVnd: 300000, effectiveFrom: "2027-03-01" }],
    ] as const;
    for (const [action, input] of cases) {
      const v = validateAuditMetadata(action, input);
      expect(v, action).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data), action).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops the level's text, names, fractional amounts and unknown units or scopes", () => {
    const r = validateAuditMetadata("pay_rate.created", {
      teacherId,
      scope: "level",
      level: "IELTS 6.5",
      teacherName: "Giáo Viên Mẫu (mẫu)",
      unit: "per_month",
      amountVnd: 1500.5,
      effectiveFrom: "2027-01-01",
    });
    expect(r.data).toEqual({ teacherId, scope: "level", effectiveFrom: "2027-01-01" });
    expect(r.dropped.sort()).toEqual(["amountVnd", "level", "teacherName", "unit"]);
    expect(validateAuditMetadata("pay_rate.deleted", { scope: "branch" }).dropped).toEqual(["scope"]);
  });
});

describe("payroll_period.* and pay_statement.* metadata (#142, migration 0093)", () => {
  const periodId = "3f2a1c4e-0000-4000-8000-000000000021";
  const teacherId = "3f2a1c4e-0000-4000-8000-000000000022";
  const built = {
    periodId,
    teacherId,
    scope: "period",
    taughtLineCount: 8,
    unpricedLineCount: 1,
    adjustmentLineCount: 1,
    unpaidTaughtCount: 0,
    totalVnd: -50000,
    version: 2,
  } as const;

  it("keeps days, statuses, ids, counts and (signed) totals", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const cases = [
      ["payroll_period.created", { startsOn: "2027-01-01", endsOn: "2027-01-31" }],
      ["payroll_period.status_changed", { startsOn: "2027-01-01", endsOn: "2027-01-31", previousStatus: "open", status: "in_review" }],
      ["payroll_period.deleted", { startsOn: "2027-01-01", endsOn: "2027-01-31" }],
      ["pay_statement.built", built],
      ["pay_statement.rebuilt", { ...built, scope: "teacher" }],
      ["pay_statement.discarded", { periodId, teacherId, reason: "empty", lineCount: 0, totalVnd: 0 }],
    ] as const;
    for (const [action, input] of cases) {
      const v = validateAuditMetadata(action, input);
      expect(v, action).toEqual({ data: input, dropped: [] });
      expect(sanitizeAuditMetadata(v.data), action).toEqual({ data: input, dropped: [] });
    }
  });

  it("drops names, notes, unknown statuses, scopes and reasons, and fractional amounts", () => {
    const r = validateAuditMetadata("pay_statement.built", {
      ...built,
      teacherName: "Giáo Viên Mẫu (mẫu)",
      note: "Thưởng (mẫu)",
      scope: "branch",
      totalVnd: 10.5,
    });
    expect(r.dropped.sort()).toEqual(["note", "scope", "teacherName", "totalVnd"]);
    expect(validateAuditMetadata("payroll_period.status_changed", { status: "closed" }).dropped).toEqual(["status"]);
    expect(validateAuditMetadata("pay_statement.discarded", { reason: "stale" }).dropped).toEqual(["reason"]);
  });
});

describe("pay_statement approval, adjustment and export metadata (#143, migration 0097)", () => {
  const periodId = "00000000-0000-4000-8000-000000000001";
  const teacherId = "00000000-0000-4000-8000-000000000002";
  const lineId = "00000000-0000-4000-8000-000000000003";

  it("keeps ids, kinds, counts and signed VND", () => {
    for (const [action, input] of [
      ["pay_statement.approved", { periodId, teacherId, lineCount: 9, taughtLineCount: 8, adjustmentLineCount: 1, totalVnd: -20000, version: 3 }],
      ["pay_statement.adjustment_added", { periodId, teacherId, lineId, kind: "deduction", amountVnd: -50000, correctsLineId: null, statementCreated: true, statementDiscarded: false, version: 1 }],
      ["pay_statement.adjustment_removed", { periodId, teacherId, lineId, kind: "bonus", amountVnd: 100000, correctsLineId: null, statementCreated: false, statementDiscarded: true }],
      ["pay_statement.exported", { format: "xlsx", scope: "period", periodId, teacherId: null, statementCount: 4, lineCount: 30, includesDraft: true, branchCount: 2 }],
      ["pay_statement.exported", { format: "pdf", scope: "statement", periodId, teacherId, statementCount: 1, lineCount: 8, includesDraft: false, branchCount: 2 }],
    ] as const) {
      const r = validateAuditMetadata(action, input);
      expect(r.dropped, action).toEqual([]);
      expect(r.data, action).toEqual(input);
    }
  });

  it("drops the note, names and unknown kinds", () => {
    const r = validateAuditMetadata("pay_statement.adjustment_added", { periodId, teacherId, lineId, kind: "gift", note: "Thưởng (mẫu)", teacherName: "x", amountVnd: 1.5 });
    expect(r.dropped.sort()).toEqual(["amountVnd", "kind", "note", "teacherName"].sort());
    expect(r.data).toEqual({ periodId, teacherId, lineId });
  });
});

describe("audit log viewer metadata (issue #180)", () => {
  const id = "3f2a1c4e-0000-4000-8000-000000000001";
  const id2 = "3f2a1c4e-0000-4000-8000-000000000002";

  it("keeps the filters and paging through both layers", async () => {
    const { sanitizeAuditMetadata } = await import("./sanitize");
    const input = { userId: id, action: "payment.recorded", from: "2027-01-01", to: "2027-01-31", branchId: id2, paged: true };
    const v = validateAuditMetadata("audit_log.viewed", input);
    expect(v).toEqual({ data: input, dropped: [] });
    expect(sanitizeAuditMetadata(v.data)).toEqual({ data: input, dropped: [] });
  });

  it("drops the cursor, a free-text search, figures and unknown actions", () => {
    const r = validateAuditMetadata("audit_log.viewed", {
      cursor: "2027-01-31T10:00:00Z|abc",
      search: "Nguyễn",
      rows: 50,
      amountVnd: 1_000_000,
      action: "audit.free_text",
      from: "31/01/2027",
      paged: false,
    });
    expect(r.data).toEqual({ paged: false });
    expect(r.dropped.sort()).toEqual(["action", "amountVnd", "cursor", "from", "rows", "search"]);
  });

  it("keeps a class test sheet's top score as canonical decimal text and drops a float", () => {
    const base = { classId: "00000000-0000-4000-8000-000000000001", kind: "mid_course", assessedOn: "2027-01-31" };
    expect(validateAuditMetadata("class_assessment.created", { ...base, maxScore: "7.50" }).data).toMatchObject({ maxScore: "7.50" });
    expect(validateAuditMetadata("class_assessment.created", { ...base, maxScore: 7.5 }).dropped).toEqual(["maxScore"]);
    expect(validateAuditMetadata("class_assessment.created", { ...base, maxScore: "0.00" }).dropped).toEqual(["maxScore"]);
  });
});

describe("owner overview list metadata (issue #158)", () => {
  it("student.list_viewed keeps the optional list code and drops anything else", () => {
    expect(validateAuditMetadata("student.list_viewed", { rows: 3, searched: false, list: "makeup_credits" })).toEqual({ data: { rows: 3, searched: false, list: "makeup_credits" }, dropped: [] });
    expect(validateAuditMetadata("student.list_viewed", { rows: 3, searched: false, list: "portal_sign_ins" }).dropped).toEqual([]);
    expect(validateAuditMetadata("student.list_viewed", { rows: 3, searched: false }).dropped).toEqual([]);
    expect(validateAuditMetadata("student.list_viewed", { rows: 3, searched: false, list: "Nguyen Van A" }).dropped).toEqual(["list"]);
  });

  it("student_report.list_viewed keeps consent: missing only", () => {
    const base = { kind: "active", month: "2026-02", rows: 4, branchCount: 1 };
    expect(validateAuditMetadata("student_report.list_viewed", { ...base, consent: "missing" })).toEqual({ data: { ...base, consent: "missing" }, dropped: [] });
    expect(validateAuditMetadata("student_report.list_viewed", { ...base, consent: "granted" }).dropped).toEqual(["consent"]);
  });

  it("student_report.list_viewed keeps how a list from the course and level comparison was narrowed, never the level text (#505)", () => {
    const base = { kind: "left", month: "2026-02", rows: 4, branchCount: 1 };
    const course = "3f2a1c4e-0000-4000-8000-0000000000c1";
    expect(validateAuditMetadata("student_report.list_viewed", { ...base, narrowedBy: "course", courseId: course })).toEqual({ data: { ...base, narrowedBy: "course", courseId: course }, dropped: [] });
    expect(validateAuditMetadata("student_report.list_viewed", { ...base, narrowedBy: "level" })).toEqual({ data: { ...base, narrowedBy: "level" }, dropped: [] });
    expect(validateAuditMetadata("student_report.list_viewed", { ...base, narrowedBy: "level", level: "a1" }).dropped).toEqual(["level"]);
  });
});
