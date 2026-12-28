import type {
  ActivityStatistics,
  AttemptStatisticsFilter,
} from "@hb/contracts";
import { attemptAssociatedData } from "../activities/claim-service";
import { ActivityError } from "../activities/errors";
import { ownedActivity, passwordAssociatedData } from "../activities/storage";
import type { ApiBindings } from "../env";
import { sealedNow } from "../judge/sealed";
import { decryptString } from "../security/crypto";

type Aggregate = {
  digest: string;
  ciphertext: string;
  submissionRowId: string;
  attempts: number;
  uniqueUsers: number;
  matchedAttempts: number;
  matchedUsers: number;
  unmatchedAttempts: number;
  successfulClaims: number;
  addedAttempts?: number;
};

/** ?filter=hit|miss; anything else is 全部. */
export function attemptFilter(
  value: string | undefined,
): AttemptStatisticsFilter {
  return value === "hit" || value === "miss" ? value : "all";
}

function parseCursor(
  cursor: string | undefined,
  activityId: string,
  filter: AttemptStatisticsFilter,
) {
  if (!cursor) return undefined;
  try {
    const parsed = JSON.parse(atob(cursor)) as {
      activityId: string;
      /** Absent for 全部. */
      filter?: AttemptStatisticsFilter;
      digest: string;
      attempts: number;
    };
    if (
      parsed.activityId !== activityId ||
      (parsed.filter ?? "all") !== filter ||
      typeof parsed.digest !== "string" ||
      !Number.isSafeInteger(parsed.attempts) ||
      parsed.attempts < 1 ||
      !/^v1:[A-Za-z0-9_-]{43}$/.test(parsed.digest)
    )
      throw new Error("Invalid cursor");
    return parsed;
  } catch {
    throw new ActivityError(400, "INVALID_CURSOR", "分页标识无效");
  }
}

export async function getStatistics(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  cursor?: string,
  filter: AttemptStatisticsFilter = "all",
): Promise<ActivityStatistics> {
  const activity = await ownedActivity(env, activityId, authorId);
  // Every opened 口令红包 has them (07 §7), and every 代码判定红包.
  if (activity.participationMode === "direct" || activity.openedAt === null)
    throw new ActivityError(
      404,
      "STATISTICS_UNAVAILABLE",
      activity.participationMode === "direct"
        ? "无需口令的红包没有口令尝试"
        : "红包开放之后才有人提交口令",
    );
  const after = parseCursor(cursor, activityId, filter);
  // 封票 (docs/judge-wake-design.md §5): how many, not what, until it is
  // over; no 筛选 or page of it says more.
  const closed = await sealedNow(env, activity);
  // Over the texts already grouped: a filter reads the same attempts.
  const kept = {
    all: "",
    hit: "matchedAttempts > 0 AND",
    miss: "matchedAttempts = 0 AND",
  }[filter];
  // 代码判定 on protocol 5: most submissions only add to 待结算, and are
  // none of the matched. How many did, for the page's texts only: each
  // text's own submissions by the digest index, a move by its key each.
  // The page reads this once and on 刷新, not every 15 s (07 §7).
  const moves =
    activity.participationMode === "code" &&
    (await env.DB.prepare(
      "SELECT 1 FROM activity_code WHERE activity_id = ? AND protocol >= 5",
    )
      .bind(activityId)
      .first()) !== null;
  const [totals, groups, passwords] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS totalAttempts, COUNT(DISTINCT user_id) AS uniqueUsers,
      COALESCE(SUM(CASE WHEN matched = 1 THEN 1 ELSE 0 END), 0) AS matchedAttempts,
      COUNT(claim_id) AS successfulClaims FROM attempt_events WHERE activity_id = ?`).bind(
      activityId,
    ),
    env.DB.prepare(`WITH grouped AS (
        SELECT digest, MIN(id) AS representative, COUNT(*) AS attempts, COUNT(DISTINCT user_id) AS uniqueUsers,
          SUM(CASE WHEN matched = 1 THEN 1 ELSE 0 END) AS matchedAttempts,
          COUNT(DISTINCT CASE WHEN matched = 1 THEN user_id END) AS matchedUsers,
          SUM(CASE WHEN matched = 0 THEN 1 ELSE 0 END) AS unmatchedAttempts,
          COUNT(claim_id) AS successfulClaims
        FROM attempt_events WHERE activity_id = ? GROUP BY digest
      ) SELECT s.digest, e.ciphertext, e.submission_row_id AS submissionRowId,
      s.attempts, s.uniqueUsers, s.matchedAttempts, s.matchedUsers, s.unmatchedAttempts, s.successfulClaims${
        moves
          ? `,
      (SELECT COUNT(*) FROM attempt_events x
        JOIN code_judgment_moves m ON m.submission_row_id = x.submission_row_id AND m.position = 0
        WHERE x.activity_id = e.activity_id AND x.digest = s.digest
          AND m.after_minor > m.before_minor) AS addedAttempts`
          : ""
      }
      FROM (
        SELECT * FROM grouped
        WHERE ${kept} (? IS NULL OR attempts < ? OR (attempts = ? AND digest > ?))
        ORDER BY attempts DESC,digest LIMIT 21
      ) s JOIN attempt_events e ON e.id = s.representative ORDER BY s.attempts DESC,s.digest`).bind(
      activityId,
      after?.attempts ?? null,
      after?.attempts ?? null,
      after?.attempts ?? null,
      after?.digest ?? "",
    ),
    // Each 口令's claims and sign-ups counted in one pass over the 红包's
    // own: no index has password_id, so counting per 口令 read all of them
    // once for every 口令, every 15 s while the sender looks (sweep
    // 2026-11-21). With no 口令 the counts are never worked out.
    env.DB.prepare(`SELECT p.id, p.ciphertext,
      COALESCE(c.n, 0) AS successfulClaims, COALESCE(r.n, 0) AS registrations
      FROM activity_passwords p
      LEFT JOIN (SELECT password_id, COUNT(*) AS n FROM claims
        WHERE activity_id = ? AND password_id IS NOT NULL GROUP BY password_id) c ON c.password_id = p.id
      LEFT JOIN (SELECT password_id, COUNT(*) AS n FROM activity_registrations
        WHERE activity_id = ? AND password_id IS NOT NULL GROUP BY password_id) r ON r.password_id = p.id
      WHERE p.activity_id = ? ORDER BY p.position`).bind(
      activityId,
      activityId,
      activityId,
    ),
  ]);
  if (!totals || !groups || !passwords)
    throw new Error("Statistics snapshot is incomplete");
  const grouped = closed ? [] : (groups.results as Aggregate[]);
  const page = grouped.slice(0, 20);
  const last = page.at(-1);
  const summary = totals.results[0] as Pick<
    ActivityStatistics,
    "totalAttempts" | "uniqueUsers" | "matchedAttempts" | "successfulClaims"
  >;
  return {
    ...summary,
    ...(activity.drawState
      ? { registeredParticipants: activity.registeredCount }
      : {}),
    items: await Promise.all(
      page.map(
        async ({
          ciphertext,
          submissionRowId,
          digest: _digest,
          ...counts
        }) => ({
          password: await decryptString(
            ciphertext,
            env,
            attemptAssociatedData(activityId, submissionRowId),
          ),
          ...counts,
        }),
      ),
    ),
    validPasswords: await Promise.all(
      (
        passwords.results as {
          id: string;
          ciphertext: string;
          successfulClaims: number;
          registrations: number;
        }[]
      ).map(async (row) => ({
        password: await decryptString(
          row.ciphertext,
          env,
          passwordAssociatedData(activityId, row.id),
        ),
        successfulClaims: row.successfulClaims,
        registrations: row.registrations,
      })),
    ),
    ...(closed ? { sealed: true as const } : {}),
    nextCursor:
      grouped.length > 20 && last
        ? btoa(
            JSON.stringify({
              activityId,
              ...(filter === "all" ? {} : { filter }),
              attempts: last.attempts,
              digest: last.digest,
            }),
          )
        : null,
  };
}
