import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyZaloSignature } from "./zalo-signature";

const base = { appId: "fake-app", secret: "fake-webhook-secret-0001", rawBody: '{"a":"ữ"}', timestamp: "1800000000000" };
const mac = (p = base) => createHash("sha256").update(p.appId + p.rawBody + p.timestamp + p.secret, "utf8").digest("hex");

describe("verifyZaloSignature", () => {
  it("accepts the right signature over a string or the raw bytes", () => {
    expect(verifyZaloSignature({ ...base, header: `mac=${mac()}` })).toBe(true);
    expect(verifyZaloSignature({ ...base, rawBody: new TextEncoder().encode(base.rawBody), header: `mac=${mac().toUpperCase()}` })).toBe(true);
  });

  it("refuses a missing, malformed or wrong signature", () => {
    for (const header of [null, undefined, "", mac(), `mac=${"0".repeat(64)}`, `mac=${mac().slice(1)}`, `mac=${"z".repeat(64)}`]) {
      expect(verifyZaloSignature({ ...base, header }), String(header)).toBe(false);
    }
  });

  it("refuses when any signed part differs", () => {
    const header = `mac=${mac()}`;
    expect(verifyZaloSignature({ ...base, appId: "other-app", header })).toBe(false);
    expect(verifyZaloSignature({ ...base, secret: `${base.secret}x`, header })).toBe(false);
    expect(verifyZaloSignature({ ...base, timestamp: "1800000000001", header })).toBe(false);
    expect(verifyZaloSignature({ ...base, rawBody: `${base.rawBody} `, header })).toBe(false);
  });
});
