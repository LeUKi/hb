// SQLite：红包里每个人的这一局（预算、凭证、到没到账都靠它，服务重启后接上）。
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** 一个人推送几次都没成就不再推送，等红包结束时判定器来问 */
const PUSH_TRIES = 3;

/** 红包里一个人。state：playing 还在玩（断线了也是），over 结束了（结束时签好凭证） */
export type RunRow = {
  hongbao: string;
  user_id: string;
  /** LINUX DO 昵称（排行榜用） */
  name: string;
  state: "playing" | "over";
  /** 第几局，从 1 起 */
  round: number;
  /** 赢了几局 */
  wins: number;
  /** 已得（最小单位） */
  total: number;
  /** 这一局的牌（JSON，game.ts 的 Deal） */
  deal: string;
  /** 为什么结束（over 时） */
  reason: string | null;
  voucher: string | null;
  started_at: number;
  ended_at: number | null;
  /** 到账的时间：网页报来的、推送的结果里写着的，或者红包结束时判定器来问的。有它就不再推送；判定器来问时不看它，照样报 */
  claimed_at: number | null;
  /** 服务替这个人推送过几次凭证、上次是什么时候（payout.ts） */
  tries: number;
  pushed_at: number | null;
};

/** 推送给红包站的一份：一人一张凭证。编号和内容存下来，没等到结果就照原样再发 */
export interface Push {
  id: string;
  users: { id: number; input: string }[];
}

export function openDb(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`CREATE TABLE IF NOT EXISTS runs (
    hongbao TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL,
    round INTEGER NOT NULL, wins INTEGER NOT NULL, total INTEGER NOT NULL, deal TEXT NOT NULL,
    reason TEXT, voucher TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, claimed_at INTEGER,
    tries INTEGER NOT NULL, pushed_at INTEGER, PRIMARY KEY (hongbao, user_id))`);
  // 正在推送、还没等到结果的；停下了的红包（判定器来问过，或者已经结束）
  db.exec(`CREATE TABLE IF NOT EXISTS pushes (
    hongbao TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (hongbao, id))`);
  db.exec("CREATE TABLE IF NOT EXISTS stopped (hongbao TEXT PRIMARY KEY)");
  const put =
    db.prepare(`INSERT OR REPLACE INTO runs (hongbao, user_id, name, state, round, wins, total, deal,
    reason, voucher, started_at, ended_at, claimed_at, tries, pushed_at)
    VALUES ($hongbao, $user_id, $name, $state, $round, $wins, $total, $deal,
    $reason, $voucher, $started_at, $ended_at, $claimed_at, $tries, $pushed_at)`);
  const get = db.prepare(
    "SELECT * FROM runs WHERE hongbao = ? AND user_id = ?",
  );
  const playing = db.prepare(
    "SELECT * FROM runs WHERE hongbao = ? AND state = 'playing'",
  );
  const spent = db.prepare(
    "SELECT COALESCE(SUM(total), 0) AS n FROM runs WHERE hongbao = ?",
  );
  const board =
    db.prepare(`SELECT user_id, name, total, wins, state, claimed_at FROM runs
    WHERE hongbao = ? AND total > 0 ORDER BY total DESC, COALESCE(ended_at, started_at) ASC LIMIT ?`);
  const claimed = db.prepare(
    "UPDATE runs SET claimed_at = ? WHERE hongbao = ? AND user_id = ? AND voucher IS NOT NULL AND claimed_at IS NULL",
  );
  const claimedAll = db.prepare(
    "UPDATE runs SET claimed_at = ? WHERE hongbao = ? AND total > 0 AND claimed_at IS NULL",
  );
  const totals = db.prepare(
    "SELECT user_id, total FROM runs WHERE hongbao = ? AND total > 0",
  );
  // 有凭证、没到账、还能再推送的：刚玩完的等一会儿，刚推送过的也等一会儿
  const owing = `voucher IS NOT NULL AND claimed_at IS NULL AND tries < ${PUSH_TRIES}`;
  const owed = db.prepare(`SELECT user_id, voucher FROM runs
    WHERE hongbao = ? AND ${owing} AND COALESCE(pushed_at, ended_at) <= ? ORDER BY ended_at LIMIT ?`);
  // 有奖励，凭证却没签上：记下“结束了”以后、签好以前，服务停了
  const bare =
    "state = 'over' AND total > 0 AND voucher IS NULL AND claimed_at IS NULL";
  const unsigned = db.prepare(
    `SELECT * FROM runs WHERE hongbao = ? AND ${bare}`,
  );
  const open = db.prepare(`SELECT DISTINCT hongbao FROM runs
    WHERE (state = 'playing' OR (${bare}) OR (${owing})) AND hongbao NOT IN (SELECT hongbao FROM stopped)`);
  const pushed = db.prepare(
    "UPDATE runs SET tries = tries + 1, pushed_at = ? WHERE hongbao = ? AND user_id = ?",
  );
  const stop = db.prepare("INSERT OR IGNORE INTO stopped (hongbao) VALUES (?)");
  const stopped = db.prepare("SELECT 1 FROM stopped WHERE hongbao = ?");
  const keep = db.prepare(
    "INSERT INTO pushes (hongbao, id, body) VALUES (?, ?, ?)",
  );
  const pushes = db.prepare("SELECT hongbao, body FROM pushes");
  const drop = db.prepare("DELETE FROM pushes WHERE hongbao = ? AND id = ?");
  const dollars = (r: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [`$${k}`, v]));
  return {
    put(r: RunRow) {
      put.run(dollars(r) as never);
    },
    run(hongbao: string, userId: string) {
      return (get.get(hongbao, userId) as RunRow | null) ?? null;
    },
    /** 这个红包里还在玩的（快截止、分完了时一起结束） */
    playing(hongbao: string) {
      return playing.all(hongbao) as RunRow[];
    },
    /** 这个红包里游戏已经分出去多少（最小单位） */
    spent(hongbao: string) {
      return (spent.get(hongbao) as { n: number }).n;
    },
    /** 排行榜：这个红包里已得最多的，一样多的先完成的在前 */
    board(hongbao: string, limit = 10) {
      return board.all(hongbao, limit) as Pick<
        RunRow,
        "user_id" | "name" | "total" | "wins" | "state" | "claimed_at"
      >[];
    },
    /** 每个人一共得了多少：{ 编号: 最小单位 }，没得到的不写 */
    totals(hongbao: string): Record<string, number> {
      const rows = totals.all(hongbao) as Pick<RunRow, "user_id" | "total">[];
      return Object.fromEntries(rows.map((r) => [r.user_id, r.total]));
    },
    /** 该替谁交凭证：before 以前玩完、上次推送也在 before 以前的 */
    owed(hongbao: string, before: number, limit: number) {
      return owed.all(hongbao, before, limit) as {
        user_id: string;
        voucher: string;
      }[];
    },
    /** 有奖励、凭证没签上的 */
    unsigned(hongbao: string) {
      return unsigned.all(hongbao) as RunRow[];
    },
    /** 还要照看的红包：有人在玩，或者有人没到账 */
    open() {
      return (open.all() as { hongbao: string }[]).map((r) => r.hongbao);
    },
    /** 停下这个红包：不再开新局、不再推送 */
    stop(hongbao: string) {
      stop.run(hongbao);
    },
    stopped(hongbao: string) {
      return !!stopped.get(hongbao);
    },
    /** 推送以前先存下来 */
    keepPush(hongbao: string, push: Push) {
      keep.run(hongbao, push.id, JSON.stringify(push));
    },
    /** 没等到结果的推送 */
    pushes() {
      return (pushes.all() as { hongbao: string; body: string }[]).map((r) => ({
        hongbao: r.hongbao,
        push: JSON.parse(r.body) as Push,
      }));
    },
    /** 问到结果了：到账的记下，没成的记一次，再把这份推送划掉 */
    donePush: db.transaction(
      (hongbao: string, push: Push, paid: Set<number>, at: number) => {
        for (const { id } of push.users)
          if (paid.has(id)) claimed.run(at, hongbao, String(id));
          else pushed.run(at, hongbao, String(id));
        drop.run(hongbao, push.id);
      },
    ),
    /** 到账了；改了回 true */
    markClaimed(hongbao: string, userId: string, at = Date.now()) {
      return claimed.run(at, hongbao, userId).changes > 0;
    },
    /** 红包结束时判定器问到了总账：还没到账的一起结算 */
    markAllClaimed(hongbao: string, at: number) {
      claimedAll.run(at, hongbao);
    },
    close() {
      db.close();
    },
  };
}
export type Db = ReturnType<typeof openDb>;
