// Builds the ZIP of the owner's data export (issue #181, ADR 0018 §4, architecture.md §4
// "Migrated: data export"). Runs inside `withTenantSnapshot` as the requesting owner, so the files
// can never hold more than the owner may read, and all tables come from one snapshot. No
// "server-only": the worker runs under tsx outside Next.
//
// The ZIP is assembled in memory (the storage adapter takes whole byte arrays) with a size cap.
// Table and column names come only from the table classification and the catalogue
// (information_schema, pg_index), never from input, and are quoted with sql.identifier.
import { sql } from "drizzle-orm";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";
import type { Tx } from "@/db";
import type { FileStorage } from "@/lib/storage";
import { csvColumnKind, csvHeader, csvRow, TIMESTAMP_FORMAT, type CsvColumnKind } from "./csv";
import { exportedTables } from "./tables";

/** Rows read per query, in primary key order. */
export const DATA_EXPORT_PAGE_SIZE = 5_000;
/** The format of manifest.json. */
export const DATA_EXPORT_FORMAT_VERSION = 1;

/** The ZIP went over the size cap (`DATA_EXPORT_MAX_BYTES`): the export fails with `too_large`. */
export class ExportTooLargeError extends Error {
  constructor() {
    super("the export is over the size cap");
    this.name = "ExportTooLargeError";
  }
}

type ColumnInfo = { name: string; dataType: string; udtName: string };
type PkColumn = { name: string; type: string };

/** The `select` expression that prints a column as text in the export's format (null stays null). */
export function columnSelect(col: ColumnInfo) {
  const id = sql.identifier(col.name);
  if (col.dataType === "timestamp with time zone") return sql`to_char(${id} at time zone 'UTC', ${sql.raw(`'${TIMESTAMP_FORMAT}'`)})`;
  if (col.dataType === "date") return sql`to_char(${id}, 'YYYY-MM-DD')`;
  if (col.dataType === "ARRAY") return sql`to_json(${id})::text`;
  return sql`${id}::text`;
}

async function columnsOf(tx: Tx, table: string): Promise<ColumnInfo[]> {
  const rows = (await tx.execute(
    sql`select column_name, data_type, udt_name from information_schema.columns
         where table_schema = 'public' and table_name = ${table} order by ordinal_position`,
  )) as unknown as { column_name: string; data_type: string; udt_name: string }[];
  return rows.map((r) => ({ name: r.column_name, dataType: r.data_type, udtName: r.udt_name }));
}

async function primaryKeyOf(tx: Tx, table: string): Promise<PkColumn[]> {
  const rows = (await tx.execute(
    sql`select a.attname as name, format_type(a.atttypid, a.atttypmod) as type
          from pg_index i
          join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
         where i.indrelid = ${`public.${table}`}::regclass and i.indisprimary
         order by array_position(i.indkey::int2[], a.attnum)`,
  )) as unknown as { name: string; type: string }[];
  return rows;
}

/** A type name from the catalogue, checked before it goes into a cast. */
const SAFE_TYPE = /^[a-z][a-z0-9 ]*(\([0-9, ]+\))?(\[\])?$/;

export type BuildInput = {
  exportId: string;
  tenantId: string;
  centerName: string;
  now: Date;
  storage: Pick<FileStorage, "get">;
  /** Largest ZIP in bytes; over it, ExportTooLargeError. */
  maxBytes: number;
  /** Text of README.txt (messages/vi.json `dataExport.readme`). */
  readme: string;
  pageSize?: number;
  /** Tests: limit the tables read. */
  tables?: readonly string[];
};

export type BuildResult = { bytes: Uint8Array; tableCount: number; fileCount: number };

type ManifestTable = { name: string; file: string; rows: number; columns: string[] };
type ManifestFile = { path: string; table: string; row: string; column: string; size: number | null; contentType: string | null; missing: boolean };

/**
 * Reads every exported table (ADR 0018 §3) page by page and returns the ZIP: `manifest.json`,
 * `README.txt`, `tables/<table>.csv` and `files/<table>/<row id>/<column>`. Call it inside
 * `withTenantSnapshot` (REPEATABLE READ, READ ONLY) with the owner's context.
 */
export async function buildExportZip(tx: Tx, input: BuildInput): Promise<BuildResult> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let overCap = false;
  let zipError: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) {
      zipError = err;
      return;
    }
    chunks.push(chunk);
    size += chunk.length;
    if (size > input.maxBytes) overCap = true;
  });
  const check = () => {
    if (zipError) throw zipError;
    if (overCap) throw new ExportTooLargeError();
  };

  const pageSize = input.pageSize ?? DATA_EXPORT_PAGE_SIZE;
  const manifestTables: ManifestTable[] = [];
  const manifestFiles: ManifestFile[] = [];
  /** ZIP path -> storage key of an uploaded file found in an exported row. */
  const pendingKeys = new Map<string, string>();
  const wanted = input.tables ? new Set(input.tables) : null;

  for (const { table, omit, files } of exportedTables()) {
    if (wanted && !wanted.has(table)) continue;
    const omitted = new Set(omit);
    const columns = (await columnsOf(tx, table)).filter((c) => !omitted.has(c.name));
    if (columns.length === 0) throw new Error(`no readable columns in ${table}`);
    const pk = await primaryKeyOf(tx, table);
    if (pk.length === 0) throw new Error(`table ${table} has no primary key`);
    for (const p of pk) if (!SAFE_TYPE.test(p.type)) throw new Error(`unexpected primary key type in ${table}`);
    const kinds: CsvColumnKind[] = columns.map((c) => csvColumnKind(c.dataType));
    const fileColumns = columns.filter((c) => files.includes(c.name));

    const file = new ZipDeflate(`tables/${table}.csv`, { level: 6 });
    zip.add(file);
    file.push(strToU8(csvHeader(columns.map((c) => c.name))), false);
    check();

    const selectList = sql.join(
      [
        ...columns.map((c, i) => sql`${columnSelect(c)} as ${sql.identifier(`c${i}`)}`),
        ...pk.map((p, i) => sql`${sql.identifier(p.name)}::text as ${sql.identifier(`pk${i}`)}`),
      ],
      sql`, `,
    );
    const orderBy = sql.join(pk.map((p) => sql.identifier(p.name)), sql`, `);
    let after: string[] | null = null;
    let rowCount = 0;
    for (;;) {
      const where = after
        ? sql` where (${sql.join(pk.map((p) => sql.identifier(p.name)), sql`, `)}) > (${sql.join(
            pk.map((p, i) => sql`${after![i]}::${sql.raw(p.type)}`),
            sql`, `,
          )})`
        : sql``;
      const rows = (await tx.execute(
        sql`select ${selectList} from ${sql.identifier("public")}.${sql.identifier(table)}${where} order by ${orderBy} limit ${pageSize}`,
      )) as unknown as Record<string, string | null>[];
      if (rows.length === 0) break;
      let text = "";
      for (const r of rows) {
        text += csvRow(columns.map((_, i) => r[`c${i}`] ?? null), kinds);
        for (const fc of fileColumns) {
          const idx = columns.indexOf(fc);
          const key = r[`c${idx}`];
          if (key) {
            const rowId = pk.map((_, i) => r[`pk${i}`]).join("-");
            manifestFiles.push({ path: `files/${table}/${rowId}/${fc.name}`, table, row: rowId, column: fc.name, size: null, contentType: null, missing: false });
            pendingKeys.set(manifestFiles[manifestFiles.length - 1]!.path, key);
          }
        }
      }
      file.push(strToU8(text), false);
      check();
      rowCount += rows.length;
      const last = rows[rows.length - 1]!;
      after = pk.map((_, i) => last[`pk${i}`] as string);
      if (rows.length < pageSize) break;
    }
    file.push(new Uint8Array(0), true);
    check();
    manifestTables.push({ name: table, file: `tables/${table}.csv`, rows: rowCount, columns: columns.map((c) => c.name) });
  }

  // Uploaded files: each object is copied as it is; one that is gone is listed as missing, not a failure.
  let fileCount = 0;
  for (const m of manifestFiles) {
    const key = pendingKeys.get(m.path)!;
    const found = await input.storage.get(input.tenantId, key);
    if (!found) {
      m.missing = true;
      continue;
    }
    const entry = new ZipPassThrough(m.path);
    zip.add(entry);
    entry.push(found.bytes, true);
    m.size = found.bytes.length;
    m.contentType = found.meta.contentType;
    fileCount += 1;
    check();
  }

  const manifest = {
    formatVersion: DATA_EXPORT_FORMAT_VERSION,
    exportId: input.exportId,
    center: input.centerName,
    createdAt: input.now.toISOString(),
    tables: manifestTables,
    files: manifestFiles.map(({ path, size, contentType, missing }) => ({ path, size, contentType, missing })),
  };
  for (const [name, text] of [
    ["manifest.json", JSON.stringify(manifest, null, 2)],
    ["README.txt", input.readme],
  ] as const) {
    const f = new ZipDeflate(name, { level: 6 });
    zip.add(f);
    f.push(strToU8(text), true);
  }
  zip.end();
  check();

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  return { bytes, tableCount: manifestTables.length, fileCount };
}
