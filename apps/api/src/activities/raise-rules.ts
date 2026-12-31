// 加注 (docs/raise-design.md): which 红包 take it and what a 红包's own row
// says of it, told without reading anything more. Nothing of service.ts
// here, which imports it.
import {
  type ActivityRaise,
  formatAmount,
  hasQueue,
  type LdcActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { RANDOM_VERSION } from "./random-proof";
import type { ActivityRow } from "./storage";

/**
 * The config's money when its kind takes 加注 (§0): a 🐟额红包's. 代码判定
 * besides needs its 判定器 to say so (judgeTakesRaises).
 */
export function raisableMoney(row: ActivityRow): LdcMoney | null {
  if (row.rewardType !== "ldc" || row.funding !== "balance") return null;
  return (JSON.parse(row.config) as LdcActivityInput).money;
}

/**
 * What a 代码判定红包's code says of 加注 (§10), by its own version: whether
 * it declares meta.raise, whether it is told of each (`told`: onHongbaoRaise,
 * judge/timers.ts raiseTimerStatement), and whether claims run (neither paused
 * nor stopped). `last_judged_at`: its last judgment's or 到点执行's, whichever
 * is later (docs/judge-wake-design.md §2.7): a 加注 comes after both.
 */
export const judgeRaiseStatement = (env: ApiBindings, activityId: string) =>
  env.DB.prepare(`SELECT c.protocol>=5 AND EXISTS(SELECT 1 FROM judge_versions v
      WHERE v.judge_id=c.judge_id AND v.n=c.judge_version AND v.fingerprint=c.fingerprint
        AND json_extract(v.declarations,'$.meta.raise')=1) AS declared,
    EXISTS(SELECT 1 FROM json_each(c.hooks,'$.names') WHERE value='onHongbaoRaise') AS told,
    c.paused_at IS NULL AND c.stopped_at IS NULL AS running,
    MAX(COALESCE((SELECT judged_at FROM code_judgments WHERE activity_id=c.activity_id
      ORDER BY sequence DESC LIMIT 1),0),
      COALESCE((SELECT ran_at FROM judge_wakes WHERE activity_id=c.activity_id AND ran_at IS NOT NULL
      ORDER BY n DESC LIMIT 1),0)) AS last_judged_at
    FROM activity_code c WHERE c.activity_id=?`).bind(activityId);

/** Whether its 判定器 says it takes 加注, paused or not. */
export async function judgeDeclaresRaises(
  env: ApiBindings,
  activityId: string,
) {
  const judge = await judgeRaiseStatement(env, activityId).first<{
    declared: number;
  }>();
  return judge?.declared === 1;
}

/** Whether a 代码判定红包's 判定器 takes 加注 now; any other kind does. */
export async function judgeTakesRaises(env: ApiBindings, row: ActivityRow) {
  if (row.participationMode !== "code") return true;
  const judge = await judgeRaiseStatement(env, row.id).first<{
    declared: number;
    running: number;
  }>();
  return judge?.declared === 1 && judge.running === 1;
}

/** Whether its shares came from a queue sealed as it opened. */
export function sealedQueue(row: ActivityRow, money: LdcMoney) {
  return row.randomVersion !== null && hasQueue(money, row.allocation);
}

/**
 * Random, and opened before 开奖证明 (2026-10-22): no sealed queue or v2 draw
 * to add to (§0).
 */
export function unsealedRandom(row: ActivityRow, money: LdcMoney) {
  return (
    (money.mode === "timed_draw" || hasQueue(money, row.allocation)) &&
    row.randomVersion !== RANDOM_VERSION
  );
}

/** Of a kind that takes 加注 while it runs, over or not. */
export function raisable(row: ActivityRow) {
  const money = raisableMoney(row);
  return money !== null && !unsealedRandom(row, money);
}

/**
 * Running, something left to give, and of a kind that takes 加注 (§2). Its
 * row alone: for 代码判定, judgeTakesRaises says the rest.
 */
export function takesRaises(row: ActivityRow, now = Date.now()) {
  const money = raisableMoney(row);
  return (
    money !== null &&
    !unsealedRandom(row, money) &&
    row.openedAt !== null &&
    row.endedAt === null &&
    row.archivedAt === null &&
    row.deadline !== null &&
    row.deadline > now &&
    (money.mode === "timed_draw"
      ? row.drawState === "waiting"
      : row.claimedCount < row.totalCount)
  );
}

/** 模糊 hides what each 加注 was from everyone but its sender (§2). */
export function hidesRaises(row: ActivityRow) {
  return (
    (JSON.parse(row.config) as LdcActivityInput).quantityVisibility === "fuzzy"
  );
}

/**
 * The 加注 on its public read: the same for whoever looks, so the live push
 * carries it. `switchedOn`: the site's two switches, and for 代码判定 its
 * 判定器's own say (judgeTakesRaises); `faces`, the 加注名单入口's
 * (raiseFaces). Nothing while it can have none and has none.
 */
export function activityRaise(
  row: ActivityRow,
  switchedOn: boolean,
  faces: ActivityRaise["faces"] = [],
): ActivityRaise | undefined {
  const on = switchedOn && takesRaises(row);
  if (!on && row.raiseCount === 0) return undefined;
  return {
    on,
    everyone: row.allowRaise,
    count: row.raiseCount,
    people: row.raisePeople,
    ...(faces.length > 0 ? { faces } : {}),
    ...(hidesRaises(row)
      ? {}
      : { amount: formatAmount(row.raisedMinor), shares: row.raisedShares }),
  };
}
