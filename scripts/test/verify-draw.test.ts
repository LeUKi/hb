import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  drawPlanV2,
  queueAmountsV2,
  queueSeed,
} from "../../packages/contracts/src/draw-proof";
import {
  type LdcMoney,
  type ProofRaise,
  type RandomLdcMoney,
  raiseHash,
  replayQueue,
  type TimedDrawMoney,
} from "../../packages/contracts/src/index";
import raised from "../../packages/contracts/test/fixtures/draw-proof-raise.json";
import vectors from "../../packages/contracts/test/fixtures/draw-proof-v2.json";
import v3 from "../../packages/contracts/test/fixtures/draw-proof-v3.json";

// The verification script 🎲 offers (复制验证脚本) redoes 开奖证明 v2 on its
// own, with Node's built-ins only: the same vectors as the shared code. And
// v3, those somebody raised (加注, docs/raise-design.md §6).
const script = new URL(
  "../../apps/web/src/lib/verify-draw.mjs",
  import.meta.url,
).pathname;
const user = { username: "u", displayName: "u", avatarUrl: null };
const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function run(data: unknown, node = vectors.draws[0]?.drand) {
  const directory = mkdtempSync(join(tmpdir(), "verify-draw-"));
  temporary.push(directory);
  const file = join(directory, "数据.json");
  writeFileSync(file, JSON.stringify(data));
  // drand's own node, answering from here.
  const preload = `data:text/javascript,globalThis.fetch=async()=>new Response(${encodeURIComponent(
    JSON.stringify(JSON.stringify(node)),
  )})`;
  const result = spawnSync(
    process.execPath.endsWith("node") ? process.execPath : "node",
    ["--import", preload, script, file],
    { encoding: "utf8" },
  );
  return { code: result.status, output: result.stdout + result.stderr };
}

const draws = vectors.draws.map((vector) => ({
  kind: "draw",
  version: 2,
  activity: {
    id: vector.activityId,
    title: "t",
    author: user,
    closedAt: "2025-07-18T01:49:21.000Z",
    money: vector.money,
  },
  drand: { chainHash: "52db9ba7", roundAt: "", ...vector.drand },
  roster: {
    hash: vector.rosterHash,
    entries: vector.roster.map((entry) => ({
      ...entry,
      registeredAt: "",
      user,
    })),
  },
  seed: vector.seed,
  result: {
    picked: vector.picked,
    amounts: vector.amounts,
    winners: vector.winners,
  },
}));
const queues = vectors.queues.map((vector) => ({
  kind: "queue",
  version: 2,
  activity: {
    id: vector.activityId,
    title: "t",
    author: user,
    openedAt: "",
    endedAt: "",
    money: vector.money,
  },
  commitment: vector.commitment,
  secret: vector.secret,
  queue: vector.queue.map((amountMinor, position) => ({
    position,
    amountMinor,
    claim: position < 2 ? { user, claimedAt: "" } : null,
  })),
}));

// 每人上限 (docs/payout-cap-design.md §1): the same vectors with a cap
// tight enough to bind, worked out by the shared code; the script agrees.
const cappedDraws = vectors.draws
  .filter((vector) => vector.roster.length > 0)
  .map((vector, index) => {
    const base = draws[vectors.draws.indexOf(vector)];
    if (!base) throw new Error("No vector");
    const money = {
      ...(vector.money as TimedDrawMoney),
      maxEach: index === 0 ? "3.50" : "0.80",
    };
    const plan = drawPlanV2({
      seed: vector.seed,
      registered: vector.roster.length,
      money,
    });
    return {
      ...base,
      activity: { ...base.activity, money },
      result: {
        picked: plan.picked,
        amounts: plan.amounts,
        winners: plan.winners,
      },
    };
  });
const cappedQueues = vectors.queues
  .filter((vector) => vector.money.mode === "random")
  .map((vector) => {
    const base = queues[vectors.queues.indexOf(vector)];
    if (!base) throw new Error("No vector");
    const random = vector.money as RandomLdcMoney;
    const money = {
      ...random,
      maxEach: random.totalAmount === "8.88" ? "1.60" : "26.00",
    };
    const amounts = queueAmountsV2({
      seed: queueSeed(vector.activityId, vector.secret),
      money,
    });
    return {
      ...base,
      activity: { ...base.activity, money },
      queue: amounts.map((amountMinor, position) => ({
        position,
        amountMinor,
        claim: position < 2 ? { user, claimedAt: "" } : null,
      })),
    };
  });

const raiser = { id: "u", username: "u", name: "u", avatar: null };
const raisedQueues = raised.queues.map((vector) => ({
  kind: "queue",
  version: 3,
  activity: {
    id: vector.activityId,
    title: "t",
    author: user,
    openedAt: vector.openedAt,
    endedAt: "",
    money: vector.money as LdcMoney,
  },
  commitment: vector.commitment,
  secret: vector.secret,
  raises: vector.raises.map((raise) => ({
    ...raise,
    user: raiser,
  })) as ProofRaise[],
  // The k-th claim is k minutes after opening, as the 加注 were timed.
  queue: vector.queue.map((amountMinor, position) => ({
    position,
    amountMinor,
    claim:
      position < vector.claimed
        ? {
            user,
            claimedAt: new Date(
              Date.parse(vector.openedAt) + (position + 1) * 60_000,
            ).toISOString(),
          }
        : null,
  })),
}));
const raisedDraws = v3.draws.map((vector) => ({
  kind: "draw",
  version: 3,
  activity: {
    id: vector.activityId,
    title: "t",
    author: user,
    closedAt: "2025-07-18T01:49:21.000Z",
    money: vector.money,
  },
  drand: { chainHash: "52db9ba7", roundAt: "", ...vector.drand },
  roster: {
    hash: vector.rosterHash,
    entries: vector.roster.map((entry) => ({
      ...entry,
      registeredAt: "",
      user,
    })),
  },
  raises: vector.raises.map((raise) => ({
    ...raise,
    user: raiser,
  })) as ProofRaise[],
  raiseHash: vector.raiseHash,
  seed: vector.seed,
  result: {
    picked: vector.picked,
    amounts: vector.amounts,
    winners: vector.winners,
  },
}));

describe("verify-draw.mjs", () => {
  it.each(
    [...cappedDraws, ...cappedQueues].map((data, index) => [index, data]),
  )("redoes capped vector %i, no share above the cap", (_index, data) => {
    const cap = Math.round(
      Number((data.activity.money as { maxEach: string }).maxEach) * 100,
    );
    const amounts =
      "queue" in data && Array.isArray(data.queue)
        ? data.queue.map((item) => item.amountMinor)
        : (data as (typeof cappedDraws)[number]).result.amounts;
    expect(Math.max(...amounts)).toBeLessThanOrEqual(cap);
    const { code, output } = run(data);
    expect(output).not.toContain("✗");
    expect(output).toContain("全部一致。");
    expect(code).toBe(0);
  });

  it.each([...draws, ...queues].map((data, index) => [index, data]))(
    "finds vector %i all consistent",
    (_index, data) => {
      const { code, output } = run(data);
      expect(output).not.toContain("✗");
      expect(output).toContain("全部一致。");
      expect(code).toBe(0);
    },
  );

  it("has raised vectors as the shared code makes them", () => {
    for (const data of raisedQueues)
      expect(
        replayQueue({
          activityId: data.activity.id,
          money: data.activity.money,
          secret: data.secret,
          raises: data.raises,
        }),
      ).toEqual(data.queue.map((item) => item.amountMinor));
    for (const vector of v3.draws)
      expect(
        raiseHash(
          vector.raises.map((raise) => ({
            ...raise,
            kind: raise.kind as ProofRaise["kind"],
          })),
        ),
      ).toBe(vector.raiseHash);
  });

  it.each(
    [...raisedQueues, ...raisedDraws].map((data, index) => [index, data]),
  )("finds raised vector %i all consistent", (_index, data) => {
    const { code, output } = run(data);
    expect(output).not.toContain("✗");
    expect(output).toContain(
      "queue" in data ? "✓ 按加注重算的队列" : "✓ 加注指纹",
    );
    expect(output).toContain("全部一致。");
    expect(code).toBe(0);
  });

  it("fails on a raised queue with one thing changed", () => {
    const [queue, , custom] = raisedQueues;
    if (!queue || !custom) throw new Error("No vectors");
    const raise = (
      data: typeof queue,
      seq: number,
      change: Partial<ProofRaise>,
    ) => ({
      ...data,
      raises: data.raises.map((item) =>
        item.seq === seq ? { ...item, ...change } : item,
      ),
    });
    const replayed = "✗ 按加注重算的队列";
    const sealed = "✗ 每批加注的封存值";
    const cases: [unknown, string][] = [
      // What it took, and which shares it went to.
      [raise(queue, 1, { amountMinor: 131 }), replayed],
      [raise(queue, 1, { claimedBefore: 1 }), replayed],
      [raise(queue, 2, { totalBefore: 7 }), replayed],
      // One left out.
      [{ ...queue, raises: queue.raises.slice(1) }, replayed],
      // Its batch's 种子, and the amounts a 自定义's was filled in with.
      [raise(queue, 2, { secret: "0".repeat(64) }), sealed],
      [raise(custom, 2, { amounts: [500, 100, 100, 900] }), sealed],
      // A claim said to come before it that came after.
      [
        raise(queue, 2, { at: Date.parse(queue.activity.openedAt) + 60_000 }),
        replayed,
      ],
      // A share handed out smaller than sealed at opening.
      [
        {
          ...queue,
          queue: queue.queue.map((item) =>
            item.position === 0
              ? { ...item, amountMinor: item.amountMinor - 1 }
              : item,
          ),
        },
        "✗ 开放时的金额和顺序",
      ],
    ];
    for (const [data, line] of cases) {
      const { code, output } = run(data);
      expect(output).toContain(line);
      expect(output).toContain("有对不上的地方。");
      expect(code).toBe(1);
    }
  });

  it("fails on a raised draw with one thing changed", () => {
    const [draw] = raisedDraws;
    if (!draw) throw new Error("No vectors");
    const more = run({
      ...draw,
      raises: draw.raises.map((raise) =>
        raise.seq === 1 ? { ...raise, amountMinor: 1400 } : raise,
      ),
    });
    expect(more.output).toContain("✗ 加注指纹");
    expect(more.output).toContain("✗ 金额");
    expect(more.code).toBe(1);
    // Drawn as though nobody had raised it.
    const { raises: _raises, raiseHash: _hash, ...unraised } = draw;
    expect(run({ ...unraised, version: 2 }).output).toContain("✗ 种子");
  });

  it("asks for the new script when it does not know the version", () => {
    for (const data of [raisedQueues[0], raisedDraws[0]]) {
      const { code, output } = run({ ...data, version: 4 });
      expect(output.trim()).toBe("这份数据要用新版的验证脚本。");
      expect(code).toBe(1);
    }
  });

  it("fails on a changed amount, roster, claim order or round", () => {
    const [draw] = draws;
    const [queue] = queues;
    if (!draw || !queue) throw new Error("No vectors");
    const changed = [
      {
        ...draw,
        result: { ...draw.result, amounts: [...draw.result.amounts].reverse() },
      },
      {
        ...draw,
        roster: { ...draw.roster, entries: draw.roster.entries.slice(1) },
      },
      {
        ...queue,
        queue: queue.queue.map((item, position) => ({
          ...item,
          claim:
            position === 3 ? (item.claim ?? { user, claimedAt: "" }) : null,
        })),
      },
    ];
    for (const data of changed) {
      const { code, output } = run(data);
      expect(output).toContain("✗");
      expect(code).toBe(1);
    }
    for (const early of [
      { ...draw, stage: "waiting", seed: null, result: null },
      { ...queue, stage: "running", secret: null },
    ]) {
      const { code, output } = run(early);
      expect(output).toContain("还没到能验证的时候");
      expect(code).toBe(1);
    }
    const other = { ...draw.drand, randomness: "0".repeat(64) };
    expect(run(draw, other).output).toContain(
      "✗ drand 第 20000000 轮：官方节点给的一样",
    );
  });
});
