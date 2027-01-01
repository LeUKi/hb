import { describe, expect, it } from "bun:test";
import type { PageClaims } from "../service/auth";
import { openDb } from "../service/db";
import { type Deal, deal, flip, LEVELS } from "../service/game";
import type { HongbaoInfo, HongbaoInfos } from "../service/hongbao";
import { type Conn, Hub } from "../service/hub";
import { CLAIM_WAIT, type Deliver, Payouts } from "../service/payout";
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
  /** 推送给红包站的，和它的回答（默认都到账） */
  const pushed: Parameters<Deliver>[1][] = [];
  const site: { answer: Deliver } = {
    answer: async (_, { users }) => ({
      results: users.map(({ id }) => ({ id, result: "done", settled: 60 })),
    }),
  };
  const payouts = new Payouts({
    db,
    deliver: (hongbao, push) => {
      pushed.push(push);
      return site.answer(hongbao, push);
    },
    now: () => now.at,
  });
  const pair = crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  ) as Promise<CryptoKeyPair>;
  return {
    info,
    db,
    now,
    pushed,
    site,
    payouts,
    hub: pair.then(
      async (keys) =>
        new Hub({
          db,
          infos,
          signer: new Signer(
            await crypto.subtle.exportKey("jwk", keys.privateKey),
          ),
          judge: "j1",
          payouts,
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

  it("没参加的人不让进", async () => {
    const { hub: making } = setup();
    const hub = await making;
    const a = page("1");
    await hub.hello(a.conn, { ...a.claims, joined: false });
    expect(a.last("deny")).toMatchObject({ why: "要先参加这个红包才能玩。" });
    await hub.hello(a.conn, { ...a.claims, joined: true });
    expect(a.last("hello")).toBeTruthy();
    hub.stop();
  });
});

describe("到账", () => {
  /** 玩完两局就关了网页的人：得了 60，凭证没交 */
  async function gone(hub: Hub, db: ReturnType<typeof openDb>, sub: string) {
    const p = page(sub);
    await hub.hello(p.conn, p.claims);
    await hub.play(p.conn);
    await winRound(hub, db, p);
    await hub.next(p.conn);
    await winRound(hub, db, p);
    hub.gone(p.conn);
  }
  /** 推送是另外跑的：等它问到结果 */
  const settled = () => new Promise((done) => setTimeout(done, 5));

  it("关了网页没领的：过半分钟服务推送凭证，到账了就不再推送", async () => {
    const { hub: making, db, now, pushed } = setup();
    const hub = await making;
    await gone(hub, db, "10001");
    await hub.sweep();
    expect(pushed).toEqual([]); // 网页可能正在自己交
    now.at += CLAIM_WAIT;
    await hub.sweep();
    await settled();
    expect(pushed).toHaveLength(1);
    const [user] = pushed[0].users;
    expect(user.id).toBe(10001);
    expect(parseVoucher(user.input)).toMatchObject({ id: "10001", amount: 60 });
    expect(hub.board("hb1")[0].state).toBe("claimed");
    expect(db.pushes()).toEqual([]);
    now.at += CLAIM_WAIT;
    await hub.sweep();
    expect(pushed).toHaveLength(1);
    hub.stop();
  });

  it("记下结束了、还没签好服务就停了的：回来补签，照样推送", async () => {
    const { hub: making, db, now, pushed } = setup();
    const hub = await making;
    await gone(hub, db, "10001");
    const row = db.run("hb1", "10001");
    if (!row) throw new Error("没有这一局");
    db.put({ ...row, voucher: null });
    now.at += CLAIM_WAIT;
    expect(db.open()).toEqual(["hb1"]);
    await hub.sweep();
    await settled();
    expect(pushed).toHaveLength(1);
    expect(parseVoucher(pushed[0].users[0].input)).toMatchObject({
      id: "10001",
      amount: 60,
    });
    hub.stop();
  });

  it("玩到一半就走的：截止前 2 分钟收尾签好凭证，再过半分钟推送", async () => {
    const {
      hub: making,
      db,
      now,
      pushed,
    } = setup({ deadlineAt: "2026-12-09T03:10:00.000Z" });
    const hub = await making;
    const p = page("10001");
    await hub.hello(p.conn, p.claims);
    await hub.play(p.conn);
    await winRound(hub, db, p);
    hub.gone(p.conn);
    now.at = Date.parse("2026-12-09T03:07:00Z");
    await hub.sweep();
    expect(db.run("hb1", "10001")?.voucher).toBeNull();
    now.at = Date.parse("2026-12-09T03:08:00Z");
    await hub.sweep();
    now.at += CLAIM_WAIT;
    await hub.sweep();
    await settled();
    expect(pushed).toHaveLength(1);
    expect(parseVoucher(pushed[0].users[0].input)).toMatchObject({
      id: "10001",
      amount: 30,
    });
    hub.stop();
  });

  it("没成的过半分钟再试，3 次都不行就等红包结束", async () => {
    const { hub: making, db, now, pushed, site } = setup();
    const hub = await making;
    site.answer = async () => {
      throw new Error("红包暂停了");
    };
    await gone(hub, db, "10001");
    for (let n = 0; n < 5; n++) {
      now.at += CLAIM_WAIT;
      await hub.sweep();
      await settled();
    }
    expect(pushed).toHaveLength(3);
    expect(hub.board("hb1")[0].state).toBe("unclaimed");
    expect(await hub.result("hb1")).toEqual({ "10001": 60 });
    expect(hub.board("hb1")[0].state).toBe("claimed");
    hub.stop();
  });

  it("推送到一半重启：用同一个编号、同样的内容接着发", async () => {
    const { hub: making, db, now, pushed, site, payouts } = setup();
    const hub = await making;
    const answer = site.answer;
    site.answer = () => new Promise(() => {}); // 发出去了，没等到结果就停了
    await gone(hub, db, "10001");
    now.at += CLAIM_WAIT;
    void payouts.run("hb1");
    expect(db.pushes()).toHaveLength(1);
    const again = new Payouts({
      db,
      deliver: (hongbao, push) => {
        pushed.push(push);
        return answer(hongbao, push);
      },
      now: () => now.at,
    });
    await again.resume();
    expect(pushed[1]).toEqual(pushed[0]);
    expect(db.pushes()).toEqual([]);
    expect(hub.board("hb1")[0].state).toBe("claimed");
    hub.stop();
  });

  it("红包结束时判定器来问：停下还在玩的，再问还是同一份，不再推送", async () => {
    const { hub: making, db, now, pushed } = setup();
    const hub = await making;
    await gone(hub, db, "10001");
    const b = page("2");
    await hub.hello(b.conn, b.claims);
    await hub.play(b.conn);
    await winRound(hub, db, b);
    const totals = { "10001": 60, "2": 30 };
    expect(await hub.result("hb1")).toEqual(totals);
    expect(b.last("over")).toMatchObject({
      reason: "ended",
      total: 30,
      voucher: null,
    });
    await hub.next(b.conn);
    const c = page("3");
    await hub.hello(c.conn, c.claims);
    await hub.play(c.conn);
    expect(c.last("closed")).toMatchObject({ why: "ended" });
    now.at += CLAIM_WAIT;
    await hub.sweep();
    expect(pushed).toEqual([]);
    expect(await hub.result("hb1")).toEqual(totals);
    expect(await hub.result("没见过的红包")).toEqual({});
    hub.stop();
  });
});
