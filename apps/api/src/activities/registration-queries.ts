import {
  type AccountHistorySummary,
  type ActivityInput,
  type ActivityParticipationResponse,
  type ActivityStatus,
  type AuthorRegistrationList,
  type ClaimDetail,
  formatAmount,
  type Participation,
  type ParticipationActivity,
  type ParticipationFilters,
  type ParticipationList,
  type PublicRegistrationList,
  type RegistrationDetail,
} from "@hb/contracts";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { createDb } from "../db/client";
import {
  activities,
  activityRegistrations,
  claims,
  codeJudgePeople,
  users,
} from "../db/schema";
import type { ApiBindings } from "../env";
import { ownStanding } from "../judge/ledger";
import { staysIn } from "../judge/sealed";
import { currentPaymentSql } from "../payments/current";
import { paymentLine } from "../payments/line";
import { activityPointsOf } from "../points/funding";
import { startOfBeijingMonth } from "../runtime/day";
import { decryptString, encryptString } from "../security/crypto";
import {
  claimDetailsBatch,
  claimSummariesBatch,
  findUserClaim,
  sourcePasswordsBatch,
} from "./claim-queries";
import {
  blockedOf,
  type ScopeViewer,
  scopeViewerStatement,
  viewerBlocked,
} from "./claim-scope";
import {
  findRegistration,
  type RegistrationRow,
  registrationStatus,
} from "./draw-storage";
import { activityNotFound, invalidActivity } from "./errors";
import {
  activityListFields,
  activityListStatusSql,
  historyStatusCounts,
  historyStatusFilterSql,
  historyStatusTotal,
  rewardFilterSql,
} from "./history-query";
import {
  recordSearch,
  recordSearchScope,
  recordSearchSql,
} from "./record-search";
import { activityStatus, rewardSummary } from "./service";
import { type ActivityRow, findActivity, ownedActivity } from "./storage";

type Cursor = { time: number; id: string; scope?: string };
function cursor(value?: string, scope?: string): Cursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(atob(value)) as Cursor;
    if (
      !Number.isSafeInteger(parsed.time) ||
      typeof parsed.id !== "string" ||
      (scope !== undefined &&
        parsed.scope !== undefined &&
        parsed.scope !== scope) ||
      !/^[a-f0-9-]{36}$/i.test(parsed.id)
    )
      invalidActivity("分页标识无效");
    return parsed;
  } catch {
    invalidActivity("分页标识无效");
  }
}

async function detail(
  env: ApiBindings,
  entry: RegistrationRow,
  activity: ActivityRow,
): Promise<RegistrationDetail> {
  return (
    (await registrationDetailsBatch(env, [{ entry, activity }])).get(
      entry.id,
    ) ?? activityNotFound()
  );
}

/** The 红包 of a sign-up, or of a 代码判定 one played: as 我参与的 has them. */
function participationActivity(activity: ActivityRow): ParticipationActivity {
  return {
    id: activity.id,
    title: activity.title,
    participationMode: activity.participationMode,
    ...(activity.funding === "balance" ? { funding: "balance" as const } : {}),
    ...activityPointsOf(activity),
    status: activityStatus(activity),
    deadlineAt:
      activity.deadline === null
        ? null
        : new Date(activity.deadline).toISOString(),
    reward: rewardSummary(
      activity,
      (JSON.parse(activity.config) as ActivityInput).quantityVisibility ===
        "exact",
    ),
  };
}

async function registrationDetailsBatch(
  env: ApiBindings,
  rows: { entry: RegistrationRow; activity: ActivityRow }[],
  knownClaimsByParticipation: Map<string, ClaimDetail | null> = new Map(),
): Promise<Map<string, RegistrationDetail>> {
  if (!rows.length) return new Map();
  const completed = rows.filter(
    ({ entry, activity }) =>
      activity.drawState === "completed" &&
      !knownClaimsByParticipation.has(`${entry.activityId}:${entry.userId}`),
  );
  const [sources, winnings] = await Promise.all([
    sourcePasswordsBatch(
      env,
      rows.map(({ entry }) => entry),
    ),
    completed.length
      ? createDb(env.DB)
          .select({ claim: claims, activity: activities })
          .from(claims)
          .innerJoin(activities, eq(activities.id, claims.activityId))
          .where(
            and(
              isNull(activities.deletedAt),
              eq(activities.rewardType, "ldc"),
              or(
                ...completed.map(({ entry }) =>
                  and(
                    eq(claims.activityId, entry.activityId),
                    eq(claims.userId, entry.userId),
                  ),
                ),
              ),
            ),
          )
      : Promise.resolve([]),
  ]);
  const details = await claimDetailsBatch(env, winnings);
  const byParticipation = new Map<string, ClaimDetail | null | undefined>(
    knownClaimsByParticipation,
  );
  for (const { claim } of winnings) {
    byParticipation.set(
      `${claim.activityId}:${claim.userId}`,
      details.get(claim.id),
    );
  }
  return new Map(
    rows.map(({ entry, activity }) => {
      const participationKey = `${activity.id}:${entry.userId}`;
      const claim = byParticipation.has(participationKey)
        ? (byParticipation.get(participationKey) ?? null)
        : null;
      const sourcePassword =
        entry.passwordId === null ? undefined : sources.get(entry.passwordId);
      return [
        entry.id,
        {
          id: entry.id,
          activity: participationActivity(activity),
          registeredAt: new Date(entry.registeredAt).toISOString(),
          status: registrationStatus(activity, Boolean(claim)),
          drawAt:
            activity.drawClosedAt === null
              ? activity.deadline === null
                ? null
                : new Date(activity.deadline).toISOString()
              : new Date(activity.drawClosedAt).toISOString(),
          claim,
          ...(sourcePassword === undefined ? {} : { sourcePassword }),
        },
      ];
    }),
  );
}

/** Several sign-ups' details in one read, by their ids: for the server's own. */
export async function registrationDetailsOf(env: ApiBindings, ids: string[]) {
  return registrationDetailsBatch(
    env,
    await createDb(env.DB)
      .select({ entry: activityRegistrations, activity: activities })
      .from(activityRegistrations)
      .innerJoin(
        activities,
        eq(activities.id, activityRegistrations.activityId),
      )
      .where(
        and(
          inArray(activityRegistrations.id, ids),
          eq(activities.rewardType, "ldc"),
          isNull(activities.deletedAt),
        ),
      ),
  );
}

export async function getRegistrationDetail(
  env: ApiBindings,
  id: string,
  userId: string,
): Promise<RegistrationDetail> {
  const row = await createDb(env.DB)
    .select({ entry: activityRegistrations, activity: activities })
    .from(activityRegistrations)
    .innerJoin(activities, eq(activities.id, activityRegistrations.activityId))
    .where(
      and(
        eq(activityRegistrations.id, id),
        eq(activityRegistrations.userId, userId),
        eq(activities.rewardType, "ldc"),
        isNull(activities.deletedAt),
      ),
    )
    .get();
  if (!row) activityNotFound();
  return detail(env, row.entry, row.activity);
}

export async function getCurrentRegistration(
  env: ApiBindings,
  activityId: string,
  userId: string,
) {
  const activity = await findActivity(env, activityId);
  // A draft too (05 §5): anyone with its link reads it, and nobody has
  // registered yet. 404 only for a 红包 that is not there: the page takes
  // a 404 as the 红包 gone (docs/redesign/05-hongbao.md §5).
  if (!activity) activityNotFound();
  const entry = await findRegistration(env, activityId, userId);
  return entry ? detail(env, entry, activity) : null;
}

export async function getCurrentParticipationForActivity(
  env: ApiBindings,
  activity: ActivityRow,
  userId: string,
  /** `line`: where their payment stands, too (docs/payout-line-design.md). */
  options: { line?: boolean } = {},
): Promise<ActivityParticipationResponse> {
  const [claim, registration, standing, waiting, viewer] = await Promise.all([
    findUserClaim(env, activity.id, userId),
    findRegistration(env, activity.id, userId),
    // Protocol 5: their own part (docs/multi-prize-design.md §4.1).
    activity.participationMode === "code"
      ? ownStanding(env, activity.id, userId)
      : null,
    // A direct or 口令 claim checked and waiting for its share
    // (docs/claim-capacity-design.md §3 第 1 期): the page shows 领取中.
    activity.participationMode === "code"
      ? null
      : env.DB.prepare(
          `SELECT submission_id FROM redemption_submissions
            WHERE activity_id = ? AND user_id = ? AND purpose = 'claim' AND outcome = 'pending'
            ORDER BY created_at DESC LIMIT 1`,
        )
          .bind(activity.id, userId)
          .first<string>("submission_id"),
    // 黑名单 (docs/claim-blocklist-design.md §6): read only where there is one.
    blockedOf(activity).length > 0
      ? scopeViewerStatement(env, userId).first<ScopeViewer>()
      : null,
  ]);
  const claimDetails = claim
    ? await claimDetailsBatch(env, [{ claim, activity }])
    : new Map<string, ClaimDetail>();
  const knownClaimsByParticipation = new Map<string, ClaimDetail | null>();
  const claimDetail = claim
    ? (claimDetails.get(claim.id) ?? activityNotFound())
    : null;
  const payment = claimDetail?.payment;
  if (
    options.line &&
    activity.funding === "merchant" &&
    payment?.status === "pending" &&
    !payment.conversion
  )
    payment.line = await paymentLine(env, payment.id);
  if (activity.drawState === "completed")
    knownClaimsByParticipation.set(`${activity.id}:${userId}`, claimDetail);
  const registrationDetails = registration
    ? await registrationDetailsBatch(
        env,
        [{ entry: registration, activity }],
        knownClaimsByParticipation,
      )
    : new Map<string, RegistrationDetail>();

  return {
    claim: claimDetail,
    registration: registration
      ? (registrationDetails.get(registration.id) ?? activityNotFound())
      : null,
    ...(standing ? { standing } : {}),
    ...(waiting && !claim ? { waiting: { submissionId: waiting } } : {}),
    // Judged already in a 封票红包 (docs/judge-wake-design.md §5) or one with
    // hooks, they stay in.
    ...(viewerBlocked(activity, viewer) &&
    !(await staysIn(env, activity, userId))
      ? { blocked: true as const }
      : {}),
  };
}

export async function getCurrentParticipation(
  env: ApiBindings,
  activityId: string,
  userId: string,
  options: { line?: boolean } = {},
): Promise<ActivityParticipationResponse> {
  const activity = await findActivity(env, activityId);
  // A draft too, as above: a scheduled 限时开奖 answered 404 to everyone
  // but its sender until it opened, and the page flashed 未找到红包.
  if (!activity) activityNotFound();
  return getCurrentParticipationForActivity(env, activity, userId, options);
}

export async function listAuthorRegistrations(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  cursorValue?: string,
): Promise<AuthorRegistrationList> {
  const activity = await ownedActivity(env, activityId, authorId);
  // Oldest first, like the public roster it adds to (redesign 06 §3).
  const after = cursor(cursorValue);
  const rows = await createDb(env.DB)
    .select({
      entry: activityRegistrations,
      participant: {
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
      },
    })
    .from(activityRegistrations)
    .innerJoin(users, eq(users.id, activityRegistrations.userId))
    .where(
      and(
        eq(activityRegistrations.activityId, activityId),
        after
          ? or(
              gt(activityRegistrations.registeredAt, after.time),
              and(
                eq(activityRegistrations.registeredAt, after.time),
                gt(activityRegistrations.id, after.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      asc(activityRegistrations.registeredAt),
      asc(activityRegistrations.id),
    )
    .limit(21);
  const page = rows.slice(0, 20);
  const last = page.at(-1)?.entry;
  const details = await registrationDetailsBatch(
    env,
    page.map(({ entry }) => ({ entry, activity })),
  );
  return {
    items: page.map(({ entry, participant }) => ({
      ...(details.get(entry.id) ?? activityNotFound()),
      participant,
    })),
    nextCursor:
      rows.length > 20 && last
        ? btoa(JSON.stringify({ time: last.registeredAt, id: last.id }))
        : null,
  };
}

/** SQL: a payment, LDC's or a 三方积分's, still on its way (还没到账). */
const openPayoutSql = (p: string) =>
  `${p}.status NOT IN ('confirmed','failed')`;

/**
 * The 红包 whose reward this account has not got yet: its claims (a draw's
 * prizes are claims too) with a payment neither done nor failed for good. A
 * 🐟额红包 and 自领 have none. By its own claims, then a row or two of each.
 */
const WAITING_PAYOUTS_SQL = `SELECT c.activity_id AS id FROM claims c
    LEFT JOIN payment_tasks p ON p.claim_id=c.id AND p.source='claim' AND ${currentPaymentSql("p")}
    LEFT JOIN points_payments pp ON pp.claim_id=c.id
    WHERE c.user_id=? AND (${openPayoutSql("p")} OR ${openPayoutSql("pp")})`;

/**
 * Of `p`, code_judge_people, by `p.user_id`: the 代码判定红包 one has played
 * and has no claim of (docs/multi-prize-design.md §4.1), the one rule of the
 * list, its counts and accountHistorySummary. Of protocol 5 on, where what
 * one won waits as 待结算; before it who never passed has no part, as after a
 * wrong 口令. claimed=0 is the index's too (code_judge_people_user_idx): not
 * settled, or settled with nothing — a prize is a claim, listed as one.
 */
const PLAYED_SQL = `code_judge_people p JOIN activity_code k ON k.activity_id=p.activity_id AND k.protocol>=5
    WHERE p.claimed=0 AND p.user_id=`;

/** A timed winner is listed once as their participation, never as a second history row. */
export async function listParticipations(
  env: ApiBindings,
  userId: string,
  cursorValue?: string,
  filters: ParticipationFilters = {},
): Promise<ParticipationList> {
  const db = createDb(env.DB);
  const state = activityListStatusSql();
  const type = filters.type ?? "all";
  const status = filters.status ?? "all";
  const waiting = filters.payout === "waiting";
  // Only for who asks: an older page or 小程序 knows no such row (contracts).
  const withPlayed = filters.played === "1";
  const search = recordSearch(filters.q, env.APP_ORIGIN);
  const scope = `participations:${userId}:${type}:${status}${waiting ? ":waiting" : ""}${withPlayed ? ":played" : ""}${recordSearchScope(search)}`;
  const before = cursor(cursorValue, scope);
  const history = sql`(
    SELECT 'registration' AS kind,r.id,r.activity_id,r.registered_at AS time FROM activity_registrations r WHERE r.user_id=${userId}
    UNION ALL
    SELECT 'claim' AS kind,c.id,c.activity_id,c.claimed_at AS time FROM claims c WHERE c.user_id=${userId}
      AND NOT EXISTS(SELECT 1 FROM activity_registrations r WHERE r.activity_id=c.activity_id AND r.user_id=c.user_id)
    ${
      withPlayed
        ? sql`UNION ALL SELECT 'played' AS kind,p.activity_id AS id,p.activity_id,p.first_at AS time FROM ${sql.raw(PLAYED_SQL)}${userId}`
        : sql``
    }) h JOIN ${activities} ON ${activities.id}=h.activity_id`;
  const base = and(
    isNull(activities.deletedAt),
    rewardFilterSql(type),
    recordSearchSql(search, { author: true }),
  );
  const counts = await db.all<{ status: ActivityStatus; count: number }>(
    sql`SELECT ${state} AS status,COUNT(*) AS count FROM ${history} WHERE ${base} GROUP BY ${state}`,
  );
  const statusCounts = historyStatusCounts(counts);
  // Read only while that filter is chosen; the lists it narrows are few.
  const unpaid = waiting
    ? await env.DB.prepare(WAITING_PAYOUTS_SQL)
        .bind(userId)
        .all<{ id: string }>()
    : null;
  const kept = and(
    base,
    historyStatusFilterSql(state, status),
    unpaid
      ? sql`h.activity_id IN (SELECT value FROM json_each(${JSON.stringify(unpaid.results.map((row) => row.id))}))`
      : undefined,
  );
  const [found] = unpaid
    ? await db.all<{ count: number }>(
        sql`SELECT COUNT(*) AS count FROM ${history} WHERE ${kept}`,
      )
    : [];
  const total = unpaid
    ? (found?.count ?? 0)
    : historyStatusTotal(statusCounts, status);
  const rows = await db.all<{
    kind: Participation["kind"];
    id: string;
    time: number;
  }>(
    sql`SELECT h.kind,h.id,h.time FROM ${history} WHERE ${and(kept, before ? sql`(h.time<${before.time} OR (h.time=${before.time} AND h.id<${before.id}))` : undefined)} ORDER BY h.time DESC,h.id DESC LIMIT 21`,
  );
  const page = rows.slice(0, 20);
  const last = page.at(-1);
  const claimIds = page
    .filter((row) => row.kind === "claim")
    .map((row) => row.id);
  const ordinaryClaims = claimIds.length
    ? await createDb(env.DB)
        .select({ claim: claims, activity: activities })
        .from(claims)
        .innerJoin(activities, eq(activities.id, claims.activityId))
        .where(
          and(
            inArray(claims.id, claimIds),
            eq(claims.userId, userId),
            eq(activities.rewardType, "ldc"),
            isNull(activities.deletedAt),
          ),
        )
    : [];
  const registrationIds = page
    .filter((row) => row.kind === "registration")
    .map((row) => row.id);
  const registrations = registrationIds.length
    ? await db
        .select({ entry: activityRegistrations, activity: activities })
        .from(activityRegistrations)
        .innerJoin(
          activities,
          eq(activities.id, activityRegistrations.activityId),
        )
        .where(
          and(
            inArray(activityRegistrations.id, registrationIds),
            eq(activityRegistrations.userId, userId),
            eq(activities.rewardType, "ldc"),
            isNull(activities.deletedAt),
          ),
        )
    : [];
  const playedIds = page
    .filter((row) => row.kind === "played")
    .map((row) => row.id);
  const played = playedIds.length
    ? await db
        .select({
          pendingMinor: codeJudgePeople.pendingMinor,
          settledAt: codeJudgePeople.settledAt,
          settledMinor: codeJudgePeople.settledMinor,
          activity: activities,
        })
        .from(codeJudgePeople)
        .innerJoin(activities, eq(activities.id, codeJudgePeople.activityId))
        .where(
          and(
            inArray(codeJudgePeople.activityId, playedIds),
            eq(codeJudgePeople.userId, userId),
            eq(activities.rewardType, "ldc"),
            isNull(activities.deletedAt),
          ),
        )
    : [];
  const parts = new Map(played.map((part) => [part.activity.id, part]));
  const [summaries, registrationDetails] = await Promise.all([
    claimSummariesBatch(env, ordinaryClaims),
    registrationDetailsBatch(env, registrations),
  ]);
  const historyActivities = new Map([
    ...ordinaryClaims.map(
      ({ claim, activity }) => [claim.id, activity] as const,
    ),
    ...registrations.map(
      ({ entry, activity }) => [entry.id, activity] as const,
    ),
    ...played.map(({ activity }) => [activity.id, activity] as const),
  ]);
  const authorIds = [
    ...new Set(
      [...historyActivities.values()].map((activity) => activity.authorId),
    ),
  ];
  const authors = authorIds.length
    ? await db
        .select({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(inArray(users.id, authorIds))
    : [];
  const byAuthor = new Map(authors.map((author) => [author.id, author]));
  return {
    total,
    statusCounts,
    items: page.map((row) => {
      const activity = historyActivities.get(row.id) ?? activityNotFound();
      const exact =
        (JSON.parse(activity.config) as ActivityInput).quantityVisibility ===
        "exact";
      const activityFields = {
        ...activityListFields(activity, activityStatus(activity), exact),
        createdAt: new Date(activity.createdAt).toISOString(),
        author: byAuthor.get(activity.authorId) ?? activityNotFound(),
      };
      if (row.kind === "registration") {
        const registration =
          registrationDetails.get(row.id) ?? activityNotFound();
        return {
          kind: "registration" as const,
          registration: {
            ...registration,
            activity: {
              ...registration.activity,
              ...activityFields,
            },
          },
        };
      }
      if (row.kind === "played") {
        const part = parts.get(row.id) ?? activityNotFound();
        // Settled with a prize since the rows were read: it still waits here,
        // never 没有领到, and the next read has the claim.
        const won = part.settledMinor ?? 0;
        return {
          kind: "played" as const,
          played: {
            id: row.id,
            activity: { ...participationActivity(activity), ...activityFields },
            startedAt: new Date(row.time).toISOString(),
            pending: formatAmount(won || part.pendingMinor),
            settled: part.settledAt !== null && won === 0,
          },
        };
      }
      const claim = summaries.get(row.id) ?? activityNotFound();
      return {
        kind: "claim" as const,
        claim: {
          ...claim,
          activity: {
            ...claim.activity,
            ...activityFields,
          },
        },
      };
    }),
    nextCursor:
      rows.length > 20 && last
        ? btoa(JSON.stringify({ time: last.time, id: last.id, scope }))
        : null,
  };
}

/**
 * What a claim was worth, in cents: every claim (a draw's prizes are claims
 * too), whatever the payment's progress (redesign 06 §9). /me and the 排行榜
 * add them up the same way.
 */
export const claimAmount = `COALESCE(p.amount_minor, i.amount_minor, 0)`;
export const claimJoins = `FROM claims c JOIN activities a ON a.id=c.activity_id
      LEFT JOIN payment_tasks p ON p.claim_id=c.id AND p.source='claim' AND ${currentPaymentSql("p")}
      LEFT JOIN reward_inventory i ON i.activity_id=c.activity_id AND i.id=c.inventory_id AND i.kind='ldc'`;
/**
 * 自领 (docs/self-claim-design.md) counts in neither sum, nor the 排行榜;
 * nor does 三方积分 (docs/third-party-points-design.md §1): other sites'
 * points are no LDC.
 */
export const othersOnly = "c.user_id!=a.author_id AND a.funding<>'points'";
/**
 * A payment that failed never reached them (the money stayed with the
 * 红包作者): like a returned share, it counts in neither sum (2026-11-12).
 */
export const delivered = "(p.status IS NULL OR p.status<>'failed')";

/**
 * 我的 / 历史's numbers. Each count starts from this person's own rows (by
 * their user indexes): one over every 红包 on the site, each probed for
 * them, grew with the site and ran on every open page (2026-11-05).
 */
export async function accountHistorySummary(
  env: ApiBindings,
  userId: string,
): Promise<AccountHistorySummary> {
  const month = startOfBeijingMonth();
  // Each sum with this month's part, and what is on its way beside what was
  // received, from the same rows. A 三方积分 payout is looked up only for a
  // claim of one (it counts in pendingCount alone).
  const result = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM activities WHERE author_id=?1 AND reward_type='ldc' AND deleted_at IS NULL) AS initiatedCount,
    (SELECT COUNT(*) FROM activities a WHERE a.reward_type='ldc' AND a.deleted_at IS NULL AND a.id IN (
      SELECT activity_id FROM claims WHERE user_id=?1
      UNION SELECT activity_id FROM activity_registrations WHERE user_id=?1
    )) AS participatedCount,
    (SELECT COUNT(*) FROM activities a WHERE a.reward_type='ldc' AND a.deleted_at IS NULL AND a.id IN (
      SELECT p.activity_id FROM ${PLAYED_SQL}?1
    )) AS playedCount,
    sent.*, received.*,
    (SELECT COUNT(*) FROM activity_raises WHERE user_id=?1) AS raisedCount
    FROM (SELECT SUM(${claimAmount}) AS sentMinor,
        SUM(CASE WHEN c.claimed_at>=?2 THEN ${claimAmount} END) AS sentMonthMinor ${claimJoins}
      WHERE a.author_id=?1 AND a.reward_type='ldc' AND a.deleted_at IS NULL AND ${othersOnly} AND ${delivered}) sent,
    (SELECT SUM(CASE WHEN a.funding<>'points' AND ${delivered} THEN ${claimAmount} END) AS receivedMinor,
        SUM(CASE WHEN a.funding<>'points' AND ${delivered} AND c.claimed_at>=?2 THEN ${claimAmount} END) AS receivedMonthMinor,
        SUM(CASE WHEN ${openPayoutSql("p")} THEN ${claimAmount} END) AS pendingMinor,
        SUM(CASE WHEN ${openPayoutSql("p")} OR ${openPayoutSql("pp")} THEN 1 ELSE 0 END) AS pendingCount ${claimJoins}
      LEFT JOIN points_payments pp ON pp.claim_id=CASE WHEN a.funding='points' THEN c.id END
      WHERE c.user_id=?1 AND a.reward_type='ldc' AND a.deleted_at IS NULL AND c.user_id!=a.author_id) received`)
    .bind(userId, month)
    .first<Record<string, number | null>>();
  return {
    initiatedCount: result?.initiatedCount ?? 0,
    participatedCount: result?.participatedCount ?? 0,
    playedCount: result?.playedCount ?? 0,
    sentAmount: formatAmount(result?.sentMinor ?? 0),
    receivedAmount: formatAmount(result?.receivedMinor ?? 0),
    raisedCount: result?.raisedCount ?? 0,
    pendingAmount: formatAmount(result?.pendingMinor ?? 0),
    pendingCount: result?.pendingCount ?? 0,
    sentThisMonth: formatAmount(result?.sentMonthMinor ?? 0),
    receivedThisMonth: formatAmount(result?.receivedMonthMinor ?? 0),
  };
}

export async function listPublicRegistrations(
  env: ApiBindings,
  activityId: string,
  cursorValue?: string,
): Promise<PublicRegistrationList> {
  const activity = await findActivity(env, activityId);
  // A draft too (05 §5): its roster is empty.
  if (!activity) activityNotFound();
  // The roster is always public (06 §2), oldest first (06 §3).
  let after: Cursor | undefined;
  if (cursorValue) {
    try {
      after = cursor(
        await decryptString(
          atob(cursorValue),
          env,
          `registrations:${activityId}`,
        ),
      );
    } catch {
      invalidActivity("分页标识无效");
    }
  }
  const rows = await createDb(env.DB)
    .select({
      entry: activityRegistrations,
      username: users.username,
      displayName: users.displayName,
      avatarUrl: users.avatarUrl,
    })
    .from(activityRegistrations)
    .innerJoin(users, eq(users.id, activityRegistrations.userId))
    .where(
      and(
        eq(activityRegistrations.activityId, activityId),
        after
          ? or(
              gt(activityRegistrations.registeredAt, after.time),
              and(
                eq(activityRegistrations.registeredAt, after.time),
                gt(activityRegistrations.id, after.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      asc(activityRegistrations.registeredAt),
      asc(activityRegistrations.id),
    )
    .limit(21);
  const page = rows.slice(0, 20);
  const last = page.at(-1)?.entry;
  return {
    items: page.map(({ entry, username, displayName, avatarUrl }) => ({
      id: entry.id,
      username,
      displayName,
      avatarUrl,
      registeredAt: new Date(entry.registeredAt).toISOString(),
    })),
    nextCursor:
      rows.length > 20 && last
        ? btoa(
            await encryptString(
              btoa(JSON.stringify({ time: last.registeredAt, id: last.id })),
              env,
              `registrations:${activityId}`,
            ),
          )
        : null,
  };
}
