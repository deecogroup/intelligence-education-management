import { describe, expect, it } from "vitest";
import { TEMPLATE_PARAMS } from "@/lib/messaging/templates/params";
import { missingFieldsText } from "./texts";

describe("missingFieldsText", () => {
  it("names what is missing, within the template parameter's length", () => {
    expect(missingFieldsText(["dates", "reason"])).toBe("ngày nghỉ và lý do");
    const all = missingFieldsText(["student", "dates", "reason"]);
    expect(all).toBe("học viên, ngày nghỉ và lý do");
    expect(all.length).toBeLessThanOrEqual(TEMPLATE_PARAMS.thong_tin_thieu.maxLength);
  });
});
