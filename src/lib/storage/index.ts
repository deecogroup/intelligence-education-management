// Storage adapter (portability rule): object storage goes behind this interface so the
// provider can change. Files are private; there is no public URL.
// Two implementations until hosting is decided (decision 0001): memory (tests and local work
// without a disk) and a local directory (FILE_STORAGE_DIR; a mounted volume in containers).
// A cloud blob adapter replaces the directory one once hosting is chosen.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";

export type StoredObjectMeta = {
  tenantId: string;
  branchId?: string;
  contentType: string;
  byteLength: number;
};

export interface FileStorage {
  put(key: string, bytes: Uint8Array, meta: StoredObjectMeta): Promise<void>;
  /** Returns null for an object of another tenant, as if it did not exist. */
  get(tenantId: string, key: string): Promise<{ bytes: Uint8Array; meta: StoredObjectMeta } | null>;
  /**
   * Removes an object (the data export's cleanup, #181). Idempotent: a missing object, or one of
   * another tenant, is not an error and nothing is removed. Same tenant-prefix rule as `get`.
   */
  delete(tenantId: string, key: string): Promise<void>;
}

// Keys are built from ids only (never file names, which may hold personal data):
// `tenants/<tenant>/...`, lowercase letters, digits, dashes and slashes.
const KEY_PATTERN = /^tenants\/[0-9a-z-]+(\/[0-9a-z_-]+)+$/;

function assertKey(key: string, tenantId: string) {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid storage key");
  if (!key.startsWith(`tenants/${tenantId}/`)) throw new Error("Storage key must start with the tenant prefix");
}

const belongsTo = (key: string, tenantId: string) => KEY_PATTERN.test(key) && key.startsWith(`tenants/${tenantId}/`);

export class MemoryFileStorage implements FileStorage {
  private objects = new Map<string, { bytes: Uint8Array; meta: StoredObjectMeta }>();

  async put(key: string, bytes: Uint8Array, meta: StoredObjectMeta) {
    assertKey(key, meta.tenantId);
    this.objects.set(key, { bytes: bytes.slice(), meta });
  }

  async get(tenantId: string, key: string) {
    if (!belongsTo(key, tenantId)) return null;
    const found = this.objects.get(key);
    return found && found.meta.tenantId === tenantId ? { bytes: found.bytes.slice(), meta: found.meta } : null;
  }

  async delete(tenantId: string, key: string) {
    if (!belongsTo(key, tenantId)) return;
    const found = this.objects.get(key);
    if (found && found.meta.tenantId === tenantId) this.objects.delete(key);
  }
}

/**
 * Files in a local directory: `<root>/<key>` holds the bytes and `<root>/<key>.meta.json` the
 * metadata. Owner-only permissions; writes go to a temporary name first, so a reader never sees
 * half a file. The key pattern excludes `.` so a key cannot leave the root.
 */
export class DirectoryFileStorage implements FileStorage {
  constructor(private readonly root: string) {
    if (!path.isAbsolute(root)) throw new Error("FILE_STORAGE_DIR must be an absolute path");
  }

  private file(key: string) {
    const full = path.resolve(this.root, ...key.split("/"));
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return full;
  }

  async put(key: string, bytes: Uint8Array, meta: StoredObjectMeta) {
    assertKey(key, meta.tenantId);
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(`${tmp}m`, JSON.stringify(meta), { mode: 0o600 });
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, file);
    await rename(`${tmp}m`, `${file}.meta.json`);
  }

  async get(tenantId: string, key: string) {
    if (!belongsTo(key, tenantId)) return null;
    const file = this.file(key);
    try {
      const meta = JSON.parse(await readFile(`${file}.meta.json`, "utf8")) as StoredObjectMeta;
      if (meta.tenantId !== tenantId) return null;
      return { bytes: new Uint8Array(await readFile(file)), meta };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async delete(tenantId: string, key: string) {
    if (!belongsTo(key, tenantId)) return;
    const file = this.file(key);
    // The owner is read from the metadata, so one tenant can never remove another's object.
    try {
      const meta = JSON.parse(await readFile(`${file}.meta.json`, "utf8")) as StoredObjectMeta;
      if (meta.tenantId !== tenantId) return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    await rm(file, { force: true });
    await rm(`${file}.meta.json`, { force: true });
  }
}

const globalForStorage = globalThis as unknown as { __iemFileStorage?: FileStorage };

/**
 * The app's file storage, chosen by environment: FILE_STORAGE_DIR set = that directory;
 * unset = in memory (lost on restart), refused in production.
 */
export function fileStorage(): FileStorage {
  if (!globalForStorage.__iemFileStorage) {
    const { FILE_STORAGE_DIR, NODE_ENV } = env();
    if (FILE_STORAGE_DIR) globalForStorage.__iemFileStorage = new DirectoryFileStorage(FILE_STORAGE_DIR);
    else if (NODE_ENV === "production") throw new Error("FILE_STORAGE_DIR is required in production");
    else globalForStorage.__iemFileStorage = new MemoryFileStorage();
  }
  return globalForStorage.__iemFileStorage;
}
