import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { BOTTOM_NAV_MAX, isActive, NAV, navHref, sectionSegments, type ShellKind } from "./nav-config";

describe("navigation config", () => {
  it("has a Vietnamese label for every item", () => {
    for (const shell of Object.keys(NAV) as ShellKind[]) {
      const labels = vi.shell[shell].nav as Record<string, string>;
      for (const item of NAV[shell]) expect(labels[item.labelKey], `${shell}.${item.labelKey}`).toBeTruthy();
    }
  });

  it("keeps bottom navigation short: four teacher items, five portal items (#97, #176)", () => {
    expect(NAV.teacher).toHaveLength(4);
    expect(NAV.portal).toHaveLength(5);
    expect(NAV.portal.length).toBeLessThanOrEqual(BOTTOM_NAV_MAX);
  });

  it("has the import entry at three places that open one page (#646)", () => {
    const entries = NAV.staff.filter((i) => i.labelKey === "import");
    expect(entries.map((i) => i.segment)).toEqual(["students/import", "teachers/import", "tuition/import"]);
    for (const e of entries) expect(navHref("staff", e.target ?? e.segment)).toBe("/staff/students/import");
    // The Students item does not light up on the wizard; the entry does.
    expect(isActive("/staff/students/import", "staff", "students")).toBe(false);
    expect(isActive("/staff/students/import", "staff", "students/import")).toBe(true);
  });

  it("builds hrefs and active states", () => {
    expect(navHref("staff", "")).toBe("/staff");
    expect(navHref("teacher", "timetable")).toBe("/teacher/timetable");
    expect(isActive("/staff", "staff", "")).toBe(true);
    expect(isActive("/staff/students", "staff", "")).toBe(false);
    expect(isActive("/staff/students/42", "staff", "students")).toBe(true);
    expect(isActive("/staff/studentsx", "staff", "students")).toBe(false);
    // Nested item (#306): on payroll/rates only "Đơn giá dạy" is active, not "Bảng lương".
    expect(isActive("/staff/payroll/rates", "staff", "payroll/rates")).toBe(true);
    expect(isActive("/staff/payroll/rates", "staff", "payroll")).toBe(false);
    expect(isActive("/staff/payroll", "staff", "payroll")).toBe(true);
    expect(isActive("/staff/payroll/rates", "staff", "payroll/rates")).toBe(true);
    // #176: absence and attendance pages belong to "Thêm"; results stay under "Học tập".
    expect(isActive("/portal/absence", "portal", "more")).toBe(true);
    expect(isActive("/portal/attendance", "portal", "more")).toBe(true);
    expect(isActive("/portal/learning/results", "portal", "more")).toBe(false);
    expect(isActive("/portal/learning/results", "portal", "learning")).toBe(true);
    expect(sectionSegments("portal")).toEqual(["schedule", "learning", "payments", "more"]);
  });
});
