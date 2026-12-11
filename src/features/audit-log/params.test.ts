import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from "@/lib/audit/actions";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import vi from "../../../messages/vi.json";
import { auditLogQuery, decodeAuditLogCursor, defaultRange, encodeAuditLogCursor, parseAuditLogParams, viewedMetadata } from "./params";

const TODAY = "2026-12-09";
const ID = "0a1b2c3d-1111-4222-8333-444455556666";

describe("audit log filters from the URL", () => {
  it("defaults to the last 30 days with no user, action or branch", () => {
    const p = parseAuditLogParams({}, TODAY);
    expect(p.filters).toEqual({ from: "2026-11-10", to: TODAY, userId: null, action: null, branchId: null });
    expect(p.filtered).toBe(false);
    expect(p.cursor).toBeNull();
    expect(defaultRange("2026-03-01")).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  });

  it("reads days, user, action and branch", () => {
    const p = parseAuditLogParams({ from: "2026-12-01", to: "2026-12-05", user: ID.toUpperCase(), action: "payment.voided", branch: ID }, TODAY);
    expect(p.filters).toEqual({ from: "2026-12-01", to: "2026-12-05", userId: ID, action: "payment.voided", branchId: ID });
    expect(p.filtered).toBe(true);
  });

  it("drops malformed values instead of failing, and flags a bad user or branch", () => {
    const p = parseAuditLogParams({ from: "2026-02-30", to: "x", user: "nope", branch: "1", action: "drop table" }, TODAY);
    expect(p.filters).toEqual({ from: "2026-11-10", to: TODAY, userId: null, action: null, branchId: null });
    expect(p.userProblem).toBe(true);
    expect(p.branchProblem).toBe(true);
  });

  it("swaps a reversed range", () => {
    const p = parseAuditLogParams({ from: "2026-12-05", to: "2026-12-01" }, TODAY);
    expect(p.filters.from).toBe("2026-12-01");
    expect(p.filters.to).toBe("2026-12-05");
  });

  it("round-trips a filter set through the query string", () => {
    const filters = { from: "2026-12-01", to: TODAY, userId: ID, action: "setting.changed" as const, branchId: ID };
    const q = auditLogQuery(filters, TODAY, { occurredAt: "2026-12-08T10:11:12.123456Z", id: "42" });
    const back = parseAuditLogParams(Object.fromEntries(new URLSearchParams(q.slice(1))), TODAY);
    expect(back.filters).toEqual(filters);
    expect(back.cursor).toEqual({ occurredAt: "2026-12-08T10:11:12.123456Z", id: "42" });
    expect(auditLogQuery(parseAuditLogParams({}, TODAY).filters, TODAY)).toBe("");
  });
});

describe("keyset cursor", () => {
  it("keeps microseconds and a numeric id, and rejects anything else", () => {
    const c = { occurredAt: "2026-12-08T10:11:12.123456Z", id: "9007199254740993" };
    expect(decodeAuditLogCursor(encodeAuditLogCursor(c))).toEqual(c);
    expect(decodeAuditLogCursor("2026-12-08T10:11:12Z_5")).toBeNull();
    expect(decodeAuditLogCursor("2026-13-08T10:11:12.123456Z_5")).toBeNull();
    expect(decodeAuditLogCursor("2026-12-08T10:11:12.123456Z_5; drop")).toBeNull();
    expect(decodeAuditLogCursor("x")).toBeNull();
    expect(decodeAuditLogCursor(undefined)).toBeNull();
  });
});

describe("Vietnamese texts are complete", () => {
  const m = vi.auditLog;
  it("has a label for every audit action (AC1) and entity type", () => {
    for (const a of AUDIT_ACTIONS) expect((m.action as Record<string, string>)[a.replace(/\./g, "_")], `action.${a}`).toBeTruthy();
    for (const e of AUDIT_ENTITY_TYPES) expect((m.entity as Record<string, string>)[e], `entity.${e}`).toBeTruthy();
    expect(new Set(AUDIT_ACTIONS.map((a) => a.replace(/\./g, "_"))).size).toBe(AUDIT_ACTIONS.length);
  });
  it("labels the platform support and system actors", () => {
    expect(m.actor.platform).toBe("Bộ phận hỗ trợ");
    expect(m.actor.system).toBeTruthy();
  });
});

describe("audit_log.viewed metadata", () => {
  it("uses only keys the action allows, and only the filters set", () => {
    const meta = viewedMetadata({ from: "2026-12-01", to: TODAY, userId: ID, action: "setting.changed", branchId: ID }, true);
    expect(meta).toEqual({ from: "2026-12-01", to: TODAY, userId: ID, action: "setting.changed", branchId: ID, paged: true });
    expect(validateAuditMetadata("audit_log.viewed", meta)).toEqual({ data: meta, dropped: [] });
    expect(viewedMetadata({ from: "2026-12-01", to: TODAY, userId: null, action: null, branchId: null }, false)).toEqual({
      from: "2026-12-01",
      to: TODAY,
      paged: false,
    });
  });
});
