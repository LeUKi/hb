// 🐟额红包 (docs/balance-design.md §14): opening locks the author's 🐟, each
// claim moves one share from that lock into its claimant's 可用, and the
// end gives back what is left. Every statement here joins the batch of the
// 红包 write it belongs to; the triggers of migration 0033 hold the rest.
import {
  formatFullAmount,
  type LdcActivityInput,
  type LdcOpeningBlockedReason,
  ldcTotalMinor,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import type { ApiBindings } from "../env";
import { readBalanceSettings } from "./settings";

/**
 * Its payment mode follows the environment's, as a merchant's would; only
 * locally simulated (Stage's simulated merchants leave 🐟额红包 as they were).
 */
export function balancePaymentMode(env: ApiBindings) {
  return env.APP_ENV === "local" ? ("simulation" as const) : ("real" as const);
}

/** What is 可用 in this person's 🐟额 now (0 without an account). */
export async function availableMinor(env: ApiBindings, userId: string) {
  const row = await env.DB.prepare(
    "SELECT available_minor FROM balance_accounts WHERE user_id=?",
  )
    .bind(userId)
    .first<{ available_minor: number }>();
  return row?.available_minor ?? 0;
}

/**
 * Making or switching a draft to 🐟额 needs the switch on. What is 可用 is
 * checked at opening, against the whole amount (balanceOpeningBlocked):
 * 存草稿从来不因为从哪发拦下, 可用不够 included (docs/redesign/07-pages.md
 * 发多少, which replaced the older rule that 🐟额 needs some 🐟 to be
 * chosen at all; sweep 2026-11-21).
 */
export async function requireBalanceFunding(env: ApiBindings) {
  if (!(await readBalanceSettings(env)).hongbaoEnabled)
    throw new ActivityError(
      409,
      "BALANCE_HONGBAO_PAUSED",
      "🐟额红包暂时关闭。",
    );
}

/** Why a 🐟额红包 cannot open now, beyond what every 红包 is checked for. */
export async function balanceOpeningBlocked(
  env: ApiBindings,
  authorId: string,
  config: Pick<LdcActivityInput, "money">,
  /** Timed to open, it holds its 🐟 already (scheduled-opening §3). */
  held = false,
): Promise<LdcOpeningBlockedReason | undefined> {
  const [settings, available] = await Promise.all([
    readBalanceSettings(env),
    availableMinor(env, authorId),
  ]);
  if (!settings.hongbaoEnabled) return "BALANCE_HONGBAO_PAUSED";
  if (!held && available < ldcTotalMinor(config as LdcActivityInput))
    return "BALANCE_INSUFFICIENT";
  return undefined;
}

/** In 🐟额's own unit, as the form's line has it (balance-design §14). */
export async function insufficientMessage(env: ApiBindings, authorId: string) {
  const available = Math.max(0, await availableMinor(env, authorId));
  return `🐟额可用只有 ${formatFullAmount(available)} 🐟，不够发这个红包。`;
}

/** Opening: the whole total leaves 可用 into the 红包's own lock. */
export function lockStatements(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  totalMinor: number,
  now: number,
) {
  const lockId = crypto.randomUUID();
  return [
    env.DB.prepare(`INSERT INTO balance_locks
      (id,user_id,purpose,activity_id,amount_minor,remaining_minor,status,created_at,updated_at)
      VALUES (?,?,'activity',?,?,?,'active',?,?)`).bind(
      lockId,
      authorId,
      activityId,
      totalMinor,
      totalMinor,
      now,
      now,
    ),
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,created_at)
      VALUES (?,?,'lock',?,?,?,?)`).bind(
      crypto.randomUUID(),
      authorId,
      -totalMinor,
      totalMinor,
      lockId,
      now,
    ),
  ];
}

/**
 * One claim: its share leaves the lock, then reaches the claimant. With no
 * open lock the deduct has no lock_id and the whole batch fails, so a claim
 * never stands without its 🐟.
 */
export function claimStatements(
  env: ApiBindings,
  activityId: string,
  claimId: string,
  claimantId: string,
  inventoryId: string,
) {
  return [
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at)
      VALUES (?,(SELECT author_id FROM activities WHERE id=?),'deduct',0,
        -(SELECT amount_minor FROM reward_inventory WHERE id=? AND activity_id=?),
        (SELECT id FROM balance_locks WHERE activity_id=? AND status='active'),?,${databaseNow})`).bind(
      crypto.randomUUID(),
      activityId,
      inventoryId,
      activityId,
      activityId,
      claimId,
    ),
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at)
      VALUES (?,?,'hongbao',(SELECT amount_minor FROM reward_inventory WHERE id=? AND activity_id=?),0,
        (SELECT lock_id FROM balance_entries WHERE claim_id=? AND kind='deduct'),?,${databaseNow})`).bind(
      crypto.randomUUID(),
      claimantId,
      inventoryId,
      activityId,
      claimId,
      claimId,
    ),
  ];
}

/**
 * A 加注 (docs/raise-design.md §4.3): its 🐟 leaves its maker's 可用, then is
 * added to what the 红包's own lock holds, its author's; a trigger makes the
 * lock larger. Too little 可用 fails the whole batch, as at opening.
 */
export function raiseStatements(
  env: ApiBindings,
  raise: {
    id: string;
    activityId: string;
    userId: string;
    amountMinor: number;
    createdAt: number;
  },
  authorId: string,
) {
  const entry = (
    kind: "raise" | "raise_lock",
    userId: string,
    availableMinor: number,
    lockedMinor: number,
  ) =>
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,raise_id,created_at)
      VALUES (?,?,?,?,?,(SELECT id FROM balance_locks WHERE activity_id=? AND status='active'),?,?)`).bind(
      crypto.randomUUID(),
      userId,
      kind,
      availableMinor,
      lockedMinor,
      raise.activityId,
      raise.id,
      raise.createdAt,
    );
  return [
    entry("raise", raise.userId, -raise.amountMinor, 0),
    entry("raise_lock", authorId, 0, raise.amountMinor),
  ];
}

/**
 * A drawing's winners, as claimStatements for each, from the published
 * payload ({claimId, userId, amountMinor, deductId, creditId}).
 */
export function drawStatements(
  env: ApiBindings,
  activityId: string,
  payload: string,
) {
  return [
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at)
      SELECT json_extract(w.value,'$.deductId'),l.user_id,'deduct',0,-json_extract(w.value,'$.amountMinor'),
        l.id,json_extract(w.value,'$.claimId'),${databaseNow}
      FROM json_each(?) w JOIN balance_locks l ON l.activity_id=? AND l.status='active'`).bind(
      payload,
      activityId,
    ),
    env.DB.prepare(`INSERT INTO balance_entries
      (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at)
      SELECT json_extract(w.value,'$.creditId'),json_extract(w.value,'$.userId'),'hongbao',
        json_extract(w.value,'$.amountMinor'),0,
        (SELECT lock_id FROM balance_entries WHERE claim_id=json_extract(w.value,'$.claimId') AND kind='deduct'),
        json_extract(w.value,'$.claimId'),${databaseNow}
      FROM json_each(?) w`).bind(payload),
  ];
}

/**
 * 定时开放 taken back, or failed (scheduled-opening §1, §5): the 🐟 it
 * locked when timed goes back to 可用. Only once the draft is no longer
 * timed: the write that clears its time carries this after it.
 */
export function releaseStatement(env: ApiBindings, activityId: string) {
  return env.DB.prepare(`INSERT INTO balance_entries
    (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,created_at)
    SELECT ?,l.user_id,'unlock',l.remaining_minor,-l.remaining_minor,l.id,${databaseNow}
    FROM balance_locks l JOIN activities a ON a.id=l.activity_id
    WHERE l.activity_id=? AND l.purpose='activity' AND l.status='active' AND l.remaining_minor>0
      AND a.opened_at IS NULL AND a.scheduled_open_at IS NULL`).bind(
    crypto.randomUUID(),
    activityId,
  );
}

/**
 * The end: what nobody took goes back to 可用 (红包结束退回). Only once the
 * 红包 has ended, a draw's prizes being out, a protocol 5 红包's people all
 * settled (docs/multi-prize-design.md §2); a no-op otherwise, and when
 * done before, so any write that may end a 红包 can carry it.
 */
export function refundStatement(env: ApiBindings, activityId: string) {
  return env.DB.prepare(`INSERT INTO balance_entries
    (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,created_at)
    SELECT ?,l.user_id,'unlock',l.remaining_minor,-l.remaining_minor,l.id,${databaseNow}
    FROM balance_locks l JOIN activities a ON a.id=l.activity_id
    WHERE l.activity_id=? AND l.purpose='activity' AND l.status='active' AND l.remaining_minor>0
      AND a.ended_at IS NOT NULL AND (a.draw_state IS NULL OR a.draw_state IN ('completed','empty'))
      AND NOT EXISTS(SELECT 1 FROM activity_code c WHERE c.activity_id = a.id AND c.protocol >= 5 AND c.settled_at IS NULL)`).bind(
    crypto.randomUUID(),
    activityId,
  );
}
