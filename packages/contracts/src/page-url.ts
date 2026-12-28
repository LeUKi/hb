// 附带网页 (docs/attached-page-design.md §1): the https page a 红包 may
// carry beside its own. The rules of 代码判定联网's addresses
// (kit/runtime/network.mjs), with a path, `?` and `#` allowed; here once,
// for the form and the API.

export const PAGE_URL_MAX_CHARACTERS = 500;

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * This site's hosts, with their subdomains: hb.lafi.sh, and meme.442224.xyz,
 * the one it moved from, still on the web Worker to send everyone on here
 * (apps/web/src/lib/site-move.ts), so a page there is this site's too
 * (sweep 2026-11-21; scripts/test/site-hosts.test.ts holds the lists to it).
 */
const SITE_HOSTS = ["hb.lafi.sh", "meme.442224.xyz"];

/** Why this is not a page a 红包 may carry, or null (empty: none). */
export function pageUrlProblem(value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  if ([...text].length > PAGE_URL_MAX_CHARACTERS)
    return `最多 ${PAGE_URL_MAX_CHARACTERS} 个字`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "不是有效的地址";
  }
  if (url.protocol !== "https:") return "只能用 https:// 开头的地址";
  if (url.username || url.password) return "不能带用户名和密码";
  if (url.port) return "不能带端口";
  const host = url.hostname;
  if (host.startsWith("[") || IPV4.test(host)) return "不能写 IP 地址";
  if (host === "localhost" || host.endsWith(".localhost"))
    return "不能写 localhost";
  if (!host.includes(".") || host.endsWith("."))
    return "要写完整的域名（比如 example.com）";
  if (host === "linux.do" || host.endsWith(".linux.do"))
    return "不能用 linux.do 和它的子域名";
  if (SITE_HOSTS.some((site) => host === site || host.endsWith(`.${site}`)))
    return "不能用本站的地址";
  return null;
}

/** The page as the URL standard writes it back; null when it is none. */
export function normalizePageUrl(value: string): string | null {
  const text = value.trim();
  if (text === "" || pageUrlProblem(text) !== null) return null;
  return new URL(text).href;
}

/**
 * Whether the page lets this site show it in a frame, by its own headers
 * read now (X-Frame-Options, frame-ancestors): unknown when it could not
 * be read.
 */
export type AttachedPageCheck = {
  embeddable: "yes" | "no" | "unknown";
  /**
   * Asked with `for=form` only (docs/judge-wake-design.md §7.2): why a
   * 判定器's page to fill its params on cannot be used now, as opening
   * would say it (no 。at its end), or null when it can. Held to more than
   * a 附带网页: it must answer with a 2xx too, from the site it is named on.
   */
  problem?: string | null;
};

/** A 红包's page as its viewers get it; `autoOpen`: opened on entering (§2.7). */
export type AttachedPage = { url: string; host: string; autoOpen?: true };

export function attachedPageOf(url: string, autoOpen = false): AttachedPage {
  return {
    url,
    host: new URL(url).hostname,
    ...(autoOpen ? { autoOpen: true as const } : {}),
  };
}

/**
 * 附带网页认人 (docs/page-identity-design.md §2): the one-time string a
 * page may have signed into its token, to stop it being used twice.
 */
export const PAGE_IDENTITY_NONCE = /^[A-Za-z0-9._~-]{8,128}$/;

/**
 * 链接参数 (docs/liebian-design.md §1): what a 红包 link may carry after
 * `?p=` — 1–64 letters, digits, `-` or `_`. What it means is the
 * judge's to say, never the site's: the page gets it as
 * `hb.ready().param`, the judge as `submission.param`. Anyone can change
 * it: a clue only.
 */
export const PAGE_LINK_PARAM = /^[A-Za-z0-9_-]{1,64}$/;

/** `hb.share()`'s line of its own, put first in what is shared. */
export const PAGE_SHARE_TEXT_MAX = 60;

/** The 链接参数 if it is one, else null. */
export function pageLinkParamOf(value: unknown): string | null {
  return typeof value === "string" && PAGE_LINK_PARAM.test(value)
    ? value
    : null;
}

/** A 红包's address or link, with its 链接参数 if it has one. */
export function withLinkParam(address: string, param?: string | null) {
  return param ? `${address}?p=${param}` : address;
}

/**
 * A token the 红包 site signed for the 附带网页's own server (ES256 JWT,
 * ten minutes), and whom it names, for the page to show; the server
 * trusts only the token.
 */
export type PageIdentity = {
  token: string;
  expiresAt: string;
  user: {
    id: string;
    username: string;
    name: string;
    level: number | null;
    /** 头像地址, as the token's `avatar` (2026-12-21); null for none. */
    avatar: string | null;
  };
};
