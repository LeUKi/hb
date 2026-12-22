import { fromForumEmoji, pageLinkParamOf } from "@hb/contracts";
import { type AnyRouter, useMatches } from "@tanstack/react-router";
import { decodeActivityEmoji, encodeActivityEmoji } from "@/lib/ecoji-v2";

// Activities live at /🧧/<emoji code>. The old /activities/<uuid> and /e/<code>
// addresses are retired and fall through to "not found".

export const RED_PACKET = "🧧";

export function activityCode(id: string) {
  return encodeActivityEmoji(id);
}

export function activityPath(id: string) {
  return `/${RED_PACKET}/${encodeActivityEmoji(id)}`;
}

/**
 * The sender's own pages under a 红包, all emoji (03 §7): 📝 编辑,
 * 📊 尝试统计, 🧾 付款. 🖼️ (the forum image) is served by the API.
 */
export const senderPages = {
  edit: { emoji: "📝", title: "编辑红包" },
  stats: { emoji: "📊", title: "尝试统计" },
  payments: { emoji: "🧾", title: "付款记录" },
} as const;

export type SenderPage = keyof typeof senderPages;

/**
 * A sender page's name for this 红包: a 代码判定红包's 尝试统计 is its
 * 判定记录 (docs/judge-records-design.md §2).
 */
export function senderPageTitle(page: SenderPage, code: boolean) {
  return page === "stats" && code ? "判定记录" : senderPages[page].title;
}

export function senderPagePath(id: string, page: SenderPage) {
  return `${activityPath(id)}/${senderPages[page].emoji}`;
}

/** The last codes read: the page's own is read again on every render. */
const decoded = new Map<string, string | null>();

/** Decode a route param (already percent-decoded by the router, usually). */
export function activityIdFromCode(code: string): string | null {
  const known = decoded.get(code);
  if (known !== undefined) return known;
  let id = decodeActivityEmoji(code);
  if (!id)
    try {
      id = decodeActivityEmoji(decodeURIComponent(code));
    } catch {
      id = null;
    }
  if (decoded.size >= 32) decoded.clear();
  decoded.set(code, id ?? null);
  return id ?? null;
}

/**
 * The address as copied from a forum post, each emoji a :name:
 * (fromForumEmoji), put back to its emoji in place: the same page, the
 * address the site gives.
 */
export function restoreForumEmojiAddress() {
  const { pathname, search, hash } = window.location;
  const restored = pathname
    .split("/")
    .map((segment) => {
      let text: string;
      try {
        text = decodeURIComponent(segment);
      } catch {
        return segment;
      }
      const emoji = fromForumEmoji(text);
      return emoji === text ? segment : encodeURIComponent(emoji);
    })
    .join("/");
  if (restored !== pathname)
    window.history.replaceState(
      window.history.state,
      "",
      `${restored}${search}${hash}`,
    );
}

const packetPath = new RegExp(`^/?${RED_PACKET}/?([^/]+)/?$`, "u");

/** A 红包's address as read: which one, and its 链接参数 (null for none). */
export type RedPacketAddress = { id: string; param: string | null };

/**
 * Activity addresses typed into the omnibox: `/🧧/<code>`, `🧧/<code>`,
 * `🧧<code>`, or a full link on this origin, each with what its `?p=`
 * carries (docs/liebian-design.md §1).
 */
export function parseRedPacketAddress(
  input: string,
  origin: string,
): RedPacketAddress | null {
  let value = input.trim();
  let query = "";
  if (/^https?:\/\//iu.test(value)) {
    try {
      const url = new URL(value);
      if (url.origin !== origin || url.username || url.password) return null;
      value = decodeURIComponent(url.pathname);
      query = url.search;
    } catch {
      return null;
    }
  } else {
    const [, path = "", search = ""] = /^([^?#]*)(\?[^#]*)?/u.exec(value) ?? [];
    value = path;
    query = search;
  }
  const code = packetPath.exec(value)?.[1];
  const id = code ? activityIdFromCode(code) : null;
  if (!id) return null;
  return { id, param: pageLinkParamOf(new URLSearchParams(query).get("p")) };
}

/**
 * 链接参数 (docs/liebian-design.md §1): the ?p= of this 红包's page while
 * it is the page open, for the code as submission.param; null otherwise.
 */
export function linkParamOn(router: AnyRouter, activityId: string) {
  return linkParamIn(router.state.matches, activityId);
}

/** The same, as it changes; null for no 红包. */
export function useLinkParam(activityId: string | null) {
  const matches = useMatches();
  return activityId === null ? null : linkParamIn(matches, activityId);
}

function linkParamIn(
  matches: readonly { routeId: string; params: unknown; search: unknown }[],
  activityId: string,
) {
  const leaf = matches[matches.length - 1];
  if (leaf?.routeId !== "/🧧/$code") return null;
  if (
    activityIdFromCode((leaf.params as { code?: string }).code ?? "") !==
    activityId
  )
    return null;
  return pageLinkParamOf((leaf.search as { p?: unknown }).p);
}

/**
 * A 链接参数 as the 指令框 and the bar write it: whole up to 12 characters,
 * else its first and last four (up to 64 of them would push the address
 * out). The address itself has it whole.
 */
export function shortLinkParam(param: string) {
  return param.length > 12 ? `${param.slice(0, 4)}…${param.slice(-4)}` : param;
}

export function useCurrentActivityId(): string | null {
  return useMatches({
    select: (matches) => {
      const leaf = matches[matches.length - 1];
      if (leaf?.routeId !== "/🧧/$code") return null;
      return activityIdFromCode((leaf.params as { code?: string }).code ?? "");
    },
  });
}
