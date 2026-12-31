import { beforeEach, describe, expect, it, vi } from "vitest";
import { lessonReport, teacher, type Tx } from "@/db";
import type { StaffRole } from "@/db/schema";
import type { PermissionContext } from "@/lib/permissions/map";
import { ForbiddenError } from "@/lib/permissions/map";
import { createFakeLessonSummaryAi } from "@/lib/ai/lesson-summary/fake";
import { LESSON_SUMMARY_INPUT_KEYS, type LessonSummaryInput, type LessonSummaryProvider } from "@/lib/ai/lesson-summary/types";
import { draftLessonSummary, lessonSummaryAvailability, lessonSummaryEnv, type LessonSummaryDeps } from "./summary";

const settings = vi.hoisted(() => ({ enabled: true }));
const sessionRow = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock("@/lib/settings", () => ({
  getTenantSettings: async () => ({ "lesson_summary.ai_enabled": settings.enabled }),
}));
vi.mock("./service", async (importActual) => {
  const actual = await importActual<typeof import("./service")>();
  return { ...actual, loadSession: async () => sessionRow.current };
});

// Everything below is made up.
const TENANT = "00000000-0000-4000-8000-000000000001";
const BRANCH = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000c1";
const ME = "00000000-0000-4000-8000-000000000101";
const OTHER = "00000000-0000-4000-8000-000000000202";

const ctx = (role: StaffRole): PermissionContext => ({
  tenantId: TENANT,
  userId: "00000000-0000-4000-8000-0000000000f1",
  role,
  branchIds: [BRANCH],
});

const session = (over: Record<string, unknown> = {}) => ({
  id: SESSION,
  class_id: "c",
  branch_id: BRANCH,
  status: "taught",
  teacher_id: ME,
  substitute_teacher_id: null,
  may_write: true,
  me: ME,
  ...over,
});

/** A transaction that answers the two reads and the roster, and fails on any write. */
function fakeTx(opts: { teacherRow?: object | null; stored?: boolean; roster?: string[] } = {}) {
  const writes: string[] = [];
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: async () =>
          table === teacher
            ? opts.teacherRow === null
              ? []
              : [opts.teacherRow ?? { fullName: "Phạm Thu Hà", displayName: "Cô Hà" }]
            : table === lessonReport
              ? opts.stored ? [{ id: "r" }] : []
              : [],
      }),
    }),
    execute: async () => (opts.roster ?? ["Trần Thị Mai", "Lê Văn An"]).map((full_name) => ({ full_name })),
    insert: () => (writes.push("insert"), Promise.reject(new Error("write"))),
    update: () => (writes.push("update"), Promise.reject(new Error("write"))),
    delete: () => (writes.push("delete"), Promise.reject(new Error("write"))),
  } as unknown as Tx;
  return { tx, writes };
}

type Recorded = { inputs: LessonSummaryInput[]; provider: LessonSummaryProvider };
function recorder(answer: unknown = { summary: "Hôm nay lớp học bài mới." }): Recorded {
  const inputs: LessonSummaryInput[] = [];
  return {
    inputs,
    provider: {
      name: "fake",
      async summarize(input) {
        inputs.push(structuredClone(input));
        return answer;
      },
    },
  };
}

const deps = (over: Partial<LessonSummaryDeps> & { tx?: ReturnType<typeof fakeTx> } = {}): LessonSummaryDeps & { tx: ReturnType<typeof fakeTx> } => {
  const tx = over.tx ?? fakeTx();
  return { run: (fn) => fn(tx.tx), featureOn: true, provider: createFakeLessonSummaryAi(), ...over, tx };
};

const body = (over: Record<string, unknown> = {}) => ({
  topic: "Present simple",
  content: { vocabulary: "cat, dog", grammar: "He plays", skills: "Speaking" },
  coverage: "full",
  notCovered: [],
  teacherNote: "Cả lớp làm tốt.",
  ...over,
});

const draft = (d: LessonSummaryDeps, role: StaffRole = "teacher", raw: unknown = body(), signal?: AbortSignal) =>
  draftLessonSummary(d, ctx(role), SESSION, raw, signal);

beforeEach(() => {
  settings.enabled = true;
  sessionRow.current = session();
});

describe("draftLessonSummary: what is sent", () => {
  it("sends exactly six keys and none of the excluded fields", async () => {
    const rec = recorder();
    const out = await draft(deps({ provider: rec.provider }), "teacher", {
      ...body({ coverage: "partial", notCovered: ["grammar"] }),
    });
    expect(out).toEqual({ ok: true, data: { summary: "Hôm nay lớp học bài mới.", namesRemoved: false } });
    expect(rec.inputs).toHaveLength(1);
    expect(Object.keys(rec.inputs[0]!)).toEqual([...LESSON_SUMMARY_INPUT_KEYS]);
    expect(rec.inputs[0]).toEqual({
      topic: "Present simple",
      vocabulary: "cat, dog",
      grammar: null, // not covered: never sent
      skills: "Speaking",
      coverage: "partial",
      note: "Cả lớp làm tốt.",
    });
  });

  it("ignores notCovered for a full lesson and drops empty parts", async () => {
    const rec = recorder();
    await draft(deps({ provider: rec.provider }), "teacher", body({ notCovered: ["vocabulary"], content: { vocabulary: "cat", grammar: "", skills: "  " }, teacherNote: "" }));
    expect(rec.inputs[0]).toEqual({ topic: "Present simple", vocabulary: "cat", grammar: null, skills: null, coverage: "full", note: null });
  });

  it("removes student and teacher names, phone numbers, links and emails from every field", async () => {
    const rec = recorder();
    const dirty = (what: string) =>
      `${what}: Trần Thị Mai, Lê Văn An, Phạm Thu Hà, Cô Hà, gọi 0912 345 678, xem https://example.test/a, www.example.test, mail x.y@example.test`;
    const out = await draft(
      deps({ provider: rec.provider }),
      "teacher",
      body({
        topic: dirty("Chủ đề"),
        content: { vocabulary: dirty("Từ vựng"), grammar: dirty("Ngữ pháp"), skills: dirty("Kỹ năng") },
        teacherNote: dirty("Ghi chú"),
      }),
    );
    expect(out).toMatchObject({ ok: true, data: { namesRemoved: true } });
    const sent = JSON.stringify(rec.inputs[0]);
    for (const secret of ["Mai", "An,", "Văn", "Thu Hà", "Cô Hà", "0912", "345", "example", "https", "www", "@"]) {
      expect(sent, secret).not.toContain(secret);
    }
    expect(Object.keys(rec.inputs[0]!)).toHaveLength(6);
    for (const key of ["topic", "vocabulary", "grammar", "skills", "note"] as const) {
      expect(rec.inputs[0]![key], key).toContain("học viên");
    }
  });

  it("never sends a name that appears only in a part that is not covered", async () => {
    const rec = recorder();
    await draft(
      deps({ provider: rec.provider }),
      "teacher",
      body({ coverage: "partial", notCovered: ["skills"], content: { vocabulary: "cat", grammar: "x", skills: "Trần Thị Mai 0912345678" } }),
    );
    expect(JSON.stringify(rec.inputs[0])).not.toMatch(/Mai|0912/);
  });

  it("says nothing was removed when no name was found", async () => {
    expect(await draft(deps())).toMatchObject({ ok: true, data: { namesRemoved: false } });
  });

  it("filters the answer again", async () => {
    const rec = recorder({ summary: "Liên hệ 0912 345 678 nhé" });
    expect(await draft(deps({ provider: rec.provider }))).toMatchObject({ ok: true, data: { summary: "Liên hệ nhé" } });
  });

  it("saves nothing", async () => {
    const d = deps();
    await draft(d);
    expect(d.tx.writes).toEqual([]);
  });

  it("passes the caller's signal so leaving the form cancels the call", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const provider: LessonSummaryProvider = { name: "fake", summarize: (_i, s) => ((seen = s), new Promise(() => {})) };
    const pending = draft(deps({ provider }), "teacher", body(), controller.signal);
    await vi.waitFor(() => expect(seen).toBeDefined());
    controller.abort();
    expect(await pending).toEqual({ ok: false, error: { code: "lesson_summary.unavailable" } });
    expect(seen?.aborted).toBe(true);
  });

  it("makes the AI call outside the transaction", async () => {
    let inside = false;
    let during: boolean | undefined;
    const provider: LessonSummaryProvider = { name: "fake", summarize: async () => ((during = inside), { summary: "ok" }) };
    const tx = fakeTx();
    await draft({ run: async (fn) => ((inside = true), fn(tx.tx).finally(() => (inside = false))), featureOn: true, provider });
    expect(during).toBe(false);
  });
});

describe("draftLessonSummary: who", () => {
  it("lets the session's teacher and the substitute", async () => {
    expect((await draft(deps())).ok).toBe(true);
    sessionRow.current = session({ teacher_id: OTHER, substitute_teacher_id: ME });
    expect((await draft(deps())).ok).toBe(true);
  });

  it.each(["owner", "branch_manager", "accountant", "sales", "hr"] as const)("refuses %s with 403 and never calls the AI", async (role) => {
    const rec = recorder();
    await expect(draft(deps({ provider: rec.provider }), role)).rejects.toBeInstanceOf(ForbiddenError);
    expect(rec.inputs).toEqual([]);
  });

  it("refuses the class teacher of a covered session", async () => {
    sessionRow.current = session({ substitute_teacher_id: OTHER });
    const rec = recorder();
    await expect(draft(deps({ provider: rec.provider }))).rejects.toMatchObject({ reason: "own", resource: "lesson_summary" });
    expect(rec.inputs).toEqual([]);
  });

  it("answers not_found for another teacher's session and for one the caller cannot see", async () => {
    sessionRow.current = session({ teacher_id: OTHER });
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "not_found" } });
    sessionRow.current = session({ me: null });
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "not_found" } });
    sessionRow.current = null;
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it("refuses a session of a branch the caller does not work in", async () => {
    // loadSession answers null for it (branch check), which is not_found.
    sessionRow.current = null;
    expect(await draft(deps())).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("draftLessonSummary: switches and the window", () => {
  it("answers not_found when the feature flag is off, before anything is read", async () => {
    const run = vi.fn();
    expect(await draft({ run, featureOn: false, provider: createFakeLessonSummaryAi() })).toEqual({ ok: false, error: { code: "not_found" } });
    expect(run).not.toHaveBeenCalled();
  });

  it("answers lesson_summary.off when the center's setting is off", async () => {
    settings.enabled = false;
    const rec = recorder();
    expect(await draft(deps({ provider: rec.provider }))).toEqual({ ok: false, error: { code: "lesson_summary.off" } });
    expect(rec.inputs).toEqual([]);
  });

  it("answers unavailable without a provider", async () => {
    expect(await draft(deps({ provider: null }))).toEqual({ ok: false, error: { code: "lesson_summary.unavailable" } });
  });

  it("answers unavailable and sends nothing when the names cannot be read", async () => {
    const rec = recorder();
    expect(await draft(deps({ provider: rec.provider, tx: fakeTx({ teacherRow: null }) }))).toEqual({ ok: false, error: { code: "lesson_summary.unavailable" } });
    sessionRow.current = session({ me: null, teacher_id: null, substitute_teacher_id: null });
    expect((await draft(deps({ provider: rec.provider }))).ok).toBe(false);
    expect(rec.inputs).toEqual([]);
  });

  it("refuses like saving when the window is closed, the session cancelled or not yet taught", async () => {
    sessionRow.current = session({ may_write: false });
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "lesson_report.closed" } });
    sessionRow.current = session({ status: "cancelled" });
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "lesson_report.session_cancelled" } });
    sessionRow.current = session({ status: "scheduled" });
    expect(await draft(deps())).toEqual({ ok: false, error: { code: "lesson_report.attendance_first" } });
    // A stored report makes the draft fine even if the session is no longer marked taught.
    expect((await draft(deps({ tx: fakeTx({ stored: true }) }))).ok).toBe(true);
  });
});

describe("draftLessonSummary: input", () => {
  it.each([
    ["an unknown key", body({ sessionId: SESSION })],
    ["no topic", body({ topic: "   " })],
    ["a wrong coverage", body({ coverage: "most" })],
    ["a part that does not exist", body({ notCovered: ["homework"] })],
    ["an extra content key", body({ content: { vocabulary: null, grammar: "", skills: "", materials: "x" } })],
    ["a text that is too long", body({ teacherNote: "a".repeat(2001) })],
    ["a non-object", "text"],
  ])("answers validation.invalid for %s and calls nothing", async (_n, raw) => {
    const rec = recorder();
    const out = await draft(deps({ provider: rec.provider }), "teacher", raw);
    expect(out).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(rec.inputs).toEqual([]);
  });

  it("names the field when the topic is missing", async () => {
    expect(await draft(deps(), "teacher", body({ topic: "" }))).toEqual({
      ok: false,
      error: { code: "validation.invalid", fields: { topic: "validation.required" } },
    });
  });

  it("asks for a topic again when the filters leave none", async () => {
    const rec = recorder();
    expect(await draft(deps({ provider: rec.provider }), "teacher", body({ topic: "0912 345 678" }))).toEqual({
      ok: false,
      error: { code: "validation.invalid", fields: { topic: "validation.required" } },
    });
    expect(rec.inputs).toEqual([]);
  });
});

describe("draftLessonSummary: failure shapes", () => {
  const unavailable = { ok: false, error: { code: "lesson_summary.unavailable" } };

  it.each([
    ["a thrown error", async () => Promise.reject(new Error("Trần Thị Mai"))],
    ["a wrong shape", async () => ({ text: "x" })],
    ["an empty answer", async () => ({ summary: "" })],
    ["a too long answer", async () => ({ summary: "a".repeat(1001) })],
  ])("answers unavailable for %s, without any text in the answer", async (_n, summarize) => {
    const out = await draft(deps({ provider: { name: "fake", summarize } }));
    expect(out).toEqual(unavailable);
    expect(JSON.stringify(out)).not.toContain("Mai");
  });

  it("answers unavailable after 9 seconds", async () => {
    vi.useFakeTimers();
    try {
      let done: unknown;
      void draft(deps({ provider: { name: "fake", summarize: () => new Promise(() => {}) } })).then((r) => (done = r));
      await vi.advanceTimersByTimeAsync(8_999);
      expect(done).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toEqual(unavailable);
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await draft(deps({ provider: { name: "fake", summarize: async () => Promise.reject(new Error("Trần Thị Mai")) } }));
      await draft(deps());
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("lessonSummaryEnv", () => {
  const base = { FEATURE_LESSON_SUMMARY: "on", AI_PROVIDER: "fake", DEPLOY_ENV: "staging" } as never;

  it("is on only with the flag, and has a provider only outside production", () => {
    expect(lessonSummaryEnv(base).featureOn).toBe(true);
    expect(lessonSummaryEnv(base).provider?.name).toBe("fake");
    expect(lessonSummaryEnv({ ...(base as object), DEPLOY_ENV: "production" } as never).provider).toBeNull();
    expect(lessonSummaryEnv({ ...(base as object), FEATURE_LESSON_SUMMARY: "off" } as never).featureOn).toBe(false);
    expect(lessonSummaryAvailability(base)).toEqual({ featureOn: true, providerAvailable: true });
    expect(lessonSummaryAvailability({ ...(base as object), AI_PROVIDER: null } as never)).toEqual({ featureOn: true, providerAvailable: false });
  });
});
