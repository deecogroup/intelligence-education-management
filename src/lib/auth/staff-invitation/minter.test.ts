import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { Tx } from "@/db";
import { STAFF_INVITATION_VALID_HOURS } from "@/lib/messaging/email/template";
import { mintInvitationLink } from "./minter";

const dialect = new PgDialect();

/** A transaction that answers app_tenant_subdomain() and records the other statements. */
function fakeTx(subdomain: string | null) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const tx = {
    async execute(q: Parameters<PgDialect["sqlToQuery"]>[0]) {
      const { sql, params } = dialect.sqlToQuery(q);
      calls.push({ sql, params });
      return sql.includes("app_tenant_subdomain") ? [{ s: subdomain }] : [{}];
    },
  } as unknown as Tx;
  return { tx, calls };
}

describe("mintInvitationLink (#77)", () => {
  it("stores only sha256(token) and returns the center's link with the 72 hour validity", async () => {
    const { tx, calls } = fakeTx("mau-a");
    const token = "T".repeat(43);
    const link = await mintInvitationLink("11111111-1111-1111-1111-111111111111", tx, { rootDomain: "example.test", generateToken: () => token });
    expect(link.link).toBe(`https://mau-a.example.test/login/invite/${token}`);
    expect(link.validity).toBe("72 giờ");
    expect(STAFF_INVITATION_VALID_HOURS).toBe(72);
    const mint = calls.find((c) => c.sql.includes("app_staff_invitation_mint"))!;
    expect(mint.params).toEqual(["11111111-1111-1111-1111-111111111111", createHash("sha256").update(token).digest("hex")]);
    expect(JSON.stringify(calls)).not.toContain(token);
  });

  it("uses http on a localhost root domain (development)", async () => {
    const { link } = await mintInvitationLink("m", fakeTx("mau-a").tx, { rootDomain: "localhost:3000" });
    expect(link).toMatch(/^http:\/\/mau-a\.localhost:3000\/login\/invite\/[A-Za-z0-9_-]{43}$/);
  });

  it("makes a new token each time", async () => {
    const a = await mintInvitationLink("m", fakeTx("mau-a").tx, { rootDomain: "example.test" });
    const b = await mintInvitationLink("m", fakeTx("mau-a").tx, { rootDomain: "example.test" });
    expect(a.link).not.toBe(b.link);
  });

  it("fails when the center has no subdomain, without minting", async () => {
    const { tx, calls } = fakeTx(null);
    await expect(mintInvitationLink("m", tx, { rootDomain: "example.test" })).rejects.toThrow("no subdomain");
    expect(calls.some((c) => c.sql.includes("app_staff_invitation_mint"))).toBe(false);
  });
});
