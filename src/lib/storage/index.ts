// Storage adapter (portability rule): object storage goes behind this interface so the
// provider can change. Files are private; there is no public URL.
// Only an in-memory implementation exists until hosting is decided (decision 0001).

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
}

export class MemoryFileStorage implements FileStorage {
  private objects = new Map<string, { bytes: Uint8Array; meta: StoredObjectMeta }>();

  async put(key: string, bytes: Uint8Array, meta: StoredObjectMeta) {
    if (!key.startsWith(`tenants/${meta.tenantId}/`)) throw new Error("Storage key must start with the tenant prefix");
    this.objects.set(key, { bytes: bytes.slice(), meta });
  }

  async get(tenantId: string, key: string) {
    const found = this.objects.get(key);
    return found && found.meta.tenantId === tenantId && key.startsWith(`tenants/${tenantId}/`) ? found : null;
  }
}
