import { describe, expect, it } from "vitest";
import { TEMPLATE_PARAMS } from "@/lib/messaging/templates/params";
import { dateButtonTitle, missingFieldsText } from "./texts";

describe("missingFieldsText", () => {
  it("names what is missing, within the template parameter's length", () => {
    expect(missingFieldsText(["dates", "reason"])).toBe("ngày vắng và lý do");
    const all = missingFieldsText(["student", "dates", "reason"]);
    expect(all).toBe("học viên, ngày vắng và lý do");
    expect(all.length).toBeLessThanOrEqual(TEMPLATE_PARAMS.thong_tin_thieu.maxLength);
  });
});

describe("dateButtonTitle", () => {
  it("uses the glossary's short weekday, Sunday as CN", () => {
    expect(dateButtonTitle("2027-01-07")).toBe("Nghỉ T5 07/01");
    expect(dateButtonTitle("2027-01-10")).toBe("Nghỉ CN 10/01");
  });
});
