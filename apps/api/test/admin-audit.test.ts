import { env } from "cloudflare:test";
import {
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminAuditKind,
  type AdminCursorList,
  type AdminSettingKind,
  adminAuditKindsOf,
  type MiniBoardEntry,
} from "@hb/contracts";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { savePlatformApp } from "../src/balance/platform-app";
import type { ApiBindings } from "../src/env";
import { type Actor, actor, bindings, origin } from "./code-fixtures";

// 网站管理 · 操作记录 (redesign/07 §10): its 类型 by kind and by group, its
// search over what was changed, the days, what it reads from other ledgers,
// that every setting kept in a change reaches the page with a name, and that
// each kind is read by an index.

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

/** One row, its columns the keys. */
const insert = (table: string, row: Record<string, string | number | null>) => {
  const columns = Object.keys(row);
  return env.DB.prepare(
    `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  )
    .bind(...Object.values(row))
    .run();
};

/** The same of a kind that shares setting_changes. */
const kept = (
  kind: AdminSettingKind,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  at: number,
) =>
  insert("setting_changes", {
    id: crypto.randomUUID(),
    kind,
    actor_user_id: admin.id,
    previous_version: 1,
    next_version: 2,
    previous: JSON.stringify(previous),
    next: JSON.stringify(next),
    created_at: at,
  });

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
      type Settings = Record<string, unknown> & { version: number };
      const read = (await response.json()) as {
        settings: Settings;
        pace?: Settings;
      };
      expect(response.status, JSON.stringify(read)).toBe(200);
      return read.pace ?? read.settings;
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
    for (const [type, table] of [
      ["judge_settings", "judge_setting_changes"],
      ["share_quota_settings", "share_quota_setting_changes"],
      ["balance_settings", "balance_setting_changes"],
    ] as const) {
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

    // Those that share one table: each save keeps all of its settings, and
    // all of them have a name.
    const pace = await call("GET", "notifications/pace");
    await call("PATCH", "notifications/pace", {
      anyGapSeconds: Number(pace.anyGapSeconds) + 1,
      samePersonGapSeconds: pace.samePersonGapSeconds,
      linuxDoDailyCap: pace.linuxDoDailyCap,
      cloudflareMonthlyCap: pace.cloudflareMonthlyCap,
      expectedVersion: pace.version,
    });
    const mini = await call("GET", "mini");
    await call("PATCH", "mini", {
      noticesOn: !mini.noticesOn,
      kinds: mini.kinds,
      sendOn: mini.sendOn,
      board: mini.board,
      expectedVersion: mini.version,
    });
    const tokens = await call("GET", "personal-tokens");
    await call("PATCH", "personal-tokens/settings", {
      enabled: !tokens.enabled,
      expectedVersion: tokens.version,
    });
    const points = await call("GET", "points");
    await call("PATCH", "points/settings", {
      enabled: !points.enabled,
      version: points.version,
    });
    const secret = "platform-secret-key";
    const made = await savePlatformApp(adminEnv, admin.id, {
      requestId: crypto.randomUUID(),
      label: "🐟额",
      clientId: "hb_audit_platform",
      secret,
    });
    for (const type of [
      "platform_app",
      "notice_settings",
      "mini_settings",
      "personal_token_settings",
      "points_settings",
    ] as const) {
      const { items } = (await audit({ type })).body;
      const names = Object.keys(ADMIN_SETTING_LABELS[type]).sort();
      expect(Object.keys(items[0]?.after ?? {}).sort(), type).toEqual(names);
      if (type !== "platform_app")
        expect(Object.keys(items[0]?.before ?? {}).sort(), type).toEqual(names);
    }
    // The platform app's first save has nothing before it.
    expect((await audit({ type: "platform_app" })).body.items).toMatchObject([
      {
        actorUserId: admin.id,
        previousVersion: 0,
        before: {},
        after: {
          label: "🐟额",
          clientId: "hb_audit_platform",
          credentialVersion: 1,
        },
      },
    ]);
    await savePlatformApp(adminEnv, admin.id, {
      requestId: crypto.randomUUID(),
      version: made.version,
      label: "🐟额 平台",
      clientId: "hb_audit_platform",
    });
    const apps = await audit({ type: "platform_app" });
    expect(apps.body.items).toHaveLength(2);
    expect(
      apps.body.items.find((entry) => entry.previousVersion > 0),
    ).toMatchObject({
      before: { label: "🐟额", credentialVersion: 1 },
      after: { label: "🐟额 平台", credentialVersion: 1 },
    });
    expect(JSON.stringify(apps.body)).not.toContain(secret);
    // Its first save is found by each value it says; the rename by its own.
    for (const [q, versions] of [
      ["Client ID", [0]],
      ["密钥", [0]],
      ["名称", [0, 1]],
    ] as const) {
      const { items } = (await audit({ type: "platform_app", q })).body;
      expect(items.map((entry) => entry.previousVersion).sort(), q).toEqual(
        versions,
      );
    }
  });

  it("says of 公告 only what one side has and the other does not", async () => {
    const at = day + 10 * DAY;
    const board = (id: string, more: Partial<MiniBoardEntry> = {}) => ({
      id,
      places: ["home"],
      text: `公告 ${id}`,
      label: "",
      to: "",
      maxVersion: null,
      on: true,
      ...more,
    });
    const [a, b, c] = [board("甲"), board("乙"), board("丙")];
    const plain = (id: string) => `「公告 ${id}」（小程序首页）`;
    const button = { label: "去看看", to: "/magic" };
    const cases: [unknown[], unknown[], string, string][] = [
      [[], [a], "没有", plain("甲")],
      // Another one stays: that there was none would be untrue.
      [[a], [a, b], "没有这条", plain("乙")],
      [[a, b], [a], plain("乙"), "没有这条"],
      [[a], [a, b, c], "没有这几条", `${plain("乙")}；${plain("丙")}`],
      [[a], [], plain("甲"), "没有"],
      // Where its button goes, alone.
      [
        [a, board("乙", button)],
        [a, board("乙", { ...button, to: "/square" })],
        "「公告 乙」（小程序首页，按钮“去看看”打开 /magic）",
        "「公告 乙」（小程序首页，按钮“去看看”打开 /square）",
      ],
      [
        [],
        [
          board("丁", {
            ...button,
            places: ["home", "hongbao"],
            maxVersion: "0.3.0",
            on: false,
          }),
        ],
        "没有",
        "「公告 丁」（小程序首页、每个红包下面，按钮“去看看”打开 /magic，只给 0.3.0 和更早的小程序看，先不显示）",
      ],
      // The same ones in a new order.
      [
        [a, b],
        [b, a],
        `${plain("甲")}；${plain("乙")}`,
        `${plain("乙")}；${plain("甲")}`,
      ],
    ];
    for (const [n, [previous, next]] of cases.entries())
      await kept(
        "mini_settings",
        { noticesOn: true, board: previous },
        { noticesOn: true, board: next },
        at + n,
      );
    // 开放微通知 alone: its 公告 stand as they were, on both sides.
    await kept(
      "mini_settings",
      { noticesOn: true, board: [a, b] },
      { noticesOn: false, board: [a, b] },
      at + cases.length,
    );
    const { body } = await audit({
      type: "mini_settings",
      from: String(at),
      to: String(at + DAY - 1),
    });
    const [switched, ...said] = body.items;
    expect(switched?.before.board).toBe(switched?.after.board);
    expect(
      said.reverse().map(({ before, after }) => [before.board, after.board]),
    ).toEqual(cases.map(([, , before, after]) => [before, after]));
    // 公告 finds those that moved one, and not the switch.
    expect(
      (await audit({ q: "公告", from: String(at), to: String(at + DAY - 1) }))
        .body.total,
    ).toBe(cases.length);
  });

  it("finds a setting that shares its table by its name, and takes nearly every kind at once", async () => {
    const at = day + 12 * DAY;
    const pace = { anyGapSeconds: 20, cloudflareMonthlyCap: 3000 };
    await kept("notice_settings", pace, { ...pace, anyGapSeconds: 30 }, at);
    await kept(
      "notice_settings",
      { ...pace, anyGapSeconds: 30 },
      { cloudflareMonthlyCap: 100, anyGapSeconds: 30 },
      at + 1,
    );
    await kept(
      "points_settings",
      { enabled: false },
      { enabled: true },
      at + 2,
    );
    const range = { from: String(at), to: String(at + DAY - 1) };
    const found = async (q: string) =>
      (await audit({ ...range, q })).body.items.map((entry) => entry.after);
    expect(await found("任意两封")).toEqual([
      { anyGapSeconds: 30, cloudflareMonthlyCap: 3000 },
    ]);
    expect(await found("三方积分红包")).toEqual([{ enabled: true }]);
    expect(await found("私信通知")).toHaveLength(2);
    // All but one of them picked in 筛选, by name.
    const kinds = (adminAuditKindsOf("all") ?? []).filter(
      (kind) => kind !== "points_settings",
    );
    const most = await audit({ ...range, type: kinds.join(",") });
    expect(most.status).toBe(200);
    expect(most.body.total).toBe(2);
  });

  it("reads what was done to someone's 🐟额, tokens and payments from their own ledgers", async () => {
    const at = day + 20 * DAY;
    const person = await actor();
    const username = `mark_${person.id.slice(0, 8)}`;
    await env.DB.prepare(
      "UPDATE users SET display_name='小满',username=? WHERE id=?",
    )
      .bind(username, person.id)
      .run();
    const adjust = (
      userId: string,
      direction: string,
      amount: number,
      reason: string,
      created: number,
    ) =>
      insert("balance_adjustments", {
        id: crypto.randomUUID(),
        user_id: userId,
        direction,
        amount_minor: amount,
        reason,
        actor_user_id: admin.id,
        request_id: crypto.randomUUID(),
        request_digest: "digest",
        created_at: created,
      });
    await adjust(person.id, "add", 1200, "活动补偿", at);
    await adjust(person.id, "deduct", 500, "多发了", at + 1);
    await adjust(admin.id, "add", 10_000, "给自己补加", at + 2);

    // One 转入 confirmed by hand, 12% kept back, and one that arrived.
    const merchantId = crypto.randomUUID();
    await insert("merchants", {
      id: merchantId,
      author_id: admin.id,
      request_id: merchantId,
      request_digest: "digest",
      client_id: "hb_audit_ledgers",
      label: "🐟额",
      mode: "real",
      kind: "platform",
      usage_status: "legacy",
      created_at: at,
      updated_at: at,
    });
    const amounts = {
      debit_minor: 1000,
      fee_minor: 120,
      credit_minor: 880,
      fee_percent: 12,
      settings_version: 1,
      request_digest: "digest",
    };
    const topup = async (by: "admin" | "auto", credited: number) => {
      const id = crypto.randomUUID();
      await insert("balance_topups", {
        ...amounts,
        id,
        user_id: person.id,
        merchant_id: merchantId,
        client_id: "hb_audit_ledgers",
        credential_version: 1,
        business_no: `in_${id}`,
        order_name: "转入",
        return_url: origin,
        status: "credited",
        request_id: id,
        created_at: at,
        credited_at: credited,
        credited_by: by,
        credited_by_user_id: by === "admin" ? admin.id : null,
        credit_reason: by === "admin" ? "Credit 后台核对过" : null,
        updated_at: credited,
      });
      return id;
    };
    const topupId = await topup("admin", at + 3);
    await topup("auto", at + 4);

    // A 转出 Credit refused two hours ago and knows no order of.
    const withdrawalId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const asked = at + 5 - 3 * 3_600_000;
    await insert("balance_withdrawals", {
      ...amounts,
      id: withdrawalId,
      user_id: person.id,
      merchant_id: merchantId,
      client_id: "hb_audit_ledgers",
      business_no: `out_${withdrawalId}`,
      recipient_id: person.externalId,
      recipient_username: username,
      request_id: withdrawalId,
      created_at: asked,
      updated_at: asked,
    });
    await insert("balance_locks", {
      id: crypto.randomUUID(),
      user_id: person.id,
      purpose: "withdrawal",
      withdrawal_id: withdrawalId,
      amount_minor: 1000,
      remaining_minor: 1000,
      created_at: asked,
      updated_at: asked,
    });
    await insert("payment_tasks", {
      id: taskId,
      source: "withdrawal",
      withdrawal_id: withdrawalId,
      merchant_id: merchantId,
      client_id: "hb_audit_ledgers",
      business_no: `out_${withdrawalId}`,
      recipient_id: person.externalId,
      recipient_username: username,
      amount_minor: 1000,
      mode: "real",
      recovery_policy: "withdrawal_same_order_v1",
      parameter_digest: "0".repeat(64),
      next_run_at: asked,
      created_at: asked,
      updated_at: asked,
    });
    const attempt = async (
      operation: "send" | "query",
      finished: number,
      more: Record<string, string | number>,
    ) => {
      const id = crypto.randomUUID();
      await insert("payment_attempts", {
        id,
        task_id: taskId,
        token: id,
        operation,
        credential_version: 1,
        started_at: finished - 1,
        finished_at: finished,
        ...more,
      } as Record<string, string | number>);
      return id;
    };
    await attempt("send", at + 5 - 2 * 3_600_000, {
      outcome: "rejected",
      reason: "recipient",
      http_status: 400,
      no_order_evidence: "protocol_rejection_v1",
    });
    const lookupId = await attempt("query", at + 4, {
      outcome: "unknown",
      reason: "checking_not_found",
      http_status: 404,
    });
    await env.DB.prepare(
      `UPDATE payment_tasks SET status='reconciling',unknown_outcome=1,send_block_reason='recipient',
        attempt_count=1,queried_send_count=1,queried_recovery_version=recovery_version WHERE id=?`,
    )
      .bind(taskId)
      .run();
    await insert("balance_withdrawal_releases", {
      withdrawal_id: withdrawalId,
      task_id: taskId,
      lookup_attempt_id: lookupId,
      refusal: "recipient",
      actor_user_id: admin.id,
      reason: "Credit 站查过没有订单",
      created_at: at + 5,
    });

    await insert("balance_members", { user_id: person.id, created_at: at });
    await insert("balance_member_ends", {
      id: crypto.randomUUID(),
      user_id: person.id,
      since: at,
      actor_user_id: admin.id,
      reason: "转卖名额",
      created_at: at + 6,
    });

    // A token the 站长 stopped, and one its owner did.
    const token = (name: string, revoked: number, byAdmin: boolean) =>
      insert("personal_tokens", {
        id: crypto.randomUUID(),
        user_id: person.id,
        name,
        token_hash: crypto.randomUUID(),
        last_four: "ab12",
        created_at: at,
        expires_at: at + 90 * DAY,
        revoked_at: revoked,
        revoked_by_user_id: byAdmin ? admin.id : null,
        revoke_reason: byAdmin ? "请求太多" : null,
      });
    await token("备份脚本", at + 7, true);
    await token("自己停的", at + 8, false);

    // It is written as the switch goes off (0089): on to begin with.
    await env.DB.prepare(
      "UPDATE platform_controls SET allow_real_send=1,version=version+1 WHERE id='global'",
    ).run();
    await env.DB.prepare(
      `INSERT INTO platform_control_changes (id,actor_user_id,reason,previous_version,next_version,created_at)
       SELECT ?,?,'核对账目',version,version+1,? FROM platform_controls WHERE id='global'`,
    )
      .bind(crypto.randomUUID(), admin.id, at + 9)
      .run();

    const read = async (query: Record<string, string> = {}) =>
      (await audit({ from: String(at), to: String(at + DAY - 1), ...query }))
        .body;
    const whose = { userId: person.id, name: "小满" };
    const all = await read();
    expect(all.total).toBe(8);
    expect(
      all.items.map(({ type, balance, token, pause }) => ({
        type,
        ...balance,
        ...token,
        ...pause,
      })),
    ).toEqual([
      { type: "payment_pause", reason: "核对账目" },
      {
        type: "token_stop",
        ownerId: person.id,
        ownerName: "小满",
        name: "备份脚本",
        reason: "请求太多",
      },
      {
        type: "plus_cancel",
        ...whose,
        action: "cancel_plus",
        amountMinor: null,
        reason: "转卖名额",
      },
      // All that was locked for it, the fee with it.
      {
        type: "withdrawal_release",
        ...whose,
        action: "release",
        amountMinor: 1000,
        reason: "Credit 站查过没有订单",
      },
      // What arrived, after the fee.
      {
        type: "topup_confirm",
        ...whose,
        action: "confirm",
        amountMinor: 880,
        reason: "Credit 后台核对过",
      },
      {
        type: "balance_adjustment",
        userId: admin.id,
        name: expect.any(String),
        action: "add",
        amountMinor: 10_000,
        reason: "给自己补加",
      },
      {
        type: "balance_adjustment",
        ...whose,
        action: "deduct",
        amountMinor: 500,
        reason: "多发了",
      },
      {
        type: "balance_adjustment",
        ...whose,
        action: "add",
        amountMinor: 1200,
        reason: "活动补偿",
      },
    ]);
    expect(all.items.every((entry) => entry.actorUserId === admin.id)).toBe(
      true,
    );
    // The page opens the row itself by the entry's id.
    expect(all.items[3]?.id).toBe(withdrawalId);
    expect(all.items[4]?.id).toBe(topupId);

    const kinds = async (query: Record<string, string>) =>
      (await read(query)).items.map((entry) => entry.type);
    const fish = [
      "plus_cancel",
      "withdrawal_release",
      "topup_confirm",
      "balance_adjustment",
      "balance_adjustment",
      "balance_adjustment",
    ];
    expect(await kinds({ type: "balance" })).toEqual(fish);
    expect(await kinds({ type: "stops" })).toEqual([
      "payment_pause",
      "token_stop",
    ]);
    // One move by its name, not the other with it.
    expect((await read({ q: "扣回" })).items).toMatchObject([
      { balance: { action: "deduct" } },
    ]);
    expect(await kinds({ q: "补加" })).toHaveLength(2);
    // All that was done to one person: by name, username or id.
    for (const q of ["小满", username, person.id])
      expect(await kinds({ q }), q).toEqual([
        "token_stop",
        ...fish.slice(0, 5),
      ]);
    for (const [q, kind] of [
      ["备份脚本", "token_stop"],
      ["核对账目", "payment_pause"],
      ["后台核对", "topup_confirm"],
      ["站查过没有订单", "withdrawal_release"],
      ["转卖", "plus_cancel"],
      ["确认到账", "topup_confirm"],
    ] as const)
      expect(await kinds({ q }), q).toEqual([kind]);
  });

  it("reads every kind by an index on when it was done, on the first page and from a cursor on", async () => {
    const indexes: Record<AdminAuditKind, string> = {
      attempt_rate_limits: "attempt_rate_limit_changes_time_idx",
      balance_settings: "balance_setting_changes_time_idx",
      judge_settings: "judge_setting_changes_time_idx",
      share_quota_settings: "share_quota_setting_changes_time_idx",
      platform_app: "setting_changes_kind_time_idx",
      notice_settings: "setting_changes_kind_time_idx",
      mini_settings: "setting_changes_kind_time_idx",
      personal_token_settings: "setting_changes_kind_time_idx",
      points_settings: "setting_changes_kind_time_idx",
      balance_adjustment: "balance_adjustments_time_idx",
      topup_confirm: "balance_topups_confirmed_idx",
      withdrawal_release: "balance_withdrawal_releases_time_idx",
      plus_cancel: "balance_member_ends_time_idx",
      code_stop: "activity_code_stopped_idx",
      page_stop: "activities_page_stopped_idx",
      backend_stop: "judge_backend_stops_admin_idx",
      judge_square: "judge_square_changes_time_idx",
      roadmap: "roadmap_changes_time_idx",
      points: "points_events_admin_time_idx",
      tip_stop: "tip_cards_admin_stopped_idx",
      token_stop: "personal_tokens_admin_stopped_idx",
      payment_pause: "platform_control_changes_time_idx",
    };
    // Their tables hold the 站长's own changes and nothing else: the first
    // page, which counts them all, may read such a table through.
    const own: AdminAuditKind[] = [
      "attempt_rate_limits",
      "balance_settings",
      "judge_settings",
      "share_quota_settings",
      "balance_adjustment",
      "withdrawal_release",
      "plus_cancel",
      "judge_square",
      "roadmap",
      "payment_pause",
    ];
    const statements: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    const spy = vi
      .spyOn(env.DB, "prepare")
      .mockImplementation((sql: string) => {
        const entry = { sql, params: [] as unknown[] };
        statements.push(entry);
        const statement = prepare(sql);
        const bind = statement.bind.bind(statement);
        statement.bind = (...values: unknown[]) => {
          entry.params = values;
          return bind(...values);
        };
        return statement;
      });
    const plan = async (query: Record<string, string>) => {
      statements.length = 0;
      expect((await audit(query)).status).toBe(200);
      const read = statements.filter(({ sql }) =>
        /AS actorDisplayName/.test(sql),
      );
      expect(read).toHaveLength(1);
      const [{ sql, params } = { sql: "", params: [] }] = read;
      return (
        await prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...params)
          .all<{ detail: string }>()
      ).results.map((row) => row.detail);
    };
    try {
      for (const type of adminAuditKindsOf("all") ?? [])
        for (const cursor of [undefined, `${day}:${type}:x`]) {
          if (!cursor && own.includes(type)) continue;
          const steps = await plan({ type, ...(cursor ? { cursor } : {}) });
          const said = `${type}${cursor ? ", next page" : ""}: ${steps.join(" | ")}`;
          expect(steps.join("\n"), said).toContain(
            `USING INDEX ${indexes[type]}`,
          );
          // `c` is the page's own rows, already chosen.
          expect(
            steps.filter((step) => /^SCAN (?!c$)\w+$/.test(step)),
            said,
          ).toEqual([]);
        }
    } finally {
      spy.mockRestore();
    }
  });
});
