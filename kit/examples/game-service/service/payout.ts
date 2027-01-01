// 替没领的人交凭证（开发包 AGENTS.md 的“后端推送”）：玩完过一会儿还没到账的，多半是关了网页、断了网，
// 服务把同一张凭证推送给红包站，和玩家自己交一样判。每个人只结算一次，同一张凭证交两次也不会多发。
// - 先存再发：编号和内容存在数据库里，问到结果才划掉。中途重启，照原样接着发，不会漏。
// - 一个红包同时只推送一份，没有结果以前不发下一份。签名、重试都在 push.mjs 里。
// - 没成的过一会儿再试，几次都不行就等红包结束：判定器会来问每个人一共得了多少（hub.ts 的 result）。
import type { Db, Push } from "./db";

/** 玩完这么久还没到账就替玩家交：开着网页的，一两秒就自己交上了 */
export const CLAIM_WAIT = 30_000;
/** 一份最多几个人，红包站的上限 */
const MOST = 500;

/** 推送的结果里一个人的那一项：settled 是结算了多少，result 是 "settled" 的早就结算了 */
type Result = { id: number; result: string; settled?: number };
export type Deliver = (
  hongbao: string,
  push: Push,
) => Promise<{ results?: Result[] }>;

export class Payouts {
  /** 正在推送的红包 */
  private busy = new Set<string>();

  constructor(private o: { db: Db; deliver: Deliver; now: () => number }) {}

  /** 服务启动时：上次没等到结果的接着发 */
  async resume() {
    await Promise.all(
      this.o.db.pushes().map(({ hongbao, push }) => this.send(hongbao, push)),
    );
  }

  /** 这个红包里有人没领，就替这些人推送一份；有人到账了回 true */
  async run(hongbao: string) {
    if (this.busy.has(hongbao)) return false;
    const before = this.o.now() - CLAIM_WAIT;
    const owed = this.o.db.owed(hongbao, before, MOST);
    if (owed.length === 0) return false;
    const push = {
      id: crypto.randomUUID(),
      users: owed.map((r) => ({ id: Number(r.user_id), input: r.voucher })),
    };
    this.o.db.keepPush(hongbao, push);
    return this.send(hongbao, push);
  }

  private async send(hongbao: string, push: Push) {
    this.busy.add(hongbao);
    try {
      const { results = [] } = await this.o.deliver(hongbao, push);
      const paid = results.filter(
        (r) => r.result === "settled" || typeof r.settled === "number",
      );
      const ids = new Set(paid.map((r) => r.id));
      this.o.db.donePush(hongbao, push, ids, this.o.now());
      console.log(
        `替 ${push.users.length} 个人交了凭证，${ids.size} 个人到账（红包 ${hongbao}）`,
      );
      return ids.size > 0;
    } catch (error) {
      // 红包站不收（push.mjs 的 PushRefused）：红包结束了、暂停了，或者签名没通过
      console.warn(`推送没成：${error}（红包 ${hongbao}）`);
      this.o.db.donePush(hongbao, push, new Set(), this.o.now());
      return false;
    } finally {
      this.busy.delete(hongbao);
    }
  }
}
