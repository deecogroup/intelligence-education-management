import { describe, expect, it } from "vitest";
import { bookingMovesStage, leadClosed, markCountsAsDone, trialState } from "./rules";

describe("trial rules (#154)", () => {
  it("enrolled and lost leads cannot be booked", () => {
    expect(leadClosed("enrolled")).toBe(true);
    expect(leadClosed("lost")).toBe(true);
    for (const s of ["enquiry", "placement_test", "trial", "trial_done"] as const) expect(leadClosed(s)).toBe(false);
  });

  it("booking moves a lead to trial only with the trial stages on, and not when it is already there", () => {
    for (const s of ["enquiry", "placement_test", "trial_done"] as const) {
      expect(bookingMovesStage(s, true)).toBe(true);
      expect(bookingMovesStage(s, false)).toBe(false);
    }
    expect(bookingMovesStage("trial", true)).toBe(false);
    expect(bookingMovesStage("enrolled", true)).toBe(false);
    expect(bookingMovesStage("lost", true)).toBe(false);
  });

  it("present and late count as done, absent and excused do not (defaults row 230)", () => {
    expect(markCountsAsDone("present")).toBe(true);
    expect(markCountsAsDone("late")).toBe(true);
    expect(markCountsAsDone("absent")).toBe(false);
    expect(markCountsAsDone("excused")).toBe(false);
    expect(markCountsAsDone(null)).toBe(false);
  });

  it("derives the state from the mark first, then the session's status", () => {
    expect(trialState("present", "taught")).toBe("done");
    expect(trialState("late", "taught")).toBe("done");
    expect(trialState("absent", "taught")).toBe("missed");
    expect(trialState("excused", "taught")).toBe("missed");
    expect(trialState(null, "scheduled")).toBe("booked");
    expect(trialState(null, "moved")).toBe("booked");
    expect(trialState(null, "cancelled")).toBe("session_cancelled");
    expect(trialState(null, null)).toBe("booked");
  });
});
