import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HookRecords, Json } from "../../../kit/judge";
import {
  type HookReading,
  readHookAnswer,
  runsOf,
} from "../../../kit/runtime/index.mjs";
import { hookInJudge } from "../src/judge/sandbox";
import { codeOf, findJudgeRow } from "../src/judge/storage";
import { letGo, listens, over, push, server } from "./backend-fixtures";
import { actor, bindings, judgeRecords } from "./code-fixtures";
import {
  activityRow,
  alarm,
  author,
  clock,
  code,
  hookStage,
  join,
  MINUTE,
  object,
  open,
  post,
  submit,
  uid,
} from "./hook-fixtures";

// 下载完整记录 of a 红包 written with hooks (docs/judge-hooks-design.md §6):
// run again from the file alone, every run is given what it was given, to
// the last field, and answers what it answered.

hookStage();
afterEach(letGo);

/** Everything a run is told, kept in the state it writes; and its draws. */
const SAW = `const saw = ({ state, ...given }, tools) => {
  const { endsAt, ...hongbao } = given.hongbao;
  return { ...given, hongbao, was: state?.n ?? null, n: (state?.n ?? 0) + 1,
    draws: [Math.random(), tools.random?.int(1, 1000000) ?? null, tools.userRandom?.int(1, 1000000) ?? null, Date.now()] };
};
const own = (id, write) => ({ id, ...write });`;

const CODE = {
  open: "return { state: saw(arguments[0], arguments[1]), notices: 1, timer: hongbao.openedAt + 90000, view: { summary: '开了' } };",
  join: `if (input !== "") throw new Error(input);
    return { state: saw(arguments[0], arguments[1]), players: [{ id: player.id, state: { joined: now }, message: "进来了", announce: "进来了",
      timers: { rest: now + 60000, late: now + 600000 },
      reminders: [{ key: "soon", at: now + 3600000, title: "快了", message: "还有一会儿" }] }] };`,
  timer:
    "return { state: saw(arguments[0], arguments[1]), players: players.map(({ id }) => ({ id, add: 1, message: '到时间了' })) };",
};

const MORE = `${SAW}
export function onUserTimer(input, tools) {
  return { state: saw(input, tools), players: input.timers.map(({ player, due }) =>
    own(player.id, { add: 3, state: { ...player.state, rested: due.map(({ key }) => key) }, view: { summary: "歇好了" }, announce: "歇好了" })) };
}
export function onHongbaoRaise(input, tools) {
  return { state: saw(input, tools), players: input.players.map(({ id }) => ({ id, add: 1, message: "有人加注" })) };
}
export function onHongbaoEnd(input, tools) {
  return { state: saw(input, tools), players: input.players.map(({ id }) => ({ id, add: 7, message: "分完了" })) };
}`;

const TESTS = JSON.stringify({
  tests: [
    {
      name: "结束",
      hook: "onHongbaoEnd",
      players: { 小明: {}, 小红: {} },
      expect: {},
    },
  ],
});

const alone = (reading: HookReading | { error: unknown }) =>
  JSON.parse(JSON.stringify(reading)) as Json;

describe("下载完整记录", () => {
  it("gives a replay every run as it was, whoever set it off", async () => {
    const site = await server();
    const id = await open(
      listens(
        site,
        {
          ...CODE,
          does: [
            // The states as given, and someone's timer taken back.
            `{ state, players: [{ id: player.id, add: 12, state: player.state, param: "p-" + player.id, timers: { late: null } }] }`,
            `{ state: saw(given, {}), players: [{ id: player.id, add: 40, settle: true, view: { summary: "拿走" } }] }`,
            `{ players: [{ id: Number(param), add: -5, message: "让给我了" }, { id: player.id, add: 5 }], timer: now + 120000 }`,
          ],
          more: MORE,
        },
        `return { state: saw(arguments[0], arguments[1]), players: event.data.map((id) => ({ id, add: 2, message: "挖到了" })) };`,
      ),
      {},
      "1.00",
      TESTS,
    );
    const endsAt = (await activityRow(id)).deadline;
    const [one, two, three] = [await actor(), await actor(), await actor()];
    for (const player of [one, two, three])
      expect((await join(id, player)).status).toBe(200);
    expect((await submit(id, one, "do 0", { link: "from" })).status).toBe(200);
    expect((await submit(id, two, "do 1")).status).toBe(200);
    // The pool grows while it runs.
    expect(
      (
        await post(author, `/api/activities/${id}/raises`, {
          requestId: crypto.randomUUID(),
          kind: "amount",
          amount: "1.00",
        })
      ).status,
    ).toBe(200);
    await push(site, id, {
      id: "many",
      users: [
        { id: uid(three), input: "add 4" },
        { id: uid(one), input: "hello" },
      ],
    });
    await over(site, id, "many");
    expect(
      (await submit(id, three, "do 2", { link: String(uid(one)) })).status,
    ).toBe(200);
    await push(site, id, { id: "all", type: "dug", data: [uid(one)] });
    expect(await over(site, id, "all")).toMatchObject({ status: "done" });
    clock.ahead = 3 * MINUTE;
    // 加注, someone's time and the 红包's own.
    await alarm(id);
    await alarm(id);
    await alarm(id);
    // Its last minute: everyone who is left settles after onHongbaoEnd.
    await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
      .bind(Date.now() - clock.ahead - 300, id)
      .run();
    await object(id).fetch(
      `https://activity.internal/internal/activities/${id}/refresh`,
      { method: "POST" },
    );
    await vi.waitFor(async () =>
      expect(await code(id)).toMatchObject({ settled_at: expect.any(Number) }),
    );

    const records = await judgeRecords<HookRecords>(bindings, id, author.id);
    expect(records.runs.map(({ hook }) => hook)).toEqual([
      "onHongbaoOpen",
      "onUserJoin",
      "onUserJoin",
      "onUserJoin",
      "onUserSubmit",
      "onUserSubmit",
      "onBackendUserEvent",
      "onBackendUserEvent",
      "onUserSubmit",
      "onBackendEvent",
      "onHongbaoRaise",
      expect.stringMatching(/^on(UserTimer|HongbaoTimer)$/),
      expect.stringMatching(/^on(UserTimer|HongbaoTimer)$/),
      "onHongbaoEnd",
    ]);
    expect(records).toMatchObject({ protocol: 6, judgments: [] });
    expect(records.raises).toHaveLength(1);
    // As the state was given, it is not there a second time.
    expect(records.runs[4]?.answer).toMatchObject({
      sameState: true,
      players: [{ id: uid(one), sameState: true, param: `p-${uid(one)}` }],
    });

    // The deadline was moved here, for the end to come.
    records.hongbao.endsAt = endsAt;
    const judge = await findJudgeRow(bindings, id);
    if (!judge) throw new Error("JUDGE_MISSING");
    const text = await codeOf(bindings, judge);
    for (const { run, input, seeds, reading } of runsOf(records)) {
      const again = await hookInJudge(
        bindings,
        {
          code: text,
          fingerprint: judge.fingerprint,
          fresh: 0,
          protocol: 5,
        },
        { name: run.hook, input, seeds },
      );
      expect(again).not.toHaveProperty("failure");
      const now = readHookAnswer(
        "answer" in again ? again.answer : null,
        run.hook,
        {
          ...(run.user ? { selfId: run.user.id } : {}),
          canRetry: run.canRetry === true,
        },
      );
      expect({ hook: run.hook, reading: alone(now) }).toEqual({
        hook: run.hook,
        reading: alone(reading),
      });
    }
  });
});
