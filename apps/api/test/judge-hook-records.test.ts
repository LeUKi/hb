import { afterEach, describe, expect, it } from "vitest";
import { myJudgments } from "../src/judge/mine";
import {
  judgePerson,
  judgeRecordFacts,
  judgeTimeline,
} from "../src/judge/record-views";
import { listFailures } from "../src/judge/records";
import { letGo, opened, over, push, server } from "./backend-fixtures";
import { bindings } from "./code-fixtures";
import {
  alarm,
  author,
  clock,
  hookStage,
  MINUTE,
  submit,
} from "./hook-fixtures";

// 判定记录 and 我的记录 of a 红包 written with hooks (docs/judge-hooks-design.md
// §6): what each row ran at, and whose backend it was.

hookStage();
afterEach(letGo);

const timeline = async (id: string, filter: "all" | "failed" = "all") =>
  (await judgeTimeline(bindings, id, author.id, filter, null))?.items ?? [];

describe("判定记录", () => {
  it("says what each ran at, whose backend it was, and what failed of its own", async () => {
    const site = await server();
    const host = new URL(site.at).host;
    const { id, players } = await opened(
      site,
      1,
      {
        open: "return { state: [], timer: hongbao.openedAt + 90000 };",
        does: [
          "{ players: [{ id: player.id, timers: { rest: now + 60000 } }] }",
        ],
        timer: "return { players: [{ id: players[0].id, add: 1 }] };",
        more: `export function onUserTimer({ players }) {
          return { players: [{ id: players[0].id, message: "歇好了" }] };
        }`,
      },
      `if (event.type === "bad") throw new Error("坏了");
       return { players: [{ id: players[0].id, add: 2, message: "矿挖完了" }] };`,
    );
    const [player] = players;
    if (!player) throw new Error("PLAYER_MISSING");
    expect((await submit(id, player, "do 0")).status).toBe(200);
    const users = [{ id: Number(player.externalId), input: "add 5" }];
    await push(site, id, { id: "one", users });
    expect(await over(site, id, "one")).toMatchObject({ status: "done" });
    await push(site, id, { id: "all", type: "empty", data: null });
    expect(await over(site, id, "all")).toMatchObject({ status: "done" });
    await push(site, id, { id: "bad", type: "bad", data: null });
    await over(site, id, "bad");
    await push(site, id, {
      id: "worse",
      users: [{ id: Number(player.externalId), input: "boom" }],
    });
    await over(site, id, "worse");
    clock.ahead = 3 * MINUTE;
    await alarm(id);
    await alarm(id);

    const all = await timeline(id);
    const inShort = all.map((row) =>
      row.kind === "wake"
        ? {
            hook: row.hook,
            ...(row.host ? { host: row.host } : {}),
            ...(row.failure ? { failure: row.detail, paused: row.paused } : {}),
          }
        : row.kind === "judged"
          ? {
              attempt: row.attempt,
              input: row.input,
              ...(row.join ? { join: true } : {}),
              ...(row.host ? { host: row.host } : {}),
            }
          : { kind: row.kind, ...("host" in row ? { host: row.host } : {}) },
    );
    expect(inShort.slice(2)).toEqual([
      { kind: "failed", host },
      {
        hook: "onBackendEvent",
        host,
        failure: expect.stringContaining("坏了"),
        paused: false,
      },
      { hook: "onBackendEvent", host },
      { attempt: 3, input: "add 5", host },
      { attempt: 2, input: "do 0" },
      { attempt: 1, input: "", join: true },
    ]);
    // Both of one minute: whichever ran first.
    expect(inShort.slice(0, 2)).toEqual(
      expect.arrayContaining([
        { hook: "onUserTimer" },
        { hook: "onHongbaoTimer" },
      ]),
    );
    expect(
      all.flatMap((row) => (row.kind === "wake" ? [row.id ?? row.n] : [])),
    ).toHaveLength(4);

    const failed = await timeline(id, "failed");
    expect(failed.map(({ kind }) => kind)).toEqual(["failed", "wake"]);
    expect(
      (await listFailures(bindings, id, author.id)).items.map(
        ({ user, hook, host: from }) => ({ user: user !== null, hook, from }),
      ),
    ).toEqual([
      { user: true, hook: undefined, from: host },
      { user: false, hook: "onBackendEvent", from: host },
    ]);
    expect(await judgeRecordFacts(bindings, id, author.id)).toMatchObject({
      judged: 3,
      failed: 2,
      wakes: 3,
    });

    // Theirs: what no one submitted for them says why it ran; no one's own
    // failure is in it but what their site submitted.
    const person = await judgePerson(bindings, id, author.id, player.id, null);
    expect(
      person?.items.map((row) =>
        row.kind === "wake"
          ? row.hook
          : row.kind === "judged"
            ? row.input
            : row.kind,
      ),
    ).toEqual(
      expect.arrayContaining([
        "",
        "do 0",
        "add 5",
        "onBackendEvent",
        "failed",
        "onUserTimer",
        "onHongbaoTimer",
      ]),
    );
    const mine = await myJudgments(bindings, id, player.id, null);
    expect(
      mine.items.map(({ input, wake, hook, host: from }) => ({
        ...(wake ? { hook } : { input }),
        ...(from ? { from } : {}),
      })),
    ).toEqual(
      expect.arrayContaining([
        { hook: "onUserTimer" },
        { hook: "onHongbaoTimer" },
        { hook: "onBackendEvent", from: host },
        { input: "add 5", from: host },
        { input: "do 0" },
        { input: "" },
      ]),
    );
    expect(mine.items).toHaveLength(6);
  });
});
