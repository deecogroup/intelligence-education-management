// Integrity of drizzle/meta (PR #253 review advice). Migrations merged out of order can make the
// migrator silently skip one: drizzle applies a journal entry only when its `when` is later than
// the last applied one, and drizzle-kit diffs the schema against the latest snapshot. So:
// * idx runs 0..n-1 and `when` strictly increases with it;
// * every entry has its up file, its rollback file (drizzle/down) and exactly one snapshot;
// * the snapshots' prevId links form ONE linear chain from the empty schema, through every
//   snapshot, ending at the last journal entry's snapshot;
// * the chain follows the journal order, except two historic swaps already applied everywhere.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, readJournal } from "./shared.mts";

const ROOT_ID = "00000000-0000-0000-0000-000000000000";
const META = path.join(MIGRATIONS_DIR, "meta");

/**
 * Journal positions where the snapshot chain historically differs from the journal order:
 * 0034 was journalled before 0033 and 0036 before 0035 (applied that way on every database, so
 * the journal cannot change). Nothing may be added here; a new mismatch is a merge to fix.
 */
const HISTORIC_SWAPS: [string, string][] = [
  ["0033", "0034"],
  ["0035", "0036"],
];

type Snapshot = { id: string; prevId: string };
const prefix = (tag: string) => tag.slice(0, 4);

function snapshots(): Map<string, Snapshot> {
  const out = new Map<string, Snapshot>();
  for (const f of readdirSync(META).filter((x) => x.endsWith("_snapshot.json"))) {
    const s = JSON.parse(readFileSync(path.join(META, f), "utf8")) as Snapshot;
    out.set(f.slice(0, 4), { id: s.id, prevId: s.prevId });
  }
  return out;
}

/** Snapshot prefixes in chain order from the empty schema; throws on a fork. */
function chain(snaps: Map<string, Snapshot>): string[] {
  const byPrev = new Map<string, string>();
  for (const [key, s] of snaps) {
    if (byPrev.has(s.prevId)) throw new Error(`fork: ${byPrev.get(s.prevId)} and ${key} both follow ${s.prevId}`);
    byPrev.set(s.prevId, key);
  }
  const order: string[] = [];
  let cur = ROOT_ID;
  while (byPrev.has(cur) && order.length <= snaps.size) {
    const key = byPrev.get(cur)!;
    order.push(key);
    cur = snaps.get(key)!.id;
  }
  return order;
}

describe("drizzle migration journal and snapshots", () => {
  const journal = readJournal();
  const snaps = snapshots();

  it("idx runs 0..n-1 and `when` strictly increases with it", () => {
    expect(journal.map((e) => e.idx)).toEqual(journal.map((_, i) => i));
    const late = journal.filter((e, i) => i > 0 && !(e.when > journal[i - 1].when)).map((e) => e.tag);
    expect(late).toEqual([]);
  });

  it("every entry has its up file, its rollback file and one snapshot; no orphan snapshot", () => {
    const missing = journal.flatMap((e) =>
      [path.join(MIGRATIONS_DIR, `${e.tag}.sql`), path.join(MIGRATIONS_DIR, "down", `${e.tag}.sql`)].filter((f) => !existsSync(f)),
    );
    expect(missing).toEqual([]);
    const prefixes = journal.map((e) => prefix(e.tag));
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect([...snaps.keys()].sort()).toEqual([...prefixes].sort());
  });

  it("the snapshots form one linear chain whose tip is the last journal entry", () => {
    const order = chain(snaps);
    expect(order).toHaveLength(snaps.size);
    expect(order.at(-1)).toBe(prefix(journal.at(-1)!.tag));
  });

  it("the chain follows the journal order (historic swaps aside)", () => {
    const order = chain(snaps);
    const swapped = new Map(HISTORIC_SWAPS.flatMap(([a, b]) => [[a, b], [b, a]] as [string, string][]));
    const expected = order.map((key) => swapped.get(key) ?? key);
    expect(journal.map((e) => prefix(e.tag))).toEqual(expected);
  });
});
