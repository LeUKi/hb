import {
  amountToMinor,
  type DrawSummary,
  formatAmount,
  type LdcActivityInput,
  type RegistrationStatus,
  type TimedDrawMoney,
} from "@hb/contracts";
import { and, eq } from "drizzle-orm";
import { createDb } from "../db/client";
import { activityRegistrations } from "../db/schema";
import type { ApiBindings } from "../env";
import type { ActivityRow } from "./storage";

export type RegistrationRow = typeof activityRegistrations.$inferSelect;

export function timedDrawMoney(row: ActivityRow): TimedDrawMoney | null {
  if (row.rewardType !== "ldc") return null;
  const money = (JSON.parse(row.config) as LdcActivityInput).money;
  return money.mode === "timed_draw" ? money : null;
}

/**
 * What a 限时开奖 draws: the pool and 名额 it opened with, and every 加注 on
 * them (docs/raise-design.md §4.7).
 */
export function drawMoney(row: ActivityRow): TimedDrawMoney | null {
  const money = timedDrawMoney(row);
  if (!money || row.raiseCount === 0) return money;
  return {
    ...money,
    totalAmount: formatAmount(
      amountToMinor(money.totalAmount) + row.raisedMinor,
    ),
    count: money.count + row.raisedShares,
  };
}

export function drawSummary(
  row: ActivityRow,
  exact = true,
): DrawSummary | undefined {
  const money = timedDrawMoney(row);
  if (!money) return undefined;
  const state = row.drawState ?? "waiting";
  return {
    state:
      state === "waiting" && row.deadline !== null && row.deadline <= Date.now()
        ? "settling"
        : state,
    deadlineAt:
      row.deadline === null ? null : new Date(row.deadline).toISOString(),
    closedAt:
      row.drawClosedAt === null
        ? null
        : new Date(row.drawClosedAt).toISOString(),
    reason: row.drawReason,
    registeredCount: exact ? row.registeredCount : null,
    winnerCount:
      exact && (state === "completed" || state === "empty")
        ? row.claimedCount
        : null,
    ...(exact ? { participantLimit: money.participantLimit } : {}),
  };
}

/**
 * Whether a page's read has this 红包's object bring it up to date first: a
 * draw past its close and not drawn yet (its alarm lost, or late). Any other
 * has nothing to be brought up to, and its readers would only take turns in
 * the line its sign-ups wait in.
 */
export function drawBehind(row: ActivityRow, now = Date.now()) {
  return (
    row.drawState === "settling" ||
    (row.drawState === "waiting" &&
      (row.endedAt !== null || (row.deadline !== null && row.deadline <= now)))
  );
}

export async function findRegistration(
  env: ApiBindings,
  activityId: string,
  userId: string,
) {
  return createDb(env.DB)
    .select()
    .from(activityRegistrations)
    .where(
      and(
        eq(activityRegistrations.activityId, activityId),
        eq(activityRegistrations.userId, userId),
      ),
    )
    .get();
}

export function registrationStatus(
  row: ActivityRow,
  hasClaim: boolean,
): RegistrationStatus {
  if (row.drawState === "completed" || row.drawState === "empty")
    return hasClaim ? "won" : "not_won";
  return row.drawState === "settling" ||
    (row.deadline !== null && row.deadline <= Date.now())
    ? "drawing"
    : "registered";
}
