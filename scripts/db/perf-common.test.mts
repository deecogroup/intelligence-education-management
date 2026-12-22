import { describe, expect, it } from "vitest";
import { assertLocalOnly } from "./perf-common.mts";

const url = (host: string) => `postgres://iem_owner:pw@${host}/iem`;

describe("assertLocalOnly (performance seed guard)", () => {
  it("allows local hosts and Unix sockets", () => {
    for (const host of ["localhost:5432", "127.0.0.1:55432", "[::1]:5432", "db:5432"]) expect(() => assertLocalOnly(url(host), {})).not.toThrow();
    expect(() => assertLocalOnly("postgres:///iem?host=/var/run/postgresql", {})).not.toThrow();
  });

  it("refuses any other host, even with ALLOW_FAKE_SEED=1, and never echoes the password", () => {
    for (const host of ["iem-staging.postgres.database.azure.com:5432", "10.0.0.4", "db.example.com", "localhost,db.example.com"]) {
      expect(() => assertLocalOnly(url(host), { ALLOW_FAKE_SEED: "1" })).toThrow(/Refusing/);
    }
    expect(() => assertLocalOnly(url("10.0.0.4"), {})).not.toThrow(/pw/);
  });

  it("refuses NODE_ENV=production and an unparsable URL", () => {
    expect(() => assertLocalOnly(url("localhost"), { NODE_ENV: "production" })).toThrow(/production/);
    expect(() => assertLocalOnly("not a url", {})).toThrow(/cannot be parsed/);
  });
});
