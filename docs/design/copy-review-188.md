# Copy review for issue #188 (phase 1: proposal only)

Owner: `ux-content`. Status: **proposal, nothing in the real app has changed.** `messages/vi.json` is untouched. Phase 2 (applying the approved rows and updating the tests) starts only after the owner approves this file.

Scope: Vietnamese wording of the staff, teacher and portal screens, checked against `docs/content/glossary.md` and `docs/content/copy-guidelines.md`. I read the whole catalogue as text (8,131 strings in `messages/vi.json`) and searched it for every "Avoid" word in the glossary, for English or untranslated words, for hard-coded text in components, for tone rules (exclamation marks, forms of address, "Vui lòng"), for punctuation (ellipsis, quotes) and for empty states and errors without a next step. I did not run the app and did not take screenshots at 375, 768 and 1280 px, so the layout findings in section 4 come from reading the code and must be confirmed on screen.

## 1. How to see before and after in the clickable demo

The demo is built from the real app, so the "after" text needs a separate build. It is a **branch-only preview, not main**:

- `docs/design/copy-review-188.overrides.json` holds every proposed change (key, before, after). It is the machine-readable copy of the tables in section 3.
- `scripts/design/apply-copy-proposal.mts` rewrites `messages/vi.json` inside the throwaway CI checkout only (nothing is committed), refuses to run on main, and fails if a "before" text no longer matches (so the proposal cannot go stale silently). `node --experimental-strip-types scripts/design/apply-copy-proposal.mts --check` validates it locally without writing.
- `.github/workflows/demo.yml` has a new checkbox `copy_proposal` on "Run workflow". It is ignored on main and never changes the normal demo.

Run the workflow twice on branch `claude/project-thread-icodge` (GitHub, Actions, "Design demo (GitHub Pages)", Run workflow):

| What | Checkbox | Where it is published |
|---|---|---|
| Before (current wording) | off | `https://deecogroup.github.io/intelligence-education-management/preview/claude-project-thread-icodge/` |
| After (proposed wording) | on | `https://deecogroup.github.io/intelligence-education-management/preview/claude-project-thread-icodge-after/` |

The same from a terminal: `gh workflow run demo.yml --ref claude/project-thread-icodge` (before) and `gh workflow run demo.yml --ref claude/project-thread-icodge -f copy_proposal=true` (after). Open the same page in both and compare; section 3 names the screen for each row. Notes: previews are removed on the next deploy of another branch when this branch has no open pull request, so view them soon after the run (run again if one is gone); the demo needs Pages enabled (`DEMO_PAGES=on`), see `docs/design/README.md`.

**To keep it out of main:** do not open a pull request from this branch. When phase 2 starts, the three demo-only files (`copy-review-188.overrides.json`, `apply-copy-proposal.mts`, the workflow change) are deleted and the approved rows go into `messages/vi.json` instead.

## 2. Summary

- **90 strings proposed for change, shown as 48 rows** (rows that apply one rule to many keys are bundled and list every key).
- The catalogue is in good shape. Checked and clean: no hard-coded user-facing strings in components (the only Vietnamese outside `messages/` are message-template and message-value builders, see 4.1), no exclamation marks, no "(bắt buộc)" on every field, no "Học sinh", "GV", "PH", "Khoá", "Lên lớp", "Dashboard", "OTP", no "Bấm vào đây", every date and time input already gives its format, empty states are specific and say what will appear, status words are never colour alone.
- Real defects found: glossary terms ("ngưng", "Cấp độ", "Hoàn tiền", "Doanh thu ghi nhận", "Giáo trình", "Nhân viên tư vấn", "Cổng phụ huynh", "Thiết lập", "Đường dẫn"), "con" for students (guidelines forbid it), "Bạn" shown to a parent on the portal sign-in page, "..." instead of "…", straight quotes, and a handful of errors that give no next step.
- Four style questions where the guidelines and the app disagree on a large scale are in section 2.1: they need the owner's choice and are **not** in the tables.
- Tests: about 29 test files assert some of the old wording (mostly "Tháng hiện tại chưa kết thúc", 20 files). Phase 2 updates them with the strings. If the owner wants a smaller change, drop row 6 of the cross-cutting table first.

### 2.1 Questions for the owner (not applied, no demo override)

1. **"Bạn" and "của tôi" on teacher and self-service staff screens.** `copy-guidelines.md` says staff and teachers are addressed with no pronoun (only the permission error uses "bạn"). The app uses "bạn" in 221 strings (186 outside the portal: teacher leave, availability, pay, notifications, placement tests, errors such as "Bạn đã gửi đơn xin nghỉ…") and "của tôi" in 23 strings, mostly menu labels ("Lương của tôi", "Lịch rảnh của tôi"). On a phone, for a teacher's own data, this reads natural. Recommendation: **keep "bạn" / "của tôi" on teacher and own-data screens, keep impersonal wording on office screens, and change the guideline to say so.** Alternative: rewrite them impersonally (example: "Bạn đã gửi đơn xin nghỉ đúng thời gian này rồi." becomes "Đã có đơn xin nghỉ đúng thời gian này. Vui lòng xem lại ở Đơn xin nghỉ.").
2. **"Tài khoản" versus "Người dùng".** The glossary allows "Tài khoản" only on sign-in screens, but it appears 37 times: the user menu label, "Tài khoản chưa có hồ sơ giáo viên" (teacher), "Tài khoản này chưa liên kết với học viên nào" (portal), the audit log. Recommendation: **allow "tài khoản" for a person's own login and the portal account; keep "Người dùng" for the staff list**, and update the glossary entry. Alternative: replace it everywhere, which reads stiff ("Người dùng của bạn").
3. **Marking required and optional fields.** The guideline marks required fields with `*`. The app marks 33 strings "(không bắt buộc)" (19 of them field labels), writes "Bắt buộc, tối đa 500 ký tự" in hints, and only the teacher form uses `*`. Most fields are required, so marking the optional ones is shorter. Recommendation: **mark optional fields with "(không bắt buộc)" everywhere, drop `*`, update the guideline.** The teacher form then changes in phase 2.
4. **"Hãy" (69 strings) versus "Vui lòng" (367).** The guideline says "Vui lòng" for requests. Recommendation: keep "Hãy" only in soft suggestions inside hints ("Hãy thử từ khóa khác"), use "Vui lòng" when the person is blocked ("Hãy duyệt hết các phiếu lương rồi…"). I can apply this mechanically in phase 2 if wanted.

**One business question.** Row "promotions.form.kindHints.sibling" (section 3, D) replaces "Con đầu vẫn đóng học phí đầy đủ" with "Học viên đầu tiên của gia đình…". I only changed the word "con". Please confirm what the sibling discount means in practice: is the full-price student the one who enrolled first, or the eldest? If it is the eldest, the sentence must say so.

## 3. Proposed wording changes

Each row: i18n key, text now, proposed text, and the glossary or guideline rule. For long texts only the changed part is shown with "…". Screens: `unavailable`/`notFound`: tenant URL of a closed or unknown center; `ui.*`, `errors.*`: any form that fails; `portal*`: `/portal`; `timetable`, `attendance`, `lessonReport`: `/teacher`; the rest are staff screens named by the key prefix.

### Cross-cutting (shell, sign-in, shared errors) (33 strings)

| # | i18n key | BEFORE | AFTER | Reason |
|---|---|---|---|---|
| 1 | `unavailable.title` | Trung tâm tạm ngưng hoạt động | Trung tâm tạm ngừng hoạt động | Glossary §3 courseRetired: write "ngừng", not "ngưng" (same spelling as Ngừng học, Ngừng dạy). |
| 2 | `unavailable.description` | Trang của trung tâm hiện đang tạm ngưng. Vui lòng liên hệ trực tiếp với trung tâm để biết thêm thông tin. | Trang của trung tâm hiện đang tạm ngừng. Vui lòng liên hệ trực tiếp với trung tâm để biết thêm thông tin. | Same as above. |
| 3 | `notFound.description` | Địa chỉ này không tồn tại hoặc trung tâm không còn hoạt động. Vui lòng kiểm tra lại đường dẫn. | Địa chỉ này không tồn tại hoặc trung tâm không còn hoạt động. Vui lòng kiểm tra lại địa chỉ trang. | "Đường dẫn" is a technical word; "địa chỉ trang" is what the visitor sees in the browser. |
| 4 | `ui.error.title` | Đã có lỗi xảy ra | Có lỗi xảy ra | Same words as errors.internal and import.errors.generic ("Có lỗi xảy ra"); one wording for one situation. |
| 5 | 9 keys: `lessonReport.saving`, `payroll.create.saving`, `payroll.adjust.saving`, `payRates.saving`, `commissionRules.saving`, `payroll.period.calculating`, `payRates.preview.running`, `commissionRules.preview.running`, `payroll.approve.approving` | Đang lưu... (example: `lessonReport.saving`) | Đang lưu… | Copy guidelines, Success and status messages / glossary "Spelling and text": ellipsis is one character "…". |
| 6 | 8 keys: `reportDashboard.currentMonthOpen`, `earnedOutstanding.charts.currentMonthOpen`, `salesDashboard.charts.currentMonthOpen`, `payCommissionReport.charts.currentMonthOpen`, `cashReport.charts.currentMonthOpen`, `cashReport.monthOpenNote`, `promotionReport.monthOpenNote`, `promotionReport.charts.currentMonthOpen` | Tháng hiện tại chưa kết thúc (example: `reportDashboard.currentMonthOpen`) | Tháng này chưa kết thúc | Glossary §10 presetThisMonth: the period filter says "Tháng này"; the note under the chart should use the same words. |
| 7 | 6 keys: `payroll.period.introWrite`, `payroll.period.emptyWrite`, `promotionReport.charts.droppedSteps`, `promotionReport.charts.scopeNoteTypes`, `ownerOverview.compare.chart.help`, `ownerOverview.compare.table.note` | Bấm "Tính lương" để tạo phiếu lương nháp từ các buổ… (example: `payroll.period.introWrite`) | Bấm “Tính lương” để tạo phiếu lương nháp từ các buổ… | Quotes: every other string uses curly quotes “…”; these six use straight quotes. |
| 8 | `errors.validation.too_long` | Nội dung quá dài. | Nội dung quá dài. Vui lòng rút ngắn lại. | Adds the fix. |
| 9 | `errors.users.last_owner` | Trung tâm cần ít nhất một chủ trung tâm đang hoạt động nên không đổi vai trò hoặc ngừng hoạt động người này được. | Trung tâm cần ít nhất một chủ trung tâm đang hoạt động. Vui lòng thêm chủ trung tâm khác trước khi đổi vai trò hoặc ngừng hoạt động người này. | The old sentence is hard to parse ("... nên không đổi ... người này được") and gives no next step. |
| 10 | `messageSettings.tuitionNote` | Hai loại tin nhắc học phí cũng bật hoặc tắt được ở mục Quy định của trung tâm (Nhắc học phí). Hai nơi dùng chung một thiết lập. | Hai loại tin nhắc học phí cũng bật hoặc tắt được ở mục Quy định của trung tâm (Nhắc học phí). Hai nơi dùng chung một cài đặt. | Glossary: "Cài đặt", not "Thiết lập". |
| 11 | `dataExport.list.empty.description` | Nhấn “Xuất dữ liệu” để tạo bản đầu tiên. | Bấm “Xuất dữ liệu” để tạo bản đầu tiên. | One verb for pressing a button: "Bấm" (20 uses) vs "Nhấn" (1 use). |
| 12 | `centerRules.groups.portal` | Cổng phụ huynh và học viên | Cổng thông tin | Glossary §10 portal: "Cổng thông tin"; "Cổng phụ huynh" is used nowhere else. |
| 13 | `auditLog.entity.syllabus` | Giáo trình | Chương trình học | Glossary §3 syllabus: "Giáo trình" means the textbook. |

### A Records and money (24 strings)

| # | i18n key | BEFORE | AFTER | Reason |
|---|---|---|---|---|
| 1 | `errors.students.invalid_email` | Email không hợp lệ. | Email chưa đúng. Vui lòng nhập lại, ví dụ ten@example.com. | Copy guidelines, Errors: say what is wrong and how to fix it; field errors are specific. |
| 2 | `errors.students.invalid_date` | Ngày không hợp lệ. | Ngày chưa đúng. Nhập theo dạng dd/mm/yyyy, ví dụ 25/12/2026. | Same pattern as ui.dateInput.invalid, which already gives the format. |
| 3 | `errors.enrolments.invalid_date` | Ngày bắt đầu không hợp lệ. | Ngày bắt đầu chưa đúng. Nhập theo dạng dd/mm/yyyy, ví dụ 25/12/2026. | Same as above. |
| 4 | `errors.students.date_in_future` | Ngày không được ở tương lai. | Ngày không được sau hôm nay. | "Ở tương lai" is stiff; plain wording. |
| 5 | 2 keys: `errors.enrolments.voucher_invalid`, `students.enrol.vouchers.refusal.invalid` | Mã không hợp lệ. (example: `errors.enrolments.voucher_invalid`) | Mã ưu đãi chưa đúng. Vui lòng kiểm tra lại mã. | "Mã không hợp lệ" says nothing about what to do; names the object (glossary: Mã ưu đãi) and the fix. |
| 6 | `errors.import.empty` | File trống. | File không có dữ liệu. Vui lòng chọn file khác. | "File trống." gives no next step (copy guidelines, Errors). |
| 7 | `errors.courses.name_taken` | Trung tâm đã có khóa học với tên này. | Trung tâm đã có khóa học với tên này. Vui lòng chọn tên khác. | Adds the fix. |
| 8 | `studentReport.columns.salesperson` | Nhân viên tư vấn | Tư vấn viên | Glossary §1 salesperson: "Tư vấn viên" everywhere (25 uses); avoid "Nhân viên tư vấn". |
| 9 | `courses.syllabus.materialUrl` | Đường dẫn | Liên kết | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 10 | `errors.syllabus.invalid_link` | Đường dẫn phải bắt đầu bằng http:// hoặc https://. | Liên kết phải bắt đầu bằng http:// hoặc https://. | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 11 | `import.check.problems.linkIgnored` | Có đường dẫn trong {field} không bắt đầu bằng http:// hoặc https:// nên sẽ không được lưu. | Có liên kết trong {field} không bắt đầu bằng http:// hoặc https:// nên sẽ không được lưu. | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 12 | 7 keys: `tuitionLedger.filters.branchProblem`, `overdueList.filters.branchProblem`, `earnedOutstanding.filters.branchProblem`, `followUpTasks.filters.branchProblem`, `pauseReturns.filters.branchProblem`, `payCommissionReport.filters.branchProblem`, `cashReport.filters.branchProblem` | Chi nhánh trong đường dẫn không hợp lệ nên đã được bỏ qua. Hãy chọn chi nhánh trong bộ lọc. (example: `tuitionLedger.filters.branchProblem`) | Chi nhánh trong địa chỉ trang không hợp lệ nên đã được bỏ qua. Hãy chọn chi nhánh trong bộ lọc. | Plain wording for the page address (not a link a person clicks). |
| 13 | `errors.students.guardian_shared_other_branch` | Phụ huynh này có con học ở chi nhánh khác. Chỉ chủ trung tâm được sửa thông tin của phụ huynh này. | Phụ huynh này có học viên học ở chi nhánh khác. Chỉ chủ trung tâm được sửa thông tin của phụ huynh này. | Copy guidelines, Forms of address: do not use "con" or "bé" for students. |
| 14 | `recordMerge.introGuardian` | Chọn phụ huynh trùng để gộp vào phụ huynh này. Các con và tài khoản cổng thông tin được chuyển sang phụ huynh giữ lại. | Chọn phụ huynh trùng để gộp vào phụ huynh này. Các học viên và tài khoản cổng thông tin được chuyển sang phụ huynh giữ lại. | Same rule: "học viên", not "con". |
| 15 | `recordMerge.pick.siblingsHeading` | Phụ huynh của cùng các con | Phụ huynh của cùng các học viên | Same rule. |
| 16 | `recordMerge.children.title` | Các con | Học viên | Same rule. |
| 17 | `recordMerge.conflicts.guardian.both_portal_accounts` | Cả hai phụ huynh đều có tài khoản cổng thông tin: các con của tài khoản được gộp sẽ chuyển sang tài khoản giữ lại. | Cả hai phụ huynh đều có tài khoản cổng thông tin: học viên của tài khoản được gộp sẽ chuyển sang tài khoản giữ lại. | Same rule. |

### B Student care and portal (11 strings)

| # | i18n key | BEFORE | AFTER | Reason |
|---|---|---|---|---|
| 1 | `messageLog.error.send_failed` | Kênh gửi báo lỗi | Kênh gửi trả về lỗi | "Kênh gửi báo lỗi" can be read as "the channel reports an error" or "the channel is to report"; say what happened. |
| 2 | `messageLog.error.channel_not_configured` | Chưa cấu hình kênh gửi tin | Chưa cài đặt kênh gửi tin. Vui lòng liên hệ bộ phận hỗ trợ. | Glossary §10 settings: "cài đặt", not "cấu hình"; platformSupport = "Bộ phận hỗ trợ"; adds the next step. |
| 3 | `messageLog.error.internal_error` | Lỗi hệ thống khi gửi | Chưa gửi được do sự cố hệ thống | Glossary §10 messageStatus avoids "Lỗi" as a label; say what did not happen. |
| 4 | `lessonReport.materialUrl` | Đường dẫn | Liên kết | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 5 | `lessonReport.exercises.link` | Đường dẫn (không bắt buộc) | Liên kết (không bắt buộc) | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 6 | `portalLessons.detail.openLink` | Mở đường dẫn | Mở liên kết | Glossary §10: a web address a person opens is a "liên kết" (same word as the link in messages); "đường dẫn" is technical. |
| 7 | 3 keys: `portalHome.noRoom`, `timetable.entry.noRoom`, `placementTests.section.noRoom` | Chưa có phòng (example: `portalHome.noRoom`) | Chưa xếp phòng | "Chưa có phòng" reads as "there is no room in the center"; the session simply has no room assigned yet. Verb "xếp" is already used for scheduling (Xếp lớp, Xếp lịch). |
| 8 | `portalSignIn.notices.consent_withdrawn` | Bạn đã rút lại đồng ý dùng cổng thông tin. Nếu muốn đồng ý lại, vui lòng liên hệ trung tâm. | Đồng ý dùng cổng thông tin đã được rút lại. Nếu muốn đồng ý lại, vui lòng liên hệ trung tâm. | Copy guidelines, Forms of address: the sign-in page does not know who is signing in, and the sentence next to it (consent_declined) says "Phụ huynh". A parent reading "Bạn" is addressed as a student. Neutral sentence. |
| 9 | `portalConsent.intro` | Trước khi xem thông tin học tập, Phụ huynh vui lòng cho trung tâm biết Phụ huynh có đồng ý với từng nội dung dưới đây cho mỗi học viên. | Trước khi xem thông tin học tập, Phụ huynh vui lòng cho trung tâm biết lựa chọn của mình với từng nội dung dưới đây, cho mỗi học viên. | The old sentence repeats "Phụ huynh" twice and is long for a 375 px screen. |

### C Schedule and teachers (9 strings)

| # | i18n key | BEFORE | AFTER | Reason |
|---|---|---|---|---|
| 1 | `errors.rooms.name_taken` | Chi nhánh đã có phòng học với tên này. | Chi nhánh đã có phòng học với tên này. Vui lòng chọn tên khác. | Adds the fix. |
| 2 | 6 keys: `errors.pay_rate.immutable`, `errors.pay_rate.unknown_level`, `payRates.intro`, `payRates.scope.level`, `payRates.form.scopeLevel`, `payRates.form.level` | Giáo viên, chi nhánh, khóa học và cấp độ của đơn giá đã lưu không đổi được. Vui lòng thêm đơn giá mới. (example: `errors.pay_rate.immutable`) | Giáo viên, chi nhánh, khóa học và trình độ của đơn giá đã lưu không đổi được. Vui lòng thêm đơn giá mới. | Glossary §3 level: "Trình độ"; avoid "Cấp độ". |
| 3 | `availability.noProfile.body` | Tài khoản của bạn chưa được gắn với hồ sơ giáo viên. Vui lòng liên hệ quản lý trung tâm. | Tài khoản của bạn chưa được gắn với hồ sơ giáo viên. Vui lòng liên hệ quản lý chi nhánh. | Same screen family (leave, timetable) already says "quản lý chi nhánh"; the center has no "quản lý trung tâm" role (glossary §1). |
| 4 | 1 keys: `classes.roster.move.noRoom` | chưa có phòng (example: `classes.roster.move.noRoom`) | chưa xếp phòng | Same as above. |

### D Growth and owner (13 strings)

| # | i18n key | BEFORE | AFTER | Reason |
|---|---|---|---|---|
| 1 | 5 keys: `ownerOverview.money.kpi.earned`, `ownerOverview.money.panels.trend.subtitle`, `ownerOverview.money.panels.trend.caption`, `ownerOverview.money.panels.trend.help`, `ownerOverview.students.help.tiles.5.text` | Doanh thu ghi nhận (example: `ownerOverview.money.kpi.earned`) | Doanh thu đã ghi nhận | Glossary §7 / Q9: the term is "Doanh thu đã ghi nhận" (19 other strings use it). |
| 2 | 5 keys: `ownerApprovals.a.approveRefund`, `ownerApprovals.sheetRefund.intro`, `ownerApprovals.sheetRefund.submit`, `ownerApprovals.a.selfApproval`, `designSystem.dashboard.title` | Duyệt hoàn tiền (example: `ownerApprovals.a.approveRefund`) | Duyệt hoàn học phí | Glossary §7 refund: "Hoàn học phí"; avoid "Hoàn tiền". |
| 3 | `ownerOverview.teaching.panels.rates.attendanceRate.help` | …Vắng không phép” đều tính là không đi học. Học viên học thử không tính, học … | …Vắng không phép” đều tính là không có mặt. Học viên học thử không tính, học … | Glossary §5: attendance status words; avoid "Đi học". |
| 4 | `promotions.form.kindHints.sibling` | Tự áp dụng cho học viên có anh/chị/em đang học (kể cả ở chi nhánh khác). Con đầu vẫn đóng học phí đầy đủ. | Tự áp dụng cho học viên có anh/chị/em đang học (kể cả ở chi nhánh khác). Học viên đầu tiên của gia đình vẫn đóng học phí đầy đủ. | Same rule ("Con đầu"). Wording only; the rule itself is unchanged. |
| 5 | `ownerOverview.teaching.help.tiles.8.text` | … kết trong tin nhắn). Tài khoản có con học ở hai chi nhánh tính ở cả hai… | … kết trong tin nhắn). Tài khoản có học viên học ở hai chi nhánh tính ở cả hai… | Same rule. |

## 4. Non-copy findings (issue drafts, not created yet)

These come from reading the code, not from screenshots. Each needs a quick check on screen at 375 px and 768 px before the issue is filed (I will do that in the next pass on the preview build). Nothing here is fixed in this branch.

### 4.1 Cross-cutting (owner: platform-engineer or fullstack-builder; ux-content reviews)

**Draft issue: "Shared UI: form control borders, touch targets on tablet, strings outside i18n"**

- **Form control border contrast.** `--input` is `#94a3b8` on white (`src/app/globals.css`), which is 2.56:1. Input, select and outline-button borders need 3:1 (WCAG 1.4.11). Proposed: `#64748b` (4.76:1) or at least `#7b8aa0` (3.5:1). Other text tokens pass (muted text 6.9:1 on `#f1f5f9`, primary 6.7:1, warning 5.0:1). The tenant theme already checks contrast for brand colors, not for this token.
- **Tablet touch targets.** `Button` default is 40 px (`h-10`) and `sm` is 36 px (`h-9`); only the phone size is 44 px (`h-touch`). Staff screens are used on a tablet (768 px), where 44 px is still the target. Proposed: make default and `sm` at least 44 px when `@media (pointer: coarse)`, in `src/components/ui/button.tsx`.
- **Notification list quick links** (`src/components/notifications/notification-list.tsx`, six `size="sm"` links, 36 px) are used on the teacher phone (`/teacher/notifications`) and the staff bell page. Use `h-touch` below `md`.
- **Vietnamese text outside the i18n files.** `src/lib/messaging/queue/values.ts` (phrases such as "đã dời từ 18:00 ngày 10/12", "còn lại 3 buổi" that fill parent messages) and `src/lib/format/words.ts` (amounts in words). The templates in `catalog.ts` are intentionally generated into `docs/content/messages/`. These two are not covered by the "no string outside the i18n files" rule as written. Needs an architect decision: move them into `messages/vi.json`, or write the exception into CLAUDE.md.
- **Long explanatory paragraphs.** 16 strings are longer than 240 characters (largest: `ownerOverview.compare.chart.help`, 463; `earnedOutstanding.intro`, 400; `studentReport.intro`, 363). `docs/design/report-dashboards.md` (section 11) wants explanations in the panel help ("Giải thích"), not in a paragraph above the report. See slices A and D.

### 4.2 Slice A, records and money

**Draft issue: "Slice A screens: shorter report intros and error texts (follow-up to #188)"**

- No phone-first screens in this slice; the tablet button size above applies.
- Report intros that are a paragraph, to move into the panel help: `earnedOutstanding.intro` (400 characters), `studentReport.intro` (363), `cashReport.intro` (278), `pauseReturns.intro` (259), `earnedOutstanding.overdue.intro` (231). Check against the section 11 done list of `report-dashboards.md`.
- `transfers.form.previewNew` / `previewOld` (about 250 characters of nested ICU `select`): hard to read in the dialog at 768 px; split into one line per state.
- Delete buttons in tables are a bare "Xóa" (`rooms.delete`, `holidays.delete`, `students.absences.delete`, `payroll.periods.delete`); their accessible name already names the row, but a sighted user sees only "Xóa" next to several rows. Acceptable on desktop; on a phone card show "Xóa phòng học" style labels (copy guideline: name the object when destructive).

### 4.3 Slice B, student care and portal

**Draft issue: "Teacher and portal phone screens: touch targets and legibility (follow-up to #188)"**

- **Touch targets under 44 px (phone):** `Báo vắng từ ngày mai` button in `src/app/portal/(app)/absence/absence-form.tsx` (default size, 40 px); the "Rút lại đồng ý" and "Giữ nguyên" dialog buttons in `src/app/portal/(app)/settings/consent/consent-settings.tsx` (40 px). Use `size="lg"` like the rest of the portal.
- **Attendance status buttons** (`src/components/attendance/attendance-sheet.tsx`): four equal columns at 375 px, 12 px text, so "Vắng không phép" and "Vắng có phép" wrap into 2 or 3 lines in about 80 px. Check on screen; if cramped, use a two-by-two grid below `md` (still 44 px high).
- **12 px text (`text-xs`) in 21 places** across portal, attendance and lesson-report screens; parents read these on small phones, some in Zalo's browser. Check legibility; use 14 px for anything that carries meaning (dates, status, amounts).
- Portal pages still to test in Zalo's in-app browser and on a slow connection (planned for week 5, see the ux-content brief); not part of this review.

### 4.4 Slice C, schedule and teachers

**Draft issue: "Teacher leave form and availability: one column on phone (follow-up to #188)"**

- **Not one column:** the part-day leave form puts "Từ giờ" and "Đến giờ" side by side in a two-column grid at 375 px (`src/components/leave/leave-form.tsx`, around line 147). Teacher screens are one column on a phone; stack them below `sm` (the time inputs are 44 px high but each is about 160 px wide).
- Check `src/components/availability/availability-editor.tsx` at 375 px: rows use `min-w-28` flex items that may wrap unevenly; day buttons already have `min-h-touch`.
- Teacher menu label "Thời khóa biểu" is correct per the glossary (teacher's own view); no change.

### 4.5 Slice D, growth and owner

**Draft issue: "Owner dashboards: move long help texts into panel help (follow-up to #188)"**

- 10 help strings under `ownerOverview.*.help` are longer than 240 characters (for example `ownerOverview.compare.chart.help`, 463; `ownerOverview.students.help.tiles.3.text`, 339; `ownerOverview.teaching.panels.rates.fillRate.help`, 335). They are already in help popovers, but several describe the same rule twice; shorten to what a reader needs (what is counted, what is not).
- `payCommissionReport.intro` (330) and `salesDashboard.trend.help` (225): same, per `report-dashboards.md`.
- `notifications.emptyBody` is one long sentence (153 characters) listing six kinds of notification; shorten to "Thông báo về đơn xin nghỉ, học phí quá hạn và cảnh báo sẽ hiện ở đây."
- Owner pages are desktop-first; the contrast and tablet items in 4.1 apply.

## 5. What happens next

1. Owner opens the before and after previews (section 1), reads section 3, and ticks or strikes rows; answers 2.1.
2. Phase 2 (after approval): apply the approved rows to `messages/vi.json`, update the glossary and copy guidelines for the accepted style decisions, update the ~29 tests, remove the three demo-only files, refresh any screenshot in `docs/design/screens/` that shows changed text, and run the checks (`pnpm test`, e2e for touched screens).
3. File the issues in section 4 after a screenshot check at 375, 768 and 1280 px.
