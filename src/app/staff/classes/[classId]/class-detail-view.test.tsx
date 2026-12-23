import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi as vitest } from "vitest";
import vi from "../../../../../messages/vi.json";
import type { ClassDetail, ClassSessionView } from "@/features/classes/service";
import type { ClassChangeHistoryItem } from "@/features/classes/session-changes";
import { ClassDetailView, NEXT_SESSION_SCROLL_SCRIPT, shouldScrollToNext, tabScrollLeft } from "./class-detail-view";

// The re-link button reads the app router, which is not mounted in a static render.
vitest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

// The session editor's entry points on the class detail (#101), in states the seed cannot be made
// to show without changing shared data: a session with attendance that is not taught, moved and
// cancelled sessions, and every kind of history row.
const CLASS_ID = "00000000-0000-4000-8000-0000000c0001";
const ROOM = "00000000-0000-4000-8000-0000000d0001";
const TEACHER = "00000000-0000-4000-8000-0000000e0001";
const session = (n: number, status: ClassSessionView["status"], over: Partial<ClassSessionView> = {}): ClassSessionView => ({
  id: `00000000-0000-4000-8000-00000000f0${String(n).padStart(2, "0")}`,
  sequenceNo: n,
  date: `2027-03-${String(n).padStart(2, "0")}`,
  weekday: 1,
  startTime: "18:00",
  endTime: "19:30",
  roomName: "Phòng 101",
  teacherName: "Giáo Viên Mẫu",
  substituteName: null,
  roomId: ROOM,
  teacherId: TEACHER,
  version: 1,
  status,
  lessonNumber: null,
  lessonTitle: null,
  hasAttendance: false,
  clashFlagged: false,
  ...over,
});
const sessions = [
  session(1, "taught", { hasAttendance: true }),
  session(2, "scheduled", { hasAttendance: true }),
  session(3, "scheduled"),
  session(4, "moved"),
  session(5, "cancelled"),
];
const detail: ClassDetail = {
  cls: {
    id: CLASS_ID,
    branchId: "00000000-0000-4000-8000-0000000b0001",
    courseId: "00000000-0000-4000-8000-0000000a0001",
    courseName: "Khóa mẫu",
    code: "LOP-MAU",
    name: "Lớp mẫu",
    teacherId: TEACHER,
    teacherName: "Giáo Viên Mẫu",
    roomId: ROOM,
    roomName: "Phòng 101",
    roomCapacity: 12,
    startDate: "2027-03-01",
    plannedEndDate: "2027-03-31",
    flaggedSessionCount: 0,
    maxStudents: 12,
    minStudents: 4,
    status: "open",
    version: 1,
    slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }],
    studentCount: 3,
    hasTaughtSessions: true,
    unscheduled: false,
    canEdit: true,
  },
  timeZone: "Asia/Ho_Chi_Minh",
  today: "2027-03-02",
  sessions,
};
const options = { teachers: [{ id: TEACHER, fullName: "Giáo Viên Mẫu" }], rooms: [{ id: ROOM, name: "Phòng 101" }], classTeacherId: TEACHER, classRoomId: ROOM };
const change = (id: string, kind: ClassChangeHistoryItem["kind"], over: Partial<ClassChangeHistoryItem> = {}): ClassChangeHistoryItem => ({
  id,
  classId: CLASS_ID,
  classSessionId: sessions[3].id,
  kind,
  previous: null,
  next: null,
  reasonCode: null,
  reasonNote: null,
  replacesChangeId: null,
  changedBy: null,
  changedByName: null,
  changedAt: "2027-03-01T03:00:00.000Z",
  classUpdate: null,
  ...over,
});
const values = { startsAt: "2027-03-08T11:00:00.000Z", endsAt: "2027-03-08T12:30:00.000Z", roomId: ROOM, teacherId: TEACHER, roomName: "Phòng 101", teacherName: "Giáo Viên Mẫu" };
const render = (props: { sessionEditor?: typeof options | null; history?: ClassChangeHistoryItem[] | null; flagClear?: { problems: Record<string, string[]>; canOverride: boolean } | null; detail?: ClassDetail }) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      <ClassDetailView detail={props.detail ?? detail} branchName="Chi nhánh 1 (mẫu)" isTeacher={false} roster={null} tab="sessions" {...props} />
    </NextIntlClientProvider>,
  ).replace(/ /g, " ");

describe("flagged sessions (#102)", () => {
  const flagged = { ...detail, sessions: [session(1, "scheduled", { clashFlagged: true }), session(2, "scheduled")], cls: { ...detail.cls, flaggedSessionCount: 1 } };
  it("marks a flagged session and the class, and offers 'Đã xử lý' with the problems to planners", () => {
    const out = render({ detail: flagged, flagClear: { problems: { [flagged.sessions[0].id]: ["teacher", "no_room"] }, canOverride: true } });
    expect(out).toContain('data-testid="class-flagged-badge"');
    expect(out).toContain("Cần xử lý: 1");
    expect(out).toContain('data-flagged-session="1"');
    expect(out).not.toContain('data-flagged-session="2"');
    expect(out).toContain('data-clear-flag="1"');
    expect(out).toContain("Giáo viên trùng lịch, Chưa có phòng học");
  });
  it("shows the mark without the action to everyone else", () => {
    const out = render({ detail: flagged, flagClear: null });
    expect(out).toContain('data-flagged-session="1"');
    expect(out).not.toContain("data-clear-flag");
  });
});

describe("session editor entry points (#101)", () => {
  it("offers move and cancel only for sessions that are scheduled or moved and have no attendance", () => {
    const out = render({ sessionEditor: options, history: [] });
    for (const n of [3, 4]) {
      expect(out).toContain(`data-move-session="${n}"`);
      expect(out).toContain(`data-cancel-session="${n}"`);
    }
    // Taught (1), with attendance (2) and cancelled (5): no buttons (AC4).
    for (const n of [1, 2, 5]) {
      expect(out).not.toContain(`data-move-session="${n}"`);
      expect(out).not.toContain(`data-cancel-session="${n}"`);
    }
    expect(out).toContain("Đã điểm danh");
    expect(out).toContain('data-testid="add-session"');
  });

  it("shows nothing without the editor (read-only roles, feature off)", () => {
    const out = render({ sessionEditor: null, history: null });
    expect(out).not.toContain("data-move-session");
    expect(out).not.toContain('data-testid="add-session"');
    expect(out).not.toContain("class-change-history");
  });

  it("lists the history with every kind, the old and new values and the reason", () => {
    const history = [
      change("1", "moved", { previous: { ...values, startsAt: "2027-03-01T11:00:00.000Z", endsAt: "2027-03-01T12:30:00.000Z" }, next: values, reasonCode: "room_unavailable" }),
      change("2", "cancelled", { previous: values, reasonCode: "family_request" }),
      change("3", "replacement", { next: values, replacesChangeId: "2" }),
      change("4", "added", { classSessionId: null, next: values }),
    ];
    const out = render({ sessionEditor: options, history });
    for (const k of ["moved", "cancelled", "replacement", "added"]) expect(out).toContain(`data-change="${k}"`);
    expect(out).toContain("Phòng học không dùng được");
    expect(out).toContain("Phụ huynh đề nghị");
    expect(out).toContain("Đã xóa");
    expect(out).toContain("Từ 01/03/2027");
    expect(out).toContain("Sang 08/03/2027");
  });

  it("shows a substitute change (#106) as the substitute before and after, none when there was none", () => {
    const history = [
      change("5", "substitute", { previous: { ...values, teacherId: null, teacherName: null }, next: { ...values, teacherName: "Giáo Viên Thay (mẫu)" } }),
      change("6", "substitute", { previous: { ...values, teacherName: "Giáo Viên Thay (mẫu)" }, next: { ...values, teacherId: null, teacherName: null } }),
    ];
    const out = render({ sessionEditor: options, history });
    expect(out).toContain('data-change="substitute"');
    expect(out).toContain("Đổi giáo viên dạy thay");
    expect(out).toContain("Từ Không có giáo viên dạy thay");
    expect(out).toContain("Sang Giáo Viên Thay (mẫu)");
    expect(out).toContain("Từ Giáo Viên Thay (mẫu)");
    expect(out).toContain("Sang Không có giáo viên dạy thay");
    expect(out).not.toContain("kind.substitute");
  });

  it("shows what a class save changed and whether the families were told (#399)", () => {
    const base = { startDate: "2027-03-01", slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }], roomId: ROOM, teacherId: TEACHER, roomName: "Phòng 101", teacherName: "Giáo Viên Mẫu" };
    const told = change("9", "class_update", {
      classSessionId: null,
      classUpdate: { fields: ["roomId", "pattern"], notified: true, studentCount: 10, previous: base, next: { ...base, roomId: null, roomName: "Phòng 203", slots: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }] } },
    });
    const untold = change("10", "class_update", {
      classSessionId: null,
      classUpdate: { fields: ["teacherId"], notified: false, studentCount: null, previous: base, next: { ...base, teacherName: "Giáo Viên B (Mẫu)" } },
    });
    const out = render({ sessionEditor: options, history: [told, untold] });
    expect(out).toContain("Đổi phòng học");
    expect(out).toContain("Phòng 101 → Phòng 203");
    expect(out).toContain("Đổi lịch học hằng tuần");
    expect(out).toContain("T2, 18:00–19:30 → T3, 18:00–19:30");
    expect(out).toContain("Đã thông báo");
    expect(out).toContain("Tin nhắn gửi cho 10 học viên và phụ huynh đã đồng ý nhận tin");
    expect(out).toContain("Giáo Viên Mẫu → Giáo Viên B (Mẫu)");
    expect(out).toContain("Chưa thông báo");
  });

  it("lists a class save (#399) as a change of the class, not of a removed session", () => {
    const out = render({ sessionEditor: options, history: [change("8", "class_update", { classSessionId: null })] });
    expect(out).toContain('data-change="class_update"');
    expect(out).toContain("Sửa thông tin lớp");
    expect(out).not.toContain("Đã xóa");
  });

  it("says there is no change yet for an empty history", () => {
    expect(render({ sessionEditor: options, history: [] })).toContain("Chưa có thay đổi lịch học nào.");
  });

  it("shows who made each change", () => {
    const out = render({ sessionEditor: options, history: [change("7", "added", { classSessionId: null, next: values, changedByName: "Quản Lý Mẫu" })] });
    expect(out).toContain("Người thực hiện");
    expect(out).toContain("Quản Lý Mẫu");
    expect(out).toContain("Bởi Quản Lý Mẫu");
  });

  it("says the history is capped only when it reaches the cap", () => {
    const many = Array.from({ length: 50 }, (_, i) => change(`m${i}`, "added", { classSessionId: null, next: values }));
    expect(render({ sessionEditor: options, history: many })).toContain("Hiển thị 50 thay đổi mới nhất.");
    expect(render({ sessionEditor: options, history: many.slice(0, 3) })).not.toContain("class-change-history-limit");
  });

  it("offers 'add session' (and the history) for a class with no sessions", () => {
    const empty = { ...detail, sessions: [] };
    const out = render({ sessionEditor: options, history: [], detail: empty });
    expect(out).toContain('data-testid="add-session"');
    expect(out).toContain("class-change-history");
    expect(render({ sessionEditor: null, history: null, detail: empty })).not.toContain('data-testid="add-session"');
  });
});

describe("tabScrollLeft", () => {
  const bar = { scrollLeft: 0, clientWidth: 300, scrollWidth: 500 };
  it("does nothing when the bar does not scroll", () => {
    expect(tabScrollLeft({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400, offsetLeft: 300, offsetWidth: 100 })).toBeNull();
  });
  it("leaves a fully visible tab alone, whatever the scroll position", () => {
    expect(tabScrollLeft({ ...bar, offsetLeft: 0, offsetWidth: 100 })).toBeNull();
    expect(tabScrollLeft({ ...bar, scrollLeft: 150, offsetLeft: 200, offsetWidth: 100 })).toBeNull();
  });
  it("centres a tab that is cut off or out of view", () => {
    expect(tabScrollLeft({ ...bar, offsetLeft: 350, offsetWidth: 100 })).toBe(250);
    expect(tabScrollLeft({ ...bar, scrollLeft: 200, offsetLeft: 0, offsetWidth: 100 })).toBe(-100);
  });
});

describe("next-session scroll", () => {
  it("scrolls on phones at the top only", () => {
    expect(shouldScrollToNext(0, true)).toBe(true);
    expect(shouldScrollToNext(120, true)).toBe(false);
    expect(shouldScrollToNext(0, false)).toBe(false);
  });

  /** Runs the inline script against a fake page; `card.shown` is whether the card is laid out. */
  function runScript(page: { innerWidth?: number; scrollY?: number; card: { shown: boolean } | null }) {
    const scrolls: unknown[] = [];
    const observers: { notify: () => void; active: boolean }[] = [];
    class FakeObserver {
      state: { notify: () => void; active: boolean };
      constructor(notify: () => void) {
        this.state = { notify, active: false };
        observers.push(this.state);
      }
      observe() {
        this.state.active = true;
      }
      disconnect() {
        this.state.active = false;
      }
    }
    const win: { innerWidth: number; scrollY: number; __nextSessionScroll?: unknown } = { innerWidth: page.innerWidth ?? 375, scrollY: page.scrollY ?? 0 };
    const { card } = page;
    const element = card && { getClientRects: () => (card.shown ? [{}] : []), scrollIntoView: (o: unknown) => scrolls.push(o) };
    const document = { documentElement: {}, querySelector: (q: string) => (q === "[data-next]" ? element : null) };
    new Function("window", "document", "MutationObserver", NEXT_SESSION_SCROLL_SCRIPT)(win, document, FakeObserver);
    return { win, scrolls, observers };
  }

  it("the inline script scrolls a card that is laid out and tells the effect", () => {
    const { win, scrolls, observers } = runScript({ card: { shown: true } });
    expect(scrolls).toEqual([{ block: "center" }]);
    expect(win.__nextSessionScroll).toBe(true);
    expect(observers).toHaveLength(0);
  });
  it("the inline script waits for a streamed card, scrolls once and stops observing", () => {
    const card = { shown: false };
    const { win, scrolls, observers } = runScript({ card });
    observers[0].notify();
    expect(scrolls).toHaveLength(0);
    expect(observers[0].active).toBe(true);
    card.shown = true;
    observers[0].notify();
    expect(scrolls).toHaveLength(1);
    expect(observers[0].active).toBe(false);
    expect(win.__nextSessionScroll).toBe(true);
  });
  it("the inline script gives up when the user scrolls before the card is shown", () => {
    const { win, scrolls, observers } = runScript({ card: { shown: false } });
    win.scrollY = 40;
    observers[0].notify();
    expect(scrolls).toHaveLength(0);
    expect(observers[0].active).toBe(false);
  });
  it("the inline script does nothing, and leaves no observer, without a next session, on desktop or on a scrolled page", () => {
    for (const page of [{ card: null }, { innerWidth: 1280, card: { shown: true } }, { scrollY: 40, card: { shown: true } }]) {
      const { win, scrolls, observers } = runScript(page);
      expect(scrolls).toHaveLength(0);
      expect(observers).toHaveLength(0);
      expect(win.__nextSessionScroll).toBeUndefined();
    }
  });
});
