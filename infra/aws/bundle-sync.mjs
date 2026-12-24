/**
 * Packs the sync handler into the one file Lambda runs.
 * Usage: node infra/aws/bundle-sync.mjs <entry> <output.mjs>
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown"; // comes with vitest

const [entry, file] = process.argv.slice(2);
try {
  const bundle = await rolldown({
    input: resolve(entry),
    platform: "node",
    resolve: { alias: { "@": fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "") } },
    external: [/^@aws-sdk\//], // part of Lambda's Node.js
    onLog(level, log, next) {
      // Only a warning by default, but it would crash on the first request.
      if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
      next(level, log);
    },
  });
  const { output } = await bundle.write({ file, format: "esm", codeSplitting: false });
  if (!output[0].exports.includes("handler")) throw new Error(`${entry} does not export a function called handler.`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
