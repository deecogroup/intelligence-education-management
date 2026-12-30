import { describe, expect, it, vi } from "vitest";
import { MESSAGE_RELATED_TYPE_OF, MESSAGE_TYPES, type MessageType, type RequestContext, type Tx } from "@/db";
import { MESSAGE_TEMPLATE_SOURCES } from "@/lib/messaging/templates/catalog";
import { GREETINGS } from "@/lib/messaging/templates/params";
import { MAX_DELIVERY_ATTEMPTS, RETRY_DELAYS_MINUTES, nextRetryAt } from "./backoff";
import { PERMANENT_CHANNEL_ERRORS, TERMINAL_CHANNEL_ERRORS, buildChannelSet, createFakeQueueChannel, getQueueChannels } from "./channels";
import { EnqueueRefusedError, enqueueMessage } from "./enqueue";
import { bossJobSender } from "./jobs";
import { DELIVER_PAYLOAD_KEYS, DELIVER_QUEUE, QUEUES, deliverPayload, parseDeliverPayload } from "./queues";
import { sweepTenants } from "./sweep";
import { decideRules, filedRules, rateLimited, type MessageRecipientFacts, type MessageRules } from "./rules";
import { renderMessage, templateValues, type RenderValues } from "./values";

const T = "00000000-0000-4000-8000-0000000000a1";
const M = "00000000-0000-4000-8000-0000000000b2";

describe("retry schedule (#80 AC5)", () => {
  const now = new Date("2026-12-08T03:00:00Z");
  it("retries 3 times after 1, 5 and 30 minutes, then gives up", () => {
    expect(RETRY_DELAYS_MINUTES).toEqual([1, 5, 30]);
    expect(MAX_DELIVERY_ATTEMPTS).toBe(4);
    expect(nextRetryAt(1, now)?.toISOString()).toBe("2026-12-08T03:01:00.000Z");
    expect(nextRetryAt(2, now)?.toISOString()).toBe("2026-12-08T03:05:00.000Z");
    expect(nextRetryAt(3, now)?.toISOString()).toBe("2026-12-08T03:30:00.000Z");
    expect(nextRetryAt(4, now)).toBeNull();
  });
  it("refuses an attempt number below 1", () => {
    expect(() => nextRetryAt(0, now)).toThrow();
  });
  it("leaves channel retries to the worker, not pg-boss", () => {
    // pg-boss only retries an unexpected handler error; channel failures are re-queued by the worker.
    expect("retryBackoff" in QUEUES[DELIVER_QUEUE]).toBe(false);
    expect(QUEUES[DELIVER_QUEUE].policy).toBe("stately");
  });
});

describe("sending rules (#80 AC2–AC4)", () => {
  const rules: MessageRules = { enabled: true, sendingMode: "automatic", timeZone: "Asia/Ho_Chi_Minh", quietUntil: null };
  const ok: MessageRecipientFacts = {
    phone: "0100000001",
    linked: true,
    inBranch: true,
    recipientAllowed: true,
    messageRecipient: "parent",
    messagesConsent: "granted",
  };
  const until = new Date("2026-12-09T00:00:00Z");

  it("delivers when every rule passes", () => {
    expect(decideRules("absent_notice", rules, ok)).toEqual({ kind: "deliver" });
  });
  it("holds inside quiet hours until they end", () => {
    expect(decideRules("absent_notice", { ...rules, quietUntil: until }, ok)).toEqual({ kind: "hold", until });
  });
  it("an answer to a parent who just wrote is not held (#136); every other rule still applies", () => {
    const quiet = { ...rules, quietUntil: until };
    expect(decideRules("absence_follow_up", quiet, ok, false, true)).toEqual({ kind: "deliver" });
    expect(decideRules("absence_follow_up", quiet, ok, false, false)).toEqual({ kind: "hold", until });
    expect(decideRules("absence_follow_up", quiet, { ...ok, messagesConsent: "withdrawn" }, false, true)).toEqual({ kind: "skip", status: "skipped_no_consent" });
    expect(decideRules("absence_confirmation", { ...quiet, sendingMode: "staff_approval" }, ok, false, true)).toEqual({ kind: "approval" });
  });
  it("skips without consent, also when withdrawn; the consent request is exempt", () => {
    expect(decideRules("absent_notice", rules, { ...ok, messagesConsent: null })).toEqual({ kind: "skip", status: "skipped_no_consent" });
    expect(decideRules("lesson_report_ready", rules, { ...ok, messagesConsent: "withdrawn" })).toEqual({
      kind: "skip",
      status: "skipped_no_consent",
    });
    expect(decideRules("consent_request", rules, { ...ok, messagesConsent: null })).toEqual({ kind: "deliver" });
    // after a withdrawal the consent request is skipped too (ADR 0010 §5)
    expect(decideRules("consent_request", rules, { ...ok, messagesConsent: "withdrawn" })).toEqual({
      kind: "skip",
      status: "skipped_no_consent",
    });
  });
  it("a switched-off type is skipped before anything else", () => {
    const bad = { ...ok, linked: false, messagesConsent: null };
    expect(decideRules("absent_notice", { ...rules, enabled: false }, bad)).toEqual({ kind: "skip", status: "skipped_disabled" });
    expect(decideRules("absent_notice", { ...rules, enabled: false, sendingMode: "staff_approval" }, ok)).toEqual({ kind: "skip", status: "skipped_disabled" });
  });
  it("approval comes after recipient, consent and address (#130): a message that would be skipped or fail never waits", () => {
    const approval = { ...rules, sendingMode: "staff_approval" as const };
    expect(decideRules("absent_notice", approval, ok)).toEqual({ kind: "approval" });
    expect(decideRules("absent_notice", approval, { ...ok, linked: false })).toEqual({ kind: "fail", error: "not_linked" });
    expect(decideRules("absent_notice", approval, { ...ok, recipientAllowed: false })).toEqual({ kind: "fail", error: "recipient_not_allowed" });
    expect(decideRules("absent_notice", approval, { ...ok, messagesConsent: null })).toEqual({ kind: "skip", status: "skipped_no_consent" });
    expect(decideRules("absent_notice", approval, { ...ok, phone: null })).toEqual({ kind: "fail", error: "no_address" });
    // a consent request needs no consent but still waits when its type needs approval
    expect(decideRules("consent_request", approval, { ...ok, messagesConsent: null })).toEqual({ kind: "approval" });
  });
  it("approval comes before quiet hours; an approved message is not held again but keeps the other rules", () => {
    const approval = { ...rules, sendingMode: "staff_approval" as const, quietUntil: until };
    expect(decideRules("absent_notice", approval, ok)).toEqual({ kind: "approval" });
    expect(decideRules("absent_notice", approval, ok, true)).toEqual({ kind: "hold", until });
    expect(decideRules("absent_notice", { ...approval, quietUntil: null }, ok, true)).toEqual({ kind: "deliver" });
    expect(decideRules("absent_notice", approval, { ...ok, messagesConsent: "withdrawn" }, true)).toEqual({ kind: "skip", status: "skipped_no_consent" });
  });
  it("the mode and switch filed with the message win over today's settings (#130 AC3); rows filed before 0143 use today's", () => {
    const today = { ...rules, sendingMode: "automatic" as const, enabled: true };
    expect(filedRules(today, { ruleSendingMode: "staff_approval", ruleEnabled: true })).toMatchObject({ sendingMode: "staff_approval", enabled: true });
    expect(filedRules(today, { ruleSendingMode: "automatic", ruleEnabled: false })).toMatchObject({ sendingMode: "automatic", enabled: false });
    const later = { ...rules, sendingMode: "staff_approval" as const, enabled: false };
    expect(filedRules(later, { ruleSendingMode: null, ruleEnabled: null })).toMatchObject({ sendingMode: "staff_approval", enabled: false });
    expect(filedRules(later, { ruleSendingMode: "automatic", ruleEnabled: true })).toMatchObject({ sendingMode: "automatic", enabled: true });
  });
  it("fails for a recipient no longer valid, before consent and quiet hours", () => {
    const quiet = { ...rules, quietUntil: until };
    expect(decideRules("absent_notice", quiet, { ...ok, linked: false })).toEqual({ kind: "fail", error: "not_linked" });
    expect(decideRules("absent_notice", quiet, { ...ok, inBranch: false })).toEqual({ kind: "fail", error: "not_linked" });
    expect(decideRules("absent_notice", quiet, { ...ok, recipientAllowed: false, messagesConsent: null })).toEqual({
      kind: "fail",
      error: "recipient_not_allowed",
    });
    expect(decideRules("absent_notice", quiet, { ...ok, phone: null })).toEqual({ kind: "fail", error: "no_address" });
  });
});

/** Values app_message_render_values returns for each type (0033; architecture.md). */
function renderValuesFor(type: MessageType): RenderValues {
  const none: RenderValues = {
    relatedOk: true,
    cancelled: false,
    centerName: "Trung tâm Mẫu A",
    studentName: null,
    className: null,
    branchName: null,
    sessionStartsAt: null,
    previousStartsAt: null,
    dueDate: null,
    absenceFrom: null,
    absenceTo: null,
    courseName: null,
    amountDueVnd: null,
    paymentDueDate: null,
    sessionsLeft: null,
    classSessionId: null,
    portalAccountId: null,
    changeKind: null,
    changeCount: null,
    roomName: null,
    previousClassName: null,
  };
  const student = { studentName: "Lê Thu Hà (Mẫu)" };
  const session = { className: "A1-01 (Mẫu)", sessionStartsAt: "2026-12-10T11:00:00Z" };
  switch (type) {
    case "absent_notice":
      return { ...none, ...student, ...session };
    case "absence_confirmation":
      return { ...none, ...student, absenceFrom: "2026-12-10", absenceTo: "2026-12-11" };
    case "lesson_report_ready":
      return { ...none, ...student, ...session };
    case "homework_reminder":
      return { ...none, ...student, className: session.className, dueDate: "2026-12-14", exerciseCount: 2, exerciseTitles: ["Unit 3 (Mẫu)", "Unit 4 (Mẫu)"] };
    case "payment_reminder":
    case "overdue_reminder":
      return { ...none, ...student, courseName: "Tiếng Anh thiếu nhi A1 (Mẫu)", amountDueVnd: 1_500_000, paymentDueDate: "2026-12-15" };
    case "renewal_reminder":
      return {
        ...none,
        ...student,
        courseName: "Tiếng Anh thiếu nhi A1 (Mẫu)",
        sessionsLeft: 3,
        nextCourseName: "Tiếng Anh thiếu nhi A2 (Mẫu)",
        amountDueVnd: 4_500_000,
        offerFrom: "2026-12-10",
        offerTo: "2026-12-20",
      };
    case "makeup_confirmation":
    case "makeup_reminder":
    case "trial_confirmation":
      return { ...none, ...student, ...session, branchName: "Quận 1 (Mẫu)" };
    case "schedule_change":
      return { ...none, ...student, ...session, previousStartsAt: "2026-12-09T11:00:00Z", changeKind: "moved", changeCount: 1 };
    case "consent_request":
    case "zalo_follow_invite":
      return { ...none, ...student };
    case "class_change":
      return { ...none, ...student, ...session, branchName: "Quận 1 (Mẫu)", previousClassName: "A0-02 (Mẫu)" };
    case "absence_follow_up":
      return { ...none, ...student };
  }
}

describe("template values from the render read (#80 AC7)", () => {
  const ctx = { recipientKind: "guardian" as const, timeZone: "Asia/Ho_Chi_Minh", params: {}, link: null };

  it("formats session times in the tenant's time zone and dates as dd/MM/yyyy", () => {
    const v = templateValues(renderValuesFor("absent_notice"), ctx);
    expect(v.ngay).toBe("10/12/2026");
    expect(v.gio).toBe("18:00");
    expect(v.loi_chao).toBe(GREETINGS.guardian);
    expect(templateValues(renderValuesFor("absent_notice"), { ...ctx, recipientKind: "student" }).loi_chao).toBe(GREETINGS.student);
    const a = templateValues(renderValuesFor("absence_confirmation"), ctx);
    expect([a.tu_ngay, a.den_ngay]).toEqual(["10/12/2026", "11/12/2026"]);
  });

  it("formats money as whole đồng and counts as numbers", () => {
    const v = templateValues({ ...renderValuesFor("payment_reminder"), amountDueVnd: 1_500_000 }, ctx);
    expect(v.so_tien).toBe("1.500.000\u00a0₫");
    expect(templateValues(renderValuesFor("renewal_reminder"), ctx).so_buoi).toBe("3");
  });

  // Per type and channel: which built-in texts render from the values the database returns.
  // Without a link, Zalo texts with {lien_ket} cannot render (they go by SMS). The two tuition
  // reminders (#119) carry the link to the portal's payments; their SMS has none.
  const NOT_RENDERED: Partial<Record<MessageType, { zalo: string; sms: string | null }>> = {
    lesson_report_ready: { zalo: "lien_ket", sms: null },
    homework_reminder: { zalo: "lien_ket", sms: null },
    makeup_confirmation: { zalo: "lien_ket", sms: null },
    consent_request: { zalo: "lien_ket", sms: null },
    payment_reminder: { zalo: "lien_ket", sms: null },
    overdue_reminder: { zalo: "lien_ket", sms: null },
    renewal_reminder: { zalo: "lien_ket", sms: null },
    schedule_change: { zalo: "lien_ket", sms: null },
    class_change: { zalo: "lien_ket", sms: null },
    // Filled from message.params by the job (#136).
    absence_follow_up: { zalo: "thong_tin_thieu", sms: "thong_tin_thieu" },
    // Made by the worker right before sending (#137).
    zalo_follow_invite: { zalo: "lien_ket_zalo", sms: null },
  };
  it.each(MESSAGE_TYPES)("%s renders as expected from its values", (type) => {
    const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === type)!;
    expect(src.relatedType).toBe(MESSAGE_RELATED_TYPE_OF[type]);
    const values = templateValues(renderValuesFor(type), ctx);
    for (const channel of ["zalo", "sms"] as const) {
      const body = src[channel];
      if (body === null) continue;
      const r = renderMessage(body, values);
      const missing = NOT_RENDERED[type]?.[channel] ?? null;
      if (missing) {
        expect(r, `${type} ${channel}`).toEqual({ ok: false, error: "value_missing", param: missing });
      } else {
        expect(r.ok, `${type} ${channel}`).toBe(true);
        if (r.ok) {
          expect(r.text).not.toMatch(/[{}]/);
          expect(r.text).toContain("Trung tâm Mẫu A");
        }
      }
    }
  });

  describe("schedule change texts per kind (#139)", () => {
    const zalo = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === "schedule_change")!;
    const base = renderValuesFor("schedule_change");
    const link = "https://mau-a.example.com/l/Xy7mau";
    const text = (v: Partial<RenderValues>, channel: "zalo" | "sms" = "zalo") => {
      const r = renderMessage(zalo[channel]!, templateValues({ ...base, ...v }, { ...ctx, link }));
      if (!r.ok) throw new Error(`${r.error} ${r.param}`);
      return r.text;
    };
    // Times in Asia/Ho_Chi_Minh (UTC+7): 11:00Z is 18:00, 10:30Z is 17:30.
    it("moved: the new time is the session's, the old one is in the phrase", () => {
      const t = text({ sessionStartsAt: "2026-12-10T10:30:00Z" });
      expect(t).toContain("Buổi học lớp A1-01 (Mẫu) lúc 17:30 ngày 10/12/2026: đã dời từ 18:00 ngày 09/12.");
      expect(text({ sessionStartsAt: "2026-12-10T10:30:00Z" }, "sms")).toContain("lúc 17:30 ngày 10/12/2026: đã dời từ 18:00 ngày 09/12.");
    });
    it("cancelled: no new time, the old time is the session's", () => {
      const t = text({ changeKind: "cancelled", sessionStartsAt: null, previousStartsAt: "2026-12-09T11:00:00Z" });
      expect(t).toContain("lúc 18:00 ngày 09/12/2026: đã hủy.");
    });
    it("added: no old time, the new time is the session's", () => {
      const t = text({ changeKind: "added", previousStartsAt: null, sessionStartsAt: "2026-12-10T10:30:00Z" });
      expect(t).toContain("lúc 17:30 ngày 10/12/2026: buổi học thêm.");
    });
    it("room and teacher: same time", () => {
      expect(text({ changeKind: "room", roomName: "Phòng 2 (Mẫu)" })).toContain("lúc 18:00 ngày 10/12/2026: đổi phòng học.");
      expect(text({ changeKind: "teacher" }, "sms")).toContain("lúc 18:00 ngày 10/12/2026: đổi giáo viên.");
    });
    it("more sessions: the phrase says how many others, within 30 characters", () => {
      const v = (kind: string, count: number) => templateValues({ ...base, changeKind: kind, changeCount: count }, { ...ctx, link });
      expect(v("moved", 3).thay_doi).toBe("đã dời và 2 buổi khác");
      expect(v("moved", 3).so_thay_doi_khac).toBe("2");
      expect(v("moved", 1).so_thay_doi_khac).toBe("0");
      for (const kind of ["moved", "cancelled", "added", "room", "teacher"]) {
        for (const count of [1, 2, 99, 100, 500]) expect([...v(kind, count).thay_doi!].length, `${kind} ${count}`).toBeLessThanOrEqual(30);
      }
      expect(v("teacher", 500).thay_doi).toBe("đổi giáo viên và 99+ buổi khác");
    });
    it("a class save (#399): one phrase per kind, within 30 characters, never a count of other sessions", () => {
      const v = (kind: string, count: number) => templateValues({ ...base, previousStartsAt: null, changeKind: kind, changeCount: count }, { ...ctx, link });
      const phrases = Object.fromEntries(["class_schedule", "class_start", "class_room", "class_teacher", "class_several"].map((k) => [k, v(k, 1).thay_doi!]));
      expect(phrases).toEqual({
        class_schedule: "theo lịch học hằng tuần mới",
        class_start: "theo ngày khai giảng mới",
        class_room: "đổi phòng học từ buổi này",
        class_teacher: "đổi giáo viên từ buổi này",
        class_several: "đổi thông tin lớp từ buổi này",
      });
      for (const p of Object.values(phrases)) expect([...p].length, p).toBeLessThanOrEqual(30);
      expect(v("class_room", 1).so_thay_doi_khac).toBe("0");
      expect(text({ previousStartsAt: null, changeKind: "class_start" })).toContain("lúc 18:00 ngày 10/12/2026: theo ngày khai giảng mới.");
    });
    it("exposes the room, and nothing for other types", () => {
      expect(templateValues({ ...base, roomName: "Phòng 2 (Mẫu)" }, ctx).phong).toBe("Phòng 2 (Mẫu)");
      const other = templateValues(renderValuesFor("absent_notice"), ctx);
      expect([other.thay_doi, other.phong, other.so_thay_doi_khac]).toEqual([null, null, null]);
      expect(other.ngay).toBe("10/12/2026");
    });
    it("an unknown kind has no phrase: value_missing, never a guess", () => {
      const r = renderMessage(zalo.sms!, templateValues({ ...base, changeKind: "other" }, ctx));
      expect(r).toEqual({ ok: false, error: "value_missing", param: "thay_doi" });
    });
  });

  it("puts the link in the Zalo text when there is one", () => {
    const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === "lesson_report_ready")!;
    const r = renderMessage(src.zalo, templateValues(renderValuesFor("lesson_report_ready"), { ...ctx, link: "https://mau-a.example.com/portal" }));
    expect(r.ok && r.text).toContain("Xem báo cáo buổi học: https://mau-a.example.com/portal");
    expect(r.ok && r.text).toContain("lớp A1-01 (Mẫu) ngày 10/12/2026");
  });

  it("puts the portal link in the two tuition reminders' Zalo text and none in their SMS (#119)", () => {
    for (const type of ["payment_reminder", "overdue_reminder"] as const) {
      const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === type)!;
      const v = templateValues(renderValuesFor(type), { ...ctx, link: "https://mau-a.example.com/portal" });
      const z = renderMessage(src.zalo, v);
      expect(z.ok && z.text).toContain("Xem chi tiết học phí: https://mau-a.example.com/portal");
      expect(z.ok && z.text).toContain("1.500.000");
      const sms = renderMessage(src.sms!, v);
      expect(sms.ok && sms.text).not.toContain("http");
    }
  });

  describe("renewal reminder (#128)", () => {
    const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === "renewal_reminder")!;
    const link = "https://mau-a.example.com/portal";
    const text = (over: Partial<RenderValues>, channel: "zalo" | "sms" = "zalo") => {
      const r = renderMessage(src[channel]!, templateValues({ ...renderValuesFor("renewal_reminder"), ...over }, { ...ctx, link }));
      return r.ok ? r.text : r;
    };

    it("names the next course, the amount and the offer period, with the portal link in Zalo only", () => {
      const z = text({});
      expect(z).toContain("còn lại 3 buổi");
      expect(z).toContain("Khóa học tiếp theo: Tiếng Anh thiếu nhi A2 (Mẫu)");
      expect(z).toContain("4.500.000");
      expect(z).toContain("áp dụng đến hết ngày 20/12/2026");
      expect(z).toContain(link);
      expect(text({}, "sms")).not.toContain("http");
    });
    it("says where the window opens when it has not opened yet, and the plain price without an offer", () => {
      expect(text({ offerOpensLater: true })).toContain("áp dụng từ 10/12 đến 20/12/2026");
      expect(text({ offerFrom: null, offerTo: null })).toContain("theo bảng học phí hiện hành");
    });
    it("reads for a course sold by months (no sessions left): the last day instead", () => {
      const z = text({ sessionsLeft: null, courseEndsOn: "2026-12-31" });
      expect(z).toContain("kết thúc ngày 31/12/2026");
    });
    it("cannot render without an offer (value_missing), and a job's params cannot fill the offer", () => {
      expect(text({ nextCourseName: null, amountDueVnd: null })).toMatchObject({ ok: false, error: "value_missing" });
      const v = templateValues({ ...renderValuesFor("renewal_reminder"), nextCourseName: null, amountDueVnd: null }, {
        ...ctx,
        params: { ten_khoa_hoc_tiep: "Khác", han_uu_dai: "x", thoi_han_khoa: "y" },
      });
      expect(v.ten_khoa_hoc_tiep).toBeNull();
      expect(v.han_uu_dai).toBeNull();
      expect(v.thoi_han_khoa).toBe("còn lại 3 buổi");
    });
  });

  it("lets a system job's params fill gaps only, never names, the greeting or the link", () => {
    const v = templateValues({ ...renderValuesFor("payment_reminder"), amountDueVnd: null, paymentDueDate: null }, {
      ...ctx,
      params: { so_tien: "1.500.000 ₫", han_dong: "15/12/2026", ten_trung_tam: "Khác", lien_ket: "https://evil.example", loi_chao: "x", so_buoi: 3 },
    });
    expect(v.so_tien).toBe("1.500.000 ₫");
    expect(v.han_dong).toBe("15/12/2026");
    expect(v.ten_trung_tam).toBe("Trung tâm Mẫu A");
    expect(v.lien_ket).toBeNull();
    expect(v.loi_chao).toBe(GREETINGS.guardian);
    expect(v.so_buoi).toBeNull(); // not a string
  });

  it("reports an unknown placeholder of an override as value_missing", () => {
    expect(renderMessage("{ten_hoc_vien} {khong_co}", { ten_hoc_vien: "A" })).toEqual({ ok: false, error: "value_missing", param: "khong_co" });
  });
});

describe("channels (#80 AC1, AC5, AC7)", () => {
  it("delivers Zalo first, then SMS, through the fake channel at no cost", async () => {
    const chans = getQueueChannels({ MESSAGE_CHANNEL: "fake" });
    expect(chans.map((c) => [c.name, c.route])).toEqual([
      ["fake", "zalo"],
      ["fake", "sms"],
    ]);
    const r = await chans[0].send({ tenantId: T, messageId: M, phone: "0100000001", text: "x", zaloTemplateId: null, params: {}, zaloUserId: null });
    expect(r).toMatchObject({ ok: true, costVnd: 0 });
    expect(r.ok && r.providerMessageId).toMatch(/^fake-zalo-/);
    expect(getQueueChannels({ MESSAGE_CHANNEL: null })).toEqual([]);
  });
  it("treats a refusal as permanent (fallback to SMS) and a send failure as retryable", () => {
    expect([...PERMANENT_CHANNEL_ERRORS].sort()).toEqual(["channel_not_configured", "fake_phone_refused", "invalid_phone", "rejected", "template_missing"]);
    // A refused login and an unknown outcome end the message: no retry, no SMS (ADR 0020 §5).
    expect([...TERMINAL_CHANNEL_ERRORS].sort()).toEqual(["channel_auth_failed", "send_unknown"]);
    for (const e of TERMINAL_CHANNEL_ERRORS) expect(PERMANENT_CHANNEL_ERRORS.has(e)).toBe(false);
    expect(PERMANENT_CHANNEL_ERRORS.has("send_failed")).toBe(false);
    expect(createFakeQueueChannel("sms").route).toBe("sms");
  });
});

describe("Zalo channel selection (#81, ADR 0020 §1)", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const all = { ZALO_APP_ID: "fake-app", ZALO_APP_SECRET: "fake-secret", CHANNEL_CREDENTIAL_KEY: key };

  it("is disabled without its settings: fake channels outside production, none in production, one log line", () => {
    const log = vi.fn();
    expect(getQueueChannels({ MESSAGE_CHANNEL: "zalo", DEPLOY_ENV: "staging" }, { log }).map((c) => [c.name, c.route])).toEqual([
      ["fake", "zalo"],
      ["fake", "sms"],
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/Zalo is disabled/);
    const prod = vi.fn();
    expect(getQueueChannels({ MESSAGE_CHANNEL: "zalo", DEPLOY_ENV: "production" }, { log: prod })).toEqual([]);
    expect(prod).toHaveBeenCalledTimes(1);
  });

  it("uses Zalo then the fake SMS outside production, Zalo alone in production, and keeps the login alive", () => {
    const log = vi.fn();
    const dev = buildChannelSet({ MESSAGE_CHANNEL: "zalo", DEPLOY_ENV: "development", ...all }, { log });
    expect(dev.channels.map((c) => [c.name, c.route])).toEqual([
      ["zalo", "zalo"],
      ["fake", "sms"],
    ]);
    expect(dev.keepAlive).toBeTypeOf("function");
    expect(log).not.toHaveBeenCalled();
    expect(getQueueChannels({ MESSAGE_CHANNEL: "zalo", DEPLOY_ENV: "production", ...all }).map((c) => c.name)).toEqual(["zalo"]);
  });

  it("refuses a partial set without printing a value", () => {
    expect(() => buildChannelSet({ MESSAGE_CHANNEL: "zalo", ZALO_APP_ID: "fake-app" })).toThrow(/together/);
  });

  it("never logs a secret", () => {
    const log = vi.fn();
    buildChannelSet({ MESSAGE_CHANNEL: "zalo", ...all }, { log });
    buildChannelSet({ MESSAGE_CHANNEL: "zalo" }, { log });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/fake-secret|fake-app/);
  });
});

describe("job payloads hold { tenantId, messageId } only (ADR 0011 §1)", () => {
  it("builds and reads exactly the two ids", () => {
    expect(Object.keys(deliverPayload(T, M)).sort()).toEqual([...DELIVER_PAYLOAD_KEYS].sort());
    expect(parseDeliverPayload({ tenantId: T, messageId: M })).toEqual({ tenantId: T, messageId: M });
    expect(parseDeliverPayload({ tenantId: T, messageId: M, phone: "0100000001" })).toBeNull();
    expect(parseDeliverPayload({ tenantId: T })).toBeNull();
    expect(parseDeliverPayload({ tenantId: "x", messageId: M })).toBeNull();
    expect(() => deliverPayload(T, "not-a-uuid")).toThrow();
  });
  it("sends the rebuilt payload, keyed by the message id, on the caller's transaction", async () => {
    const send = vi.fn(async () => "job-id");
    const sender = bossJobSender(() => ({ send }) as never);
    const extra = { tenantId: T, messageId: M, text: "secret" } as unknown as ReturnType<typeof deliverPayload>;
    const startAfter = new Date("2026-12-09T00:00:00Z");
    await sender.sendDeliver({ execute: vi.fn() } as unknown as Tx, extra, startAfter);
    expect(send).toHaveBeenCalledTimes(1);
    const [queue, data, options] = send.mock.calls[0] as unknown as [string, object, Record<string, unknown>];
    expect(queue).toBe(DELIVER_QUEUE);
    expect(data).toEqual({ tenantId: T, messageId: M });
    expect(options).toMatchObject({ singletonKey: M, startAfter });
    expect(options.db).toBeDefined();
  });
});

describe("enqueueMessage refuses what the actor may not file (ADR 0011 §3)", () => {
  const tx = {} as Tx; // never reached
  const jobs = { sendDeliver: vi.fn() };
  const user = (role: "teacher" | "accountant" | "hr" | "owner"): RequestContext => ({ tenantId: T, userId: M, role, branchIds: [] });
  const input = {
    type: "absent_notice" as const,
    branchId: M,
    studentId: M,
    recipient: { kind: "student" as const },
    relatedId: M,
  };
  it.each([
    ["accountant", input, "type_not_allowed"],
    ["hr", input, "type_not_allowed"],
    ["teacher", { ...input, recipient: { kind: "guardian" as const, guardianId: M } }, "guardian_recipient_not_allowed"],
    ["owner", { ...input, occasion: "d7" }, "system_only_fields"],
    // #313: only a trial confirmation names its booking, and only as the place's id.
    ["owner", { ...input, occasion: "0".repeat(32) }, "system_only_fields"],
    ["owner", { ...input, type: "trial_confirmation", occasion: "d7" }, "system_only_fields"],
    ["owner", { ...input, params: { so_tien: "1" } }, "system_only_fields"],
  ] as const)("%s: %o → %s", async (role, i, reason) => {
    await expect(enqueueMessage(tx, user(role), i, jobs)).rejects.toMatchObject({ reason });
  });
  it("refuses anonymous contexts", async () => {
    await expect(
      enqueueMessage(tx, { actorType: "anonymous", tenantId: T, userId: null, role: null, branchIds: [] }, input, jobs),
    ).rejects.toBeInstanceOf(EnqueueRefusedError);
    expect(jobs.sendDeliver).not.toHaveBeenCalled();
  });
});

describe("sweep of all tenants (ADR 0011 §1)", () => {
  it("goes on with the next tenant after one tenant's error, reporting only its id and error class", async () => {
    const T2 = "00000000-0000-4000-8000-0000000000a2";
    const T3 = "00000000-0000-4000-8000-0000000000a3";
    class BrokenRowError extends Error {}
    const errors: [string, string][] = [];
    const swept: string[] = [];
    const total = await sweepTenants(
      [T, T2, T3],
      async (tenantId) => {
        swept.push(tenantId);
        if (tenantId === T2) throw new BrokenRowError("select ... where phone = '0100000001'");
        return 2;
      },
      (tenantId, name) => errors.push([tenantId, name]),
    );
    expect(swept).toEqual([T, T2, T3]);
    expect(total).toBe(4);
    expect(errors).toEqual([[T2, "BrokenRowError"]]);
  });
});

describe("per-recipient rate check (ADR 0011 §3, #230)", () => {
  it("refuses once the phone already had the cap within the window", () => {
    const rate = { maxPerRecipient: 20, windowHours: 24 };
    expect(rateLimited({ ...rate, recentCount: 0 })).toBe(false);
    expect(rateLimited({ ...rate, recentCount: 19 })).toBe(false);
    expect(rateLimited({ ...rate, recentCount: 20 })).toBe(true);
    expect(rateLimited({ ...rate, recentCount: 25 })).toBe(true);
    expect(rateLimited({ recentCount: 0, maxPerRecipient: 1, windowHours: 1 })).toBe(false);
    expect(rateLimited({ recentCount: 1, maxPerRecipient: 1, windowHours: 1 })).toBe(true);
  });
});

describe("staff message queue (issue #178)", () => {
  it("is a stately queue like the family one", async () => {
    const q = await import("./queues");
    expect(q.QUEUES[q.STAFF_MESSAGE_DELIVER_QUEUE].policy).toBe("stately");
    expect("retryBackoff" in q.QUEUES[q.STAFF_MESSAGE_DELIVER_QUEUE]).toBe(false);
  });

  it("accepts exactly { tenantId, staffMessageId }", async () => {
    const q = await import("./queues");
    const t = "00000000-0000-4000-8000-000000000001";
    const m = "00000000-0000-4000-8000-000000000002";
    expect(q.parseStaffMessagePayload({ tenantId: t, staffMessageId: m })).toEqual({ tenantId: t, staffMessageId: m });
    expect(q.parseStaffMessagePayload({ tenantId: t, staffMessageId: m, to: "a@b.c" })).toBeNull();
    expect(q.parseStaffMessagePayload({ tenantId: t, messageId: m })).toBeNull();
    expect(() => q.staffMessagePayload(t, "not-a-uuid")).toThrow();
  });
});

describe("data export queues (issue #181)", () => {
  it("the build job takes exactly { tenantId, exportId, requestedBy }, ids only, and is retried twice", async () => {
    const q = await import("./queues");
    const t = "00000000-0000-4000-8000-000000000001";
    const e = "00000000-0000-4000-8000-000000000002";
    const u = "00000000-0000-4000-8000-000000000003";
    expect(q.parseDataExportPayload({ tenantId: t, exportId: e, requestedBy: u })).toEqual({ tenantId: t, exportId: e, requestedBy: u });
    expect(q.parseDataExportPayload({ tenantId: t, exportId: e, requestedBy: u, to: "a@b.c" })).toBeNull();
    expect(q.parseDataExportPayload({ tenantId: t, exportId: e })).toBeNull();
    expect(() => q.dataExportPayload(t, e, "not-a-uuid")).toThrow();
    expect(q.QUEUES[q.DATA_EXPORT_BUILD_QUEUE].retryLimit).toBe(2);
    expect(q.DATA_EXPORT_BUILD_QUEUE).toBe("data_export.build");
  });

  it("the cleanup job runs hourly", async () => {
    const q = await import("./queues");
    expect(q.DATA_EXPORT_CLEANUP_QUEUE).toBe("data_export.cleanup");
    expect(q.DATA_EXPORT_CLEANUP_CRON.split(" ").slice(1).join(" ")).toBe("* * * *");
    expect(q.DATA_EXPORT_STUCK_HOURS).toBe(6);
  });
});
