// Writes the fake, deliberately messy import spreadsheets to tests/fixtures/import/.
// Usage: pnpm seed:fixtures [--seed=<number or text>]
// The committed files use the default seed; a unit test checks they are up to date.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixtureFiles } from "../../src/lib/fake/import-fixtures";
import { DEFAULT_SEED, parseSeed } from "../../src/lib/fake/random";
import { seedArg } from "../db/shared.mts";

const seed = parseSeed(seedArg(), DEFAULT_SEED);
const dir = path.resolve(import.meta.dirname, "../../tests/fixtures/import");
mkdirSync(dir, { recursive: true });
for (const f of fixtureFiles(seed)) {
  writeFileSync(path.join(dir, f.name), f.bytes);
  console.log(`Wrote tests/fixtures/import/${f.name}`);
}
