import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { sha256Hex } from "../src/security/crypto";

// Every route under /api/admin asks who is there before anything else
// (src/admin/guard.ts): read off the app itself, so a route added later is
// checked here without being listed.

const origin = "https://hb.example.com";

async function account(externalId: string) {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId,
      username: `guard${externalId}`,
      displayName: "Guard test",
      createdAt: now,
      updatedAt: now,
    });
  await createDb(env.DB)
    .insert(sessions)
    .values({
      tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
      userId: id,
      csrfToken: csrf,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
    });
  return { cookie: `hb_session=${token}`, csrf };
}

const routes = [
  ...new Set(
    app.routes
      .filter(
        ({ method, path }) =>
          method !== "ALL" && path.startsWith("/api/admin/"),
      )
      .map(({ method, path }) => `${method} ${path}`),
  ),
].map((line) => {
  const [method = "", path = ""] = line.split(" ");
  return { method, path: path.replace(/:[A-Za-z]+/g, "none") };
});
const writes = routes.filter(({ method }) => method !== "GET");
const reads = routes.filter(({ method }) => method === "GET");

/** An answer's status with these headers and a body no route takes. */
async function status(
  route: (typeof routes)[number],
  headers: Record<string, string>,
) {
  const response = await app.request(
    `${origin}${route.path}`,
    {
      method: route.method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(route.method === "GET" ? {} : { body: "null" }),
    },
    {
      ...env,
      APP_ORIGIN: origin,
      ADMIN_LINUX_DO_IDS: "990001",
    } satisfies ApiBindings,
  );
  await response.body?.cancel();
  return response.status;
}

/** Each route that did not answer `expected`: none, when all are held. */
async function others(
  list: typeof routes,
  headers: Record<string, string>,
  expected: number,
) {
  const answers: string[] = [];
  for (const route of list) {
    const got = await status(route, headers);
    if (got !== expected) answers.push(`${route.method} ${route.path} ${got}`);
  }
  return answers;
}

describe("网站管理's routes", () => {
  it("are found on the app: reads and writes of every tab", () => {
    expect(reads.length).toBeGreaterThan(30);
    expect(writes.length).toBeGreaterThan(25);
  });

  it("refuse a write from someone signed out, not an admin, without CSRF or from another site, before looking at it", async () => {
    const admin = await account("990001");
    const member = await account("990002");
    const as = ({ cookie, csrf }: typeof admin) => ({
      Origin: origin,
      Cookie: cookie,
      "X-CSRF-Token": csrf,
    });
    expect(await others(writes, { Origin: origin }, 401)).toEqual([]);
    expect(await others(writes, as(member), 403)).toEqual([]);
    expect(
      await others(writes, { Origin: origin, Cookie: admin.cookie }, 403),
    ).toEqual([]);
    expect(
      await others(writes, { ...as(admin), "X-CSRF-Token": "other" }, 403),
    ).toEqual([]);
    expect(
      await others(writes, { ...as(admin), Origin: "https://evil.test" }, 403),
    ).toEqual([]);
    const { Origin: _, ...nowhere } = as(admin);
    expect(await others(writes, nowhere, 403)).toEqual([]);
  });

  it("refuse a read from someone signed out or not an admin", async () => {
    const member = await account("990003");
    expect(await others(reads, {}, 401)).toEqual([]);
    expect(await others(reads, { Cookie: member.cookie }, 403)).toEqual([]);
  });

  it("let the 站长 through to what each checks itself", async () => {
    await env.DB.prepare("DELETE FROM users WHERE external_id='990001'").run();
    const admin = await account("990001");
    const refused: string[] = [];
    for (const route of writes) {
      const got = await status(route, {
        Origin: origin,
        Cookie: admin.cookie,
        "X-CSRF-Token": admin.csrf,
      });
      if (got === 401 || got === 403)
        refused.push(`${route.method} ${route.path} ${got}`);
    }
    expect(refused).toEqual([]);
  });
});
