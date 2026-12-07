import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "./actions";
import { AUDIT_METADATA_SCHEMAS, validateAuditMetadata } from "./metadata";
import { isForbiddenMetadataKey } from "./sanitize";

describe("AUDIT_METADATA_SCHEMAS", () => {
  it("has an allowlist for every audit action, and nothing else", () => {
    expect(Object.keys(AUDIT_METADATA_SCHEMAS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it("allows no key that the generic sanitiser would drop", () => {
    for (const shape of Object.values(AUDIT_METADATA_SCHEMAS)) {
      for (const key of Object.keys(shape)) expect(isForbiddenMetadataKey(key), key).toBe(false);
    }
  });
});

describe("validateAuditMetadata", () => {
  it("keeps listed keys with valid values", () => {
    expect(validateAuditMetadata("auth.sign_in_failed", { reason: "wrong_password", method: "password" })).toEqual({
      data: { reason: "wrong_password", method: "password" },
      dropped: [],
    });
    expect(validateAuditMetadata("permission.denied", { permission: "import.upload", role: null })).toEqual({
      data: { permission: "import.upload", role: null },
      dropped: [],
    });
  });

  it("drops keys the action does not list, even harmless-looking ones", () => {
    const { data, dropped } = validateAuditMetadata("auth.sign_in", {
      method: "password",
      student: "Nguyễn Văn An",
      requestedBranchId: "3f2a1c4e-0000-4000-8000-000000000001",
      smsCode: "123456",
    });
    expect(data).toEqual({ method: "password" });
    expect(dropped.sort()).toEqual(["requestedBranchId", "smsCode", "student"]);
  });

  it("drops listed keys whose value has the wrong shape", () => {
    const { data, dropped } = validateAuditMetadata("permission.denied", {
      permission: "0100 123 456",
      role: "superuser",
    });
    expect(data).toEqual({});
    expect(dropped.sort()).toEqual(["permission", "role"]);
  });

  it("allows no metadata for actions without a list", () => {
    expect(validateAuditMetadata("auth.sign_out", { reason: "x" }).dropped).toEqual(["reason"]);
    expect(validateAuditMetadata("seed.created", undefined)).toEqual({ data: {}, dropped: [] });
  });

  it("does not echo malformed keys and refuses non-object input", () => {
    expect(validateAuditMetadata("auth.sign_in", { "Nguyễn Văn An": 1 }).dropped).toEqual(["<invalid key>"]);
    expect(validateAuditMetadata("auth.sign_in", "0100123456").dropped).toEqual(["<root>"]);
    expect(validateAuditMetadata("auth.sign_in", ["x"]).dropped).toEqual(["<root>"]);
  });

  it("ignores inherited properties such as __proto__ or toString", () => {
    const input = JSON.parse('{"__proto__": {"method": "password"}, "toString": "x"}');
    expect(validateAuditMetadata("auth.sign_in", input).data).toEqual({});
  });
});
