// Who pushes to a 红包 (docs/judge-hooks-design.md §3): the backend its
// 判定器 declared, by a short token it signs with a key of its own (ES256).
// Its public keys are at a fixed place on its own site, so it changes them
// itself and running 红包 follow; they are kept here five minutes. A token
// names the 红包, the event and the body it goes with, and is good for a
// minute.
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { base64UrlDecode, base64UrlEncode } from "../security/crypto";
import { readUpTo, USER_AGENT } from "./gateway";

/** Where a backend's public keys are, on its own site. */
export const KEYS_PATH = "/.well-known/hb-keys.json";

const TOKEN_SECONDS = 60;
/** How far the two clocks may be apart, each way. */
const SKEW_SECONDS = 60;
const TOKEN_BYTES = 4096;

/** Read again past this; an unknown key, or a failed read, sooner. */
export const KEYS_MS = 5 * 60_000;
const UNKNOWN_KEY_MS = 60_000;
const FAILED_MS = 10_000;
const FETCH_MS = 5_000;
const KEYS_BYTES = 16 * 1024;
const KEYS_MOST = 20;

export type BackendKey = {
  kid: string | null;
  x: string;
  y: string;
  /** RFC 7638: which key it is, whatever it is called. */
  thumbprint: string;
};

type KeysRow = {
  keys: string | null;
  fetchedAt: number | null;
  triedAt: number;
  failure: string | null;
};

const encoder = new TextEncoder();

const refusedToken = (why: string) =>
  new ActivityError(401, "BACKEND_UNAUTHORIZED", `签名没通过：${why}。`);

const digestOf = async (bytes: Uint8Array<ArrayBuffer>) =>
  base64UrlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

/** A body as its token names it: base64url of its SHA-256. */
export const bodyDigest = digestOf;

const COORDINATE = /^[A-Za-z0-9_-]{43}$/;

/** The P-256 keys of a JWKS, or why it is not one. */
async function readKeys(text: string): Promise<BackendKey[] | string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "不是 JSON";
  }
  const list = (parsed as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) return "里面没有 keys 这个列表";
  if (list.length > KEYS_MOST) return `公钥超过 ${KEYS_MOST} 把`;
  const keys: BackendKey[] = [];
  for (const key of list as Record<string, unknown>[]) {
    if (
      key?.kty !== "EC" ||
      key.crv !== "P-256" ||
      typeof key.x !== "string" ||
      typeof key.y !== "string" ||
      !COORDINATE.test(key.x) ||
      !COORDINATE.test(key.y)
    )
      continue;
    const { x, y } = key;
    keys.push({
      kid: typeof key.kid === "string" ? key.kid.slice(0, 200) : null,
      x,
      y,
      thumbprint: await digestOf(
        encoder.encode(JSON.stringify({ crv: "P-256", kty: "EC", x, y })),
      ),
    });
  }
  return keys.length > 0 ? keys : "没有 P-256 的公钥";
}

/** Asks the backend for its keys: them, or what went wrong. */
async function fetchKeys(origin: string): Promise<BackendKey[] | string> {
  try {
    const response = await fetch(`${origin}${KEYS_PATH}`, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return `返回了 ${response.status}`;
    }
    const body = await readUpTo(response, KEYS_BYTES);
    if (body === null) return `大小超过 ${KEYS_BYTES / 1024} KB`;
    return await readKeys(new TextDecoder().decode(body));
  } catch (error) {
    return (error as Error)?.name === "TimeoutError"
      ? `${FETCH_MS / 1000} 秒没有回答`
      : "连不上";
  }
}

const listOf = (row: KeysRow | null) =>
  row?.keys ? (JSON.parse(row.keys) as BackendKey[]) : [];

/**
 * A backend's keys, none older than KEYS_MS: as kept, or read again when
 * they are older or `wants` finds none it is after among them. `stale`: it
 * did not answer, and these are the last it gave.
 */
async function currentKeys(
  env: ApiBindings,
  origin: string,
  wants: (keys: BackendKey[]) => boolean,
): Promise<{ keys: BackendKey[]; stale: string | null }> {
  const row = await env.DB.prepare(
    "SELECT keys, fetched_at AS fetchedAt, tried_at AS triedAt, failure FROM judge_backend_keys WHERE origin = ?",
  )
    .bind(origin)
    .first<KeysRow>();
  const now = Date.now();
  const kept = listOf(row);
  const fresh =
    row?.fetchedAt !== undefined &&
    row.fetchedAt !== null &&
    row.fetchedAt > now - KEYS_MS;
  if (fresh && (wants(kept) || row.triedAt > now - UNKNOWN_KEY_MS))
    return { keys: kept, stale: null };
  if (!fresh && row?.failure && row.triedAt > now - FAILED_MS)
    return { keys: kept, stale: row.failure };
  const read = await fetchKeys(origin);
  if (typeof read === "string") {
    await env.DB.prepare(`INSERT INTO judge_backend_keys (origin, tried_at, failure) VALUES (?1, ?2, ?3)
      ON CONFLICT (origin) DO UPDATE SET tried_at = excluded.tried_at, failure = excluded.failure`)
      .bind(origin, now, read.slice(0, 200))
      .run();
    return { keys: kept, stale: read };
  }
  const before = new Set(kept.map(({ thumbprint }) => thumbprint));
  const replaced =
    before.size > 0 && !read.some(({ thumbprint }) => before.has(thumbprint));
  await env.DB.prepare(`INSERT INTO judge_backend_keys (origin, keys, fetched_at, tried_at, failure, replaced_at)
    VALUES (?1, ?2, ?3, ?3, NULL, NULL)
    ON CONFLICT (origin) DO UPDATE SET keys = excluded.keys, fetched_at = excluded.fetched_at,
      tried_at = excluded.tried_at, failure = NULL, replaced_at = CASE WHEN ?4 THEN ?3 ELSE replaced_at END`)
    .bind(origin, JSON.stringify(read), now, Number(replaced))
    .run();
  return { keys: read, stale: null };
}

/**
 * Whether the backend still has the key something it pushed was signed
 * with: asked before it runs, so nothing signed with a key taken away since
 * does. One that does not answer now is taken at its last word.
 */
export async function keyStands(
  env: ApiBindings,
  origin: string,
  thumbprint: string,
) {
  const { keys } = await currentKeys(env, origin, () => true);
  return keys.some((key) => key.thumbprint === thumbprint);
}

const decoded = (part: string | undefined) => {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(part ?? "")),
    );
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/** What a token was signed by and for: the event, and its body if it says. */
export type BackendToken = {
  /** The key's thumbprint. */
  key: string;
  eventId: unknown;
  digest: unknown;
};

/**
 * Checks a request's token: from `backend`, for this site and this 红包, in
 * time and signed by one of its keys. Everything that costs nothing first.
 * What else it names is matched after (tokenIsFor), the body read by then.
 */
export async function checkBackendToken(
  env: ApiBindings,
  authorization: string | undefined,
  expected: { backend: string; site: string; activityId: string },
): Promise<BackendToken> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(
    authorization?.trim() ?? "",
  )?.[1];
  if (!token || token.length > TOKEN_BYTES)
    throw refusedToken("请求头要带 Authorization: Bearer 加签名令牌（JWT）");
  const [head, payload, signature] = token.split(".");
  const header = decoded(head);
  const claims = decoded(payload);
  if (!header || !claims) throw refusedToken("令牌读不出来");
  if (header.alg !== "ES256" || header.crit !== undefined)
    throw refusedToken("只认 ES256 签的令牌");
  if (claims.iss !== expected.backend)
    throw refusedToken(`iss 要是判定器写的后端 ${expected.backend}`);
  if (claims.aud !== expected.site)
    throw refusedToken(`aud 要是 ${expected.site}，只写这一个`);
  if (claims.hongbao !== expected.activityId)
    throw refusedToken("hongbao 要是这个红包的 id");
  const now = Date.now() / 1000;
  const { iat, exp } = claims;
  if (typeof iat !== "number" || typeof exp !== "number")
    throw refusedToken("iat 和 exp 要是秒数");
  if (exp - iat > TOKEN_SECONDS || exp <= iat)
    throw refusedToken(`exp 最多比 iat 晚 ${TOKEN_SECONDS} 秒`);
  if (exp <= now - SKEW_SECONDS) throw refusedToken("令牌过期了，重新签一张");
  if (iat > now + SKEW_SECONDS)
    throw refusedToken("iat 在将来，后端的时钟快了");
  const kid = typeof header.kid === "string" ? header.kid : null;
  const named = (keys: BackendKey[]) =>
    kid === null ? keys : keys.filter((key) => key.kid === kid);
  const { keys, stale } = await currentKeys(
    env,
    expected.backend,
    (kept) => named(kept).length > 0,
  );
  if (stale !== null)
    throw new ActivityError(
      503,
      "BACKEND_KEYS_UNREACHABLE",
      `取不到公钥：${expected.backend}${KEYS_PATH} ${stale}。`,
    );
  const candidates = named(keys);
  if (candidates.length === 0)
    throw refusedToken(
      `${expected.backend}${KEYS_PATH} 里没有 ${kid?.slice(0, 80)} 这把公钥`,
    );
  let signed: Uint8Array<ArrayBuffer>;
  try {
    signed = base64UrlDecode(signature ?? "");
  } catch {
    throw refusedToken("令牌读不出来");
  }
  for (const key of candidates)
    if (await verifies(key, signed, encoder.encode(`${head}.${payload}`)))
      return {
        key: key.thumbprint,
        eventId: claims.jti,
        digest: claims.body,
      };
  throw refusedToken("签名和公钥对不上");
}

/** Whether a token goes with this event and (`digest`) this body: else 401. */
export function tokenIsFor(
  token: BackendToken,
  eventId: string,
  digest: string | null,
) {
  if (token.eventId !== eventId) throw refusedToken("jti 要和事件的 id 一样");
  if (digest !== null && token.digest !== digest)
    throw refusedToken("body 要是请求内容的 SHA-256（base64url）");
}

async function verifies(
  { x, y }: BackendKey,
  signature: Uint8Array<ArrayBuffer>,
  signing: Uint8Array<ArrayBuffer>,
) {
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x, y },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      signing,
    );
  } catch {
    // Not a point on the curve.
    return false;
  }
}
