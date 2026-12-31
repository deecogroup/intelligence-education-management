# Glossary and formatting rules

Owner: `ux-content`. Every user-facing string uses the term listed here for its concept, and only that term. If a concept is missing, add it here in the same PR that first needs it.

- **Code key** is the English name used in code, types and i18n keys (`camelCase`). Enum values stored in the database are the same words in `snake_case` (e.g. `make_up`); the `architect` decides final column and enum names.
- **Vietnamese** is the term shown on screen. Use it exactly, in sentence case (capitalise only the first word and proper names).
- **Avoid** lists words people will be tempted to use for the same concept. Do not use them in the UI.
- ⚠️ marks a term that needs the pilot center's confirmation. Build with the listed term; the open questions are collected at the end.

## 1. Center, branches and people

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `tenant` | Trung tâm | Công ty, khách hàng | One center = one tenant. Never show "tenant" to users. |
| `branch` | Chi nhánh | Cơ sở | Settled: always "Chi nhánh" in the app, seed data and messages (#553). Import files may carry a "Cơ sở" column header; the import maps it. |
| `allBranches` | Tất cả chi nhánh | Toàn hệ thống | Branch switcher option. |
| `homeBranch` | Chi nhánh chính | | For teachers. |
| `room` | Phòng học | Phòng | "Phòng" alone is fine in tight table columns. |
| `user` | Người dùng | Tài khoản | A staff login. "Người dùng" in the staff list and settings. "Tài khoản" is allowed where a person refers to their own login or portal account ("Tài khoản của bạn", "tài khoản cổng thông tin"). |
| `staff` | Nhân viên | | |
| `role` | Vai trò | Quyền, chức vụ | "Quyền" is reserved for `permission`. |
| `permission` | Quyền | | |
| `owner` | Chủ trung tâm ⚠️ | Admin, giám đốc | Q2. |
| `branchManager` | Quản lý chi nhánh | Trưởng cơ sở | |
| `accountant` | Kế toán | | |
| `hr` | Nhân sự | HR | |
| `sales` (role) / `salesperson` | Tư vấn viên ⚠️ | Sale, nhân viên kinh doanh | Includes front desk. Q3 open: used everywhere in the UI (ledger, overdue list, exports) until the pilot center answers. |
| `teacher` | Giáo viên | GV, thầy/cô | Never abbreviate to "GV" in the UI. |
| `substituteTeacher` | Giáo viên dạy thay | GV thay | |
| `student` | Học viên | Học sinh, HS, bé | "Học sinh" means a school pupil; many students are adults. |
| `parent` | Phụ huynh | PH, ba mẹ | |
| `family` | Gia đình | Hộ | |
| `sibling` | Anh chị em | | |
| `platformSupport` | Bộ phận hỗ trợ | Admin hệ thống | Platform staff, shown in the audit log. |

## 2. Leads and sales

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `lead` | Học viên tiềm năng ⚠️ | Lead, data, khách hàng tiềm năng | Q4. Short form in tables: "Tiềm năng". |
| `leadSource` | Nguồn | Kênh | |
| `leadStage` | Giai đoạn | Trạng thái | See the value table below. |
| `lostReason` | Lý do không ghi danh | | Reason list is a tenant setting. |
| `assignee` | Người phụ trách | | |
| `roundRobin` (assignment mode) | Tự động chia lượt | Round-robin, lần lượt | New leads go to the branch's sales staff in turn. Opposite: Thủ công (manager picks). |
| `assigneeInactive` | Đã nghỉ việc | Đã nghỉ (reads as a student who stopped) | Badge on a lead whose salesperson left; always text, never colour alone. |
| `pipeline` | Quy trình tư vấn | Phễu, pipeline | |
| `referral` | Giới thiệu | | |
| `referrer` | Người giới thiệu | | The referring parent. |
| `target` | Chỉ tiêu | KPI, mục tiêu | |
| `salesFigures` | Doanh số | | |
| `salesTarget` | Chỉ tiêu bán hàng | KPI, mục tiêu, target | Screen name (issue #150); for one person: "Chỉ tiêu của tôi". Set per month, per salesperson and per branch. |
| `revenueTarget` | Chỉ tiêu doanh số | Chỉ tiêu doanh thu | Amount in full VND with ₫. "Doanh số" is the commission base (same figure as "Số tiền tính hoa hồng" on the commission statement), not "doanh thu". |
| `enrolmentTarget` | Chỉ tiêu ghi danh | Chỉ tiêu học viên mới | Count, shown as "10 ghi danh". |
| `salesToDate` | Doanh số hiện tại | Doanh số đến nay | Commission-base amount so far in the month. |
| `targetProgress` | Tiến độ | Đạt được | Percent of the revenue target reached; "—" when no target. |
| `branchTarget` | Chỉ tiêu chi nhánh | | Set by the owner. Without one the screen shows "Tổng nhân viên" (sum of the people's targets); button "Dùng tổng nhân viên" removes the branch's own target. |
| `clearTarget` | Xóa chỉ tiêu | Hủy chỉ tiêu | A target is a setting, not a record with history, so "Xóa" is right here (unlike payments). |
| `commission` | Hoa hồng | | |
| `commissionRule` | Cách tính hoa hồng | Công thức | |
| `commissionStatement` | Bảng hoa hồng | | Monthly, per salesperson. |
| `statementDraft` / `statementApproved` | Bản nháp / Đã duyệt | Chưa duyệt, Chốt | Status of a commission statement. A draft is shown with the words "Bản nháp" on screen and on the PDF; an approved statement is locked. Verb: Duyệt (see `approval`); "Tạo bảng" builds a month, "Tạo lại bảng" rebuilds a draft, "Hủy bản nháp" discards it. |
| `tier` | Bậc | | Commission tiers. A set of tiers that start in the same month is a "bảng bậc" (never "bộ bậc"). |
| `leaderboard` | Bảng xếp hạng | | |
| `conversionRate` | Tỷ lệ chuyển đổi | | |
| `creditedTo` | Tư vấn viên ghi nhận | | Who gets credit for an enrolment. |
| `salesDashboard` | Tổng quan bán hàng | Dashboard bán hàng | Screen name (issue #164); for one person: "Tổng quan bán hàng của tôi". Sales see only their own amounts; the leaderboard shows rank and name, never another person's amount. |
| `rank` | Hạng | Vị trí, top | "Hạng 2", on one line. |
| `enrolmentTargetCounts` | Ghi danh tính vào chỉ tiêu | | Setting `sales.enrolment_target_counts`: "Ghi danh mới và gia hạn" or "Chỉ ghi danh mới". An enrolment counts in the month of its first payment. |

**Lead source** (`leadSource`, `leads.sources.*`). The list is a tenant setting; these are the default system labels.

| Value | Vietnamese | Notes |
|---|---|---|
| `walk_in` | Đến trực tiếp | |
| `phone` | Điện thoại | |
| `facebook` | Facebook | Brand name, unchanged. |
| `zalo` | Zalo | Brand name, unchanged. |
| `website` | Website | |
| `referral` | Giới thiệu | Same word as `referral` above. |
| `other` | Khác | |

**Lost reason** (`lostReason`, `leads.lostReasons.*`). Shown under the field "Lý do không ghi danh"; the list is a tenant setting and a reason is required when a lead moves to "Không ghi danh".

| Value | Vietnamese | Notes |
|---|---|---|
| `price` | Học phí | |
| `schedule` | Lịch học | |
| `location` | Địa điểm | |
| `competitor` | Chọn trung tâm khác | |
| `no_response` | Không liên lạc được | |
| `not_ready` | Chưa sẵn sàng | |
| `other` | Lý do khác | |

**Lead stage** (`leadStage`, defaults #6). The stage list is a tenant setting; these are the default system values and labels. It is a separate enum from `studentStatus`.

| Value | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `enquiry` | Mới liên hệ | | |
| `placement_test` | Kiểm tra đầu vào | Test đầu vào | Also the assessment type. |
| `trial` | Học thử | | Also the roster tag. |
| `trial_done` | Đã học thử | | |
| `enrolled` | Đã ghi danh | | |
| `lost` | Không ghi danh | Mất, fail, không đăng ký | |

## 3. Courses, enrolments and student status

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `course` | Khóa học | Khoá học, chương trình | Short form: "Khóa". |
| `level` | Trình độ | Cấp độ, level | |
| `nextLevel` | Lên trình độ | Lên lớp | |
| `nextLevelProposal` | Đề xuất lớp kế tiếp | Đề xuất lên lớp | The proposal of the next class for students near the end of a course (#146): button "Xác nhận đề xuất", class list filter "Cần đề xuất lớp kế tiếp", tab "Lên trình độ". |
| `syllabus` | Chương trình học | Giáo trình, syllabus | "Giáo trình" means the textbook. |
| `syllabusLesson` | Bài học | Bài | Planned lesson in the syllabus. Also the first tab (lesson reports and homework) on the portal learning pages; the menu entry that holds the tabs is `learningMenu`. |
| `learningMenu` | Học tập | Bài học | Portal bottom-navigation entry and tab-bar label for the area with three tabs: Bài học, Chương trình học, Kết quả (#377). Not "Bài học", which is one planned lesson. |
| `progress` | Tiến độ | | "Đã học / Bài tiếp theo". |
| `learningGoal` | Mục tiêu học | | |
| `schoolGrade` | Lớp ở trường | Lớp | The class a student attends at school ("Lớp 5"), never "Lớp" alone, which means a class at the center. |
| `primaryContact` | Liên hệ chính | | The parent the center contacts first. |
| `messageRecipient` | Người nhận tin nhắn | | Parent, student or both. |
| `enrolment` | Ghi danh ⚠️ | Đăng ký, đăng ký học | Noun and verb. Q5. |
| `registrationForm` | Phiếu ghi danh | Phiếu đăng ký | A4 print page of an enrolment (issue #88). Uses the glossary term for enrolment (Q5 still open): if the pilot center says "đăng ký", change `enrolment` and this row together. Placeholder policy text is marked "Nội dung mẫu" on screen only. Center policy field: "Quy định in trên phiếu ghi danh". |
| `contract` | Hợp đồng | | |
| `soldBySessions` | Theo buổi | | Course pricing basis. |
| `soldByMonths` | Theo tháng | | |
| `sessionsLeft` | Số buổi còn lại | | |
| `courseEndDate` | Ngày kết thúc khóa | | |
| `courseActive` | Đang mở | | Course status: open for new enrolments and classes. |
| `courseRetired` | Ngừng mở | Đã xóa, ngưng | Course status: kept for history, hidden from new enrolments and classes. |
| `renewal` | Gia hạn ⚠️ | Tái tục, tái đăng ký | Q6. |
| `renewalRule` | Quy tắc gia hạn | | Per course and branch: when an enrolment becomes due for renewal (issue #127). |
| `renewalContact` | Ghi nhận liên hệ | Ghi liên hệ, Ghi lại liên hệ | Action that records a call or message to the family about a renewal. Same "Ghi nhận" verb as payments. |
| `renewalLostReason` | Lý do không gia hạn | | Required when a renewal is marked "Không gia hạn". Uses the leaving reasons list above (Học xong, Chuyển nơi ở, Không hài lòng, Học phí, Lịch học không phù hợp, Khác); "Khác" needs a note. Tenant setting. |
| `renewalLinkEnrolment` | Chọn ghi danh mới | Gắn ghi danh | Pick the student's new enrolment, which marks the renewal as renewed. |
| `renewalStatus` | Đang theo dõi / Đến hạn gia hạn / Đã nhắc / Đã gia hạn / Không gia hạn / Đã đóng | | Renewal list statuses. "Đang theo dõi" is the filter for all open ones (due and reminded). "Đã đóng" = the enrolment was cancelled or transferred. Reminders are shown as the follow-up task ("Việc cần làm"), never "Việc nhắc". |
| `pause` | Bảo lưu | Tạm dừng, tạm nghỉ | |
| `pausePeriod` | Đợt bảo lưu | Kỳ bảo lưu, lần bảo lưu | One date range of a pause on an enrolment (issue #123). Phases: Sắp bắt đầu, Đang bảo lưu, Đã kết thúc, Đã hủy. |
| `plannedEnd` | Ngày kết thúc dự kiến | | End date of a course sold by months after pauses move it (issue #123). |
| `pauseReturn` | Quay lại lớp | Học lại | Student goes back to the class when the pause ends; the staff list is "Sắp hết bảo lưu" (issue #123). |
| `courseTransfer` | Chuyển khóa học | | |
| `classTransfer` | Chuyển lớp | | |
| `branchTransfer` | Chuyển chi nhánh | | |
| `carriedAmount` | Số tiền mang sang | Tiền chuyển, tiền kết chuyển | Money already paid on the old enrolment that moves to the new one in a course or branch transfer (issue #122). Never "hoàn" (that is a refund). |
| `carriedAmountIn` / `carriedAmountOut` | Nhận số tiền mang sang / Mang số tiền sang ghi danh khác | Số tiền mang sang (nhận), (chuyển đi) | Payment-history labels in the portal for the two sides of a transfer (issue #132). No brackets; the verb says the direction. Never "hoàn". |
| `releasedFee` | Học phí không còn phải đóng | | Part of the old enrolment's price for sessions not yet attended, no longer due after a transfer or refund (issues #121, #122). Same label in both dialogs. |
| `refund` | Hoàn học phí | Hoàn tiền, trả lại tiền | |
| `refundAmount` | Số tiền hoàn | Số tiền trả lại | Money paid back in a refund. |
| `refundMethod` | Hình thức hoàn học phí | Hình thức hoàn tiền | |
| `refundPaidOn` | Ngày hoàn học phí | Ngày hoàn tiền | Date the money went back. |
| `customField` | Thông tin thêm của học viên | Trường tùy chỉnh | Menu entry and page title of the center's own student fields (#172). "Trường" alone also means school, so the name says "thông tin" and never "trường". Short form in lists and import: "Thông tin thêm". A single item is still "trường" in running text ("Gỡ trường"). |
| `customFieldRemove` | Gỡ trường | Xóa trường, Ngừng dùng | Owner removes one of the center's own student fields (#172). Values stay on the students, hidden everywhere. Never "xóa". Error texts say "gỡ một trường". Needs the ux-content check. |
| `customFieldRestore` | Dùng lại trường | Khôi phục, Hoàn tác | Puts a removed field back with its values (#172). Needs the ux-content check. |
| `customFieldVisibleTeachers` / `customFieldVisibleHr` | Giáo viên xem được / Nhân sự xem được | Hiện cho giáo viên | The two switches per field (#172, both off by default). Needs the ux-content check. |
| `consent` | Xác nhận đồng ý | Chấp thuận | Parental consent. |
| `consentNotRecorded` | Chưa có xác nhận đồng ý | | |
| `consentWithdraw` | Rút lại đồng ý | Hủy đồng ý, Thu hồi, Từ chối (after the first answer) | Taking back a consent that was given (issue #175). Button and decision label. Never "xóa" (the record stays). |
| `consentGrantAgain` | Đồng ý lại | Cấp lại, Kích hoạt lại | Giving a consent again after it was withdrawn. |
| `consentNotDecided` | Chưa quyết định | Chưa có quyết định | Chip when a scope has no decision yet (portal settings). The messages scope then offers `Đồng ý` / `Không đồng ý` (never `Đồng ý lại`, which is only after a withdrawal). |
| `consentWithdrawn` / `consentGranted` | Đã rút lại / Đã đồng ý | | Decision chips, portal and staff. |
| `consentScope` | Nội dung (đồng ý) | | The three scopes: Nhận tin nhắn, Cổng thông tin, Sử dụng dữ liệu. Only the first two can be changed in the portal; "Sử dụng dữ liệu" is read-only there ("Muốn thay đổi nội dung này, vui lòng liên hệ trung tâm."). |
| `consentSettings` | Cài đặt đồng ý | | Portal entry under "Thêm" (issue #175). |
| `consentNote` | Ghi chú | Lý do, Nội dung ghi chú | Staff note, required when staff record a withdrawal (field error: "Vui lòng nhập ghi chú: lý do rút lại đồng ý hoặc đồng ý lại."). |
| `consentDecidedBy` | Người quyết định | | Staff profile column: Phụ huynh / Học viên / Nhân viên. The portal never shows who decided. |
| `merge` | Gộp hồ sơ | Hợp nhất | |
| `duplicate` | Hồ sơ trùng | | |
| `profile` | Hồ sơ | | Student or teacher record. |

**Student status** (`studentStatus`), per `00-overview.md`. Pause belongs to an enrolment, not to the student.

| Value | Vietnamese |
|---|---|
| `lead` | Tiềm năng |
| `enrolled` | Đang học |
| `left` | Đã nghỉ |

**Enrolment status** (`enrolmentStatus`)

| Value | Vietnamese |
|---|---|
| `active` | Đang học |
| `paused` | Bảo lưu |
| `completed` | Đã hoàn thành |
| `transferred` | Đã chuyển |
| `refunded` | Đã hoàn học phí |
| `finished` | Đã hoàn thành |
| `cancelled` | Đã hủy |

**Leaving reason** (`leavingReason`). Default list; the reasons are a tenant setting.

| Value | Vietnamese |
|---|---|
| `finished` | Học xong |
| `moved` | Chuyển nơi ở |
| `unhappy` | Không hài lòng |
| `price` | Học phí |
| `schedule` | Lịch học không phù hợp |
| `other` | Khác |

**Students report** (`studentReport`, issue #169, Reports > Học viên theo tháng)

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `studentReport` | Học viên theo tháng | | Report title and menu entry. |
| `newEnrolments` | Ghi danh mới | Đăng ký mới | An enrolment that is neither a renewal nor a re-enrolment of a returning student. Follows `enrolment` = Ghi danh (Q5). |
| `renewals` | Gia hạn | Tái tục | Enrolments that renewed a renewal task (#127). |
| `returningStudents` | Quay lại học | Ghi danh lại (reads like a renewal), Học lại | A further enrolment of a student who already has an earlier one and is not a renewal. |
| `leavers` | Ngừng học | Nghỉ học, Bỏ học | Students whose status became "Đã nghỉ" in the month; counted once per student, branch and month. The owner's wording (#157). The status badge stays "Đã nghỉ"; "nghỉ" alone stays for a day off or absence. |
| `activeStudentsOverview` | Học viên đang học | Học viên hoạt động | The owner's wording (#157), applied to all NEW strings of the owner overview (tile, help, table, lists): active students of the month, paused students included. Replaces "hoạt động" in sentences too ("được tính là đang học"). Not the same as `activeStudent` (Học viên hoạt động trong tháng, billing usage, #182); existing strings are not renamed. |
| `leavingReasonNone` | Chưa ghi lý do | Không rõ lý do | Leavers with no leaving reason recorded. |
| `studentReportSheets` | Tổng hợp / Ghi danh / Ngừng học | Đăng ký | Excel sheet names of the students report; the middle one follows `enrolment` (Q5). |

## 4. Classes, sessions and rooms

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `class` | Lớp học | | Short form: "Lớp". `class` is a reserved word: fine as an i18n key; identifiers use `classId` / `ClassGroup`, table `classes`. |
| `session` | Buổi học | Tiết, ca | Short form: "Buổi". One meeting of a class. |
| `weeklyPattern` | Lịch học hằng tuần | Lịch cố định | |
| `classCode` | Mã lớp | | Unique within a branch, shown exactly as entered (#37). |
| `classTitle` | Tên lớp | | The class's name field (`className` is the message variable). |
| `classStartDate` | Ngày khai giảng | Ngày bắt đầu lớp | First day of a class (#37). |
| `classPlannedEnd` | Ngày kết thúc dự kiến | | Set when sessions are generated (#38); empty until then. |
| `weeklySlot` | Khung giờ học | Ca học, tiết | One weekday and time range of the weekly pattern ("Thêm khung giờ", "Khung giờ 1"). |
| `schedule` | Lịch học | | |
| `timetable` | Thời khóa biểu | TKB | Teacher's or student's own view. |
| `teacherTimetable` | Lịch dạy | | Owner's or branch manager's view of one teacher's timetable. |
| `today` | Hôm nay | | Teacher home tab. |
| `roster` | Danh sách lớp | Sĩ số | Students in a class or session. |
| `classSize` | Sĩ số | | A number. |
| `capacity` | Sĩ số tối đa | | |
| `minimumToOpen` | Sĩ số tối thiểu để mở lớp | | |
| `roomCapacity` | Sức chứa phòng | | |
| `joinedOn` | Ngày vào lớp | | First day on the roster (#39). |
| `leftOn` | Ngày rời lớp | | Last day on the roster, inclusive (#39). |
| `removeFromClass` | Cho rời lớp | Xóa khỏi lớp | Sets the left date; attendance is kept (#39). |
| `capacityOverrideReason` | Lý do xếp vượt sĩ số | | Owner or branch manager going past the class maximum (#39). |
| `attendanceCorrectionReason` | Lý do sửa điểm danh | | Owner or branch manager changing a saved mark after the teacher's window (#41). Reasons: Nhập nhầm, Báo muộn, Theo yêu cầu của gia đình, Quản lý quyết định, Lý do khác. |
| `pastMembers` | Đã rời lớp | | Students whose left date has passed (#39). |
| `waitingList` | Danh sách chờ | | |
| `waitingWithdraw` | Rút khỏi danh sách chờ | Xóa khỏi danh sách | Button on a waiting list entry (also its dialog button) and the action in the log; available whatever the class status (#395 item 4). The entry stays and shows under "Đã xếp lớp hoặc đã rút". |
| `roomBooking` | Đặt phòng | | A room used outside a class (#107). The button and the dialog title are "Đặt phòng"; one booking is a "lượt đặt phòng". Cancelled with "Hủy đặt phòng"; the booking stays in the history. |
| `roomCalendar` | Lịch phòng học | Lịch phòng | Rooms by days for one branch and week, with classes and bookings (#107). |
| `weeklyCalendar` | Lịch tuần | Thời khóa biểu | Staff week of one branch by Phòng học, Giáo viên or Lớp học (#140); the menu item stays "Lịch học". A teacher's time at another branch shows only as "Bận" (`busy`, defaults row 35). |
| `headCount` | Số người | Sĩ số (that is a class's size) | How many people a booking is for; never above `roomCapacity` ("Sức chứa phòng"). |
| `bookingEndDate` | Ngày kết thúc (with "Ngày bắt đầu" for the start) | | Shown only when a booking ends on another day than it starts (#515); the end date moves with the start date. Not the course "Ngày kết thúc khóa". |
| `bookingMove` | Sửa hoặc dời | Đổi lịch | Changes a booking's room, time or details (#107). |
| `holiday` | Ngày nghỉ | Ngày lễ | Covers public holidays and closures. |
| `holidayCalendar` | Lịch nghỉ | | |
| `holidayScope` | Áp dụng cho: Toàn trung tâm / (tên chi nhánh) | | A closure for the whole center or one branch (#35). |
| `publicHoliday` | Ngày lễ | | Suggested public holidays ("Thêm ngày lễ"); a closure in general is `holiday` (Ngày nghỉ). |
| `clash` | Trùng lịch | Xung đột | |
| `travelBuffer` | Thời gian di chuyển | | |
| `clashOverride` | Vẫn lưu lớp | Bỏ qua cảnh báo | Saving a class despite a teacher or student clash; owner and branch manager only, with a reason (#100). Label of the reason picker: "Lý do vẫn lưu lớp". When a student is added to a class the same panel says "xếp lớp" instead of "lưu lớp": "Lý do vẫn xếp lớp"; a tư vấn viên is told "Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp lớp này." (#604, defaults row 419). |
| `clashBusy` | Giáo viên bận | | What a teacher's time at another branch (or on leave) is called: never the class, branch or reason (#100, defaults row 35). |
| `scheduleChange` | Thay đổi lịch học | | |
| `moveSession` | Dời buổi học | Đổi lịch | |
| `cancelSession` | Hủy buổi học | | |
| `addSession` | Thêm buổi học | | One-off extra session outside the weekly pattern (#101). |
| `replacementSession` | Buổi học thêm vào cuối lịch | Buổi học bù | The session added after the class's last one when a session is cancelled (#101). Not "học bù": that is the make-up credit (#125). |
| `sessionGuest` | Học viên đặt chỗ một ngày | Khách | A student in a session for one day only: a booked make-up ("Học bù") or a trial ("Học thử") (#399). When the session moves to another day or is cancelled their booking is undone: "Hủy lịch đặt". |
| `cancelBooking` | Hủy lịch đặt | | The bookings of the one-day guests being undone when their session moves to another day or is cancelled (#399). Button text states the cost: "Dời buổi học và hủy {count} lịch đặt". |
| `notifyFamilies` | Thông báo cho phụ huynh/học viên | Báo phụ huynh | The box on a class save (#399). Class history: `Đã thông báo` / `Chưa thông báo` (staff asked for the message or not; delivery is in the message log). |
| `closureReplan` | Dời buổi học | | After a closure is saved, the sessions on it are cancelled and replaced at the end of the schedule (#102). Button "Dời buổi học"; pending count "{count} buổi cần dời". Undo after deleting a closure: "Đưa buổi học về ngày cũ" (a restore is a choice, never automatic). |
| `sessionFlag` | Cần xử lý | | Badge on a session (and "Cần xử lý: {count}" on the class) that was created or restored but clashes (#102). Cleared with "Đã xử lý" (re-checked first; a teacher or student clash needs a reason from the owner or branch manager). Same words as `reviewQueue`, a different screen. |

**Schedule change reason** (`scheduleChangeReason`, #101): `teacher_unavailable` Giáo viên bận · `room_unavailable` Phòng học không dùng được · `center_closed` Trung tâm nghỉ · `family_request` Phụ huynh đề nghị · `low_attendance` Ít học viên · `other` Lý do khác

**Clash override reason** (`clashOverrideReason`, #100): `teacher_agreed` Giáo viên đồng ý · `family_agreed` Phụ huynh đồng ý · `temporary_arrangement` Sắp xếp tạm thời · `manager_decision` Quyết định của quản lý · `other` Lý do khác

**Room booking purpose** (`roomBookingPurpose`, #107): `placement_test` Kiểm tra đầu vào · `trial` Học thử · `makeup` Học bù · `meeting` Họp · `event` Sự kiện

**Session status** (`sessionStatus`): `scheduled` Đã lên lịch · `moved` Đã dời · `cancelled` Đã hủy · `taught` Đã dạy. The same word is the badge on the parent portal (home and attendance), never "Đổi lịch".

**Class status** (`classStatus`, #37): `planned` Chờ mở lớp · `open` Đã mở lớp · `finished` Đã kết thúc · `cancelled` Đã hủy

**Room status** (`roomStatus`, #35): `active` Hoạt động · `inactive` Ngừng sử dụng. A room used by a class shows "Đang xếp lớp".

**Roster tag** (`rosterTag`): `regular` Chính thức · `make_up` Học bù · `trial` Học thử

**Trial lesson** (#154): book a lead into a real session = **Đặt học thử** (button) / **Đặt lịch học thử** (dialog title) · trial state `booked` Đã đặt lịch · `done` Đã học thử · `missed` Không đến học thử · `session_cancelled` Buổi học đã hủy · cancel = **Hủy lịch học thử**. Avoid "học thử miễn phí" (price is not part of the product) and "buổi thử".

## 5. Attendance, absences and make-up

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `attendance` | Điểm danh | | Noun and verb. |
| `absenceReport` | Báo vắng | Xin phép, đơn nghỉ | A parent reporting an absence in advance. |
| `absentNotice` | Thông báo vắng mặt | | Automatic message when a student is marked absent without a report; "vắng mặt" is allowed in message text. |
| `absenceFollowUp` | Hỏi thêm về báo vắng | | Message type: the question to a parent whose Zalo message about an absence is incomplete (#136). It asks for "học viên", "ngày vắng", "lý do" ("ngày nghỉ" is a center holiday). Reply buttons: the child's full name, "Nghỉ T5 07/01", the reason labels of the form, and "Mở đơn báo vắng". |
| `reviewQueue` | Cần xử lý | Hàng đợi | Fallback queue for unclear reports (#134). Menu item and page: "Báo vắng cần xử lý". |
| `unclearAbsence` | Báo vắng chưa rõ | Báo nghỉ | Flag on a roster: a parent's report still waits for staff. It marks nothing. |
| `reviewRecord` | Ghi nhận | | Button: record the absence from a queue item. |
| `reviewDismiss` | Bỏ qua | Xóa | Button: close a queue item without recording an absence. A conversation item needs "Lý do bỏ qua"; ordinary messages take an optional "Ghi chú". |
| `makeUpCredit` | Lượt học bù | Credit, buổi bù | |
| `makeUpSession` | Buổi học bù | | |
| `makeUpSeparateLesson` | Buổi học bù riêng | Buổi bù riêng lẻ, lớp bù | A make-up lesson that is not a session of a class: a room and a teacher booked for the credit only (#126). Always "buổi học bù riêng", never "lớp bù". Tab name: "Buổi học cùng khóa" (a session of a class of the same course) / "Buổi học bù riêng". |
| `makeUpSchedule` | Xếp lịch học bù | Đặt lịch bù | Button on an unused credit and the dialog title (#126). Submit: "Xếp lịch". |
| `makeUpReschedule` | Đổi lịch | Dời lịch | Button on a scheduled credit and its dialog (#126): the credit goes to another session or lesson. An exception to "Dời" for sessions: here the credit changes place, no session is moved. |
| `makeUpUnschedule` | Hủy lịch | Xóa lịch | Button on a scheduled credit (#126), with the confirmation "Hủy lịch học bù". The credit returns to "Chưa dùng". Same pattern as "Hủy lịch học thử". |
| `makeUpTag` | Học bù | | The chip on a roster or attendance sheet for a student who is there on a make-up credit. |
| `makeUpMark` | Điểm danh học bù | | Teacher sheet of a separate make-up lesson: "Có mặt" / "Vắng". |

**Attendance status** (`attendanceStatus`, defaults #1)

| Value | Vietnamese | Avoid |
|---|---|---|
| `present` | Có mặt | Đi học |
| `absent` | Vắng không phép | Vắng, nghỉ |
| `late` | Đi trễ ⚠️ | Đi muộn (Q7) |
| `excused` | Vắng có phép | Nghỉ có phép |

**Make-up credit status** (`makeUpCreditStatus`): `available` Chưa dùng · `scheduled` Đã xếp lịch · `used` Đã học bù · `expired` Hết hạn · `cancelled` Đã hủy

**Make-up credit kind** (`makeUpCreditKind`): `excused` Vắng có phép · `exception` Ngoại lệ (granted by a manager, with a reason)

**Why no credit** (`makeUpWithheldReason`): `disabled` Trung tâm không cấp lượt học bù cho buổi vắng có phép · `limit_reached` Đã giữ tối đa {max} lượt học bù

## 6. Lesson reports, homework and assessments

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `lessonReport` | Báo cáo buổi học | Nhận xét buổi học | |
| `lessonTopic` | Chủ đề bài học | | |
| `covered` | Nội dung đã học | | Vocabulary, grammar, skills. |
| `vocabulary` / `grammar` / `skills` | Từ vựng / Ngữ pháp / Kỹ năng | | |
| `materials` | Tài liệu | Học liệu | |
| `partlyCovered` | Học chưa hết bài | | Rest carries over. |
| `teacherNote` | Nhận xét của giáo viên | Ghi chú | |
| `ai` | AI | Máy, trí tuệ nhân tạo, bot | The single term for the AI summary helper, in the label parents and students see under a note written with its help: "Tóm tắt có sự hỗ trợ của AI, giáo viên đã duyệt" (#699). |
| `homework` | Bài tập về nhà | BTVN, bài tập (as a separate key) | Short form: "Bài tập". The spec's "exercises" are the same concept. |
| `homeworkDueDate` | Hạn nộp | Deadline | |
| `assessment` | Bài kiểm tra | Test | |
| `midCourseTest` | Kiểm tra giữa khóa | | |
| `endOfCourseTest` | Kiểm tra cuối khóa | | |
| `score` | Điểm | | |
| `scoreScale` | Thang điểm | | Scale a class test is marked on (#173), e.g. "Thang điểm 10", with a maximum (`maxScore`, Điểm tối đa). Decimal comma: 7,5. |
| `classAssessment` | Bài kiểm tra của lớp | | One class test (kind, date, scale) with a score per student (#173). Staff: Lớp học > tab Bài kiểm tra; teachers: button on the session page. |
| `placementTestBooking` | Lịch kiểm tra đầu vào | Đặt lịch test | A lead's placement test in a room at a time (#165). Button "Đặt lịch kiểm tra"; states "Đã đặt lịch", "Đã có kết quả", "Đã hủy"; cancelled with "Hủy lịch kiểm tra". Section title on the lead's profile: "Kiểm tra đầu vào". |
| `placementResult` | Kết quả kiểm tra đầu vào | Kết quả test | Score, scale, level and comment of a placement test (#165). Buttons "Nhập kết quả", "Sửa kết quả", "Xóa kết quả". Teacher page: "Kiểm tra đầu vào của tôi". |
| `suggestedLevel` | Trình độ đề xuất | Level gợi ý | The level of the latest placement result, shown when enrolling with the courses of that level first ("Phù hợp trình độ"); staff may choose any course (#165). |
| `learningResults` | Kết quả học tập | Điểm số | Portal: page title and menu entry for a student's class test scores (#174). |
| `learningResultsTab` | Kết quả | | Short label of the third tab on the portal learning pages (Bài học, Chương trình học, Kết quả). |

## 7. Tuition, payments and finance

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `tuition` | Học phí | Phí, tiền học | |
| `courseFee` | Học phí niêm yết | Giá gốc | Price list amount. |
| `agreedPrice` | Học phí áp dụng | Giá chốt | Stored on the enrolment after promotions and discounts. |
| `amountDue` | Số tiền phải đóng | | |
| `balance` | Còn phải đóng | Còn nợ, dư nợ | |
| `payment` | Khoản thanh toán | Khoản thu | Verb: "Ghi nhận thanh toán". |
| `paymentMethod` | Hình thức thanh toán | | |
| `paymentDate` | Ngày thanh toán | Ngày thu | The day the money was received (issue #84). |
| `paymentNote` | Ghi chú | | Optional note on a payment; required when the payment date is more than `payments.backdate_note_days` days back (issue #84 AC5). |
| `amountPaid` | Số tiền đã đóng | Đã thu | Sum of an enrolment's payments that are not voided (issue #83/#84). |
| `creditBalance` | Đóng dư | Tiền thừa, dư nợ, số dư | A negative balance: paid more than the agreed price (issue #84 AC2). Shown with the positive amount, e.g. "Đóng dư: 500.000 ₫". |
| `cash` / `bankTransfer` / `card` / `other` | Tiền mặt / Chuyển khoản / Thẻ / Khác | | `other` is the fourth method: used for imported payments whose method the file does not give or we do not recognise (issue #87). Not offered when recording a payment at the desk. |
| `receipt` | Phiếu thu | Biên lai, hóa đơn | "Hóa đơn" is the tax invoice. |
| `receiptVoided` | Đã hủy | Đã huỷ, Vô hiệu, Xóa | The mark on the receipt of a voided payment (issue #85 AC4; the issue's "huỷ" follows the glossary spelling "hủy"). The receipt keeps its number. |
| `receiptNumber` | Số phiếu thu | Mã phiếu | Heading "Phiếu thu số PT-2026-000123"; on the paper "Số phiếu thu: PT-2026-000123". |
| `externalReceiptNumber` | Số phiếu thu trong file | Mã phiếu cũ, số biên lai | The receipt number written in an imported file (issue #87), kept for lookup only. Always say "trong file" so it is not confused with our own `receiptNumber` ("Số phiếu thu", PT-…). Shown as "Số phiếu thu trong file: …". |
| `importedFromFile` | Nhập từ file | Import, đã import, nhập tay | Mark (badge) on a payment that came from an import, not from the desk; it has no system receipt (issue #87). Matches the menu term "Nhập từ Excel"; "file" because CSV is accepted too. |
| `amountInWords` | Bằng chữ | | The amount in Vietnamese words on the receipt, first letter capitalised ("Một triệu năm trăm nghìn đồng"). Four is read "bốn" (21 "hai mươi mốt", 25 "hai mươi lăm"). |
| `recordedBy` | Người ghi nhận | Người thu, Thu ngân | Who recorded the payment, shown on the receipt. |
| `voidPayment` | Hủy thanh toán | Xóa thanh toán, Huỷ | Issue #86. The payment stays, shown struck through; never "xóa". Spelling "hủy". |
| `voidReason` | Lý do hủy | Nguyên nhân | Required, at most 500 characters; shown on hover and tap next to a voided payment. |
| `correctPayment` | Sửa thanh toán | Chỉnh sửa, Điều chỉnh | Issue #86. Voids the payment and records a replacement with a new receipt. |
| `replacementPayment` | Thanh toán thay thế | | The payment recorded by a correction; the voided one links to it ("Được thay thế bởi phiếu thu …"). |
| `paymentList` | Các khoản thanh toán | Các lần thanh toán, Lịch sử thu | The list of an enrolment's payments, voided ones included (issue #86). |
| `printReceipt` / `downloadPdf` | In phiếu thu / Tải PDF | Xuất PDF | Print opens the A5 print layout; download is the server-made PDF. |
| `eInvoice` | Hóa đơn điện tử | | Later release. |
| `paymentSchedule` | Lịch đóng học phí | | |
| `instalment` | Đợt đóng | Kỳ, trả góp | "Đợt 1/3". |
| `paymentDueDate` | Hạn đóng | | |
| `scheduledTotal` | Tổng các đợt đóng | | Sum of an enrolment's instalments (issue #83). |
| `scheduleMismatch` | Không khớp học phí áp dụng | Sai lệch | The instalments no longer add up to the agreed price (issue #83 AC4). |
| `gracePeriod` | Thời gian ân hạn ⚠️ | Gia hạn | Q8. Never "gia hạn", which means renewal. |
| `overdueList` | Danh sách quá hạn | | |
| `followUpTask` | Việc cần làm | Task | |
| `outstanding` | Công nợ | | |
| `tuitionLedger` | Sổ học phí | Bảng công nợ, Sổ nợ | Screen name of the list of every enrolment with price, paid, balance and status (issue #89). Export file: `so-hoc-phi-YYYYMMDD.xlsx`. |
| `cashCollected` | Tiền đã thu | | |
| `earnedRevenue` | Doanh thu đã ghi nhận ⚠️ | | Q9. Always labelled, never just "Doanh thu". |
| `cumulative` | lũy kế | cộng dồn | "Đã thu lũy kế", "Doanh thu đã ghi nhận lũy kế": from the start up to the month end (issue #168). "Trong tháng" is the chosen month only. |
| `unearnedTuition` | Học phí thu trước ⚠️ | | Received but not yet earned. Q9. |
| `earnedSeriesLabel` | Doanh thu đã ghi nhận · Học phí thu trước · Công nợ | Doanh thu trong tháng, Thu trước | Chart legend and bar labels on the earned and outstanding report always use the full terms, never "Thu trước" (reads as cash collected) or bare "Doanh thu". The legend may carry the period ("Doanh thu đã ghi nhận trong tháng") to tell it from lũy kế; short bar labels use the bare term. Earned revenue is not cash; cash is "Đã thu" on the cash report. |
| `businessOverview` | Hiệu quả kinh doanh | Báo cáo kinh doanh, Dashboard | Owner menu entry and hub (#156); first section `moneyOverview` "Tiền và doanh thu" (owner money overview). |
| `cashCollected` | Tiền đã thu | Doanh thu (bare), Thu | Cash received in the month. On the owner money overview it always sits next to "Doanh thu đã ghi nhận" so the two read as different things; the card hint says earned revenue is not cash. |
| `cashNet` | Thu sau hoàn | Thu ròng, Doanh thu thuần | Cash collected minus approved refunds of the same month and branch; may be negative (02-customers-courses-tuition.md). Same term on the cash report tile, table column and Excel export (#385). |
| `discountApplied` | Giảm giá đã áp dụng | Giảm giá (bare), Khuyến mãi | Promotion discount lines saved with the enrolment price, counted in the month the price was saved (defaults row 282). |
| `overdueByAge` | Quá hạn theo số ngày | Nợ xấu, Tuổi nợ | Buckets `0–7 ngày`, `8–30 ngày`, `Trên 30 ngày`, counted to today; "Tính đến hôm nay, {date}". |
| `sameMonthLastYear` | Cùng kỳ năm trước | Năm ngoái | Change line against the same month a year before; the other line is "Tháng trước". Format "Tháng trước: +1,2 triệu (+5%)", zero base "Tháng trước: 0". |
| `moneyKpiShort` | Doanh thu đã ghi nhận · Tiền thu · Học phí thu trước · Công nợ · Quá hạn | Doanh thu (bare), Thu trước (bare) | Short tile labels of the owner money overview (report dashboard pattern). Short labels aim for 3 words or fewer, but may run to 4 when that is the glossary term itself ("Doanh thu đã ghi nhận", "Học phí thu trước"); never shorten a term in a way that changes its meaning (provisional decision, #616). The accessible name of a tile carries the full glossary term ("Doanh thu đã ghi nhận: 12.500.000 ₫"). The same month last year reads "Cùng kỳ: +8%" beside the change chip against last month. |
| `teachingMargin` | Lãi gộp giảng dạy ⚠️ | Lợi nhuận | Must not read as profit. Q9. |
| `costsAndMargin` | Chi phí và lãi gộp | Lãi lỗ, Báo cáo lợi nhuận | Page and tab under Hiệu quả kinh doanh (#159, ADR 0024), after "Giảng dạy và phụ huynh". Owner always; branch manager and accountant only when the setting "Ai xem chi phí và lãi gộp giảng dạy" names the role. Margin = Doanh thu đã ghi nhận − Lương giáo viên − Hoa hồng − Chi phí tin nhắn; the page says it excludes thuê mặt bằng, lương văn phòng and quảng cáo ("Không gồm ..."). Never "lợi nhuận", "lỗ" or a "tổng chi phí" figure. |
| `marginNegative` | Âm | Lỗ | Chip next to a negative margin, with a real minus sign (−12,8 triệu); the reading is "lãi gộp âm", never "lỗ". |
| `notSplitByCourse` | Chưa tách theo khóa học | Khác, Chung, Chi phí chung | The one extra line of the margin by course: costs of a branch that belong to no course (bonus on a pay statement, commission tier bonus, consent requests). Courses plus this line equal the branch; nothing is spread by a key. Help: "Khoản thuộc chi nhánh nhưng không thuộc khóa học nào ... Hệ thống không chia các khoản này theo tỷ lệ." |
| `notYetDeducted` | Chưa trừ | Chưa khấu trừ, Còn nợ | Amount of pay and commission drafts and unfiled commission that the margin has not deducted ("Chưa trừ: 67 triệu"). Not "khấu trừ", which is the pay-statement `deduction`. Always next to "Tạm tính". |
| `messageNoCost` | Tin nhắn chưa có chi phí | Tin nhắn miễn phí, Tin nhắn 0 đồng | Sent messages stored with cost 0 because Zalo reported no price (ADR 0020 section 7); the page counts them and says message costs may be lower than real. |
| `giftNoValue` | Quà tặng chưa ghi giá trị | Quà tặng miễn phí | Referral gifts counted but with no amount in "Quà giới thiệu" (the issue says "gift" `gift`; the reward term stays `referralReward`). |
| `referenceOnly` | Chỉ để xem, không trừ vào lãi gộp | Chi phí khác | Panel with Giảm giá đã áp dụng and Quà giới thiệu: shown, never added together and never deducted (discounts are already out of revenue). |

**Tuition status** (`tuitionStatus`): `unpaid` Chưa đóng · `partly_paid` Đóng một phần · `paid` Đã đóng đủ · `overdue` Quá hạn · `no_price` Chưa có học phí áp dụng (enrolment imported without a price; issue #84). An instalment shows the same words for what was paid against it (`unpaid`, `partly_paid`, `paid`; issue #83). `unpaid` (nothing paid, not yet overdue) is not yet in `02-customers-courses-tuition.md`; the analyst adds it there.

## 8. Promotions and discounts

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `promotion` | Ưu đãi | Khuyến mãi, KM | |
| `standardPromotion` | Ưu đãi chung | | Ưu đãi (bare, as a type) |
| `policy` | Chính sách | | |
| `percentOff` | Giảm theo phần trăm | | |
| `amountOff` | Giảm số tiền | | |
| `siblingDiscount` | Ưu đãi anh chị em | | |
| `earlyRenewalDiscount` | Ưu đãi gia hạn sớm | | |
| `earlyRenewalSessionsLeft` | Khi còn từ số buổi này trở xuống | | In use (#638, Settings → Center rules). Center rule in "Tư vấn và bán hàng": a course sold by sessions counts as ending for the early-renewal offer when this many lessons or fewer are left (1 to 50, empty = not set, so no early renewal by lessons left). Say "khóa học theo buổi" (not "khóa buổi"); "số buổi còn lại" is `sessionsLeft`. A change only affects prices calculated afterwards ("chỉ ảnh hưởng đến giá tính sau đó"). |
| `combinable` | Được cộng dồn | Kết hợp, dùng chung | An offer that cannot stack reads "không cộng dồn với ưu đãi khác" (promotions screen, enrol form #111). Not the same as `cumulative` (lũy kế) in reports. |
| `manualDiscount` | Giảm giá ngoài chính sách | Giảm tay | Proposed by a branch manager, decided by the owner. |
| `discountRequest` | Đề xuất giảm giá | | A manual discount proposed on an enrolment (#147). Menu item for the list of requests: "Duyệt giảm giá". Statuses: Chờ duyệt / Đã duyệt / Đã từ chối / Đã rút / Hết hiệu lực (`closed`: closed by the app because the enrolment ended, #489; not "Đã đóng", which in tuition wording means paid). |
| `pricePending` | Giá chờ duyệt | Giá tạm, Chưa chốt giá | Badge on an enrolment and flag on its payment schedule while a discount request waits for a decision (#147). Never shows the amount or the reason. |
| `voucher` | Mã ưu đãi | Voucher, coupon | |
| `gift` | Quà tặng | | |
| `referralReward` | Quà giới thiệu | Thưởng giới thiệu | Can be a discount or a gift. |
| `priceCalculator` | Tính học phí | | Screen name. |
| `usageLimit` | Giới hạn lượt dùng | | |
| `timesUsed` | Đã dùng | | Number of uses of a promotion, shown with the limit: "3 / 10", or "3" without a limit (#110). |
| `validFrom` / `validTo` | Từ ngày / Đến ngày | | Inclusive calendar days in the center's time zone; an empty end date shows "Không giới hạn" (#110). |
| `activatePromotion` | Kích hoạt | Duyệt | Owner only. A draft promotion has no effect until the owner activates it (#110). |
| `withdrawPromotion` | Ngừng áp dụng | Xóa | Owner only; the promotion stays for history. Same word as ending a commission rule (#110). |

**Promotion state** (`promotionState`, #110): `active` Đang áp dụng · `scheduled` Sắp áp dụng · `draft` Bản nháp · `expired` Hết hạn · `used_up` Hết lượt dùng · `withdrawn` Đã ngừng áp dụng. Expiry and running out of uses happen by themselves; nobody has to switch a promotion off.

## 9. Teachers, leave and pay

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `availability` | Lịch rảnh | Thời gian trống | |
| `leaveRequest` | Đơn xin nghỉ | Đơn nghỉ phép | Teacher leave. Not used for students. |
| `busy` | Bận | | What other branches see. |
| `leaveStatus` | Chờ duyệt / Đã duyệt / Duyệt một phần / Đã từ chối / Đã hủy | Chấp thuận, Bị từ chối | Status of a leave request (#104): pending, approved, partly approved, declined, withdrawn. A part (one branch) has the same words except "Duyệt một phần". |
| `leaveCancel` | Hủy đơn | Xóa đơn, Thu hồi | The teacher withdraws a request that has not started (#104). |
| `leaveWholeDay` / `leavePartDay` | Nghỉ cả ngày / Nghỉ một phần ngày | | Choice on the leave form (#104). |
| `myLeave` | Đơn xin nghỉ của tôi | | The teacher's list of requests (#104). |
| `requestLeave` | Xin nghỉ | Nghỉ phép | The teacher's button and form title (#104). |
| `leaveDecision` | Duyệt / Từ chối | Chấp thuận, Bỏ qua | A branch manager or the owner decides the part of a request for their branch (#105). Statuses use `leaveStatus`; an optional "Ghi chú" goes to the teacher. A decision is final. |
| `leaveInbox` | Đơn xin nghỉ cần duyệt | | Staff inbox (#105): tabs "Chờ duyệt" and "Đã xử lý". |
| `needsSubstitute` | Cần dạy thay | Thiếu giáo viên, Chưa có người dạy | A session of an approved leave with no substitute yet (#105). Once a substitute is set the line reads "Dạy thay: {name}" (`substituteTeacher`). The branch's to-do list is "Buổi cần dạy thay". |
| `substitutePicker` | Chọn giáo viên dạy thay | Phân công người thay | The picker of a lesson (#106). Headings "Gợi ý" (free, qualified teachers) and "Giáo viên khác" (the rest, with their reasons). Labels: "Chi nhánh khác", "Dạy mọi trình độ", "Chưa khai báo lịch rảnh", "Trùng lịch", "Không kịp di chuyển", "Ngoài giờ rảnh", "Nghỉ", "Khác trình độ", "Thêm chi nhánh cho giáo viên", "Chưa có đơn giá dạy" (the candidate has no pay rate at the lesson's branch; shown only to someone who reads pay, with the prompt "Giáo viên này chưa có đơn giá dạy tại chi nhánh" in the confirmation, #364). Buttons: "Chọn dạy thay", "Đổi sang giáo viên này", "Bỏ giáo viên dạy thay". |
| `leaveOverall` | Trạng thái chung | Tổng hợp | The overall status of a request across every branch (#105); a branch manager sees only their own part's status. |
| `leaveWithdrawStaff` | Hủy đơn | Xóa đơn | The owner or HR withdraws a teacher's request, also after it started (#353); same word as `leaveCancel`. |
| `availabilityGrid` | Lịch rảnh giáo viên | | Week grid of a branch (#103): Rảnh (available), Bận (busy, times only), Nghỉ (day off). The editor of one teacher is "Lịch rảnh" (own: "Lịch rảnh của tôi"). |
| `dayOffAllDay` | Nghỉ cả ngày | | A whole weekday off in the availability editor (#103). |
| `payRate` | Đơn giá dạy | Lương, Thù lao | Pay rate of a teacher (#141): per session (`perSession`) or per hour (`hourly`), from a date (`effectiveFrom`), by branch, optionally for one level or one course. |
| `perSession` / `hourly` | Theo buổi / Theo giờ | | |
| `effectiveFrom` | Áp dụng từ | | |
| `payRateScope` | Chung / Trình độ / Khóa học | | Scope of a pay rate (#141): "Chung (mọi khóa học)", "Trình độ {level}", "Khóa học {course}". The most specific applies. |
| `payRatePhase` | Sắp áp dụng / Đang áp dụng / Đã thay thế | Hết hạn, Đã kết thúc | Status of a pay rate (#141). A rate has no end date: a newer rate of the same scope replaces it ("Đã thay thế"). |
| `allBranchesTaught` | Tất cả chi nhánh giáo viên dạy | | "All branches" choice when adding a pay rate: one rate per branch the teacher teaches at and the user manages (#141). |
| `payrollPeriod` | Kỳ lương | | |
| `payStatement` | Phiếu lương | Bảng lương | One per teacher per month. "Bảng lương" is the payroll list. |
| `payroll` | Bảng lương | | Menu entry and screen listing the payroll periods (#142). |
| `openPayrollPeriod` | Mở kỳ lương | Tạo kỳ lương | Creates a payroll period; the form proposes the next calendar month (defaults row 13). |
| `payrollPeriodStatus` | Đang mở / Đang xem xét / Đã duyệt | Nháp, Đã khóa | Status of a payroll period (#142, #143). |
| `calculatePayroll` | Tính lương | Chạy lương | Builds the draft pay statements of a period from the sessions taught. "Tính lại" for one teacher or a second run; approved statements never change. |
| `unpricedLine` | Chưa có đơn giá | Chưa có mức lương, Thiếu lương | A statement line for a session with no pay rate; the statement cannot be approved until a rate is added and the period is recalculated (#142). |
| `substituteLine` | Dạy thay | | Mark on a statement line for a session the teacher covered for another (`substituteTeacher`, defaults row 40). |
| `adjustment` | Điều chỉnh | | |
| `bonus` / `deduction` | Thưởng / Khấu trừ | Phạt | Added with a required note to a draft pay statement part by HR, the accountant or the owner (#143, defaults row 64). Stored as a signed adjustment line; the teacher sees the note. |
| `approvePayStatement` | Duyệt phiếu lương | Chốt lương, Khóa phiếu | Approves the draft parts of a teacher's statement that the approver holds (a branch's part by the owner, accountant or HR of that branch, defaults row 211). The part is then locked and the teacher sees it. "Duyệt kỳ lương" approves the period once every statement is approved (#143). |
| `myPay` | Lương của tôi | Lương cá nhân | The teacher's own approved pay statements on the phone (#143). |
| `provisional` | Tạm tính | Dự kiến, Chưa chốt | Marks a pay or commission amount that is not approved yet (draft statements, commission not yet on a statement); never added to approved totals (#170, defaults row 240). |
| `peopleRest` | Còn lại ({count} giáo viên / tư vấn viên) | Khác, Others | Last row of a per-person ranked list (pay by teacher, commission by salesperson) that sums everyone after the top 6; shown only with 8 or more people (with 7 or fewer all are listed). "Còn lại" = the remainder, not "other people". "Xem tất cả" opens the folded table with every person (#414). |
| `payCommissionReport` | Lương và hoa hồng | | Reports > Finance entry and screen: approved pay and commission per month and branch (#170). |
| `fullTime` / `partTime` | Toàn thời gian / Bán thời gian | | |
| `employmentType` | Hình thức làm việc | Loại hợp đồng | Teacher profile: full time or part time. |
| `branchesTaught` | Chi nhánh dạy | | Branches a teacher teaches at; always includes the home branch. |
| `displayName` | Tên hiển thị với phụ huynh | Biệt danh | How parents and students see a teacher in the portal; empty = no teacher name in the portal (never the full name, #218). |
| `linkedUser` | Người dùng liên kết | Tài khoản giáo viên | The staff login (role Giáo viên) linked to a teacher profile. |
| `teacherActive` / `teacherInactive` | Đang dạy / Ngừng dạy | Đã xóa, nghỉ việc | Teacher profile status. Inactive teachers cannot be chosen for new classes. |

## 10. Portal, messages and system

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `portal` | Cổng thông tin | Portal | Parent and student portal. |
| `childSwitcher` | Chọn con | | Portal header. |
| `studentName` / `teacherName` / `centerName` / `branchName` / `className` | (variables) | | Full names in messages; see `copy-guidelines.md`. |
| `sessionDate` / `amount` | (variables) | | Formatted with the rules below. |
| `oneTimeCode` | Mã xác nhận | OTP, mã xác thực | |
| `signIn` / `signOut` | Đăng nhập / Đăng xuất | Login | |
| `portalLink` | Liên kết đăng nhập | Link, đường dẫn | The link in a Zalo or SMS message that opens the portal. Single use, expires. Say "liên kết". |
| `passwordReset` | Đặt lại mật khẩu | Khôi phục mật khẩu, Lấy lại mật khẩu | Staff only (#179): sign-in link "Quên mật khẩu?" opens the page that emails a single-use link ("liên kết", valid 60 phút); the next page sets "mật khẩu mới". The page never says whether an email has an account. Portal users keep codes. |
| `zaloOa` | Zalo OA | | Brand name, keep as is. |
| `zaloFollow` | Theo dõi / Bỏ theo dõi | Follow, Quan tâm, Hủy quan tâm | A parent follows or unfollows the center's Zalo OA (#137). |
| `zaloLinkCode` | Mã liên kết | Mã kết nối, Mã xác thực | The one-time code a parent sends to the Zalo OA to be linked (#137). Never "mã OTP": it is not the sign-in code. |
| `zaloLinkState` | Đã liên kết Zalo / Đã bỏ theo dõi / Chưa liên kết Zalo | Đã kết nối, Đã xác thực | Whether a parent is linked to the center's Zalo OA (#137). "Gỡ liên kết" ends the link. No Zalo id is shown. |
| `zaloFollowInvite` | Mời theo dõi Zalo | Lời mời kết bạn, Quảng cáo | Message type: the one invitation to a parent to follow the center's Zalo OA and be linked (#137). Zalo only, no SMS; it names the center, never a student. A type without SMS shows "Chỉ gửi qua Zalo". |
| `message` | Tin nhắn | | |
| `messageTemplate` | Mẫu tin nhắn | Template | |
| `messageLog` | Lịch sử gửi tin | | The log of messages sent (issue #131); the menu item is "Tin nhắn". Owner and branch managers only. |
| `messageStatus` | Đang chờ gửi · Chờ duyệt · Tạm hoãn (giờ không gửi tin) · Đang gửi · Đã gửi · Gửi lỗi · Bỏ qua (chưa có đồng ý) · Bỏ qua (loại tin đã tắt) · Đã chuyển cho phụ huynh · Đã hủy | Thất bại, Lỗi | Statuses in the message log (`messageLog.status`). |
| `messageApprovalQueue` | Chờ duyệt | | Menu item and page for messages of a type set to "Cần duyệt" (#130), under Tin nhắn; owner and branch managers. Verbs: **Duyệt** (send) and **Bỏ** (do not send); "Duyệt tất cả" / "Bỏ tất cả" act on the messages shown on the page. A discarded message stays in the log as "Đã bỏ (không gửi)" with who decided. |
| `unmatchedMessages` | Tin nhắn chưa khớp phụ huynh | Tin lạ, Tin rác | Menu item and page under Tin nhắn (#135), owner only: Zalo messages from a sender not linked to a parent. Status "Chưa xử lý" / "Đã xử lý"; the only action is the button **Đã xử lý**. |
| `messageSettings` | Mẫu tin nhắn | Template, Cấu hình tin | Menu item (Settings, owner only, #130): the text of each message type for Zalo and SMS, "Mã mẫu Zalo", "Cách gửi" and Bật/Tắt. A saved text is a "phiên bản"; "Dùng mẫu có sẵn" goes back to the built-in text. |
| `messageRetry` | Gửi lại | Thử lại | The one retry by hand of a failed message (`messageLog.retry`); not offered when it is unknown whether the message went out. |
| `quietHours` | Giờ không gửi tin | | |
| `sendingMode` | Cách gửi | | `automatic` Tự động · `staff_approval` Cần duyệt (#130). Set per message type in Settings → Mẫu tin nhắn; a change applies to messages created from then on. `absenceFollowUp` is always Tự động (#678): its page offers no choice, only on/off. |
| `notification` | Thông báo | | The bell and the list of a user's own notices (#104). "Đánh dấu đã đọc tất cả" marks every notice read; unread ones carry the word "Chưa đọc". |
| `reminder` | Nhắc nhở | | |
| `alert` | Cảnh báo | | Owner alerts. |
| `weeklySummary` | Báo cáo tuần | | |
| `dashboard` | Tổng quan | Dashboard | |
| `report` | Báo cáo | | |
| `settings` | Cài đặt | Thiết lập, cấu hình | |
| `centerRules` | Quy định của trung tâm | Cấu hình, thiết lập, chính sách | Settings → the rules that have a default (issue #78). Badge: Đã thay đổi. Note: Chưa có tác dụng (no feature reads it yet). Reset button: Dùng mặc định; confirmation: Đã đặt lại về mặc định. |
| `auditLog` | Nhật ký thao tác | Log | |
| `import` | Nhập từ Excel | Import | |
| `columnMapping` | Ghép cột | Map cột | |
| `errorFile` | File lỗi | | |
| `export` | Xuất Excel / Xuất PDF | Export | |
| `approval` | Duyệt | Phê duyệt | Verbs: Duyệt / Từ chối. Status: Chờ duyệt / Đã duyệt / Đã từ chối. |
| `activeStudent` | Học viên hoạt động trong tháng | Học viên đang học, Sử dụng (as a menu label) | Enrolled during the month (billing and dashboard; Settings menu entry and page "Học viên hoạt động theo tháng", issue #182). Not the same as status `enrolled`. |
| `dataExport` | Xuất dữ liệu | Sao lưu dữ liệu, Backup | The owner's download of all of the center's data (Settings menu entry, page, button, email; issue #181). Status words: Đang chờ / Đang tạo / Sẵn sàng / Không thành công / Đã hết hạn. Not "sao lưu": a backup is the platform's, this is the owner's copy. |
| `renewalRate` | Tỷ lệ gia hạn | | |
| `fillRate` | Tỷ lệ lấp đầy | | |
| `attendanceRate` | Tỷ lệ chuyên cần | | |
| `roomUsage` | Tỷ lệ sử dụng phòng | Công suất phòng | Room minutes used ÷ room minutes open, on the owner's overview (#158). Can pass 100%. |
| `sameDayReport` | Báo cáo buổi học trong ngày | Nhận xét đúng hạn | Share of finished sessions whose lesson report was first saved on the session's day (#158). |
| `portalSignIns` | Tài khoản đã đăng nhập cổng thông tin | Lượt truy cập | Number of parent or student portal accounts that signed in during the month (#158); the table also counts sign-ins ("Lượt đăng nhập"). |
| `consentRecorded` | Đã có xác nhận đồng ý | | Share of studying students with a consent decision recorded (#158); the list is "Chưa có xác nhận đồng ý" (`consentNotRecorded`). |
| `zaloLinkedFamilies` | Gia đình đã liên kết Zalo | Phụ huynh quan tâm OA, Đã kết bạn Zalo | Share of studying students with at least one parent linked to the center's Zalo account now (#514). Always "tính đến hôm nay", whatever month is chosen; the comparison column adds "(đến hôm nay)". |
| `previousPeriod` | Kỳ trước | | Same number of months immediately before the selected range (cùng số tháng ngay trước khoảng đã chọn). |
| `reportOverview` | Tổng quan | | Figure cards at the top of a report (chart-first pattern, `docs/specs/reports.md`). |
| `reportTrend` | Diễn biến theo tháng | | Title of the monthly trend chart. |
| `branchComparison` | So sánh chi nhánh | | Title of the branch comparison chart; the "So sánh" tab is shown to everyone who reads the finance figures, and someone with one branch sees it for courses and levels only (#505, defaults row 463). |
| `courseLevelComparison` | So sánh khóa học / So sánh trình độ | | The same page by course or by level (#505): switch "Chi nhánh / Khóa học / Trình độ", four figures only (revenue earned, students studying, new students, students who left). |
| `noLevelSet` | Chưa đặt trình độ | | The row of courses without a level in the level comparison; never marked best or worst (#505, defaults row 462). |
| `provisional` | Tạm tính | | Label on figures that include drafts or an unfinished month, always with a pattern, never colour alone. Statements keep "Bản nháp". Confirmed by `ux-content`. |
| `commissionUnfiled` | Chưa vào bảng | Chưa lập bảng, Chưa chốt | A commission line earned but not yet on any commission statement. Always provisional: legend and accessible name say "Tạm tính (chưa vào bảng)"; the short form appears only on chart labels with the dotted pattern. Counted in the month it arose, never added to approved totals. |
| `payrollTotalPeriod` | Tổng lương kỳ | | Tile of the payroll dashboard (#390): approved plus draft pay of the period; "Tạm tính" while a draft or an unpriced session is in it. |
| `payrollHasDraft` | Có bản nháp | | Tile of the payroll dashboard: the draft part of the period, with the word "Bản nháp". |
| `payDraftMixed` | Tạm tính (có bản nháp) | Có bản nháp | A payroll row whose total includes a draft part. |
| `payApprovedTile` / `commissionApprovedTile` | Lương đã duyệt / Hoa hồng đã duyệt | | Tiles and trend lines of the pay and commission report (#387): approved amounts only, never including drafts. |
| `payDraftTile` / `commissionDraftTile` | Lương tạm tính / Hoa hồng bản nháp | | Tiles of the pay and commission report: unapproved pay statements (word on the tile: Tạm tính) and unapproved commission statements (word: Bản nháp). Not-yet-filed commission keeps `commissionUnfiled` (tile word: Tạm tính). Never drawn as trend lines and never added to the approved tiles. |
| `previousZero` | Kỳ trước: 0 | | Shown on a figure card when the previous period is 0, instead of a percentage change. Confirmed by `ux-content`. Also used on the earned and outstanding report (single month: the previous period is the month before). |
| `salesProgressTile` | Tiến độ chỉ tiêu | | Sales dashboard tile (#388): percent of the revenue target of the months that have one, with a progress bar. |
| `commissionMine` | Hoa hồng của tôi | | Sales dashboard tile for a salesperson (managers: "Hoa hồng"): sum of the commission lines of the period, always "Tạm tính" (before any tier bonus of a statement). |
| `changeVsPrevious` | so với kỳ trước | | After a signed change on a figure card: `+3 (+12%) so với kỳ trước`. |
| `presetThisMonth` | Tháng này | Tháng hiện tại | Period preset (dashboard filter bar, `docs/design/report-dashboards.md`). Shows the current, unfinished month only. |
| `presetLastMonths` | 3 tháng / 6 tháng / 12 tháng | 3 tháng qua, 3T | Period presets: the last 3, 6 or 12 months including the current one. |
| `periodRange` | Khoảng thời gian | Kỳ | Accessible name of the preset group. "Kỳ trước" is only for the comparison period. |
| `applyFilter` | Áp dụng | Xem báo cáo, Lọc | Small button next to the branch picker in the dashboard filter bar (the report refreshes). |
| `reportHelp` | Giải thích | Chú thích, Hướng dẫn | Summary of the folded help under a panel title; the long explanation lives behind it, not above the report. |
| `sparklineSummary` | {count} tháng gần nhất, từ {from} đến {to} | | Accessible name of a sparkline (decorative; the figure beside it has the number). |
| `deltaChip` | +12% / −6% / Kỳ trước: 0 | | Text of a change chip: arrow, sign and percent; the full amount is in the screen-reader text ("Tăng 1.300.000 ₫ (12%) so với kỳ trước"). Minus sign is the true minus `−`. |

### Platform support access (#185, ADR 0027)

From the design pages `/design/185/`, approved by the product owner on 2026-12-30.

| Code key | Vietnamese | Avoid | Notes |
|---|---|---|---|
| `supportAccess` | Truy cập hỗ trợ | Đăng nhập hộ, điều khiển từ xa | Settings menu entry and page of the center owner. |
| `supportConsole` | Trang hỗ trợ | Trang admin | The platform staff screens on the admin host. |
| `supportRequest` | Yêu cầu truy cập | Ticket | Verbs: Gửi yêu cầu truy cập · Rút yêu cầu · Duyệt · Từ chối. |
| `supportRequestStatus` | Chờ duyệt · Đã duyệt · Đã hủy duyệt · Đã từ chối · Đã rút · Yêu cầu hết hạn · Đã kết thúc | | "Yêu cầu hết hạn" = 24 hours passed without an answer, or approved but not opened in that time. "Đã hủy duyệt" = the center owner took the approval back before the visit was opened ("Hủy duyệt"); "Đã kết thúc" is only for a visit that was opened. |
| `supportVisit` | Phiên hỗ trợ | Lượt truy cập, session | Verbs: Mở phiên · Kết thúc phiên (support) · Kết thúc ngay (center owner). Time used up: "Phiên đã hết giờ". |
| `supportCode` | Mã nhân viên hỗ trợ | Tên nhân viên | For example HT-01; the center sees the code, not the name. |
| `supportReason` | Kiểm tra gửi tin nhắn · Kiểm tra nhập từ Excel · Hỗ trợ thiết lập trung tâm · Việc khác | | Proposed closed list of reason categories; the written text is "Mô tả". |
| `authenticatorApp` / `setupKey` | Ứng dụng tạo mã / Khóa thiết lập | Authenticator, secret | The 6 digits are "Mã xác nhận" (`oneTimeCode`). |

## 11. Common actions

Buttons use these verbs. See `copy-guidelines.md` for how to write them.

| Code key | Vietnamese | Code key | Vietnamese |
|---|---|---|---|
| `save` | Lưu | `cancel` | Hủy |
| `add` | Thêm | `edit` | Sửa |
| `delete` | Xóa | `confirm` | Xác nhận |
| `search` | Tìm kiếm | `filter` | Lọc |
| `back` | Quay lại | `next` | Tiếp tục |
| `send` | Gửi | `print` | In |
| `undo` | Hoàn tác | `close` | Đóng |
| `viewAll` | Xem tất cả | `retry` | Thử lại |
| `showTable` | Xem bảng số liệu | | |

Design demo (GitHub Pages, not part of the app): the badge on every page is "Bản xem thử". Templates: `scripts/design/demo/`.

"Hủy" means cancel the current action. To cancel a session or an enrolment, name the object: "Hủy buổi học".

## Formatting rules

Use the shared formatters in code (next-intl `formats` plus small helpers, with locale `vi-VN` and the tenant time zone). Never format by hand in a component. Plain `Intl` output differs from some rules below (it gives "Chủ Nhật", "Th 2", "tháng 12, 2026"), so the weekday, month and compact-money forms come from those helpers, and times use `hourCycle: 'h23'`.

### Spelling and text

- Unicode NFC for everything stored and compared. Search ignores diacritics and case ("nguyen" finds "Nguyễn").
- Tone marks follow the style used by current software: **khóa, hòa, thủy, lũy** (not khoá, hoà). Be consistent.
- Ellipsis is one character: "Đang tải…".
- No plural forms in Vietnamese: "1 buổi", "12 buổi". Still use ICU placeholders so numbers are formatted.

### Numbers and money (VND)

- Thousands separator `.`, decimal separator `,`: `1.250`, `12,5`.
- Money is an integer number of đồng. Display: `1.500.000 ₫` (number, non-breaking space, ₫), which is `Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })`. No decimals ever.
- Negative amounts (refunds, deductions): `-500.000 ₫`. In tables, also mark them in the error color.
- Zero: `0 ₫`. Missing: `—`.
- Compact form only on dashboard cards and charts: `1,5 triệu`, `2,3 tỷ` (`notation: 'compact', compactDisplay: 'long'`). Tables, receipts, statements and messages always show the full amount.
- Percent: no space, `10%`, `12,5%`.
- Input fields accept `1500000`, `1.500.000` or `1,500,000` and store the integer.

### Dates

- Date: `dd/MM/yyyy`, e.g. `07/12/2026`. Always two-digit day and month.
- Weekdays: Thứ Hai, Thứ Ba, Thứ Tư, Thứ Năm, Thứ Sáu, Thứ Bảy, Chủ nhật. Short: T2, T3, T4, T5, T6, T7, CN.
- Date with weekday: `Thứ Hai, 07/12/2026`; short in calendars: `T2 07/12`.
- Month: `Tháng 12/2026`. Weeks start on Monday.
- Ranges: `07/12/2026 – 13/12/2026`; same year: `07/12 – 13/12/2026`.
- `dd/MM/yy` (e.g. `07/12/26`) is allowed only as a short chart axis label, when the bars cross a year and `dd/MM` would be ambiguous. Text, tables and accessible names always use `dd/MM/yyyy`.
- Relative words only for the next or last few days: Hôm nay, Ngày mai, Hôm qua. Otherwise show the date.
- Points in time (`timestamptz`) are stored in UTC and shown in the tenant's time zone (default `Asia/Ho_Chi_Minh`). Calendar dates (birth date, due date, holiday, session date) are stored as plain `date` values in the tenant's calendar and never converted.

### Times

- 24-hour `HH:mm`: `08:00`, `18:30`. Never SA/CH or AM/PM.
- Time range: `18:00–19:30` (en dash, no spaces).
- Date and time in tables: `07/12/2026 18:00`. In sentences: `lúc 18:00 ngày 07/12/2026`.
- Durations: `90 phút`, `1 giờ 30 phút`.

### Phone numbers

- Store in E.164: `+84` followed by 9 digits for mobiles.
- Display mobiles as 10 digits in groups 4-3-3: `09xx xxx xxx`. Landlines (`02x`, 11 digits) as `02x xxxx xxxx`.
- Input accepts `0…`, `84…`, `+84…`, with spaces, dots or dashes. Valid mobile prefixes: 03, 05, 07, 08, 09.
- In examples, docs, tests and screenshots, use generated numbers only (the repo is public).

### Names

- Vietnamese order: family name, middle name, given name ("Nguyễn Văn An"). Show the full name in lists.
- Sort and address by the given name (last word): lists sorted by "An", greetings use "An". Stored as `full_name` plus an editable `given_name` that defaults to the last word; sort by `given_name`, then `full_name`.
- Class codes and course names are shown exactly as the center enters them.

## Open questions for the pilot center

Terms marked ⚠️. Until answered, build with the listed term. Each term lives in the i18n file, so changing one later is a one-line change.

| # | Concept | We use | Alternatives | Question |
|---|---|---|---|---|
| Q1 | Branch | Chi nhánh | Cơ sở | Settled (#553): "Chi nhánh". Reopen only if the pilot center asks for "cơ sở". |
| Q2 | Owner role | Chủ trung tâm | Giám đốc, Ban giám đốc | What is the owner's title shown to staff? |
| Q3 | Sales role | Tư vấn viên | Nhân viên kinh doanh, Sale | What do they call front desk and sales staff? |
| Q4 | Lead | Học viên tiềm năng | Khách hàng tiềm năng, Data | What do sales staff call an enquiry that has not enrolled? |
| Q5 | Enrolment | Ghi danh | Đăng ký học | Which word do they use on the registration form? |
| Q6 | Renewal | Gia hạn | Tái tục, Đóng khóa tiếp theo | What do they call paying for the next course or level? |
| Q7 | Late | Đi trễ | Đi muộn | Southern or northern usage for the attendance status? |
| Q8 | Grace period | Thời gian ân hạn | Số ngày chờ | Is there a word staff already use for the days after the due date? |
| Q9 | Finance terms | Doanh thu đã ghi nhận, Học phí thu trước, Lãi gộp giảng dạy | Doanh thu thực hiện, Doanh thu chưa thực hiện | Which terms does the accountant use? |
| Q10 | Portal form of address | See `copy-guidelines.md` | | How does the center address parents and students in messages today? |
