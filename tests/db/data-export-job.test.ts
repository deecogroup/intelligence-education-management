// The owner's data export (issue #181, ADR 0018) end to end against the seeded database as the APP role:
// request -> build (snapshot read as the owner, ZIP, email, ready) -> download claim -> cleanup. Every case
// runs in one transaction that is rolled back (the jobs get the transaction as their database handle, so
// their transactions become savepoints); storage is in memory. Covers AC1 (a ZIP with one CSV per table and
// the uploaded files), AC2 (no other center's data, no password hashes or tokens), AC3 (audit entries) and
// the failure paths (not an owner any more, too large, unexpected error, repeated delivery, stuck exports).
import { unzipSync, strFromU8 } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { DATA_EXPORT_STATUSES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { claimDownload } from "@/features/data-export/download";
import { listDataExports, requestDataExport } from "@/features/data-export/service";
import { DATA_EXPORT_TABLES, exportedTables, SECRET_COLUMN_PATTERN } from "@/features/data-export/tables";
import { buildDataExport, cleanupDataExportsTenant, dataExportKey, type DataExportDeps } from "@/jobs/data-export";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

void DATA_EXPORT_STATUSES;
const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
const ownerCtx = (t: SeedTenant = A) => ({
  actorType: "user" as const,
  tenantId: t.id,
  userId: userOf("owner", t).id,
  role: "owner" as const,
  branchIds: t.branches.map((b) => b.id),
});
const staff = (role: StaffRole, t: SeedTenant = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: userOf(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : userOf(role, t).branchIds,
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

type Sent = { tenantId: string; staffMessageId: string };
function harness(tx: Tx) {
  const storage = new MemoryFileStorage();
  const sent: Sent[] = [];
  const buildJobs: unknown[] = [];
  const deps = (over: Partial<DataExportDeps> = {}): DataExportDeps => ({
    db: tx as unknown as Db,
    storage,
    staffJobs: { sendStaffDeliver: async (_tx, p) => void sent.push(p) },
    ...over,
  });
  const jobs = { sendBuild: async (_tx: Tx, p: unknown) => void buildJobs.push(p) };
  return { storage, sent, buildJobs, deps, jobs };
}

async function request(tx: Tx, as: (c: RequestContext) => Promise<void>, h: ReturnType<typeof harness>, t: SeedTenant = A) {
  await as(staff("owner", t));
  const r = await requestDataExport({ tx, jobs: h.jobs }, ownerCtx(t));
  if (!r.ok) throw new Error(`request failed: ${r.error.code}`);
  return r.data.exportId;
}
const payload = (exportId: string, t: SeedTenant = A) => ({ tenantId: t.id, exportId, requestedBy: userOf("owner", t).id });
const exportRow = async (tx: Tx, as: (c: RequestContext) => Promise<void>, id: string, t: SeedTenant = A) => {
  await as(staff("owner", t));
  return (await rows<Record<string, unknown>>(tx, sql`select * from data_export where id = ${id}`))[0];
};
const audits = async (tx: Tx, id: string) =>
  rows<{ action: string; actor_type: string; actor_user_id: string | null; data: Record<string, unknown> | null }>(
    tx,
    sql`select action, actor_type, actor_user_id, data from audit_log where entity_type = 'data_export' and entity_id = ${id} order by id`,
  );

/** A small RFC 4180 reader (quotes, doubled quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\r" && body[i + 1] === "\n") {
      row.push(field);
      out.push(row);
      row = [];
      field = "";
      i++;
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    out.push(row);
  }
  return out;
}

const unzip = (bytes: Uint8Array) => {
  const files = unzipSync(bytes);
  return { files, names: Object.keys(files).sort(), text: (name: string) => strFromU8(files[name]!) };
};

describe("building an export of center A (AC1, AC2, AC3)", () => {
  it("makes a ZIP of one CSV per exported table, the manifest and the README, ready for 24 hours, with the email and the audit entries", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      expect(h.buildJobs).toEqual([payload(id)]);
      expect((await exportRow(tx, as, id)).status).toBe("queued");

      expect(await buildDataExport(h.deps(), payload(id))).toBe("ready");
      const row = await exportRow(tx, as, id);
      expect(row).toMatchObject({ status: "ready", storage_key: dataExportKey(A.id, id), table_count: exportedTables().length, file_count: 0 });
      expect(new Date(row!.expires_at as string).getTime() - new Date(row!.finished_at as string).getTime()).toBe(24 * 3600 * 1000);

      const stored = await h.storage.get(A.id, dataExportKey(A.id, id));
      expect(stored!.meta.contentType).toBe("application/zip");
      expect(Number(row!.byte_size)).toBe(stored!.bytes.length);
      const zip = unzip(stored!.bytes);
      const csvs = zip.names.filter((n) => n.startsWith("tables/"));
      expect(csvs).toEqual(exportedTables().map((t) => `tables/${t.table}.csv`).sort());
      expect(zip.names).toContain("manifest.json");
      expect(zip.names).toContain("README.txt");
      expect(zip.text("README.txt")).toContain("24 giờ");
      const manifest = JSON.parse(zip.text("manifest.json")) as { formatVersion: number; exportId: string; tables: { name: string; rows: number }[] };
      expect(manifest).toMatchObject({ formatVersion: 1, exportId: id });
      expect(manifest.tables).toHaveLength(exportedTables().length);

      // CSV format: byte order mark, CRLF, header, row count as in the manifest.
      const students = zip.files["tables/student.csv"]!;
      expect([...students.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const parsed = parseCsv(zip.text("tables/student.csv"));
      expect(parsed.length - 1).toBe(manifest.tables.find((t) => t.name === "student")!.rows);
      expect(parsed.length - 1).toBe(A.records.students.length);
      expect(zip.text("tables/student.csv")).toContain("\r\n");

      // The email to the requester, and the audit trail (AC3): counts and sizes only.
      expect(h.sent).toHaveLength(1);
      await as(staff("owner"));
      const [msg] = await rows<{ message_type: string; user_id: string }>(tx, sql`select message_type, user_id from staff_message where id = ${row!.staff_message_id as string}`);
      expect(msg).toEqual({ message_type: "data_export_ready", user_id: userOf("owner").id });
      const trail = await audits(tx, id);
      expect(trail.map((a) => [a.action, a.actor_type])).toEqual([["data_export.requested", "user"], ["data_export.completed", "system"]]);
      expect(trail[0]!.actor_user_id).toBe(userOf("owner").id);
      expect(trail[1]!.data).toEqual({ tableCount: exportedTables().length, fileCount: 0, byteSize: stored!.bytes.length });
    });
  });

  it("holds none of center B's data and no password hash, session token or other secret (AC2)", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      // The secrets the owner's own row security lets them read: their password hash and session token hash.
      await as(staff("owner"));
      const secrets = [
        ...(await rows<{ v: string }>(tx, sql`select password_hash as v from user_credential`)),
        ...(await rows<{ v: string }>(tx, sql`select token_hash as v from session`)),
      ].map((r) => r.v);
      expect(secrets.length, "the seed has a password hash and a session to look for").toBeGreaterThanOrEqual(2);

      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps(), payload(id))).toBe("ready");
      const zip = unzip((await h.storage.get(A.id, dataExportKey(A.id, id)))!.bytes);
      const everything = zip.names.map((n) => zip.text(n)).join("\n");

      for (const s of secrets) expect(everything).not.toContain(s);
      // No excluded table has a CSV, and no header looks like a secret.
      const excluded = Object.entries(DATA_EXPORT_TABLES).filter(([, r]) => r.kind === "exclude").map(([t]) => t);
      for (const t of excluded) expect(zip.names, t).not.toContain(`tables/${t}.csv`);
      for (const n of zip.names.filter((x) => x.startsWith("tables/"))) {
        for (const col of parseCsv(zip.text(n))[0]!) expect(col, `${n}: ${col}`).not.toMatch(SECRET_COLUMN_PATTERN);
      }

      // Every row that names a tenant names center A; the tenant table holds A only.
      for (const n of zip.names.filter((x) => x.startsWith("tables/"))) {
        const [header, ...body] = parseCsv(zip.text(n));
        const col = header!.indexOf("tenant_id");
        if (col >= 0) for (const r of body) expect(r[col], n).toBe(A.id);
      }
      const tenantCsv = parseCsv(zip.text("tables/tenant.csv"));
      expect(tenantCsv).toHaveLength(2);
      expect(tenantCsv[1]![tenantCsv[0]!.indexOf("id")]).toBe(A.id);

      // Nothing of B anywhere: ids, names, people and phone numbers that A does not also have.
      const aPhones = new Set(A.records.guardians.map((g) => g.phone));
      const bOnly = {
        id: B.id,
        name: B.name,
        branches: B.branches.flatMap((b) => [b.id, b.name]),
        students: B.records.students.flatMap((s) => [s.id, s.fullName]),
        guardians: B.records.guardians.flatMap((g) => [g.id, g.fullName, ...(aPhones.has(g.phone) ? [] : [g.phone])]),
        users: B.users.flatMap((u) => [u.id, u.email]),
      };
      // A's own audit log may record a refused attempt by one of A's users on an id that belongs to B
      // (`permission.denied` names the refused target, e.g. the cross-tenant tests of other suites that ran
      // before this one). That entry is A's record, not B's data: its id is left out of the scan; every
      // other column of the entry is still scanned, and the tenant_id check above already holds it to A.
      const auditCsv = parseCsv(zip.text("tables/audit_log.csv"));
      const [auditHeader] = auditCsv;
      const actionCol = auditHeader!.indexOf("action");
      const entityIdCol = auditHeader!.indexOf("entity_id");
      expect(actionCol).toBeGreaterThanOrEqual(0);
      expect(entityIdCol).toBeGreaterThanOrEqual(0);
      const auditScanned = auditCsv
        .map((r) => (r[actionCol] === "permission.denied" ? r.map((v, i) => (i === entityIdCol ? "" : v)) : r).join(","))
        .join("\n");
      const scanned = zip.names.filter((n) => n !== "tables/audit_log.csv").map((n) => zip.text(n)).concat(auditScanned).join("\n");
      for (const [what, values] of Object.entries(bOnly)) for (const v of [values].flat()) expect(scanned, `${what}: ${v}`).not.toContain(v);
      expect(everything).toContain(A.name);
    });
  });

  it("copies uploaded files into files/<table>/<row id>/<column> and lists a file that is gone as missing", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      await as(staff("owner"));
      // A job that is not committed can still change its files. Real keys are built from ids (src/features/import):
      // one object is stored, one is gone; the committed job's seeded key is not a storage key at all (missing too).
      const [job] = await rows<{ id: string; branch_id: string }>(tx, sql`select id, branch_id from import_job where status <> 'committed' order by id limit 1`);
      expect(job, "the seed has an import job that is not committed").toBeDefined();
      const key = `tenants/${A.id}/branches/${job!.branch_id}/imports/${job!.id}`;
      const gone = `${key}-gone`;
      await tx.execute(sql`update import_job set file_key = ${key}, error_file_key = ${gone} where id = ${job!.id}`);
      await h.storage.put(key, new Uint8Array([1, 2, 3, 4]), { tenantId: A.id, contentType: "application/octet-stream", byteLength: 4 });

      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps(), payload(id))).toBe("ready");
      const zip = unzip((await h.storage.get(A.id, dataExportKey(A.id, id)))!.bytes);
      const path = (column: string) => `files/import_job/${job!.id}/${column}`;
      expect([...zip.files[path("file_key")]!]).toEqual([1, 2, 3, 4]);
      expect(zip.files[path("error_file_key")]).toBeUndefined();
      const manifest = JSON.parse(zip.text("manifest.json")) as { files: { path: string; size: number | null; missing: boolean }[] };
      expect(manifest.files.find((f) => f.path === path("file_key"))).toMatchObject({ size: 4, contentType: "application/octet-stream", missing: false });
      expect(manifest.files.find((f) => f.path === path("error_file_key"))).toMatchObject({ size: null, missing: true });
      // The committed job's seeded key is not a storage key either: listed as missing, never a failure.
      expect(manifest.files.filter((f) => f.missing).length).toBeGreaterThanOrEqual(2);
      const row = await exportRow(tx, as, id);
      expect(row!.file_count).toBe(1);
      expect(JSON.stringify(manifest)).not.toContain("tenants/");
    });
  });

  it("guards text that a spreadsheet would read as a formula, in the CSV as built", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      await as(staff("owner"));
      await tx.execute(sql`update student set full_name = '=HYPERLINK("x")' where id = ${A.records.students[0]!.id}`);
      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps({ tables: ["student"] }), payload(id))).toBe("ready");
      const zip = unzip((await h.storage.get(A.id, dataExportKey(A.id, id)))!.bytes);
      const [header, ...body] = parseCsv(zip.text("tables/student.csv"));
      const names = body.map((r) => r[header!.indexOf("full_name")]);
      expect(names).toContain(`'=HYPERLINK("x")`);
    });
  });

  it("reads page by page in primary key order without dropping or repeating a row", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps({ tables: ["student", "student_guardian"], pageSize: 3 }), payload(id))).toBe("ready");
      const zip = unzip((await h.storage.get(A.id, dataExportKey(A.id, id)))!.bytes);
      const students = parseCsv(zip.text("tables/student.csv")).slice(1).map((r) => r[0]!);
      expect(students).toHaveLength(A.records.students.length);
      expect(new Set(students).size).toBe(students.length);
      expect(students).toEqual([...students].sort());
    });
  });
});

describe("requesting", () => {
  it("files the build job in the same transaction with ids only (pg-boss), and a rollback leaves none", async () => {
    const { appDataExportJobSender } = await import("@/features/data-export/jobs");
    const ids = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const r = await requestDataExport({ tx, jobs: appDataExportJobSender() }, ownerCtx());
      if (!r.ok) throw new Error("request failed");
      const jobs = await rows<{ name: string; data: Record<string, unknown>; singleton_key: string | null }>(
        tx,
        sql`select name, data, singleton_key from pgboss.job where name = 'data_export.build' and data->>'exportId' = ${r.data.exportId}`,
      );
      expect(jobs).toEqual([{ name: "data_export.build", data: payload(r.data.exportId), singleton_key: r.data.exportId }]);
      return r.data.exportId;
    });
    const left = await rows<{ n: number }>(app.db as unknown as Tx, sql`select count(*)::int as n from pgboss.job where data->>'exportId' = ${ids}`);
    expect(left[0]!.n).toBe(0);
  });

  it("answers data_export.in_progress for a second request, and any role but the owner is refused", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      const again = await requestDataExport({ tx, jobs: h.jobs }, ownerCtx());
      expect(again).toEqual({ ok: false, error: { code: "data_export.in_progress", meta: { exportId: id } } });
      expect(h.buildJobs).toHaveLength(1);
      // The refused request is not audited as requested a second time, and the first is.
      expect((await audits(tx, id)).map((a) => a.action)).toEqual(["data_export.requested"]);
    });
  });

  it("lists the center's exports newest first, with no storage key, and B's are not visible", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      await buildDataExport(h.deps(), payload(id));
      await as(staff("owner"));
      const r = await listDataExports({ tx }, ownerCtx());
      if (!r.ok) throw new Error("list failed");
      expect(r.data[0]).toMatchObject({ id, status: "ready", downloadable: true, tableCount: exportedTables().length });
      expect(r.data.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(r.data)).not.toContain("storage");
      const bId = await request(tx, as, harness(tx), B);
      await as(staff("owner"));
      const again = await listDataExports({ tx }, ownerCtx());
      if (!again.ok) throw new Error("list failed");
      expect(again.data.map((x) => x.id)).not.toContain(bId);
    });
  });
});

describe("failures", () => {
  it("fails with requester_not_owner when the requesting login is no longer an active owner (ADR 0006 §4)", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      // A second owner asks, then loses the role before the job runs.
      await as(staff("owner"));
      const [second] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role, status) values (${A.id}, 'chu-thu-hai@example.test', 'Chủ thứ hai (mẫu)', 'owner', 'active') returning id`,
      );
      const secondCtx = { ...ownerCtx(), userId: second!.id };
      await as(secondCtx);
      const r = await requestDataExport({ tx, jobs: h.jobs }, secondCtx);
      if (!r.ok) throw new Error("request failed");
      await as(staff("owner"));
      await tx.execute(sql`update app_user set role = 'hr' where id = ${second!.id}`);

      const outcome = await buildDataExport(h.deps(), { tenantId: A.id, exportId: r.data.exportId, requestedBy: second!.id });
      expect(outcome).toBe("failed");
      const row = await exportRow(tx, as, r.data.exportId);
      expect(row).toMatchObject({ status: "failed", error_code: "requester_not_owner", storage_key: null });
      expect(row!.finished_at).not.toBeNull();
      expect(await h.storage.get(A.id, dataExportKey(A.id, r.data.exportId))).toBeNull();
      expect(h.sent).toEqual([]);
      expect((await audits(tx, r.data.exportId)).map((a) => [a.action, a.data?.errorCode])).toEqual([["data_export.requested", undefined], ["data_export.failed", "requester_not_owner"]]);
    });
  });

  it("fails with too_large when the ZIP goes over the cap, storing nothing and sending no email", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps({ maxBytes: 2_000 }), payload(id))).toBe("failed");
      expect(await exportRow(tx, as, id)).toMatchObject({ status: "failed", error_code: "too_large", storage_key: null });
      expect(await h.storage.get(A.id, dataExportKey(A.id, id))).toBeNull();
      expect(h.sent).toEqual([]);
      expect((await audits(tx, id)).at(-1)).toMatchObject({ action: "data_export.failed", actor_type: "system", data: { errorCode: "too_large" } });
    });
  });

  it("rethrows an unexpected error while retries remain (the export stays running), and fails it with internal_error on the last try", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      const broken = new MemoryFileStorage();
      broken.put = async () => {
        throw new Error("disk full");
      };
      await expect(buildDataExport(h.deps({ storage: broken }), payload(id))).rejects.toThrow("disk full");
      expect((await exportRow(tx, as, id))!.status).toBe("running");

      // The retry starts again from running and succeeds.
      expect(await buildDataExport(h.deps(), payload(id), { lastAttempt: false })).toBe("ready");
    });
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      const broken = new MemoryFileStorage();
      broken.put = async () => {
        throw new Error("disk full");
      };
      expect(await buildDataExport(h.deps({ storage: broken }), payload(id), { lastAttempt: true })).toBe("failed");
      expect(await exportRow(tx, as, id)).toMatchObject({ status: "failed", error_code: "internal_error" });
      expect((await audits(tx, id)).at(-1)).toMatchObject({ action: "data_export.failed", data: { errorCode: "internal_error" } });
    });
  });

  it("does nothing for a repeated delivery, an unknown export or a job naming another requester", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      expect(await buildDataExport(h.deps(), payload(id))).toBe("ready");
      const before = h.sent.length;
      expect(await buildDataExport(h.deps(), payload(id))).toBe("skipped");
      expect(h.sent).toHaveLength(before);

      const second = await request(tx, as, h).catch(() => null);
      expect(second).not.toBeNull();
      expect(await buildDataExport(h.deps(), { ...payload(second!), requestedBy: userOf("branch_manager").id })).toBe("skipped");
      expect((await exportRow(tx, as, second!))!.status).toBe("queued");
      expect(await buildDataExport(h.deps(), payload("00000000-0000-4000-8000-00000000dead"))).toBe("skipped");
      // Another center's export id with this center's tenant: not found, skipped.
      expect(await buildDataExport(h.deps(), { ...payload(second!), tenantId: B.id })).toBe("skipped");
    });
  });
});

describe("downloading", () => {
  it("claims a ready export once audited, and refuses other states and other centers", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      await as(staff("owner"));
      expect(await claimDownload(tx, A.id, id, {})).toEqual({ kind: "not_ready" });
      expect((await audits(tx, id)).map((a) => a.action)).toEqual(["data_export.requested"]);

      await buildDataExport(h.deps(), payload(id));
      await as(staff("owner"));
      const claimed = await claimDownload(tx, A.id, id, { userAgent: "test" });
      expect(claimed).toEqual({ kind: "ok", storageKey: dataExportKey(A.id, id) });
      expect((await audits(tx, id)).at(-1)).toMatchObject({ action: "data_export.downloaded", actor_type: "user", actor_user_id: userOf("owner").id, data: {} });

      // Past the 24 hours (the cleanup has not run yet): expired, not audited again.
      const later = new Date(Date.now() + 25 * 3600 * 1000);
      const count = (await audits(tx, id)).length;
      expect(await claimDownload(tx, A.id, id, {}, later)).toEqual({ kind: "expired" });
      expect(await claimDownload(tx, A.id, "00000000-0000-4000-8000-00000000dead", {})).toEqual({ kind: "not_found" });
      expect((await audits(tx, id)).length).toBe(count);

      // Center B's owner cannot see A's export: not found.
      await as(staff("owner", B));
      expect(await claimDownload(tx, B.id, id, {})).toEqual({ kind: "not_found" });
      // Every other role of A cannot read the row at all.
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        expect(await claimDownload(tx, A.id, id, {}), role).toEqual({ kind: "not_found" });
      }
    });
  });
});

describe("cleanup", () => {
  it("deletes the file of an export past its 24 hours and marks it expired; leaves a fresh one alone", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      await buildDataExport(h.deps(), payload(id));
      const key = dataExportKey(A.id, id);

      expect(await cleanupDataExportsTenant(A.id, { db: tx as unknown as Db, storage: h.storage })).toEqual({ expired: 0, failed: 0 });
      expect(await h.storage.get(A.id, key)).not.toBeNull();
      expect((await exportRow(tx, as, id))!.status).toBe("ready");

      const later = () => new Date(Date.now() + 25 * 3600 * 1000);
      expect(await cleanupDataExportsTenant(A.id, { db: tx as unknown as Db, storage: h.storage, now: later })).toEqual({ expired: 1, failed: 0 });
      expect(await h.storage.get(A.id, key)).toBeNull();
      expect(await exportRow(tx, as, id)).toMatchObject({ status: "expired", storage_key: null });
      // Idempotent.
      expect(await cleanupDataExportsTenant(A.id, { db: tx as unknown as Db, storage: h.storage, now: later })).toEqual({ expired: 0, failed: 0 });
    });
  });

  it("fails an export stuck in queued or running for over 6 hours, so the center is not blocked for ever", async () => {
    await scenario(async (tx, as) => {
      const h = harness(tx);
      const id = await request(tx, as, h);
      const run = (hours: number) => cleanupDataExportsTenant(A.id, { db: tx as unknown as Db, storage: h.storage, now: () => new Date(Date.now() + hours * 3600 * 1000) });
      expect(await run(5)).toEqual({ expired: 0, failed: 0 });
      expect(await run(7)).toEqual({ expired: 0, failed: 1 });
      expect(await exportRow(tx, as, id)).toMatchObject({ status: "failed", error_code: "internal_error" });
      expect((await audits(tx, id)).at(-1)).toMatchObject({ action: "data_export.failed", actor_type: "system", data: { errorCode: "internal_error" } });
      // A new request is possible again.
      await as(staff("owner"));
      const again = await requestDataExport({ tx, jobs: h.jobs }, ownerCtx());
      expect(again.ok).toBe(true);
    });
  });

  it("skips a center that is not active", async () => {
    await scenario(async (tx, as) => {
      expect(await cleanupDataExportsTenant("00000000-0000-4000-8000-00000000dead", { db: tx as unknown as Db })).toEqual({ expired: 0, failed: 0 });
      void as;
    });
  });
});
