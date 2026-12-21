import type { RosterPreviewPerson } from "@hb/contracts";
import { and, asc, desc, eq, max } from "drizzle-orm";
import { createDb } from "../db/client";
import {
  activityRaises,
  activityRegistrations,
  claims,
  rewardInventory,
  users,
} from "../db/schema";
import type { ApiBindings } from "../env";
import type { ActivityRow } from "./storage";

const size = 5;

/**
 * Up to five people for the 名单入口 (docs/redesign/05 §4), read with the
 * 红包 itself so the faces and the numbers above them always match: the
 * latest claims; while a draw is open, the latest sign-ups (the 报名名单);
 * once it is drawn, the biggest prizes, in the 中奖名单's order.
 */
export async function rosterPreview(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<RosterPreviewPerson[]> {
  if (activity.openedAt === null) return [];
  const db = createDb(env.DB);
  const person = {
    username: users.username,
    displayName: users.displayName,
    avatarUrl: users.avatarUrl,
  };
  // Read newest first off (activity_id, registered_at, id), migration 0075:
  // five rows, not every sign-up sorted (sweep 2026-11-21).
  if (activity.drawState && activity.drawState !== "completed")
    return db
      .select({ id: activityRegistrations.id, ...person })
      .from(activityRegistrations)
      .innerJoin(users, eq(users.id, activityRegistrations.userId))
      .where(eq(activityRegistrations.activityId, activity.id))
      .orderBy(
        desc(activityRegistrations.registeredAt),
        desc(activityRegistrations.id),
      )
      .limit(size);
  if (activity.drawState === "completed") {
    // The prize decides the order, so every winner is sorted; the five are
    // picked first and only they look up a user, not all of up to 1,000
    // winners (sweep 2026-11-21). Every claim has its user (a foreign key),
    // so the join drops none; it keeps no order, hence the outer ORDER BY.
    const top = db
      .select({
        id: claims.id,
        userId: claims.userId,
        amount: rewardInventory.amountMinor,
        at: claims.claimedAt,
      })
      .from(claims)
      .leftJoin(
        rewardInventory,
        and(
          eq(rewardInventory.activityId, claims.activityId),
          eq(rewardInventory.id, claims.inventoryId),
        ),
      )
      .where(eq(claims.activityId, activity.id))
      .orderBy(
        desc(rewardInventory.amountMinor),
        asc(claims.claimedAt),
        asc(claims.id),
      )
      .limit(size)
      .as("top");
    return db
      .select({ id: top.id, ...person })
      .from(top)
      .innerJoin(users, eq(users.id, top.userId))
      .orderBy(desc(top.amount), asc(top.at), asc(top.id));
  }
  return db
    .select({ id: claims.id, ...person })
    .from(claims)
    .innerJoin(users, eq(users.id, claims.userId))
    .where(eq(claims.activityId, activity.id))
    .orderBy(desc(claims.claimedAt), desc(claims.id))
    .limit(size);
}

/** How far back the 加注名单入口's faces look (docs/raise-design.md §3.1). */
const RAISES_LOOKED_AT = 30;

/**
 * Up to three who added to it lately, newest first, for the 加注名单入口:
 * the last 30 加注 off (activity_id, seq), one face per person.
 */
export async function raiseFaces(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<RosterPreviewPerson[]> {
  if (activity.raiseCount === 0) return [];
  const db = createDb(env.DB);
  const latest = db
    .select({ userId: activityRaises.userId, seq: activityRaises.seq })
    .from(activityRaises)
    .where(eq(activityRaises.activityId, activity.id))
    .orderBy(desc(activityRaises.seq))
    .limit(RAISES_LOOKED_AT)
    .as("latest");
  const people = db
    .select({ userId: latest.userId, last: max(latest.seq).as("last") })
    .from(latest)
    .groupBy(latest.userId)
    .orderBy(desc(max(latest.seq)))
    .limit(3)
    .as("people");
  return db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatarUrl: users.avatarUrl,
    })
    .from(people)
    .innerJoin(users, eq(users.id, people.userId))
    .orderBy(desc(people.last));
}
