import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MESSAGE_RELATED_TYPE_OF, MESSAGE_TYPES } from "@/db/schema";
import { formatVnd, parseVnd } from "@/lib/format/money";
import vi from "../../../../messages/vi.json";
import { DRAFT_MESSAGE_TYPES, MESSAGE_TEMPLATE_SOURCES, TEMPLATE_CHANNELS, hasSmsText, isSeededType } from "./catalog";
import { MESSAGES_DOCS_DIR, generatedDocs, generatedI18n, unexpectedMessageDocs } from "./generate";
import {
  SMS_MAX_CHARS,
  SMS_MAX_SEGMENTS,
  ZNS_MAX_BODY_CHARS,
  ZNS_MAX_BUTTON_LABEL_CHARS,
  ZNS_MAX_PARAM_CHARS,
  ZNS_MAX_URL_CHARS,
  smsSegments,
  znsChars,
  znsParts,
} from "./limits";
import { TEMPLATE_PARAMS, isTemplateParamName } from "./params";
import { placeholders, renderAtMaxLength, renderExample, strayBraces } from "./render";
import { desiredDefaults } from "./sync-plan";

const root = path.resolve(import.meta.dirname, "../../../..");
const sources = MESSAGE_TEMPLATE_SOURCES;
const texts = sources.flatMap((s) => TEMPLATE_CHANNELS.flatMap((c) => (s[c] === null ? [] : [{ s, channel: c, body: s[c] as string }])));
/** The types that go by Zalo only (no SMS text). */
const ZALO_ONLY = ["absence_follow_up", "zalo_follow_invite"];
/** A whole word, Vietnamese letters included (\b only knows ASCII letters). */
const word = (w: string) => new RegExp(`(?<!\\p{L})(${w})(?!\\p{L})`, "iu");
const label = (t: { s: { type: string }; channel: string }) => `${t.s.type}/${t.channel}`;

describe("message template catalog", () => {
  it("has one template per message type that has a text, plus the drafts (AC1)", () => {
    const seeded = sources.filter((s) => isSeededType(s.type)).map((s) => s.type);
    expect([...seeded].sort()).toEqual([...MESSAGE_TYPES].sort());
    expect(sources.filter((s) => !isSeededType(s.type)).map((s) => s.type)).toEqual([...DRAFT_MESSAGE_TYPES]);
    for (const d of DRAFT_MESSAGE_TYPES) expect(MESSAGE_TYPES as readonly string[]).not.toContain(d);
    expect(sources.filter((s) => s.sms === null).map((s) => s.type)).toEqual(ZALO_ONLY);
    for (const t of MESSAGE_TYPES) expect(hasSmsText(t), t).toBe(!ZALO_ONLY.includes(t));
    expect(new Set(sources.map((s) => s.i18nKey)).size).toBe(sources.length);
  });

  it("names the related record the database requires for each type", () => {
    for (const s of sources) {
      if (isSeededType(s.type)) expect(s.relatedType, s.type).toBe(MESSAGE_RELATED_TYPE_OF[s.type]);
    }
  });

  it("declares every parameter it uses, and uses every parameter it declares (AC2)", () => {
    for (const s of sources) {
      const used = new Set([...placeholders(s.zalo), ...placeholders(s.sms ?? "")]);
      expect([...used].sort(), s.type).toEqual([...s.params].sort());
      for (const p of s.params) expect(isTemplateParamName(p), `${s.type}: ${p}`).toBe(true);
    }
    for (const t of texts) expect(strayBraces(t.body), label(t)).toEqual([]);
  });

  it("fits the database constraints of message_template_default", () => {
    for (const row of desiredDefaults()) {
      expect(row.body.trim().length).toBeGreaterThan(0);
      expect(row.body.length).toBeLessThanOrEqual(2000);
      expect(row.parameters.length).toBeLessThanOrEqual(20);
      for (const p of row.parameters) expect(p).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
      expect(row.body.normalize("NFC")).toBe(row.body);
    }
    expect(desiredDefaults()).toHaveLength(MESSAGE_TYPES.length * 2 - ZALO_ONLY.length);
  });

  it("stays within the assumed Zalo ZNS limits with every parameter at its maximum", () => {
    for (const t of texts) {
      if (t.channel !== "zalo") continue;
      const { body, buttonLabel } = znsParts(t.body);
      expect(znsChars(renderAtMaxLength(body)), label(t)).toBeLessThanOrEqual(ZNS_MAX_BODY_CHARS);
      // A link is only ever the button: never inside a sentence of the body.
      expect(body, label(t)).not.toMatch(/\{lien_ket(_zalo)?\}/);
      if (buttonLabel !== null) {
        expect(placeholders(buttonLabel), label(t)).toEqual([]);
        expect(znsChars(buttonLabel), label(t)).toBeLessThanOrEqual(ZNS_MAX_BUTTON_LABEL_CHARS);
      }
    }
    expect(znsParts("A\nXem: {lien_ket}\nB")).toEqual({ body: "A\nB", buttonLabel: "Xem" });
    for (const [name, p] of Object.entries(TEMPLATE_PARAMS)) {
      expect(p.maxLength, name).toBeLessThanOrEqual(p.kind === "link" ? ZNS_MAX_URL_CHARS : ZNS_MAX_PARAM_CHARS);
      expect([...p.example].length, name).toBeLessThanOrEqual(p.maxLength);
    }
  });

  it("stays within 4 UCS-2 SMS segments with every parameter at its maximum", () => {
    for (const t of texts) {
      if (t.channel !== "sms") continue;
      const max = renderAtMaxLength(t.body);
      expect(max.length, label(t)).toBeLessThanOrEqual(SMS_MAX_CHARS);
      expect(smsSegments(max), label(t)).toBeLessThanOrEqual(SMS_MAX_SEGMENTS);
      expect(t.body, `${label(t)}: one paragraph`).not.toContain("\n");
    }
  });

  it("formats example values per the glossary: money with formatVnd, dates dd/MM/yyyy, times HH:mm (AC3)", () => {
    for (const [name, p] of Object.entries(TEMPLATE_PARAMS)) {
      const ex = p.example;
      if (p.kind === "money") expect(ex, name).toBe(formatVnd(parseVnd(ex.replace(/\s*₫$/u, ""))!));
      if (p.kind === "date") expect(ex, name).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      if (p.kind === "time") expect(ex, name).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      if (p.kind === "date_range") expect(ex, name).toMatch(/^\d{2}\/\d{2} – \d{2}\/\d{2}\/\d{4}$/);
      if (p.kind === "count") expect(ex, name).toMatch(/^\d+$/);
      if (p.kind === "percent") expect(ex, name).toMatch(/^\d+(,\d+)?%$/);
    }
    expect(TEMPLATE_PARAMS.so_tien.example).toBe(formatVnd(1_500_000));
    // Amounts come only from parameters: no amount, currency or price is written into a text.
    for (const t of texts) expect(t.body, label(t)).not.toMatch(/\d|₫|\bđ\b|VND/u);
  });

  it("uses generated, obviously fake examples and no phone numbers (AC4)", () => {
    for (const [name, p] of Object.entries(TEMPLATE_PARAMS)) {
      if (p.kind === "name") expect(p.example, name).toMatch(/Mẫu/);
      if (p.kind === "link") expect(new URL(p.example).hostname, name).toMatch(/\.example\.com$/);
      expect(p.example.replace(/[ .\-\u00a0]/g, ""), name).not.toMatch(/(\+?84|0)\d{8,}/);
    }
    for (const t of texts) {
      const example = renderExample(t.body);
      // No phone number: 9 or more digits in a row (spaces, dots or dashes between them).
      expect(example.replace(/[ .\- ]/g, ""), label(t)).not.toMatch(/(\+?84|0)\d{8,}/);
    }
  });

  it("uses glossary terms, not the words the glossary says to avoid", () => {
    const avoid = [
      /giáo trình/i, // syllabus is "chương trình học"
      /khoá/i, // spelling: khóa
      /BTVN/,
      /\bOTP\b/,
      /deadline/i,
      word("bé"),
      word("con"),
      /đăng ký học/i, // enrolment: ghi danh
      /tiền học/i,
      /buổi bù/i,
      /đi muộn/i,
      /nhận xét buổi học/i,
      /xin phép/i,
      /khuyến mãi|\bKM\b/i,
      /portal|template/i,
      /còn nợ|dư nợ/i,
      word("anh|chị|thầy|cô|em"), // never guess gender
      /!/, // no exclamation marks
    ];
    for (const t of texts) for (const re of avoid) expect(t.body, `${label(t)} ${re}`).not.toMatch(re);
  });

  it("addresses families per the copy guidelines (Q10 default)", () => {
    for (const s of sources) {
      if (s.audience === "guardian_or_student") expect(s.zalo.split("\n")[0], s.type).toBe("{loi_chao}");
      if (s.audience === "guardian") expect(s.zalo.split("\n")[0], s.type).toBe("Kính gửi Quý phụ huynh,");
      if (s.audience !== "owner") {
        expect(s.zalo, s.type).toMatch(/\nTrân trọng,\n\{ten_trung_tam\}$/);
        if (s.sms !== null) expect(s.sms, s.type).toMatch(/^\{ten_trung_tam\}: /);
        // The question about an absence may be asking which student, so it names none (ADR 0030); the
        // invitation to follow on Zalo names the center only (ADR 0029 §7).
        if (s.type === "absence_follow_up" || s.type === "zalo_follow_invite") expect(s.params).not.toContain("ten_hoc_vien");
        else expect(`${s.zalo}\n${s.sms}`, s.type).toMatch(/học viên \{ten_hoc_vien\}/i);
      }
      // A text sent to a guardian or the student addresses neither after the greeting.
      if (s.audience === "guardian_or_student") {
        expect(`${s.zalo}\n${s.sms}`, s.type).not.toMatch(word("phụ huynh|bạn"));
      }
    }
  });

  it("keeps the generated docs and i18n keys in step with the catalog (AC5)", () => {
    for (const [rel, content] of generatedDocs()) {
      expect(readFileSync(path.join(root, rel), "utf8"), `${rel}: run pnpm content:messages`).toBe(content);
    }
    const { greeting, types } = generatedI18n();
    expect(vi.messageTemplates.greeting).toEqual(greeting);
    expect(vi.messageTemplates.types).toEqual(types);
    expect(unexpectedMessageDocs(readdirSync(path.join(root, MESSAGES_DOCS_DIR))), "stale docs").toEqual([]);
    expect(unexpectedMessageDocs(["README.md", "one-time-code.md", "absent-notice.md", "old-type.md", "notes.txt"])).toEqual([
      "old-type.md",
    ]);
  });
});
