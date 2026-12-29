import { describe, expect, it } from "vitest";
import { ERROR_CODES, ERROR_STATUS, type ErrorCode } from "@/lib/errors";
import { checkErrorText, commitErrorView } from "./step-errors";

const body = (code: string, meta?: Record<string, string>) => ({ error: { code, ...(meta ? { meta } : {}) } });
// A 403 is always the import refusal (see the 403 case below), whatever its code.
const knownBelow500 = ERROR_CODES.filter((c) => ERROR_STATUS[c] < 500 && ERROR_STATUS[c] !== 403);

describe("commit step errors (#70)", () => {
  it.each(knownBelow500)("%s shows its own text, not import.commit_failed", (code) => {
    expect(commitErrorView(ERROR_STATUS[code], body(code)).text).toEqual({ code });
  });

  it("a second tab's commit of a job that is no longer checked shows import.check_first and checks again", () => {
    expect(commitErrorView(409, body("import.check_first"))).toEqual({ text: { code: "import.check_first" }, recheck: true, final: false });
  });

  it("a changed check goes back and checks again", () => {
    expect(commitErrorView(409, body("import.check_changed"))).toEqual({ text: { code: "import.check_changed" }, recheck: true, final: false });
  });

  it.each(["import.blocking", "import.nothing_to_import", "import.reason_required"] as const)("%s is fixed in step 3 without a new check", (code) => {
    expect(commitErrorView(422, body(code))).toEqual({ text: { code }, recheck: false, final: false });
  });

  it("an import that is over (already saved or failed) cannot be committed again", () => {
    expect(commitErrorView(409, body("import.not_editable"))).toEqual({ text: { code: "import.not_editable" }, recheck: false, final: true });
  });

  it("rate limiting may be retried", () => {
    expect(commitErrorView(429, body("rate_limited")).final).toBe(false);
  });

  it("keeps the meta for the text", () => {
    expect(commitErrorView(422, body("import.missing_required", { fields: "fullName" })).text).toEqual({
      code: "import.missing_required",
      meta: { fields: "fullName" },
    });
  });

  it("403 shows the import refusal", () => {
    expect(commitErrorView(403, body("auth.forbidden"))).toEqual({ text: "forbidden", recheck: false, final: true });
  });

  it.each([
    ["an unknown code", 409, body("import.something_new")],
    ["a body without a code", 400, { message: "x" }],
    ["no body", 502, null],
    ["a 5xx with a known code", 500, body("internal")],
    ["import.commit_failed", 500, body("import.commit_failed")],
  ])("%s falls back to import.commit_failed", (_name, status, b) => {
    expect(commitErrorView(status, b)).toEqual({ text: "fallback", recheck: false, final: true });
  });
});

describe("check step errors (#70)", () => {
  it.each(["import.no_mapping", "import.file_missing", "import.file_changed", "import.action_not_allowed"] as ErrorCode[])(
    "%s shows its own text",
    (code) => {
      expect(checkErrorText(ERROR_STATUS[code], body(code))).toEqual({ code });
    },
  );

  it("403 shows the import refusal", () => {
    expect(checkErrorText(403, body("auth.forbidden"))).toBe("forbidden");
  });

  it.each([
    [409, body("import.unknown_reason")],
    [500, body("internal")],
    [502, "<html>"],
  ])("anything else (%s) shows the generic check failure", (status, b) => {
    expect(checkErrorText(status, b)).toBe("fallback");
  });
});

describe("an expired session (issue #62)", () => {
  const unauthenticated = body("auth.unauthenticated");

  it("check and commit steps show errors.auth.unauthenticated on 401", () => {
    expect(checkErrorText(401, unauthenticated)).toEqual({ code: "auth.unauthenticated" });
    expect(commitErrorView(401, unauthenticated).text).toEqual({ code: "auth.unauthenticated" });
    // Even when the body is not JSON (e.g. an HTML answer from a proxy).
    expect(checkErrorText(401, null)).toEqual({ code: "auth.unauthenticated" });
    expect(commitErrorView(401, null).text).toEqual({ code: "auth.unauthenticated" });
  });
});

describe("a malformed overdue setting (issue #267)", () => {
  it("lets the user retry the commit after the owner fixes the setting", () => {
    const v = commitErrorView(409, body("import.overdue_setting_invalid"));
    expect(v.text).toMatchObject({ code: "import.overdue_setting_invalid" });
    expect(v.final).toBe(false);
    expect(v.recheck).toBe(false);
  });
});

describe("class import reasons (#177)", () => {
  it("a missing reason is chosen in the confirm step and the commit may be sent again", () => {
    expect(commitErrorView(422, body("import.reason_required"))).toEqual({ text: { code: "import.reason_required" }, recheck: false, final: false });
  });
});
