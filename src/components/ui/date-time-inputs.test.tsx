import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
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
