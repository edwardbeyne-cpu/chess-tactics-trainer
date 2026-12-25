/** Loads the app's own chess rules (TypeScript, with "@/" paths) into Node, for scripts/build-defend.mjs. */

import { registerHooks } from "node:module";

registerHooks({
  resolve: (name, context, next) => next(name.startsWith("@/") ? new URL(`../${name.slice(2)}.ts`, import.meta.url).href : name, context),
});

export const { winChance, tacticIn, inWords } = await import("../lib/moments.ts");
