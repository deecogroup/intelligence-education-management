// Which screens the clickable demo (ADR 0015) captures, per role. The crawl is an allow-list of
// route prefixes with caps, never an open spider. To add a screen to the demo, make sure a link
// reaches it from a seed page (or add its path to `seeds`) and that it is not in `EXCLUDE`.
// Everything captured is generated, obviously fake seed data.

// Not captured: the platform support host admin.<domain>/admin/** (#185, ADR 0027). It is not a center's screen, has
// its own login with a second factor, and no account exists outside development and test. The approved design pages
// are /design/185/*; screenshots of the built screens are on the PRs.
//
export type Role = "owner" | "teacher" | "parent";

export type RoleRoutes = {
  /** Start pages, tried in order; their links are followed. App paths (no base path). */
  seeds: string[];
  /** Only paths under one of these prefixes are crawled for this role. */
  prefixes: string[];
};

export const ROLES: Record<Role, RoleRoutes> = {
  // Screens behind a feature flag (the demo build turns the flags on, see .github/workflows/demo.yml):
  //   FEATURE_ZALO_LINKING (#137): the "Zalo" card of an enrolment /staff/students/:id/enrolments/:id and the badge and menu of each parent on /staff/students/:id. The seed links one parent (student ...a0007, listed as an owner seed with its enrolment page), so "Đã liên kết Zalo" shows there and "Chưa liên kết Zalo" on ...a0008. The page /zalo is a public page below; with a fake code behind "#" it is linked from the landing page. The QR dialog needs a save, so its states are design pages under /design/137/ (demo-zalo-linking.mts).
  //     The invitation to follow on Zalo (#137): the type "Mời theo dõi Zalo" ("Chỉ gửi qua Zalo") on /staff/settings/messages and its editor /staff/settings/messages/zalo_follow_invite (a seed). The demo workflow runs scripts/design/demo-zalo-invite.mts (demo database only): the real job files the invitations and the delivery job sends them with the fake channel; see /staff/messages/type-zalo-follow-invite.
  //   FEATURE_SESSION_CHANGES (#101): the session editor on /staff/classes/:id, reached from the class list.
  //   #399 (one-day guests of a changed session, "Thông báo cho phụ huynh/học viên" on the class form, "Đã thông báo" / "Chưa thông báo" in the class history): the move and cancel dialogs, the class form box and the result views are not routes, so the PR screenshots show them; the history is on /staff/classes/:id. The design-only pages under /design/399 are retired.
  //   FEATURE_STUDENT_MOVE (#144): the "Chuyển lớp" row action on the roster tab of /staff/classes/:id and its dialog (target list, move date, preview with the clash panel, the skipped or repeated lessons and, since #378, the tick box "Gửi tin báo cho phụ huynh"). The dialog is not a route of its own, so the crawl shows the page; the PR screenshots show the dialog.
  //   FEATURE_WAITING_LISTS (#145): the "Danh sách chờ" tab of /staff/classes/:id (`?tab=waiting`, a query screen saved as `/staff/classes/:id/tab-waiting`, see QUERY_VARIANTS below; the PR screenshots also show the add dialog, the "Xác nhận mở lớp" dialog and the bell item), the "Xếp lịch sau" option of the class form on /staff/classes, and the minimum-reached item on /staff/notifications.
  //   FEATURE_NEXT_LEVEL (#146, effective with FEATURE_WAITING_LISTS): the "Lên trình độ" tab of /staff/classes/:id (`?tab=next-level`, saved as `/staff/classes/:id/tab-next-level`), and the count badge and filter "Cần đề xuất lớp kế tiếp" on /staff/classes (`?filter=next-level`, saved as `/staff/classes/filter-next-level`). The shared seed's renewal rules name no next course and its classes end after the 28 days, so the demo workflow runs scripts/design/demo-next-level.mts first (demo database only): it names a next course on each rule and sets the lead days to 120, so class TN1-A shows a due proposal. The "Lên trình độ" badge on /staff/renewals needs a confirmed proposal (a save), so it, the clash panel, the confirmed view and the dialog are on the PR screenshots only.
  //   FEATURE_MAKEUP_SCHEDULING (#126): the "Xếp lịch học bù", "Đổi lịch" and "Hủy lịch" buttons on the make-up credits of /staff/students/:id, the "Học bù" chip on rosters, and the teacher's "Điểm danh học bù" sheet /teacher/makeup/:id with the "Buổi học bù riêng" list on /teacher/timetable. The demo workflow runs scripts/design/demo-makeup.mts first (demo database only): it adds a second class of the course GT-B1, books the branch 1 credit into one of its sessions (student ...a0011, booked state; the "Học bù" chip is on the roster of the class GT-C) and the branch 2 credit into a separate lesson of the seed teacher in the coming hours (student ...a0008, listed as an owner seed below; the teacher's timetable list and sheet). The dialog, the used state and the marking window need a save, so they are on the PR screenshots only.
  //   Leftover screen fixes (branch c/leftover-screen-fixes, no new flag; each sits behind its feature's flag): #311 item 6 (clash panel of "Sửa lớp" on /staff/classes: a roster already over its room is a yellow warning when the room is unchanged; scripts/design/demo-leftover-fixes.mts makes TN1-A's room one place short; dialog, PR screenshots), #359 item 3 (branch filter on /staff/leave/cover, saved also as /staff/leave/cover/branch-1), #364 item 5 (label "Chưa có đơn giá dạy" and the prompt in the confirmation of /staff/leave/cover/:sessionId; dialog, PR screenshots), #375 (the "Nghỉ" block of /staff/schedule?view=teacher, saved as /staff/schedule/teacher-leave-week), #380 (the target list of the "Chuyển lớp" dialog counts places on the move date; dialog), #422 item 4 ("Buổi học bù riêng đã có" in the make-up dialog of /staff/students/:id; demo-leftover-fixes.mts adds the second credit; dialog), #313 item 9 (trial copy and the Xác nhận buổi học thử template, on /staff/settings/messages), #283 items 3 and 4 (seed branches are "Chi nhánh 1/2"; the statement lines on /staff/commission/statements/:id carry receipt, kind, rate and fixed amount on phone cards).
  //   FEATURE_MANUAL_DISCOUNTS (#147): Owner → Approvals /staff/approvals (menu "Duyệt giảm giá"; listed as a seed; filter links keep a query, so the crawl captures the default "Chờ duyệt" list), the card "Giảm giá ngoài chính sách" of an enrolment /staff/students/:id/enrolments/:id with its "Giá chờ duyệt" badge and the flag on the payment schedule, and the item texts on /staff/notifications. The dialogs "Đề xuất giảm giá" and "Quyết định đề xuất giảm giá" are not routes, so the PR screenshots show them. The demo workflow runs scripts/design/demo-manual-discounts.mts first (demo database only): three fake requests at the first branch (one waiting, one approved for less than asked, one declined with a note).
  //   FEATURE_PROMOTION_REPORTS (#166): Reports → Promotions /staff/reports/promotions (menu "Ưu đãi và giới thiệu", owner; listed as a seed): the discount trend (top types, at most three lines), the referral trend and funnel, promotions by times used and by total discount, the folded tables and the lists behind them. The shared seed has the promotion discounts and referrals; the voucher and manual lines come from demo-vouchers.mts and demo-manual-discounts.mts, which the demo workflow runs first. The drill-down filters (`type`, `promotion`, `ref`) are query variants of the same page, so the crawl keeps only the default view; the PR screenshots show a drill-down too.
  //   FEATURE_OWNER_APPROVALS (#163): Owner → "Cần duyệt" /staff/approvals/m (menu "Cần duyệt"; listed as a seed), the owner's phone inbox of waiting discounts, refunds, commission and pay statements and promotion drafts, and each item's decision screen /staff/approvals/m/:type/:id (reached by the rows; the crawl keeps three per type). The buttons open dialogs (amount, note, refund method and date) that are not routes, so the PR screenshots show them. The demo workflow runs scripts/design/demo-owner-approvals.mts after demo-manual-discounts.mts (demo database only, #497): a waiting refund, the seed's second payroll period in review (two pay statements), a draft commission statement of a past month and the seed's draft promotion, so the list shows every kind. The design-only pages under /design/163 are retired; /design/163/inbox now redirects to the real list.
  //   FEATURE_OWNER_ALERTS (#161): Settings → Cảnh báo /staff/settings/alerts (menu "Cảnh báo" under Cài đặt, owner only; listed as a seed), the alert panel "Cảnh báo cần chú ý" at the top of /staff/overview/money, /staff/overview/students and /staff/overview/teaching and the alert items on /staff/notifications. The shared seed opens a class-under-minimum alert at each branch and an approvals-waiting alert, with their bell items, so the panel and the bell are not empty; the other four alerts need history the demo data does not have, so the reviewed design pages /design/161/* (below) show all six. The demo has no branch manager role: the manager's view is on /design/161/overview-manager and in the Playwright test.
  //   FEATURE_RECORD_MERGE (#171): "Gộp hồ sơ" on a student's profile and "Gộp phụ huynh" on each parent card, owner only here (the demo has no branch manager role). The demo workflow runs scripts/design/demo-record-merge.mts first (demo database only): it adds a fake kept student and its duplicate at the first branch (fixed ids 00000000-0000-4000-8171-0000000000{01,02}) with their own parents ({11,12}, different phones), and both are seeds below. Saved pages: the picker `/staff/students/:id/merge`, the side-by-side view of the two students (`?with=`, saved as `/staff/students/:id/merge/compare-student`) and of the two parents with the phone conflict that must be chosen (`?parent=&other=`, saved as `/staff/students/:id/merge/compare-parent`, see QUERY_VARIANTS). The confirm dialog and the result need a click and a save, so they are not routes: the PR screenshots show them.
  //   FEATURE_WEEKLY_CALENDAR (#140): /staff/schedule (menu "Lịch học"), the weekly calendar; the crawl keeps no query, so it captures the default (room) view; the PR screenshots show all three.
  //   FEATURE_TEACHER_AVAILABILITY (#103): /teacher/availability, /staff/teachers/availability and
  //     /staff/teachers/:id/availability.
  //   FEATURE_LEAVE_REQUESTS (#104, #105): /teacher/leave, /teacher/leave/new, /teacher/notifications,
  //     /staff/leave (inbox), /staff/leave/:id, /staff/leave/parts/:id, /staff/leave/cover, /staff/notifications.
  //   FEATURE_SUBSTITUTES (#106): /staff/leave/cover/:sessionId (the picker), reached from each cover-list row. The demo workflow adds one approved leave before the crawl (#359), so the cover list has rows.
  //   Class tests and scores (#173, no flag): /staff/classes/:id/assessments (the class's "Bài kiểm tra" tab, linked from the
  //     class page) and /staff/classes/:id/assessments/:id (score entry), /teacher/classes/:id/assessments and
  //     /teacher/classes/:id/assessments/:id (the teacher's phone screens, linked from /teacher/sessions/:id), and the
  //     "Bài kiểm tra" section of /staff/students/:id. All are reached by links; the seed gives each center one test sheet
  //     with a result (scripts/db/seed-lib.mts, seedStudentCare), so the lists and the profile section are not empty.
  //   FEATURE_PLACEMENT_TESTS (#165): the "Kiểm tra đầu vào" section of a lead's profile /staff/students/:id (the buttons "Đặt lịch kiểm tra", "Nhập kết quả" and "Hủy lịch" and their dialogs are not routes, so the PR screenshots show them), the suggested level on the enrol screen /staff/students/:id/enrol (a student with a placement result that names a level), and the teacher's page /teacher/placement-tests (menu "Cá nhân" > "Kiểm tra đầu vào của tôi"; listed as a seed). The demo workflow runs scripts/design/demo-placement-tests.mts first (demo database only): it adds two fake leads ("Học viên mẫu kiểm tra 1" and "2") of the first branch with a test in the coming days for the seed teacher, the second with a result (level "Starters").
  //   FEATURE_VOUCHERS (#148): Promotions > Vouchers /staff/promotions/vouchers (tab "Mã ưu đãi" next to "Ưu đãi" on /staff/promotions; listed as a seed), the voucher field "Nhập mã ưu đãi" on the enrol screen /staff/students/:id/enrol, and the card "Quà tặng" of an enrolment /staff/students/:id/enrolments/:id with the gifts on its registration form (.../registration-form). The form "Tạo mã" and the confirm dialogs are not routes, so the PR screenshots show them. The demo workflow runs scripts/design/demo-vouchers.mts first (demo database only): five fake codes at the first branch (one percent, two amount codes with three uses, one used up by an enrolment, one withdrawn), and that enrolment has a voucher line and two gifts (one handed over).
  //   FEATURE_REFERRALS (#149): Promotions > Referrals /staff/promotions/referrals (tab "Giới thiệu" next to "Ưu đãi"; listed as a seed; the shared seed gives every lead a recorded referral by a fake family, so the list has rows) and the card "Người giới thiệu" of a lead's profile /staff/students/:id (reached by links). The search and remove dialogs are not routes, so the PR screenshots show them; a rewarded referral, its task on /staff/tuition/tasks and its notification on /staff/notifications appear only after a first payment and the reward job, so the PR screenshots (Playwright, tests/e2e/referrals.spec.ts) show those.
  //   FEATURE_SCHEDULE_MESSAGES (#139): the parent messages about schedule changes ("Thay đổi lịch học"). Where to look: the staff message log /staff/messages (menu "Tin nhắn"; the filtered view `?type=schedule_change` is saved as `/staff/messages/type-schedule-change`, see QUERY_VARIANTS below) and, from its rows, the text of each message on /staff/messages/:id. The demo workflow runs scripts/design/demo-schedule-messages.mts after demo-schedule-marks.mts (demo database only): it runs the real `schedule.notices` job and the delivery job once with the fake channel, so the messages are the app's own, in the app's templates ("Đã gửi", or "Bỏ qua (chưa có đồng ý)" for a family without consent). The parent side of the same changes is /portal/schedule (change marks).
  //   FEATURE_ABSENCE_MESSAGES (#136): no new route. The type "Hỏi thêm về báo vắng" appears on /staff/settings/messages (a seed, "Chỉ gửi qua Zalo"; its editor /staff/settings/messages/absence_follow_up is a seed too: no SMS text, no Zalo template id) and in the type filter of /staff/messages. The reply buttons are on the dev-only /dev/outbox, which the demo does not capture.
  //   FEATURE_ABSENCE_MESSAGES (#134): Students > review queue /staff/absences/review (menu "Báo vắng cần xử lý"; listed as a seed) and its items /staff/absences/review/conversation/:id and /messages/:id, and the flag "Báo vắng chưa rõ" on the attendance sheet of today's lesson of TN1-A. The demo workflow runs scripts/design/demo-absence-review.mts first (demo database only). The demo has no branch manager or sales login, so the owner's view stands for the three roles of the queue; the dismiss dialog is not a route, the PR screenshots show it.
  //   #604: the "Thêm học viên" dialog on the roster tab of /staff/classes/:id (button "Thêm học viên") now shows the student's clash with another class (the shared clash panel, "Xếp lớp"); it is a dialog, not a route, so the crawl cannot show it; the PR screenshots do.
  //   FEATURE_STUDENT_MOVE (#144, #378): the move dialog (button "Chuyển lớp" on the "Danh sách lớp" tab of /staff/classes/:id) is not a route, so the crawl cannot show it; the PR screenshots do. The message it files is on the staff message log: /staff/messages (menu "Tin nhắn"; filtered view `?type=class_change`, saved as `/staff/messages/type-class-change`) and its text on /staff/messages/:id ("Chuyển lớp", "Đã gửi"; related record: the new class). The demo workflow runs scripts/design/demo-class-change-message.mts after the make-up step (demo database only): it adds a second class TN1-C, moves one demo student into it with the real move service and delivers the message once with the fake channel.
  //   FEATURE_CLOSURE_REPLAN (#102): the impact and restore dialogs of /staff/holidays and the "Cần xử lý" badges on /staff/classes and /staff/classes/:id.
  //     The dialogs open after a closure is saved or removed (not routes of their own), so the crawl shows the pages; the PR screenshots show the dialogs.
  // Payment reminders and overdue escalation (#119, no flag): Settings → Center rules (/staff/settings/rules, "Nhắc học phí" switch in the messages group, owner only; listed as a seed) and the escalated tuition case on /staff/notifications (the item "Học phí ... đã quá hạn lâu"). The demo workflow runs scripts/design/demo-overdue-escalation.mts before the crawl (demo database only): it runs the real overdue job once, so the owner has the item.
  // Business performance > Money (#156, no flag) is /staff/overview/money, reached from the "Hiệu quả kinh doanh" menu entry (the hub /staff/overview redirects to it); listed as a seed too. The demo has no branch manager role: the owner's view (two branches, with the branch comparison) is what the crawl captures; the branch manager's single-branch view is covered by the Playwright test.
  // Business performance > Teaching and parents (#158, no flag) is /staff/overview/teaching, the third tab of the money page (and a seed). Its tiles and bars link to the lists behind them (/staff/overview/teaching/list with kind=sessions, cancelled, substituted, rooms or makeup, and /staff/reports/students/list?consent=missing), which the crawl follows; portal sign-ins open the list of logins (kind=signins, #514; a query variant saved as /staff/overview/teaching/list/signins). With FEATURE_ZALO_LINKING (the demo workflow turns it on) the parents section has the tile and bars "Gia đình đã liên kết Zalo" and the branch comparison its column; the workflow runs scripts/design/demo-zalo-portal.mts after demo-owner-overview.mts for fake linked parents and sign-ins. The shared seed has class sessions, rooms and holidays for November and December, so the tiles are filled without the history step; the owner's two-branch view (rates per branch and the comparison) is what the crawl captures, the branch manager's one-branch view is covered by the Playwright test.
  // Business performance > Students and growth (#157, no flag) is /staff/overview/students, the second tab of the money page (and a seed). Its tiles and bars link to the lists behind them (/staff/reports/students/list, /staff/renewals?ended=, /staff/leads?created=, /staff/commission/dashboard), which the crawl follows. The shared seed has no history, so the workflow step "Add a year of students, renewals, leavers and leads" runs scripts/design/demo-owner-overview.mts (throwaway database only) before the crawl. Like the money page, the demo shows the owner's two-branch view; the branch manager's one-branch view is covered by the Playwright test.
  // Business performance > Costs and margin (#159, no flag) is /staff/overview/costs, the fourth tab after Teaching and parents (shown only to the owner, and to a branch manager or accountant when Settings > Center rules > "Ai xem chi phí và lãi gộp giảng dạy" names the role; the demo has the owner only, and the refusal is covered by the Playwright test). The tiles, trends and bars have no list behind them. The demo workflow step "Add pay statements for the costs and margin page" (scripts/design/demo-costs-margin-data.mts, throwaway database only) adds last month's approved and this month's draft pay statements, so the margin, the "Tạm tính" notice and the amount not yet deducted show; message costs and referral rewards are 0 in the demo. The reviewed design pages are /design/159/* (below).
  // Business performance > Branch comparison (#160, no flag) is /staff/overview/compare, the fourth tab after Teaching and parents (shown to everyone who reads the finance figures; #505 removed the two-branch rule, a one-branch manager sees it for courses and levels). It ranks the branches on one figure of the last complete month (best and worst by pattern and word); its bars link to the lists behind the figures (/staff/reports/earned-outstanding, /staff/reports/students/list, /staff/leads, /staff/commission/dashboard), which the crawl follows, and the Excel button is /api/overview/compare/export. It uses the same year of history as the #157 page (scripts/design/demo-owner-overview.mts). #505 adds the "Khóa học" and "Trình độ" views of the same page (`?by=course`, `?by=level`, saved as `/staff/overview/compare/by-course` and `/by-level`, see QUERY_VARIANTS) with the four figures; their bars link to /staff/reports/students/list with `course=` or `level=`. The demo shows the owner's two-branch view; the branch manager's one-branch note is covered by the Playwright test.
  // Sibling and early-renewal discounts (#112, no flag): the promotion list /staff/promotions (menu "Ưu đãi"; listed as a seed) with the kind label on each row, and the enrol form /staff/students/:id/enrol (the "Ghi danh" button of the student page) are routes the crawl captures. The promotion form with its kind selector ("Loại ưu đãi", window days for early renewal) is a dialog, and the automatic discounts with their reason ("Tự động", "Anh/chị/em: ...", "Khóa hiện tại kết thúc ...; thanh toán trước ...") load in the browser after the course is chosen, so the crawl shows the pages; the PR screenshots show the dialog and the price section. The reason on the enrolment page (/staff/students/:id/enrolments/:id) is shown for lines that carry a condition; the shared seed has none (it has no sibling or early-renewal promotion), so the demo shows the standard price section.
  // Renewal reminders (#128, no flag): the "Xem tin nhắc" button and its preview dialog on /staff/renewals (/staff/renewals is already crawled) show only while the renewal reminder waits for staff approval (Settings → Center rules; the shared seed sends automatically, so the demo workflow runs scripts/design/demo-renewal-reminder.mts, demo database only, which sets staff approval) and the dialog opens on a click, so it is not a route: the PR screenshots show the dialog at 375 px and 1280 px.
  // Message texts, Zalo ids and sending modes (#130, no flag): Settings → Messages /staff/settings/messages (every type with its mode, switch, texts, preview and limits; listed as a seed) and one type's editor /staff/settings/messages/:type (reached by the "Sửa nội dung" link of each type; the seed gives the center one edited SMS text, so "absent_notice" shows a version history). The approval queue /staff/messages/approval (menu "Chờ duyệt"; listed as a seed) is empty in the shared seed because every type sends automatically: the PR screenshots show it with waiting messages, and the demo workflow may set a type to staff approval (scripts/design/demo-renewal-reminder.mts does so for renewal reminders, and the demo workflow runs scripts/design/demo-approval-queue.mts, demo database only, which sets "Xin đồng ý nhận tin" to staff approval, files four fake consent requests, two per branch, and discards one: so the queue shows waiting rows, and the filtered log views `?status=waiting_approval` and `?status=cancelled` (saved as `/staff/messages/status-waiting` and `/staff/messages/status-discarded`) lead to a waiting and a discarded message text). The owner's view (two branches, with the branch filter) is what the crawl captures.
  // Incoming messages that matched no parent (#135, no flag): /staff/messages/unmatched (menu "Tin nhắn chưa khớp phụ huynh", owner only; listed as a seed). The demo workflow runs scripts/design/demo-unmatched-messages.mts (demo database only), which stores four fake messages from unlinked senders (one a shared phone number) (the shared seed has one more) with the real storing function, one of them already handled.
  // Seeds below are the entry points that no seed page links to; detail pages are reached from them.
  // Settings → Usage (#182) is owner-only and shows the seeded counts: listed as a seed.
  // The audit log (issue #180) is owner-only and shows only generated seed activity: listed as a seed so it is captured.
  // Settings → Users (#77) is owner-only too and lists the seeded fake logins (one is invited): listed as a seed.
  owner: {
    seeds: ["/staff", "/staff/overview/money", "/staff/overview/students", "/staff/overview/teaching", "/staff/overview/costs", "/staff/overview/compare", "/staff/reports/promotions", "/staff/payroll", "/staff/leave", "/staff/leave/cover", "/staff/schedule", "/staff/teachers/availability", "/staff/notifications", "/staff/promotions", "/staff/promotions/vouchers", "/staff/promotions/referrals", "/staff/approvals", "/staff/approvals/m", "/staff/settings/rules", "/staff/settings/support-access", "/staff/settings/audit-log", "/staff/settings/users", "/staff/settings/usage", "/staff/settings/data-export", "/staff/settings/messages", "/staff/settings/messages/zalo_follow_invite", "/staff/settings/messages/absence_follow_up", "/staff/messages/approval", "/staff/messages/unmatched", "/staff/students/00000000-0000-4000-8003-0000000a0008", "/staff/students/00000000-0000-4000-8171-000000000001", "/staff/students/00000000-0000-4000-8171-000000000001/merge", "/staff/settings/alerts", "/staff/settings/student-fields", "/staff/students/import", "/staff/students/00000000-0000-4000-8003-0000000a0007", "/staff/students/00000000-0000-4000-8003-0000000a0007/enrolments/00000000-0000-4000-8004-0000000a0006", "/staff/students/00000000-0000-4000-8003-0000000a0008/enrolments/00000000-0000-4000-8004-0000000a0007", "/staff/absences/review"],
    prefixes: ["/staff"],
  },
  // Office roles on /teacher/pay and /teacher/pay/[periodId] (#317, no flag): the not-a-teacher state links to /staff/payroll;
  // on /teacher/pay-rates it links to /staff/payroll/rates. Not captured: the site keeps one page per path and these are the
  // teacher's own; the PR screenshots show them (accountant, phone and desktop). The correction control of the "Thêm thưởng /
  // khấu trừ" dialog is on /staff/payroll/<period>/teachers/<teacher> (a dialog, shown in the PR and the /design/317/ pages).
  teacher: {
    seeds: ["/teacher", "/teacher/availability", "/teacher/leave", "/teacher/leave/new", "/teacher/notifications", "/teacher/placement-tests"],
    prefixes: ["/teacher"],
  },
  // Parent: "Kết quả học tập" (#174, no flag) is /portal/learning/results, linked as the third tab of /portal/learning; listed as a seed
  // too. "Học phí" (#132, no flag beyond the portal ones) is /portal/payments, a bottom navigation entry; listed as a seed. #176: "/portal" is now the summary home, the timetable moved to /portal/schedule and "Thêm" (/portal/more) holds the absence form and the other pages; both listed as seeds. The demo guardian is chosen among those whose child has the seeded class test result (scripts/design/lib.mts). #139: with FEATURE_SCHEDULE_MESSAGES=on (set in demo.yml) a session of the timetable that differs from the plan shows a change mark; the shared seed has none, so the demo workflow runs scripts/design/demo-schedule-marks.mts (demo database only) before the crawl: it moves one session, changes the room of one, gives one a substitute and adds one among the first sessions of the demo children's timetable, so /portal/schedule shows the marks; demo-schedule-messages.mts then files and delivers the parent messages about them (staff message log, see FEATURE_SCHEDULE_MESSAGES above).
  parent: { seeds: ["/portal", "/portal/schedule", "/portal/more", "/portal/learning/results", "/portal/payments"], prefixes: ["/portal"] },
};

/** Pages shown without signing in: the sign-in screens (pictures, the form is blocked) and the component page. */
export const PUBLIC_PAGES: { path: string; center: boolean }[] = [
  { path: "/login", center: true },
  { path: "/login/forgot", center: true }, // "Quên mật khẩu" (#179): the form is blocked in the demo, no email is sent
  { path: "/portal/sign-in", center: true },
  { path: "/zalo", center: true }, // #137: the page behind a staff QR code; the code is behind "#", read in the browser
  { path: "/design-system", center: false }, // root domain, no center
];

/**
 * Never fetched, never linked to a captured page: dev tools (fake outbox), API and downloads,
 * signed links, security and account screens, sign-in and sign-out actions, exports.
 * Matched against the app path (no base path, no query).
 */
export const EXCLUDE: RegExp[] = [
  /^\/dev(\/|$)/,
  /^\/api(\/|$)/,
  /^\/l(\/|$)/,
  /^\/login\/reset(\/|$)/, // password reset links (#179): the token is the credential
  /^\/login\/invite(\/|$)/, // staff invitation links (#77): the token is the credential
  /\/audit(\/|$)/,
  /\/(security|account|password|sessions-and-devices)(\/|$)/,
  /\/(sign-out|logout|signout)(\/|$)/,
  /\/(export|download|pdf)(\/|$)/,
  /\/import\/./, // import API and job routes; only the wizard's own page /staff/students/import is captured (#177)
];

/** The demo month (YYYY-MM, tenant time zone): the month the demo seed and scripts/design/demo-owner-overview.mts fill with students, leads and ended courses. */
const DEMO_MONTH = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);

/**
 * Screens that differ only by a query string (tabs, filters). The crawl keeps no query, so each one listed
 * here is also captured on its own and saved as a distinct static page at `<path>/<slug>`; every link to it
 * in the captured pages is rewritten to that page (a static host ignores the query). Only listed variants
 * are captured, never an open set. `path` is a route shape as `patternOf` gives (ids as `:id`).
 *   #145 and #146: the tabs "Danh sách chờ" and "Lên trình độ" of a class, and the class list filter
 *   "Cần đề xuất lớp kế tiếp". The next-level ones show a due proposal because the demo workflow runs
 *   scripts/design/demo-next-level.mts first (demo database only).
 */
export const QUERY_VARIANTS: { role: Role; path: string; query: string; slug: string }[] = [
  { role: "owner", path: "/staff/classes/:id", query: "tab=waiting", slug: "tab-waiting" },
  { role: "owner", path: "/staff/classes/:id", query: "tab=next-level", slug: "tab-next-level" },
  { role: "owner", path: "/staff/classes", query: "filter=next-level", slug: "filter-next-level" },
  { role: "owner", path: "/staff/leave/cover", query: "branch=00000000-0000-4000-8000-00000000a011", slug: "branch-1" }, // #359 item 3: the cover list narrowed to branch 1 (the branch filter shows for the owner's two branches)
  { role: "owner", path: "/staff/schedule", query: "branch=00000000-0000-4000-8000-00000000a011&view=teacher&week=2027-01-11", slug: "teacher-leave-week" }, // #375: the week of the seed's leave (SEED_LEAVE_STARTS_ON, approved by demo-leave-decisions.mts), the teacher view with the "Nghỉ" block
  { role: "owner", path: "/staff/messages", query: "type=schedule_change", slug: "type-schedule-change" }, // #139: the schedule change messages (demo-schedule-messages.mts)
  { role: "owner", path: "/staff/messages", query: "type=class_change", slug: "type-class-change" }, // #378: the class change message, sent (demo-class-change-message.mts); its row leads to the text
  { role: "owner", path: "/staff/messages", query: "type=zalo_follow_invite", slug: "type-zalo-follow-invite" }, // #137: the invitations to follow on Zalo, sent (demo-zalo-invite.mts); each row leads to the text
  { role: "owner", path: "/staff/messages", query: "status=waiting_approval", slug: "status-waiting" }, // #130: the waiting messages (demo-approval-queue.mts); each row leads to the text with the Duyệt and Bỏ buttons
  { role: "owner", path: "/staff/students/:id/merge", query: "with=00000000-0000-4000-8171-000000000002", slug: "compare-student" }, // #171: the two duplicate students side by side (demo-record-merge.mts); other students' picker pages show the same compare with the demo duplicate
  { role: "owner", path: "/staff/students/:id/merge", query: "parent=00000000-0000-4000-8171-000000000011&other=00000000-0000-4000-8171-000000000012", slug: "compare-parent" }, // #171: the two parents with the phone conflict (only the kept student's page links that parent; the others are skipped as 404)
  { role: "owner", path: "/staff/approvals", query: "status=all", slug: "status-all" }, // #147: every request with its decision (demo-manual-discounts.mts); the default list shows the waiting one
  { role: "owner", path: "/staff/approvals", query: "status=closed", slug: "status-closed" }, // #489: the request closed because its enrolment ended ("Hết hiệu lực"; demo-manual-discounts.mts)
  { role: "owner", path: "/staff/messages", query: "status=cancelled", slug: "status-discarded" }, // #130: the discarded message ("Đã bỏ (không gửi)"), its row leads to the text and who decided
  { role: "owner", path: "/staff/reports/students/list", query: "kind=active", slug: "kind-active" }, // #503: list behind the "Học viên đang học" tile of /staff/overview/students (demo-owner-overview.mts)
  { role: "owner", path: "/staff/overview/teaching/list", query: `kind=signins&month=${DEMO_MONTH}`, slug: "signins" }, // #514: the logins behind the portal sign-ins tile of /staff/overview/teaching (demo-zalo-portal.mts)
  { role: "owner", path: "/staff/overview/compare", query: "by=course", slug: "by-course" }, // #505: the comparison by course (four figures; bars link to the student list narrowed to the course)
  { role: "owner", path: "/staff/overview/compare", query: "by=level", slug: "by-level" }, // #505: the comparison by level
  { role: "owner", path: "/staff/renewals", query: `status=all&ended=${DEMO_MONTH}`, slug: "status-all-ended" }, // #503: courses that ended in the demo month, all renewal states (link of the renewals bars of /staff/overview/students)
  { role: "owner", path: "/staff/leads", query: `view=list&created=${DEMO_MONTH}`, slug: "view-list-created" }, // #503: leads created in the demo month, as a list (link of the leads bars of /staff/overview/students)
];

/**
 * Design-only screens: proposals the owner approves in the demo BEFORE they are built (not captured from the app,
 * written by `scripts/design/demo-consent.mts` into the site under `/design/<issue>/`, linked from the landing page
 * and from each other). Remove a row, and its generator, when the real screen replaces it.
 *   #175 "Rút lại đồng ý" (ADR 0010 section 5), FEATURE_CONSENT_WITHDRAWAL: portal Thêm > Cài đặt đồng ý
 *   (parent with two children, confirmation before withdrawing portal access, the last-child sign-out, an adult
 *   student, a parent viewing an adult child read-only) and the staff student profile section with its form.
 *   #161 "Cảnh báo" (FEATURE_OWNER_ALERTS), `scripts/design/demo-owner-alerts.mts`: Settings → Cảnh báo (six alerts with
 *   their thresholds and "Kế toán xem được cảnh báo", plus the out-of-range error), the alert panel on the owner's overview
 *   (owner, branch manager, none open) and the alert item in the bell list. The real screens exist behind the flag and the
 *   demo workflow turns it on (the seed has open alerts, so /staff/settings/alerts, the panel on /staff/overview/money and
 *   the bell items on /staff/notifications are captured too); these pages are the reviewed design.
 *   #162 "Báo cáo tuần" (FEATURE_WEEKLY_SUMMARY, stays off until the owner approves), `scripts/design/demo-weekly-summary.mts`:
 *   Settings → Báo cáo tuần (on, off) and the weekly email (every section; without the alerts and approvals sections). Fake data.
 *   The real settings page /staff/settings/weekly-summary is not captured while the flag is off.
 *   #317 `scripts/design/demo-pay-correction.mts`: the control that names the earlier approved line a pay correction fixes (dialog
 *   "Thêm thưởng / khấu trừ") and the "Lương của tôi" empty state for accountants and HR (link to Bảng lương). Demo only.
 *   #177 `scripts/design/demo-import-schedule.mts`: the import wizard with the kinds teachers, rooms and classes (upload with the
 *   order hint and HR's one kind, the teacher match choices, the unreadable schedule text fixed by hand, clash and "Xếp lịch sau", the
 *   confirm step of running classes, an undo refused with the records named). The owner approved these pages and the real screens now
 *   follow them (FEATURE_IMPORT_WIZARD; the real first step with its history is captured at /staff/students/import). A static crawl cannot
 *   upload a file, so the later steps stay as these pages, which now say they are illustrations. Demo only.
 *   #172 `scripts/design/demo-student-fields.mts`: Settings → Thông tin thêm của học viên (list with reorder, add and edit dialogs, "Gỡ trường" with the
 *   keeps-values explanation, "Trường đã gỡ" with "Dùng lại trường"), "Thông tin thêm" on the student form and profile, the import mapping and
 *   check with custom fields, the teacher's roster (phone) and the HR attendance list showing only the fields marked visible to them. The
 *   owner approved these pages; the real screens exist behind FEATURE_STUDENT_FIELDS (the demo workflow turns it on): Settings →
 *   "Thông tin thêm của học viên" /staff/settings/student-fields (listed as a seed; the seed has no fields, so it shows the empty state and the
 *   add dialog), and the fields on the student form and profile, the import mapping and the attendance sheets once the owner adds a field. The
 *   pages stay as the reference. Demo only.
 *   #651 `scripts/design/demo-merge-hint.mts`: the hint on the merge preview ("Gộp hồ sơ") saying that extra-field values only one record has are kept and the pick decides only where both have one: shown when the extra fields differ (/design/651/differ), absent when identical (/design/651/same). Built in the app (FEATURE_RECORD_MERGE); the pages stay as the reference.
 *   #188 `scripts/design/demo-copy-review.mts`: the copy review's before/after table (/design/188/), generated from
 *   docs/design/copy-review-188.overrides.json; the open style questions are shown with no change applied. Demo only. Round 2 (#616): proposed leftover rows in a clearly labelled section, not in the app yet (docs/design/copy-review-616.overrides.json).
 *   #638 `scripts/design/demo-lessons-left.mts`: the new field "Ưu đãi gia hạn sớm cho khóa học theo buổi" on Settings → Quy định của trung tâm, group "Tư vấn và bán hàng" (before, after empty, after with 3, out-of-range error, branch manager read-only). Not in the app yet. Demo only.
 *   #653 `scripts/design/demo-lessons-left-help.mts`: only the help text of that field, before ("và còn ít nhất 1 buổi") and after (the whole day of the last marked lesson still counts, nothing the day after), at /design/653/. Demo only.
 *   #138 `scripts/design/demo-lesson-summary.mts`: the AI lesson summary on the teacher's phone lesson report (/design/138/): the button "Viết tóm tắt", writing, the draft with "Dùng bản này" / "Bỏ bản này", names replaced, error, topic missing, and the button hidden when the center turns it off. The owner approved the pages; the real button is now on /teacher/sessions/:id/report behind FEATURE_LESSON_SUMMARY (off in the demo), so these pages stay the reference.
 *   #185 `scripts/design/demo-support-access.mts`: platform support access (ADR 0027 §12, screens 1-11): admin sign-in, setup, request and visit, the three read-only views, and the center owner's notification, approve/decline, Settings → Truy cập hỗ trợ and audit log. The admin screens are built (#185 PR 8, on the admin host, not crawled; screenshots docs/design/screens/support-visit-*); so are the owner's: Settings → Truy cập hỗ trợ /staff/settings/support-access (FEATURE_SUPPORT_ACCESS, listed as a seed; the demo has no support account, so it shows the empty state; the pages stay as the reference). The pages have no form and no script. Answers to the open questions (§10) are in `POLICY` there.
 *   (#163 "Cần duyệt" had pages here until the real screens covered every kind, see FEATURE_OWNER_APPROVALS above;
 *   build-demo.mts leaves one redirect page at /design/163/inbox for old links.)
 */
export const DESIGN_ONLY_PAGES: { issue: number; path: string; role: "parent" | "owner"; viewport: "phone" | "desktop" }[] = [
  // #137 linking families to Zalo: the states of the QR dialog, which the static demo cannot reach (a code is made by a save).
  { issue: 137, path: "/design/137/waiting", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/linked", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/already-linked", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/expired", role: "owner", viewport: "phone" },
  { issue: 137, path: "/design/137/check-failed", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/stopped", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/remove", role: "owner", viewport: "desktop" },
  { issue: 137, path: "/design/137/other-branch", role: "owner", viewport: "phone" },
  // #138 AI lesson summary on the teacher's phone lesson report (ADR 0031): approved; the real screen has the button behind FEATURE_LESSON_SUMMARY (off in the demo).
  { issue: 138, path: "/design/138/button", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/writing", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/draft", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/names-removed", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/error", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/topic-required", role: "owner", viewport: "phone" },
  { issue: 138, path: "/design/138/off", role: "owner", viewport: "phone" },
  // #699 follow-up (the label is now on the real portal lesson and attendance pages; the teacher phone fixes remain design pages): the label parents see, and the teacher phone fixes.
  { issue: 699, path: "/design/138/parent-ai", role: "parent", viewport: "phone" },
  { issue: 699, path: "/design/138/parent-manual", role: "parent", viewport: "phone" },
  { issue: 699, path: "/design/138/parent-wording", role: "parent", viewport: "phone" },
  { issue: 699, path: "/design/138/scroll-draft", role: "owner", viewport: "phone" },
  { issue: 699, path: "/design/138/scroll-error", role: "owner", viewport: "phone" },
  { issue: 699, path: "/design/138/focus-after", role: "owner", viewport: "phone" },
  { issue: 699, path: "/design/138/replace-confirm", role: "owner", viewport: "phone" },
  { issue: 699, path: "/design/138/save-confirm", role: "owner", viewport: "phone" },
  { issue: 704, path: "/design/138/wording-704", role: "owner", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-more", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-confirm", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-after", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-one", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-confirm-last", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-signed-out", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-student", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-confirm-student", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-signed-out-student", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/portal-consent-adult-child", role: "parent", viewport: "phone" },
  { issue: 175, path: "/design/175/staff-student", role: "owner", viewport: "desktop" },
  { issue: 175, path: "/design/175/staff-consent-form", role: "owner", viewport: "desktop" },
  { issue: 175, path: "/design/175/staff-consent-form-error", role: "owner", viewport: "desktop" },
  // #185 platform support access (ADR 0027 §12, kept as the reference; the owner screens are built since PR 7, the support screens since PR 8): support screens on the admin host and the center owner's screens. Responsive: look at 375 px and 1280 px.
  { issue: 185, path: "/design/185/sign-in", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/sign-in-error", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/sign-in-locked", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/setup", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/setup-code-error", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/setup-expired", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/home", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/home-found", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/home-not-found", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/request", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/request-error", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/open-visit", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/open-visit-error", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/overview", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/delivery", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/imports", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/ended", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/ended-by-owner", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/expired", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/declined", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/lapsed", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-notifications", role: "owner", viewport: "phone" },
  { issue: 185, path: "/design/185/owner-request", role: "owner", viewport: "phone" },
  { issue: 185, path: "/design/185/owner-request-approved", role: "owner", viewport: "phone" },
  { issue: 185, path: "/design/185/owner-access-cancelled", role: "owner", viewport: "phone" },
  { issue: 185, path: "/design/185/owner-request-declined", role: "owner", viewport: "phone" },
  { issue: 185, path: "/design/185/owner-access-open", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-access-end", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-access-ended", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-access-empty", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-access-refused", role: "owner", viewport: "desktop" },
  { issue: 185, path: "/design/185/owner-audit-log", role: "owner", viewport: "desktop" },
  // #161 owner alerts: every page is responsive and meant to be looked at at 375 px and at 1280 px.
  { issue: 161, path: "/design/161/settings", role: "owner", viewport: "desktop" },
  { issue: 161, path: "/design/161/settings-error", role: "owner", viewport: "desktop" },
  { issue: 161, path: "/design/161/overview", role: "owner", viewport: "desktop" },
  { issue: 161, path: "/design/161/overview-manager", role: "owner", viewport: "phone" },
  { issue: 161, path: "/design/161/overview-none", role: "owner", viewport: "desktop" },
  { issue: 161, path: "/design/161/bell", role: "owner", viewport: "phone" },
  // #162 weekly owner summary by email (design only, FEATURE_WEEKLY_SUMMARY stays off): settings and the email, 375 px and 1280 px.
  { issue: 162, path: "/design/162/settings", role: "owner", viewport: "desktop" },
  { issue: 162, path: "/design/162/settings-off", role: "owner", viewport: "phone" },
  { issue: 162, path: "/design/162/email", role: "owner", viewport: "phone" },
  { issue: 162, path: "/design/162/email-short", role: "owner", viewport: "desktop" },
  // #159 costs and teaching margin ("Chi phí và lãi gộp", ADR 0024): every page is responsive and meant to be looked at at 375 px and at 1280 px.
  { issue: 159, path: "/design/159/owner", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/provisional", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/branch", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/negative", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/notes", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/empty", role: "owner", viewport: "desktop" },
  { issue: 159, path: "/design/159/manager", role: "owner", viewport: "phone" },
  { issue: 159, path: "/design/159/refused", role: "owner", viewport: "phone" },
  { issue: 159, path: "/design/159/settings", role: "owner", viewport: "desktop" },
  // #642 trend chart below zero and #643 overview tabs: design-only before/after pages (the real components now do this: trend-line.tsx, overview-tabs.tsx); look at 375 px and 1280 px.
  { issue: 642, path: "/design/642/negative", role: "owner", viewport: "desktop" },
  { issue: 642, path: "/design/642/positive", role: "owner", viewport: "desktop" },
  { issue: 643, path: "/design/643/last", role: "owner", viewport: "phone" },
  { issue: 643, path: "/design/643/first", role: "owner", viewport: "phone" },
  // #414 pay and commission report, per-person panels: before, owner, owner with the table open, HR (pay only), branch manager.
  { issue: 414, path: "/design/414/before", role: "owner", viewport: "desktop" },
  { issue: 414, path: "/design/414/owner", role: "owner", viewport: "desktop" },
  { issue: 414, path: "/design/414/owner-table", role: "owner", viewport: "desktop" },
  { issue: 414, path: "/design/414/hr", role: "owner", viewport: "desktop" },
  { issue: 414, path: "/design/414/manager", role: "owner", viewport: "phone" },
  // #317 (design pages kept as the before/after reference; the real screens are built, see the PR): the "Dòng cần sửa" control of the "Thêm thưởng / khấu trừ" dialog
  // and the My pay empty state for accountants and HR (the demo has no accountant login, so /teacher/pay is shown here).
  { issue: 317, path: "/design/317/adjust-before", role: "owner", viewport: "desktop" },
  { issue: 317, path: "/design/317/adjust-off", role: "owner", viewport: "desktop" },
  { issue: 317, path: "/design/317/adjust-on", role: "owner", viewport: "desktop" },
  { issue: 317, path: "/design/317/adjust-empty", role: "owner", viewport: "desktop" },
  { issue: 317, path: "/design/317/adjust-error", role: "owner", viewport: "desktop" },
  { issue: 317, path: "/design/317/pay-before", role: "owner", viewport: "phone" },
  { issue: 317, path: "/design/317/pay-after", role: "owner", viewport: "phone" },
  // #638 lessons-left field on Center rules (responsive; look at 375 px and 1280 px). The real field is built: /staff/settings/rules (in `seeds`, owner edits, branch manager read-only) shows it in "Tư vấn và bán hàng"; the design pages below stay as the before/after reference.
  { issue: 638, path: "/design/638/before", role: "owner", viewport: "desktop" },
  { issue: 638, path: "/design/638/after", role: "owner", viewport: "desktop" },
  { issue: 638, path: "/design/638/after-set", role: "owner", viewport: "desktop" },
  { issue: 638, path: "/design/638/after-error", role: "owner", viewport: "desktop" },
  { issue: 638, path: "/design/638/after-manager", role: "owner", viewport: "phone" },
  // #653 help text of the lessons-left field (before/after; responsive; look at 375 px and 1280 px). Demo only: messages/vi.json is not changed.
  { issue: 653, path: "/design/653/before", role: "owner", viewport: "desktop" },
  { issue: 653, path: "/design/653/after", role: "owner", viewport: "desktop" },
  { issue: 653, path: "/design/653/after-manager", role: "owner", viewport: "phone" },
  { issue: 188, path: "/design/188/", role: "owner", viewport: "phone" },
  { issue: 317, path: "/design/317/pay-rates-before", role: "owner", viewport: "phone" },
  { issue: 317, path: "/design/317/pay-rates-after", role: "owner", viewport: "phone" },
  // #177 import of teachers, rooms and classes (ADR 0022): the steps of the wizard a crawl cannot reach (the real screens follow these pages).
  { issue: 177, path: "/design/177/upload", role: "owner", viewport: "desktop" },
  { issue: 177, path: "/design/177/upload-hr", role: "owner", viewport: "phone" },
  { issue: 177, path: "/design/177/teachers-check", role: "owner", viewport: "desktop" },
  { issue: 177, path: "/design/177/classes-schedule-fix", role: "owner", viewport: "phone" },
  { issue: 177, path: "/design/177/classes-clash-owner", role: "owner", viewport: "desktop" },
  { issue: 177, path: "/design/177/classes-clash-sales", role: "owner", viewport: "phone" },
  { issue: 177, path: "/design/177/classes-confirm", role: "owner", viewport: "desktop" },
  { issue: 177, path: "/design/177/undo-blocked", role: "owner", viewport: "phone" },
  // #651 merge preview hint for combined extra fields (approved and built on the real merge screen; kept as the reference).
  { issue: 651, path: "/design/651/differ", role: "owner", viewport: "desktop" },
  { issue: 651, path: "/design/651/same", role: "owner", viewport: "phone" },
  // #646 where staff find the import wizard (proposal; the real menu is unchanged until the owner OKs).
  { issue: 646, path: "/design/646/menu-owner", role: "owner", viewport: "desktop" },
  { issue: 646, path: "/design/646/menu-hr", role: "owner", viewport: "phone" },
  { issue: 646, path: "/design/646/menu-sales", role: "owner", viewport: "phone" },
  { issue: 646, path: "/design/646/menu-accountant", role: "owner", viewport: "phone" },
  { issue: 646, path: "/design/646/teachers-hr", role: "owner", viewport: "desktop" },
  { issue: 646, path: "/design/646/classes-sales", role: "owner", viewport: "phone" },
  // #172 custom student fields: every page is responsive; the teacher roster is phone first, the rest desktop first.
  { issue: 172, path: "/design/172/settings", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-add", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-add-error", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-edit", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-remove", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-removed", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/settings-restored", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/student-profile", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/student-form", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/student-form-error", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/import-mapping", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/import-check", role: "owner", viewport: "desktop" },
  { issue: 172, path: "/design/172/teacher-roster", role: "owner", viewport: "phone" },
  { issue: 172, path: "/design/172/hr-attendance", role: "owner", viewport: "desktop" },
];

/** At most this many pages per route shape (ids replaced by `:id`), so lists do not explode. */
export const PER_PATTERN_CAP = 3;
/** Hard cap on captured pages overall (owner, teacher and parent share it). The build fails when it cuts a crawl short. */
export const PAGE_CAP = 300;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** "/staff/students/<uuid>/edit" becomes "/staff/students/:id/edit". */
export const patternOf = (p: string) => p.replace(UUID, ":id");

export const isExcluded = (p: string) => EXCLUDE.some((re) => re.test(p));

/** App path without query, hash or trailing slash ("/" stays "/"); null when not an internal path. */
export function normalise(p: string): string | null {
  if (!p.startsWith("/") || p.startsWith("//")) return null;
  const clean = p.split("#")[0].split("?")[0];
  return clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
}

export const inRole = (role: Role, p: string) => ROLES[role].prefixes.some((x) => p === x || p.startsWith(`${x}/`));
