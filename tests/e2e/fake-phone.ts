// Fake phone numbers for test fixtures. Test-only, no Playwright import so any helper can use it.
//
// Why not Math.random(): the old per-spec generators drew from ranges of 100,000 numbers (some
// overlapping across specs) and a fixture took three at once, so a birthday collision with a live
// row (guardian_tenant_phone_key) happened often enough to fail CI runs. Here each Playwright
// worker owns a disjoint block (partition digit = 1 + parallel index % 9, the first of the six
// digits) and counts up inside it from a random start, so two numbers never collide within a run,
// across workers or across shards (each shard also has its own database). Partition 0 (0100 0xxxxx)
// is never used: seeded guardians (fakePhone(i) = 0100 + 6-digit index) and the fixed numbers in the
// import specs live there. With more than 9 local workers, workers 9 apart share a block (CI uses fewer). The random start keeps a rerun against a
// database that still holds rows from an earlier run from meeting them.

const PREFIX = "0100";
const BLOCK = 100_000;
let next = Math.floor(Math.random() * BLOCK);

/** A fake 10-digit number (0100 + 6 digits, never 0100000000-0100099999) that no seeded or fixed fixture record has. */
export function uniqueFakePhone(): string {
  const partition = 1 + (Number(process.env.TEST_PARALLEL_INDEX ?? 0) % 9);
  const n = next;
  next = (next + 1) % BLOCK;
  return `${PREFIX}${partition}${String(n).padStart(5, "0")}`;
}
