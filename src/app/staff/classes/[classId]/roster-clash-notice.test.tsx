import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { clashingStudents, RosterClashNotice } from "./roster-clash-notice";

const CLASS_ID = "00000000-0000-4000-8000-0000000c0002";
const clash = (studentId: string, fullName: string, studentCode: string) => ({ kind: "student", severity: "override", studentId, studentCode, fullName });
const error = { code: "classes.clashes" as const, details: { clashes: [clash("s1", "Học Viên Một (Mẫu)", "HV-1"), clash("s1", "Học Viên Một (Mẫu)", "HV-1"), clash("s2", "Học Viên Hai (Mẫu)", "HV-2"), { kind: "capacity", severity: "warning" }], canOverride: false } };

describe("RosterClashNotice (#604, transfer and next-level placement)", () => {
  it("names each clashing student once", () => {
    expect(clashingStudents(error as never)).toEqual(["Học Viên Một (Mẫu) (HV-1)", "Học Viên Hai (Mẫu) (HV-2)"]);
    expect(clashingStudents({ code: "classes.clashes" } as never)).toEqual([]);
  });
  it("shows the message and links to the class's roster tab", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="vi" messages={vi}>
        <RosterClashNotice classId={CLASS_ID} names={clashingStudents(error as never)} testId="n" />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("Học Viên Một (Mẫu) (HV-1), Học Viên Hai (Mẫu) (HV-2)");
    expect(html).toContain(`href="/staff/classes/${CLASS_ID}?tab=roster"`);
    expect(html).toContain("Mở Danh sách lớp");
  });
});
