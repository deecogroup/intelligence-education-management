import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { assertFakeSeedAllowed, databaseHosts } from "./seed-guard.mts";

const url = (host: string) => `postgres://iem_owner:pw@${host}/iem`;

describe("assertFakeSeedAllowed", () => {
  it("allows local hosts, the compose service and Unix sockets", () => {
    for (const host of ["localhost:5432", "127.0.0.1", "[::1]:5432", "db:5432", "LOCALHOST"]) {
      expect(() => assertFakeSeedAllowed(url(host), {})).not.toThrow();
    }
    expect(() => assertFakeSeedAllowed("postgres:///iem", {})).not.toThrow();
    expect(() => assertFakeSeedAllowed("postgres:///iem?host=/var/run/postgresql", {})).not.toThrow();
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
    // An "@" in the password: the host is after the last one.
    expect(() => assertFakeSeedAllowed("postgres://u:p@localhost:x@remote.example/iem", {})).toThrow(/remote\.example/);
    // The driver does not decode an escaped socket path in the host part (it would look it up as a name).
    expect(() => assertFakeSeedAllowed("postgres://u:p@%2Fvar%2Frun%2Fpostgresql/iem", {})).toThrow(/Refusing/);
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

  it("agrees with the driver on the hosts", () => {
    vi.stubEnv("PGHOST", "from-env.example");
    try {
      for (const u of [url("db:5432"), url("a.example,b.example:5433"), "postgres://u:p@localhost:x@remote.example/iem", "postgres:///iem?host=localhost", "postgres://u:p@remote.example/iem?host=localhost"]) {
        // postgres() connects on the first query only.
        expect(databaseHosts(u, "from-env.example")).toEqual(postgres(u).options.host);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the host from the URL", () => {
    expect(databaseHosts(url("Db:5432"))).toEqual(["db"]);
    expect(databaseHosts(url("[::1]:5432"))).toEqual(["::1"]);
    expect(databaseHosts("postgres://u:p@remote.example/iem?host=localhost")).toEqual(["remote.example"]);
    expect(databaseHosts("postgres:///iem?host=localhost", "remote.example")).toEqual(["remote.example"]);
  });
});
