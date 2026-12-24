// What a link to 发红包 brings after its # (docs/attached-page-design.md
// §2.1): the 口令 a game's own 设置页 set, which the 红包 has to carry the
// very same, and its three notes, too long for an address servers are sent.
// A browser never sends this part, but signing in sends the whole address
// along as the way back: so it leaves the address at once and is kept in this
// tab, for that link alone. Signing in or a reload fills it again. Not cleared
// by signing out: it came with the link, whose address is still open, not
// with the account.
import { ACTIVITY_LIMITS } from "@hb/contracts";
import type { NewSearch } from "../router";
import { inspectPassword } from "./password-rules";

const KEPT = "hb.link-fill";

/** The notes, by the names the form and the API have for them. */
const notes = ["beforeInfo", "afterClaimInfo", "afterEndInfo"] as const;

export type LinkFill = Partial<
  Record<"password" | (typeof notes)[number], string>
>;
type Kept = LinkFill & { link: string };

/** This page's own, for a tab whose storage is off. */
let here: Kept | null = null;

const linkOf = ({ mode, participation, page, title }: NewSearch) =>
  JSON.stringify([mode, participation, page, title]);

/** One against the rules is as if not written, as with the rest of a link. */
function fillOf(read: (name: keyof LinkFill) => unknown): LinkFill {
  const fill: LinkFill = {};
  const password = read("password");
  if (typeof password === "string" && inspectPassword(password.trim()).valid)
    fill.password = password.trim();
  for (const name of notes) {
    const written = read(name);
    if (typeof written !== "string") continue;
    const text = written.replace(/\r\n?/g, "\n").trim();
    if (text && Array.from(text).length <= ACTIVITY_LIMITS.infoCharacters)
      fill[name] = text;
  }
  return fill;
}

/**
 * `#password=…&beforeInfo=…` of an address, or null when it has none. Read
 * from the address as written: the router's own `hash` is decoded once, its
 * line breaks gone.
 */
export function fillInHref(href: string): LinkFill | null {
  const at = href.indexOf("#");
  if (at < 0) return null;
  const written = new URLSearchParams(href.slice(at + 1));
  return ["password", ...notes].some((name) => written.has(name))
    ? fillOf((name) => written.get(name))
    : null;
}

export function keepLinkFill(search: NewSearch, fill: LinkFill) {
  here = { ...fill, link: linkOf(search) };
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(here));
  } catch {
    // Storage off: it is lost on signing in, and typed there.
  }
}

export function linkFillOf(search: NewSearch): LinkFill {
  let kept: Partial<Kept> | null = here;
  if (!kept)
    try {
      kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
    } catch {
      return {};
    }
  return kept?.link === linkOf(search) ? fillOf((name) => kept[name]) : {};
}
