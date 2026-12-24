/** npm start: the exported site as CloudFront would serve it, on http://localhost:3000. */
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { createSite } from "./site.mjs";

if (!existsSync("out/index.html")) {
  console.error("There is no export yet. Run: npm run build");
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
const respond = createSite({ folder: "out" });

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { status, headers, body } = await respond({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
  res.writeHead(status, headers).end(body);
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
