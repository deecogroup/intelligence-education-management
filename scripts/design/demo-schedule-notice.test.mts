import { describe, expect, it } from "vitest";
import { PAGES, SCHEDULE_NOTICE_DEMO_DIR, scheduleNoticeDemoPages } from "./demo-schedule-notice.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("schedule notice design pages (#399 items 1 and 7)", () => {
  const pages = scheduleNoticeDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => p.id));
  const html = (id: string) => pages[`${SCHEDULE_NOTICE_DEMO_DIR}/${id}.html`];

  it("every internal link leads to a generated page", () => {
    for (const [file, h] of Object.entries(pages)) {
      for (const m of h.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace(`/repo/${SCHEDULE_NOTICE_DEMO_DIR}/`, "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${SCHEDULE_NOTICE_DEMO_DIR}/`)).map((p) => p.path.replace(`/${SCHEDULE_NOTICE_DEMO_DIR}/`, ""));
    expect(new Set(listed)).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const h of Object.values(pages)) {
      expect(h).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(h).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("move and cancel dialogs name the guests only after the change", () => {
    for (const id of ["move-after", "cancel-after"]) {
      expect(html(id)).toContain("Học viên E (Mẫu)");
      expect(html(id)).toContain(">Học bù<");
      expect(html(id)).toContain(">Học thử<");
      expect(html(id)).toContain("Hệ thống không tự gửi tin nhắn cho các học viên này");
    }
    for (const id of ["move-before", "cancel-before"]) expect(html(id)).not.toContain("Học viên E (Mẫu)");
  });

  it("the notify box is ticked for room, pattern and start date, not for a teacher change", () => {
    for (const id of ["form-room", "form-pattern", "form-start"]) expect(html(id)).toMatch(/<input type="checkbox" checked>/);
    expect(html("form-teacher")).toMatch(/<input type="checkbox">/);
    expect(html("form-teacher")).toContain("Nên gọi điện");
    for (const id of ["form-before", "form-name"]) expect(html(id)).not.toContain('type="checkbox"');
  });

  it("result pages show session 6 as moved or cancelled, without actions on it", () => {
    expect(html("move-result")).toContain("Buổi 6 · 20/12/2026, 18:00");
    expect(html("move-result")).toContain(">Đã dời<");
    expect(html("cancel-result")).toContain(">Đã hủy<");
  });

  it("start date and timetable pages state the lock rule", () => {
    for (const id of ["form-start", "form-pattern"]) expect(html(id)).toContain("chưa có buổi học đã dạy hoặc đã điểm danh");
  });

  it("the history records notified and not notified", () => {
    expect(html("history")).toContain(">Chưa thông báo<");
    expect(html("history")).toContain("Đã thông báo");
  });
});
