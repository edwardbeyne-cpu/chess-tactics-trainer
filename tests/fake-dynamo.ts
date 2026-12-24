/**
 * Just enough DynamoDB to run the real adapter against: conditions, updates
 * and all-or-nothing transactions, for the exact expressions it uses. Anything
 * else throws, so a changed expression cannot pass by accident.
 */
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

type Item = Record<string, unknown>;
interface Input {
  TableName: string; Key: Item; Item: Item; UpdateExpression: string; ConditionExpression?: string;
  ExpressionAttributeValues: Item; TransactItems: Array<Record<string, Input>>; RequestItems: Record<string, { Keys: Item[] }>;
}

const fail = (name: string, more: object = {}) => Object.assign(new Error(name), { name }, more);

export class FakeDynamo {
  readonly items = new Map<string, Item>();
  /** Largest item and transaction seen, to compare with the real limits. */
  largestItem = 0;
  largestTransaction = 0;
  /** Leave this many keys of the next batch read unprocessed, as DynamoDB may. */
  skipKeys = 0;
  beforeBatchGet: (() => Promise<void>) | null = null;

  get client(): DynamoDBDocumentClient {
    return { send: (command: { constructor: { name: string }; input: Input }) => this.send(command) } as unknown as DynamoDBDocumentClient;
  }

  private keyOf = (k: Item) => `${k.pk}|${k.sk}`;

  private holds(item: Item | undefined, condition: string | undefined, values: Item): boolean {
    if (!condition) return true;
    const test = (part: string): boolean => {
      const missing = /^attribute_not_exists\((\w+)\)$/.exec(part);
      if (missing) return item?.[missing[1]] === undefined;
      const compare = /^(\w+) (=|<|<=) (:\w+)$/.exec(part);
      if (!compare) throw new Error(`condition not supported: ${part}`);
      const [, name, op, value] = compare;
      const have = item?.[name];
      if (have === undefined) return false;
      const want = values[value];
      return op === "=" ? have === want : op === "<" ? (have as number) < (want as number) : (have as number) <= (want as number);
    };
    return condition.split(" OR ").some((any) => any.split(" AND ").every(test));
  }

  private put(item: Item): void {
    const size = Object.values(item).reduce((n: number, v) => n + (v instanceof Uint8Array ? v.length : JSON.stringify(v).length), 0);
    this.largestItem = Math.max(this.largestItem, size);
    if (size > 400_000) throw fail("ValidationException");
    this.items.set(this.keyOf(item), item);
  }

  private update({ Key, UpdateExpression, ExpressionAttributeValues: values }: Input): void {
    const item: Item = { ...this.items.get(this.keyOf(Key)), ...Key };
    const [, set, add] = /^SET (.+?)(?: ADD (.+))?$/.exec(UpdateExpression)!;
    for (const part of set.split(", ")) {
      const [name, value] = part.split(" = ");
      item[name] = structuredClone(values[value]);
    }
    if (add) {
      const [name, value] = add.split(" ");
      item[name] = ((item[name] as number) ?? 0) + (values[value] as number);
    }
    this.put(item);
  }

  private async send({ constructor: { name }, input }: { constructor: { name: string }; input: Input }): Promise<unknown> {
    const check = (i: Input, key: Item) => this.holds(this.items.get(this.keyOf(key)), i.ConditionExpression, i.ExpressionAttributeValues ?? {});
    switch (name) {
      case "GetCommand": return { Item: structuredClone(this.items.get(this.keyOf(input.Key))) };
      case "PutCommand":
        if (!check(input, input.Item)) throw fail("ConditionalCheckFailedException");
        this.put(input.Item);
        return {};
      case "UpdateCommand":
        if (!check(input, input.Key)) throw fail("ConditionalCheckFailedException");
        this.update(input);
        return {};
      case "DeleteCommand":
        if (!check(input, input.Key)) throw fail("ConditionalCheckFailedException");
        this.items.delete(this.keyOf(input.Key));
        return {};
      case "BatchGetCommand": {
        await this.beforeBatchGet?.();
        const [table, { Keys }] = Object.entries(input.RequestItems)[0];
        if (Keys.length > 100) throw fail("ValidationException");
        const now = Keys.slice(0, Keys.length - Math.min(this.skipKeys, Keys.length - 1));
        const left = Keys.slice(now.length);
        this.skipKeys = 0;
        const found = now.map((k) => this.items.get(this.keyOf(k))).filter((i): i is Item => i !== undefined);
        return { Responses: { [table]: structuredClone(found) }, UnprocessedKeys: left.length ? { [table]: { Keys: left } } : {} };
      }
      case "TransactWriteCommand": {
        if (input.TransactItems.length > 100) throw fail("ValidationException");
        this.largestTransaction = Math.max(this.largestTransaction, input.TransactItems.length);
        const all = input.TransactItems.map((i) => Object.entries(i)[0]);
        const ok = all.map(([, i]) => check(i, i.Key ?? i.Item));
        if (ok.includes(false)) {
          throw fail("TransactionCanceledException", { CancellationReasons: ok.map((k) => ({ Code: k ? "None" : "ConditionalCheckFailed" })) });
        }
        for (const [kind, i] of all) if (kind === "Put") this.put(i.Item); else this.update(i);
        return {};
      }
      default: throw new Error(`command not supported: ${name}`);
    }
  }
}
