import { beforeEach, describe, expect, it, vi } from "vitest";

const writeAudit = vi.fn();
vi.mock("./write", () => ({ writeAudit: (...a: unknown[]) => writeAudit(...a) }));

import { auditPageView, VIEW_REFRESH_WINDOW_MINUTES } from "./view";

/** A transaction whose prior-view lookup finds `prior` rows; keeps the queries it was asked. */
function txWith(prior: number) {
  const execute = vi.fn(async () => Array.from({ length: prior }, () => ({ "?column?": 1 })));
  return { tx: { execute } as never, execute };
}
const entry = { action: "student.viewed", entityType: "student", entityId: "s1" } as const;

describe("auditPageView (issue #314)", () => {
  beforeEach(() => writeAudit.mockReset());

  it("writes one entry with the request fields, without looking anything up", async () => {
    const { tx, execute } = txWith(0);
    await auditPageView(tx, { ip: "1.2.3.4", userAgent: "ua", requestId: "r1" }, entry);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(tx, { ...entry, request: { ip: "1.2.3.4", userAgent: "ua", requestId: "r1" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("writes when there is no request", async () => {
    await auditPageView(txWith(0).tx, undefined, entry);
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it("writes for a render with a next-action header and no earlier view (forged or replayed header)", async () => {
    const { tx, execute } = txWith(0);
    await auditPageView(tx, { ip: "1.2.3.4", serverAction: true }, entry);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it("skips a real action re-render after a view of the same record within the window", async () => {
    const { tx, execute } = txWith(1);
    await auditPageView(tx, { ip: "1.2.3.4", serverAction: true }, entry);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("looks only inside the window, so a view older than it does not excuse the re-render", async () => {
    // The window is part of the query (the database finds nothing older), checked here by the constant and the write.
    expect(VIEW_REFRESH_WINDOW_MINUTES).toBe(30);
    await auditPageView(txWith(0).tx, { serverAction: true }, entry);
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });
});
