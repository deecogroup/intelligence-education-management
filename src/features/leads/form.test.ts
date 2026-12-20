import { describe, expect, it } from "vitest";
import {
  addDaysIso,
  assignLeadSchema,
  createLeadSchema,
  fieldErrors,
  hasLeadFilters,
  leadListQuery,
  moveLeadSchema,
  parseLeadListParams,
} from "./form";

const UUID = "00000000-0000-4000-8000-000000000001";
const valid = {
  studentFullName: "  Nguyễn  Văn A ",
  guardian: {
    fullName: "Phụ huynh A",
    phone: "0912 345 678",
    relationship: "",
  },
  branchId: UUID,
  leadSourceId: UUID,
};

describe("createLeadSchema", () => {
  it("tidies the input and defaults the optional fields", () => {
    const r = createLeadSchema.parse(valid);
    expect(r.studentFullName).toBe("Nguyễn Văn A");
    expect(r.guardian).toEqual({
      fullName: "Phụ huynh A",
      phone: "0912345678",
      relationship: "other",
    });
    expect(r).toMatchObject({
      learningGoal: null,
      note: null,
      nextFollowUpDate: null,
      overrideDuplicate: false,
    });
  });

  it("keeps a chosen relationship, a trimmed note and a follow-up date; empty text becomes null", () => {
    const r = createLeadSchema.parse({
      ...valid,
      guardian: { ...valid.guardian, relationship: "mother" },
      note: "  Hỏi lớp tối \n thứ ba ",
      learningGoal: "  ",
      nextFollowUpDate: "2027-01-05",
    });
    expect(r.guardian.relationship).toBe("mother");
    expect(r.note).toBe("Hỏi lớp tối \n thứ ba");
    expect(r.learningGoal).toBeNull();
    expect(r.nextFollowUpDate).toBe("2027-01-05");
  });

  it("reports field errors as codes, parent fields as guardian.<field>", () => {
    const r = createLeadSchema.safeParse({
      ...valid,
      studentFullName: "",
      leadSourceId: "",
      guardian: { fullName: "", phone: "12", relationship: "x" },
      note: "n".repeat(1001),
      nextFollowUpDate: "2027-02-31",
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(fieldErrors(r.error)).toEqual({
      studentFullName: "validation.required",
      leadSourceId: "validation.required",
      "guardian.fullName": "validation.required",
      "guardian.phone": "students.invalid_phone",
      "guardian.relationship": "validation.invalid",
      note: "validation.too_long",
      nextFollowUpDate: "students.invalid_date",
    });
  });

  it("requires the source and the parent phone, and refuses unknown keys", () => {
    expect(
      createLeadSchema.safeParse({ ...valid, leadSourceId: undefined }).success,
    ).toBe(false);
    expect(
      createLeadSchema.safeParse({
        ...valid,
        guardian: { fullName: "A", relationship: "" },
      }).success,
    ).toBe(false);
    expect(
      createLeadSchema.safeParse({ ...valid, dateOfBirth: "2015-01-01" })
        .success,
    ).toBe(false);
  });
});

describe("moveLeadSchema", () => {
  const base = { studentId: UUID, version: "3", toStage: "trial" };
  it("coerces the version and normalises an empty reason and note", () => {
    const r = moveLeadSchema.parse({ ...base, lostReason: "", note: "  " });
    expect(r).toMatchObject({ version: 3, lostReason: null, note: null });
    expect("nextFollowUpDate" in r && r.nextFollowUpDate).toBeFalsy();
  });
  it("tells unchanged (undefined) from cleared (empty or null) and set", () => {
    expect(moveLeadSchema.parse(base).nextFollowUpDate).toBeUndefined();
    expect(
      moveLeadSchema.parse({ ...base, nextFollowUpDate: "" }).nextFollowUpDate,
    ).toBeNull();
    expect(
      moveLeadSchema.parse({ ...base, nextFollowUpDate: null })
        .nextFollowUpDate,
    ).toBeNull();
    expect(
      moveLeadSchema.parse({ ...base, nextFollowUpDate: "2027-03-01" })
        .nextFollowUpDate,
    ).toBe("2027-03-01");
  });
  it("accepts only known stages and lost reasons, and version 1 or more", () => {
    expect(moveLeadSchema.safeParse({ ...base, toStage: "won" }).success).toBe(
      false,
    );
    expect(
      moveLeadSchema.safeParse({ ...base, lostReason: "boredom" }).success,
    ).toBe(false);
    expect(moveLeadSchema.safeParse({ ...base, version: 0 }).success).toBe(
      false,
    );
    expect(
      moveLeadSchema.parse({ ...base, toStage: "lost", lostReason: "price" })
        .lostReason,
    ).toBe("price");
  });
});

describe("addDaysIso", () => {
  it("adds calendar days across months and years", () => {
    expect(addDaysIso("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysIso("2027-03-01", -1)).toBe("2027-02-28");
  });
});

describe("pipeline URL state", () => {
  it("defaults to the board and drops malformed values", () => {
    expect(parseLeadListParams({})).toEqual({
      view: "board",
      branchId: null,
      assigned: null,
      sourceId: null,
      created: null,
      followUp: null,
      stage: null,
      page: 1,
    });
    expect(
      parseLeadListParams({
        view: "kanban",
        branch: "x",
        assigned: "x",
        source: "x",
        created: "2026-13",
        followUp: "x",
        stage: "x",
        page: "-2",
      }),
    ).toEqual(parseLeadListParams({}));
  });
  it("reads the list view and its filters", () => {
    const p = parseLeadListParams({
      view: "list",
      branch: UUID.toUpperCase(),
      assigned: "unassigned",
      source: UUID,
      created: "2026-11",
      followUp: "overdue",
      stage: "lost",
      page: "3",
    });
    expect(p).toEqual({
      view: "list",
      branchId: UUID,
      assigned: "unassigned",
      sourceId: UUID,
      created: "2026-11",
      followUp: "overdue",
      stage: "lost",
      page: 3,
    });
    expect(parseLeadListParams({ assigned: "me" }).assigned).toBe("me");
    expect(parseLeadListParams({ assigned: UUID }).assigned).toBe(UUID);
    expect(hasLeadFilters(p)).toBe(true);
    expect(
      hasLeadFilters(parseLeadListParams({ view: "list", page: "2" })),
    ).toBe(false);
  });
  it("keeps the created month in the query (#157)", () => {
    expect(leadListQuery({ view: "list", created: "2026-11", stage: "enrolled" })).toBe("?view=list&created=2026-11&stage=enrolled");
    expect(hasLeadFilters(parseLeadListParams({ created: "2026-11" }))).toBe(true);
  });
  it("builds a query without defaults, and round-trips", () => {
    expect(leadListQuery({})).toBe("");
    expect(leadListQuery({ view: "board", page: 1 })).toBe("");
    const p = parseLeadListParams({
      view: "list",
      assigned: "me",
      followUp: "today",
      stage: "trial",
      page: "2",
    });
    expect(
      parseLeadListParams(
        Object.fromEntries(new URLSearchParams(leadListQuery(p))),
      ),
    ).toEqual(p);
  });
});

describe("assignLeadSchema and the assignee option (#109)", () => {
  it("accepts a user, null (unassign) or auto, trims the note, rejects the rest", () => {
    const base = { studentId: UUID, version: 2 };
    expect(assignLeadSchema.parse({ ...base, userId: UUID, note: "  Xin chào " })).toMatchObject({ userId: UUID, note: "Xin chào" });
    expect(assignLeadSchema.parse({ ...base, userId: null }).note).toBeNull();
    expect(assignLeadSchema.parse({ ...base, userId: "auto", note: "" }).note).toBeNull();
    expect(assignLeadSchema.safeParse({ ...base, userId: "someone" }).success).toBe(false);
    expect(assignLeadSchema.safeParse({ ...base }).success).toBe(false);
    expect(assignLeadSchema.safeParse({ ...base, userId: null, note: "x".repeat(1001) }).success).toBe(false);
    expect(assignLeadSchema.safeParse({ ...base, userId: null, extra: 1 }).success).toBe(false);
    expect(assignLeadSchema.safeParse({ studentId: UUID, version: 0, userId: null }).success).toBe(false);
  });
  it("createLead's assignee is optional: auto or a uuid", () => {
    expect(createLeadSchema.parse({ ...valid }).assignee).toBeUndefined();
    expect(createLeadSchema.parse({ ...valid, assignee: "auto" }).assignee).toBe("auto");
    expect(createLeadSchema.parse({ ...valid, assignee: UUID }).assignee).toBe(UUID);
    expect(createLeadSchema.safeParse({ ...valid, assignee: "me" }).success).toBe(false);
  });
});
