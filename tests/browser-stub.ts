/** Just enough browser for code that only needs localStorage. */
export class FakeStorage {
  private data = new Map<string, string>();
  full = false;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) {
    if (this.full) throw new Error("QuotaExceededError");
    this.data.set(k, String(v));
  }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
}

export function installBrowser(): FakeStorage {
  const storage = new FakeStorage();
  Object.assign(globalThis, { localStorage: storage, window: globalThis });
  return storage;
}
