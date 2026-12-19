import type { MerchantPayment, PaymentState } from "@hb/contracts";
import { eq, inArray } from "drizzle-orm";
import { createDb } from "../db/client";
import { activities, claims, paymentTasks, users } from "../db/schema";
import type { ApiBindings } from "../env";
import { conversionOffer, readConversionTerms } from "./convert";
import {
  conversionsOfClaims,
  paymentConversion,
  shownPayment,
} from "./current";
import {
  heldForRecipient,
  recipientRejections,
  resendDeadline,
} from "./resend-rules";

// How a payment stands, as its sender's lists and 付款详情 show it
// (docs/claim-convert-design.md §7, §9).

/** A payment as read from payment_tasks. */
export type StandingRow = {
  id: string;
  claimId: string | null;
  status: PaymentState;
  reason: string | null;
  sendBlockReason: string | null;
  confirmedAt: number | null;
  conversionId: string | null;
  supersededAt: number | null;
};

/** The same, from a raw row of payment_tasks. */
export function standingRow(row: {
  id: string;
  claim_id: string | null;
  status: PaymentState;
  reason: string | null;
  send_block_reason: string | null;
  confirmed_at: number | null;
  conversion_id: string | null;
  superseded_at: number | null;
}): StandingRow {
  return {
    id: row.id,
    claimId: row.claim_id,
    status: row.status,
    reason: row.reason,
    sendBlockReason: row.send_block_reason,
    confirmedAt: row.confirmed_at,
    conversionId: row.conversion_id,
    supersededAt: row.superseded_at,
  };
}

type Standing = Pick<
  MerchantPayment,
  | "status"
  | "reason"
  | "confirmedAt"
  | "resendUntil"
  | "convertsAfter"
  | "conversion"
>;

const iso = (value: number | null) =>
  value === null ? null : new Date(value).toISOString();

/**
 * Those of `tasks` stopped for want of the claimant's Credit account: until
 * when they may be sent again, and whether 转入🐟额 follows by itself.
 */
async function heldStandings(env: ApiBindings, taskIds: string[], now: number) {
  const standings = new Map<
    string,
    { resendUntil: number | null; converts: boolean }
  >();
  if (!taskIds.length) return standings;
  const found = await createDb(env.DB)
    .select({
      task: paymentTasks,
      convertToBalance: activities.convertToBalance,
      funding: activities.funding,
      claimantActive: users.active,
    })
    .from(paymentTasks)
    .innerJoin(claims, eq(claims.id, paymentTasks.claimId))
    .innerJoin(activities, eq(activities.id, claims.activityId))
    .innerJoin(users, eq(users.id, claims.userId))
    .where(inArray(paymentTasks.id, taskIds));
  const held = found.filter(({ task }) => heldForRecipient(task));
  const [rejections, terms] = await Promise.all([
    recipientRejections(
      env,
      held.map(({ task }) => task.id),
    ),
    held.some((row) => row.convertToBalance) ? readConversionTerms(env) : null,
  ]);
  for (const { task, claimantActive, ...activity } of held) {
    const refused = rejections.get(task.id);
    standings.set(task.id, {
      resendUntil: resendDeadline(task, refused, now),
      converts:
        refused !== undefined &&
        conversionOffer({ task, activity, claimantActive }, terms) !== null,
    });
  }
  return standings;
}

/** Each payment's standing, by id; a page with nothing held or converted reads nothing. */
export async function paymentStandings(
  env: ApiBindings,
  rows: StandingRow[],
  now = Date.now(),
): Promise<Map<string, Standing>> {
  const [held, conversions] = await Promise.all([
    heldStandings(
      env,
      rows
        .filter(
          (row) =>
            row.status === "attention" &&
            row.sendBlockReason === "recipient" &&
            row.conversionId === null,
        )
        .map((row) => row.id),
      now,
    ),
    conversionsOfClaims(
      env,
      rows.flatMap((row) =>
        row.claimId !== null &&
        (row.conversionId !== null || row.supersededAt !== null)
          ? [row.claimId]
          : [],
      ),
    ),
  ]);
  return new Map(
    rows.map((row) => {
      const conversion =
        row.claimId === null ? undefined : conversions.get(row.claimId);
      const own = held.get(row.id);
      const shown =
        own?.converts && own.resendUntil === null
          ? // The choice is over: the payments job converts it.
            { status: "pending" as const, reason: null, confirmedAt: null }
          : shownPayment(row, conversion);
      return [
        row.id,
        {
          status: shown.status,
          reason: shown.reason,
          confirmedAt: iso(shown.confirmedAt),
          ...(own?.resendUntil
            ? { resendUntil: new Date(own.resendUntil).toISOString() }
            : {}),
          ...(own?.converts ? { convertsAfter: true as const } : {}),
          ...(conversion
            ? { conversion: paymentConversion(conversion, row.id) }
            : {}),
        },
      ];
    }),
  );
}
