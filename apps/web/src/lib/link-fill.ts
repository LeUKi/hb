// What a link to 发红包 brings after its # (docs/attached-page-design.md
// §2.1): the 口令 a game's own 设置页 set, which the 红包 has to carry the
// very same, and its three notes, too long for an address servers are sent.
// A browser never sends this part, but signing in sends the whole address
// along as the way back: so it leaves the address at once and is kept in this
// tab, under an id written in its place (`fill`). Signing in, a reload or
// going back finds it by that id; another link, or one of the site's own
// buttons, has none and gets nothing of it. Not cleared by signing out: it
// came with the link, whose address is still open, not with the account.
import { ACTIVITY_LIMITS } from "@hb/contracts";
import { inspectPassword } from "./password-rules";

const KEPT = "hb.link-fill";
/** Links opened in one tab, the last ones: going back finds its own. */
const KEEP = 5;

/** The notes, by the names the form and the API have for them. */
const notes = ["beforeInfo", "afterClaimInfo", "afterEndInfo"] as const;

export type LinkFill = Partial<
  Record<"password" | (typeof notes)[number], string>
>;

/** This page's own, for a tab whose storage is off. */
let here: [id: string, fill: LinkFill][] = [];

/** The 玩法 /new may open on; 代码判定 with no 判定器 picked yet (`judge`). */
export const presetModes = [
  "fixed",
  "random",
  "custom",
  "timed_draw",
  "code",
] as const;

/** What /new takes after its ?, as the router reads it. */
export type NewSearch = {
  judge?: string;
  mode?: (typeof presetModes)[number];
  participation?: "password" | "direct";
  /** A 附带网页 to start with (docs/attached-page-design.md §2.1). */
  page?: string;
  /** The 红包's title, with it. */
  title?: string;
  /** 用它发红包 on a 三方积分's page: the one to pay with. */
  points?: string;
  /** Where this tab keeps what the link had after its # (below). */
  fill?: string;
  from?: string;
};

/** Which link /new was opened by; none for the page by itself. */
export const newLinkOf = ({
  from,
  judge,
  mode,
  participation,
  page,
  title,
  fill,
  points,
}: NewSearch) =>
  (from ?? judge ?? mode ?? points) === undefined
    ? undefined
    : JSON.stringify([
        from,
        judge,
        mode,
        participation,
        page,
        title,
        fill,
        ...(points ? [points] : []),
      ]);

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

function decoded(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * `#password=…&beforeInfo=…` of an address, or null when it has none. Read
 * from the address as written: the router's own `hash` is decoded once, its
 * line breaks gone. An app that passed the link on may have encoded all of
 * it once more, its = included.
 */
export function fillInHref(href: string): LinkFill | null {
  const at = href.indexOf("#");
  if (at < 0) return null;
  const part = href.slice(at + 1);
  for (const text of [part, decoded(part)]) {
    const written = new URLSearchParams(text);
    if (["password", ...notes].some((name) => written.has(name)))
      return fillOf((name) => written.get(name));
  }
  return null;
}

/**
 * What /new will have filled in from `href`, by its names there: what the
 * page on the way (/magic) says of it, never the address itself. Nothing
 * without a 玩法, as /new then takes none; and 代码判定红包 have no 口令.
 */
export function namesInHref(href: string) {
  const search = new URLSearchParams(href.split("#", 1)[0]?.split("?")[1]);
  const mode = search.get("mode");
  if (!mode || search.has("judge") || search.has("from")) return [];
  const fill = fillInHref(href) ?? {};
  const named = {
    标题: search.get("title")?.trim(),
    口令: mode !== "code" && fill.password,
    说明: fill.beforeInfo,
    领取后附言: fill.afterClaimInfo,
    结束说明: fill.afterEndInfo,
  };
  return Object.entries(named).flatMap(([name, text]) => (text ? [name] : []));
}

function kept(): [id: string, fill: LinkFill][] {
  try {
    const read: unknown = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
    return Array.isArray(read) ? read : here;
  } catch {
    return here;
  }
}

/** Keeps what a link brought, and gives the id its address is to carry. */
export function keepLinkFill(fill: LinkFill): string {
  // Starts with a letter and has a dash: the router reads it as text.
  const id = `f-${crypto.getRandomValues(new Uint32Array(1))[0]?.toString(36)}`;
  here = [...kept(), [id, fill] as [string, LinkFill]].slice(-KEEP);
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(here));
  } catch {
    // Storage off: it is lost on signing in, and the page says so.
  }
  return id;
}

/** What the link brought; null when its address came without it. */
export function linkFillOf({ fill: id }: NewSearch): LinkFill | null {
  if (!id) return {};
  const found = kept().find((each) => each[0] === id)?.[1];
  return found ? fillOf((name) => found[name]) : null;
}
