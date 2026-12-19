import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The 社区 mini app bundles parts of the 红包 page (hero, cover-data,
// roster-panel). 加注 is not in its endpoint list, so its own parts must
// come from the site's page as props, never by import
// (docs/raise-design.md §8).

const root = fileURLToPath(new URL("../../", import.meta.url));
const mini = resolve(root, "apps/mini");
const web = resolve(root, "apps/web/src");

const importPattern =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

function resolveImport(from: string, specifier: string) {
  // "@/" is apps/web/src (apps/mini/tsconfig.json).
  const base = specifier.startsWith("@/")
    ? resolve(web, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (!base) return null;
  return (
    [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.mjs`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
    ].find((path) => existsSync(path) && statSync(path).isFile()) ?? null
  );
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Every file the mini app takes in, starting from its own. */
function reached() {
  const seen = new Set<string>();
  const queue = sources(resolve(mini, "src"));
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    if (!/\.(tsx?|mjs)$/.test(path)) continue;
    for (const match of readFileSync(path, "utf8").matchAll(importPattern)) {
      const found = resolveImport(path, match[1] ?? match[2] ?? "");
      if (found) queue.push(found);
    }
  }
  return [...seen].map((path) => relative(root, path));
}

describe("the mini app has no 加注", () => {
  it("takes in none of its parts", () => {
    const files = reached();
    // The walk does follow what it shares with the 红包 page.
    expect(files).toEqual(
      expect.arrayContaining([
        "apps/web/src/components/hongbao/hero.tsx",
        "apps/web/src/components/hongbao/cover-data.tsx",
        "apps/web/src/components/hongbao/roster-panel.tsx",
      ]),
    );
    expect(
      files.filter(
        (file) =>
          /\/components\/hongbao\/raise-[^/]+\.tsx$/.test(file) ||
          /\/lib\/raise(-plan)?\.ts$/.test(file),
      ),
    ).toEqual([]);
  });

  it("has no endpoint for it", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(mini, "manifest.json"), "utf8"),
    ) as { endpoints: Record<string, { url: string }> };
    expect(
      Object.entries(manifest.endpoints).filter(([name, endpoint]) =>
        /raise/i.test(`${name} ${endpoint.url}`),
      ),
    ).toEqual([]);
  });
});
