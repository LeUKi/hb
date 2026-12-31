// Where 私信通知 come from (docs/notification-design.md §3): each function
// reads what its notice needs and hands it to the outbox. They never throw;
// the places that call them go on as before.

import {
  type AmountUnit,
  blockedHas,
  type ClaimBlocked,
  FISH_UNIT,
  formatAmountWithUnit,
  LDC_UNIT,
  PAYOUT_FUNDS_WAIT_MS,
  readClaimScope,
  type StoredClaimScope,
  scopeAllows,
} from "@hb/contracts";
import type { ScopeViewer } from "../activities/claim-scope";
import type { ApiBindings } from "../env";
import { pausedByWakeSql } from "../judge/pause";
import { heldByKeySql } from "../payments/credentials";
import {
  CLAIM_REFUSALS_SQL,
  currentPaymentSql,
  originalPaymentSql,
} from "../payments/current";
import { readMiniSettings, releaseDraw, spendSquare } from "./mini";
import { notify } from "./outbox";
import * as notice from "./templates";

type ActivityLike = {
  id: string;
  title: string;
  authorId: string;
  funding: string;
  config: string;
};

async function quietly(name: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    console.error("notice.event_failed", { name, error: String(error) });
  }
}

/** LDC, 🐟, or the 三方积分 the 红包 was sent in. */
function unitOfActivity(activity: ActivityLike): AmountUnit {
  if (activity.funding === "balance") return FISH_UNIT;
  if (activity.funding === "points") {
    try {
      const points = (
        JSON.parse(activity.config) as {
          points?: { unit?: string; step?: number };
        }
      ).points;
      if (points?.unit && points.step)
        return { unit: points.unit, step: points.step };
    } catch {}
  }
  return LDC_UNIT;
}

function pointsNameOf(activity: ActivityLike) {
  try {
    return (
      (JSON.parse(activity.config) as { points?: { name?: string } }).points
        ?.name ?? "三方积分"
    );
  } catch {
    return "三方积分";
  }
}

const fundingOf = (activity: ActivityLike) =>
  activity.funding === "balance"
    ? "balance"
    : activity.funding === "points"
      ? "points"
      : "merchant";

/** 限时开奖中了: every winner but the sender (自领 is not paid). */
export function noticeDrawWon(
  env: ApiBindings,
  activity: ActivityLike,
  winners: { userId: string; amountMinor: number }[],
) {
  return quietly("draw_won", async () => {
    const unit = unitOfActivity(activity);
    await notify(
      env,
      winners
        .filter((winner) => winner.userId !== activity.authorId)
        .map((winner) => ({
          userId: winner.userId,
          kind: "draw_won" as const,
          key: `draw_won:${activity.id}:${winner.userId}`,
          ...notice.drawWon(env, {
            activityId: activity.id,
            title: activity.title,
            amount: formatAmountWithUnit(winner.amountMinor, unit),
            funding: fundingOf(activity),
          }),
        })),
    );
    await releaseDraw(env, activity.id);
  });
}

/**
 * 奖励发放暂停 for the day's limit: a claim's payment on the sender's own
 * 商户 stopped by it. Once a 红包. Want of funds is told once a wait, by
 * the payments job (noticePayoutWaiting).
 */
export function noticePayoutStuck(env: ApiBindings, taskId: string) {
  return quietly("payout_stuck", async () => {
    const row = await env.DB.prepare(
      `SELECT a.id AS activity_id, a.title, a.author_id,
        (SELECT COUNT(*) FROM payment_tasks q JOIN claims d ON d.id=q.claim_id
          WHERE d.activity_id=a.id AND q.source='claim' AND q.status IN ('pending','sending','reconciling','waiting') AND q.set_aside_at IS NULL) AS waiting
       FROM payment_tasks p JOIN claims c ON c.id=p.claim_id
       JOIN activities a ON a.id=c.activity_id
       JOIN merchants m ON m.id=p.merchant_id
       WHERE p.id=? AND p.source='claim' AND p.status='waiting' AND p.reason='quota'
         AND m.kind='author' AND m.author_id=a.author_id`,
    )
      .bind(taskId)
      .first<{
        activity_id: string;
        title: string;
        author_id: string;
        waiting: number;
      }>();
    if (!row) return;
    await notify(env, {
      userId: row.author_id,
      kind: "payout_stuck",
      key: `payout_stuck:${row.activity_id}`,
      ...notice.payoutStuck(env, {
        activityId: row.activity_id,
        title: row.title,
        waiting: Math.max(1, row.waiting),
      }),
    });
  });
}

/**
 * 奖励发放暂停 for want of funds (docs/payout-stop-design.md §4): once a
 * wait, to the merchant's owner, with what waits and until when.
 */
export function noticePayoutWaiting(
  env: ApiBindings,
  merchantId: string,
  since: number,
) {
  return quietly("payout_waiting", async () => {
    const row = await env.DB.prepare(
      `SELECT m.author_id, COUNT(t.id) AS payments, COALESCE(SUM(t.amount_minor),0) AS minor
        FROM merchants m JOIN payment_tasks t ON t.merchant_id=m.id
        WHERE m.id=? AND m.kind='author' AND t.source='claim'
          AND t.status IN ('pending','sending','reconciling','waiting')
          AND t.set_aside_at IS NULL
        GROUP BY m.author_id`,
    )
      .bind(merchantId)
      .first<{ author_id: string; payments: number; minor: number }>();
    if (!row || row.payments === 0) return;
    await notify(env, {
      userId: row.author_id,
      kind: "payout_stuck",
      key: `payout_waiting:${merchantId}:${since}`,
      ...notice.payoutWaiting(env, {
        payments: row.payments,
        amount: formatAmountWithUnit(row.minor, LDC_UNIT),
        stopAt: since + PAYOUT_FUNDS_WAIT_MS,
      }),
    });
  });
}

/**
 * 商户密钥失效: this merchant's key was refused and claims wait on it. Its
 * owner hears, once while `key` stands (payments/refused-keys.ts).
 */
export function noticePayoutKey(
  env: ApiBindings,
  merchantId: string,
  key: string,
) {
  return quietly("payout_key", async () => {
    const rows = await env.DB.prepare(
      `SELECT m.author_id AS authorId, m.label, a.title, COUNT(*) AS payments, SUM(t.amount_minor) AS minor
        FROM merchants m
        JOIN payment_tasks t INDEXED BY payment_tasks_merchant_active_order_idx ON t.merchant_id=m.id
        JOIN claims c ON c.id=t.claim_id JOIN activities a ON a.id=c.activity_id
        WHERE m.id=? AND m.kind='author'
          AND t.status IN ('pending','waiting','reconciling','sending') AND ${heldByKeySql("t")}
        GROUP BY a.id ORDER BY payments DESC, MIN(t.created_at), a.id`,
    )
      .bind(merchantId)
      .all<{
        authorId: string;
        label: string;
        title: string;
        payments: number;
        minor: number;
      }>();
    const list = rows.results;
    const first = list[0];
    if (!first) return;
    await notify(env, {
      userId: first.authorId,
      kind: "payout_key",
      key,
      ...notice.payoutKey(env, {
        merchantId,
        label: first.label,
        titles: list.map((row) => row.title),
        payments: list.reduce((sum, row) => sum + row.payments, 0),
        amount: formatAmountWithUnit(
          list.reduce((sum, row) => sum + row.minor, 0),
          LDC_UNIT,
        ),
      }),
    });
  });
}

/**
 * 奖励发放已终止 (payout-stop §4, §6 point 2): the sender once, over every
 * 红包 it touched; each claimant once a 红包, with what they were to get.
 */
export function noticePayoutStopped(
  env: ApiBindings,
  merchantId: string,
  since: number,
  taskIds: string[],
) {
  return quietly("payout_stopped", async () => {
    if (!taskIds.length) return;
    const rows = await env.DB.prepare(
      `SELECT a.id AS activityId, a.title, a.author_id AS authorId, c.user_id AS userId,
          SUM(t.amount_minor) AS minor, COUNT(*) AS payments
        FROM payment_tasks t JOIN claims c ON c.id=t.claim_id
        JOIN activities a ON a.id=c.activity_id
        WHERE t.id IN (SELECT value FROM json_each(?)) AND t.status='failed' AND ${currentPaymentSql("t")}
        GROUP BY a.id, c.user_id`,
    )
      .bind(JSON.stringify(taskIds))
      .all<{
        activityId: string;
        title: string;
        authorId: string;
        userId: string;
        minor: number;
        payments: number;
      }>();
    const list = rows.results;
    const first = list[0];
    if (!first) return;
    const byActivity = new Map<string, { title: string; payments: number }>();
    for (const row of list) {
      const seen = byActivity.get(row.activityId);
      byActivity.set(row.activityId, {
        title: row.title,
        payments: (seen?.payments ?? 0) + row.payments,
      });
    }
    const most = [...byActivity.values()].sort(
      (a, b) => b.payments - a.payments,
    )[0];
    await notify(env, [
      {
        userId: first.authorId,
        kind: "payout_stopped",
        key: `payout_stopped:${merchantId}:${since}`,
        ...notice.payoutStopped(env, {
          firstTitle: most?.title ?? first.title,
          activities: byActivity.size,
          payments: list.reduce((sum, row) => sum + row.payments, 0),
          amount: formatAmountWithUnit(
            list.reduce((sum, row) => sum + row.minor, 0),
            LDC_UNIT,
          ),
        }),
      },
      ...list
        .filter((row) => row.userId !== row.authorId)
        .map((row) => ({
          userId: row.userId,
          kind: "payout_failed" as const,
          key: `payout_failed:${row.activityId}:${row.userId}`,
          ...notice.payoutFailed(env, {
            activityId: row.activityId,
            title: row.title,
            amount: formatAmountWithUnit(row.minor, LDC_UNIT),
          }),
        })),
    ]);
  });
}

/** 转入🐟额 refused by Credit, its payment ended failed: the claimant hears. */
export function noticeConversionRefused(env: ApiBindings, taskId: string) {
  return quietly("claim_conversion_refused", async () => {
    const row = await env.DB.prepare(
      `SELECT v.activity_id AS activityId, v.user_id AS userId, a.title, v.amount_minor AS minor
        FROM payment_tasks t JOIN claim_conversions v ON v.id=t.conversion_id
        JOIN activities a ON a.id=v.activity_id
        WHERE t.id=? AND t.status='failed'`,
    )
      .bind(taskId)
      .first<{
        activityId: string;
        userId: string;
        title: string;
        minor: number;
      }>();
    if (!row) return;
    await notify(env, {
      userId: row.userId,
      kind: "payout_failed",
      key: `payout_failed:${row.activityId}:${row.userId}`,
      ...notice.payoutFailed(env, {
        activityId: row.activityId,
        title: row.title,
        amount: formatAmountWithUnit(row.minor, LDC_UNIT),
        reason: "convert",
      }),
    });
  });
}

/**
 * How long after Credit refused it a payment's end is still written about.
 * Those refused before 2026-12-27 waited in 发放异常 for weeks and all end
 * in the first runs after it: nobody is written to of them so late.
 */
export const REFUSAL_NEWS_MS = 7 * 86_400_000;

/**
 * Payments to their claimants that Credit refused for good, ended failed:
 * each claimant hears why, as of any other end. Their senders do not, as of
 * one with no Credit account: 付款记录 has it, and nothing is theirs to do.
 */
export function noticePaymentsRefused(
  env: ApiBindings,
  taskIds: string[],
  now = Date.now(),
) {
  return quietly("payout_refused", async () => {
    const rows = await env.DB.prepare(
      `SELECT c.activity_id AS activityId, c.user_id AS userId, a.title, t.amount_minor AS minor,
          t.send_block_reason AS reason
        FROM payment_tasks t JOIN claims c ON c.id=t.claim_id
        JOIN activities a ON a.id=c.activity_id
        WHERE t.id IN (SELECT value FROM json_each(?)) AND t.status='failed'
          AND t.send_block_reason IN (${CLAIM_REFUSALS_SQL})
          AND ${originalPaymentSql("t")} AND ${currentPaymentSql("t")}
          AND (SELECT MAX(p.finished_at) FROM payment_attempts p WHERE p.task_id=t.id AND p.operation='send')>=?`,
    )
      .bind(JSON.stringify(taskIds), now - REFUSAL_NEWS_MS)
      .all<{
        activityId: string;
        userId: string;
        title: string;
        minor: number;
        reason: "self_payment" | "validation";
      }>();
    if (!rows.results.length) return;
    await notify(
      env,
      rows.results.map((row) => ({
        userId: row.userId,
        kind: "payout_failed" as const,
        key: `payout_failed:${row.activityId}:${row.userId}`,
        ...notice.payoutFailed(env, {
          activityId: row.activityId,
          title: row.title,
          amount: formatAmountWithUnit(row.minor, LDC_UNIT),
          reason: row.reason,
        }),
      })),
    );
  });
}

/** 定时开放没开成, with the 红包 page's reason. */
export function noticeScheduleFailed(
  env: ApiBindings,
  activity: ActivityLike & { scheduledOpenAt: number | null },
  reason: string,
) {
  return quietly("schedule_failed", () =>
    notify(env, {
      userId: activity.authorId,
      kind: "schedule_failed",
      key: `schedule_failed:${activity.id}:${activity.scheduledOpenAt ?? 0}`,
      ...notice.scheduleFailed(env, {
        activityId: activity.id,
        title: activity.title,
        reason,
      }),
    }),
  );
}

/**
 * 等的红包开放了: everyone who asked, once; then they are let go. With 微通知
 * or this kind off, only what may go by mail does.
 */
export function noticeOpened(env: ApiBindings, activityId: string) {
  return quietly("opening_watch", async () => {
    // Most openings have nobody waiting: one small read, then nothing.
    const watchers = await env.DB.prepare(
      "SELECT user_id, mail FROM opening_watchers WHERE activity_id=? LIMIT 5000",
    )
      .bind(activityId)
      .all<{ user_id: string; mail: number }>();
    const users = watchers.results;
    if (!users.length) return;
    const row = await env.DB.prepare(
      `SELECT a.title, a.deadline, a.opened_at, a.ended_at, u.username FROM activities a JOIN users u ON u.id=a.author_id WHERE a.id=?`,
    )
      .bind(activityId)
      .first<{
        title: string;
        deadline: number | null;
        opened_at: number | null;
        ended_at: number | null;
        username: string;
      }>();
    if (!row || row.opened_at === null) return;
    const settings = await readMiniSettings(env);
    const on = settings.noticesOn && settings.kinds.opening;
    const written = await notify(
      env,
      // Over by the time it is made good: nothing to come back to.
      users
        .filter((user) => row.ended_at === null && (on || user.mail === 1))
        .map((user) => ({
          userId: user.user_id,
          kind: "opening_watch" as const,
          key: `opening_watch:${activityId}:${user.user_id}`,
          ...notice.openingWatch(env, {
            activityId,
            title: row.title,
            author: row.username,
            deadline: row.deadline,
            mail: user.mail === 1,
          }),
        })),
    );
    // Not all of them: they wait on, and the cron tells the rest.
    if (!written) return;
    await env.DB.prepare("DELETE FROM opening_watchers WHERE activity_id=?")
      .bind(activityId)
      .run();
  });
}

/** What is told as it happens is made good this long after it was not. */
const MISSED_MS = 60_000;

/**
 * Cron: 红包 that opened, or were paused for good, and whose notice was cut
 * short (a restart right after the write, or the database failing it).
 */
export async function sendMissedEvents(env: ApiBindings, now = Date.now()) {
  const [opened, paused] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      // CROSS JOIN: from the few who wait, not through every 红包 there is.
      `SELECT DISTINCT a.id FROM opening_watchers w CROSS JOIN activities a ON a.id=w.activity_id
       WHERE a.opened_at<? AND a.deleted_at IS NULL LIMIT 20`,
    ).bind(now - MISSED_MS),
    env.DB.prepare(
      `SELECT a.id FROM activities a INDEXED BY activities_running_idx JOIN activity_code c ON c.activity_id=a.id
       WHERE a.reward_type='ldc' AND a.deleted_at IS NULL AND a.opened_at IS NOT NULL AND a.ended_at IS NULL
         AND c.stopped_at IS NULL AND c.paused_at<?1 AND c.paused_at>?1-86400000
         AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key='judge_paused:'||a.id) LIMIT 20`,
    ).bind(now - MISSED_MS),
  ]);
  for (const { id } of opened?.results ?? []) await noticeOpened(env, id);
  for (const { id } of paused?.results ?? []) await noticeJudgePaused(env, id);
}

/**
 * 判定器出错，暂停领取 (docs/programmable-hongbao-design.md §3, judge-wake
 * §2.4): its sender, once a 红包, as it is paused for good.
 */
export function noticeJudgePaused(env: ApiBindings, activityId: string) {
  return quietly("judge_paused", async () => {
    const row = await env.DB.prepare(
      `SELECT a.title, a.author_id AS authorId, a.funding, ${pausedByWakeSql("c")} AS byWake
       FROM activities a JOIN activity_code c ON c.activity_id=a.id
       WHERE a.id=? AND a.ended_at IS NULL AND c.paused_at IS NOT NULL AND c.stopped_at IS NULL`,
    )
      .bind(activityId)
      .first<{
        title: string;
        authorId: string;
        funding: string;
        byWake: number;
      }>();
    if (!row) return;
    await notify(env, {
      userId: row.authorId,
      kind: "judge_paused",
      key: `judge_paused:${activityId}`,
      ...notice.judgePaused(env, {
        activityId,
        title: row.title,
        byWake: row.byWake === 1,
        refunds: row.funding === "balance",
      }),
    });
  });
}

/** 红包被站长停用. */
export function noticeStopped(
  env: ApiBindings,
  activity: ActivityLike,
  /** It was over, and only its onHongbaoEnd was still to run. */
  atEnd = false,
) {
  return quietly("hongbao_stopped", () =>
    notify(env, {
      userId: activity.authorId,
      kind: "hongbao_stopped",
      key: `hongbao_stopped:${activity.id}`,
      ...notice.hongbaoStopped(env, {
        activityId: activity.id,
        title: activity.title,
        refunds: activity.funding === "balance",
        atEnd,
      }),
    }),
  );
}

/** 三方积分红包提前结束 (not when the sender removed the key just now). */
export function noticePointsEnded(
  env: ApiBindings,
  activityIds: string[],
  stop: notice.PointsStop,
  beforeDraw = false,
) {
  return quietly("points_hongbao_ended", async () => {
    if (!activityIds.length) return;
    const rows = await env.DB.prepare(
      `SELECT id,title,author_id AS authorId,funding,config FROM activities WHERE id IN (SELECT value FROM json_each(?))`,
    )
      .bind(JSON.stringify(activityIds))
      .all<ActivityLike>();
    await notify(
      env,
      rows.results.map((activity) => ({
        userId: activity.authorId,
        kind: "points_hongbao_ended" as const,
        key: `points_hongbao_ended:${activity.id}`,
        ...notice.pointsHongbaoEnded(env, {
          activityId: activity.id,
          title: activity.title,
          system: pointsNameOf(activity),
          stop,
          beforeDraw,
        }),
      })),
    );
  });
}

/** 收到打赏: a tip that just became done. */
export function noticeTip(
  env: ApiBindings,
  tip: {
    id: string;
    ownerId: string;
    tipperId: string | null;
    amountMinor: number;
    method: string;
    message: string | null;
  },
) {
  return quietly("tip_received", async () => {
    if (tip.tipperId === tip.ownerId) return;
    const tipper = tip.tipperId
      ? await env.DB.prepare("SELECT username FROM users WHERE id=?")
          .bind(tip.tipperId)
          .first<{ username: string }>()
      : null;
    await notify(env, {
      userId: tip.ownerId,
      kind: "tip_received",
      key: `tip_received:${tip.id}`,
      ...notice.tipReceived(env, {
        tipper: tipper?.username ?? null,
        amount: formatAmountWithUnit(
          tip.amountMinor,
          tip.method === "balance" ? FISH_UNIT : LDC_UNIT,
        ),
        message: tip.message,
      }),
    });
  });
}

/** 收到转账: a 🐟额 转账 to someone's 🐟额. */
export function noticeTransfer(
  env: ApiBindings,
  transfer: {
    id: string;
    senderId: string;
    recipientId: string;
    amountMinor: number;
    remark: string | null;
    /** A 退回: the 转账 its recipient had made, which this sends back. */
    returnOf?: { amountMinor: number; at: number };
  },
) {
  return quietly("transfer_received", async () => {
    if (transfer.senderId === transfer.recipientId) return;
    const sender = await env.DB.prepare("SELECT username FROM users WHERE id=?")
      .bind(transfer.senderId)
      .first<{ username: string }>();
    if (!sender) return;
    const said = {
      sender: sender.username,
      amount: formatAmountWithUnit(transfer.amountMinor, FISH_UNIT),
      remark: transfer.remark,
    };
    await notify(env, {
      userId: transfer.recipientId,
      kind: "transfer_received",
      key: `transfer_received:${transfer.id}`,
      ...(transfer.returnOf
        ? notice.transferReturned(env, {
            ...said,
            transferId: transfer.id,
            original: {
              amount: formatAmountWithUnit(
                transfer.returnOf.amountMinor,
                FISH_UNIT,
              ),
              at: transfer.returnOf.at,
            },
          })
        : notice.transferReceived(env, said)),
    });
  });
}

/** 判定器被撤下, with the 站长's reason. */
export function noticeJudgeWithdrawn(
  env: ApiBindings,
  judge: { id: string; authorId: string; name: string },
  reason: string,
  at: number,
) {
  return quietly("judge_withdrawn", () =>
    notify(env, {
      userId: judge.authorId,
      kind: "judge_withdrawn",
      key: `judge_withdrawn:${judge.id}:${at}`,
      ...notice.judgeWithdrawn(env, {
        judgeId: judge.id,
        name: judge.name,
        reason,
      }),
    }),
  );
}

type SystemLike = { id: string; owner_id: string; name: string };

/** 三方积分 审核: through or sent back. */
export function noticePointsReviewed(
  env: ApiBindings,
  system: SystemLike,
  approved: boolean,
  note: string | null,
  at: number,
) {
  return quietly("points_review", () =>
    notify(env, {
      userId: system.owner_id,
      kind: "points_review",
      key: `points_review:${system.id}:${at}`,
      ...notice.pointsReviewed(env, {
        systemId: system.id,
        name: system.name,
        approved,
        note,
      }),
    }),
  );
}

/** 三方积分 paused, resumed or 下架 by the 站长. */
export function noticePointsStatus(
  env: ApiBindings,
  system: SystemLike,
  action: "pause" | "resume" | "retire",
  at: number,
  /** 暂停's reason, as the 站长 wrote it (third-party-points §17). */
  reason = "",
) {
  return quietly("points_status", () =>
    notify(env, {
      userId: system.owner_id,
      kind: "points_status",
      key: `points_status:${system.id}:${action}:${at}`,
      ...notice.pointsStatus(env, {
        systemId: system.id,
        name: system.name,
        action,
        reason,
      }),
    }),
  );
}

/** The 站长 changed its 每秒最多调用 (third-party-points §17): its adder hears. */
export function noticePointsRate(
  env: ApiBindings,
  system: SystemLike,
  from: number,
  to: number,
  at: number,
) {
  return quietly("points_status", () =>
    notify(env, {
      userId: system.owner_id,
      kind: "points_status",
      key: `points_rate:${system.id}:${at}`,
      ...notice.pointsRate(env, {
        systemId: system.id,
        name: system.name,
        from,
        to,
      }),
    }),
  );
}

/** 三方积分's interface stopped answering: the first trip of an outage. */
export function noticePointsBreaker(
  env: ApiBindings,
  systemId: string,
  at: number,
) {
  return quietly("points_breaker", async () => {
    const system = await env.DB.prepare(
      "SELECT id,owner_id,name FROM points_systems WHERE id=?",
    )
      .bind(systemId)
      .first<SystemLike>();
    if (!system) return;
    await notify(env, {
      userId: system.owner_id,
      kind: "points_breaker",
      key: `points_breaker:${system.id}:${at}`,
      ...notice.pointsBreaker(env, { systemId: system.id, name: system.name }),
    });
  });
}

/**
 * 红包广场's 有新红包时通知我: a 红包 in the 广场 just opened. Those waiting
 * who may claim it are told, for one 微通知 each (mini.ts spendSquare); the
 * rest wait for the next. Its sender's own opening never uses theirs up, nor
 * does one whose opening they are told of already (开放时通知我), or will be:
 * waiting for it still, as its notice could not be written (sendMissedEvents).
 */
export function noticeSquareOpened(env: ApiBindings, activityId: string) {
  return quietly("square_watch", async () => {
    const activity = await env.DB.prepare(
      `SELECT a.id, a.title, a.deadline, a.opened_at, a.join_square, a.author_id, a.config, u.username
       FROM activities a JOIN users u ON u.id=a.author_id WHERE a.id=?`,
    )
      .bind(activityId)
      .first<{
        id: string;
        title: string;
        deadline: number | null;
        opened_at: number | null;
        join_square: number;
        author_id: string;
        config: string;
        username: string;
      }>();
    if (!activity || activity.opened_at === null || !activity.join_square)
      return;
    const [watchers, settings] = await Promise.all([
      env.DB.prepare(
        `SELECT w.user_id, w.mail, u.external_id, u.username, u.trust_level, u.profile_seen_at
         FROM square_watchers w JOIN users u ON u.id=w.user_id
         WHERE w.user_id<>?1 AND w.created_at<=?3 AND NOT EXISTS(SELECT 1 FROM notifications n
           WHERE n.dedupe_key IN ('square_watch:'||?2||':'||w.user_id,'opening_watch:'||?2||':'||w.user_id))
           AND NOT EXISTS(SELECT 1 FROM opening_watchers o WHERE o.activity_id=?2 AND o.user_id=w.user_id)
         LIMIT 5000`,
      )
        // Told again some minutes on (an opening whose telling was cut
        // short): not those who asked after it opened, for the next one.
        .bind(activity.author_id, activity.id, activity.opened_at)
        .all<ScopeViewer & { user_id: string; mail: number }>(),
      readMiniSettings(env),
    ]);
    // With 微通知 or this kind off, only what may go by mail does; the rest
    // wait until it is on again.
    const on = settings.noticesOn && settings.kinds.square;
    // 领取范围 and 黑名单, as a claim checks them (activities/claim-scope.ts).
    const config = JSON.parse(activity.config) as {
      scope?: StoredClaimScope;
      blocked?: ClaimBlocked;
    };
    const scope = readClaimScope(config.scope);
    const inScope = watchers.results.filter(
      (viewer) =>
        (on || viewer.mail === 1) &&
        scopeAllows(scope, {
          linuxDoId: viewer.external_id,
          username: viewer.profile_seen_at === null ? "" : viewer.username,
          trustLevel: viewer.trust_level,
        }) &&
        !blockedHas(config.blocked, {
          linuxDoId: viewer.external_id,
          username: viewer.username,
        }),
    );
    if (!inScope.length) return;
    const told = await spendSquare(
      env,
      activity.id,
      inScope.map((viewer) => viewer.user_id),
    );
    await notify(
      env,
      told.map(({ userId, mail, last }) => ({
        userId,
        kind: "square_watch" as const,
        key: `square_watch:${activity.id}:${userId}`,
        ...notice.squareOpened(env, {
          activityId: activity.id,
          title: activity.title,
          author: activity.username,
          deadline: activity.deadline,
          mail,
          last,
        }),
      })),
    );
  });
}

/**
 * 一份超过每日额度 (docs/payout-cap-design.md §3): a share over 800 LDC
 * ended failed. Its sender hears which, the claimant that it stopped.
 */
export function noticePayoutOverLimit(env: ApiBindings, taskId: string) {
  return quietly("payout_over_limit", async () => {
    const row = await env.DB.prepare(
      `SELECT a.id AS activityId, a.title, a.author_id AS authorId, c.user_id AS userId,
          t.amount_minor AS minor,
          CASE WHEN ${originalPaymentSql("t")} THEN COALESCE(t.recipient_username, u.username) ELSE u.username END AS recipient
        FROM payment_tasks t JOIN claims c ON c.id=t.claim_id
        JOIN activities a ON a.id=c.activity_id
        JOIN users u ON u.id=c.user_id
        WHERE t.id=? AND t.status='failed' AND t.reason='quota'`,
    )
      .bind(taskId)
      .first<{
        activityId: string;
        title: string;
        authorId: string;
        userId: string;
        minor: number;
        recipient: string;
      }>();
    if (!row) return;
    const amount = formatAmountWithUnit(row.minor, LDC_UNIT);
    await notify(env, [
      {
        userId: row.authorId,
        kind: "payout_stopped",
        key: `payout_over_limit:${taskId}`,
        ...notice.payoutOverLimit(env, {
          activityId: row.activityId,
          title: row.title,
          amount,
          recipient: row.recipient,
        }),
      },
      ...(row.userId === row.authorId
        ? []
        : [
            {
              userId: row.userId,
              kind: "payout_failed" as const,
              key: `payout_failed:${row.activityId}:${row.userId}`,
              ...notice.payoutFailed(env, {
                activityId: row.activityId,
                title: row.title,
                amount,
                reason: "quota",
              }),
            },
          ]),
    ]);
  });
}
