import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { importFieldKeys, importFields } from "./fields";
import { checkMapping, headerSignature, suggestMapping } from "./mapping";

describe("suggestMapping", () => {
  it("matches Vietnamese headers with or without accents", () => {
    expect(suggestMapping(["Họ và tên", "Ngày sinh", "SĐT phụ huynh", "Ghi chú"])).toEqual([
      "studentFullName",
      "dateOfBirth",
      "parentPhone",
      "notes",
    ]);
    expect(suggestMapping(["HO VA TEN", "ngay sinh", "sdt ph", "ghi chu"])).toEqual([
      "studentFullName",
      "dateOfBirth",
      "parentPhone",
      "notes",
    ]);
  });

  it("tells student and parent phone apart and uses each field once", () => {
    expect(suggestMapping(["Tên HV", "SĐT HV", "SĐT PH", "Số điện thoại"])).toEqual([
      "studentFullName",
      "studentPhone",
      "parentPhone",
      null,
    ]);
  });

  it("matches a synonym inside a longer header", () => {
    expect(suggestMapping(["STT", "Họ tên học viên (*)", "Phụ huynh - họ tên", "Trình độ đầu vào"])).toEqual([
      null,
      "studentFullName",
      "parentFullName",
      "level",
    ]);
  });

  it("does not guess the center class from a bare 'Lớp' column", () => {
    expect(suggestMapping(["Lớp", "Khối"])).toEqual([null, "schoolGrade"]);
  });

  it("uses a generic phone header when nothing more specific exists", () => {
    expect(suggestMapping(["Tên", "Số điện thoại", "Zalo"])).toEqual(["studentFullName", "parentPhone", null]);
  });

  it("leaves unknown and blank headers unmapped", () => {
    expect(suggestMapping(["", "Cột lạ", "xyz"])).toEqual([null, null, null]);
  });
});

describe("checkMapping", () => {
  const headers = ["Họ tên", "SĐT", "Ghi chú"];

  it("accepts a complete mapping", () => {
    expect(checkMapping(headers, ["studentFullName", "parentPhone", null])).toBeNull();
  });

  it("names the required fields left unmapped", () => {
    expect(checkMapping(headers, ["studentFullName", null, "notes"])).toEqual({
      code: "missingRequired",
      fields: ["parentPhone"],
    });
    expect(checkMapping(headers, [null, null, null])).toEqual({
      code: "missingRequired",
      fields: ["studentFullName", "parentPhone"],
    });
  });

  it("rejects a field mapped twice, unknown fields and the wrong column count", () => {
    expect(checkMapping(headers, ["studentFullName", "parentPhone", "parentPhone"])).toEqual({
      code: "duplicateField",
      fields: ["parentPhone"],
    });
    expect(checkMapping(headers, ["studentFullName", "parentPhone", "salary"])).toEqual({ code: "unknownField" });
    expect(checkMapping(headers, ["studentFullName", "parentPhone"])).toEqual({ code: "columnCount" });
  });
});

describe("headerSignature", () => {
  it("ignores accents, case and spacing but not column order", () => {
    expect(headerSignature(["Họ tên", "SĐT"])).toBe(headerSignature(["HO TEN ", "sdt"]));
    expect(headerSignature(["Họ tên", "SĐT"])).not.toBe(headerSignature(["SĐT", "Họ tên"]));
  });
});

describe("field catalogue", () => {
  it("has a Vietnamese label for every field", () => {
    for (const key of importFieldKeys) expect(vi.import.fields[key], key).toBeTruthy();
  });

  it("does not use one synonym for two fields", () => {
    const seen = new Map<string, string>();
    for (const f of importFields) {
      for (const s of [...f.synonyms, ...(f.fallbackSynonyms ?? [])]) {
        expect(seen.get(s), `${s} in ${f.key}`).toBeUndefined();
        seen.set(s, f.key);
      }
    }
  });
});

describe("teachers, rooms and classes (#177)", () => {
  it("suggests fields for a teacher file", () => {
    expect(suggestMapping(["Họ và tên giáo viên", "SĐT", "Email", "Tên hiển thị", "Hình thức làm việc"], "teachers")).toEqual([
      "teacherFullName",
      "teacherPhone",
      "teacherEmail",
      "teacherDisplayName",
      "employmentType",
    ]);
  });
  it("suggests fields for a room file and needs name and capacity", () => {
    const headers = ["Tên phòng", "Sức chứa", "Thiết bị"];
    expect(suggestMapping(headers, "rooms")).toEqual(["roomName", "roomCapacity", "equipmentNote"]);
    expect(checkMapping(headers, ["roomName", null, null], "rooms")).toEqual({ code: "missingRequired", fields: ["roomCapacity"] });
    expect(checkMapping(headers, ["roomName", "roomCapacity", null], "rooms")).toBeNull();
  });
  it("suggests fields for a class file and needs code, course, start date and schedule", () => {
    const headers = ["Mã lớp", "Tên lớp", "Khóa học", "Giáo viên", "Phòng", "Ngày khai giảng", "Lịch học", "Mã HV", "Họ và tên"];
    const mapping = suggestMapping(headers, "classes");
    expect(mapping).toEqual(["classCode", "className", "courseName", "teacherFullName", "roomName", "startDate", "scheduleText", "studentCode", "studentFullName"]);
    expect(checkMapping(headers, mapping, "classes")).toBeNull();
    expect(checkMapping(headers, ["classCode", null, null, null, null, null, null, null, null], "classes")).toEqual({
      code: "missingRequired",
      fields: ["courseName", "startDate", "scheduleText"],
    });
  });
  it("refuses a student field in a room file", () => {
    expect(checkMapping(["A"], ["studentCode"], "rooms")).toEqual({ code: "unknownField" });
  });
});
