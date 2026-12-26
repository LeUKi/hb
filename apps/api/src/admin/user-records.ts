import {
  type AdminCursorList,
  type AdminUserJoined,
  type AdminUserSending,
  type AdminUserToken,
  adminPageSize,
  type CredentialVerificationStatus,
} from "@hb/contracts";
import { inArray } from "drizzle-orm";
import {
  type ClaimRow,
  claimSummariesBatch,
} from "../activities/claim-queries";
import { registrationStatus } from "../activities/draw-storage";
import { ActivityError } from "../activities/errors";
import type { ActivityRow } from "../activities/storage";
import { listPersonalTokens } from "../auth/personal-token";
import { createDb } from "../db/client";
import { activities, claims } from "../db/schema";
import type { ApiBindings } from "../env";
import { activityPointsOf } from "../points/funding";
import { shareQuotaOf } from "../quota/packs";
import { isAdministrator } from "./authorization";
import { merchantStates } from "./merchant-stops";
import { type BindValue, encodeCursor, parseCursor } from "./query";

// 网站管理 · 用户: what each tab of someone's detail reads as it opens
// (redesign/07 §10), always by that one person. All read-only: nothing here
// may start a check, a recovery or a payment.

/** Those the lists count: not deleted, as `/me` has them. */
const LISTED = "a.reward_type='ldc' AND a.deleted_at IS NULL";

type JoinedKey = {
  kind: "claim" | "registration";
  id: string;
  activityId: string;
  at: number;
  via: string | null;
};

/**
 * What they took and signed up for, newest first. Two walks down their own
 * (user_id, time, id) indexes, each no longer than a page: never a count, so
 * someone with thousands costs what someone with twenty does. A page starts
 * at its cursor (the row value, which the index seeks to), not past all
 * those before it.
 */
function joinedKeysSql(cursor: boolean) {
  const before = (time: string, id: string) =>
    cursor ? `AND (${time},${id})<(?,?)` : "";
  return `SELECT * FROM (
      SELECT 'claim' AS kind,c.id,c.activity_id AS activityId,c.claimed_at AS at,c.via
        FROM claims c JOIN activities a ON a.id=c.activity_id AND ${LISTED}
        WHERE c.user_id=? ${before("c.claimed_at", "c.id")}
        ORDER BY c.claimed_at DESC,c.id DESC LIMIT ${adminPageSize + 1})
    UNION ALL SELECT * FROM (
      SELECT 'registration' AS kind,r.id,r.activity_id AS activityId,r.registered_at AS at,r.via
        FROM activity_registrations r JOIN activities a ON a.id=r.activity_id AND ${LISTED}
        WHERE r.user_id=? ${before("r.registered_at", "r.id")}
          AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=r.activity_id AND c.user_id=r.user_id)
        ORDER BY r.registered_at DESC,r.id DESC LIMIT ${adminPageSize + 1})
    ORDER BY at DESC,id DESC LIMIT ${adminPageSize + 1}`;
}

async function authorNames(env: ApiBindings, ids: string[]) {
  const rows = await env.DB.prepare(
    `SELECT id,username,display_name AS displayName FROM users
      WHERE id IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify([...new Set(ids)]))
    .all<{ id: string; username: string; displayName: string }>();
  return new Map(
    rows.results.map((row) => [row.id, row.displayName || row.username]),
  );
}

/** 领到: each share with where its money is, and the draws not won. */
export async function listUserJoined(
  env: ApiBindings,
  userId: string,
  cursorText?: string,
): Promise<AdminCursorList<AdminUserJoined>> {
  const cursor = parseCursor(cursorText);
  const own: BindValue[] = [
    userId,
    ...(cursor ? [cursor.createdAt, cursor.id] : []),
  ];
  const { results: keys } = await env.DB.prepare(joinedKeysSql(Boolean(cursor)))
    .bind(...own, ...own)
    .all<JoinedKey>();
  const shown = keys.slice(0, adminPageSize);
  const last = shown.at(-1);
  const nextCursor =
    keys.length > adminPageSize && last
      ? encodeCursor({ createdAt: last.at, id: last.id })
      : null;
  const readAt = Date.now();
  if (!shown.length) return { items: [], nextCursor, readAt };

  const db = createDb(env.DB);
  const claimIds = shown
    .filter((row) => row.kind === "claim")
    .map((row) => row.id);
  const [activityRows, claimRows] = await Promise.all([
    db
      .select()
      .from(activities)
      .where(
        inArray(activities.id, [
          ...new Set(shown.map((row) => row.activityId)),
        ]),
      ),
    claimIds.length
      ? db.select().from(claims).where(inArray(claims.id, claimIds))
      : Promise.resolve([] as ClaimRow[]),
  ]);
  const activityOf = new Map<string, ActivityRow>(
    activityRows.map((row) => [row.id, row]),
  );
  const [summaries, names] = await Promise.all([
    claimSummariesBatch(
      env,
      claimRows.flatMap((claim) => {
        const activity = activityOf.get(claim.activityId);
        return activity ? [{ claim, activity }] : [];
      }),
      { passwords: false },
    ),
    authorNames(
      env,
      activityRows.map((row) => row.authorId),
    ),
  ]);
  return {
    items: shown.flatMap((row): AdminUserJoined[] => {
      const activity = activityOf.get(row.activityId);
      if (!activity) return [];
      const summary = summaries.get(row.id);
      const status =
        row.kind === "registration"
          ? registrationStatus(activity, false)
          : null;
      return [
        {
          id: row.id,
          kind: row.kind,
          at: row.at,
          activity: {
            id: activity.id,
            title: activity.title,
            authorId: activity.authorId,
            authorName: names.get(activity.authorId) ?? "",
            ...(activity.funding === "balance"
              ? { funding: "balance" as const }
              : {}),
            ...activityPointsOf(activity),
          },
          byToken: row.via === "token",
          amount: summary?.amount ?? null,
          payment: summary?.payment ?? null,
          self: summary?.self === true,
          // Without a claim it is never "won".
          result: status === "won" ? null : status,
        },
      ];
    }),
    nextCursor,
    readAt,
  };
}

type MerchantRow = {
  id: string;
  label: string;
  usageStatus: "current" | "legacy";
  mode: "simulation" | "real";
  createdAt: number;
  verification: CredentialVerificationStatus | null;
};

/** 发出: 每周份额 with 额度包, and the merchants, the current one first. */
export async function userSending(
  env: ApiBindings,
  userId: string,
): Promise<AdminUserSending> {
  const user = await env.DB.prepare(
    "SELECT provider,external_id AS externalId FROM users WHERE id=?",
  )
    .bind(userId)
    .first<{ provider: string; externalId: string }>();
  if (!user)
    throw new ActivityError(404, "ADMIN_USER_NOT_FOUND", "未找到用户。");
  const [quota, merchants] = await Promise.all([
    shareQuotaOf(
      env,
      userId,
      isAdministrator(env, user.provider, user.externalId),
    ),
    // Never `merchantView`: it goes on with a payment left half way.
    env.DB.prepare(
      `SELECT m.id,m.label,m.usage_status AS usageStatus,m.mode,m.created_at AS createdAt,
          v.verification_status AS verification
        FROM merchants m
        LEFT JOIN merchant_credentials v ON v.merchant_id=m.id AND v.version=m.credential_version
        WHERE m.author_id=? AND m.kind='author'
        ORDER BY m.usage_status='current' DESC,m.created_at DESC,m.id DESC LIMIT 50`,
    )
      .bind(userId)
      .all<MerchantRow>(),
  ]);
  const states = await merchantStates(
    env,
    merchants.results.map((row) => row.id),
  );
  return {
    quota,
    merchants: merchants.results.map((row) => ({
      id: row.id,
      label: row.label,
      current: row.usageStatus === "current",
      mode: row.mode,
      createdAt: row.createdAt,
      credential: row.verification ?? "unverified",
      stop: states.get(row.id)?.stop ?? null,
    })),
  };
}

/** 令牌: in use first, without the address each was last used from. */
export async function userTokens(
  env: ApiBindings,
  userId: string,
): Promise<{ tokens: AdminUserToken[] }> {
  const tokens = await listPersonalTokens(env, userId);
  return {
    tokens: tokens.map(({ lastUsedIp: _hidden, ...token }) => token),
  };
}
