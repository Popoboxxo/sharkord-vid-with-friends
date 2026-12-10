/**
 * Small key/value storage seam shared by every co-watching use case.
 *
 * The host offers `ctx.storage` (server-wide, JSON values, survives plugin
 * updates and server restarts). Tests and hosts without that namespace get an
 * in-memory implementation with the same semantics, so every store is written
 * against one interface and can be exercised without a running Sharkord.
 */

export type KeyValueStorage = {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: {
    prefix?: string;
    limit?: number;
    after?: string;
  }): Promise<{ key: string; value: unknown }[]>;
};

/** JSON copy, so callers cannot mutate a stored value through their reference. */
const jsonCopy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** In-memory stand-in for `ctx.storage`, used by tests and by older hosts. */
export class MemoryStorage implements KeyValueStorage {
  private readonly entries = new Map<string, unknown>();

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return jsonCopy(this.entries.get(key)) as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    this.entries.set(key, jsonCopy(value));
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async list(options: { prefix?: string; limit?: number; after?: string } = {}): Promise<{ key: string; value: unknown }[]> {
    const prefix = options.prefix ?? "";
    const limit = options.limit ?? 100;
    const after = options.after;
    const keys = [...this.entries.keys()]
      .filter((key) => key.startsWith(prefix) && (after === undefined || key > after))
      .sort();
    return keys.slice(0, limit).map((key) => ({ key, value: jsonCopy(this.entries.get(key)) }));
  }
}

/**
 * Pick the host storage when the context has one, otherwise a private memory
 * store. A missing namespace is a capability gap, not an error: the plugin
 * keeps working, it just forgets across restarts.
 */
export const resolvePluginStorage = (ctx: { storage?: KeyValueStorage }): KeyValueStorage =>
  ctx.storage && typeof ctx.storage.get === "function" ? ctx.storage : new MemoryStorage();
