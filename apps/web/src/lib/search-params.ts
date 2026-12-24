import { PAGE_LINK_PARAM } from "@hb/contracts";
import {
  defaultParseSearch,
  defaultStringifySearch,
} from "@tanstack/react-router";

// Search values that are somebody's words: the router reads every value as
// JSON, so a `?p=` of digits came out a number (and 1e3 or a long one another
// number) and the page was told it had none. 链接参数 `p`
// (docs/liebian-design.md §1.1) and the `title` a link gives /new
// (docs/attached-page-design.md §2.1) are kept as their text both ways; the
// rest goes the router's way.
const texts = ["title", "p"] as const;

export function parseSearch(text: string): Record<string, unknown> {
  const search = defaultParseSearch(text) as Record<string, unknown>;
  const written = new URLSearchParams(text);
  for (const name of texts) {
    const value = written.get(name);
    if (value !== null) search[name] = value;
  }
  return search;
}

export function stringifySearch(search: Record<string, unknown>): string {
  const rest = { ...search };
  const kept = new URLSearchParams();
  for (const name of texts) {
    const value = search[name];
    if (typeof value !== "string") continue;
    if (name === "p" && !PAGE_LINK_PARAM.test(value)) continue;
    kept.set(name, value);
    delete rest[name];
  }
  const others = defaultStringifySearch(rest);
  const own = kept.toString();
  if (!own) return others;
  return `${others ? `${others}&` : "?"}${own}`;
}
