import { describe, expect, it } from "vitest";
import { assertFakeSeedAllowed, databaseHost } from "./seed-guard.mts";

const url = (host: string) => `postgres://iem_owner:pw@${host}/iem`;

describe("assertFakeSeedAllowed", () => {
  it("allows local hosts, the compose service and Unix sockets", () => {
    for (const host of ["localhost:5432", "127.0.0.1", "[::1]:5432", "db:5432", "LOCALHOST"]) {
      expect(() => assertFakeSeedAllowed(url(host), {})).not.toThrow();
    }
    expect(() => assertFakeSeedAllowed("postgres:///iem", {})).not.toThrow();
    expect(() => assertFakeSeedAllowed("postgres:///iem?host=/var/run/postgresql", {})).not.toThrow();
    expect(() => assertFakeSeedAllowed("postgres://u:p@%2Fvar%2Frun%2Fpostgresql/iem", {})).not.toThrow();
    expect(() => assertFakeSeedAllowed("postgres:///iem", { PGHOST: "/var/run/postgresql" })).not.toThrow();
    expect(() => assertFakeSeedAllowed("postgres:///iem", { PGHOST: "localhost" })).not.toThrow();
  });

  it("refuses any other host, without echoing the URL's password", () => {
    for (const host of ["iem-staging.postgres.database.azure.com:5432", "10.0.0.4", "db.example.com", "[2001:db8::1]"]) {
      expect(() => assertFakeSeedAllowed(url(host), {})).toThrow(/Refusing to seed/);
    }
    expect(() => assertFakeSeedAllowed(url("10.0.0.4"), {})).not.toThrow(/pw/);
    // The driver ignores ?host=, so it must not make a remote URL look local (and vice versa).
    expect(() => assertFakeSeedAllowed("postgres://u:p@remote.example/iem?host=localhost", {})).toThrow(/remote\.example/);
    expect(() => assertFakeSeedAllowed("postgres://u:p@remote.example/iem?host=/var/run/postgresql", {})).toThrow(/Refusing/);
    expect(() => assertFakeSeedAllowed("postgres://u@localhost/iem?host=staging.example.com", {})).not.toThrow();
    // Several hosts: all must be local.
    expect(() => assertFakeSeedAllowed("postgres://u:p@localhost,remote.example/iem", {})).toThrow(/remote\.example/);
    expect(() => assertFakeSeedAllowed("postgres://u:p@localhost:5432,db:5433/iem", {})).not.toThrow();
    // Socket-style URL: the driver takes the host from PGHOST.
    expect(() => assertFakeSeedAllowed("postgres:///iem?host=localhost", { PGHOST: "remote.example" })).toThrow(/Refusing/);
    expect(() => assertFakeSeedAllowed("postgres:///iem", { PGHOST: "staging.example.com" })).toThrow(/Refusing/);
    expect(() => assertFakeSeedAllowed("not a url", {})).toThrow(/cannot be parsed/);
  });

  it("runs anywhere with ALLOW_FAKE_SEED=1, and only with exactly 1", () => {
    expect(() => assertFakeSeedAllowed(url("10.0.0.4"), { ALLOW_FAKE_SEED: "1" })).not.toThrow();
    expect(() => assertFakeSeedAllowed(url("10.0.0.4"), { ALLOW_FAKE_SEED: "true" })).toThrow(/Refusing/);
  });

  it("reads the host from the URL", () => {
    expect(databaseHost(url("Db:5432"))).toBe("db");
    expect(databaseHost(url("[::1]:5432"))).toBe("::1");
    expect(databaseHost("postgres://u:p@remote.example/iem?host=localhost")).toBe("remote.example");
    expect(databaseHost("postgres:///iem?host=localhost", "remote.example")).toBe("remote.example");
  });
});
