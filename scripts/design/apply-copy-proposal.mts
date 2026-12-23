// Demo-only: applies the proposed wording of docs/design/copy-review-188.md (issue #188, phase 1) to
// messages/vi.json in the CI working tree, so a branch preview of the demo shows the "after" text.
//
// - Reads docs/design/copy-review-188.overrides.json: [{ key, before, after }], key = dotted i18n path.
// - Fails if a key is missing or its current text differs from "before" (the proposal is out of date).
// - Never runs on main: it refuses when GITHUB_REF is refs/heads/main. The repository file is only
//   rewritten inside the throwaway CI checkout of a manually dispatched preview; nothing is committed.
// - `--check` only validates and prints the number of changes; it writes nothing (safe to run locally).
//
// Usage: tsx scripts/design/apply-copy-proposal.mts [--check]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Override = { key: string; before: string; after: string };
type Tree = { [k: string]: string | Tree };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const messagesFile = path.join(root, "messages/vi.json");
const overridesFile = path.join(root, "docs/design/copy-review-188.overrides.json");
const checkOnly = process.argv.includes("--check");

if (!checkOnly && process.env.GITHUB_REF === "refs/heads/main") {
  throw new Error("Refusing to apply the copy proposal on main (preview branches only).");
}

const messages = JSON.parse(fs.readFileSync(messagesFile, "utf8")) as Tree;
const overrides = JSON.parse(fs.readFileSync(overridesFile, "utf8")) as Override[];

for (const { key, before, after } of overrides) {
  const parts = key.split(".");
  let node: Tree = messages;
  for (const p of parts.slice(0, -1)) {
    const next = node[p];
    if (typeof next !== "object" || next === null) throw new Error(`Unknown key: ${key}`);
    node = next;
  }
  const last = parts[parts.length - 1]!;
  if (node[last] !== before) throw new Error(`Text of ${key} no longer matches "before"; refresh the proposal.`);
  node[last] = after;
}

if (checkOnly) {
  console.log(`OK: ${overrides.length} proposed changes match messages/vi.json.`);
} else {
  fs.writeFileSync(messagesFile, JSON.stringify(messages, null, 2) + "\n");
  console.log(`Applied ${overrides.length} proposed copy changes to messages/vi.json (preview build only).`);
}
