# Portal consent wording (issue #45)

> **PLACEHOLDER.** This wording has not had the legal check on minors' data and consent
> (defaults rows 27 and 80). The screen is behind `FEATURE_PORTAL_CONSENT` until the owner
> confirms the final text. When the text changes, update `messages/vi.json` (`portalConsent`)
> and bump `PORTAL_CONSENT_WORDING_VERSION` in `src/features/portal-consent/schema.ts`: each
> consent record stores that version.

Version: `placeholder-2026-12-07`

Shown to a parent at sign-in when a linked child has no granted portal consent, one block per
child, with a separate choice (Đồng ý / Không đồng ý) for each scope. Nothing is pre-selected.

## Text

**Title:** Xác nhận đồng ý

**Notice:** Nội dung này là bản tạm, trung tâm sẽ cập nhật sau khi rà soát pháp lý.

**Intro:** Trước khi xem thông tin học tập, Phụ huynh vui lòng cho trung tâm biết Phụ huynh có đồng ý với từng nội dung dưới đây cho mỗi học viên.

| Scope | Label | Description |
|---|---|---|
| `messages` | Nhận tin nhắn | Trung tâm gửi thông báo về lịch học, điểm danh, học phí và nhận xét buổi học qua Zalo hoặc tin nhắn. |
| `portal` | Cổng thông tin | Phụ huynh xem lịch học, điểm danh và kết quả học tập của học viên trên cổng thông tin này. |
| `data_use` | Sử dụng dữ liệu | Trung tâm lưu và dùng thông tin của học viên và Phụ huynh để tổ chức việc học, chỉ trong phạm vi trung tâm. |

**Note under the portal choice:** Nếu không đồng ý dùng cổng thông tin, Phụ huynh sẽ không xem được thông tin của học viên này trên cổng.

**After declining the portal for every child (sign-in page):** Phụ huynh đã chọn không dùng cổng thông tin. Nếu muốn thay đổi, vui lòng liên hệ trung tâm.

## Behaviour

- Declining **portal** for a child: that child disappears from the portal at once. If no child
  is left, the parent is signed out and sees the sign-in notice above. Staff record any later
  change (the portal cannot undo a withdrawal).
- Declining **messages** only: the portal opens; message stories read the latest `messages`
  decision ("no consent").
- Children whose portal consent is already granted are not asked again.
