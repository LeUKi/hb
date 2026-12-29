import { afterEach, describe, expect, it, vi } from "vitest";
import { mineOf } from "../../apps/web/src/components/shell/page-mine";
import { peopleOf } from "../../apps/web/src/components/shell/page-people";
import { pageStanding } from "../../apps/web/src/lib/page-standing";
import type { ParticipationCache } from "../../apps/web/src/lib/participation-cache";
import { sdkUnitOf } from "../../apps/web/src/lib/units";
import type {
  MyJudgmentList,
  PublicActivity,
} from "../../packages/contracts/src/index";

// page-people.ts reads answers as the rest of the site does, whose client
// reads the page's origin as it loads.
vi.mock("../../apps/web/src/api", () => ({ api: {} }));

// 附带网页 SDK (docs/judge-page-design.md §11): hb.me() and hb.fill() say
// paused as the seal does, and hb.mine() writes amounts as hb.submit() and
// hb.me() do (sweep 2026-11-21, F5 and F6).

const account = { username: "viewer", trustLevel: 2 };

function running(more: Partial<PublicActivity> = {}) {
  return {
    id: "activity",
    status: "active",
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    participationMode: "password",
    ...more,
  } as PublicActivity;
}

describe("where the viewer stands, as the page can tell", () => {
  it("is paused while the sender's merchant is short of funds, whatever the mode", () => {
    const fundsPaused = { stopAt: new Date().toISOString() };
    expect(pageStanding(running(), account, undefined)).toBeNull();
    expect(pageStanding(running({ fundsPaused }), account, undefined)).toBe(
      "paused",
    );
    expect(
      pageStanding(
        running({ fundsPaused, participationMode: "code" }),
        account,
        undefined,
      ),
    ).toBe("paused");
    expect(
      pageStanding(
        running({
          participationMode: "code",
          judge: { paused: true } as PublicActivity["judge"],
        }),
        account,
        undefined,
      ),
    ).toBe("paused");
  });
});

// 黑名单 (docs/claim-blocklist-design.md §3).
describe("on the 红包's 黑名单", () => {
  it("reads as outside the range, whatever the range says; one who has claimed still has", () => {
    const named = running({ scope: { users: [{ username: "viewer" }] } });
    expect(pageStanding(named, account, { blocked: true })).toBe(
      "not_in_scope",
    );
    expect(pageStanding(running(), account, { blocked: true })).toBe(
      "not_in_scope",
    );
    expect(pageStanding(running(), account, {})).toBeNull();
    const claim = { id: "claim" } as ParticipationCache["claim"];
    expect(pageStanding(running(), account, { blocked: true, claim })).toBe(
      "already_claimed",
    );
  });
});

describe("hb.mine()", () => {
  const list: MyJudgmentList = {
    items: [
      {
        attempt: 2,
        at: "2026-11-21T00:00:00.000Z",
        input: "挖",
        amount: "22.00",
        moved: { added: "-3.00", pending: "25.00", settled: true },
      },
      {
        attempt: 1,
        at: "2026-11-20T00:00:00.000Z",
        input: "挖",
        moved: { added: "25.00", pending: "25.00", settled: false },
      },
    ],
    total: 2,
    attempts: 2,
    nextCursor: null,
  };

  it("writes a 三方积分 红包's amounts in its decimals, as hb.submit() does", () => {
    const money = sdkUnitOf({
      funding: "points",
      points: {
        id: "00000000-0000-4000-8000-000000000000",
        name: "矿石",
        unit: "块",
        step: 100,
        host: "game.example.com",
      },
    });
    expect(mineOf(list, money).items).toEqual([
      {
        n: 2,
        at: "2026-11-21T00:00:00.000Z",
        input: "挖",
        claimed: true,
        amount: "22",
        added: "-3",
        pending: "0",
        settled: true,
      },
      {
        n: 1,
        at: "2026-11-20T00:00:00.000Z",
        input: "挖",
        claimed: false,
        added: "25",
        pending: "25",
        settled: false,
      },
    ]);
  });

  it("gives 定时更新 as nobody's submission (docs/judge-wake-design.md §3)", () => {
    const told: MyJudgmentList = {
      items: [
        {
          attempt: 2,
          at: "2026-12-28T12:00:00.000Z",
          wake: true,
          message: "第 2 轮揭晓",
          moved: { added: "0.30", pending: "0.50", settled: false },
        },
      ],
      total: 1,
      attempts: 0,
      nextCursor: null,
    };
    expect(mineOf(told, sdkUnitOf({})).items).toEqual([
      {
        n: 2,
        at: "2026-12-28T12:00:00.000Z",
        wake: true,
        claimed: false,
        reply: "第 2 轮揭晓",
        added: "0.30",
        pending: "0.50",
        settled: false,
      },
    ]);
  });

  it("keeps two decimals for LDC", () => {
    const [first] = mineOf(list, sdkUnitOf({})).items;
    expect(first).toMatchObject({
      amount: "22.00",
      added: "-3.00",
      pending: "0.00",
    });
  });
});

// docs/judge-wake-design.md §6.
describe("hb.people()", () => {
  afterEach(() => vi.unstubAllGlobals());

  const person = (id: number) => ({ id, name: `第 ${id} 位`, avatar: null });

  /** A server with people judged one after another, two to a page. */
  function server(judged: number[]) {
    const asked: string[] = [];
    const state = { judged, broken: false, hold: Promise.resolve() };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        asked.push(path.replace(/^.*people/, ""));
        const after = Number(/after=(-?\d+)$/.exec(path)?.[1] ?? -1);
        // As they stand when it is asked, however long the answer takes.
        const rest = state.judged.filter((sequence) => sequence > after);
        const { broken } = state;
        await state.hold;
        if (broken)
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "出错了" } },
            { status: 500 },
          );
        const items = rest.slice(0, 2);
        return Response.json({
          items: items.map(person),
          cursor: items.at(-1) ?? after,
          more: rest.length > 2,
        });
      }),
    );
    return { state, asked };
  }
  const ids = async (activityId: string) =>
    (await peopleOf(activityId)).map((one) => one.id);

  it("reads every page once, then only who came since, each 红包 its own", async () => {
    const { state, asked } = server([0, 3, 4, 9, 11]);
    expect(await ids("one")).toEqual([0, 3, 4, 9, 11]);
    expect(asked).toEqual(["", "?after=3", "?after=9"]);
    state.judged.push(15);
    expect(await ids("one")).toEqual([0, 3, 4, 9, 11, 15]);
    expect(await ids("one")).toEqual([0, 3, 4, 9, 11, 15]);
    expect(asked.slice(3)).toEqual(["?after=11", "?after=15"]);
    state.judged = [2];
    expect(await ids("two")).toEqual([2]);
  });

  it("asked many times at once reads twice at most, and an ask sees who submitted before it", async () => {
    const { state, asked } = server([0]);
    let answer = () => {};
    state.hold = new Promise((done) => {
      answer = done;
    });
    const early = ids("busy");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    state.judged.push(1);
    const late = [ids("busy"), ids("busy"), ids("busy")];
    answer();
    expect(await early).toEqual([0]);
    for (const list of await Promise.all(late)) expect(list).toEqual([0, 1]);
    expect(asked).toEqual(["", "?after=0"]);
  });

  it("goes on from what it has after a read that failed", async () => {
    const { state, asked } = server([0, 1]);
    expect(await ids("shaky")).toEqual([0, 1]);
    state.judged.push(2);
    state.broken = true;
    await expect(ids("shaky")).rejects.toThrow("出错了");
    state.broken = false;
    expect(await ids("shaky")).toEqual([0, 1, 2]);
    expect(asked).toEqual(["", "?after=1", "?after=1"]);
  });
});
