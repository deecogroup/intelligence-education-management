// Writes docs/content/messages/*.md and the generated `messageTemplates` keys of messages/vi.json
// from the template catalog (issue #82). Usage: pnpm content:messages [--check]
// --check writes nothing and exits 1 when a file is out of date (catalog.test.ts checks the same).
// Both modes fail on a .md file in docs/content/messages/ that is neither generated from the
// catalog nor listed as hand-written (e.g. the doc of a removed type): delete it by hand.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MESSAGES_DOCS_DIR, generatedDocs, generatedI18n, unexpectedMessageDocs } from "../../src/lib/messaging/templates/generate";

const root = path.resolve(import.meta.dirname, "../..");
const check = process.argv.includes("--check");
const stale: string[] = [];

function sync(rel: string, content: string) {
  const file = path.join(root, rel);
  let current: string | null = null;
  try {
    current = readFileSync(file, "utf8");
  } catch {
    current = null;
  }
  if (current === content) return;
  stale.push(rel);
  if (!check) writeFileSync(file, content);
}

for (const [rel, content] of generatedDocs()) sync(rel, content);

const viPath = "messages/vi.json";
const vi = JSON.parse(readFileSync(path.join(root, viPath), "utf8")) as { messageTemplates?: Record<string, unknown> };
vi.messageTemplates = { ...vi.messageTemplates, ...generatedI18n() };
sync(viPath, JSON.stringify(vi, null, 2) + "\n");

const extra = unexpectedMessageDocs(readdirSync(path.join(root, MESSAGES_DOCS_DIR)));
if (extra.length > 0) {
  console.error(
    `Not generated from the catalog and not hand-written (delete, or add to HAND_WRITTEN_MESSAGE_DOCS):\n  ${extra
      .map((f) => `${MESSAGES_DOCS_DIR}/${f}`)
      .join("\n  ")}`,
  );
  process.exitCode = 1;
}

if (stale.length === 0) {
  console.log("Message template docs and i18n keys are up to date.");
} else if (check) {
  console.error(`Out of date (run pnpm content:messages):\n  ${stale.join("\n  ")}`);
  process.exit(1);
} else {
  console.log(`Updated:\n  ${stale.join("\n  ")}`);
}
