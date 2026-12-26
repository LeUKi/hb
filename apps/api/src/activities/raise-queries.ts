// 加注 as read (docs/raise-design.md §7): a 红包's 加注名单, oldest first, and
// one's own 加注, newest first; each a page of 20 off its own index.
import {
  formatAmount,
  type MyRaise,
  type ProofRaise,
  type RaiseEntry,
} from "@hb/contracts";
import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import { createDb } from "../db/client";
import { activities, activityRaises, users } from "../db/schema";
import type { ApiBindings } from "../env";
import { activityNotFound, invalidActivity } from "./errors";
import { hidesRaises } from "./raise-rules";
import { activityStatus } from "./service";
import { type ActivityRow, findActivity } from "./storage";

const PAGE_SIZE = 20;

export type RaiseRow = typeof activityRaises.$inferSelect;

/** Who made it, as the users row has them. */
export type RaiseMaker = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

const makerColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
};

export function raiseEntry(row: RaiseRow, maker: RaiseMaker): RaiseEntry {
  return {
    id: row.id,
    seq: row.seq,
    kind: row.kind,
    at: row.createdAt,
    user: {
      id: maker.id,
      username: maker.username,
      name: maker.displayName,
      avatar: maker.avatarUrl,
    },
    amount: formatAmount(row.amountMinor),
    shares: row.shareCount,
    ...(row.unitMinor !== null ? { unit: formatAmount(row.unitMinor) } : {}),
    claimedBefore: row.claimedBefore,
    ...(row.commitment !== null ? { commitment: row.commitment } : {}),
  };
}

/** One on a 模糊 红包 as others see it: who, which kind and when (§2). */
export function withoutNumbers(entry: RaiseEntry): RaiseEntry {
  const {
    amount: _amount,
    shares: _shares,
    unit: _unit,
    claimedBefore: _claimedBefore,
    ...rest
  } = entry;
  return rest;
}

/** GET /api/activities/:id/raises: the numbers of a 模糊 one for its sender only. */
export async function listActivityRaises(
  env: ApiBindings,
  activityId: string,
  viewerId?: string,
  cursor?: string,
): Promise<{ items: RaiseEntry[]; nextCursor: string | null }> {
  // The cursor is the last 第几笔 read, which the 名单 shows anyway.
  if (cursor !== undefined && !/^[1-9]\d{0,2}$/.test(cursor))
    invalidActivity("分页标识无效");
  const activity = await findActivity(env, activityId);
  // A draft too, as the 领取名单 (05 §5): it has none.
  if (!activity) activityNotFound();
  if (activity.raiseCount === 0) return { items: [], nextCursor: null };
  const hidden = hidesRaises(activity) && activity.authorId !== viewerId;
  const rows = await createDb(env.DB)
    .select({ raise: activityRaises, maker: makerColumns })
    .from(activityRaises)
    .innerJoin(users, eq(users.id, activityRaises.userId))
    .where(
      and(
        eq(activityRaises.activityId, activityId),
        gt(activityRaises.seq, Number(cursor ?? 0)),
      ),
    )
    .orderBy(asc(activityRaises.seq))
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map(({ raise, maker }) => {
      const entry = raiseEntry(raise, maker);
      return hidden ? withoutNumbers(entry) : entry;
    }),
    nextCursor: rows.length > PAGE_SIZE && last ? String(last.raise.seq) : null,
  };
}

/**
 * Every 加注 the 红包 had when its row was read, in order, for its 开奖证明:
 * one written since is in the next read, with the totals it made.
 */
export async function proofRaiseRows(env: ApiBindings, row: ActivityRow) {
  if (row.raiseCount === 0) return [];
  const rows = await createDb(env.DB)
    .select({ raise: activityRaises, maker: makerColumns })
    .from(activityRaises)
    .innerJoin(users, eq(users.id, activityRaises.userId))
    .where(
      and(
        eq(activityRaises.activityId, row.id),
        lte(activityRaises.seq, row.raiseCount),
      ),
    )
    .orderBy(asc(activityRaises.seq));
  if (rows.length !== row.raiseCount)
    throw new Error("Raise records are inconsistent");
  return rows;
}

/**
 * One in GET /api/activities/:id/proof. `numbers`: not while a 模糊 红包
 * runs; `over`: a batch's secret and the amounts filled in, at the end.
 */
export function proofRaise(
  { raise, maker }: { raise: RaiseRow; maker: RaiseMaker },
  { numbers, over }: { numbers: boolean; over: boolean },
): ProofRaise {
  const { id, seq, kind, at, user, commitment } = raiseEntry(raise, maker);
  return {
    id,
    seq,
    kind,
    at,
    user,
    ...(numbers
      ? {
          amountMinor: raise.amountMinor,
          shares: raise.shareCount,
          claimedBefore: raise.claimedBefore,
          totalBefore: raise.totalBefore,
        }
      : {}),
    ...(commitment !== undefined ? { commitment } : {}),
    ...(over && raise.secret !== null ? { secret: raise.secret } : {}),
    ...(over && raise.amounts !== null
      ? { amounts: JSON.parse(raise.amounts) as number[] }
      : {}),
  };
}

function mineCursor(value: string | undefined) {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(atob(value)) as { time: number; id: string };
    if (
      Number.isSafeInteger(parsed.time) &&
      typeof parsed.id === "string" &&
      /^[a-f0-9-]{36}$/i.test(parsed.id)
    )
      return parsed;
  } catch {
    // Falls through to the error below.
  }
  invalidActivity("分页标识无效");
}

/** GET /api/me/raises (红包记录 · 我加注的): one line each, not one per 红包. */
export async function listMyRaises(
  env: ApiBindings,
  userId: string,
  cursor?: string,
): Promise<{ items: MyRaise[]; nextCursor: string | null }> {
  const before = mineCursor(cursor);
  const rows = await createDb(env.DB)
    .select({
      raise: activityRaises,
      activity: activities,
      author: makerColumns,
    })
    .from(activityRaises)
    // An opened 红包 is never deleted, so every 加注 still has its own.
    .innerJoin(activities, eq(activities.id, activityRaises.activityId))
    .innerJoin(users, eq(users.id, activities.authorId))
    .where(
      and(
        eq(activityRaises.userId, userId),
        before
          ? sql`(${activityRaises.createdAt},${activityRaises.id})<(${before.time},${before.id})`
          : undefined,
      ),
    )
    .orderBy(desc(activityRaises.createdAt), desc(activityRaises.id))
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1)?.raise;
  return {
    items: page.map(({ raise, activity, author }) => ({
      id: raise.id,
      seq: raise.seq,
      kind: raise.kind,
      at: raise.createdAt,
      amount: formatAmount(raise.amountMinor),
      shares: raise.shareCount,
      activity: {
        id: activity.id,
        title: activity.title,
        status: activityStatus(activity),
        participationMode: activity.participationMode,
        author,
      },
    })),
    nextCursor:
      rows.length > PAGE_SIZE && last
        ? btoa(JSON.stringify({ time: last.createdAt, id: last.id }))
        : null,
  };
}
