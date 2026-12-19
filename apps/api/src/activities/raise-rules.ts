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
import { RANDOM_VERSION } from "./random-proof";
import type { ActivityRow } from "./storage";

/** The config's money when its kind takes 加注 (§0): a 🐟额红包, not 代码判定. */
export function raisableMoney(
  row: ActivityRow,
): Exclude<LdcMoney, { mode: "code" }> | null {
  if (row.rewardType !== "ldc" || row.funding !== "balance") return null;
  const { money } = JSON.parse(row.config) as LdcActivityInput;
  return money.mode === "code" ? null : money;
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

/** Running, something left to give, and of a kind that takes 加注 (§2). */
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
 * carries it. `switchedOn`: the site's two switches. Nothing while it can
 * have none and has none.
 */
export function activityRaise(
  row: ActivityRow,
  switchedOn: boolean,
): ActivityRaise | undefined {
  const on = switchedOn && takesRaises(row);
  if (!on && row.raiseCount === 0) return undefined;
  return {
    on,
    everyone: row.allowRaise,
    count: row.raiseCount,
    people: row.raisePeople,
    ...(hidesRaises(row)
      ? {}
      : { amount: formatAmount(row.raisedMinor), shares: row.raisedShares }),
  };
}
