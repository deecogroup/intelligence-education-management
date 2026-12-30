// The Zalo card of the enrolment page (#137, ADR 0029 "Screens" 1): its states, and no action for a reader.
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "../../../messages/vi.json";

vi.mock("@/app/staff/students/zalo-actions", () => ({
  createZaloLinkCodeAction: vi.fn(),
  getZaloLinkCodeStateAction: vi.fn(),
  removeZaloLinkAction: vi.fn(),
}));

import { ZaloCard } from "./zalo-card";

const parents = [
  { guardianId: "g1", guardianName: "Phụ huynh Một (Mẫu)", state: "linked" as const, since: "01/12/2026" },
  { guardianId: "g2", guardianName: "Phụ huynh Hai (Mẫu)", state: "none" as const, since: null },
  { guardianId: "g3", guardianName: "Phụ huynh Ba (Mẫu)", state: "unfollowed" as const, since: "02/12/2026" },
];

function render(props: Partial<Parameters<typeof ZaloCard>[0]> = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" timeZone="Asia/Ho_Chi_Minh" messages={messages as never}>
      <ZaloCard studentId="s1" parents={parents} canWrite connected testMode={false} {...props} />
    </NextIntlClientProvider>,
  );
}
const buttons = (html: string) => html.split("Hiện mã QR").length - 1;

describe("ZaloCard", () => {
  it("shows each parent's state, with a QR button for those not linked", () => {
    const html = render();
    for (const text of ["Đã liên kết Zalo", "Chưa liên kết Zalo", "Đã bỏ theo dõi", "Từ ngày 01/12/2026"]) expect(html).toContain(text);
    expect(buttons(html)).toBe(2);
    expect(html).not.toContain("zalo-not-connected");
  });
  it("is state only for a reader", () => {
    const html = render({ canWrite: false });
    expect(buttons(html)).toBe(0);
    expect(html).toContain("Bạn chỉ xem được trạng thái liên kết.");
  });
  it("says when the center has no account: no code in production, the simulator in a test", () => {
    const off = render({ connected: false });
    expect(off).toContain(messages.zaloLinking.notConnected);
    expect(buttons(off)).toBe(0);
    const test = render({ connected: false, testMode: true });
    expect(test).toContain(messages.zaloLinking.testMode);
    expect(buttons(test)).toBe(2);
  });
  it("says when there is no parent on record", () => {
    expect(render({ parents: [] })).toContain(messages.zaloLinking.noParents);
  });
});
