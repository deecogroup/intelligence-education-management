import { describe, expect, it } from "vitest";
import { requestLessonSummary, type SummaryRequest } from "./summary-client";

const body: SummaryRequest = {
  topic: "Đồ ăn (mẫu)",
  content: { vocabulary: "", grammar: "", skills: "" },
  coverage: "full",
  notCovered: [],
  teacherNote: "Cả lớp học tốt",
};
const json = (status: number, data: unknown) => (async () => new Response(JSON.stringify(data), { status })) as unknown as typeof fetch;

describe("requestLessonSummary", () => {
  it("returns the draft and whether names were removed", async () => {
    const out = await requestLessonSummary("s1", body, new AbortController().signal, json(200, { summary: "Bản nháp", namesRemoved: true }));
    expect(out).toEqual({ kind: "draft", summary: "Bản nháp", namesRemoved: true });
  });
  it("posts the body to the session's route, once", async () => {
    const calls: [string, RequestInit][] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ summary: "x", namesRemoved: false }));
    }) as unknown as typeof fetch;
    await requestLessonSummary("abc", body, new AbortController().signal, f);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("/api/lesson-reports/abc/summary");
    expect(calls[0][1].method).toBe("POST");
    expect(JSON.parse(calls[0][1].body as string)).toEqual(body);
  });
  it("maps lesson_summary.off, other errors, a bad answer and a thrown fetch", async () => {
    const s = new AbortController().signal;
    expect(await requestLessonSummary("s", body, s, json(409, { error: { code: "lesson_summary.off" } }))).toEqual({ kind: "off" });
    expect(await requestLessonSummary("s", body, s, json(503, { error: { code: "lesson_summary.unavailable" } }))).toEqual({ kind: "unavailable" });
    expect(await requestLessonSummary("s", body, s, json(200, { summary: "  " }))).toEqual({ kind: "unavailable" });
    expect(await requestLessonSummary("s", body, s, (async () => { throw new TypeError("net"); }) as unknown as typeof fetch)).toEqual({ kind: "unavailable" });
  });
  it("gives up at the time limit without retrying", async () => {
    let n = 0;
    const hang = ((_u: string, init: RequestInit) => {
      n++;
      return new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("t", "TimeoutError"))));
    }) as unknown as typeof fetch;
    expect(await requestLessonSummary("s", body, new AbortController().signal, hang, 20)).toEqual({ kind: "unavailable" });
    expect(n).toBe(1);
  });
  it("is silent when the teacher cancels", async () => {
    const c = new AbortController();
    const hang = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("a", "AbortError"))))) as unknown as typeof fetch;
    const p = requestLessonSummary("s", body, c.signal, hang);
    c.abort();
    expect(await p).toEqual({ kind: "cancelled" });
  });
});
