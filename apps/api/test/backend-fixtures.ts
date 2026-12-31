import { env, runInDurableObject } from "cloudflare:test";
import { expect, vi } from "vitest";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { KEYS_PATH } from "../src/judge/backend-auth";
import { base64UrlEncode } from "../src/security/crypto";
import { type Actor, actor, bindings, origin } from "./code-fixtures";
import { alarm, type game, join, object, open } from "./hook-fixtures";

// 后端推送事件's tests share these (docs/judge-hooks-design.md §3): a 玩法's
// own server, with a key it signs with, and a 红包 that listens to it.

export const utf8 = new TextEncoder();
export const encoded = (value: unknown) =>
  base64UrlEncode(utf8.encode(JSON.stringify(value)));
export const digest = async (text: string) =>
  base64UrlEncode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(text))),
  );

export type Server = Awaited<ReturnType<typeof server>>;

/** A 玩法's server: a site of its own, with a key it signs with. */
export async function server() {
  const at = `https://mine-${crypto.randomUUID().slice(0, 8)}.example.com`;
  const newKey = async (kid: string) => {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const { kty, crv, x, y } = (await crypto.subtle.exportKey(
      "jwk",
      pair.publicKey,
    )) as JsonWebKey;
    return { pair, jwk: { kty, crv, x, y, kid, use: "sig" } };
  };
  const first = await newKey("1");
  const site = {
    at,
    key: first,
    newKey,
    asked: 0,
    /** What its keys' address answers. */
    keys: (): Response => Response.json({ keys: [first.jwk] }),
    /** What anything else on it answers: what 判定器 ask of it online. */
    page: (url: string): Response => {
      throw new Error(`Unexpected ${url}`);
    },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `${at}${KEYS_PATH}`) return site.page(url);
    site.asked += 1;
    return site.keys();
  });
  return site;
}

export async function signed(
  { at, key }: Server,
  id: string,
  eventId: string,
  body: string | null,
  change: Record<string, unknown> = {},
  head: Record<string, unknown> = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const signing = `${encoded({ alg: "ES256", typ: "JWT", kid: key.jwk.kid, ...head })}.${encoded(
    {
      iss: at,
      aud: origin,
      hongbao: id,
      jti: eventId,
      iat: now,
      exp: now + 60,
      ...(body === null ? {} : { body: await digest(body) }),
      ...change,
    },
  )}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.pair.privateKey,
    utf8.encode(signing),
  );
  return `${signing}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export type Told = {
  status: number;
  retryAfter: string | null;
  body: Record<string, unknown> & {
    status?: string;
    results?: Record<string, unknown>[];
    error?: { code: string; message: string };
  };
};
export const told = async (response: Response): Promise<Told> => ({
  status: response.status,
  retryAfter: response.headers.get("Retry-After"),
  body: await response.json(),
});
export const send = async (id: string, token: string | null, body: string) =>
  told(
    await app.request(
      `${origin}/api/hongbao/${id}/events`,
      {
        method: "POST",
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
        body,
      },
      siteEnv(),
    ),
  );
/** Pushes one, as its server does. */
export async function push(
  site: Server,
  id: string,
  event: { id: string } & Record<string, unknown>,
) {
  const body = JSON.stringify(event);
  return send(id, await signed(site, id, event.id, body), body);
}
export const ask = async (site: Server, id: string, eventId: string) =>
  told(
    await app.request(
      `${origin}/api/hongbao/${id}/events/${eventId}`,
      {
        headers: {
          Authorization: `Bearer ${await signed(site, id, eventId, null)}`,
        },
      },
      siteEnv(),
    ),
  );
/** Asked until it is over, as its server would. */
export async function over(site: Server, id: string, eventId: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const answer = await ask(site, id, eventId);
    if (answer.status !== 202) return answer.body;
    await scheduler.wait(50);
  }
  throw new Error("Still not over");
}
export const problem = (answer: Told) => ({
  status: answer.status,
  code: answer.body.error?.code,
});

export const listens = (
  site: { at: string },
  parts: NonNullable<Parameters<typeof game>[0]> = {},
  event = "return {};",
) => ({
  open: "return { state: [] };",
  join: "return { state: [...state, player.id] };",
  ...parts,
  more: `export const backend = ${JSON.stringify(site.at)};
export const onBackendUserEvent = onUserSubmit;
export function onBackendEvent({ now, event, players, state, hongbao }) { ${event} }
${parts.more ?? ""}`,
});
/** One opened that listens to `site`, `count` people taking part in it. */
export async function opened(
  site: { at: string },
  count = 1,
  parts?: Parameters<typeof listens>[1],
  event?: string,
) {
  const id = await open(listens(site, parts, event));
  const players: Actor[] = [];
  for (let n = 0; n < count; n += 1) {
    const player = await actor();
    expect((await join(id, player)).status).toBe(200);
    players.push(player);
  }
  return { id, players };
}
/** What the site runs with: `held`, so that no claims are let in for a while. */
let held = false;
export const siteEnv = (): ApiBindings =>
  held ? { ...bindings, APP_ENV: "production" } : bindings;
export async function hold(id: string, on: boolean) {
  held = on;
  await runInDurableObject(object(id), (instance) => {
    (instance as unknown as { env: ApiBindings }).env = siteEnv();
  });
}
/** The Durable Object started again right after an event was kept. */
export async function restarted(id: string) {
  await runInDurableObject(object(id), async (_instance, state) => {
    await state.storage.put("eventActivityId", id);
    await state.storage.setAlarm(Date.now() + 30_000);
  });
  await alarm(id);
}
export const row = (id: string, eventId: string) =>
  env.DB.prepare("SELECT * FROM judge_events WHERE activity_id = ? AND id = ?")
    .bind(id, eventId)
    .first<Record<string, unknown>>() as Promise<Record<string, unknown>>;

/** Back as it was, after each test. */
export const letGo = () => {
  held = false;
};
