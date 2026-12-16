import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { Tx } from "@/db";
import { DATA_EXPORT_PAGE_PATH, mintDataExportLink } from "./minter";

const dialect = new PgDialect();
function fakeTx(subdomain: string | null) {
  const calls: string[] = [];
  const tx = {
    async execute(q: Parameters<PgDialect["sqlToQuery"]>[0]) {
      const { sql } = dialect.sqlToQuery(q);
      calls.push(sql);
      return [{ s: subdomain }];
    },
  } as unknown as Tx;
  return { tx, calls };
}

describe("mintDataExportLink (#181)", () => {
  it("links the Settings page of the center, with the 24 hour validity and no token", async () => {
    const { tx, calls } = fakeTx("mau-a");
    const out = await mintDataExportLink("m", tx, { rootDomain: "example.test" });
    expect(out).toEqual({ link: "https://mau-a.example.test/staff/settings/data-export", validity: "24 giờ" });
    expect(DATA_EXPORT_PAGE_PATH).toBe("/staff/settings/data-export");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("app_tenant_subdomain");
  });

  it("uses http on a localhost root domain", async () => {
    const out = await mintDataExportLink("m", fakeTx("mau-a").tx, { rootDomain: "localhost:3000" });
    expect(out.link).toBe("http://mau-a.localhost:3000/staff/settings/data-export");
  });

  it("fails without a subdomain", async () => {
    await expect(mintDataExportLink("m", fakeTx(null).tx, { rootDomain: "example.test" })).rejects.toThrow("no subdomain");
  });
});
