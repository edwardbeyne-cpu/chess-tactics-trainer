/**
 * Stores profiles in one DynamoDB table.
 *
 *   Table: partition key "pk" (string), sort key "sk" (string), on-demand
 *   billing, time to live on the attribute "forgetAt".
 *
 *   PROFILE#<id>   HEAD                 secretHash, rev, parts (fingerprint, size and chunks of each)
 *   PROFILE#<id>   PART#<key>#<chunk>   hash, rev, data (compressed)
 *   COUNTER#<name> COUNTER              n, forgetAt
 *
 * An item holds at most 400 KB, so every part has its own item and a large one
 * is cut into chunks. HEAD and the changed parts are written in one
 * transaction. Reading several items is not a transaction, so what was read is
 * compared with the fingerprints in HEAD.
 */

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, TransactWriteCommand, UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { TooLarge, type Blobs, type PartInfo, type Profile, type SyncStore, type Write } from "./store.ts";

const CHUNK_BYTES = 380_000;
/** DynamoDB's own limits for one transaction, with a little room. */
const TRANSACTION_ITEMS = 100;
const TRANSACTION_BYTES = 3_800_000;
const BATCH_KEYS = 100;
const BATCH_TRIES = 6;

const pkOf = (id: string) => `PROFILE#${id}`;
const chunkKeys = (key: string, chunks = 1) => Array.from({ length: chunks }, (_, i) => `PART#${key}#${i}`);
const failedCheck = (e: unknown) => e instanceof Error && e.name === "ConditionalCheckFailedException";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PartItem { sk: string; hash: string; data: Uint8Array }

export class DynamoStore implements SyncStore {
  private readonly table: string;
  private readonly db: DynamoDBDocumentClient;

  constructor(table: string, db: DynamoDBDocumentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })) {
    this.table = table;
    this.db = db;
  }

  async create(id: string, secretHash: string, now: number): Promise<boolean> {
    try {
      await this.db.send(new PutCommand({
        TableName: this.table,
        Item: { pk: pkOf(id), sk: "HEAD", secretHash, rev: 0, parts: {}, createdAt: now, changedAt: now },
        ConditionExpression: "attribute_not_exists(pk)",
      }));
      return true;
    } catch (e) {
      if (failedCheck(e)) return false;
      throw e;
    }
  }

  async read(id: string): Promise<Profile | null> {
    const { Item } = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: pkOf(id), sk: "HEAD" }, ConsistentRead: true }));
    return Item ? { secretHash: Item.secretHash as string, rev: Item.rev as number, parts: Item.parts as Record<string, PartInfo> } : null;
  }

  async readParts(id: string, profile: Profile, keys: string[]): Promise<Blobs | null> {
    const wanted = keys.flatMap((key) => chunkKeys(key, profile.parts[key].chunks));
    const found = new Map<string, PartItem>();
    for (let i = 0; i < wanted.length; i += BATCH_KEYS) {
      let left: Array<Record<string, unknown>> = wanted.slice(i, i + BATCH_KEYS).map((sk) => ({ pk: pkOf(id), sk }));
      for (let n = 0; left.length > 0; n++) {
        if (n === BATCH_TRIES) throw new Error("DynamoDB is busy");
        if (n > 0) await pause(50 * 2 ** n);
        const res = await this.db.send(new BatchGetCommand({ RequestItems: { [this.table]: { Keys: left, ConsistentRead: true } } }));
        for (const item of (res.Responses?.[this.table] ?? []) as PartItem[]) found.set(item.sk, item);
        left = res.UnprocessedKeys?.[this.table]?.Keys ?? [];
      }
    }
    const blobs: Blobs = new Map();
    for (const key of keys) {
      const chunks = chunkKeys(key, profile.parts[key].chunks).map((sk) => found.get(sk));
      if (!chunks.every((c) => c?.hash === profile.parts[key].hash)) return null;
      blobs.set(key, Buffer.concat(chunks.map((c) => c!.data)));
    }
    return blobs;
  }

  async write(id: string, { from, parts, put, now }: Write): Promise<boolean> {
    const pk = pkOf(id);
    const rev = from.rev + 1;
    const next: Record<string, PartInfo> = { ...parts };
    const items: Array<{ pk: string; sk: string; hash: string; rev: number; data: Uint8Array }> = [];
    for (const [key, blob] of put) {
      const { hash, size } = parts[key];
      const chunks = Math.max(1, Math.ceil(blob.length / CHUNK_BYTES));
      next[key] = { hash, size, ...(chunks > 1 && { chunks }) };
      chunkKeys(key, chunks).forEach((sk, i) => items.push({ pk, sk, hash, rev, data: blob.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES) }));
    }
    if (items.length + 1 > TRANSACTION_ITEMS || items.reduce((n, i) => n + i.data.length, 0) > TRANSACTION_BYTES) throw new TooLarge();

    try {
      await this.db.send(new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.table, Key: { pk, sk: "HEAD" },
              UpdateExpression: "SET rev = :rev, parts = :parts, changedAt = :now",
              ConditionExpression: "rev = :seen AND secretHash = :secret",
              ExpressionAttributeValues: { ":rev": rev, ":parts": next, ":now": now, ":seen": from.rev, ":secret": from.secretHash },
            },
          },
          ...items.map((Item) => ({ Put: { TableName: this.table, Item } })),
        ],
      }));
    } catch (e) {
      const { name, CancellationReasons } = e as { name?: string; CancellationReasons?: Array<{ Code?: string }> };
      const lost = ["ConditionalCheckFailed", "TransactionConflict"];
      if (name === "TransactionCanceledException" && CancellationReasons?.some((r) => lost.includes(r.Code ?? ""))) return false;
      throw e;
    }
    await this.sweep(pk, from, next);
    return true;
  }

  /**
   * Delete what the new HEAD no longer mentions. Leftovers do no harm, so a
   * failure here is ignored. An item written since then has a higher rev and stays.
   */
  private async sweep(pk: string, from: Profile, next: Record<string, PartInfo>): Promise<void> {
    const kept = new Set(Object.entries(next).flatMap(([key, p]) => chunkKeys(key, p.chunks)));
    const gone = Object.entries(from.parts).flatMap(([key, p]) => chunkKeys(key, p.chunks)).filter((sk) => !kept.has(sk));
    await Promise.allSettled(gone.map((sk) => this.db.send(new DeleteCommand({
      TableName: this.table, Key: { pk, sk },
      ConditionExpression: "rev <= :seen", ExpressionAttributeValues: { ":seen": from.rev },
    }))));
  }

  async replaceSecret(id: string, from: string, to: string, now: number): Promise<boolean> {
    try {
      await this.db.send(new UpdateCommand({
        TableName: this.table, Key: { pk: pkOf(id), sk: "HEAD" },
        UpdateExpression: "SET secretHash = :to, changedAt = :now",
        ConditionExpression: "secretHash = :from",
        ExpressionAttributeValues: { ":to": to, ":from": from, ":now": now },
      }));
      return true;
    } catch (e) {
      if (failedCheck(e)) return false;
      throw e;
    }
  }

  async countUp(counter: string, limit: number, forgetAt: number): Promise<boolean> {
    try {
      await this.db.send(new UpdateCommand({
        TableName: this.table, Key: { pk: `COUNTER#${counter}`, sk: "COUNTER" },
        UpdateExpression: "SET forgetAt = :forgetAt ADD n :one",
        ConditionExpression: "attribute_not_exists(n) OR n < :limit",
        ExpressionAttributeValues: { ":one": 1, ":limit": limit, ":forgetAt": Math.ceil(forgetAt / 1000) },
      }));
      return true;
    } catch (e) {
      if (failedCheck(e)) return false;
      throw e;
    }
  }
}
