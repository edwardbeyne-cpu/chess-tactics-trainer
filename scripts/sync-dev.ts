/**
 * The sync server for local work. Everything is in memory and gone when it stops.
 *
 *   npm run sync:dev
 *   NEXT_PUBLIC_SYNC=1 SYNC_DEV_API=http://127.0.0.1:4320 npm run dev
 */

import { createServer } from "node:http";
import { createSyncHandler } from "../server/sync/handler.ts";
import { MemoryStore } from "../server/sync/memory-store.ts";

const port = Number(process.env.SYNC_DEV_PORT ?? 4320);
const handle = createSyncHandler({ store: new MemoryStore(), limits: { newProfilesPerAddress: 1000, newProfilesPerDay: 1000 } });

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, String(value));
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const response = await handle(
    new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined }),
    req.socket.remoteAddress
  );
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, "127.0.0.1", () => console.log(`Sync server for local work: http://127.0.0.1:${port}`));
