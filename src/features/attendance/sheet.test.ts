import { describe, expect, it } from "vitest";
import { OVERRIDE_REASON_CODES } from "@/lib/audit/actions";
import { can, type PermissionContext } from "@/lib/permissions/map";
import {
  allMarked,
  changedStoredIds,
  CORRECTION_REASONS,
  markAllPresent,
  loadedFromRows,
  mergeBaseline,
  mergeReloaded,
  normalizeNote,
  planSave,
  statusCounts,
  storedFromRows,
  unmarkedIds,
  withAnnouncedAbsences,
  type SheetMark,
  type StoredMark,
} from "./sheet";

const [A, B, C] = ["a", "b", "c"];
const order = [A, B, C];
const sheet = (entries: [string, SheetMark][]) => new Map(entries);

describe("all marked (AC2)", () => {
  it("lists the unmarked in roster order and blocks until every student has a status", () => {
    const marks = sheet([
      [A, { status: "present", note: "" }],
      [B, { status: null, note: "đến muộn" }],
    ]);
    expect(unmarkedIds(order, marks)).toEqual([B, C]);
    expect(allMarked(order, marks)).toBe(false);
    marks.set(B, { status: "late", note: "" });
    marks.set(C, { status: "excused", note: "" });
    expect(unmarkedIds(order, marks)).toEqual([]);
    expect(allMarked(order, marks)).toBe(true);
  });

  it("an empty roster counts as marked", () => {
    expect(allMarked([], new Map())).toBe(true);
  });
});

describe("mark all present (AC3)", () => {
  it("sets only the unmarked to present, keeps notes and other marks, and does not touch the input", () => {
    const marks = sheet([
      [A, { status: "absent", note: "" }],
      [B, { status: null, note: "ghi chú" }],
    ]);
    const next = markAllPresent(order, marks);
    expect(next.get(A)).toEqual({ status: "absent", note: "" });
    expect(next.get(B)).toEqual({ status: "present", note: "ghi chú" });
    expect(next.get(C)).toEqual({ status: "present", note: "" });
    expect(marks.get(B)?.status).toBeNull();
    // Still editable afterwards: the sheet is a plain map.
    next.set(C, { status: "late", note: "" });
    expect(allMarked(order, next)).toBe(true);
  });
});

describe("notes and counts", () => {
  it("trims notes, normalises to NFC and stores empty as null", () => {
    expect(normalizeNote("  Đi muộn 10 phút ")).toBe("Đi muộn 10 phút");
    expect(normalizeNote("   ")).toBeNull();
    expect(normalizeNote(null)).toBeNull();
    expect(normalizeNote("é")).toBe("é");
  });

  it("counts each status", () => {
    expect(statusCounts(["present", "present", "late", "excused"])).toEqual({ present: 2, absent: 0, late: 1, excused: 1 });
  });
});

describe("save plan: inserts, corrections, idempotent retries (AC4, AC5, AC8)", () => {
  const stored = new Map<string, StoredMark>([
    [A, { status: "present", note: null, version: 1 }],
    [B, { status: "absent", note: "ốm", version: 3 }],
  ]);

  it("new students are inserted, changed stored marks are corrections with the previous value and fields", () => {
    const plan = planSave(stored, [
      { studentId: A, status: "late", note: null, version: 1 },
      { studentId: B, status: "absent", note: "ốm, có giấy", version: 3 },
      { studentId: C, status: "present", note: " ", version: null },
    ]);
    expect(plan.inserts).toEqual([{ studentId: C, status: "present", note: null }]);
    expect(plan.corrections).toEqual([
      { studentId: A, status: "late", note: null, previous: stored.get(A), fields: ["status"] },
      { studentId: B, status: "absent", note: "ốm, có giấy", previous: stored.get(B), fields: ["note"] },
    ]);
    expect(plan.unchanged).toEqual([]);
    expect(plan.stale).toEqual([]);
  });

  it("a repeated save (same marks, old versions) changes nothing and is not stale", () => {
    const plan = planSave(stored, [
      { studentId: A, status: "present", note: null, version: null },
      { studentId: B, status: "absent", note: " ốm ", version: 1 },
    ]);
    expect(plan).toEqual({ inserts: [], corrections: [], unchanged: [A, B], stale: [] });
  });

  it("a different mark on a row saved by someone else since the screen loaded is stale", () => {
    const plan = planSave(stored, [
      { studentId: A, status: "absent", note: null, version: null },
      { studentId: B, status: "present", note: null, version: 2 },
    ]);
    expect(plan.stale).toEqual([A, B]);
  });

  it("changedStoredIds: stored marks the screen changed (status or note), not new ones", () => {
    const marks = sheet([
      [A, { status: "present", note: " " }],
      [B, { status: "absent", note: "ốm" }],
      [C, { status: "present", note: "" }],
    ]);
    expect(changedStoredIds(order, marks, stored)).toEqual([]);
    marks.set(A, { status: "late", note: "" });
    marks.set(B, { status: "absent", note: "ốm nặng" });
    expect(changedStoredIds(order, marks, stored)).toEqual([A, B]);
  });
});

describe("who may take attendance (permission map, AC7)", () => {
  const X = "00000000-0000-4000-8000-0000000000a1";
  const ctx = (role: PermissionContext["role"]): PermissionContext => ({ tenantId: "t", userId: "u", role, branchIds: [X] });

  it("reads: office roles, HR and teachers (own); writes: owner, branch manager, teacher (own) only", () => {
    for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      expect(can(ctx(role), "read", "attendance", X), role).toBe(true);
    }
    expect(["owner", "branch_manager", "teacher"].every((r) => can(ctx(r as never), "write", "attendance", X))).toBe(true);
    for (const role of ["accountant", "sales", "hr"] as const) expect(can(ctx(role), "write", "attendance", X), role).toBe(false);
    expect(can(ctx("branch_manager"), "write", "attendance", "00000000-0000-4000-8000-0000000000b2")).toBe(false);
  });

  it("correction reasons are override reason codes (never free text)", () => {
    for (const r of CORRECTION_REASONS) expect(OVERRIDE_REASON_CODES).toContain(r);
  });
});

describe("re-reading the sheet after a refused save (review)", () => {
  it("keeps the user's changes, takes others' changes to untouched students, adds new and drops gone students", () => {
    const baseline = new Map<string, StoredMark>([
      [A, { status: "present", note: null, version: 1 }],
      [B, { status: "present", note: null, version: 1 }],
    ]);
    const screen = sheet([
      [A, { status: "absent", note: "" }], // changed by the user
      [B, { status: "present", note: "" }], // untouched
      [C, { status: "late", note: "đến muộn" }], // marked by the user, no stored mark
    ]);
    const fresh = [
      { studentId: A, status: "late" as const, note: null, version: 2 },
      { studentId: B, status: "excused" as const, note: "Phụ huynh báo", version: 2 },
      { studentId: "d", status: null, note: null, version: null },
    ];
    const merged = mergeReloaded(screen, baseline, fresh);
    expect([...merged]).toEqual([
      [A, { status: "absent", note: "" }],
      [B, { status: "excused", note: "Phụ huynh báo" }],
      ["d", { status: null, note: "" }],
    ]);
    expect([...storedFromRows(fresh).keys()]).toEqual([A, B]);
    expect(storedFromRows(fresh).get(A)).toEqual({ status: "late", note: null, version: 2 });
  });

  it("a note-only change counts as the user's change", () => {
    const baseline = new Map<string, StoredMark>([[A, { status: "present", note: null, version: 1 }]]);
    const merged = mergeReloaded(sheet([[A, { status: "present", note: " ghi chú " }]]), baseline, [{ studentId: A, status: "absent", note: null, version: 2 }]);
    expect(merged.get(A)).toEqual({ status: "present", note: " ghi chú " });
  });
});

describe("announced absences (#438)", () => {
  const row = (studentId: string, status: "present" | "absent" | "late" | "excused" | null, version: number | null) => ({ studentId, status, note: null, version });

  it("pre-marks an announced student with no saved mark as excused, still unsaved (no version)", () => {
    const rows = withAnnouncedAbsences([row(A, null, null), row(B, null, null)], new Set([A]));
    expect(rows[0]).toMatchObject({ studentId: A, status: "excused", version: null, announced: true });
    expect(rows[1]).toMatchObject({ studentId: B, status: null, announced: false });
    // Nothing counts as stored until the teacher saves.
    expect(storedFromRows(rows).size).toBe(0);
  });

  it("a saved mark wins over the announcement", () => {
    const [r] = withAnnouncedAbsences([row(A, "present", 2)], new Set([A]));
    expect(r).toMatchObject({ status: "present", version: 2, announced: true });
  });

  it("changing the pre-mark on screen survives a reload; an untouched one stays excused", () => {
    const fresh = withAnnouncedAbsences([row(A, null, null), row(B, null, null)], new Set([A, B]));
    const marks = sheet([
      [A, { status: "present", note: "" }],
      [B, { status: "excused", note: "" }],
    ]);
    const merged = mergeReloaded(marks, new Map(), fresh);
    expect(merged.get(A)?.status).toBe("present");
    expect(merged.get(B)?.status).toBe("excused");
  });

  it("an untouched pre-mark yields to a mark someone else saved; a touched one is kept", () => {
    const loaded = withAnnouncedAbsences([row(A, null, null), row(B, null, null)], new Set([A, B]));
    const marks = sheet([
      [A, { status: "excused", note: "" }],
      [B, { status: "late", note: "" }],
    ]);
    const fresh = [row(A, "present", 1), row(B, "present", 1)];
    const merged = mergeReloaded(marks, loadedFromRows(loaded), fresh);
    expect(merged.get(A)).toEqual({ status: "present", note: "" });
    expect(merged.get(B)).toEqual({ status: "late", note: "" });
    // Not dirty: the screen mark equals the stored mark.
    expect(changedStoredIds([A], merged, storedFromRows(fresh))).toEqual([]);
  });

  it("without announcements nothing changes", () => {
    const rows = withAnnouncedAbsences([row(A, null, null)], new Set());
    expect(rows[0]).toMatchObject({ status: null, announced: false });
  });

  describe("mergeBaseline", () => {
    it("keeps an unsaved pre-mark so it yields to another user's saved mark on reload", () => {
      const loaded = withAnnouncedAbsences([row(A, null, null)], new Set([A]));
      const baseline = mergeBaseline(loaded, storedFromRows(loaded));
      expect(baseline.get(A)).toEqual({ status: "excused", note: null });
      const marks = sheet([[A, { status: "excused", note: "" }]]);
      const merged = mergeReloaded(marks, baseline, [row(A, "present", 1)]);
      expect(merged.get(A)?.status).toBe("present");
    });

    it("takes a saved mark that differs from the loaded one", () => {
      const loaded = [row(A, null, null)];
      const stored = storedFromRows([row(A, "present", 1)]);
      expect(mergeBaseline(loaded, stored).get(A)).toEqual({ status: "present", note: null });
    });

    it("save then conflict: another user's later change wins for untouched students, the teacher's edit is kept", () => {
      const loaded = [row(A, null, null), row(B, null, null)];
      // Teacher marks both present and saves (stored v1); loaded rows stay as on page load.
      const stored = storedFromRows([row(A, "present", 1), row(B, "present", 1)]);
      // Teacher then edits B only; someone else changes A to late (v2).
      const marks = sheet([
        [A, { status: "present", note: "" }],
        [B, { status: "absent", note: "" }],
      ]);
      const fresh = [row(A, "late", 2), row(B, "present", 1)];
      const merged = mergeReloaded(marks, mergeBaseline(loaded, stored), fresh);
      expect(merged.get(A)?.status).toBe("late");
      expect(merged.get(B)?.status).toBe("absent");
    });
  });
});
