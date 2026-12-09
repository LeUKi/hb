// SQLite：红包里每个人的这一局（预算、待领、凭证都靠它，服务重启后接上）。
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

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
  /** 网页报来领到了的时间（排行榜分开写“已领”“还没领”；只用来显示） */
  claimed_at: number | null;
};

export function openDb(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`CREATE TABLE IF NOT EXISTS runs (
    hongbao TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL,
    round INTEGER NOT NULL, wins INTEGER NOT NULL, total INTEGER NOT NULL, deal TEXT NOT NULL,
    reason TEXT, voucher TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, claimed_at INTEGER,
    PRIMARY KEY (hongbao, user_id))`);
  const put =
    db.prepare(`INSERT OR REPLACE INTO runs (hongbao, user_id, name, state, round, wins, total, deal,
    reason, voucher, started_at, ended_at, claimed_at)
    VALUES ($hongbao, $user_id, $name, $state, $round, $wins, $total, $deal,
    $reason, $voucher, $started_at, $ended_at, $claimed_at)`);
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
    /** 网页报来领到了；改了回 true */
    markClaimed(hongbao: string, userId: string, at = Date.now()) {
      return claimed.run(at, hongbao, userId).changes > 0;
    },
    close() {
      db.close();
    },
  };
}
export type Db = ReturnType<typeof openDb>;
