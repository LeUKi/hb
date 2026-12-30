// A 三方积分红包's money (docs/third-party-points-design.md §5 §8): chosen
// while the site switch is on and its system online, every amount a whole
// number of the system's 最小单位; at opening, the sender's key saved and
// 额度 enough for this 红包 and what the sender's others, open or ended, may
// still pay.
import {
  type AmountUnit,
  formatAmountWithUnit,
  type LdcActivityInput,
  ldcTotalMinor,
  moneyStepIssue,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import {
  availableNow,
  type Committed,
  committedElsewhere,
  readKey,
} from "./keys";
import {
  type PointsSystemRow,
  readPointsSettings,
  readSystem,
} from "./systems";

export function unitOfSystem(system: PointsSystemRow): AmountUnit {
  return { unit: system.unit, step: system.step };
}

function refuse(code: string, message: string): never {
  throw new ActivityError(409, code, message);
}

/**
 * Saving one as a draft: the step, always. Chosen now (a new 红包, or a
 * draft switched to it or to another system) it must also be on offer: the
 * switch on, the system online. One's key, and a system paused or a switch
 * turned off since it was chosen, block opening (pointsBlockedReason), not
 * the draft: 存草稿从来不因为从哪发拦下 (docs/redesign/07-pages.md 发多少;
 * sweep 2026-11-21).
 */
export async function requirePointsFunding(
  env: ApiBindings,
  input: LdcActivityInput,
  chosen: boolean,
) {
  if (chosen && !(await readPointsSettings(env)).enabled)
    refuse("POINTS_DISABLED", "三方积分红包还没开放");
  const system = input.pointsSystemId
    ? await readSystem(env, input.pointsSystemId)
    : null;
  if (!system || (chosen && system.status !== "online"))
    refuse("POINTS_NOT_ONLINE", "这个积分现在没有上线");
  const issue = moneyStepIssue(input.money, unitOfSystem(system));
  if (issue) throw new ActivityError(400, "INVALID_ACTIVITY", issue);
  return system;
}

/** The step a 红包's amounts are split by: its system's, or 1 (LDC, 🐟). */
export async function stepOf(
  env: ApiBindings,
  activity: { funding: string; pointsSystemId: string | null },
) {
  if (activity.funding !== "points" || !activity.pointsSystemId) return 1;
  const system = await readSystem(env, activity.pointsSystemId);
  return system?.step ?? 1;
}

/**
 * At opening (and at a 定时开放's time): 额度 at least this 红包's pool plus
 * what the sender's others of the system may still pay, those that have
 * ended too. Returns the reason it cannot, in words, or null; `passing` when
 * it may pass by itself, so a 定时开放 asks again: the system did not answer,
 * or only what is not known yet makes it short (`unsure`: committedElsewhere's,
 * or a payout done while 额度 was asked).
 */
export async function pointsOpeningProblem(
  env: ApiBindings,
  activity: {
    id: string;
    authorId: string;
    pointsSystemId: string | null;
    config: string;
  },
  options: { pool?: number } = {},
): Promise<{ message: string; passing?: true; unsure?: true } | null> {
  const settings = await readPointsSettings(env);
  if (!settings.enabled) return { message: "三方积分红包还没开放" };
  const system = activity.pointsSystemId
    ? await readSystem(env, activity.pointsSystemId)
    : null;
  if (system?.status !== "online") return { message: "这个积分现在没有上线" };
  const pool =
    options.pool ??
    ldcTotalMinor(JSON.parse(activity.config) as LdcActivityInput);
  // What the others need, then 额度: a payout done between the two counts
  // twice, never not at all. Read when the call has its place: what is paid
  // while it waits for one is not between them.
  let elsewhere: Committed = { total: 0, unsure: 0 };
  const balance = await availableNow(env, activity.authorId, system, {
    placed: async () => {
      elsewhere = await committedElsewhere(
        env,
        activity.authorId,
        system.id,
        activity.id,
      );
    },
  });
  const unit = unitOfSystem(system);
  if (balance.kind === "no_key")
    return { message: `还没填你在 ${system.host} 的密钥` };
  if (balance.kind === "key_invalid")
    return { message: `${system.host} 说你的密钥无效，请换一把` };
  if (balance.kind === "unreachable")
    return {
      message: `暂时连不上 ${system.host}，查不到余额`,
      passing: true,
    };
  if (balance.available >= pool + elsewhere.total) return null;
  const short = `余额不够：可用 ${formatAmountWithUnit(balance.available, unit)}，这个红包要 ${formatAmountWithUnit(pool, unit)}`;
  if (elsewhere.total === 0) return { message: short };
  const message = `${short}，你其他红包还要发 ${formatAmountWithUnit(elsewhere.total, unit)}`;
  // Read again, without what was paid while 额度 was asked. Enough by this
  // one is no yes, only worth asking again: one sent after 额度 was read and
  // done by now is in neither.
  const now = await committedElsewhere(
    env,
    activity.authorId,
    system.id,
    activity.id,
  );
  return balance.available >= pool + now.total - now.unsure
    ? { message, passing: true, unsure: true }
    : { message };
}

/**
 * How many 红包 of a system a sender has opened, over and deleted ones too:
 * it only grows, so the same number means none opened in between.
 */
const OPENED_SO_FAR = `(SELECT COUNT(*) FROM activities INDEXED BY activities_author_created_idx
  WHERE author_id=? AND points_system_id=? AND opened_at IS NOT NULL)`;

type PointsSender = { authorId: string; pointsSystemId: string | null };

/** Read before pointsOpeningProblem, for the opening's own write to keep to. */
export async function openedSoFar(env: ApiBindings, sender: PointsSender) {
  const opened = await env.DB.prepare(`SELECT ${OPENED_SO_FAR} AS opened`)
    .bind(sender.authorId, sender.pointsSystemId)
    .first<number>("opened");
  return Number(opened);
}

/**
 * In the opening's batch, before it: fails the batch when another of the
 * sender's opened since `opened` was read, so was not in what 额度 was asked
 * to cover. Two at one moment (定时开放 of the same minute) each saw only
 * itself, both opened on one 额度, and the claims past it were never paid.
 */
export function noneOpenedSince(
  env: ApiBindings,
  sender: PointsSender,
  opened: number,
) {
  return env.DB.prepare(
    `SELECT json(CASE WHEN ${OPENED_SO_FAR}=? THEN '{}' ELSE '' END) AS points_opened_guard`,
  ).bind(sender.authorId, sender.pointsSystemId, opened);
}

/** What blocks opening that needs no call (the management view, §5). */
export async function pointsBlockedReason(
  env: ApiBindings,
  activity: { authorId: string; pointsSystemId: string | null },
) {
  const settings = await readPointsSettings(env);
  if (!settings.enabled) return "POINTS_HONGBAO_PAUSED" as const;
  const system = activity.pointsSystemId
    ? await readSystem(env, activity.pointsSystemId)
    : null;
  if (system?.status !== "online") return "POINTS_NOT_ONLINE" as const;
  if (!(await readKey(env, system.id, activity.authorId)))
    return "POINTS_KEY_NEEDED" as const;
  return undefined;
}

/**
 * Before a 限时开奖's draw (§5): the prizes it would pay against 额度 now,
 * with what the sender's others have still to pay. Only a sure no stops it
 * (额度不够, a bad or missing key); an issuer that does not answer does not
 * cost the registrants their draw, nor does what may have left 额度 already,
 * a payout waiting for its 重新发送, another draw closed and not made yet, or
 * what nobody claimed of one just past its deadline (committedElsewhere's
 * unsure). `not_asked`: no place came for the call, so ask again.
 */
export async function pointsDrawStop(
  env: ApiBindings,
  activity: { id: string; authorId: string; pointsSystemId: string | null },
  prizes: number,
) {
  const system = activity.pointsSystemId
    ? await readSystem(env, activity.pointsSystemId)
    : null;
  if (!system || system.status === "retired") return "retired" as const;
  if (prizes <= 0) return null;
  // 额度, then what the others need: one paid between the two is in neither.
  const balance = await availableNow(env, activity.authorId, system);
  if (balance.kind === "no_key") return "key_removed" as const;
  if (balance.kind === "key_invalid") return "key_invalid" as const;
  if (balance.kind !== "ok")
    return balance.asked === false ? ("not_asked" as const) : null;
  const elsewhere = await committedElsewhere(
    env,
    activity.authorId,
    system.id,
    activity.id,
  );
  if (balance.available < prizes + elsewhere.total - elsewhere.unsure)
    return "insufficient" as const;
  return null;
}

/** The snapshot a 三方积分红包 keeps of its system (contracts points.ts). */
export function snapshotOf(system: PointsSystemRow) {
  return {
    id: system.id,
    name: system.name,
    unit: system.unit,
    step: system.step,
    host: system.host,
  };
}

/** A 红包's views: its 三方积分 as kept, and why it stopped by itself. */
export function activityPointsOf(row: {
  funding: string;
  config: string;
  pointsStopReason: string | null;
}) {
  if (row.funding !== "points") return {};
  const points = (JSON.parse(row.config) as { points?: unknown }).points as
    | ReturnType<typeof snapshotOf>
    | undefined;
  if (!points) return { funding: "points" as const };
  return {
    funding: "points" as const,
    points: {
      ...points,
      ...(row.pointsStopReason ? { stop: row.pointsStopReason } : {}),
    },
  };
}
