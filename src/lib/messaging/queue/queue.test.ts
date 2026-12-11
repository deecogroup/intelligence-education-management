import { describe, expect, it, vi } from "vitest";
import { MESSAGE_RELATED_TYPE_OF, MESSAGE_TYPES, type MessageType, type RequestContext, type Tx } from "@/db";
import { MESSAGE_TEMPLATE_SOURCES } from "@/lib/messaging/templates/catalog";
import { GREETINGS } from "@/lib/messaging/templates/params";
import { MAX_DELIVERY_ATTEMPTS, RETRY_DELAYS_MINUTES, nextRetryAt } from "./backoff";
import { PERMANENT_CHANNEL_ERRORS, createFakeQueueChannel, getQueueChannels } from "./channels";
import { EnqueueRefusedError, enqueueMessage } from "./enqueue";
import { bossJobSender } from "./jobs";
import { DELIVER_PAYLOAD_KEYS, DELIVER_QUEUE, QUEUES, deliverPayload, parseDeliverPayload } from "./queues";
import { sweepTenants } from "./sweep";
import { decideRules, rateLimited, type MessageRecipientFacts, type MessageRules } from "./rules";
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
  it("skips without consent, also when withdrawn; the consent request is exempt", () => {
    expect(decideRules("absent_notice", rules, { ...ok, messagesConsent: null })).toEqual({ kind: "skip", status: "skipped_no_consent" });
    expect(decideRules("lesson_report_ready", rules, { ...ok, messagesConsent: "withdrawn" })).toEqual({
      kind: "skip",
      status: "skipped_no_consent",
    });
    expect(decideRules("consent_request", rules, { ...ok, messagesConsent: null })).toEqual({ kind: "deliver" });
  });
  it("a switched-off type is skipped and an approval type waits, before anything else", () => {
    const bad = { ...ok, linked: false, messagesConsent: null };
    expect(decideRules("absent_notice", { ...rules, enabled: false }, bad)).toEqual({ kind: "skip", status: "skipped_disabled" });
    expect(decideRules("absent_notice", { ...rules, sendingMode: "staff_approval" }, bad)).toEqual({ kind: "approval" });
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
      return { ...none, ...student, className: session.className, dueDate: "2026-12-14" };
    case "payment_reminder":
    case "overdue_reminder":
      return none;
    case "renewal_reminder":
      return { ...none, ...student, courseName: "Tiếng Anh thiếu nhi A1 (Mẫu)", sessionsLeft: 3 };
    case "makeup_confirmation":
    case "makeup_reminder":
    case "trial_confirmation":
      return { ...none, ...student, ...session, branchName: "Quận 1 (Mẫu)" };
    case "schedule_change":
      return { ...none, ...student, ...session };
    case "consent_request":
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
  // Without a link, Zalo texts with {lien_ket} cannot render (they go by SMS); payment and
  // overdue reminders have no amount until payment schedules exist; a schedule change has no
  // previous time until session moves are recorded (value_missing).
  const NOT_RENDERED: Partial<Record<MessageType, { zalo: string; sms: string | null }>> = {
    lesson_report_ready: { zalo: "lien_ket", sms: null },
    homework_reminder: { zalo: "lien_ket", sms: null },
    makeup_confirmation: { zalo: "lien_ket", sms: null },
    consent_request: { zalo: "lien_ket", sms: null },
    payment_reminder: { zalo: "ten_khoa_hoc", sms: "ten_khoa_hoc" },
    overdue_reminder: { zalo: "ten_khoa_hoc", sms: "ten_khoa_hoc" },
    schedule_change: { zalo: "gio_cu", sms: "gio_cu" },
  };
  it.each(MESSAGE_TYPES)("%s renders as expected from its values", (type) => {
    const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === type)!;
    expect(src.relatedType).toBe(MESSAGE_RELATED_TYPE_OF[type]);
    const values = templateValues(renderValuesFor(type), ctx);
    for (const channel of ["zalo", "sms"] as const) {
      const r = renderMessage(src[channel], values);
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

  it("puts the link in the Zalo text when there is one", () => {
    const src = MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === "lesson_report_ready")!;
    const r = renderMessage(src.zalo, templateValues(renderValuesFor("lesson_report_ready"), { ...ctx, link: "https://mau-a.example.com/portal" }));
    expect(r.ok && r.text).toContain("Xem báo cáo buổi học: https://mau-a.example.com/portal");
    expect(r.ok && r.text).toContain("lớp A1-01 (Mẫu) ngày 10/12/2026");
  });

  it("lets a system job's params fill gaps only, never names, the greeting or the link", () => {
    const v = templateValues(renderValuesFor("payment_reminder"), {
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
    const r = await chans[0].send({ tenantId: T, messageId: M, phone: "0100000001", text: "x", zaloTemplateId: null });
    expect(r).toMatchObject({ ok: true, costVnd: 0 });
    expect(r.ok && r.providerMessageId).toMatch(/^fake-zalo-/);
    expect(getQueueChannels({ MESSAGE_CHANNEL: null })).toEqual([]);
  });
  it("treats a refusal as permanent (fallback to SMS) and a send failure as retryable", () => {
    expect([...PERMANENT_CHANNEL_ERRORS].sort()).toEqual(["fake_phone_refused", "invalid_phone", "rejected"]);
    expect(PERMANENT_CHANNEL_ERRORS.has("send_failed")).toBe(false);
    expect(createFakeQueueChannel("sms").route).toBe("sms");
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
