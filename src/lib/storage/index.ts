// Storage adapter (portability rule): object storage goes behind this interface so the
// provider can change. Files are private; there is no public URL.
// Only an in-memory implementation exists until hosting is decided (decision 0001).

export type StoredObjectMeta = {
  tenantId: string;
  contentType: string;
  byteLength: number;
};

export interface FileStorage {
  put(key: string, bytes: Uint8Array, meta: StoredObjectMeta): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; meta: StoredObjectMeta } | null>;
}

export class MemoryFileStorage implements FileStorage {
  private objects = new Map<string, { bytes: Uint8Array; meta: StoredObjectMeta }>();

  async put(key: string, bytes: Uint8Array, meta: StoredObjectMeta) {
    this.objects.set(key, { bytes: bytes.slice(), meta });
  }

  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
}
