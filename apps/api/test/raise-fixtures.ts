import { env } from "cloudflare:test";
import {
  type ActivityInput,
  emptyActivityInput,
  type LdcActivityInput,
  type LdcMoney,
  type PublicActivity,
  type RaiseEntry,
  type RaiseInput,
} from "@hb/contracts";
import { expect } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { databaseNow } from "../src/activities/lifecycle";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { readAccount } from "../src/balance/ledger";
import type { ApiBindings } from "../src/env";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import { type Actor, origin, settings } from "./code-fixtures";

// 加注's tests share these (docs/raise-design.md): the two switches, a
// 🐟额红包 of each kind, and one 加注 as the page sends it.

export const bindings: ApiBindings = {
  ...env,
  APP_ORIGIN: origin,
  LDC_TIMED_DRAW_ENABLED: "true",
};

export const switches = (raise = 1, hongbao = 1) =>
  settings({ raise_enabled: raise, hongbao_enabled: hongbao });

export const MONEY = {
  fixed: (total = "4.00", count = 4): LdcMoney => ({
    mode: "fixed",
    totalAmount: total,
    count,
  }),
  random: (total = "4.00", count = 4): LdcMoney => ({
    mode: "random",
    algorithm: "double_mean_v1",
    totalAmount: total,
    count,
  }),
  custom: (...amounts: string[]): LdcMoney => ({ mode: "custom", amounts }),
  draw: (
    total = "4.00",
    count = 4,
    extra: { participantLimit?: number; distributeFullPool?: boolean } = {},
  ): LdcMoney => ({
    mode: "timed_draw",
    algorithm: "double_mean_v1",
    totalAmount: total,
    count,
    participantLimit: null,
    countdownSeconds: 86400,
    distributeFullPool: true,
    ...extra,
  }),
};

export function fish(
  money: LdcMoney,
  extra: Partial<LdcActivityInput> = {},
): ActivityInput {
  const { rewardType: _t, ...base } = emptyActivityInput();
  return {
    ...base,
    title: "加注的红包",
    rewardType: "ldc",
    funding: "balance",
    merchantId: "",
    passwords: ["RaisePassword"],
    allocation:
      money.mode === "random" || money.mode === "timed_draw"
        ? "random"
        : "sequential",
    money,
    allowRaise: true,
    ...extra,
  };
}

export async function draft(author: Actor, input: ActivityInput) {
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
}

/** An opened one, 允许加注 on unless `extra` says otherwise. */
export async function opened(
  author: Actor,
  money: LdcMoney,
  extra: Partial<LdcActivityInput> = {},
) {
  const saved = await draft(author, fish(money, extra));
  return openActivity(bindings, saved.id, author.id, saved.version);
}

/** A claim; what it took, in LDC. */
export async function take(activityId: string, user: Actor) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    password: "RaisePassword",
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result.result === "claimed"
    ? (result.claim.amount ?? null)
    : result.result;
}

export type RaiseFields = Omit<RaiseInput, "requestId"> & {
  requestId?: string;
};

export function request(
  user: Actor | null,
  path: string,
  init: RequestInit = {},
  on: ApiBindings = bindings,
) {
  return app.request(
    `${origin}${path}`,
    {
      ...init,
      headers: {
        ...(user ? { Cookie: user.cookie, "X-CSRF-Token": user.csrf } : {}),
        Origin: origin,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    },
    on,
  );
}

/** POST /api/activities/:id/raises, as the page sends it. */
export async function raise(
  user: Actor,
  activityId: string,
  input: RaiseFields,
  on: ApiBindings = bindings,
) {
  const response = await request(
    user,
    `/api/activities/${activityId}/raises`,
    {
      method: "POST",
      body: JSON.stringify({ requestId: crypto.randomUUID(), ...input }),
    },
    on,
  );
  const body = (await response.json()) as {
    raise: RaiseEntry;
    activity: PublicActivity;
    error?: { code: string; message: string };
  };
  return {
    status: response.status,
    code: body.error?.code,
    message: body.error?.message,
    ...body,
  };
}

/** A 个人令牌 of theirs (docs/personal-token-design.md). */
export async function newToken(user: Actor) {
  const made = await request(user, "/api/me/personal-tokens", {
    method: "POST",
    body: JSON.stringify({ name: "脚本", lifetimeDays: 30 }),
  });
  expect(made.status).toBe(200);
  return (await made.json()) as { token: string };
}

export const account = (user: Actor) => readAccount(bindings, user.id);

type Totals = {
  claimed_count: number;
  total_count: number;
  raise_count: number;
  raise_people: number;
  raised_minor: number;
  raised_shares: number;
  raise_unit_minor: number;
  version: number;
};

export const totals = async (activityId: string) =>
  (await env.DB.prepare(
    `SELECT claimed_count,total_count,raise_count,raise_people,raised_minor,raised_shares,raise_unit_minor,version
    FROM activities WHERE id=?`,
  )
    .bind(activityId)
    .first<Totals>()) as Totals;

/**
 * Its deadline is now, before anything has ended it. A 限时开奖's is fixed
 * as it opens, so its guard is off for this one write.
 */
export async function passDeadline(activityId: string) {
  const guard = "activities_draw_config_immutable";
  const sql = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?",
  )
    .bind(guard)
    .first<string>("sql");
  if (!sql) throw new Error("Missing guard");
  await env.DB.batch([
    env.DB.prepare(`DROP TRIGGER ${guard}`),
    env.DB.prepare(
      `UPDATE activities SET deadline=${databaseNow} WHERE id=?`,
    ).bind(activityId),
    env.DB.prepare(sql),
  ]);
}

/** Its shares in queue order, in 分. */
export const shares = async (activityId: string) =>
  (
    await env.DB.prepare(
      "SELECT amount_minor FROM reward_inventory WHERE activity_id=? ORDER BY position",
    )
      .bind(activityId)
      .all<{ amount_minor: number }>()
  ).results.map((row) => row.amount_minor);

export const lock = async (activityId: string) =>
  env.DB.prepare(
    "SELECT user_id,amount_minor,remaining_minor,status FROM balance_locks WHERE activity_id=?",
  )
    .bind(activityId)
    .first<{
      user_id: string;
      amount_minor: number;
      remaining_minor: number;
      status: string;
    }>();
