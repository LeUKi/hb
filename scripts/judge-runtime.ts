// The modules that run in a 代码判定红包's sandbox beside the sender's
// judge.js, copied from kit/runtime into the API as JSON so the Worker can
// hand them to Dynamic Workers (docs/programmable-hongbao-design.md §7).
// `bun scripts/judge-runtime.ts` writes the copy; `--check` fails if stale.
// This is what a judge.js written with hooks runs beside (docs/judge-hooks-
// design.md §1). One with judge(), and every opened 红包 of an earlier
// protocol, keeps the runtime it had, frozen, in kit/runtime/frozen
// (v1.json to v5.json, by protocol).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SANDBOX_MODULES = [
  "main.mjs",
  "prelude.mjs",
  "tools.mjs",
  "hooks.mjs",
  "reading.mjs",
  "codes.mjs",
  "hash.mjs",
  "money.mjs",
  "network.mjs",
  "random.mjs",
  "text.mjs",
  "time.mjs",
] as const;

const root = join(import.meta.dirname, "..");
export const RUNTIME_COPY = join(
  root,
  "apps/api/src/judge/runtime.generated.json",
);
/** Protocol v1's runtime as 红包 opened with it, never written again. */
export const FROZEN_V1 = join(root, "kit/runtime/frozen/v1.json");
/** Protocol v2's (联网), frozen as v3 came (2026-10-28). */
export const FROZEN_V2 = join(root, "kit/runtime/frozen/v2.json");
/** Protocol v3's (参数, 判定器), frozen as v4 came (2026-10-29). */
export const FROZEN_V3 = join(root, "kit/runtime/frozen/v3.json");
/** Protocol v4's (公开数据, setup), frozen as v5 came (2026-10-30). */
export const FROZEN_V4 = join(root, "kit/runtime/frozen/v4.json");
/** Protocol v5's (暂记和结算, 定时更新), frozen as the hooks came (2026-12-31). */
export const FROZEN_V5 = join(root, "kit/runtime/frozen/v5.json");

export function runtimeCopy() {
  const modules: Record<string, string> = {};
  for (const name of SANDBOX_MODULES)
    modules[name] = readFileSync(join(root, "kit/runtime", name), "utf8");
  return `${JSON.stringify(modules, null, 2)}\n`;
}

if (import.meta.main) {
  const expected = runtimeCopy();
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(RUNTIME_COPY, "utf8");
    } catch {}
    if (current !== expected) {
      console.error(
        "apps/api/src/judge/runtime.generated.json is stale: run bun scripts/judge-runtime.ts",
      );
      process.exit(1);
    }
  } else {
    writeFileSync(RUNTIME_COPY, expected);
    console.log(
      `Wrote ${SANDBOX_MODULES.length} modules to apps/api/src/judge/runtime.generated.json`,
    );
  }
}
