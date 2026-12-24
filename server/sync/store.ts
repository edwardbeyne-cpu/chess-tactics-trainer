/** What the sync server needs from a database. memory-store.ts and dynamo-store.ts provide it. */

export interface PartInfo {
  /** Fingerprint of the JSON text. */
  hash: string;
  /** Length of the JSON text. */
  size: number;
  /** Pieces it is stored in, when one is not enough. */
  chunks?: number;
}

export interface Profile {
  secretHash: string;
  /** Goes up by one with every change, so nobody overwrites what they have not seen. */
  rev: number;
  parts: Record<string, PartInfo>;
}

/** Compressed JSON text by part. */
export type Blobs = Map<string, Uint8Array>;

export interface Write {
  /** The profile exactly as it was read. The write only happens if it still is. */
  from: Profile;
  parts: Record<string, PartInfo>;
  put: Blobs;
  now: number;
}

/** The changed parts do not fit into one atomic write. */
export class TooLarge extends Error {}

export interface SyncStore {
  /** False if the id is taken. */
  create(id: string, secretHash: string, now: number): Promise<boolean>;
  read(id: string): Promise<Profile | null>;
  /** null when the parts were replaced since `profile` was read: read it again. */
  readParts(id: string, profile: Profile, keys: string[]): Promise<Blobs | null>;
  /** All or nothing. False when someone else was first. */
  write(id: string, change: Write): Promise<boolean>;
  /** False when the secret was already replaced. */
  replaceSecret(id: string, from: string, to: string, now: number): Promise<boolean>;
  /** Counts one use of `counter`. False, and not counted, once `limit` is reached. */
  countUp(counter: string, limit: number, forgetAt: number): Promise<boolean>;
}
