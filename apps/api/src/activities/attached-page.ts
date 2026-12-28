// 附带网页 (docs/attached-page-design.md): anyone may give a 红包 one
// while its switch is on (since 2026-10-30, the user: “完全放开”; it was
// 🐟额 PLUS's), the 红包 page's read of it (none while the switch is off),
// the 站长's 停用 of one, and whether a page lets this site show it at all.
import {
  type AttachedPageCheck,
  type BalanceSettings,
  normalizePageUrl,
  type PublicActivity,
} from "@hb/contracts";
import { readBalanceSettings } from "../balance/settings";
import type { ApiBindings } from "../env";
import { ActivityError } from "./errors";

/** 附带网页's switch (网站管理 · 🐟额设置). */
export async function attachedPagesOn(env: ApiBindings) {
  return (await readBalanceSettings(env)).pageEnabled;
}

/** A page newly given to a 红包 waits while the switch is off. */
export async function requirePageSwitch(env: ApiBindings) {
  if (!(await attachedPagesOn(env)))
    throw new ActivityError(409, "PAGE_PAUSED", "附带网页暂时关闭。");
}

export function attachedPageLocked(stopped: boolean): never {
  throw new ActivityError(
    409,
    "PAGE_LOCKED",
    stopped ? "站长停用了这个附带网页，不能再改。" : "结束前不能改附带网页。",
  );
}

/**
 * A 红包's public read with its page only while the switch is on. The
 * settings are read for a 红包 that has one (or takes 加注), so others cost
 * nothing: null for those.
 */
export function withPageSwitch<T extends Pick<PublicActivity, "page">>(
  activity: T,
  settings: Pick<BalanceSettings, "pageEnabled"> | null,
): T {
  if (!activity.page || settings?.pageEnabled) return activity;
  const { page: _page, ...rest } = activity;
  return rest as T;
}

/**
 * 停用 (07 §10): this 红包's page is no longer shown, for good. Only a 红包
 * that has one; stopping one already stopped changes nothing.
 */
export async function stopAttachedPage(
  env: ApiBindings,
  activityId: string,
  actorUserId: string,
) {
  const row = await env.DB.prepare(
    `SELECT json_extract(config,'$.pageUrl') AS page_url, page_stopped_at
     FROM activities WHERE id=? AND deleted_at IS NULL`,
  )
    .bind(activityId)
    .first<{ page_url: string | null; page_stopped_at: number | null }>();
  if (!row?.page_url)
    throw new ActivityError(404, "PAGE_NOT_FOUND", "这个红包没有附带网页。");
  if (row.page_stopped_at === null)
    await env.DB.prepare(
      `UPDATE activities SET page_stopped_at=?, page_stopped_by_user_id=?
       WHERE id=? AND page_stopped_at IS NULL AND deleted_at IS NULL`,
    )
      .bind(Date.now(), actorUserId, activityId)
      .run();
  return { stopped: true as const };
}

/**
 * Whether a page's headers let `origin` show it in a frame: a
 * frame-ancestors list (every policy that has one) decides, X-Frame-Options
 * only where none does (browsers then ignore it).
 */
export function framingOf(headers: Headers, origin: string): "yes" | "no" {
  const lists = (headers.get("content-security-policy") ?? "")
    .split(",")
    .flatMap((policy) =>
      policy
        .split(";")
        .map((directive) => directive.trim().split(/\s+/))
        .filter(([name]) => name?.toLowerCase() === "frame-ancestors")
        .map(([, ...sources]) => sources),
    );
  if (lists.length > 0)
    return lists.every((sources) => ancestorAllowed(sources, origin))
      ? "yes"
      : "no";
  const refused = (headers.get("x-frame-options") ?? "")
    .split(",")
    .some((value) =>
      ["deny", "sameorigin"].includes(value.trim().toLowerCase()),
    );
  return refused ? "no" : "yes";
}

/** One frame-ancestors list against this site's origin. */
function ancestorAllowed(sources: string[], origin: string) {
  const site = new URL(origin);
  return sources.some((raw) => {
    const source = raw.toLowerCase();
    if (source === "*") return true;
    // 'none', 'self' (the page's own site, never this one), nonces…
    if (source.startsWith("'")) return false;
    if (/^[a-z][a-z0-9+.-]*:$/.test(source))
      return source === "https:" || source === "http:";
    const host =
      /^(?:(https?):\/\/)?(\*|\*\.[^/:]+|[^/:*]+)(?::(\d+|\*))?(?:\/.*)?$/.exec(
        source,
      );
    if (!host) return false;
    const [, , name = "", port] = host;
    if (port && port !== "*" && port !== (site.port || "443")) return false;
    if (name === "*") return true;
    if (name.startsWith("*.")) return site.hostname.endsWith(name.slice(1));
    return name === site.hostname;
  });
}

const PAGE_HEADERS = {
  accept: "text/html",
  "user-agent": "hb.lafi.sh (+https://hb.lafi.sh/help)",
};

const framingHere = (env: ApiBindings, headers: Headers) =>
  framingOf(headers, env.APP_ORIGIN ?? "https://hb.lafi.sh");

/**
 * 附带网页's check (docs/attached-page-design.md §2.1): the page read now,
 * its redirects followed as a frame would, only its headers kept.
 */
export async function checkAttachedPage(
  env: ApiBindings,
  url: string,
): Promise<AttachedPageCheck> {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: PAGE_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return { embeddable: framingHere(env, response.headers) };
  } catch {
    return { embeddable: "unknown" };
  }
}

/** A form page's: how long one try takes at most, its redirects included. */
const FORM_PAGE_MS = 3000;
const FORM_PAGE_TRIES = 2;
const FORM_PAGE_REDIRECTS = 5;

/**
 * A form page's own answer, only its headers kept, and where it was found;
 * null when a redirect leaves for an address no page here may have (http, an
 * IP, this site), or they do not end.
 */
async function formPageAnswer(
  url: string,
): Promise<{ response: Response; at: URL } | null> {
  const signal = AbortSignal.timeout(FORM_PAGE_MS);
  let at: string | null = url;
  for (let hop = 0; at !== null && hop <= FORM_PAGE_REDIRECTS; hop += 1) {
    const response: Response = await fetch(at, {
      redirect: "manual",
      headers: PAGE_HEADERS,
      signal,
    });
    await response.body?.cancel();
    if (response.status < 300 || response.status >= 400)
      return { response, at: new URL(at) };
    const next = response.headers.get("location");
    at = next === null ? null : normalizePageUrl(new URL(next, at).href);
  }
  return null;
}

/**
 * A 判定器's page to fill its params on (docs/judge-wake-design.md §7.2),
 * read now: `problem` is why it cannot be used, null when it can. Stricter
 * than a 附带网页, which may refuse this server and still show in a browser:
 * without this page nobody can fill the params, so it must answer with a
 * 2xx, from the very site it is named on: the form listens to no other
 * (params-page-bridge.ts). Asked once more before it counts as down.
 */
export async function checkFormPage(
  env: ApiBindings,
  url: string,
): Promise<AttachedPageCheck & { problem: string | null }> {
  const named = new URL(url);
  const page = `这个判定器填参数的网页 ${named.hostname}`;
  for (let asked = 0; asked < FORM_PAGE_TRIES; asked += 1) {
    try {
      const answer = await formPageAnswer(url);
      if (!answer?.response.ok) continue;
      const embeddable = framingHere(env, answer.response.headers);
      return {
        embeddable,
        problem:
          answer.at.origin !== named.origin
            ? `${page} 跳到了别的网站 ${answer.at.hostname}`
            : embeddable === "yes"
              ? null
              : `${page} 不允许嵌在红包站里`,
      };
    } catch {
      // No answer in time, or none at all.
    }
  }
  return { embeddable: "unknown", problem: `${page} 现在打不开` };
}
