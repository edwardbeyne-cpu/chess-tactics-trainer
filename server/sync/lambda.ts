/**
 * AWS Lambda entry point, for a Function URL or an API Gateway HTTP API
 * (payload format 2.0).
 *
 * Environment: SYNC_TABLE, the DynamoDB table described in dynamo-store.ts.
 * SYNC_BEHIND_CLOUDFRONT=1 when only CloudFront can reach the function: the
 * caller's address then comes from the header CloudFront sets. Anyone else
 * could forge that header, so it is ignored otherwise.
 */

import { DynamoStore } from "./dynamo-store.ts";
import { createSyncHandler, type SyncHandler } from "./handler.ts";

export interface HttpEvent {
  rawPath: string;
  rawQueryString?: string;
  headers: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext: { domainName?: string; http: { method: string; sourceIp?: string } };
}

export interface HttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: boolean;
}

function toRequest(event: HttpEvent): Request {
  const { method } = event.requestContext.http;
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers)) if (value !== undefined) headers.set(name, value);
  const body = event.body === undefined || method === "GET" || method === "HEAD"
    ? undefined
    : Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
  return new Request(`https://${event.requestContext.domainName ?? "localhost"}${event.rawPath}`, { method, headers, body });
}

function callerAddress(event: HttpEvent): string {
  // "address:port", and an IPv6 address contains colons itself.
  const viewer = process.env.SYNC_BEHIND_CLOUDFRONT === "1" ? event.headers["cloudfront-viewer-address"]?.replace(/:\d+$/, "") : undefined;
  return viewer ?? event.requestContext.http.sourceIp ?? "unknown";
}

export function toLambda(handle: SyncHandler): (event: HttpEvent) => Promise<HttpResult> {
  return async (event) => {
    const response = await handle(toRequest(event), callerAddress(event));
    return {
      statusCode: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()).toString("base64"),
      isBase64Encoded: true,
    };
  };
}

let ready: ((event: HttpEvent) => Promise<HttpResult>) | null = null;

export async function handler(event: HttpEvent): Promise<HttpResult> {
  const table = process.env.SYNC_TABLE;
  if (!table) throw new Error("SYNC_TABLE is not set");
  ready ??= toLambda(createSyncHandler({ store: new DynamoStore(table) })); // kept while the function stays warm
  return ready(event);
}
