/** Keeps everything in memory: for tests and local development. */

import type { Blobs, Profile, SyncStore, Write } from "./store.ts";

interface Entry {
  profile: Profile;
  blobs: Blobs;
}

export class MemoryStore implements SyncStore {
  private readonly entries = new Map<string, Entry>();
  private readonly counters = new Map<string, number>();

  async create(id: string, secretHash: string): Promise<boolean> {
    if (this.entries.has(id)) return false;
    this.entries.set(id, { profile: { secretHash, rev: 0, parts: {} }, blobs: new Map() });
    return true;
  }

  async read(id: string): Promise<Profile | null> {
    return structuredClone(this.entries.get(id)?.profile ?? null);
  }

  async readParts(id: string, profile: Profile, keys: string[]): Promise<Blobs | null> {
    const entry = this.entries.get(id);
    if (entry?.profile.rev !== profile.rev) return null;
    return new Map(keys.map((key) => [key, entry.blobs.get(key)!]));
  }

  async write(id: string, { from, parts, put }: Write): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry || entry.profile.rev !== from.rev || entry.profile.secretHash !== from.secretHash) return false;
    const all = new Map([...entry.blobs, ...put]);
    this.entries.set(id, {
      profile: { ...from, rev: from.rev + 1, parts: structuredClone(parts) },
      blobs: new Map([...all].filter(([key]) => Object.hasOwn(parts, key))),
    });
    return true;
  }

  async replaceSecret(id: string, from: string, to: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry || entry.profile.secretHash !== from) return false;
    entry.profile.secretHash = to;
    return true;
  }

  async countUp(counter: string, limit: number): Promise<boolean> {
    const n = this.counters.get(counter) ?? 0;
    if (n >= limit) return false;
    this.counters.set(counter, n + 1);
    return true;
  }
}
