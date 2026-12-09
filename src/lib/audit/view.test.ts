import { beforeEach, describe, expect, it, vi } from "vitest";

const writeAudit = vi.fn();
vi.mock("./write", () => ({ writeAudit: (...a: unknown[]) => writeAudit(...a) }));

import { auditPageView } from "./view";

const tx = {} as never;
const entry = { action: "student.viewed", entityType: "student", entityId: "s1" } as const;

describe("auditPageView (issue #314)", () => {
  beforeEach(() => writeAudit.mockReset());

  it("writes one entry with the request fields", async () => {
    await auditPageView(tx, { ip: "1.2.3.4", userAgent: "ua", requestId: "r1", record: true }, entry);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(tx, { ...entry, request: { ip: "1.2.3.4", userAgent: "ua", requestId: "r1" } });
  });

  it("writes when the request carries no record flag, or there is no request", async () => {
    await auditPageView(tx, { ip: "1.2.3.4" }, entry);
    await auditPageView(tx, undefined, entry);
    expect(writeAudit).toHaveBeenCalledTimes(2);
  });

  it("writes nothing for a Server Action refresh render", async () => {
    await auditPageView(tx, { ip: "1.2.3.4", record: false }, entry);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
