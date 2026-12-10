// Issue #183 AC1: a real Drizzle query error never puts SQL or parameters (names, phone numbers,
// message bodies) into an error event.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withSystemActor } from "@/db/tenant";
import { createDb, type Db } from "@/db/client";
import { buildErrorEvent } from "@/lib/observability/error-reporter";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.close();
});

describe("error events from database errors", () => {
  it("carry the SQLSTATE and constraint but no name, phone or message body", async () => {
    const name = "Nguyễn Văn Ánh";
    const body = "Chào phụ huynh bé Lan, học phí tháng 5 còn nợ";
    const phone = "0901234567";
    // message_type is not allowed: a CHECK violation after the parameters were bound.
    const err = await withSystemActor(
      A.id,
      (tx) =>
        tx.execute(
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, rendered_text, params)
            values (${A.id}, ${A.branches[0]!.id}, ${name}, 'student', gen_random_uuid(), 'lesson_report', gen_random_uuid(), ${body}, ${JSON.stringify({ phone })}::jsonb)`,
        ),
      owner.db,
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    // The raw error really does hold the personal data (otherwise this test proves nothing).
    expect((err as Error).message).toContain(name);
    const event = buildErrorEvent(err, {
      source: "worker",
      job: "message.deliver",
    });
    const json = JSON.stringify(event);
    for (const secret of [
      name,
      "Nguyễn",
      body,
      "học phí",
      phone,
      "Failed query",
      "insert into",
    ])
      expect(json).not.toContain(secret);
    expect(event.code).toMatch(/^[0-9A-Z]{5}$/);
    expect(event.errorClass).toBe("DrizzleQueryError");
  });
});
