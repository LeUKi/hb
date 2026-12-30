import { env } from "cloudflare:test";
import type {
  AdminAuditEntry,
  AdminCursorList,
  AdminJudgeCuration,
  JudgePage,
  SquareJudgeList,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { getMyJudge, withdrawMyJudgeVersion } from "../src/judge/judges";
import { setMyJudgeListing } from "../src/judge/square";
import { stopCodeActivity } from "../src/judge/stop";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
  TESTS,
  unique,
} from "./code-fixtures";

// The 站长's hand on the 判定器广场 (docs/judge-square-design.md §9,
// §15.4, §23): 撤下 and 恢复, 精选 put in, moved, pinned at a version or on
// the newest by itself, and taken out — each in 操作记录.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit: 20,
    daily_open_limit: 20,
  });
  await plus(author);
  await plus(admin);
  await give(admin, author, "10.00");
});

async function call<T>(
  method: string,
  path: string,
  user: Actor,
  body?: unknown,
) {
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
  );
  return {
    status: response.status,
    body: (await response.json()) as T & {
      error?: { code: string; message: string };
    },
  };
}

/** A 判定器 of `who`, in the 广场, its 第 1 版 opened once. */
async function shared(who: Actor, name: string, featurable = true) {
  const code = unique();
  const deployed = await check(who, code, TESTS, { name });
  const id = deployed.body.check.judge?.id ?? "";
  await setMyJudgeListing(bindings, who.id, id, { listed: true, featurable });
  const draft = await createActivity(bindings, who.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, { code, tests: TESTS, judgeId: id }),
  });
  await openActivity(bindings, draft.id, who.id, draft.version);
  return id;
}

const FAILING = JSON.stringify({
  tests: [{ name: "答错也算对", input: "x", expect: { ok: true } }],
});

const names = (list: AdminJudgeCuration) =>
  list.features.map((feature) => [feature.name, feature.n]);

/** `who` deploys one more version into it; its code, to open a 红包 with. */
async function deployed(who: Actor, id: string, tests = TESTS) {
  const code = unique();
  await check(who, code, tests, { id });
  return code;
}

/** `who` opens a 红包 with this code of it. */
async function opens(who: Actor, id: string, code: string) {
  const draft = await createActivity(bindings, who.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, { code, tests: TESTS, judgeId: id }),
  });
  await openActivity(bindings, draft.id, who.id, draft.version);
  return draft.id;
}

const curation = () =>
  call<AdminJudgeCuration>("GET", "/admin/judge/curation", admin);

/** Its row in 精选, as 网站管理 lists it. */
const rowOf = (list: AdminJudgeCuration, id: string) => {
  const { n, pinned, newer, waiting } =
    list.features.find((feature) => feature.judgeId === id) ?? {};
  return { n, pinned, newer, waiting };
};

/** The version its page has, for anyone. */
const pageVersion = async (id: string) =>
  (await call<{ judge: JudgePage }>("GET", `/judges/${id}`, admin)).body.judge
    .version?.n;

/** The versions its row in 精选 may be pinned at (换版本). */
const pinnable = async (id: string) =>
  (await curation()).body.features.find((row) => row.judgeId === id)?.versions;

const changesOf = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT action, n FROM judge_square_changes WHERE judge_id = ? ORDER BY created_at, rowid",
    )
      .bind(id)
      .all<{ action: string; n: number | null }>()
  ).results.map((row) => [row.action, row.n]);

describe("站长精选 and 撤下", () => {
  it("puts in what its author allows, in the 站长's order; moves, pins another version, takes out; others are refused", async () => {
    const first = await shared(author, "第一个");
    const second = await shared(author, "第二个");
    const closed = await shared(author, "不让选", false);
    const unlisted = (await check(author, unique(), TESTS, { name: "没加入" }))
      .body.check.judge?.id;
    expect(
      (
        await call("POST", "/admin/judge/features", author, {
          judgeId: first,
          n: 1,
        })
      ).status,
    ).toBe(403);
    const refusals = await Promise.all([
      call("POST", "/admin/judge/features", admin, { judgeId: closed, n: 1 }),
      call("POST", "/admin/judge/features", admin, { judgeId: unlisted, n: 1 }),
      call("POST", "/admin/judge/features", admin, { judgeId: first, n: 9 }),
    ]);
    expect(refusals.map((refused) => refused.body.error?.message)).toEqual([
      "作者没有允许选入精选",
      "这个判定器不在判定器广场里",
      "这一版不能选入精选",
    ]);
    await call("POST", "/admin/judge/features", admin, {
      judgeId: first,
      n: 1,
    });
    const both = await call<AdminJudgeCuration>(
      "POST",
      "/admin/judge/features",
      admin,
      { judgeId: second, n: 1 },
    );
    expect(names(both.body)).toEqual([
      ["第一个", 1],
      ["第二个", 1],
    ]);
    expect(
      (
        await call("POST", "/admin/judge/features", admin, {
          judgeId: first,
          n: 1,
        })
      ).body.error?.message,
    ).toBe("已经在精选里了");
    const moved = await call<AdminJudgeCuration>(
      "PUT",
      `/admin/judge/features/${second}`,
      admin,
      { move: "up" },
    );
    expect(names(moved.body)).toEqual([
      ["第二个", 1],
      ["第一个", 1],
    ]);
    // Pinned at 第 1 版: 作者有第 2 版 once 第 2 版 opened a 红包, and it
    // stays until pinned at that.
    await opens(author, first, await deployed(author, first));
    expect(rowOf((await curation()).body, first)).toEqual({
      n: 1,
      pinned: true,
      newer: 2,
      waiting: null,
    });
    const changed = await call<AdminJudgeCuration>(
      "PUT",
      `/admin/judge/features/${first}`,
      admin,
      { n: 2 },
    );
    expect(names(changed.body)).toEqual([
      ["第二个", 1],
      ["第一个", 2],
    ]);
    expect((await getMyJudge(bindings, author.id, first)).featured).toBe(2);
    const out = await call<AdminJudgeCuration>(
      "DELETE",
      `/admin/judge/features/${second}`,
      admin,
    );
    expect(names(out.body)).toEqual([["第一个", 2]]);
    const square = await call<SquareJudgeList>("GET", "/judges", author);
    expect(square.body.items.map((item) => item.name)).toEqual(["第一个"]);
  });

  it("moves on to the author's newest by itself once it opened a 红包, and others keep the one before until then; pinned, it stays (§23)", async () => {
    const id = await shared(author, "跟着走");
    const put = await call<AdminJudgeCuration>(
      "POST",
      "/admin/judge/features",
      admin,
      { judgeId: id },
    );
    expect(put.status).toBe(200);
    expect(rowOf(put.body, id)).toEqual({
      n: 1,
      pinned: false,
      newer: null,
      waiting: null,
    });
    const code = await deployed(author, id);
    expect(rowOf((await curation()).body, id)).toEqual({
      n: 1,
      pinned: false,
      newer: null,
      waiting: 2,
    });
    // One that opened nothing cannot be pinned at either.
    expect(await pinnable(id)).toEqual([1]);
    // Not 在更新 (§17): others go on with 第 1 版.
    expect(await pageVersion(id)).toBe(1);
    expect(await getMyJudge(bindings, author.id, id)).toMatchObject({
      featured: 1,
      publicN: 1,
      updating: null,
      withdrawable: 2,
      usable: { n: 2 },
    });
    // Opened: at once, everywhere, nobody's hand in it.
    const hongbao = await opens(author, id, code);
    expect(rowOf((await curation()).body, id)).toEqual({
      n: 2,
      pinned: false,
      newer: null,
      waiting: null,
    });
    expect(await pageVersion(id)).toBe(2);
    expect(await pinnable(id)).toEqual([2, 1]);
    const mine = await getMyJudge(bindings, author.id, id);
    expect(mine).toMatchObject({ featured: 2, publicN: 2 });
    expect(mine.pinned).toBeUndefined();
    expect(await changesOf(id)).toEqual([["feature", null]]);
    // Pressed twice, written down once.
    for (const _ of [1, 2])
      await call("PUT", `/admin/judge/features/${id}`, admin, { n: 1 });
    expect(rowOf((await curation()).body, id)).toEqual({
      n: 1,
      pinned: true,
      newer: 2,
      waiting: null,
    });
    expect(await pageVersion(id)).toBe(1);
    expect(await getMyJudge(bindings, author.id, id)).toMatchObject({
      featured: 1,
      pinned: true,
    });
    for (const _ of [1, 2])
      await call("PUT", `/admin/judge/features/${id}`, admin, { follow: true });
    expect(rowOf((await curation()).body, id)).toMatchObject({
      n: 2,
      pinned: false,
    });
    expect(await changesOf(id)).toEqual([
      ["feature", null],
      ["pin", 1],
      ["follow", null],
    ]);
    // The version it is on, pinned: a change too, though 第 N 版 is the same.
    await call("PUT", `/admin/judge/features/${id}`, admin, { n: 2 });
    expect((await changesOf(id)).at(-1)).toEqual(["pin", 2]);
    await call("PUT", `/admin/judge/features/${id}`, admin, { follow: true });
    // From 第 1 版 again: its only 红包 stopped by the 站长 counts for
    // nothing, so 第 2 版 is no longer one others may use.
    await call("PUT", `/admin/judge/features/${id}`, admin, { n: 1 });
    await call("PUT", `/admin/judge/features/${id}`, admin, { follow: true });
    expect(await pageVersion(id)).toBe(2);
    await stopCodeActivity(bindings, hongbao, admin.id);
    expect(await pageVersion(id)).toBe(1);
    // 撤下: out at once, on whichever version it is.
    await call("POST", `/admin/judges/${id}/take-down`, admin, {
      reason: "有问题",
    });
    const square = await call<SquareJudgeList>("GET", "/judges", author);
    expect(square.body.items.map((item) => item.id)).not.toContain(id);
    expect(
      (await curation()).body.features.find((row) => row.judgeId === id)
        ?.listed,
    ).toBe(false);
    // Pinned while it is down, it comes back on that one (§23.1).
    await call("PUT", `/admin/judge/features/${id}`, admin, { n: 1 });
    await call("POST", `/admin/judges/${id}/restore`, admin);
    expect(rowOf((await curation()).body, id)).toMatchObject({
      n: 1,
      pinned: true,
    });
    await call("DELETE", `/admin/judge/features/${id}`, admin);
  });

  it("starts the 站长's own from the newest that passed while none opened a 红包; a failed version is none; another's with none is refused (§23)", async () => {
    await give(author, admin, "5.00");
    const made = await check(admin, unique(), TESTS, { name: "站长新写的" });
    const id = made.body.check.judge?.id ?? "";
    await setMyJudgeListing(bindings, admin.id, id, {
      listed: true,
      featurable: true,
    });
    const put = await call<AdminJudgeCuration>(
      "POST",
      "/admin/judge/features",
      admin,
      { judgeId: id },
    );
    expect(rowOf(put.body, id)).toMatchObject({ n: 1, pinned: false });
    expect(await pageVersion(id)).toBe(1);
    const second = await deployed(admin, id);
    const row = async () => rowOf((await curation()).body, id);
    expect(await row()).toMatchObject({ n: 1, waiting: 2 });
    // 第 3 版 fails its tests: 第 2 版 is still the one waiting.
    await deployed(admin, id, FAILING);
    expect(await row()).toMatchObject({ n: 1, waiting: 2 });
    // The 站长's own may be pinned at any that passed.
    expect(await pinnable(id)).toEqual([2, 1]);
    await opens(admin, id, second);
    expect(await row()).toMatchObject({ n: 2, waiting: null });
    await call("DELETE", `/admin/judge/features/${id}`, admin);
    const other = await check(author, unique(), TESTS, { name: "没开放过" });
    const none = other.body.check.judge?.id ?? "";
    await setMyJudgeListing(bindings, author.id, none, {
      listed: true,
      featurable: true,
    });
    const refused = await call("POST", "/admin/judge/features", admin, {
      judgeId: none,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.message).toBe("没有能选入的版本");
  });

  it("writes down what happened once: a second press at the same time, a move with nowhere to go and one out already are not in 操作记录; a move says where to", async () => {
    const ids = [
      await shared(author, "甲"),
      await shared(author, "乙"),
      await shared(author, "丙"),
    ];
    const [first = "", second = "", third = ""] = ids;
    for (const judgeId of ids)
      await call("POST", "/admin/judge/features", admin, { judgeId, n: 1 });
    const placeOf = (list: AdminJudgeCuration, id: string) =>
      list.features.findIndex((feature) => feature.judgeId === id) + 1;
    const log = changesOf;
    const move = (id: string, to: "up" | "down") =>
      call<AdminJudgeCuration>("PUT", `/admin/judge/features/${id}`, admin, {
        move: to,
      });
    const up = await move(third, "up");
    expect(placeOf(up.body, third)).toBe(placeOf(up.body, second) - 1);
    // The last has nowhere to go: nothing changes, nothing written.
    await move(second, "down");
    expect(await log(second)).toEqual([["feature", 1]]);
    expect(await log(third)).toEqual([
      ["feature", 1],
      ["move", placeOf(up.body, third)],
    ]);
    // The same version again is no change either.
    await call("PUT", `/admin/judge/features/${first}`, admin, { n: 1 });
    expect(await log(first)).toEqual([["feature", 1]]);
    const out = await Promise.all([
      call("DELETE", `/admin/judge/features/${first}`, admin),
      call("DELETE", `/admin/judge/features/${first}`, admin),
    ]);
    expect(out.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await log(first)).toEqual([
      ["feature", 1],
      ["unfeature", null],
    ]);
    for (const id of [second, third])
      await call("DELETE", `/admin/judge/features/${id}`, admin);
    // 撤下 pressed twice: one line, one notice to its author.
    const down = await Promise.all(
      ["第一次", "第二次"].map((reason) =>
        call("POST", `/admin/judges/${first}/take-down`, admin, { reason }),
      ),
    );
    expect(down.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(
      (await log(first)).filter(([action]) => action === "take_down"),
    ).toHaveLength(1);
    await call("POST", `/admin/judges/${first}/restore`, admin);
  });

  it("puts in the 站长's own version that passed on the current protocol, opened or not (2026-10-31: refused, it wanted protocol 3)", async () => {
    const code = unique();
    const deployed = await check(admin, code, TESTS, { name: "站长自己的" });
    const id = deployed.body.check.judge?.id ?? "";
    await setMyJudgeListing(bindings, admin.id, id, {
      listed: true,
      featurable: true,
    });
    const featured = await call<AdminJudgeCuration>(
      "POST",
      "/admin/judge/features",
      admin,
      { judgeId: id, n: 1 },
    );
    expect(featured.status).toBe(200);
    expect(names(featured.body)).toContainEqual(["站长自己的", 1]);
    // One they took back since (撤回, §17) opens nothing: refused, said so.
    await check(admin, unique(), TESTS, { id });
    await withdrawMyJudgeVersion(bindings, admin.id, id, 2);
    const taken = await call("PUT", `/admin/judge/features/${id}`, admin, {
      n: 2,
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error?.message).toBe("这一版不能选入精选");
  });

  it("takes one down with a reason its author reads, and restores it; both in 操作记录", async () => {
    const id = await shared(author, "猜数字");
    expect(
      (
        await call("POST", `/admin/judges/${id}/take-down`, admin, {
          reason: " ",
        })
      ).body.error?.code,
    ).toBe("INVALID_ACTIVITY");
    const down = await call("POST", `/admin/judges/${id}/take-down`, admin, {
      reason: "抄袭别人的判定器",
    });
    expect(down.status).toBe(200);
    expect(await getMyJudge(bindings, author.id, id)).toMatchObject({
      listed: false,
      takenDown: { reason: "抄袭别人的判定器" },
    });
    expect(
      (await call<AdminJudgeCuration>("GET", "/admin/judge/curation", admin))
        .body.takenDown,
    ).toMatchObject([
      { judgeId: id, name: "猜数字", reason: "抄袭别人的判定器" },
    ]);
    // Not again: it is out already.
    expect(
      (
        await call("POST", `/admin/judges/${id}/take-down`, admin, {
          reason: "再撤",
        })
      ).body.error?.message,
    ).toBe("这个判定器不在判定器广场里");
    await call("POST", `/admin/judges/${id}/restore`, admin);
    expect(await getMyJudge(bindings, author.id, id)).toMatchObject({
      listed: true,
      takenDown: null,
    });
    const audit = await call<AdminCursorList<AdminAuditEntry>>(
      "GET",
      "/admin/audit?type=judge_square",
      admin,
    );
    expect(
      audit.body.items
        .filter((entry) => entry.judge?.id === id)
        .map((entry) => [entry.judge?.action, entry.judge?.reason]),
    ).toEqual([
      ["restore", null],
      ["take_down", "抄袭别人的判定器"],
    ]);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM judge_square_changes WHERE judge_id = ?",
      )
        .bind(id)
        .first<number>("n"),
    ).toBe(2);
  });
});
