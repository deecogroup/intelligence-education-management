import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import messages from "../../../messages/vi.json";
import { describeProblem } from "./problem-text";

// Every problem code the checks can raise has Vietnamese text (the wizard and the error file show it).
const codes = [...readFileSync(new URL("./check.ts", import.meta.url), "utf8").split("export type ProblemCode =")[1].split(";")[0].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
const lookup = (key: string): string => {
  let node: unknown = (messages as Record<string, unknown>).import;
  for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
  if (typeof node !== "string") throw new Error(`missing import.${key}`);
  return node;
};

describe("problem texts", () => {
  it("knows the codes", () => expect(codes.length).toBeGreaterThan(60));

  it.each(codes)("%s has text", (code) => {
    expect(() => describeProblem(lookup, { code: code as never, level: "error" }, () => "—")).not.toThrow();
  });

  it("reads the text of the file's kind where a code means something else there", () => {
    const text = (kind?: "teachers" | "rooms" | "classes") => describeProblem(lookup, { code: "likelyDuplicateRow", level: "warning" }, () => "—", kind);
    expect(text("classes")).toContain("Học viên");
    expect(text("teachers")).toContain("giáo viên");
    expect(text("rooms")).toContain("phòng");
    expect(text()).toContain("phụ huynh");
    expect(describeProblem(lookup, { code: "enrolmentAmbiguous", level: "error" }, () => "—", "classes")).not.toContain("Ngày bắt đầu khóa học");
  });

  it("tells why a schedule could not be read", () => {
    const why = (reason: string) => lookup("check.problems.scheduleUnreadable").includes(`${reason} {`);
    for (const r of ["empty", "noDay", "noTime", "noEndTime", "dayRange", "leftover", "invalidSlots", "tooMany"]) expect(why(r)).toBe(true);
  });
});
