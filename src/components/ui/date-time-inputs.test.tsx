import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { interpretTyping, isHhMm, isIsoDate, maskDateTyping, maskTimeTyping, parseDisplayDate, parseDisplayTime } from "@/lib/format/date-time-input";
import { DateInput } from "./date-input";
import { DialogFooter } from "./dialog";
import { TimeInput } from "./time-input";

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );
}

describe("DateInput", () => {
  it("shows an ISO value as dd/MM/yyyy and carries ISO in a hidden field named for the form", () => {
    const html = render(<DateInput id="d" name="from" defaultValue="2026-01-04" required />);
    expect(html).toContain('value="04/01/2026"');
    expect(html).toContain('type="hidden" name="from" value="2026-01-04"');
    expect(html).toContain('type="text"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain("h-touch");
    expect(html).toContain("required");
    expect(html).toContain('placeholder="dd/mm/yyyy"');
    // The visible field has no name, so it is not posted twice.
    expect(html.match(/name="from"/g)).toHaveLength(1);
  });
  it("has no hidden field without a name and follows a controlled value", () => {
    const html = render(<DateInput value="2027-12-31" onValueChange={() => {}} disabled />);
    expect(html).not.toContain('type="hidden"');
    expect(html).toContain('value="31/12/2027"');
    expect(html).toContain("disabled");
  });
});

describe("DateInput with a caller-marked invalid field", () => {
  it("always shows its own message for unreadable text", () => {
    const html = render(<DateInput value="31/02/2026" onValueChange={() => {}} aria-invalid />);
    expect(html).toContain('role="alert"');
  });
  it("leaves min/max messages to the caller", () => {
    const html = render(<DateInput value="2026-01-01" min="2026-02-01" onValueChange={() => {}} aria-invalid />);
    expect(html).not.toContain('role="alert"');
    const own = render(<DateInput value="2026-01-01" min="2026-02-01" onValueChange={() => {}} />);
    expect(own).toContain('role="alert"');
  });
});

describe("TimeInput", () => {
  it("shows 24-hour HH:mm and drops seconds", () => {
    const html = render(<TimeInput name="t" value="18:30:00" onValueChange={() => {}} aria-describedby="hint" />);
    expect(html).toContain('value="18:30"');
    expect(html).toContain('type="hidden" name="t" value="18:30"');
    expect(html).toContain('aria-describedby="hint"');
    expect(html).toContain('placeholder="hh:mm"');
  });
  it("renders an empty value as empty", () => {
    expect(render(<TimeInput name="t" defaultValue="" />)).toContain('name="t" value=""');
  });
});

describe("DialogFooter", () => {
  it("makes buttons at least 44 px tall below md", () => {
    expect(render(<DialogFooter>x</DialogFooter>)).toContain("max-md:[&amp;_button]:min-h-touch");
  });
});

// No DOM test environment here (node only), so the keystroke logic the input runs on every change is
// tested as a pure function: what text is shown and which value reaches onValueChange.
describe("typing a date digit by digit", () => {
  const cfg = { mask: maskDateTyping, parse: parseDisplayDate };
  it("emits raw partial text until the date is complete, then the ISO day", () => {
    let text = "";
    const emitted: string[] = [];
    for (const ch of "29122031") {
      const r = interpretTyping(text + ch, text, cfg);
      text = r.text;
      emitted.push(r.value);
    }
    expect(text).toBe("29/12/2031");
    expect(emitted.slice(0, -1).some(isIsoDate)).toBe(false);
    expect(emitted.at(-1)).toBe("2031-12-29");
    expect(emitted[1]).toBe("29/");
  });
  it("does not undo a Backspace and keeps invalid dates as typed", () => {
    expect(interpretTyping("29/", "29/1", cfg)).toEqual({ text: "29/", value: "29/" });
    expect(interpretTyping("31/02/2016", "31/02/201", cfg)).toEqual({ text: "31/02/2016", value: "31/02/2016" });
    expect(interpretTyping("", "2", cfg)).toEqual({ text: "", value: "" });
  });
  it("reads d/M/yyyy as a complete date", () => {
    expect(interpretTyping("4/5/2016", "4/5/201", cfg).value).toBe("2016-05-04");
  });
});

describe("typing a time", () => {
  const cfg = { mask: maskTimeTyping, parse: parseDisplayTime };
  it("a partial time is not a complete HH:mm", () => {
    const a = interpretTyping("18", "1", cfg);
    expect(a).toEqual({ text: "18:", value: "18:" });
    expect(isHhMm(a.value)).toBe(false);
    expect(interpretTyping("1830", "183", cfg).value).toBe("18:30");
    expect(interpretTyping("25:00", "25:0", cfg).value).toBe("25:00");
    expect(isHhMm("25:00")).toBe(true);
  });
});
