import { describe, expect, it } from "bun:test";
import type { PageClaims } from "../service/auth";
import { openDb } from "../service/db";
import { type Deal, deal, flip, LEVELS } from "../service/game";
import type { HongbaoInfo, HongbaoInfos } from "../service/hongbao";
import { type Conn, Hub } from "../service/hub";
import { parseVoucher, Signer } from "../service/voucher";

/** 第 i 张的另一张 */
const pairOf = (d: Deal, i: number) =>
  d.cards.findIndex((c, j) => j !== i && c === d.cards[i]);

describe("一局", () => {
  it("发的牌一种两张", () => {
    const d = deal("easy");
    expect(d.cards).toHaveLength(LEVELS.easy.pairs * 2);
    for (const c of d.cards)
      expect(d.cards.filter((x) => x === c)).toHaveLength(2);
  });

  it("全配上就赢", () => {
    const d = deal("easy");
    const left = d.cards.map((_, i) => i);
    let last = null;
    while (left.length) {
      const i = left.shift() as number;
      const j = pairOf(d, i);
      left.splice(left.indexOf(j), 1);
      expect(flip(d, i, "easy")).toEqual({ i, face: d.cards[i] });
      last = flip(d, j, "easy");
    }
    expect(last).toMatchObject({ match: true, done: "won" });
  });

  it("翻错超过上限就输；翻过的、范围外的不算", () => {
    const d = deal("easy");
    const a = 0;
    const b = d.cards.findIndex((c) => c !== d.cards[a]);
    for (let n = 1; n <= LEVELS.easy.misses + 1; n++) {
      flip(d, a, "easy");
      expect(flip(d, a, "easy")).toEqual({ bad: true });
      const r = flip(d, b, "easy");
      expect(r).toMatchObject({ match: false });
      expect("done" in r && r.done).toBe(
        n > LEVELS.easy.misses ? "lost" : null,
      );
    }
    expect(flip(d, 99, "easy")).toEqual({ bad: true });
  });
});

// 红包里：假的红包信息、内存里的数据库、几个假网页
const OPENED = "2026-12-09T02:00:00.000Z";
function setup(o: { pool?: number; deadlineAt?: string | null } = {}) {
  const info: HongbaoInfo = {
    id: "hb1",
    status: "active",
    judge: { id: "j1", version: 1 },
    params: { level: "easy", rounds: 2, prize: 30 },
    unit: "LDC",
    step: "0.01",
    units: { pool: o.pool ?? 1000, unclaimed: o.pool ?? 1000 },
    openedAt: OPENED,
    deadlineAt: o.deadlineAt ?? null,
    scope: null,
  };
  const infos = { get: async () => info } as unknown as HongbaoInfos;
  const db = openDb(":memory:");
  const now = { at: Date.parse("2026-12-09T03:00:00Z") };
  const pair = crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  ) as Promise<CryptoKeyPair>;
  return {
    info,
    db,
    now,
    hub: pair.then(
      async (keys) =>
        new Hub({
          db,
          infos,
          signer: new Signer(
            await crypto.subtle.exportKey("jwk", keys.privateKey),
          ),
          judge: "j1",
          now: () => now.at,
        }),
    ),
  };
}

function page(sub: string) {
  const got: Record<string, unknown>[] = [];
  const conn: Conn = {
    send: (m) => got.push(m),
    close: () => got.push({ t: "closed-by-hub" }),
  };
  const claims = {
    sub,
    username: `u${sub}`,
    name: `玩家${sub}`,
    level: 2,
    hongbao: "hb1",
  } as PageClaims;
  const last = (t: string) => got.findLast((m) => m.t === t);
  return { conn, claims, got, last };
}

/** 照着数据库里的牌把这一局配完 */
async function winRound(
  hub: Hub,
  db: ReturnType<typeof openDb>,
  p: ReturnType<typeof page>,
) {
  const d = JSON.parse(db.run("hb1", p.claims.sub)?.deal ?? "{}") as Deal;
  const done = new Set(d.matched);
  for (let i = 0; i < d.cards.length; i++) {
    if (done.has(i)) continue;
    const j = pairOf(d, i);
    done.add(i).add(j);
    await hub.flip(p.conn, i);
    await hub.flip(p.conn, j);
  }
}

describe("红包里", () => {
  it("两局都配完：每局拿一份，签好凭证，排行榜上是还没领", async () => {
    const { hub: making, db } = setup();
    const hub = await making;
    const p = page("10000");
    await hub.hello(p.conn, p.claims);
    expect(p.last("hello")).toMatchObject({ left: 1000, run: null, why: null });
    await hub.play(p.conn);
    expect(p.last("state")).toMatchObject({ round: 1, rounds: 2, size: 12 });
    await winRound(hub, db, p);
    expect(p.last("flip")).toMatchObject({ result: { won: true, amount: 30 } });
    await hub.next(p.conn);
    expect(p.last("state")).toMatchObject({ round: 2, total: 30 });
    await winRound(hub, db, p);
    const over = p.last("over") as { voucher: string; total: number };
    expect(over).toMatchObject({ state: "over", reason: "rounds", total: 60 });
    expect(parseVoucher(over.voucher)).toMatchObject({
      openedAt: Date.parse(OPENED),
      id: "10000",
      amount: 60,
    });
    expect(hub.board("hb1")).toEqual([
      {
        id: "10000",
        name: "玩家10000",
        total: 60,
        wins: 2,
        state: "unclaimed",
      },
    ]);
    hub.claimed(p.conn);
    expect(hub.board("hb1")[0].state).toBe("claimed");
    hub.stop();
  });

  it("游戏里分完：最后一份只拿剩下的，还在玩的一起结束", async () => {
    const { hub: making, db } = setup({ pool: 50 });
    const hub = await making;
    const a = page("1");
    const b = page("2");
    for (const p of [a, b]) {
      await hub.hello(p.conn, p.claims);
      await hub.play(p.conn);
    }
    await winRound(hub, db, a);
    await winRound(hub, db, b);
    expect(b.last("flip")).toMatchObject({ result: { won: true, amount: 20 } });
    expect(a.last("over")).toMatchObject({ reason: "empty", total: 30 });
    expect(b.last("over")).toMatchObject({ reason: "empty", total: 20 });
    expect(a.last("left")).toMatchObject({ left: 0 });
    hub.stop();
  });

  it("同一个人开了第二个网页：第一个让开，接着玩同一局", async () => {
    const { hub: making } = setup();
    const hub = await making;
    const first = page("7");
    const second = page("7");
    await hub.hello(first.conn, first.claims);
    await hub.play(first.conn);
    await hub.flip(first.conn, 0);
    await hub.hello(second.conn, second.claims);
    await hub.play(second.conn);
    expect(first.last("elsewhere")).toBeTruthy();
    expect(second.last("state")).toMatchObject({ round: 1, up: 0 });
    // 让开的那个再翻不算
    const before = first.got.length;
    await hub.flip(first.conn, 1);
    expect(first.got.slice(before)).toEqual([]);
    hub.stop();
  });

  it("截止前 2 分钟不开新局；玩到一半的收尾", async () => {
    const { hub: making, now } = setup({
      deadlineAt: "2026-12-09T03:10:00.000Z",
    });
    const hub = await making;
    const a = page("1");
    await hub.hello(a.conn, a.claims);
    await hub.play(a.conn);
    now.at = Date.parse("2026-12-09T03:08:30Z");
    const b = page("2");
    await hub.hello(b.conn, b.claims);
    expect(b.last("hello")).toMatchObject({ why: "closing" });
    await hub.play(b.conn);
    expect(b.last("closed")).toMatchObject({ why: "closing" });
    await hub.sweep();
    expect(a.last("over")).toMatchObject({ reason: "closing", voucher: null });
    hub.stop();
  });
});
