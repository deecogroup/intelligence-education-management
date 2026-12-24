# Copy guidelines

Owner: `ux-content`. How we write Vietnamese in the app, the portal and messages. Terms come from `glossary.md`; this file is about tone and wording.

## Tone

- **Polite, warm, short.** Write the way a helpful front-desk colleague talks: respectful, plain, no jargon.
- **Say what happened and what to do next.** One idea per sentence. Most UI text fits in one line on a 375 px screen.
- **Plain Vietnamese.** Use the glossary term, not English loanwords ("Lưu", not "Save"; "Mã xác nhận", not "OTP"). Brand names (Zalo, Excel) stay as they are.
- **No blame, no drama.** No exclamation marks in the staff UI, no capitals for emphasis, no emoji except where a message template allows it.
- **Numbers are digits:** "3 buổi", not "ba buổi".

## Forms of address

Vietnamese has no neutral "you", so every audience gets a fixed choice. Tenants can change the parent and student forms in message templates (Q10 in `glossary.md`).

| Audience | Where | We address them as | The center refers to itself as | Example |
|---|---|---|---|---|
| Staff | Staff screens | No pronoun. Use imperative labels and impersonal sentences. | No pronoun ("Hệ thống" only when needed) | "Chọn chi nhánh để tiếp tục." |
| Teachers | Teacher screens, and any screen showing a person's own data (own account, own leave, own timetable) | **Bạn** / **của tôi** where the sentence is about the reader's own data | No pronoun | "Lịch dạy của tôi", "Bạn chưa có buổi dạy nào hôm nay." |
| Parents | Zalo messages, email, portal | **Quý phụ huynh** in the opening of messages, **Phụ huynh** after that | **Trung tâm** | "Trung tâm xin thông báo học viên {studentName} vắng mặt buổi học hôm nay." |
| Students | Portal (student account) | **Bạn** | **Trung tâm** | "Bạn có 2 bài tập cần nộp trước Thứ Sáu." |

Rules that apply to all audiences:

- Refer to a student as **học viên + full name** in messages to parents ("học viên Nguyễn Văn An"), and by given name only where the parent has already chosen that child in the portal ("Lịch học của An").
- Never guess gender. Do not use anh/chị, thầy/cô, con trai/con gái from data. Say "giáo viên {teacherName}".
- Do not use "bé" or "con" for students; many are teenagers or adults.
- Messages to parents open politely and close with the center's name: "Trân trọng, {centerName}". No signature in portal screens.
- "Vui lòng" for requests and instructions after an error. "Hãy" only for soft hints and suggestions ("Hãy chọn chi nhánh trong bộ lọc."). "Xin cảm ơn" closes a request. Use "Xin lỗi" only when the center or system caused a problem.

## Buttons and links

- **Verb first, 1 to 3 words, sentence case:** "Lưu", "Ghi nhận thanh toán", "Gửi báo vắng".
- Use the common action verbs in `glossary.md` §11.
- Name the object when the verb alone is unclear or destructive: "Xóa lớp", "Hủy buổi học", not "OK".
- The primary button says what will happen, matching the dialog title: dialog "Duyệt đề xuất giảm giá?" → button "Duyệt".
- Links say where they go: "Xem báo cáo buổi học", never "Bấm vào đây".

## Labels, hints and placeholders

- Field labels are nouns from the glossary: "Ngày sinh", "Số điện thoại phụ huynh".
- Mark **optional** fields with "(không bắt buộc)" after the label; required fields carry no mark and no `*`.
- Placeholders show a format, not an instruction, and never replace a label: `dd/mm/yyyy`, `09xx xxx xxx`.
- Hints sit under the field and say why we ask: "Dùng để gửi tin nhắn Zalo cho phụ huynh."

## Errors

- Say what is wrong and how to fix it, in that order. No error codes in the first line; put a reference code after if support needs it.
- Field errors are specific: "Số điện thoại phải có 10 chữ số." not "Dữ liệu không hợp lệ."
- System errors: "Chưa lưu được. Vui lòng thử lại." with a "Thử lại" button. If retry will not help: "Không kết nối được máy chủ. Vui lòng kiểm tra mạng rồi thử lại."
- Permission errors do not reveal what exists: "Bạn không có quyền xem trang này." (on office staff screens this is the only sentence that uses "bạn"; impersonal phrasing reads as a fault here).
- Clash and rule warnings explain the conflict: "Giáo viên {teacherName} đã có buổi học lúc 18:00–19:30 tại chi nhánh {branchName}."

## Confirmations

- Ask a question that names the object; say the consequence in the body:
  - Title: "Xóa lớp {className}?"
  - Body: "Lịch học và danh sách lớp sẽ bị xóa. Thao tác này không thể hoàn tác."
  - Buttons: "Xóa lớp" (destructive style) and "Hủy".
- Confirm only actions that are destructive, send something to parents, or move money. Everything else saves directly and offers "Hoàn tác" where possible.
- Before sending to parents, show who receives it: "Gửi tin nhắn cho 18 phụ huynh?"

## Success and status messages

- Short past tense, starting with "Đã": "Đã lưu", "Đã gửi tin nhắn cho 18 phụ huynh", "Đã ghi nhận thanh toán 1.500.000 ₫".
- Loading: "Đang tải…", "Đang gửi…". Long jobs (import, export) show progress and can be left: "Đang nhập dữ liệu. Bạn có thể rời trang này."
- Status values come from the glossary enums and are shown as badges.

## Empty states

One line saying what will appear here, and one action if the user can create it:

- "Chưa có học viên nào. Nhập từ Excel hoặc thêm học viên." with buttons "Nhập từ Excel" and "Thêm học viên".
- Search with no results: "Không tìm thấy kết quả cho “{query}”."
- Portal: "Chưa có báo cáo buổi học. Báo cáo sẽ có sau mỗi buổi học."

## Messages to parents (Zalo, email)

Templates themselves live in `docs/content/messages/`, generated from `src/lib/messaging/templates/catalog.ts` (see the README there). Rules for writing them:

- Factual and short, so Zalo approves them: one purpose per message, no advertising inside a care message.
- Structure: greeting ("Kính gửi Quý phụ huynh,") → the fact → what the parent can do (with a portal link) → "Trân trọng, {centerName}".
- Variables in i18n strings are `{camelCase}`, built from glossary code keys: `{studentName}`, `{sessionDate}`, `{amount}`. Variables in stored message templates are `{snake_case}` in unaccented Vietnamese (`{ten_hoc_vien}`, `{ngay}`, `{so_tien}`, `{lien_ket}`), because the database accepts only `[a-z][a-z0-9_]*` parameter names; each is declared once in `src/lib/messaging/templates/params.ts`. Formatting rules from `glossary.md` apply to every variable.
- A template is stored per message type and channel, not per recipient: Zalo texts to a guardian or a student open with `{loi_chao}` ("Kính gửi Quý phụ huynh," or "Chào bạn,") and address nobody after it ("Vui lòng …").
- Money in messages is always the full amount: `1.500.000 ₫`.
- Never include anything a parent of another child could misuse: no other students' names, no teacher phone numbers.

## Writing for i18n

- Every user-facing string is in `messages/vi.json`; none in components.
- Keys are grouped by screen or feature, then named with glossary code keys: `attendance.status.excused`, `payment.recordButton`.
- Use ICU placeholders for every variable; never build sentences by joining strings, because Vietnamese word order differs from English.
- Pass numbers, money and dates to the shared formatters, not to string templates.

## Accessibility

- Every icon button has a Vietnamese accessible name ("Mở menu", "Đóng").
- Images have Vietnamese alt text that says what the image shows; decorative images have empty alt text.
- Do not rely on color alone for a status: always show the status word.
