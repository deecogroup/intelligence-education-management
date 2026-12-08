import { describe, expect, it } from "vitest";
import { desiredDefaults, planTemplateSync, type DesiredDefault, type StoredDefault } from "./sync-plan";

const want = (body: string, parameters = ["ten_hoc_vien"]): DesiredDefault => ({
  messageType: "absent_notice",
  channel: "sms",
  body,
  parameters,
});
let n = 0;
const row = (revision: number, body: string, active: boolean, extra: Partial<StoredDefault> = {}): StoredDefault => ({
  id: `id-${++n}`,
  ...want(body),
  revision,
  active,
  zaloTemplateId: null,
  ...extra,
});

describe("planTemplateSync", () => {
  it("inserts revision 1 into an empty table", () => {
    expect(planTemplateSync([want("A {ten_hoc_vien}")], [])).toEqual([
      { kind: "insert", revision: 1, ...want("A {ten_hoc_vien}") },
    ]);
  });

  it("does nothing when the active revision has the same text (idempotent)", () => {
    expect(planTemplateSync([want("A")], [row(1, "A", true)])).toEqual([]);
  });

  it("adds a new revision and switches the old one off when the text changed; never edits a body", () => {
    const old = row(2, "A", true);
    const plan = planTemplateSync([want("B")], [row(1, "Z", false), old]);
    expect(plan).toEqual([
      { kind: "deactivate", id: old.id, messageType: "absent_notice", channel: "sms", revision: 2 },
      { kind: "insert", revision: 3, ...want("B") },
    ]);
  });

  it("treats a change of parameters alone as a new text", () => {
    const old = row(1, "A", true);
    expect(planTemplateSync([want("A", ["ngay"])], [old]).map((a) => a.kind)).toEqual(["deactivate", "insert"]);
  });

  it("re-activates a stored revision when the catalog goes back to its text", () => {
    const first = row(1, "A", false);
    const second = row(2, "B", true);
    expect(planTemplateSync([want("A")], [first, second])).toEqual([
      { kind: "deactivate", id: second.id, messageType: "absent_notice", channel: "sms", revision: 2 },
      { kind: "activate", id: first.id, messageType: "absent_notice", channel: "sms", revision: 1 },
    ]);
  });

  it("replaces a revision that carries a Zalo template id rather than reusing it", () => {
    const withId = row(1, "A", true, { zaloTemplateId: "123" });
    expect(planTemplateSync([want("A")], [withId]).map((a) => a.kind)).toEqual(["deactivate", "insert"]);
  });

  it("refuses a built-in default that carries a Zalo template id", () => {
    const withId = { ...want("A"), zaloTemplateId: "123" } as DesiredDefault;
    expect(() => planTemplateSync([withId], [])).toThrow(/must not carry a Zalo template id/);
    for (const d of desiredDefaults()) expect(d).not.toHaveProperty("zaloTemplateId");
  });

  it("switches off an active type and channel the catalog no longer has", () => {
    const orphan = row(1, "A", true, { messageType: "renewal_reminder" });
    expect(planTemplateSync([], [orphan])).toEqual([
      { kind: "deactivate", id: orphan.id, messageType: "renewal_reminder", channel: "sms", revision: 1 },
    ]);
  });

  it("refuses a catalog with the same type and channel twice", () => {
    expect(() => planTemplateSync([want("A"), want("B")], [])).toThrow(/duplicate/);
  });

  it("plans one insert per type and channel for the real catalog, then nothing", () => {
    const first = planTemplateSync(desiredDefaults(), []);
    expect(first.every((a) => a.kind === "insert" && a.revision === 1)).toBe(true);
    const stored = first.map((a, i) => ({ ...(a as DesiredDefault & { revision: number }), id: `r${i}`, active: true, zaloTemplateId: null }));
    expect(planTemplateSync(desiredDefaults(), stored)).toEqual([]);
  });
});
