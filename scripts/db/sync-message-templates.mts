// Usage: pnpm db:sync-templates   (also run by pnpm db:migrate). Owner role, no tenant context.
import { createDb } from "../../src/db/client";
import { describeSync, syncMessageTemplateDefaults } from "./message-templates.mts";
import { ownerUrl } from "./shared.mts";

const { db, close } = createDb(ownerUrl(), { max: 1 });
try {
  console.log(describeSync(await syncMessageTemplateDefaults(db)));
} finally {
  await close();
}
