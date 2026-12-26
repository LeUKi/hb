import { env } from "cloudflare:test";
import {
  ADMIN_ACTIVITY_COUNT_LIMIT,
  type AdminActivityDetail,
  type AdminActivityList,
  adminActivityFrom,
  adminDayOf,
  adminDayRange,
  adminDayStart,
  adminWaitingCounts,
  type LdcMoney,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminWaiting } from "../src/admin/waiting";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { sha256Hex } from "../src/security/crypto";

// 网站管理 · 红包 (redesign/07 §10): its filters, its orders and what a
// detail says became of the money, over rows written straight in.

const origin = "https://hb.example.com";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let admin: { id: string; externalId: string; cookie: string };
let member: { id: string; externalId: string };
let merchant: { id: string; clientId: string };
/** A 三方积分, for the 红包 that pay in it. */
let points: string;
let bindings: ApiBindings;

async function person(username: string) {
  const id = crypto.randomUUID();
  const externalId = BigInt(
    `0x${id.replaceAll("-", "").slice(0, 12)}`,
  ).toString();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO users (id,external_id,username,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?)",
  )
    .bind(id, externalId, username, username, now, now)
    .run();
  return { id, externalId };
}

async function get<T>(path: string, status = 200): Promise<T> {
  const response = await app.request(
    `${origin}/api/admin/activities${path}`,
    { headers: { Cookie: admin.cookie } },
    bindings,
  );
  expect(response.status, path).toBe(status);
  return response.json() as Promise<T>;
}
const list = (query = "") => get<AdminActivityList>(query);
const detail = async (id: string) =>
  (await get<{ activity: AdminActivityDetail }>(`/${id}`)).activity;
const titles = (body: AdminActivityList) => body.items.map((row) => row.title);

const fixed = (totalAmount: string, count = 1): LdcMoney => ({
  mode: "fixed",
  totalAmount,
  count,
});
const draw = (totalAmount: string): LdcMoney => ({
  mode: "timed_draw",
  algorithm: "double_mean_v1",
  totalAmount,
  count: 1,
  participantLimit: null,
  distributeFullPool: true,
});

type Extra = {
  author?: string;
  createdAt?: number;
  funding?: "merchant" | "balance" | "points";
  mode?: "password" | "code";
  claimed?: number;
  total?: number;
  raised?: number;
  opened?: boolean;
  deadline?: number;
  ended?: { at: number; reason: string };
  archivedAt?: number;
  drawState?: string;
};

/** A 红包 as it would be saved, open for a day unless said otherwise. */
async function hongbao(title: string, money: LdcMoney, extra: Extra = {}) {
  const id = crypto.randomUUID();
  const createdAt = extra.createdAt ?? Date.now() - HOUR;
  const opened = extra.opened !== false;
  const mode = extra.mode ?? "password";
  const code = mode === "code" ? 1 : 0;
  const funding = extra.funding ?? "merchant";
  await env.DB.prepare(`INSERT INTO activities
    (id,author_id,creation_request_id,creation_digest,title,force_dedicated,participation_mode,
     join_square,allocation,config,total_count,claimed_count,registered_count,reward_type,
     payment_mode,funding,points_system_id,merchant_id,raised_minor,raise_count,raise_people,created_at,
     updated_at,opened_at,deadline,ended_at,end_reason,archived_at,draw_state)
    VALUES (?,?,?,'digest',?,?,?,?,'sequential',?,?,?,0,'ldc','simulation',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(
      id,
      extra.author ?? admin.id,
      id,
      title,
      code,
      mode,
      code,
      JSON.stringify({
        title,
        rewardType: "ldc",
        participationMode: mode,
        deadline: { mode: "duration", value: 1, unit: "days" },
        money,
      }),
      extra.total ?? 5,
      extra.claimed ?? 0,
      funding,
      funding === "points" ? points : null,
      funding === "merchant" ? merchant.id : null,
      extra.raised ?? 0,
      extra.raised ? 1 : 0,
      extra.raised ? 1 : 0,
      createdAt,
      createdAt,
      opened ? createdAt : null,
      opened ? (extra.deadline ?? createdAt + DAY) : null,
      extra.ended?.at ?? null,
      extra.ended?.reason ?? null,
      extra.archivedAt ?? null,
      extra.drawState ?? null,
    )
    .run();
  if (mode === "code") return id;
  await env.DB.prepare(
    "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,'digest','SECRET',0,?)",
  )
    .bind(`password-${id}`, id, createdAt)
    .run();
  return id;
}

/** Someone took a share of it; what became of the money, if any was sent. */
async function claim(activityId: string, position: number, status?: string) {
  const claimant = await person(`claimant-${crypto.randomUUID()}`);
  const claimId = crypto.randomUUID();
  const inventoryId = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO reward_inventory(id,activity_id,position,kind,ciphertext,amount_minor,created_at) VALUES(?,?,?,'ldc',NULL,100,?)",
    ).bind(inventoryId, activityId, position, now),
    env.DB.prepare(
      "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) VALUES(?,?,?,?,?,?)",
    ).bind(
      claimId,
      activityId,
      claimant.id,
      inventoryId,
      `password-${activityId}`,
      now,
    ),
    ...(status
      ? [
          env.DB.prepare(`INSERT INTO payment_tasks
            (id,claim_id,source,merchant_id,client_id,business_no,recipient_id,recipient_username,
             amount_minor,mode,status,next_run_at,created_at,updated_at,next_action)
            VALUES (?,?,'claim',?,?,?,?,'taker',100,'simulation',?,?,?,?,'none')`).bind(
            crypto.randomUUID(),
            claimId,
            merchant.id,
            merchant.clientId,
            `no-${claimId}`,
            `simulation:${claimant.externalId}`,
            status,
            now,
            now,
            now,
          ),
        ]
      : []),
  ]);
  return { claimId, claimant };
}

beforeEach(async () => {
  await env.DB.batch(
    [
      "points_payments",
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "claims",
      "reward_inventory",
      "activity_passwords",
      "activities",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  const owner = await person("AdminOwner");
  const token = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash,user_id,csrf_token,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?,?)",
  )
    .bind(
      await sha256Hex(`hb.session-token.v1:${token}`),
      owner.id,
      crypto.randomUUID(),
      now,
      now,
      now + DAY,
    )
    .run();
  admin = { ...owner, cookie: `hb_session=${token}` };
  member = await person("Sender_One");
  merchant = { id: crypto.randomUUID(), clientId: crypto.randomUUID() };
  await env.DB.prepare(`INSERT INTO merchants
    (id,author_id,request_id,request_digest,client_id,label,mode,created_at,updated_at)
    VALUES (?,?,?,'digest',?,'Merchant','simulation',?,?)`)
    .bind(
      merchant.id,
      admin.id,
      merchant.id,
      merchant.clientId,
      Date.now(),
      Date.now(),
    )
    .run();
  points = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO points_systems
    (id,owner_id,status,name,unit,step,issuer_name,base_url,host,created_at,updated_at)
    VALUES (?,?,'online',?,'星星',1,'某站','https://points.example.com',?,?,?)`)
    .bind(points, admin.id, `星星 ${points}`, `${points}.example.com`, now, now)
    .run();
  bindings = {
    ...env,
    APP_ORIGIN: origin,
    APP_ENV: "production",
    ADMIN_LINUX_DO_IDS: owner.externalId,
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("网站管理's days", () => {
  it("are Beijing's, and only real ones", () => {
    const start = Date.parse("2026-12-01T00:00:00+08:00");
    expect(adminDayStart("2026-12-01")).toBe(start);
    for (const wrong of [
      undefined,
      "",
      "2026-2-1",
      "2026-02-30",
      "2026-13-01",
      "x",
    ])
      expect(adminDayStart(wrong), String(wrong)).toBeNull();
    expect(adminDayOf(start)).toBe("2026-12-01");
    expect(adminDayOf(start - 1)).toBe("2026-11-30");
    expect(adminDayOf(start, 1)).toBe("2026-11-30");
    // Both ends included.
    expect(adminDayRange("2026-12-01", "2026-12-01")).toEqual({
      from: start,
      before: start + DAY,
    });
    expect(adminDayRange()).toEqual({ from: null, before: null });
  });

  it("bound an order that compares every 红包 it reaches", () => {
    const now = Date.parse("2026-12-26T13:00:00+08:00");
    expect(adminActivityFrom("new", undefined, undefined, now)).toBeUndefined();
    expect(adminActivityFrom("amount", undefined, undefined, now)).toBe(
      "2026-11-27",
    );
    // Up to a last day: the thirty before it.
    expect(adminActivityFrom("claimed", undefined, "2026-06-30", now)).toBe(
      "2026-06-01",
    );
    expect(adminActivityFrom("amount", "2026-01-01", undefined, now)).toBe(
      "2026-01-01",
    );
  });
});

describe("网站管理 · 红包's list", () => {
  it("narrows by 玩法, what it pays from, its days, its sender and its state", async () => {
    const day = Date.parse("2026-12-01T00:00:00+08:00");
    await hongbao("平均", fixed("1.00"), {
      createdAt: day,
      author: member.id,
      ended: { at: day + HOUR, reason: "manual" },
      archivedAt: day + 2 * DAY,
    });
    await hongbao("前一天", fixed("1.00"), {
      createdAt: day - 1,
      archivedAt: day,
      ended: { at: day, reason: "expired" },
    });
    await hongbao("开奖", draw("3.00"), { drawState: "waiting" });
    await hongbao("判定", { mode: "code", totalAmount: "2.00" } as LdcMoney, {
      mode: "code",
      funding: "balance",
    });
    await hongbao("草稿", fixed("9.00"), { opened: false });
    const one = async (query: string, expected: string[]) => {
      const body = await list(query);
      expect(titles(body).sort(), query).toEqual([...expected].sort());
      // The number beside the list is the list's own.
      expect(body.total, query).toBe(expected.length);
    };
    await one("", ["平均", "前一天", "开奖", "判定", "草稿"]);
    await one("?play=timed_draw", ["开奖"]);
    await one("?play=code", ["判定"]);
    await one("?play=fixed&funding=merchant", ["平均", "前一天", "草稿"]);
    await one("?funding=balance", ["判定"]);
    await one("?from=2026-12-01&to=2026-12-01", ["平均"]);
    await one("?to=2026-11-30", ["前一天"]);
    await one("?status=draft", ["草稿"]);
    await one("?status=active", ["开奖", "判定"]);
    await one("?status=archived", ["平均", "前一天"]);
    // A sender by their name in any case, with or without @; or a title.
    await one("?q=@sender_one", ["平均"]);
    await one("?q=Sender_One", ["平均"]);
    await one("?q=@sender_one&status=active", []);
    await one(`?q=${encodeURIComponent("奖")}`, ["开奖"]);
    // A whole title pasted in: past the 50 bytes D1 takes in a LIKE.
    const long = "周末一起来抢的大红包，一共二十份，先到先得，祝大家新年快乐";
    await one(`?q=${encodeURIComponent(long)}`, []);
    await one(`?authorId=${member.id}&play=random`, []);
    for (const wrong of [
      "?play=lucky",
      "?funding=cash",
      "?from=2026-02-30",
      "?anomaly=1",
      "?sort=old",
    ])
      await get(wrong, 400);
  });

  it("counts one just past its deadline as 已结束 before the sweep has run", async () => {
    const now = Date.now();
    await hongbao("刚到期", fixed("1.00"), {
      createdAt: now - DAY,
      deadline: now - 1000,
    });
    await hongbao("领完了", fixed("1.00"), { claimed: 5, total: 5 });
    await hongbao("还在开奖", draw("1.00"), {
      deadline: now - 1000,
      ended: { at: now - 1000, reason: "expired" },
      drawState: "settling",
    });
    expect(titles(await list("?status=ended")).sort()).toEqual([
      "刚到期",
      "领完了",
    ]);
    expect(titles(await list("?status=active"))).toEqual(["还在开奖"]);
  });

  it("puts the largest first by what each is worth in all, a page at a time", async () => {
    // Amounts are saved as text, and 自定义金额 as a list of them; 加注 is a
    // column of its own. By text, 9.00 would come before 10.00.
    await hongbao("九", fixed("9.00"));
    await hongbao("十", fixed("10.00"));
    await hongbao("自定义", {
      mode: "custom",
      amounts: ["0.10", "20.05", "0.29"],
    });
    await hongbao("加注", fixed("1.00"), { raised: 5_000, funding: "balance" });
    await hongbao("别的单位", fixed("5000.00"), { funding: "points" });
    await hongbao("很久以前", fixed("999.00"), {
      createdAt: Date.now() - 40 * DAY,
    });
    const body = await list("?sort=amount");
    expect(titles(body)).toEqual(["加注", "自定义", "十", "九"]);
    expect(
      body.items.map((row) => row.summary.reward?.totalAmount).slice(0, 3),
    ).toEqual(["51.00", "20.44", "10.00"]);
    expect(body.total).toBe(4);
    // Asked for: a longer time, or 三方积分 on their own.
    expect(titles(await list("?sort=amount&from=2020-01-01"))[0]).toBe(
      "很久以前",
    );
    expect(titles(await list("?sort=amount&funding=points"))).toEqual([
      "别的单位",
    ]);
    // Ties and pages: every one once, in order.
    for (let index = 0; index < 25; index++)
      await hongbao(`同样 ${index}`, fixed("3.00"), { claimed: index % 3 });
    const seen: string[] = [];
    for (let cursor: string | null = ""; cursor !== null; ) {
      const next: AdminActivityList = await list(
        `?sort=amount${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      expect(next.total).toBe(cursor ? undefined : 29);
      seen.push(...next.items.map((row) => row.id));
      cursor = next.nextCursor;
    }
    expect(new Set(seen).size).toBe(29);
    expect(seen).toHaveLength(29);
    const most = await list("?sort=claimed");
    const counts = most.items.map((row) => row.claimedCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  }, 30_000);

  it("anomaly=draw is the tab's own number, anomaly=failed has 发放异常 payments", async () => {
    const now = Date.now();
    const late = { deadline: now - HOUR, createdAt: now - DAY };
    await hongbao("卡住", draw("1.00"), { ...late, drawState: "settling" });
    await hongbao("刚到时间", draw("1.00"), {
      deadline: now - 60_000,
      drawState: "settling",
    });
    await hongbao("开完了", draw("1.00"), { ...late, drawState: "completed" });
    const stuck = await list("?anomaly=draw");
    expect(titles(stuck)).toEqual(["卡住"]);
    const waiting = adminWaitingCounts(await adminWaiting(bindings));
    expect(waiting.activities).toBe(stuck.total);

    const broken = await hongbao("有异常", fixed("5.00"), { claimed: 3 });
    await claim(broken, 0, "attention");
    await claim(broken, 1, "attention");
    await claim(broken, 2, "confirmed");
    const fine = await hongbao("没异常", fixed("5.00"), { claimed: 1 });
    await claim(fine, 0, "failed");
    const failed = await list("?anomaly=failed");
    expect(titles(failed)).toEqual(["有异常"]);
    expect(failed).toMatchObject({ total: 1, items: [{ failing: 2 }] });
    expect((await detail(broken)).payments.attention).toBe(2);
    // Only that filter counts them.
    expect((await list()).items[0]).not.toHaveProperty("failing");
  });

  it("stops counting at a thousand", async () => {
    await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
      INSERT INTO activities (id,author_id,creation_request_id,creation_digest,title,force_dedicated,
        participation_mode,allocation,config,total_count,reward_type,payment_mode,created_at,updated_at)
      SELECT printf('00000000-0000-4000-8000-%012d',i),?,'many-'||i,'digest','许多',0,'password','sequential',
        '{"participationMode":"password","money":{"mode":"fixed","totalAmount":"1.00","count":1}}',1,'ldc','simulation',?+i,?
      FROM n`)
      .bind(
        ADMIN_ACTIVITY_COUNT_LIMIT + 1,
        admin.id,
        Date.now() - DAY,
        Date.now(),
      )
      .run();
    expect(await list()).toMatchObject({
      total: ADMIN_ACTIVITY_COUNT_LIMIT,
      totalOver: true,
    });
    const exact = await list("?q=00000000-0000-4000-8000-000000000007");
    expect(exact.total).toBe(1);
    expect(exact).not.toHaveProperty("totalOver");
  });

  it("finds a narrow filter's few by an index, and reads a later page from its cursor on", async () => {
    await hongbao("一个", fixed("1.00"), { author: member.id });
    const statements: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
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
    const plans = async (query: string) => {
      statements.length = 0;
      await list(query);
      const read: string[] = [];
      for (const { sql, params } of statements.filter(({ sql }) =>
        /activities a\b/.test(sql),
      ))
        read.push(
          ...(
            await prepare(`EXPLAIN QUERY PLAN ${sql}`)
              .bind(...params)
              .all<{ detail: string }>()
          ).results.map((row) => row.detail),
        );
      expect(read.length, query).toBeGreaterThan(0);
      return read;
    };
    for (const [query, index] of [
      ["?status=active", "activities_running_idx"],
      ["?status=ended", "activities_unarchived_idx"],
      ["?anomaly=draw", "activities_unfinished_draw_idx"],
      ["?anomaly=failed", "payment_tasks_admin_status_time_idx"],
      ["?q=@sender_one", "users_lower_username_idx"],
      [`?authorId=${member.id}`, "activities_author_created_idx"],
      ["?from=2026-12-01&to=2026-12-02", "activities_admin_created_idx"],
      ["?sort=amount", "activities_admin_created_idx"],
      [
        "?q=https%3A%2F%2Flinux.do%2Ft%2Ftopic%2F12%2F3",
        "activities_topic_idx",
      ],
    ] as const) {
      const read = await plans(query);
      expect(read.join("\n"), query).toContain(index);
      // Every 红包 in turn: through the table, or a whole index of all of
      // them (the running and unarchived ones are only the open few).
      expect(
        read.filter((line) =>
          /^SCAN (a|activities|p|claims|payment_tasks|points_payments|users|u)\b(?!.*activities_running_idx)/.test(
            line,
          ),
        ),
        query,
      ).toEqual([]);
    }
    const paged = await plans(
      `?cursor=${encodeURIComponent(`${Date.now()}:${crypto.randomUUID()}`)}`,
    );
    expect(paged.join("\n")).toMatch(
      /SEARCH a USING .*activities_admin_created_idx \(.*<.*\)/,
    );
  });
});

describe("网站管理 · 红包's detail", () => {
  it("keeps what is still to go apart from what failed for good", async () => {
    const at = Date.now() - 1000;
    const id = await hongbao("都有", fixed("5.00", 5), {
      claimed: 5,
      ended: { at, reason: "funds" },
    });
    for (const [index, status] of [
      "confirmed",
      "confirmed",
      "waiting",
      "attention",
      "failed",
    ].entries())
      await claim(id, index, status);
    expect(await detail(id)).toMatchObject({
      endedAt: at,
      endReason: "funds",
      summary: { fundsStopped: true },
      payments: {
        total: 5,
        confirmed: 2,
        pending: 2,
        attention: 1,
        failed: 1,
        unknown: 0,
      },
    });
    // 从🐟额发: credited on the spot, nothing sent.
    const fish = await hongbao("🐟额", fixed("5.00", 5), {
      funding: "balance",
      claimed: 1,
    });
    expect((await detail(fish)).payments.total).toBe(0);
  });

  it("counts a 三方积分红包's payouts the same way", async () => {
    const now = Date.now();
    const id = await hongbao("积分", fixed("5.00", 5), {
      funding: "points",
      claimed: 4,
    });
    for (const [index, status] of [
      "confirmed",
      "held",
      "unknown",
      "failed",
    ].entries()) {
      const { claimId, claimant } = await claim(id, index);
      await env.DB.prepare(`INSERT INTO points_payments
        (id,claim_id,activity_id,system_id,author_id,recipient_user_id,recipient_external_id,
         recipient_username,amount_minor,out_trade_no,status,trade_no,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'taker',100,?,?,?,?,?)`)
        .bind(
          crypto.randomUUID(),
          claimId,
          id,
          points,
          admin.id,
          claimant.id,
          claimant.externalId,
          `trade-${claimId}`,
          status,
          status === "confirmed" ? `issued-${claimId}` : null,
          now,
          now,
        )
        .run();
    }
    expect((await detail(id)).payments).toEqual({
      total: 4,
      confirmed: 1,
      pending: 2,
      attention: 1,
      failed: 1,
      unknown: 1,
    });
    // A payout nobody has an answer for is 发放异常 here too.
    expect((await list("?anomaly=failed")).items).toMatchObject([
      { id, failing: 1 },
    ]);
  });
});
