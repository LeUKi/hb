// 红包里的游戏：一个人在一个红包里玩几局（断线、刷新、换设备回来接着玩），
// 预算按红包信息的 units.pool 管（先到先得，分完大家停下），截止前 2 分钟收尾，玩完了签凭证。
// 没领的由 payout.ts 推送，红包结束时判定器再来问一次（result）。
// 做法见开发包 AGENTS.md 的“中大型游戏：游戏放在自己的服务上”和“做游戏的经验”。
import type { PageClaims } from "./auth";
import type { Db, RunRow } from "./db";
import { type Deal, deal, flip, LEVELS, shown } from "./game";
import {
  CLOSE_BEFORE,
  type HongbaoInfo,
  type HongbaoInfos,
  inScope,
  settingsOf,
} from "./hongbao";
import type { Payouts } from "./payout";
import type { Signer } from "./voucher";

type Send = (msg: Record<string, unknown>) => void;

/** 一条连接（一个网页）：认过人以后才有 who */
export interface Conn {
  send: Send;
  close(): void;
  who?: { claims: PageClaims; key: string };
}

/** 结束的原因：局数玩完、游戏里分完、快截止、红包结束 */
export type Why = "rounds" | "empty" | "closing" | "ended";

export class Hub {
  /** 每个人只认最后连上的那个网页 */
  private active = new Map<string, Conn>();
  /** 每个红包：最近读到的红包信息，和连着的网页 */
  private hbs = new Map<string, { info: HongbaoInfo; conns: Set<Conn> }>();
  private sweeper: ReturnType<typeof setInterval>;
  private now: () => number;

  constructor(
    private o: {
      db: Db;
      infos: HongbaoInfos;
      signer: Signer;
      judge: string;
      payouts: Pick<Payouts, "run">;
      now?: () => number;
    },
  ) {
    this.now = o.now ?? Date.now;
    // 每 5 秒看一遍有人玩、有人没到账的红包：快截止了收尾，没领的替玩家交凭证
    this.sweeper = setInterval(() => void this.sweep(), 5000);
  }

  stop() {
    clearInterval(this.sweeper);
  }

  /** 游戏里还剩（最小单位）：总奖池减去游戏已经分出去的 */
  left(info: HongbaoInfo) {
    return Math.max(0, (info.units?.pool ?? 0) - this.o.db.spent(info.id));
  }

  private closesAt(info: HongbaoInfo) {
    return info.deadlineAt
      ? Date.parse(info.deadlineAt) - CLOSE_BEFORE
      : Number.POSITIVE_INFINITY;
  }

  /** 现在能不能开新局；不能就回原因 */
  private blocked(info: HongbaoInfo): Why | null {
    if (info.status !== "active" || this.o.db.stopped(info.id)) return "ended";
    if (this.now() >= this.closesAt(info)) return "closing";
    if (this.left(info) <= 0) return "empty";
    return null;
  }

  /** 网页认过人：读红包信息，挡掉不能玩的，告诉网页这个人玩到哪儿了 */
  async hello(conn: Conn, claims: PageClaims) {
    const info = await this.o.infos.get(claims.hongbao);
    const deny = (why: string, retry = false) =>
      conn.send({ t: "deny", why, retry });
    if (info === "missing") return deny("没有这个红包。");
    if (!info) return deny("读不到红包信息，请稍后再试。", true);
    if (info.status === "draft") return deny("红包还没开放。");
    if (info.judge?.id !== this.o.judge)
      return deny("这个红包没有用翻牌配对的判定器。");
    if (!inScope(info.scope, claims))
      return deny("你不在这个红包的领取范围内。");
    // 没参加的人赢了也发不到：网页先调 hb.join()，再来认人
    if (claims.joined === false && info.status === "active")
      return deny("要先参加这个红包才能玩。");
    conn.who = { claims, key: `${info.id}:${claims.sub}` };
    this.track(info, conn);
    let row = this.o.db.run(info.id, claims.sub);
    // 玩到一半走开的：红包快截止、结束或者分完了，先结束、签好凭证
    const why = this.blocked(info);
    if (row?.state === "playing" && why)
      row = await this.finish(row, info, why);
    const closesAt = this.closesAt(info);
    conn.send({
      t: "hello",
      me: claims.sub,
      unit: info.unit ?? "LDC",
      step: info.step ?? "0.01",
      left: this.left(info),
      closesAt: Number.isFinite(closesAt) ? closesAt : null,
      paused: !!info.paused,
      why,
      settings: settingsOf(info),
      board: this.board(info.id),
      run: row && this.summary(row),
    });
  }

  private summary(row: RunRow) {
    return {
      state: row.state,
      round: row.round,
      wins: row.wins,
      total: row.total,
      reason: row.reason,
      voucher: row.voucher,
    };
  }

  /** 点开始：还没玩过就开第一局；玩到一半接着玩；结束了再说一遍结果（带凭证） */
  async play(conn: Conn) {
    const who = conn.who;
    const h = who && this.hbs.get(who.claims.hongbao);
    if (!who || !h) return;
    const info = h.info;
    let row = this.o.db.run(info.id, who.claims.sub);
    if (!row) {
      if (info.paused)
        return conn.send({ t: "deny", why: "红包暂停领取了，请稍后再来。" });
      const why = this.blocked(info);
      if (why) return conn.send({ t: "closed", why, left: this.left(info) });
      row = {
        hongbao: info.id,
        user_id: who.claims.sub,
        name: (who.claims.name || who.claims.username).slice(0, 40),
        state: "playing",
        round: 1,
        wins: 0,
        total: 0,
        deal: JSON.stringify(deal(settingsOf(info).level)),
        reason: null,
        voucher: null,
        started_at: this.now(),
        ended_at: null,
        claimed_at: null,
        tries: 0,
        pushed_at: null,
      };
      this.o.db.put(row);
    }
    // 别的网页在玩这一局：告诉那边换到这里了
    const old = this.active.get(who.key);
    if (old && old !== conn) {
      old.send({ t: "elsewhere" });
      old.close();
    }
    this.active.set(who.key, conn);
    this.sendState(conn, row, info);
  }

  private sendState(conn: Conn, row: RunRow, info: HongbaoInfo) {
    if (row.state === "over")
      return conn.send({ t: "over", ...this.summary(row) });
    const s = settingsOf(info);
    const level = LEVELS[s.level];
    conn.send({
      t: "state",
      round: row.round,
      rounds: s.rounds,
      wins: row.wins,
      total: row.total,
      cols: level.cols,
      limit: level.misses,
      ...shown(JSON.parse(row.deal) as Deal),
    });
  }

  /** 这条连接是不是这个人正在玩的那个网页；是就给出这个红包和这一局 */
  private mine(conn: Conn) {
    const who = conn.who;
    if (!who || this.active.get(who.key) !== conn) return null;
    const h = this.hbs.get(who.claims.hongbao);
    const row = h && this.o.db.run(h.info.id, who.claims.sub);
    return h && row?.state === "playing" ? { info: h.info, row } : null;
  }

  /** 翻第 i 张；这一局赢了就从游戏里还剩的里面拿每局奖励（剩的不够就拿剩下的） */
  async flip(conn: Conn, i: unknown) {
    const mine = this.mine(conn);
    if (!mine || typeof i !== "number") return;
    const { info, row } = mine;
    const s = settingsOf(info);
    const d = JSON.parse(row.deal) as Deal;
    const r = flip(d, i, s.level);
    if ("bad" in r) return;
    let amount = 0;
    if ("done" in r && r.done === "won") {
      amount = Math.min(s.prize, this.left(info));
      row.total += amount;
      row.wins += 1;
      d.result = { won: true, amount };
    } else if ("done" in r && r.done === "lost") d.result = { won: false };
    row.deal = JSON.stringify(d);
    this.o.db.put(row);
    conn.send({
      t: "flip",
      ...r,
      misses: d.misses,
      result: d.result,
      total: row.total,
    });
    if (d.result && row.round >= s.rounds)
      await this.finish(row, info, "rounds");
    if (amount > 0) await this.afterCredit(info);
  }

  /** 这一局完了，点“下一局” */
  async next(conn: Conn) {
    const mine = this.mine(conn);
    if (!mine) return;
    const { info, row } = mine;
    if (!(JSON.parse(row.deal) as Deal).result) return;
    if (info.paused)
      return conn.send({ t: "deny", why: "红包暂停领取了，请稍后再来。" });
    const why = this.blocked(info);
    if (why) return void (await this.finish(row, info, why));
    row.round += 1;
    row.deal = JSON.stringify(deal(settingsOf(info).level));
    this.o.db.put(row);
    this.sendState(conn, row, info);
  }

  /** 结束这个人：签好凭证（没有奖励的不签；红包结束了就不用签，判定器会来问），告诉网页 */
  private async finish(stale: RunRow, info: HongbaoInfo | null, why: Why) {
    const row = this.o.db.run(stale.hongbao, stale.user_id) ?? stale;
    if (row.state === "over") return row;
    // 先记下结束了，再去签：签的时候进来的翻牌就不算了
    row.state = "over";
    row.reason = why;
    row.ended_at = this.now();
    this.o.db.put(row);
    if (row.total > 0 && info && why !== "ended") await this.sign(row, info);
    this.active
      .get(`${row.hongbao}:${row.user_id}`)
      ?.send({ t: "over", ...this.summary(row) });
    this.spread(row.hongbao); // 排行榜上从“在玩”变成“还没领”
    return row;
  }

  /** 签好领取凭证，存下来 */
  private async sign(row: RunRow, info: HongbaoInfo) {
    row.voucher = await this.o.signer.sign({
      openedAt: Date.parse(info.openedAt ?? ""),
      id: row.user_id,
      amount: row.total,
    });
    this.o.db.put(row);
  }

  /** 分出去了一笔：告诉大家；分完了，还在玩的都结束 */
  private async afterCredit(info: HongbaoInfo) {
    this.spread(info.id);
    if (this.left(info) <= 0) await this.stopAll(info, "empty");
  }

  private async stopAll(info: HongbaoInfo, why: Why) {
    for (const row of this.o.db.playing(info.id))
      await this.finish(row, info, why);
  }

  /**
   * 红包结束时判定器来问：每个人一共得了多少。问到的这一刻起停下，数不再变，再问还是同一份。
   * 已经领过的也在里面：判定器只看还没结算的人，不会多发。排行榜上都写成“已领”。
   */
  async result(hongbao: string) {
    this.o.db.stop(hongbao);
    for (const row of this.o.db.playing(hongbao))
      await this.finish(row, null, "ended");
    this.o.db.markAllClaimed(hongbao, this.now());
    this.spread(hongbao);
    return this.o.db.totals(hongbao);
  }

  /** 排行榜：已得最多的前 10 个，昵称、已得、赢了几局、在玩 / 还没领 / 已领 */
  board(hongbao: string) {
    return this.o.db.board(hongbao).map((r) => ({
      id: r.user_id,
      name: r.name,
      total: r.total,
      wins: r.wins,
      state:
        r.state === "playing"
          ? "playing"
          : r.claimed_at
            ? "claimed"
            : "unclaimed",
    }));
  }

  /** 游戏里还剩：只答连着人的红包（别的红包不去红包站读） */
  leftKnown(hongbao: string) {
    const h = this.hbs.get(hongbao);
    return h ? this.left(h.info) : null;
  }

  /** 网页报来领到了：排行榜上写“已领”，也不用再替这个人推送 */
  claimed(conn: Conn) {
    const who = conn.who;
    if (who && this.o.db.markClaimed(who.claims.hongbao, who.claims.sub))
      this.spread(who.claims.hongbao);
  }

  private track(info: HongbaoInfo, conn: Conn) {
    const h = this.hbs.get(info.id);
    if (h) {
      h.info = info;
      h.conns.add(conn);
    } else this.hbs.set(info.id, { info, conns: new Set([conn]) });
  }

  /** 网页关了、断了：这一局留在数据库里，回来接着玩 */
  gone(conn: Conn) {
    const who = conn.who;
    if (!who) return;
    this.hbs.get(who.claims.hongbao)?.conns.delete(conn);
    if (this.active.get(who.key) === conn) this.active.delete(who.key);
  }

  /** 游戏里还剩、排行榜变了：告诉这个红包所有连着的网页 */
  private spread(hongbao: string) {
    const h = this.hbs.get(hongbao);
    if (!h) return;
    const msg = {
      t: "left",
      left: this.left(h.info),
      board: this.board(hongbao),
    };
    for (const c of h.conns) c.send(msg);
  }

  /** 看一遍有人连着、有人在玩、有人没到账的红包：结束了、快截止了就收尾，没领的替玩家交凭证 */
  async sweep() {
    for (const id of new Set([...this.hbs.keys(), ...this.o.db.open()])) {
      const h = this.hbs.get(id);
      if (h?.conns.size === 0) this.hbs.delete(id);
      const info = await this.o.infos.get(id);
      if (!info || info === "missing") continue;
      if (h) h.info = info;
      const why = this.blocked(info);
      if (why === "ended") this.o.db.stop(id);
      if (why === "ended" || why === "closing") await this.stopAll(info, why);
      if (why === "ended" || info.paused) continue;
      for (const row of this.o.db.unsigned(id)) await this.sign(row, info);
      // 不等它：推送要等结果，别的红包照常看
      void this.o.payouts.run(id).then((paid) => paid && this.spread(id));
    }
  }
}
