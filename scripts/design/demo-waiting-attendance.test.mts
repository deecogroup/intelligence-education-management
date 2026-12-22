import { describe, expect, it } from "vitest";
import { ATTENDANCE_DEMO_DIR, PAGES, WAITING_DEMO_DIR, waitingAttendanceDemoPages } from "./demo-waiting-attendance.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("waiting list and attendance design pages (#395, #422)", () => {
  const pages = waitingAttendanceDemoPages("/repo");
  const ids = new Set(PAGES.map((p) => `${p.dir}/${p.id}`));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        const href = m[1];
        if (href === "/repo/" || href.endsWith(".css")) continue;
        expect(ids.has(href.replace("/repo/", "")), `${file}: ${href}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${WAITING_DEMO_DIR}/`) || p.path.startsWith(`/${ATTENDANCE_DEMO_DIR}/`)).map((p) => p.path.slice(1));
    expect(new Set(listed)).toEqual(ids);
  });

  it("uses only fake data: no phone numbers or e-mail addresses", () => {
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
      expect(html).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
    }
  });

  it("after the change a no longer planned class offers only withdrawing", () => {
    for (const id of ["after", "after-open", "after-cancelled"]) {
      const html = pages[`${WAITING_DEMO_DIR}/${id}.html`];
      expect(html).not.toContain("Thêm vào danh sách chờ<");
      expect(html).not.toContain(">Mời ghi danh<");
      expect(html.match(/>Rút khỏi danh sách chờ</g)).toHaveLength(3);
    }
    const before = pages[`${WAITING_DEMO_DIR}/before.html`];
    expect(before).not.toContain(">Mời ghi danh<");
    expect(before).not.toContain("Thêm vào danh sách chờ<");
    expect(before).not.toContain(">Rút khỏi danh sách chờ<");
    expect(before).toContain("không thêm học viên vào danh sách chờ được");
  });

  it("the attendance page names the blocked student and marks the row", () => {
    const html = pages[`${ATTENDANCE_DEMO_DIR}/after.html`];
    expect(html).toContain("Lượt học bù của Học viên E (Mẫu) đã được xếp vào buổi học khác");
    expect(html).toContain('class="wa-row blocked"');
    expect(pages[`${ATTENDANCE_DEMO_DIR}/before.html`]).not.toContain("blocked");
  });
});
