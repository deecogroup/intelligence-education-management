import { describe, expect, it } from "vitest";
import { MESSAGE_ERRORS, MESSAGE_STATUSES, MESSAGE_TYPES } from "@/db/schema";
import { localMidnightUtc } from "@/features/commission/form";
import vi from "../../../messages/vi.json";
import {
  addDays,
  branchParam,
  decodeMessageLogCursor,
  defaultRange,
  encodeMessageLogCursor,
  messageLogQuery,
  parseMessageLogParams,
} from "./params";
import { LOG_CHANNELS, RETRY_REFUSALS } from "./types";

const TODAY = "2026-12-09";
const ID = "0a1b2c3d-1111-4222-8333-444455556666";

describe("message log filters from the URL", () => {
  it("defaults to the last 30 days, every type and status, no branch or student", () => {
    const p = parseMessageLogParams({}, TODAY);
    expect(p.filters).toEqual({ from: "2026-11-10", to: TODAY, branchId: null, types: [], statuses: [], studentId: null });
    expect(p.filtered).toBe(false);
    expect(p.cursor).toBeNull();
    expect(defaultRange("2026-03-01")).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  });

  it("reads days, branch, student, repeated and comma-separated types and statuses", () => {
    const p = parseMessageLogParams(
      { from: "2026-12-01", to: "2026-12-05", branch: ID.toUpperCase(), student: ID, type: ["absent_notice", "payment_reminder"], status: "failed,sent" },
      TODAY,
    );
    expect(p.filters).toEqual({
      from: "2026-12-01",
      to: "2026-12-05",
      branchId: ID,
      types: ["absent_notice", "payment_reminder"],
      statuses: ["failed", "sent"],
      studentId: ID,
    });
    expect(p.filtered).toBe(true);
  });

  it("drops malformed values instead of failing, and flags a bad branch", () => {
    const p = parseMessageLogParams({ from: "2026-02-30", to: "x", branch: "nope", student: "1", type: ["bogus", "absent_notice"], status: "bogus" }, TODAY);
    expect(p.filters.from).toBe("2026-11-10");
    expect(p.filters.to).toBe(TODAY);
    expect(p.filters.branchId).toBeNull();
    expect(p.branchProblem).toBe(true);
    expect(p.filters.studentId).toBeNull();
    expect(p.filters.types).toEqual(["absent_notice"]);
    expect(p.filters.statuses).toEqual([]);
    expect(branchParam({ branch: ID })).toBe(ID);
    expect(branchParam({ branch: "nope" })).toBeNull();
  });

  it("swaps a reversed range", () => {
    const p = parseMessageLogParams({ from: "2026-12-05", to: "2026-12-01" }, TODAY);
    expect(p.filters.from).toBe("2026-12-01");
    expect(p.filters.to).toBe("2026-12-05");
  });

  it("round-trips a filter set through the query string", () => {
    const filters = { from: "2026-12-01", to: TODAY, branchId: ID, types: ["absent_notice" as const], statuses: ["failed" as const], studentId: null };
    const q = messageLogQuery(filters, TODAY, { createdAt: "2026-12-08T10:11:12.123456Z", id: ID });
    const back = parseMessageLogParams(Object.fromEntries(new URLSearchParams(q.slice(1))), TODAY);
    expect(back.filters).toEqual(filters);
    expect(back.cursor).toEqual({ createdAt: "2026-12-08T10:11:12.123456Z", id: ID });
    expect(messageLogQuery(parseMessageLogParams({}, TODAY).filters, TODAY)).toBe("");
  });
});

describe("keyset cursor", () => {
  it("keeps microseconds and rejects anything else", () => {
    const c = { createdAt: "2026-12-08T10:11:12.123456Z", id: ID };
    expect(decodeMessageLogCursor(encodeMessageLogCursor(c))).toEqual(c);
    expect(decodeMessageLogCursor("2026-12-08T10:11:12Z_" + ID)).toBeNull();
    expect(decodeMessageLogCursor("2026-13-08T10:11:12.123456Z_" + ID)).toBeNull();
    expect(decodeMessageLogCursor("x")).toBeNull();
    expect(decodeMessageLogCursor(undefined)).toBeNull();
  });
});

describe("local-day bounds", () => {
  it("turns local days into UTC instants in the tenant's time zone (inclusive to-day)", () => {
    expect(localMidnightUtc("2026-12-09", "Asia/Ho_Chi_Minh").toISOString()).toBe("2026-12-08T17:00:00.000Z");
    expect(localMidnightUtc(addDays("2026-12-09", 1), "Asia/Ho_Chi_Minh").toISOString()).toBe("2026-12-09T17:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("Vietnamese texts are complete", () => {
  const m = vi.messageLog;
  it("has a label for every status, error, type, channel and retry result", () => {
    for (const s of MESSAGE_STATUSES) expect((m.status as Record<string, string>)[s], `status.${s}`).toBeTruthy();
    for (const e of MESSAGE_ERRORS) expect((m.error as Record<string, string>)[e], `error.${e}`).toBeTruthy();
    for (const t of MESSAGE_TYPES) expect((m.type as Record<string, string>)[t], `type.${t}`).toBeTruthy();
    for (const c of LOG_CHANNELS) expect((m.channel as Record<string, string>)[c], `channel.${c}`).toBeTruthy();
    for (const r of RETRY_REFUSALS) expect((m.retry.result as Record<string, string>)[r], `retry.result.${r}`).toBeTruthy();
    expect(MESSAGE_TYPES).toHaveLength(11);
  });
});
