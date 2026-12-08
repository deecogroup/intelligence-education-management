// Message queue worker (issue #80). Usage: pnpm worker (needs DATABASE_URL, the app role, and a
// database migrated with `pnpm db:migrate`, which installs the pg-boss schema and queues).
import { startMessageWorker } from "../src/jobs/message-worker";

const worker = await startMessageWorker();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`message worker stopping (${signal})`);
  await worker.stop();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
