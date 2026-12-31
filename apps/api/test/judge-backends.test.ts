import { env, runInDurableObject } from "cloudflare:test";
import type {
  AdminAuditEntry,
  AdminCursorList,
  AdminJudgeBackends,
  JudgeBackend,
} from "@hb/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { stopLeftHongbao } from "../src/judge/backend-admin";
import {
  ask,
  hold,
  letGo,
  listens,
  opened,
  over,
  problem,
  push,
  row,
  type Server,
  server,
} from "./backend-fixtures";
import { type Actor, actor, bindings, origin } from "./code-fixtures";
import {
  activityRow,
  admin,
  author,
  clock,
  draft,
  hookStage,
  join,
  MINUTE,
  object,
  open,
  opens,
  people,
  submit,
  uid,
} from "./hook-fixtures";

// 停用后端 (docs/judge-hooks-design.md §3): by the 站长 for every 判定器, by
// a 判定器's author for theirs; what stops with it, and what goes on.

hookStage();
afterEach(letGo);

async function call<T>(
  method: string,
  path: string,
  user: Actor,
  body?: unknown,
) {
  const later: Promise<unknown>[] = [];
  const response = await app.request(
    `${origin}/api${path}`,
    {
      method,
      headers: {
        Cookie: user.cookie,
        Origin: origin,
        "Content-Type": "application/json",
        "X-CSRF-Token": user.csrf,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { ...bindings, ADMIN_LINUX_DO_IDS: admin.externalId },
    {
      waitUntil: (work: Promise<unknown>) => void later.push(work),
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
  );
  await Promise.all(later);
  return {
    status: response.status,
    body: (await response.json()) as T & {
      error?: { code: string; message: string };
    },
  };
}
const said = ({ status, body }: Awaited<ReturnType<typeof call>>) => ({
  status,
  code: body.error?.code,
});
const backends = async () =>
  (await call<AdminJudgeBackends>("GET", "/admin/judge/backends", admin)).body;
const stop = (origin: string, hongbao = false) =>
  call<AdminJudgeBackends>("POST", "/admin/judge/backends", admin, {
    origin,
    reason: "私钥泄露了",
    hongbao,
  });
const stopIdOf = async (site: Server) =>
  (await backends()).stopped.find((each) => each.origin === site.at)?.id ?? "";
const lift = async (site: Server) =>
  call("POST", `/admin/judge/backends/${await stopIdOf(site)}/lift`, admin);
const judgeOf = (id: string) =>
  env.DB.prepare(
    "SELECT judge_id AS id FROM activity_code WHERE activity_id = ?",
  )
    .bind(id)
    .first<string>("id") as Promise<string>;

/** Asks its own site on "do 0", and says what came of it. */
const asks = (site: Server) => ({
  does: [
    `(async () => mine({ message: await fetch("${site.at}/api/score").then((answer) => answer.text(), (error) => error.message) }))()`,
  ],
  more: `export const network = ["${site.at}/api/"];`,
});

describe("站长停用", () => {
  it("lists the sites in use, takes nothing more from one stopped, and takes it back", async () => {
    const site = await server();
    site.page = () => new Response("3 分");
    const { id, players } = await opened(site, 2, asks(site));
    const [one, two] = players as [Actor, Actor];
    const second = await open(listens(site));
    const listed = (await backends()).inUse.find(
      (use) => use.origin === site.at,
    );
    expect(listed).toEqual({
      origin: site.at,
      pushes: true,
      hongbao: 2,
      judges: [
        { id: await judgeOf(id), name: "钩子" },
        { id: await judgeOf(second), name: "钩子" },
      ],
      judgeCount: 2,
    });
    expect((await submit(id, one, "do 0")).body.message).toBe("3 分");

    // One taken already, waiting to run.
    await hold(id, true);
    await push(site, id, { id: "a", type: "t" });
    await hold(id, false);
    const stopped = await stop(`${site.at}/whatever?x=1`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.inUse.some((use) => use.origin === site.at)).toBe(
      false,
    );
    expect(
      stopped.body.stopped.find((each) => each.origin === site.at),
    ).toEqual({
      id: expect.any(String),
      origin: site.at,
      reason: "私钥泄露了",
      stoppedAt: expect.any(Number),
      hongbaoStoppedAt: null,
      hongbao: 2,
    });
    expect(said(await stop(site.at))).toEqual({
      status: 409,
      code: "BACKEND_STOPPED_ALREADY",
    });
    clock.ahead += MINUTE;
    await runInDurableObject(object(id), (instance) =>
      (instance as unknown as { alarm: () => Promise<void> }).alarm(),
    );
    expect(await over(site, id, "a")).toMatchObject({
      status: "stopped",
      reason: "stopped",
      message: "这个后端停用了，没做完的不再执行。",
    });
    expect(problem(await push(site, id, { id: "b", type: "t" }))).toEqual({
      status: 409,
      code: "BACKEND_STOPPED",
    });
    expect(await row(id, "b")).toBeNull();
    // What it was told before is still told.
    expect((await ask(site, id, "a")).status).toBe(200);
    // Its code cannot reach it either, and goes on without.
    expect((await submit(id, one, "do 0")).body.message).toContain("连不上");
    expect(await submit(id, two, "add 5")).toMatchObject({
      status: 200,
      body: { message: "加了" },
    });
    // None opens to listen to it.
    const blocked = await opens(await draft(listens(site)));
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({
      error: { code: "JUDGE_BACKEND_STOPPED" },
    });
    const asker = await opens(await draft(asks(site)));
    expect(asker.status).toBe(409);

    expect((await lift(site)).status).toBe(200);
    await push(site, id, {
      id: "b",
      users: [{ id: uid(one), input: "add 1" }],
    });
    expect(await over(site, id, "b")).toMatchObject({ status: "done" });
    expect((await submit(id, one, "do 0")).body.message).toBe("3 分");
    const audit = await call<AdminCursorList<AdminAuditEntry>>(
      "GET",
      `/admin/audit?type=backend_stop&q=${encodeURIComponent(site.at)}`,
      admin,
    );
    expect(
      audit.body.items.map(({ backend, actorUserId }) => ({
        ...backend,
        actorUserId,
      })),
    ).toEqual([
      {
        origin: site.at,
        action: "lift",
        reason: null,
        actorUserId: admin.id,
      },
      {
        origin: site.at,
        action: "stop",
        reason: "私钥泄露了",
        actorUserId: admin.id,
      },
    ]);
  });

  it("stops the 红包 that use it when asked, then or later, pending paid", async () => {
    const site = await server();
    const { id, players } = await opened(site, 1);
    const [one] = players as [Actor];
    await submit(id, one, "add 30");
    const plain = await open();
    expect((await stop(site.at)).status).toBe(200);
    // Not asked to: they go on, and the maintenance task lets them.
    await stopLeftHongbao(bindings);
    expect((await activityRow(id)).endedAt).toBeNull();
    const stopId = await stopIdOf(site);
    const more = await call<AdminJudgeBackends>(
      "POST",
      `/admin/judge/backends/${stopId}/stop-hongbao`,
      admin,
    );
    expect(more.status).toBe(200);
    expect(await activityRow(id)).toMatchObject({
      endedAt: expect.any(Number),
      endReason: "stopped",
    });
    expect((await activityRow(plain)).endedAt).toBeNull();
    expect(await people(id)).toMatchObject([{ settled: 30 }]);
    expect(
      (await backends()).stopped.find((each) => each.id === stopId),
    ).toMatchObject({ hongbao: 0, hongbaoStoppedAt: expect.any(Number) });
    expect(
      said(
        await call(
          "POST",
          `/admin/judge/backends/${stopId}/stop-hongbao`,
          admin,
        ),
      ),
    ).toEqual({ status: 409, code: "BACKEND_STOP_CHANGED" });

    // Together, and one a request had no time for by the maintenance task.
    const other = await server();
    const asked = await open(asks(other));
    await env.DB.prepare(`INSERT INTO judge_backend_stops (id, origin, reason, stopped_at, stopped_by_user_id, hongbao_stopped_at, hongbao_stopped_by_user_id)
      VALUES (?1, ?2, 'x', ?3, ?4, ?3, ?4)`)
      .bind(crypto.randomUUID(), other.at, Date.now(), admin.id)
      .run();
    await stopLeftHongbao(bindings);
    expect((await activityRow(asked)).endReason).toBe("stopped");
  });

  it("is the 站长's, with why", async () => {
    const site = await server();
    expect((await call("GET", "/admin/judge/backends", author)).status).toBe(
      403,
    );
    expect(
      (
        await call("POST", "/admin/judge/backends", author, {
          origin: site.at,
          reason: "x",
          hongbao: false,
        })
      ).status,
    ).toBe(403);
    for (const body of [
      { origin: site.at, reason: " ", hongbao: false },
      { origin: "http://a.example.com", reason: "x", hongbao: false },
      { origin: "a.example.com", reason: "x", hongbao: false },
      { origin: "https://a.example.com:8443", reason: "x", hongbao: false },
    ])
      expect(
        (await call("POST", "/admin/judge/backends", admin, body)).status,
      ).toBe(400);
  });
});

describe("判定器作者停用", () => {
  it("stops it for their own 判定器 only, and lifts only what they stopped", async () => {
    const site = await server();
    const { id } = await opened(site, 1, asks(site));
    const elsewhere = await open(listens(site));
    const judge = await judgeOf(id);
    const list = (user = author) =>
      call<{ items: JudgeBackend[] }>(
        "GET",
        `/me/judges/${judge}/backends`,
        user,
      );
    const move = (what: "stop" | "lift", origin = site.at, user = author) =>
      call<{ items: JudgeBackend[] }>(
        "POST",
        `/me/judges/${judge}/backends/${what}`,
        user,
        { origin },
      );
    expect((await list()).body.items).toEqual([
      { origin: site.at, pushes: true, hongbao: 1, stopped: null },
    ]);
    // Its 公钥 all changed: said to its author and the 站长, for a week.
    const replaced = async (at: number) => {
      await env.DB.prepare(
        `INSERT INTO judge_backend_keys (origin, keys, fetched_at, tried_at, replaced_at)
          VALUES (?1, '[]', ?2, ?2, ?2) ON CONFLICT(origin) DO UPDATE SET replaced_at = ?2`,
      )
        .bind(site.at, at)
        .run();
      return [
        (await list()).body.items[0]?.keysReplacedAt,
        (await backends()).inUse.find((use) => use.origin === site.at)
          ?.keysReplacedAt,
      ];
    };
    const now = Date.now();
    expect(await replaced(now)).toEqual([now, now]);
    expect(await replaced(now - 8 * 24 * 60 * 60_000)).toEqual([
      undefined,
      undefined,
    ]);
    await env.DB.prepare("DELETE FROM judge_backend_keys WHERE origin = ?")
      .bind(site.at)
      .run();
    const stranger = await actor();
    expect((await list(stranger)).status).toBe(404);
    expect((await move("stop", site.at, stranger)).status).toBe(404);
    expect(said(await move("stop", "https://other.example.com"))).toEqual({
      status: 404,
      code: "BACKEND_NOT_FOUND",
    });

    expect((await move("stop")).body.items).toEqual([
      {
        origin: site.at,
        pushes: true,
        hongbao: 1,
        stopped: { by: "author", at: expect.any(String), reason: null },
      },
    ]);
    expect(said(await move("stop"))).toEqual({
      status: 409,
      code: "BACKEND_STOPPED_ALREADY",
    });
    expect(problem(await push(site, id, { id: "a", type: "t" }))).toEqual({
      status: 409,
      code: "BACKEND_STOPPED",
    });
    // Another 判定器 with the same site goes on; 网站管理 lists no such stop.
    expect((await push(site, elsewhere, { id: "a", type: "t" })).status).toBe(
      202,
    );
    await over(site, elsewhere, "a");
    expect((await backends()).stopped.map((each) => each.origin)).not.toContain(
      site.at,
    );

    expect((await stop(site.at)).status).toBe(200);
    expect((await list()).body.items[0]?.stopped).toMatchObject({
      by: "site",
      reason: "私钥泄露了",
    });
    expect((await move("lift")).status).toBe(200);
    expect(said(await move("lift"))).toEqual({
      status: 409,
      code: "BACKEND_STOP_CHANGED",
    });
    expect(problem(await push(site, id, { id: "a", type: "t" }))).toEqual({
      status: 409,
      code: "BACKEND_STOPPED",
    });
    await lift(site);
    const player = await actor();
    await join(id, player);
    expect((await push(site, id, { id: "a", type: "t" })).status).toBe(202);
    await over(site, id, "a");
  });
});
