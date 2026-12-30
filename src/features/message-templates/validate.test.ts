import { describe, expect, it } from "vitest";
import { MESSAGE_TYPES } from "@/db/schema";
import { MESSAGE_TEMPLATE_SOURCES, isSeededType } from "@/lib/messaging/templates/catalog";
import { TEMPLATE_PARAMS } from "@/lib/messaging/templates/params";
import viMessages from "../../../messages/vi.json";
import { allowedParams, checkTemplateBody, measureTemplate, normalizeTemplateBody, previewTemplate, ZALO_TEMPLATE_ID_PATTERN } from "./validate";

describe("template text checks (#130 AC2)", () => {
  it("normalises to NFC with plain line breaks and trims", () => {
    expect(normalizeTemplateBody("  Xin chào\r\nbạn\r  ")).toBe("Xin chào\nbạn");
    expect(normalizeTemplateBody("é")).toBe("é");
  });

  it("every built-in text of the catalog passes its own checks (so the editor opens on a valid text)", () => {
    for (const s of MESSAGE_TEMPLATE_SOURCES.filter((x) => isSeededType(x.type))) {
      const type = s.type as (typeof MESSAGE_TYPES)[number];
      expect(checkTemplateBody(type, "zalo", s.zalo), `${type} zalo`).toBeNull();
      if (s.sms !== null) expect(checkTemplateBody(type, "sms", s.sms), `${type} sms`).toBeNull();
    }
  });

  it("has no SMS text for the invitation to follow on Zalo, and never a link in any SMS (#137)", () => {
    expect(checkTemplateBody("zalo_follow_invite", "sms", "Mẫu")).toEqual({ code: "validation.invalid" });
    expect(checkTemplateBody("zalo_follow_invite", "zalo", "Mời Phụ huynh\nLiên kết Zalo: {lien_ket_zalo}")).toBeNull();
    // The button line is not part of the measured body.
    expect(measureTemplate("zalo", "A\nLiên kết Zalo: {lien_ket_zalo}").used).toBe(1);
  });

  it("refuses an invitation to follow on Zalo without its link, the only one a parent gets (#137)", () => {
    const missing = { code: "template.missing_param", meta: { names: "{lien_ket_zalo}" } };
    expect(checkTemplateBody("zalo_follow_invite", "zalo", "Mời Phụ huynh theo dõi Zalo của {ten_trung_tam}")).toEqual(missing);
    // Naming it without the braces is not the link.
    expect(checkTemplateBody("zalo_follow_invite", "zalo", "Liên kết Zalo: lien_ket_zalo")).toEqual(missing);
    // No other type needs one.
    expect(checkTemplateBody("makeup_reminder", "zalo", "Mẫu")).toBeNull();
    expect(viMessages.errors.template.missing_param).toContain("{names}");
  });

  it("names every unknown parameter, in order, without repeating", () => {
    expect(checkTemplateBody("makeup_reminder", "sms", "{x_y} {so_tien} {x_y} {ten_hoc_vien}")).toEqual({
      code: "template.unknown_param",
      meta: { names: "{x_y}, {so_tien}" },
    });
  });

  it("offers each type only the parameters of the catalog", () => {
    expect(allowedParams("makeup_reminder")).not.toContain("so_tien");
    expect(allowedParams("payment_reminder")).toContain("so_tien");
  });

  it("refuses braces that are not a well-formed parameter", () => {
    for (const body of ["{ten_hoc_vien", "ten_hoc_vien}", "{Ten_hoc_vien}", "{ }", "{{ten_hoc_vien}"]) {
      expect(checkTemplateBody("makeup_reminder", "sms", body)?.code, body).toBe("template.stray_brace");
    }
  });

  it("refuses the portal link in an SMS but not in a Zalo text", () => {
    expect(checkTemplateBody("lesson_report_ready", "sms", "Xem {lien_ket}")).toEqual({ code: "template.link_in_sms" });
    expect(checkTemplateBody("lesson_report_ready", "zalo", "Xem lịch tại: {lien_ket}")).toBeNull();
  });

  it("measures at maximum parameter length: Zalo characters without the button line, SMS segments", () => {
    // ten_hoc_vien counts 30 characters
    expect(measureTemplate("zalo", "{ten_hoc_vien}")).toEqual({ unit: "zns_chars", used: 30, limit: 400, over: false });
    // the "label: {lien_ket}" line is the button, not body text
    expect(measureTemplate("zalo", "Xin chào\nXem lịch: {lien_ket}").used).toBe("Xin chào".length);
    // a button label longer than the button allows is refused even when the body fits
    expect(checkTemplateBody("lesson_report_ready", "zalo", `Chào\n${"b".repeat(31)}: {lien_ket}`)).toEqual({ code: "template.too_long", meta: { used: 31, limit: 30 } });
    expect(checkTemplateBody("lesson_report_ready", "zalo", `Chào\n${"b".repeat(30)}: {lien_ket}`)).toBeNull();
    expect(measureTemplate("sms", "a".repeat(70))).toMatchObject({ used: 1, over: false });
    expect(measureTemplate("sms", "a".repeat(71))).toMatchObject({ used: 2 });
    expect(measureTemplate("sms", "a".repeat(268))).toMatchObject({ used: 4, limit: 4, over: false });
    expect(measureTemplate("sms", "a".repeat(269))).toMatchObject({ used: 5, over: true });
  });

  it("refuses a text over the channel limit at maximum parameter length, with the numbers", () => {
    expect(checkTemplateBody("makeup_reminder", "zalo", "a".repeat(401))).toEqual({ code: "template.too_long", meta: { used: 401, limit: 400 } });
    // short text, but the parameters at their longest do not fit: 3 x 30 + 190 = 280 characters = 5 segments
    expect(checkTemplateBody("makeup_reminder", "sms", `{ten_hoc_vien}{ten_lop}{ten_trung_tam}${"a".repeat(190)}`)?.code).toBe("template.too_long");
  });

  it("refuses an empty text and one longer than the stored maximum", () => {
    expect(checkTemplateBody("makeup_reminder", "sms", "")).toEqual({ code: "validation.required" });
    expect(checkTemplateBody("makeup_reminder", "sms", "a".repeat(2001))).toEqual({ code: "validation.too_long" });
  });

  it("previews with the fake example values, or null for a text that cannot render", () => {
    expect(previewTemplate("Chào {ten_hoc_vien}")).toBe("Chào Lê Thu Hà (Mẫu)");
    expect(previewTemplate("Chào {khong_co}")).toBeNull();
    expect(previewTemplate("Chào {ten_hoc_vien}")).not.toContain("{");
  });

  it("Zalo template ids: letters, digits, underscore and hyphen, 1 to 64", () => {
    for (const ok of ["a", "zns_123-A", "a".repeat(64)]) expect(ZALO_TEMPLATE_ID_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ["", "a".repeat(65), "có dấu", "a b", "a/b"]) expect(ZALO_TEMPLATE_ID_PATTERN.test(bad), bad).toBe(false);
  });
});

describe("Vietnamese help for every parameter (messages/vi.json messageSettings.params)", () => {
  it("has a label for each declared parameter and none for an unknown one", () => {
    const labels = (viMessages as unknown as { messageSettings: { params: Record<string, string> } }).messageSettings.params;
    expect(Object.keys(labels).sort()).toEqual(Object.keys(TEMPLATE_PARAMS).sort());
  });
});
