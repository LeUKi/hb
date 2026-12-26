import { env } from "cloudflare:test";
import type {
  AdminSettingsSummary,
  AttemptRateLimitsResponse,
  BalanceSettings,
  JudgeSettings,
  ShareQuotaSettings,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { sha256Hex } from "../src/security/crypto";

// 网站设置 (redesign/07 §10): the list of groups, and that a save which
// changes nothing leaves no version and nothing in 操作记录.

const origin = "https://hb.example.com";
let headers: Record<string, string>;

const call = (method: string, path: string, body?: unknown) =>
  app.request(
    `${origin}/api/admin/${path}`,
    {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    {
      ...env,
      APP_ORIGIN: origin,
      ADMIN_LINUX_DO_IDS: "980001",
    } satisfies ApiBindings,
  );

async function read<T>(path: string) {
  const response = await call("GET", path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

const changes = async (table: string) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{
      count: number;
    }>()
  )?.count;

beforeEach(async () => {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  const db = createDb(env.DB);
  await db
    .insert(users)
    .values({
      id,
      externalId: "980001",
      username: "settingsadmin",
      displayName: "Settings test",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const user = await env.DB.prepare(
    "SELECT id FROM users WHERE external_id='980001'",
  ).first<{ id: string }>();
  await db.insert(sessions).values({
    tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
    userId: user?.id ?? id,
    csrfToken: csrf,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
  });
  headers = {
    Origin: origin,
    Cookie: `hb_session=${token}`,
    "X-CSRF-Token": csrf,
    "Content-Type": "application/json",
  };
});

describe("网站设置", () => {
  it("says how each group stands, as each group reads itself", async () => {
    const now = await read<AdminSettingsSummary>("settings");
    const { config } = await read<AttemptRateLimitsResponse>("rate-limits");
    const balance = await read<{ settings: BalanceSettings }>(
      "balance/settings",
    );
    const quota = await read<{ settings: ShareQuotaSettings }>(
      "share-quota/settings",
    );
    expect(now).toEqual({
      balance: balance.settings,
      platformApp: null,
      attempts: {
        homeIntervalSeconds: config.homeIntervalSeconds,
        activityIntervalSeconds: config.activityIntervalSeconds,
      },
      shareQuota: quota.settings,
      noticePace: expect.objectContaining({ anyGapSeconds: 20 }),
      mini: { noticesOn: false, sendOn: false, board: 0 },
      personalTokens: { enabled: true },
      judge: {
        enabled: expect.any(Boolean),
        networkEnabled: expect.any(Boolean),
      },
      points: { enabled: expect.any(Boolean) },
    });
  });

  it("keeps the version and writes nothing down when a save changes nothing", async () => {
    const { config } = await read<AttemptRateLimitsResponse>("rate-limits");
    const limits = {
      homeIntervalSeconds: config.homeIntervalSeconds,
      activityIntervalSeconds: config.activityIntervalSeconds,
    };
    const { settings: balance } = await read<{ settings: BalanceSettings }>(
      "balance/settings",
    );
    const { version, updatedAt: _, ...fish } = balance;
    const { settings: quota } = await read<{ settings: ShareQuotaSettings }>(
      "share-quota/settings",
    );
    const { version: quotaVersion, updatedAt: __, ...shares } = quota;

    const same = await call("PATCH", "rate-limits", {
      expectedVersion: config.version,
      ...limits,
    });
    expect(same.status).toBe(200);
    expect(
      ((await same.json()) as AttemptRateLimitsResponse).config.version,
    ).toBe(config.version);
    const sameFish = await call("PATCH", "balance/settings", {
      expectedVersion: version,
      ...fish,
    });
    expect(sameFish.status).toBe(200);
    expect(await sameFish.json()).toMatchObject({ settings: { version } });
    const sameShares = await call("PUT", "share-quota/settings", {
      expectedVersion: quotaVersion,
      ...shares,
    });
    expect(sameShares.status).toBe(200);
    expect(await sameShares.json()).toMatchObject({
      settings: { version: quotaVersion },
    });
    const { settings: judge } = await read<{ settings: JudgeSettings }>(
      "judge/settings",
    );
    const { version: judgeVersion, updatedAt: ___, ...limitsOfJudge } = judge;
    // The migrations write their own.
    const judgeChanges = await changes("judge_setting_changes");
    const sameJudge = await call("PUT", "judge/settings", {
      expectedVersion: judgeVersion,
      ...limitsOfJudge,
    });
    expect(sameJudge.status).toBe(200);
    expect(await sameJudge.json()).toMatchObject({
      settings: { version: judgeVersion },
    });
    expect(await changes("judge_setting_changes")).toBe(judgeChanges);
    for (const table of [
      "attempt_rate_limit_changes",
      "balance_setting_changes",
      "share_quota_setting_changes",
    ])
      expect(await changes(table), table).toBe(0);
  });

  it("still refuses the same values against a version passed since", async () => {
    // 转出 turned off and on again meanwhile: as it was, two versions on.
    const { settings: before } = await read<{ settings: BalanceSettings }>(
      "balance/settings",
    );
    const { version: seen, updatedAt: _at, ...fish } = before;
    for (const [expectedVersion, withdrawEnabled] of [
      [seen, !fish.withdrawEnabled],
      [seen + 1, fish.withdrawEnabled],
    ] as const)
      expect(
        (
          await call("PATCH", "balance/settings", {
            ...fish,
            withdrawEnabled,
            expectedVersion,
          })
        ).status,
      ).toBe(200);
    const late = await call("PATCH", "balance/settings", {
      ...fish,
      expectedVersion: seen,
    });
    expect(late.status).toBe(409);
    expect(await changes("balance_setting_changes")).toBe(2);
    const { settings: judge } = await read<{ settings: JudgeSettings }>(
      "judge/settings",
    );
    const { version: judgeSeen, updatedAt: _judgeAt, ...limits } = judge;
    expect(
      (
        await call("PUT", "judge/settings", {
          ...limits,
          expectedVersion: judgeSeen + 1,
        })
      ).status,
    ).toBe(409);
    const { config } = await read<AttemptRateLimitsResponse>("rate-limits");
    const { settings } = await read<{ settings: ShareQuotaSettings }>(
      "share-quota/settings",
    );
    const { version, updatedAt: _, ...shares } = settings;
    expect(
      (
        await call("PATCH", "rate-limits", {
          expectedVersion: config.version + 1,
          homeIntervalSeconds: config.homeIntervalSeconds,
          activityIntervalSeconds: config.activityIntervalSeconds,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call("PUT", "share-quota/settings", {
          expectedVersion: version + 1,
          ...shares,
        })
      ).status,
    ).toBe(409);
  });
});
