import { env } from "cloudflare:test";
import {
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminCursorList,
  type AdminSettingKind,
} from "@hb/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { type Actor, actor, bindings, origin } from "./code-fixtures";

// 网站管理 · 操作记录 (redesign/07 §10): its 类型 by kind and by group, its
// search over what was changed, the days, and that every setting kept in a
// change reaches the page with a name.

let admin: Actor;
let adminEnv: ApiBindings;

beforeAll(async () => {
  admin = await actor();
  adminEnv = { ...bindings, ADMIN_LINUX_DO_IDS: admin.externalId };
});

async function audit(query: Record<string, string> = {}) {
  const response = await app.request(
    `${origin}/api/admin/audit?${new URLSearchParams(query)}`,
    { headers: { Cookie: admin.cookie } },
    adminEnv,
  );
  return {
    status: response.status,
    body: (await response.json()) as AdminCursorList<AdminAuditEntry>,
  };
}

/** A settings change as its table keeps it, at `at`. */
const changed = (
  table: string,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  at: number,
) =>
  env.DB.prepare(
    `INSERT INTO ${table} (id,actor_user_id,previous_version,next_version,previous,next,created_at)
     VALUES (?,?,?,?,?,?,?)`,
  )
    .bind(
      crypto.randomUUID(),
      admin.id,
      at,
      at + 1,
      JSON.stringify(previous),
      JSON.stringify(next),
      at,
    )
    .run();

/** A 施工 item and one move on it, as their tables keep them. */
async function moved(
  action: string,
  title: string,
  reason: string | null,
  at: number,
) {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO roadmap_items (id,status,title,detail,author_id,votes,hidden,created_at,updated_at)
       VALUES (?,'request',?,'',?,0,0,?,?)`,
    ).bind(id, title, admin.id, at, at),
    env.DB.prepare(
      `INSERT INTO roadmap_changes (id,actor_user_id,item_id,action,title,reason,created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).bind(crypto.randomUUID(), admin.id, id, action, title, reason, at),
  ]);
  return id;
}

const DAY = 86_400_000;
// 2026-10-10 00:00 in Beijing.
const day = Date.parse("2026-10-09T16:00:00Z");

const judge = {
  enabled: true,
  dailyOpenLimit: 3,
  dailyOpenLimitPlus: 30,
  dailyDeployLimit: 5,
  dailyDeployLimitPlus: 10,
  monthlyLimit: 1000,
};
const balance = {
  topupEnabled: true,
  withdrawEnabled: true,
  hongbaoEnabled: true,
  topupFeePercent: 12,
  withdrawFeePercent: 12,
  withdrawMaxMinor: 2000,
};

describe("操作记录", () => {
  it("takes one kind, a group or several, and refuses a kind there is not", async () => {
    await changed("judge_setting_changes", judge, judge, day);
    await changed("balance_setting_changes", balance, balance, day + 1);
    await env.DB.prepare(
      `INSERT INTO attempt_rate_limit_changes (id,actor_user_id,previous_version,next_version,
        previous_home_interval_seconds,home_interval_seconds,
        previous_activity_interval_seconds,activity_interval_seconds,created_at)
       VALUES (?,?,1,2,8,5,3,3,?)`,
    )
      .bind(crypto.randomUUID(), admin.id, day + 2)
      .run();
    await moved("start", "深色模式", null, day + 3);
    const kinds = async (type?: string) => {
      const { body } = await audit({
        ...(type ? { type } : {}),
        from: String(day),
        to: String(day + DAY - 1),
      });
      expect(body.total).toBe(body.items.length);
      return body.items.map((entry) => entry.type);
    };
    expect(await kinds()).toEqual([
      "roadmap",
      "attempt_rate_limits",
      "balance_settings",
      "judge_settings",
    ]);
    expect(await kinds("all")).toHaveLength(4);
    expect(await kinds("settings")).toEqual([
      "attempt_rate_limits",
      "balance_settings",
      "judge_settings",
    ]);
    expect(await kinds("judge_settings")).toEqual(["judge_settings"]);
    expect(await kinds("roadmap,judge_settings")).toEqual([
      "roadmap",
      "judge_settings",
    ]);
    expect(await kinds("stops")).toEqual([]);
    expect((await audit({ type: "settings,nothing" })).status).toBe(400);
  });

  it("finds a change by the setting it moved, by a title or a reason, and by a kind's own name", async () => {
    const at = day + 2 * DAY;
    await changed(
      "judge_setting_changes",
      { ...judge, networkEnabled: false },
      { ...judge, networkEnabled: true },
      at,
    );
    await changed(
      "judge_setting_changes",
      { ...judge, networkEnabled: true },
      { ...judge, networkEnabled: true, monthlyLimit: 2000 },
      at + 1,
    );
    const itemId = await moved(
      "decline",
      "红包能换封面",
      "先不做图片上传",
      at + 2,
    );
    const found = async (q: string) =>
      (await audit({ q, from: String(at), to: String(at + DAY - 1) })).body;
    // 联网 is one of the two changes: the other only has it on both sides.
    const network = await found("联网");
    expect(network.total).toBe(1);
    expect(network.items[0]).toMatchObject({
      type: "judge_settings",
      before: { networkEnabled: false },
      after: { networkEnabled: true },
    });
    expect((await found("每月判定器上限")).items[0]?.after.monthlyLimit).toBe(
      2000,
    );
    expect((await found("判定器设置")).total).toBe(2);
    for (const q of ["换封面", "图片上传", "不做", itemId])
      expect((await found(q)).items.map((entry) => entry.type)).toEqual([
        "roadmap",
      ]);
    // A whole title: longer than any pattern D1 takes for LIKE (50 bytes).
    const title = "站长改过的需求标题写得很长很长，超过十七个汉字 Dark mode";
    await moved("edit", title, null, at + 3);
    for (const q of [title, title.toUpperCase()])
      expect((await found(q)).total).toBe(1);
    // As typed, not as a pattern.
    expect((await found("%")).total).toBe(0);
    expect((await found("没有这样的事")).items).toEqual([]);
  });

  it("goes on a page at a time over several kinds, the count from the first", async () => {
    const at = day + 5 * DAY;
    for (let n = 0; n < 23; n += 1)
      await changed(
        n % 2 ? "judge_setting_changes" : "balance_setting_changes",
        n % 2 ? judge : balance,
        n % 2 ? judge : balance,
        at + Math.floor(n / 2),
      );
    const range = { from: String(at), to: String(at + DAY - 1) };
    const first = await audit(range);
    expect(first.body.items).toHaveLength(20);
    expect(first.body.total).toBe(23);
    const second = await audit({
      ...range,
      cursor: String(first.body.nextCursor),
    });
    expect(second.body.items).toHaveLength(3);
    expect(second.body.nextCursor).toBeNull();
    const ids = [...first.body.items, ...second.body.items].map(
      (entry) => entry.id,
    );
    expect(new Set(ids).size).toBe(23);
  });

  it("shows every setting its changes keep, each with a name", async () => {
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await app.request(
        `${origin}/api/admin/${path}`,
        {
          method,
          headers: {
            Cookie: admin.cookie,
            Origin: origin,
            "Content-Type": "application/json",
            "X-CSRF-Token": admin.csrf,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        adminEnv,
      );
      const read = (await response.json()) as {
        settings: Record<string, unknown> & { version: number };
      };
      expect(response.status, JSON.stringify(read)).toBe(200);
      return read.settings;
    };
    const {
      version,
      updatedAt: _at,
      ...now
    } = await call("GET", "judge/settings");
    await call("PUT", "judge/settings", {
      ...now,
      networkEnabled: !now.networkEnabled,
      expectedVersion: version,
    });
    const quota = await call("GET", "share-quota/settings");
    const { version: quotaVersion, updatedAt: _quotaAt, ...shares } = quota;
    await call("PUT", "share-quota/settings", {
      ...shares,
      enabled: !shares.enabled,
      expectedVersion: quotaVersion,
    });
    const money = await call("GET", "balance/settings");
    await call("PATCH", "balance/settings", {
      topupEnabled: money.topupEnabled,
      withdrawEnabled: money.withdrawEnabled,
      topupFeePercent: money.topupFeePercent,
      withdrawFeePercent: money.withdrawFeePercent,
      withdrawMaxMinor: money.withdrawMaxMinor,
      raiseEnabled: !money.raiseEnabled,
      expectedVersion: money.version,
    });
    const tables: [Exclude<AdminSettingKind, "attempt_rate_limits">, string][] =
      [
        ["judge_settings", "judge_setting_changes"],
        ["share_quota_settings", "share_quota_setting_changes"],
        ["balance_settings", "balance_setting_changes"],
      ];
    for (const [type, table] of tables) {
      const kept = JSON.parse(
        (await env.DB.prepare(
          `SELECT next FROM ${table} ORDER BY created_at DESC, id DESC LIMIT 1`,
        ).first<string>("next")) ?? "{}",
      ) as Record<string, unknown>;
      const entry = (await audit({ type })).body.items[0];
      const shown = Object.keys(entry?.after ?? {});
      // The allowlist's ids are shown as how many there are.
      const names = Object.keys(kept).map((key) =>
        key === "allowlist" ? "allowlistCount" : key,
      );
      expect(names.length).toBeGreaterThan(4);
      expect(names.filter((key) => !shown.includes(key))).toEqual([]);
      expect(
        shown.filter((key) => !(key in ADMIN_SETTING_LABELS[type])),
      ).toEqual([]);
    }
  });
});
