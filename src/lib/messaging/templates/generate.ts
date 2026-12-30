// Generates the docs in docs/content/messages/ and the i18n keys from the catalog (one source,
// issue #82 AC5). Pure: scripts/content/message-templates.mts writes the files, catalog.test.ts
// fails when they are out of date.
import { MESSAGE_TEMPLATE_SOURCES, isSeededType, type MessageTemplateSource, type TemplateChannel } from "./catalog";
import {
  SMS_MAX_CHARS,
  SMS_MAX_SEGMENTS,
  SMS_UCS2_PART,
  SMS_UCS2_SINGLE,
  ZNS_MAX_BODY_CHARS,
  ZNS_MAX_PARAM_CHARS,
  ZNS_MAX_URL_CHARS,
  smsSegments,
  znsChars,
  znsParts,
} from "./limits";
import { GREETINGS, TEMPLATE_PARAMS, type TemplateParamName } from "./params";
import { placeholders, renderAtMaxLength, renderExample } from "./render";

export const MESSAGES_DOCS_DIR = "docs/content/messages";
const SOURCE = "src/lib/messaging/templates/catalog.ts";
const GENERATED = `<!-- Generated from \`${SOURCE}\` by \`pnpm content:messages\`. Do not edit by hand. -->`;

/** Files in MESSAGES_DOCS_DIR written by hand; every other .md file there must be generated. */
export const HAND_WRITTEN_MESSAGE_DOCS = ["one-time-code.md", "staff-emails.md"] as const;

/** Markdown files in the messages folder that are neither generated nor hand-written (stale). */
export function unexpectedMessageDocs(fileNames: readonly string[]): string[] {
  const known = new Set<string>([
    ...[...generatedDocs().keys()].map((rel) => rel.slice(MESSAGES_DOCS_DIR.length + 1)),
    ...HAND_WRITTEN_MESSAGE_DOCS,
  ]);
  return fileNames.filter((f) => f.endsWith(".md") && !known.has(f)).sort();
}

export function docFileName(type: string): string {
  return `${type.replace(/_/g, "-")}.md`;
}

const AUDIENCE: Record<MessageTemplateSource["audience"], string> = {
  guardian_or_student:
    "Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address.",
  guardian: "Guardian only (the parent consents).",
  owner: "The center's owner (staff wording, no form of address).",
};

const fence = (text: string) => ["```text", text, "```"].join("\n");

function lengthLine(channel: TemplateChannel, body: string): string {
  if (channel === "zalo") {
    const parts = znsParts(body);
    const button = parts.buttonLabel === null ? "" : ` without the button line "${parts.buttonLabel}: {lien_ket}"`;
    return `- Zalo: ${znsChars(renderAtMaxLength(parts.body))} characters${button} with every parameter at its maximum (limit ${ZNS_MAX_BODY_CHARS}); example ${znsChars(renderExample(parts.body))}.`;
  }
  const max = renderAtMaxLength(body);
  const example = renderExample(body);
  return `- SMS: ${max.length} characters, ${smsSegments(max)} segments with every parameter at its maximum (limit ${SMS_MAX_SEGMENTS}); example ${example.length} characters, ${smsSegments(example)} segments.`;
}

/** One Markdown file per message type. */
export function templateDoc(s: MessageTemplateSource): string {
  const seeded = isSeededType(s.type);
  const sms = s.sms ?? "";
  const used = new Set([...placeholders(s.zalo), ...placeholders(sms)]);
  const params = (s.params as readonly TemplateParamName[]).map((name) => {
    const p = TEMPLATE_PARAMS[name];
    const where = [placeholders(s.zalo).includes(name) && "Zalo", placeholders(sms).includes(name) && "SMS"]
      .filter(Boolean)
      .join(", ");
    return `| \`{${name}}\` | ${p.kind} | ${p.maxLength} | ${where || "—"} | ${p.description} | ${p.example.replace(/ /g, " ")} |`;
  });
  const lines = [
    GENERATED,
    "",
    `# ${s.name}`,
    "",
    "| | |",
    "|---|---|",
    `| Message type | \`${s.type}\`${seeded ? "" : " (draft, not seeded)"} |`,
    `| i18n name | \`messageTemplates.types.${s.i18nKey}\` |`,
    `| Sent when | ${s.trigger} |`,
    `| Related record | ${s.relatedType ? `\`${s.relatedType}\`` : "—"} |`,
    `| Audience | ${AUDIENCE[s.audience]} |`,
    `| Stored as | ${seeded ? `\`message_template_default\` ${s.sms === null ? "row for `zalo` (no SMS)" : "rows for `zalo` and `sms`"}, synced by \`pnpm db:migrate\`` : "Not stored: the type is not in the database yet"} |`,
    "",
    "## Zalo ZNS",
    "",
    fence(s.zalo),
    "",
    "## SMS",
    "",
    s.sms === null ? "None: this message goes by Zalo only." : fence(s.sms),
    "",
    "## Parameters",
    "",
    "| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |",
    "|---|---|---|---|---|---|",
    ...params,
    "",
    "## Example (fake data)",
    "",
    fence(renderExample(s.zalo)),
    ...(s.sms === null ? [] : ["", fence(renderExample(s.sms))]),
    "",
    "## Length",
    "",
    lengthLine("zalo", s.zalo),
    ...(s.sms === null ? [] : [lengthLine("sms", s.sms)]),
  ];
  if (used.size !== s.params.length) throw new Error(`${s.type}: params and texts disagree`);
  if (s.notes?.length) lines.push("", "## Open points", "", ...s.notes.map((n) => `- ${n}`));
  return lines.join("\n") + "\n";
}

/** docs/content/messages/README.md: the index and the assumptions behind every template. */
export function messagesReadme(sources: readonly MessageTemplateSource[] = MESSAGE_TEMPLATE_SOURCES): string {
  const rows = sources.map(
    (s) =>
      `| [${s.name}](${docFileName(s.type)}) | \`${s.type}\` | ${isSeededType(s.type) ? "Yes" : "No (draft, week 5)"} |`,
  );
  return [
    GENERATED,
    "",
    "# Message templates",
    "",
    "Owner: `ux-content`. Built-in Vietnamese texts of the automatic messages (issue #82), one file per",
    "message type. The owner reviews wording; a center can override a type and channel later",
    "(template editor, week 4).",
    "",
    "| Template | Message type | In the database |",
    "|---|---|---|",
    ...rows,
    "",
    "Written by hand, not generated: [one-time-code.md](one-time-code.md) (sign-in codes never go",
    "through the queue, ADR 0011 §6) and [staff-emails.md](staff-emails.md) (staff invitation and password",
    "reset emails of the email channel, #178; not family messages).",
    "",
    "## One source",
    "",
    `- The texts live in \`${SOURCE}\`, the parameters in \`src/lib/messaging/templates/params.ts\`.`,
    "- `pnpm content:messages` writes these files and the `messageTemplates.greeting` and",
    "  `messageTemplates.types` keys of `messages/vi.json`. `pnpm test` fails when they are out of date.",
    "- `pnpm db:migrate` (also the Docker migrate step) runs the template sync",
    "  (`scripts/db/message-templates.mts`) as the owner role with no tenant context: when a text",
    "  changed it adds a new revision and switches the previous one off; it never edits a stored",
    "  revision (ADR 0011). Going back to an earlier text re-activates that revision.",
    "- To change a text: edit the catalog, run `pnpm content:messages`, open a PR for the owner's",
    "  review. Deploying it changes the text for every center without its own override.",
    "",
    "## Writing rules",
    "",
    "- Terms from `../glossary.md`, tone from `../copy-guidelines.md`. One purpose per message, no",
    "  advertising, no other student's data, no phone numbers.",
    "- Parameters are `{snake_case}`: the database accepts only `[a-z][a-z0-9_]*` names, so the",
    "  `{camelCase}` of the i18n files does not apply to stored templates. Every parameter is",
    "  declared once in `params.ts` with its kind, maximum length and a fake example.",
    "- Values are formatted by the worker with the shared formatters: dates `dd/MM/yyyy`, times",
    "  `HH:mm`, money with `formatVnd()` (`1.500.000 ₫`, full amount, non-breaking space).",
    "- Examples use generated, obviously fake data marked \"Mẫu\" and `example.com` links.",
    "",
    "## Forms of address (Q10 default)",
    "",
    `- Zalo texts to a guardian or student open with \`{loi_chao}\`: guardian "${GREETINGS.guardian}",`,
    `  student "${GREETINGS.student}" (i18n \`messageTemplates.greeting\`). A template row belongs to a`,
    "  type and channel, not to a recipient kind, so the rest of the text addresses nobody",
    "  (\"vui lòng ...\") and names the student as \"học viên {ten_hoc_vien}\"; it reads right for both.",
    "- The center refers to itself as \"Trung tâm\" and signs \"Trân trọng, {ten_trung_tam}\".",
    "- SMS texts start with \"{ten_trung_tam}:\" (the sender name is not decided, defaults row 26) and",
    "  have no greeting, to save a segment.",
    "- The consent request goes to guardians only, so it opens with \"Kính gửi Quý phụ huynh,\".",
    "",
    "## Open points",
    "",
    "- **Absence confirmation, payment amount, renewal for courses sold by months:** decisions and",
    "  questions for the owner in `docs/decisions/defaults.md` row 96 (details in the open points of",
    "  each template).",
    "- **`{loi_chao}` as the first line of a ZNS template** may not pass Zalo's review (a template",
    "  that opens with a parameter instead of fixed text). Fallback: register one template per",
    "  recipient kind (guardian, student) with the greeting written in, and let the worker pick the",
    "  registered template by recipient kind. The SMS texts are not affected (no greeting).",
    "- **No links in SMS:** a portal link `{lien_ket}` can be up to 200 characters (subdomain of up to",
    "  63 plus a 43-character token), which does not fit in 4 UCS-2 segments with the rest of a",
    "  text. SMS texts therefore point to the portal without a link; the Zalo texts keep it. A short",
    "  link route (short host and code) would let SMS carry it again: a question for the Zalo/SMS",
    "  story.",
    "- **Cancelled sessions** have no message type yet (see the schedule change template).",
    "",
    "## Channel limits (assumptions)",
    "",
    "Checked by `src/lib/messaging/templates/catalog.test.ts` with every parameter at its maximum",
    "length. Not re-checked against Zalo's live documentation (no web access when written);",
    "confirm when the Zalo channel story registers the first template.",
    "",
    `- **Zalo ZNS:** template text at most ${ZNS_MAX_BODY_CHARS} characters; a text parameter at most`,
    `  ${ZNS_MAX_PARAM_CHARS} characters (so names are capped at 30 and cut with "…"), a URL at most`,
    `  ${ZNS_MAX_URL_CHARS}. ZNS templates are transactional: no advertising, no promotion. When a`,
    "  template is registered, the line `<label>: {lien_ket}` becomes the call-to-action button (label",
    "  at most 30 characters, URL checked against the URL limit, not counted in the text) and",
    "  the Zalo template id goes on the center's override (`zalo_template_id`).",
    `- **SMS:** text keeps Vietnamese diacritics (defaults row 26; #80 AC7), so it is sent as UCS-2:`,
    `  ${SMS_UCS2_SINGLE} characters in one segment, ${SMS_UCS2_PART} per segment when split. Built-in texts stay`,
    `  within ${SMS_MAX_SEGMENTS} segments (${SMS_MAX_CHARS} characters) at maximum length; typical texts take 2 to 3.`,
    "  Unaccented text would fit 160/153 characters per segment (GSM-7) and cost about half, but reads",
    "  poorly and makes names ambiguous; whether a provider requires it is still open (row 26).",
    "",
  ].join("\n");
}

/** All generated docs, by path relative to the repository root. */
export function generatedDocs(): Map<string, string> {
  const files = new Map<string, string>();
  files.set(`${MESSAGES_DOCS_DIR}/README.md`, messagesReadme());
  for (const s of MESSAGE_TEMPLATE_SOURCES) files.set(`${MESSAGES_DOCS_DIR}/${docFileName(s.type)}`, templateDoc(s));
  return files;
}

/** The generated part of `messageTemplates` in messages/vi.json. */
export function generatedI18n(): { greeting: Record<string, string>; types: Record<string, string> } {
  return {
    greeting: { ...GREETINGS },
    types: Object.fromEntries(MESSAGE_TEMPLATE_SOURCES.map((s) => [s.i18nKey, s.name])),
  };
}
