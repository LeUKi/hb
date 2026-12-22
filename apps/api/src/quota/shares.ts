// 发放份数额度 (docs/send-quota-design.md §2, §7): what a classic 红包 takes
// of its opener's week and 额度包 as it opens or is timed to, and what goes
// back when a timing is taken back or 份 are left at its end. Every write
// here joins the batch of the 红包 write it belongs to; the triggers of
// migration 0086 hold what is left.
import {
  chargedShares,
  DEADLINE_MAX_MS,
  SHARE_BASE_MS,
  startOfBeijingWeek,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import type { ApiBindings } from "../env";
import {
  SELECT_SHARE_QUOTA_SETTINGS,
  type ShareQuotaSettingsRow,
  shareQuotaSettingsOf,
} from "./settings";

/** Of what a use took, the free ones of its week it still holds. */
export const WEEKLY_HELD = "units-MAX(pack_units,returned_units)";

/** The use a timed draft (?3) holds: opening or timing it again replaces it. */
const HELD_USE =
  "SELECT h.id FROM share_quota_uses h WHERE h.activity_id=?3 AND h.raise_id IS NULL AND h.released_at IS NULL";

/**
 * What someone has of their week and 额度包 for a 红包 opening at `at`, not
 * counting what this very one holds already; null: no limit for them.
 */
async function readRoom(
  env: ApiBindings,
  userId: string,
  at: number,
  activityId: string,
) {
  const weekAt = startOfBeijingWeek(at);
  const [settings, person, packs] = await env.DB.batch<Record<string, unknown>>(
    [
      env.DB.prepare(SELECT_SHARE_QUOTA_SETTINGS),
      env.DB.prepare(`SELECT EXISTS(SELECT 1 FROM balance_members WHERE user_id=?1) AS member,
        EXISTS(SELECT 1 FROM merchants WHERE kind='platform' AND usage_status='current' AND author_id=?1) AS owner,
        COALESCE((SELECT SUM(${WEEKLY_HELD}) FROM share_quota_uses WHERE user_id=?1 AND week_at=?2
          AND id NOT IN (${HELD_USE})),0) AS used`).bind(
        userId,
        weekAt,
        activityId,
      ),
      env.DB.prepare(`SELECT p.id,p.shares-COALESCE((SELECT SUM(x.units-x.returned) FROM share_quota_pack_uses x WHERE x.pack_id=p.id
          AND x.use_id NOT IN (${HELD_USE})),0) AS left_
        FROM share_quota_packs p WHERE p.user_id=?1 AND p.expires_at>?2 ORDER BY p.expires_at,p.id`).bind(
        userId,
        at,
        activityId,
      ),
    ],
  );
  const read = shareQuotaSettingsOf(
    settings?.results[0] as ShareQuotaSettingsRow | undefined,
  );
  const who = person?.results[0];
  // The 站长 has no limit (§1).
  if (!read.enabled || who?.owner === 1) return null;
  const weekly = Math.max(
    0,
    (who?.member === 1 ? read.weeklySharesPlus : read.weeklyShares) -
      Number(who?.used ?? 0),
  );
  const left = (packs?.results ?? [])
    .map((pack) => ({ id: String(pack.id), left: Number(pack.left_) }))
    .filter((pack) => pack.left > 0);
  return {
    weekAt,
    weekly,
    packs: left,
    total: left.reduce((sum, pack) => sum + pack.left, weekly),
  };
}

type Room = NonNullable<Awaited<ReturnType<typeof readRoom>>>;

/** 本周, or the week of a later Monday by its date. */
export function weekName(weekAt: number, now = Date.now()) {
  if (weekAt === startOfBeijingWeek(now)) return "本周";
  const monday = new Date(weekAt + 8 * 3_600_000);
  return `${monday.getUTCMonth() + 1} 月 ${monday.getUTCDate()} 日那周`;
}

const count = (value: number) => value.toLocaleString("en-US");

/** 本周还能发 400 份, to be followed by what it is not enough for. */
const roomText = (room: Room) =>
  `${weekName(room.weekAt)}还能发 ${count(room.total)} 份`;

export type ShareTake = {
  userId: string;
  activityId: string;
  raiseId?: string;
  /** Its 份 and where the first of them stands in the 红包. */
  shares: number;
  firstPosition: number;
  /** When it opens and how long it stays open then. */
  opensAt: number;
  openMs: number;
};

/** What a take needs, and whether there is room; null: nothing to count. */
export async function checkTake(env: ApiBindings, take: ShareTake) {
  const room = await readRoom(
    env,
    take.userId,
    take.opensAt,
    take.raiseId ? "" : take.activityId,
  );
  if (!room) return null;
  const units = chargedShares(take.shares, take.openMs);
  return { room, units, enough: room.total >= units };
}

/**
 * Too few left for it: how many there are, in the week it is of. `kept`:
 * what became of it, 草稿已保存 or 没有扣款.
 */
export const tooFewShares = (
  take: ShareTake,
  { room, units }: { room: Room; units: number },
  kept: string,
) =>
  new ActivityError(
    409,
    "SHARE_QUOTA_INSUFFICIENT",
    take.raiseId
      ? `你${roomText(room)}，不够加 ${count(units)} 份。${kept}`
      : `${roomText(room)}，这个红包要 ${count(units)} 份，${kept}`,
  );

/** The writes of a take there is room for: the week's first, then 额度包. */
export function takeStatements(
  env: ApiBindings,
  take: ShareTake,
  room: Room,
  units: number,
  now: number,
) {
  const useId = crypto.randomUUID();
  const packUnits = Math.max(0, units - room.weekly);
  let needed = packUnits;
  const taken = room.packs.flatMap((pack) => {
    const from = Math.min(needed, pack.left);
    needed -= from;
    return from > 0 ? [{ id: pack.id, units: from }] : [];
  });
  return [
    env.DB.prepare(`INSERT INTO share_quota_uses
      (id,user_id,activity_id,raise_id,week_at,opens_at,first_position,shares,rate_ms,units,pack_units,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      useId,
      take.userId,
      take.activityId,
      take.raiseId ?? null,
      room.weekAt,
      take.opensAt,
      take.firstPosition,
      take.shares,
      Math.max(take.openMs, SHARE_BASE_MS),
      units,
      packUnits,
      now,
    ),
    ...taken.map((pack, seq) =>
      env.DB.prepare(
        "INSERT INTO share_quota_pack_uses (use_id,pack_id,seq,units) VALUES (?,?,?,?)",
      ).bind(useId, pack.id, seq, pack.units),
    ),
  ];
}

/** What this draft holds since it was timed (§2). */
function heldTake(env: ApiBindings, activityId: string) {
  return env.DB.prepare(
    "SELECT week_at AS weekAt,units FROM share_quota_uses WHERE activity_id=? AND raise_id IS NULL AND released_at IS NULL",
  )
    .bind(activityId)
    .first<{ weekAt: number; units: number }>();
}

/**
 * All a timing took, back. `drafted`: only once the draft is no longer
 * timed, for the write that clears its time to carry after it; otherwise it
 * goes before the take that replaces it.
 */
export function untakeStatement(
  env: ApiBindings,
  activityId: string,
  { drafted }: { drafted: boolean },
) {
  return env.DB.prepare(`UPDATE share_quota_uses SET returned_units=units,released_at=${databaseNow}
    WHERE activity_id=? AND raise_id IS NULL AND released_at IS NULL AND EXISTS(
      SELECT 1 FROM activities a WHERE a.id=share_quota_uses.activity_id AND a.opened_at IS NULL
        ${drafted ? "AND a.scheduled_open_at IS NULL" : ""})`).bind(activityId);
}

/**
 * The writes that make a draft hold what opening at `take.opensAt` takes:
 * none when it holds just that already (the same week and as many), what it
 * held given back first otherwise. Refused when the week has too few.
 */
export async function retakeStatements(
  env: ApiBindings,
  take: ShareTake,
  now: number,
) {
  const [held, checked] = await Promise.all([
    heldTake(env, take.activityId),
    checkTake(env, take),
  ]);
  if (
    held &&
    checked &&
    held.weekAt === checked.room.weekAt &&
    held.units === checked.units
  )
    return [];
  if (checked && !checked.enough)
    throw tooFewShares(take, checked, "草稿已保存。");
  return [
    ...(held
      ? [untakeStatement(env, take.activityId, { drafted: false })]
      : []),
    ...(checked
      ? takeStatements(env, take, checked.room, checked.units, now)
      : []),
  ];
}

/** The triggers of 0086 found too few as it was written: another took them. */
export const outOfShares = (error: unknown) =>
  String(error).includes("SHARE_QUOTA_INSUFFICIENT");

/**
 * What to say then: too few, or that trying again will do, when the week's
 * went to another at the same moment and the 额度包 still cover this one.
 */
export async function outOfSharesError(
  env: ApiBindings,
  take: ShareTake,
  kept: string,
) {
  const again = await checkTake(env, take);
  return again && !again.enough
    ? tooFewShares(take, again, kept)
    : new ActivityError(
        409,
        "SHARE_QUOTA_CHANGED",
        `能发的份数刚刚变了，请再试一次。${kept}`,
      );
}

/**
 * The end (§2, §7): the 份 nobody took go back at the rate they were taken,
 * to the week and the 额度包 they came from; a week past or an 额度包 expired
 * by now is no use to anyone, as meant. Only once it has ended with a draw's
 * prizes out; a no-op otherwise and when done before, as the 🐟's refund is
 * (balance/hongbao.ts refundStatement).
 */
export function returnStatement(env: ApiBindings, activityId: string) {
  return env.DB.prepare(returned("activity_id=?")).bind(activityId);
}

/**
 * The same for every 三方积分红包 its system or its key has just ended, at
 * `endedAt`: nothing looks at those again before they are archived.
 */
export function returnPointsEndedStatement(
  env: ApiBindings,
  systemId: string,
  endedAt: number,
) {
  return env.DB.prepare(
    returned(
      // opened_at: its index is of the opened ones (activities_points_opened_idx).
      "activity_id IN (SELECT id FROM activities WHERE points_system_id=? AND opened_at IS NOT NULL AND ended_at=?)",
    ),
  ).bind(systemId, endedAt);
}

const returned = (
  which: string,
) => `UPDATE share_quota_uses SET released_at=${databaseNow},
      returned_units=units-(MAX(0,MIN(shares,(SELECT claimed_count FROM activities a WHERE a.id=share_quota_uses.activity_id)-first_position))
        *rate_ms+${SHARE_BASE_MS - 1})/${SHARE_BASE_MS}
    WHERE ${which} AND released_at IS NULL AND EXISTS(
      SELECT 1 FROM activities a WHERE a.id=share_quota_uses.activity_id AND a.ended_at IS NOT NULL
        AND (a.draw_state IS NULL OR a.draw_state IN ('completed','empty')))`;

/** Past 90 days (§7), 代码判定 too. */
export const staysTooLong = (openMs: number) => openMs > DEADLINE_MAX_MS;
