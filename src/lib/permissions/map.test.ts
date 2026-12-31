import { describe, expect, it } from "vitest";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { NAV } from "@/components/shells/nav-config";
import { PERMISSION_KEY } from "@/lib/audit/metadata";
import {
  allowedBranchIdsFor,
  authorize,
  can,
  ForbiddenError,
  listFilter,
  PERMISSION_ACTIONS,
  PERMISSION_RESOURCES,
  PERMISSIONS,
  permissionKey,
  permissionScope,
  type PermissionAction,
  type PermissionContext,
  type PermissionResource,
} from "./map";
import { STAFF_SECTION_PERMISSIONS } from "./sections";

// Issue #6 AC 5: every role against tuition, teacher pay and commission, including denials.
// Branch X is the user's branch, Y is another branch of the same center.

const X = "00000000-0000-4000-8000-0000000000a1";
const Y = "00000000-0000-4000-8000-0000000000b2";
const ME = "00000000-0000-4000-8000-000000000101";
const SOMEONE_ELSE = "00000000-0000-4000-8000-000000000202";

const ctx = (role: StaffRole, branchIds: string[] = [X]): PermissionContext => ({
  tenantId: "00000000-0000-4000-8000-000000000000",
  userId: ME,
  role,
  // Owners are assigned every branch of the center (session.ts allowedBranchIds).
  branchIds: role === "owner" ? [X, Y] : branchIds,
});

type Expect = "yes" | "no" | "own";

/** roles.md, read as in 0006 §2 and defaults row 34. */
const EXPECTED: Record<"tuition" | "teacher_pay" | "commission", Record<PermissionAction, Record<StaffRole, Expect>>> = {
  tuition: {
    read: { owner: "yes", branch_manager: "yes", accountant: "yes", hr: "no", sales: "yes", teacher: "no" },
    write: { owner: "yes", branch_manager: "yes", accountant: "yes", hr: "no", sales: "yes", teacher: "no" },
  },
  teacher_pay: {
    read: { owner: "yes", branch_manager: "yes", accountant: "yes", hr: "yes", sales: "no", teacher: "own" },
    write: { owner: "yes", branch_manager: "no", accountant: "yes", hr: "yes", sales: "no", teacher: "no" },
  },
  commission: {
    read: { owner: "yes", branch_manager: "yes", accountant: "yes", hr: "no", sales: "own", teacher: "no" },
    write: { owner: "yes", branch_manager: "no", accountant: "yes", hr: "no", sales: "no", teacher: "no" },
  },
};

const cases = (Object.keys(EXPECTED) as (keyof typeof EXPECTED)[]).flatMap((resource) =>
  PERMISSION_ACTIONS.flatMap((action) =>
    STAFF_ROLES.map((role) => ({ resource, action, role, expected: EXPECTED[resource][action][role] })),
  ),
);

describe("restricted figures: tuition, teacher pay, commission", () => {
  it("covers every role, action and family", () => {
    expect(cases).toHaveLength(3 * 2 * 6);
  });

  it.each(cases)("$role $action $resource: $expected", ({ resource, action, role, expected }) => {
    const c = ctx(role);
    const subject = { subjectUserId: ME };
    const other = { subjectUserId: SOMEONE_ELSE };
    switch (expected) {
      case "yes":
        expect(can(c, action, resource, X)).toBe(true);
        expect(can(c, action, resource, X, other)).toBe(true);
        expect(can(c, action, resource)).toBe(true);
        expect(permissionScope(c, action, resource)).toBe(role === "owner" ? "all" : "branch");
        break;
      case "own":
        expect(can(c, action, resource, X, subject)).toBe(true);
        expect(can(c, action, resource, X, other)).toBe(false);
        expect(can(c, action, resource, X, { subjectUserId: null })).toBe(false);
        expect(permissionScope(c, action, resource)).toBe("own");
        break;
      case "no":
        expect(can(c, action, resource, X)).toBe(false);
        expect(can(c, action, resource, X, subject)).toBe(false);
        expect(can(c, action, resource)).toBe(false);
        expect(permissionScope(c, action, resource)).toBeNull();
        expect(() => authorize(c, action, resource, X)).toThrow(ForbiddenError);
        break;
    }
  });

  it.each(cases.filter((c) => c.expected !== "no" && c.role !== "owner"))(
    "$role $action $resource: refused for a branch they are not assigned to",
    ({ resource, action, role }) => {
      const c = ctx(role);
      expect(can(c, action, resource, Y, { subjectUserId: ME })).toBe(false);
      try {
        authorize(c, action, resource, Y, { subjectUserId: ME });
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ForbiddenError);
        expect(e).toMatchObject({ reason: "branch", branchId: Y, permission: `${resource}.${action}` });
      }
    },
  );

  it("owners reach every branch of the center, and nothing outside it", () => {
    for (const resource of ["tuition", "teacher_pay", "commission"] as const) {
      expect(can(ctx("owner"), "read", resource, X)).toBe(true);
      expect(can(ctx("owner"), "read", resource, Y)).toBe(true);
      expect(can(ctx("owner"), "read", resource, "00000000-0000-4000-8000-00000000ffff")).toBe(false);
    }
  });

  it("a user with no branch may do nothing branch-wide", () => {
    const c = ctx("accountant", []);
    expect(can(c, "read", "tuition")).toBe(false);
    expect(can(c, "read", "tuition", X)).toBe(false);
  });
});

describe("other resources", () => {
  const allowed = (resource: PermissionResource, action: PermissionAction) =>
    STAFF_ROLES.filter((role) => can(ctx(role), action, resource, X));

  it("students: office roles read; the accountant does not write (issue #33)", () => {
    expect(allowed("students", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("students", "write")).toEqual(["owner", "branch_manager", "sales"]);
  });

  it("enrolments (no prices): every role reads, office roles write", () => {
    expect(allowed("enrolments", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("enrolments", "write")).toEqual(["owner", "branch_manager", "sales"]);
  });

  it("classes: every role reads, owner, branch managers and sales plan", () => {
    expect(allowed("classes", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("classes", "write")).toEqual(["owner", "branch_manager", "sales"]);
  });

  it("import: owner, branch managers and sales; teacher, HR and accountant refused", () => {
    expect(allowed("import", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["teacher", "hr", "accountant"] as const) {
      expect(can(ctx(role), "write", "import")).toBe(false);
    }
    expect(can(ctx("sales"), "write", "import", Y)).toBe(false);
  });

  it("room_bookings (#107): every role reads (teachers their own); owner, branch managers and sales book", () => {
    expect(allowed("room_bookings", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("room_bookings", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["accountant", "hr", "teacher"] as const) expect(can(ctx(role), "write", "room_bookings")).toBe(false);
    expect(can(ctx("sales"), "write", "room_bookings", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "room_bookings", Y)).toBe(true);
  });

  it("placement tests (#165): owner, branch managers and sales book; the accountant and the assigned teacher read; HR nothing", () => {
    expect(allowed("placement_tests", "read")).toEqual(["owner", "branch_manager", "accountant", "sales", "teacher"]);
    expect(allowed("placement_tests", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["accountant", "hr", "teacher"] as const) expect(() => authorize(ctx(role), "write", "placement_tests", X), role).toThrow(ForbiddenError);
    expect(() => authorize(ctx("hr"), "read", "placement_tests", X)).toThrow(ForbiddenError);
    expect(can(ctx("sales"), "write", "placement_tests", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "placement_tests", Y)).toBe(true);
    // A teacher reads only the tests they lead: `own`, never decided by the map alone.
    expect(permissionScope(ctx("teacher"), "read", "placement_tests")).toBe("own");
    expect(() => authorize(ctx("teacher"), "read", "placement_tests", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "read", "placement_tests", X, { ownRows: true })).not.toThrow();
  });

  it("placement results (#165): the assigned teacher enters their own result besides owner, branch managers and sales; HR and the accountant do not write", () => {
    expect(allowed("placement_results", "read")).toEqual(["owner", "branch_manager", "accountant", "sales", "teacher"]);
    expect(allowed("placement_results", "write")).toEqual(["owner", "branch_manager", "sales", "teacher"]);
    for (const role of ["accountant", "hr"] as const) expect(() => authorize(ctx(role), "write", "placement_results", X, { ownRows: true }), role).toThrow(ForbiddenError);
    expect(permissionScope(ctx("teacher"), "write", "placement_results")).toBe("own");
    expect(() => authorize(ctx("teacher"), "write", "placement_results", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "write", "placement_results", X, { ownRows: true })).not.toThrow();
    expect(can(ctx("teacher"), "write", "placement_results", Y)).toBe(false);
  });

  it("AI lesson summary draft (#138): only the session's teacher or substitute writes it, nobody reads it", () => {
    expect(allowed("lesson_summary", "read")).toEqual([]);
    expect(allowed("lesson_summary", "write")).toEqual(["teacher"]);
    for (const role of ["owner", "branch_manager", "accountant", "sales", "hr"] as const) {
      expect(() => authorize(ctx(role), "write", "lesson_summary", X, { ownRows: true }), role).toThrow(ForbiddenError);
    }
    expect(permissionScope(ctx("teacher"), "write", "lesson_summary")).toBe("own");
    expect(() => authorize(ctx("teacher"), "write", "lesson_summary", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "write", "lesson_summary", X, { ownRows: true })).not.toThrow();
    expect(can(ctx("teacher"), "write", "lesson_summary", Y)).toBe(false);
  });

  it("make-up scheduling (#126): owner, branch managers and sales schedule; teachers only mark their own separate lessons", () => {
    expect(allowed("makeup_scheduling", "read")).toEqual(["owner", "branch_manager", "sales"]);
    expect(allowed("makeup_scheduling", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["accountant", "hr", "teacher"] as const) expect(() => authorize(ctx(role), "write", "makeup_scheduling", X), role).toThrow(ForbiddenError);
    expect(can(ctx("sales"), "write", "makeup_scheduling", X)).toBe(true);
    expect(can(ctx("sales"), "write", "makeup_scheduling", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "makeup_scheduling", Y)).toBe(true);
    expect(allowed("makeup_booking_marks", "write")).toEqual(["owner", "branch_manager", "teacher"]);
    expect(allowed("makeup_booking_marks", "read")).toEqual(["owner", "branch_manager", "teacher"]);
    for (const role of ["accountant", "hr", "sales"] as const) expect(() => authorize(ctx(role), "read", "makeup_booking_marks", X), role).toThrow(ForbiddenError);
    // A teacher is refused unless the caller says the row is theirs (the definers decide per booking).
    expect(() => authorize(ctx("teacher"), "write", "makeup_booking_marks", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "write", "makeup_booking_marks", X, { ownRows: true })).not.toThrow();
  });

  it("schedule calendar (#140): office roles and HR read, nobody writes, teachers have none", () => {
    expect(allowed("schedule_calendar", "read")).toEqual(["owner", "branch_manager", "accountant", "sales", "hr"].sort((x, y) => STAFF_ROLES.indexOf(x as never) - STAFF_ROLES.indexOf(y as never)));
    expect(allowed("schedule_calendar", "write")).toEqual([]);
    expect(can(ctx("teacher"), "read", "schedule_calendar")).toBe(false);
  });

  it("teacher availability (#103): every role reads, teachers their own; owner, branch managers, HR and the teacher write", () => {
    expect(allowed("teacher_availability", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("teacher_availability", "write")).toEqual(["owner", "branch_manager", "hr", "teacher"]);
    for (const role of ["accountant", "sales"] as const) expect(can(ctx(role), "write", "teacher_availability")).toBe(false);
    expect(permissionScope(ctx("teacher"), "write", "teacher_availability")).toBe("own");
    expect(can(ctx("teacher"), "write", "teacher_availability", X, { subjectUserId: SOMEONE_ELSE })).toBe(false);
    expect(can(ctx("hr"), "write", "teacher_availability", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "teacher_availability", Y)).toBe(true);
  });

  it("leave requests (#104): the teacher submits and cancels their own; owner, HR and branch managers read; sales and accountants have nothing", () => {
    expect(allowed("leave_requests", "read")).toEqual(["owner", "branch_manager", "hr", "teacher"]);
    expect(allowed("leave_requests", "write")).toEqual(["owner", "hr", "teacher"]);
    for (const role of ["accountant", "sales"] as const) {
      expect(can(ctx(role), "read", "leave_requests")).toBe(false);
      expect(can(ctx(role), "write", "leave_requests")).toBe(false);
    }
    expect(permissionScope(ctx("teacher"), "write", "leave_requests")).toBe("own");
    expect(can(ctx("teacher"), "write", "leave_requests", X, { subjectUserId: SOMEONE_ELSE })).toBe(false);
    // #105 (#353): the owner and HR of the branch withdraw a teacher's request too.
    expect(can(ctx("hr"), "write", "leave_requests", X)).toBe(true);
    expect(can(ctx("hr"), "write", "leave_requests", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "leave_requests", X)).toBe(false);
  });

  it("substitutes: the owner and branch managers read and write; HR, sales, accountants and teachers get nothing (#106)", () => {
    expect(allowed("substitutes", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("substitutes", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["hr", "accountant", "sales", "teacher"] as const) {
      expect(can(ctx(role), "read", "substitutes")).toBe(false);
      expect(can(ctx(role), "write", "substitutes")).toBe(false);
    }
    expect(can(ctx("branch_manager"), "write", "substitutes", X)).toBe(true);
    expect(can(ctx("branch_manager"), "write", "substitutes", Y)).toBe(false);
  });

  it("waiting_lists and class_opening: owner, branch managers and sales manage the list; only the owner and branch managers confirm the opening (#145)", () => {
    expect(allowed("waiting_lists", "read")).toEqual(["owner", "branch_manager", "sales"]);
    expect(allowed("waiting_lists", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "waiting_lists")).toBe(false);
      expect(can(ctx(role), "write", "waiting_lists")).toBe(false);
    }
    expect(can(ctx("sales"), "write", "waiting_lists", Y)).toBe(false);
    expect(allowed("class_opening", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("class_opening", "read")).toEqual([]);
    expect(can(ctx("sales"), "write", "class_opening", X)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "class_opening", Y)).toBe(false);
  });

  it("zalo_links: the student-records roles see the state; the accountant cannot make a code or remove a link; HR and teachers get nothing (#137)", () => {
    expect(allowed("zalo_links", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("zalo_links", "write")).toEqual(["owner", "branch_manager", "sales"]);
    for (const role of ["branch_manager", "accountant", "sales"] as const) expect(can(ctx(role), "read", "zalo_links", Y)).toBe(false);
    for (const role of ["branch_manager", "sales"] as const) expect(can(ctx(role), "write", "zalo_links", Y)).toBe(false);
  });

  it("next_level: owner, branch managers and sales read; only the owner and branch managers confirm (#146)", () => {
    expect(allowed("next_level", "read")).toEqual(["owner", "branch_manager", "sales"]);
    expect(allowed("next_level", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "next_level")).toBe(false);
      expect(can(ctx(role), "write", "next_level")).toBe(false);
    }
    expect(can(ctx("sales"), "write", "next_level", X)).toBe(false);
    expect(can(ctx("sales"), "read", "next_level", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "next_level", Y)).toBe(false);
  });

  it("leave_decisions: the owner and branch managers read and decide; HR, sales, accountants and teachers get nothing (#105)", () => {
    expect(allowed("leave_decisions", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("leave_decisions", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["hr", "accountant", "sales", "teacher"] as const) {
      expect(can(ctx(role), "read", "leave_decisions")).toBe(false);
      expect(can(ctx(role), "write", "leave_decisions")).toBe(false);
    }
    expect(can(ctx("branch_manager"), "write", "leave_decisions", X)).toBe(true);
    expect(can(ctx("branch_manager"), "write", "leave_decisions", Y)).toBe(false);
  });

  it("rooms (#35): every role reads its branches' rooms; owner and branch managers manage them", () => {
    expect(allowed("rooms", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("rooms", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["sales", "accountant", "hr", "teacher"] as const) expect(can(ctx(role), "write", "rooms")).toBe(false);
    expect(can(ctx("branch_manager"), "write", "rooms", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "rooms", Y)).toBe(true);
  });

  it("student_fields (#172): the student-records roles read which fields exist, only the owner changes them", () => {
    expect(allowed("student_fields", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("student_fields", "write")).toEqual(["owner"]);
  });

  it("holidays (#35, defaults row 20): all staff read; center-wide closures owner only, branch closures also their branch manager", () => {
    expect(allowed("holidays", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("center_holidays", "read")).toEqual([...STAFF_ROLES]);
    expect(allowed("holidays", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("center_holidays", "write")).toEqual(["owner"]);
    expect(can(ctx("branch_manager"), "write", "holidays", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "center_holidays")).toBe(false);
  });

  it("teachers (#36): owner, HR and branch managers in their branches; sales, accountant and teachers refused", () => {
    for (const action of PERMISSION_ACTIONS) expect(allowed("teachers", action)).toEqual(["owner", "branch_manager", "hr"]);
    for (const role of ["sales", "accountant", "teacher"] as const) {
      expect(can(ctx(role), "read", "teachers")).toBe(false);
      expect(can(ctx(role), "write", "teachers", X)).toBe(false);
    }
    expect(can(ctx("hr"), "write", "teachers", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "teachers", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "teachers", Y)).toBe(true);
  });

  it("teacher timetable (#40): teachers their own, owner and branch managers their branches; sales, accountant and HR refused", () => {
    expect(allowed("teacher_timetable", "read")).toEqual(["owner", "branch_manager", "teacher"]);
    expect(allowed("teacher_timetable", "write")).toEqual([]);
    expect(permissionScope(ctx("teacher"), "read", "teacher_timetable")).toBe("own");
    for (const role of ["sales", "accountant", "hr"] as const) expect(can(ctx(role), "read", "teacher_timetable")).toBe(false);
    expect(can(ctx("branch_manager"), "read", "teacher_timetable", Y)).toBe(false);
    expect(can(ctx("teacher"), "read", "teacher_timetable", X, { subjectUserId: SOMEONE_ELSE })).toBe(false);
  });

  it("settings and users: owner only", () => {
    for (const resource of ["settings", "users"] as const) {
      for (const action of PERMISSION_ACTIONS) expect(allowed(resource, action)).toEqual(["owner"]);
    }
  });

  it("usage section (#182): the owner only, read-only for everyone", () => {
    const section = STAFF_SECTION_PERMISSIONS["settings/usage"]!;
    expect(section).toEqual({ action: "read", resource: "usage" });
    expect(can(ctx("owner"), "read", "usage")).toBe(true);
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      expect(can(ctx(role), "read", "usage"), role).toBe(false);
    }
    expect(can(ctx("owner"), "write", "usage")).toBe(false);
  });

  it("data export section (#181): the owner only, for reading and requesting", () => {
    expect(STAFF_SECTION_PERMISSIONS["settings/data-export"]).toEqual({ action: "read", resource: "data_export" });
    for (const action of PERMISSION_ACTIONS) {
      expect(can(ctx("owner"), action, "data_export")).toBe(true);
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        expect(can(ctx(role), action, "data_export"), `${role} ${action}`).toBe(false);
      }
    }
  });

  it("audit log section (#180): the owner only", () => {
    const section = STAFF_SECTION_PERMISSIONS["settings/audit-log"]!;
    expect(section).toEqual({ action: "read", resource: "settings" });
    expect(can(ctx("owner"), section.action, section.resource)).toBe(true);
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      expect(can(ctx(role), section.action, section.resource), role).toBe(false);
    }
  });

  it("center rules (#78 AC6): the owner edits, branch managers read, nobody else", () => {
    expect(allowed("center_rules", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("center_rules", "write")).toEqual(["owner"]);
    expect(can(ctx("branch_manager"), "read", "center_rules", Y)).toBe(false);
  });

  it("sales leaderboard: ranks for sales and those who see commission, never HR or teachers", () => {
    expect(allowed("sales_leaderboard", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("sales_leaderboard", "write")).toEqual([]);
  });

  it("overdue_override (issue #120): owner and branch managers of the branch only", () => {
    expect(allowed("overdue_override", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("overdue_override", "read")).toEqual(["owner", "branch_manager"]);
    expect(can(ctx("branch_manager", [X]), "write", "overdue_override", X)).toBe(true);
    expect(can(ctx("branch_manager", [X]), "write", "overdue_override", Y)).toBe(false);
    expect(can(ctx("sales", [X]), "write", "overdue_override", X)).toBe(false);
  });

  it("transfers (issue #122): owner and branch managers write, the accountant views, sales, HR and teachers nothing", () => {
    expect(allowed("transfers", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("transfers", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    // Each branch named is checked separately: a branch manager of X only has no right at Y.
    expect(can(ctx("branch_manager", [X]), "write", "transfers", X)).toBe(true);
    expect(can(ctx("branch_manager", [X]), "write", "transfers", Y)).toBe(false);
  });

  it("pauses (issue #123): owner and branch managers write, the accountant views, sales, HR and teachers nothing", () => {
    expect(allowed("pauses", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("pauses", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    expect(can(ctx("branch_manager", [X]), "write", "pauses", X)).toBe(true);
    expect(can(ctx("branch_manager", [X]), "write", "pauses", Y)).toBe(false);
    expect(can(ctx("accountant", [X]), "read", "pauses", X)).toBe(true);
    expect(can(ctx("accountant", [X]), "write", "pauses", X)).toBe(false);
    for (const role of ["sales", "hr", "teacher"] as const) expect(can(ctx(role, [X]), "read", "pauses", X)).toBe(false);
  });

  it("leads (issue #108 AC5, AC6): office roles read, the accountant does not write, HR and teachers nothing", () => {
    expect(allowed("leads", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("leads", "write")).toEqual(["owner", "branch_manager", "sales"]);
    const expected: Record<StaffRole, { read: boolean; write: boolean }> = {
      owner: { read: true, write: true },
      branch_manager: { read: true, write: true },
      accountant: { read: true, write: false },
      sales: { read: true, write: true },
      hr: { read: false, write: false },
      teacher: { read: false, write: false },
    };
    for (const role of STAFF_ROLES) {
      expect(can(ctx(role), "read", "leads", X), `${role} read`).toBe(expected[role].read);
      expect(can(ctx(role), "write", "leads", X), `${role} write`).toBe(expected[role].write);
      // Another branch: only the owner, who holds every branch.
      expect(can(ctx(role), "read", "leads", Y), `${role} read Y`).toBe(role === "owner");
      expect(can(ctx(role), "write", "leads", Y), `${role} write Y`).toBe(role === "owner");
      if (!expected[role].read) expect(() => authorize(ctx(role), "read", "leads", X)).toThrow(ForbiddenError);
    }
    // The section follows the read permission.
    expect(STAFF_SECTION_PERMISSIONS.leads).toEqual({ action: "read", resource: "leads" });
  });

  it("lead assignment (issue #109): owner and branch managers assign anyone, sales only themselves, accountant, HR and teachers never", () => {
    expect(allowed("lead_assignment", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("lead_assignment", "write")).toEqual(["owner", "branch_manager", "sales"]);
    const expected: Record<StaffRole, { self: boolean; other: boolean }> = {
      owner: { self: true, other: true },
      branch_manager: { self: true, other: true },
      accountant: { self: false, other: false },
      sales: { self: true, other: false },
      hr: { self: false, other: false },
      teacher: { self: false, other: false },
    };
    for (const role of STAFF_ROLES) {
      const c = ctx(role);
      expect(can(c, "write", "lead_assignment", X, { subjectUserId: ME }), `${role} self`).toBe(expected[role].self);
      expect(can(c, "write", "lead_assignment", X, { subjectUserId: SOMEONE_ELSE }), `${role} other`).toBe(expected[role].other);
      // Another branch: only the owner, who holds every branch.
      expect(can(c, "write", "lead_assignment", Y, { subjectUserId: ME }), `${role} Y`).toBe(role === "owner");
      if (!expected[role].other) {
        expect(() => authorize(c, "write", "lead_assignment", X, { subjectUserId: SOMEONE_ELSE }), role).toThrow(ForbiddenError);
      }
    }
    // Round-robin or unassign (no subject): sales are refused, managers allowed.
    expect(() => authorize(ctx("sales"), "write", "lead_assignment", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("branch_manager"), "write", "lead_assignment", X)).not.toThrow();
    expect(permissionScope(ctx("sales"), "write", "lead_assignment")).toBe("own");
  });

  it("renewals (issue #127): office roles read, the accountant does not write, rules and reopening are the managers', HR and teachers nothing", () => {
    expect(allowed("renewals", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("renewals", "write")).toEqual(["owner", "branch_manager", "sales"]);
    expect(allowed("renewal_rules", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("renewal_rules", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("renewal_management", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("renewal_management", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of STAFF_ROLES) {
      for (const resource of ["renewals", "renewal_rules", "renewal_management"] as const) {
        // Another branch: only the owner, who holds every branch.
        expect(can(ctx(role), "read", resource, Y), `${role} ${resource} read Y`).toBe(role === "owner");
        expect(can(ctx(role), "write", resource, Y), `${role} ${resource} write Y`).toBe(role === "owner");
      }
    }
    for (const role of ["hr", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "renewals", X), role).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "read", "renewal_rules", X), role).toThrow(ForbiddenError);
    }
    expect(() => authorize(ctx("accountant"), "write", "renewals", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "write", "renewal_rules", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "write", "renewal_management", X)).toThrow(ForbiddenError);
  });

  it("make-up credits (issue #125): office roles read, the owner and branch managers grant, HR and teachers nothing", () => {
    expect(allowed("makeup_credits", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("makeup_credits", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of STAFF_ROLES) {
      expect(can(ctx(role), "read", "makeup_credits", Y), `${role} read Y`).toBe(role === "owner");
      expect(can(ctx(role), "write", "makeup_credits", Y), `${role} write Y`).toBe(role === "owner");
    }
    for (const role of ["hr", "teacher"] as const) expect(() => authorize(ctx(role), "read", "makeup_credits", X), role).toThrow(ForbiddenError);
    for (const role of ["accountant", "sales"] as const) expect(() => authorize(ctx(role), "write", "makeup_credits", X), role).toThrow(ForbiddenError);
  });

  it("message templates and approval queue (issue #130): templates the owner only; approval the owner and branch managers", () => {
    expect(allowed("message_templates", "read")).toEqual(["owner"]);
    expect(allowed("message_templates", "write")).toEqual(["owner"]);
    expect(allowed("message_approval", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("message_approval", "write")).toEqual(["owner", "branch_manager"]);
    expect(allowed("unmatched_messages", "read")).toEqual(["owner"]);
    expect(allowed("unmatched_messages", "write")).toEqual(["owner"]);
    for (const role of STAFF_ROLES) {
      expect(can(ctx(role), "write", "message_templates", null), `${role} templates`).toBe(role === "owner");
      expect(can(ctx(role), "write", "message_approval", Y), `${role} approval Y`).toBe(role === "owner");
    }
    // a branch manager decides only in their own branches
    expect(can(ctx("branch_manager"), "write", "message_approval", X)).toBe(true);
    expect(can(ctx("branch_manager"), "write", "message_approval", Y)).toBe(false);
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "message_templates"), `${role} templates`).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "message_templates"), `${role} templates`).toThrow(ForbiddenError);
    }
    for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "message_approval", X), `${role} approval`).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "message_approval", X), `${role} approval`).toThrow(ForbiddenError);
    }
  });

  it("absence review queue (issue #134): owner, branch managers and sales in their branches; accountant, HR and teachers 403", () => {
    expect(allowed("absence_reviews", "read")).toEqual(["owner", "branch_manager", "sales"]);
    expect(allowed("absence_reviews", "write")).toEqual(["owner", "branch_manager", "sales"]);
    expect(can(ctx("sales"), "write", "absence_reviews", X)).toBe(true);
    expect(can(ctx("sales"), "write", "absence_reviews", Y)).toBe(false);
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "absence_reviews"), role).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "absence_reviews"), role).toThrow(ForbiddenError);
    }
  });

  it("message log (issue #131): the owner and branch managers read and retry, everyone else 403", () => {
    expect(allowed("message_log", "read")).toEqual(["owner", "branch_manager"]);
    expect(allowed("message_log", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of STAFF_ROLES) {
      expect(can(ctx(role), "read", "message_log", Y), `${role} read Y`).toBe(role === "owner");
      expect(can(ctx(role), "write", "message_log", Y), `${role} write Y`).toBe(role === "owner");
    }
    for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "message_log", X), role).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "message_log", X), role).toThrow(ForbiddenError);
    }
  });

  it("commission rules (issue #151, defaults row 36): the owner edits, accountants and branch managers read, sales may be allowed by a setting, HR and teachers 403", () => {
    expect(allowed("commission_rules", "write")).toEqual(["owner"]);
    // Sales are in the map's read list; authorizeCommissionRules() then needs `commission.sales_see_rules`.
    expect(allowed("commission_rules", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    for (const role of ["hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "commission_rules", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "commission_rules", X)).toThrow(ForbiddenError);
    }
    for (const role of ["branch_manager", "accountant", "sales"] as const) expect(can(ctx(role), "write", "commission_rules", X)).toBe(false);
    for (const role of ["branch_manager", "accountant", "sales"] as const) expect(can(ctx(role), "read", "commission_rules", Y)).toBe(false);
    expect(can(ctx("owner"), "write", "commission_rules", Y)).toBe(true);
    // The section follows the read permission.
    expect(STAFF_SECTION_PERMISSIONS["settings/commission-rules"]).toEqual({ action: "read", resource: "commission_rules" });
  });

  it("users (issue #77, defaults row 59): the owner only, read and write; the section follows", () => {
    expect(allowed("users", "read")).toEqual(["owner"]);
    expect(allowed("users", "write")).toEqual(["owner"]);
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "users", null)).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "users", null)).toThrow(ForbiddenError);
    }
    expect(STAFF_SECTION_PERMISSIONS["settings/users"]).toEqual({ action: "read", resource: "users" });
  });

  it("promotions (issue #110, defaults rows 36, 191): office roles read, owner and branch managers write, HR and teachers 403", () => {
    expect(allowed("promotions", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("promotions", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "promotions", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "promotions", X)).toThrow(ForbiddenError);
      expect(can(ctx(role), "write", "promotions", X)).toBe(false);
    }
    for (const role of ["accountant", "sales"] as const) expect(can(ctx(role), "write", "promotions", X)).toBe(false);
    for (const role of ["branch_manager", "accountant", "sales"] as const) expect(can(ctx(role), "read", "promotions", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "promotions", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "promotions", X)).toBe(true);
    expect(can(ctx("owner"), "write", "promotions", Y)).toBe(true);
    expect(STAFF_SECTION_PERMISSIONS.promotions).toEqual({ action: "read", resource: "promotions" });
  });

  it("commission statements (issue #153, rows 34, 179, 180): read by the commission readers, build and discard by owner and accountant, approval by the owner only", () => {
    expect(allowed("commission_statements", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("commission_statements", "write")).toEqual(["owner", "accountant"]);
    expect(allowed("commission_statement_approval", "read")).toEqual(["owner"]);
    expect(allowed("commission_statement_approval", "write")).toEqual(["owner"]);
    for (const role of ["hr", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "commission_statements", X)).toThrow(ForbiddenError);
    }
    // Sales: own rows only, and only with the statement's salesperson named (ownRows never stands in).
    expect(() => authorize(ctx("sales"), "read", "commission_statements", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "commission_statements", X, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "commission_statements", X, { subjectUserId: ctx("sales").userId })).not.toThrow();
    expect(() => authorize(ctx("sales"), "read", "commission_statements", X, { subjectUserId: Y })).toThrow(ForbiddenError);
    for (const role of ["branch_manager", "sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "write", "commission_statements", X)).toBe(false);
    }
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "write", "commission_statement_approval", X)).toBe(false);
      expect(can(ctx(role), "read", "commission_statement_approval", X)).toBe(false);
    }
    expect(can(ctx("accountant"), "write", "commission_statements", Y)).toBe(false);
    expect(STAFF_SECTION_PERMISSIONS["commission/statements"]).toEqual({ action: "read", resource: "commission_statements" });
    expect(STAFF_SECTION_PERMISSIONS["commission/approvals"]).toEqual({ action: "read", resource: "commission_statement_approval" });
  });

  it("owner approvals inbox (issue #163): the owner only, read and write; every other role is refused", () => {
    expect(allowed("owner_approvals", "read")).toEqual(["owner"]);
    expect(allowed("owner_approvals", "write")).toEqual(["owner"]);
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "owner_approvals", X)).toBe(false);
      expect(() => authorize(ctx(role), "write", "owner_approvals", X)).toThrow(ForbiddenError);
    }
    expect(STAFF_SECTION_PERMISSIONS["approvals/m"]).toEqual({ action: "read", resource: "owner_approvals" });
  });

  it("weekly summary (issue #162): the owner alone reads and writes; every other role is refused", () => {
    expect(allowed("weekly_summary", "read")).toEqual(["owner"]);
    expect(allowed("weekly_summary", "write")).toEqual(["owner"]);
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "weekly_summary", X)).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "write", "weekly_summary", X)).toThrow(ForbiddenError);
    }
    expect(STAFF_SECTION_PERMISSIONS["settings/weekly-summary"]).toEqual({ action: "write", resource: "weekly_summary" });
  });

  it("owner alerts (issue #161): owner, branch managers and (setting permitting) accountants read; the owner alone writes; HR, sales and teachers are refused", () => {
    expect(allowed("owner_alerts", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    expect(allowed("owner_alerts", "write")).toEqual(["owner"]);
    for (const role of ["sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "owner_alerts", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "owner_alerts", X)).toThrow(ForbiddenError);
    }
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(() => authorize(ctx(role), "write", "owner_alerts", X)).toThrow(ForbiddenError);
    }
    expect(STAFF_SECTION_PERMISSIONS["settings/alerts"]).toEqual({ action: "write", resource: "owner_alerts" });
    expect(STAFF_SECTION_PERMISSIONS["settings/student-fields"]).toEqual({ action: "write", resource: "student_fields" });
  });

  it("sales targets (issue #150, defaults rows 141, 186): owner and branch managers write, readers are owner, branch managers, accountants and own-row sales; HR and teachers 403", () => {
    expect(allowed("sales_targets", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    // Branch managers are in the write list; authorizeSalesTargetWrite() then needs the tenant setting.
    expect(allowed("sales_targets", "write")).toEqual(["owner", "branch_manager"]);
    for (const role of ["hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "sales_targets", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "sales_targets", X)).toThrow(ForbiddenError);
      expect(can(ctx(role), "write", "sales_targets", X)).toBe(false);
    }
    for (const role of ["accountant", "sales"] as const) expect(can(ctx(role), "write", "sales_targets", X)).toBe(false);
    for (const role of ["branch_manager", "accountant"] as const) expect(can(ctx(role), "read", "sales_targets", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "sales_targets", Y)).toBe(false);
    expect(can(ctx("branch_manager"), "write", "sales_targets", X)).toBe(true);
    expect(can(ctx("owner"), "write", "sales_targets", Y)).toBe(true);
    // Sales read `own` rows only: a subject is required, and it must be themselves.
    expect(() => authorize(ctx("sales"), "read", "sales_targets", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "sales_targets", X, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "sales_targets", X, { subjectUserId: ctx("sales").userId })).not.toThrow();
    expect(() => authorize(ctx("sales"), "read", "sales_targets", X, { subjectUserId: Y })).toThrow(ForbiddenError);
    expect(STAFF_SECTION_PERMISSIONS["commission/targets"]).toEqual({ action: "read", resource: "sales_targets" });
  });

  it("sales dashboard (issue #164, defaults rows 68, 141, 190): owner, branch managers, accountants and own-row sales read; nobody writes; HR and teachers 403", () => {
    expect(allowed("sales_dashboard", "read")).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(allowed("sales_dashboard", "write")).toEqual([]);
    for (const role of ["hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "sales_dashboard", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "sales_dashboard", X)).toThrow(ForbiddenError);
    }
    for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) expect(can(ctx(role), "write", "sales_dashboard", X)).toBe(false);
    for (const role of ["branch_manager", "accountant"] as const) expect(can(ctx(role), "read", "sales_dashboard", Y)).toBe(false);
    expect(can(ctx("owner"), "read", "sales_dashboard", Y)).toBe(true);
    // Sales read `own` figures only: a subject is required, it must be themselves, and ownRows never stands in.
    expect(() => authorize(ctx("sales"), "read", "sales_dashboard", X)).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "sales_dashboard", X, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(ctx("sales"), "read", "sales_dashboard", X, { subjectUserId: ctx("sales").userId })).not.toThrow();
    expect(() => authorize(ctx("sales"), "read", "sales_dashboard", X, { subjectUserId: Y })).toThrow(ForbiddenError);
    expect(STAFF_SECTION_PERMISSIONS["commission/dashboard"]).toEqual({ action: "read", resource: "sales_dashboard" });
  });

  it("unassigned commission payments (issue #152, defaults rows 165, 168): owner, branch managers and accountants of the branch read; nobody writes; sales, HR and teachers 403", () => {
    expect(allowed("commission_unassigned", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    expect(allowed("commission_unassigned", "write")).toEqual([]);
    for (const role of ["sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "commission_unassigned", X)).toBe(false);
      expect(() => authorize(ctx(role), "read", "commission_unassigned", X)).toThrow(ForbiddenError);
    }
    for (const role of ["branch_manager", "accountant"] as const) expect(can(ctx(role), "read", "commission_unassigned", Y)).toBe(false);
    expect(can(ctx("owner"), "read", "commission_unassigned", Y)).toBe(true);
    expect(STAFF_SECTION_PERMISSIONS.commission).toEqual({ action: "read", resource: "commission" });
    expect(STAFF_SECTION_PERMISSIONS["commission/unassigned"]).toEqual({ action: "read", resource: "commission_unassigned" });
  });

  it("pay and commission report (issue #170, defaults row 34): pay section for owner, branch managers, accountants and HR; commission without HR; sales and teachers 403; the pay section is the page's permission", () => {
    expect(allowed("pay_report", "read")).toEqual(["owner", "branch_manager", "accountant", "hr"]);
    expect(allowed("commission_report", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    expect(allowed("pay_report", "write")).toEqual([]);
    expect(allowed("commission_report", "write")).toEqual([]);
    // Every commission_report reader reads pay_report too, at every branch: the page needs only pay_report.
    for (const role of STAFF_ROLES) {
      for (const branch of [X, Y]) {
        if (can(ctx(role), "read", "commission_report", branch)) expect(can(ctx(role), "read", "pay_report", branch)).toBe(true);
      }
    }
    // Neither section widens tuition: HR still reads no finance report.
    expect(can(ctx("hr"), "read", "finance_reports", X)).toBe(false);
    for (const role of ["sales", "teacher"] as const) {
      expect(() => authorize(ctx(role), "read", "pay_report", X)).toThrow(ForbiddenError);
      expect(() => authorize(ctx(role), "read", "commission_report", X)).toThrow(ForbiddenError);
    }
    expect(() => authorize(ctx("hr"), "read", "commission_report", X)).toThrow(ForbiddenError);
    for (const role of ["branch_manager", "accountant", "hr"] as const) expect(can(ctx(role), "read", "pay_report", Y)).toBe(false);
    expect(can(ctx("owner"), "read", "commission_report", Y)).toBe(true);
  });

  it("teaching margin (issue #159): at most the owner, branch managers and accountants, who all read its parts; HR, sales and teachers 403", () => {
    expect(allowed("teaching_margin", "read")).toEqual(["owner", "branch_manager", "accountant"]);
    expect(allowed("teaching_margin", "write")).toEqual([]);
    for (const role of STAFF_ROLES) {
      for (const branch of [X, Y]) {
        if (!can(ctx(role), "read", "teaching_margin", branch)) continue;
        for (const part of ["finance_reports", "pay_report", "commission_report"] as const) expect(can(ctx(role), "read", part, branch)).toBe(true);
      }
    }
    for (const role of ["hr", "sales", "teacher"] as const) expect(() => authorize(ctx(role), "read", "teaching_margin", X)).toThrow(ForbiddenError);
    for (const role of ["branch_manager", "accountant"] as const) expect(can(ctx(role), "read", "teaching_margin", Y)).toBe(false);
  });

  it("branches: every role in its own branches only", () => {
    expect(allowed("branches", "read")).toEqual([...STAFF_ROLES]);
    for (const role of STAFF_ROLES.filter((r) => r !== "owner")) {
      expect(can(ctx(role), "read", "branches", Y)).toBe(false);
    }
  });

  it("allowedBranchIdsFor keeps only the user's branches where the action is allowed", () => {
    expect(allowedBranchIdsFor(ctx("sales", [X, Y]), "write", "import")).toEqual([X, Y]);
    expect(allowedBranchIdsFor(ctx("hr", [X, Y]), "write", "import")).toEqual([]);
    expect(allowedBranchIdsFor(ctx("owner"), "read", "settings")).toEqual([X, Y]);
  });
});

describe("map shape", () => {
  it("has an entry for every resource and action, and only known roles", () => {
    for (const resource of PERMISSION_RESOURCES) {
      for (const action of PERMISSION_ACTIONS) {
        const entry = PERMISSIONS[resource][action];
        expect(entry).toBeDefined();
        for (const role of Object.keys(entry)) expect(STAFF_ROLES).toContain(role);
      }
    }
  });

  it("only owners have the `all` scope", () => {
    for (const resource of PERMISSION_RESOURCES) {
      for (const action of PERMISSION_ACTIONS) {
        for (const [role, scope] of Object.entries(PERMISSIONS[resource][action])) {
          if (scope === "all") expect(role).toBe("owner");
        }
      }
    }
  });

  it("every permission key is a valid audit permission key", () => {
    for (const resource of PERMISSION_RESOURCES) {
      for (const action of PERMISSION_ACTIONS) expect(permissionKey(action, resource)).toMatch(PERMISSION_KEY);
    }
  });

  it("an unknown role is denied everything", () => {
    const c = { ...ctx("owner"), role: "constructor" as StaffRole };
    expect(can(c, "read", "students", X)).toBe(false);
    expect(permissionScope(c, "read", "students")).toBeNull();
  });
});

describe("ForbiddenError", () => {
  it("carries the key, reason, branch and entity, and no ids in its message", () => {
    try {
      authorize(ctx("teacher"), "read", "tuition", X);
      expect.unreachable();
    } catch (e) {
      const err = e as ForbiddenError;
      expect(err.code).toBe("auth.forbidden");
      expect(err.permission).toBe("tuition.read");
      expect(err.reason).toBe("role");
      expect(err.branchId).toBe(X);
      expect(err.entity).toEqual({ type: "branch", id: X });
      expect(err.message).not.toContain(X);
      expect(err.message).not.toContain(ME);
    }
  });

  it("names the tenant when no branch is involved, or the entity given", () => {
    expect(() => authorize(ctx("hr"), "read", "settings")).toThrow(
      expect.objectContaining({ entity: { type: "tenant", id: null } }),
    );
    expect(() => authorize(ctx("hr"), "write", "import", X, { entity: { type: "import_job" } })).toThrow(
      expect.objectContaining({ entity: { type: "import_job" } }),
    );
  });
});

describe("staff sections", () => {
  it("lists every staff navigation section", () => {
    expect(Object.keys(STAFF_SECTION_PERMISSIONS).sort()).toEqual(NAV.staff.map((i) => i.segment).sort());
  });

  it("tuition and settings sections are closed to roles without access", () => {
    const tuition = STAFF_SECTION_PERMISSIONS.tuition!;
    expect(can(ctx("teacher"), tuition.action, tuition.resource)).toBe(false);
    expect(can(ctx("hr"), tuition.action, tuition.resource)).toBe(false);
    expect(can(ctx("sales"), tuition.action, tuition.resource)).toBe(true);
    const settings = STAFF_SECTION_PERMISSIONS.settings!;
    expect(can(ctx("branch_manager"), settings.action, settings.resource)).toBe(false);
  });
});

// Issue #62 AC1: own-scoped permissions cannot be used without saying whose rows.
describe("own-scoped permissions need a subject or an explicit own-rows flag", () => {
  const own = [
    ["teacher", "teacher_pay"],
    ["sales", "commission"],
  ] as const;

  it.each(own)("%s reading %s: authorize() without a subject user refuses", (role, resource) => {
    const c = ctx(role);
    expect(() => authorize(c, "read", resource, X)).toThrow(ForbiddenError);
    expect(() => authorize(c, "read", resource)).toThrow(ForbiddenError);
    try {
      authorize(c, "read", resource, X);
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ reason: "own", permission: `${resource}.read` });
    }
  });

  it.each(own)("%s reading %s: allowed with the caller as subject; ownRows is not honoured", (role, resource) => {
    const c = ctx(role);
    expect(() => authorize(c, "read", resource, X, { subjectUserId: ME })).not.toThrow();
    // ownRows stands in for the row's owner on attendance and reports only, never on pay or commission.
    expect(() => authorize(c, "read", resource, X, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(c, "read", resource, X, { ownRows: true, subjectUserId: ME })).not.toThrow();
    expect(() => authorize(c, "read", resource, X, { subjectUserId: SOMEONE_ELSE })).toThrow(ForbiddenError);
    expect(() => authorize(c, "read", resource, X, { subjectUserId: null })).toThrow(ForbiddenError);
  });

  it("ownRows does not widen anything: other roles and branches are still refused", () => {
    expect(() => authorize(ctx("sales"), "read", "teacher_pay", X, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "read", "teacher_pay", Y, { ownRows: true })).toThrow(ForbiddenError);
    expect(() => authorize(ctx("teacher"), "write", "teacher_pay", X, { ownRows: true })).toThrow(ForbiddenError);
  });

  it("branch and all scopes are unaffected", () => {
    expect(() => authorize(ctx("accountant"), "read", "teacher_pay", X)).not.toThrow();
    expect(() => authorize(ctx("owner"), "read", "commission", Y)).not.toThrow();
  });

  it("a list call without a subject is refused; listFilter says what to filter by", () => {
    const teacher = ctx("teacher");
    expect(() => authorize(teacher, "read", "teacher_pay")).toThrow(ForbiddenError);
    expect(listFilter(teacher, "read", "teacher_pay")).toEqual({ branchIds: [X], ownUserId: ME });
    expect(listFilter(ctx("sales"), "read", "commission")).toEqual({ branchIds: [X], ownUserId: ME });
    expect(listFilter(ctx("accountant", [X, Y]), "read", "commission")).toEqual({ branchIds: [X, Y], ownUserId: null });
    expect(listFilter(ctx("owner"), "read", "teacher_pay")).toEqual({ branchIds: [X, Y], ownUserId: null });
  });

  it("listFilter refuses a role without the permission, and a user without branches", () => {
    expect(() => listFilter(ctx("sales"), "read", "teacher_pay")).toThrow(ForbiddenError);
    expect(() => listFilter(ctx("teacher"), "write", "teacher_pay")).toThrow(ForbiddenError);
    expect(() => listFilter(ctx("hr"), "read", "commission")).toThrow(ForbiddenError);
    expect(() => listFilter(ctx("teacher", []), "read", "teacher_pay")).toThrow(ForbiddenError);
  });

  it("can() still answers the menu question for own scope without a subject", () => {
    expect(can(ctx("teacher"), "read", "teacher_pay", X)).toBe(true);
  });
});
