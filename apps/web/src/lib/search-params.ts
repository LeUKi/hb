import { PAGE_LINK_PARAM } from "@hb/contracts";
import {
  defaultParseSearch,
  defaultStringifySearch,
} from "@tanstack/react-router";

// 链接参数 (docs/liebian-design.md §1.1) as written: the router reads every
// search value as JSON, so a `?p=` of digits came out a number (and 1e3 or a
// long one another number) and the page was told it had none. `p` is kept as
// its text both ways; the rest goes the router's way.

export function parseSearch(text: string): Record<string, unknown> {
  const search = defaultParseSearch(text) as Record<string, unknown>;
  const p = new URLSearchParams(text).get("p");
  return p === null ? search : { ...search, p };
}

export function stringifySearch(search: Record<string, unknown>): string {
  const { p, ...rest } = search;
  if (typeof p !== "string" || !PAGE_LINK_PARAM.test(p))
    return defaultStringifySearch(search);
  const others = defaultStringifySearch(rest);
  return `${others ? `${others}&` : "?"}p=${p}`;
}
