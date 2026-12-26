import { env } from "cloudflare:test";
import {
  type AdminCursorList,
  type AdminUserJoined,
  type AdminUserSending,
  type AdminUserToken,
  emptyActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { type Actor, actor, bindings, origin } from "./code-fixtures";

// 网站管理 · 用户's detail, tab by tab (redesign/07 §10): what someone took
// and signed up for, what they send with, and their 个人令牌. Over rows
// written straight in, whose 口令 cannot be decrypted: reading one would
// fail the request.

const HOUR = 3_600_000;
const PASSWORD = "NOT-A-REAL-CIPHERTEXT";

let admin: Actor;
let sender: Actor;
let person: Actor;
let asAdmin: ApiBindings;
let merchantId: string;

async function read<T>(path: string, status = 200, user = admin) {
  const response = await app.request(
    `${origin}/api/admin/users/${path}`,
    { headers: { Cookie: user.cookie } },
    asAdmin,
  );
  const text = await response.text();
  expect(response.status, `${path}: ${text}`).toBe(status);
  return { text, body: JSON.parse(text) as T };
}

async function merchant(
  author: Actor,
  label: string,
  extra: {
    current?: boolean;
    quotaUntil?: number;
    fundsWaitSince?: number;
    credential?: string;
    createdAt?: number;
  } = {},
) {
  const id = crypto.randomUUID();
  const at = extra.createdAt ?? Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO merchants
      (id,author_id,request_id,request_digest,client_id,label,usage_status,mode,quota_until,quota_below,funds_wait_since,created_at,updated_at)
      VALUES (?,?,?,'digest',?,?,?,'simulation',?,?,?,?,?)`).bind(
      id,
      author.id,
      id,
      `client-${id}`,
      label,
      extra.current === false ? "legacy" : "current",
      extra.quotaUntil ?? null,
      extra.quotaUntil ? 100 : null,
      extra.fundsWaitSince ?? null,
      at,
      at,
    ),
    env.DB.prepare(`INSERT INTO merchant_credentials
      (id,merchant_id,version,ciphertext,created_at,verification_status) VALUES (?,?,1,'SECRET-KEY',?,?)`).bind(
      `key-${id}`,
      id,
      at,
      extra.credential ?? "passed",
    ),
  ]);
  return id;
}

type Hongbao = {
  author?: Actor;
  funding?: "merchant" | "balance";
  money?: LdcMoney;
  draw?: "waiting" | "completed";
  deleted?: boolean;
};

async function hongbao(title: string, extra: Hongbao = {}) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const funding = extra.funding ?? "merchant";
  const money = extra.money ?? {
    mode: "fixed",
    totalAmount: "50.00",
    count: 50,
  };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO activities
      (id,author_id,creation_request_id,creation_digest,title,force_dedicated,participation_mode,
       join_square,allocation,config,total_count,claimed_count,registered_count,reward_type,
       payment_mode,funding,merchant_id,created_at,updated_at,opened_at,deadline,draw_state)
      VALUES (?,?,?,'digest',?,0,'password',0,'sequential',?,50,0,0,'ldc','simulation',?,?,?,?,NULL,?,?)`).bind(
      id,
      (extra.author ?? sender).id,
      id,
      title,
      JSON.stringify({ ...emptyActivityInput(), title, money }),
      funding,
      funding === "merchant" ? merchantId : null,
      now - 10 * HOUR,
      now,
      now + HOUR,
      extra.draw ? "waiting" : null,
    ),
    env.DB.prepare(
      "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,'digest',?,0,?)",
    ).bind(`password-${id}`, id, PASSWORD, now),
    env.DB.prepare(
      "INSERT INTO reward_inventory(id,activity_id,position,kind,ciphertext,amount_minor,created_at) VALUES(?,?,0,'ldc',NULL,125,?)",
    ).bind(`share-${id}`, id, now),
    // Opened last: a 🐟额红包's shares are set by then.
    env.DB.prepare("UPDATE activities SET opened_at=? WHERE id=?").bind(
      now - 10 * HOUR,
      id,
    ),
  ]);
  return id;
}

async function claim(
  activityId: string,
  at: number,
  extra: { status?: string; via?: string } = {},
) {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at,via) VALUES(?,?,?,?,?,?,?)",
    ).bind(
      id,
      activityId,
      person.id,
      `share-${activityId}`,
      `password-${activityId}`,
      at,
      extra.via ?? null,
    ),
    ...(extra.status
      ? [
          env.DB.prepare(`INSERT INTO payment_tasks
            (id,claim_id,source,merchant_id,client_id,business_no,recipient_id,recipient_username,
             amount_minor,mode,status,next_run_at,created_at,updated_at,next_action)
            VALUES (?,?,'claim',?,?,?,?,'taker',125,'simulation',?,?,?,?,'none')`).bind(
            `payment-${id}`,
            id,
            merchantId,
            `client-${merchantId}`,
            `no-${id}`,
            `simulation:${person.externalId}`,
            extra.status,
            at,
            at,
            at,
          ),
        ]
      : []),
  ]);
  return id;
}

const draw: LdcMoney = {
  mode: "timed_draw",
  algorithm: "double_mean_v1",
  totalAmount: "5.00",
  count: 5,
  participantLimit: null,
  distributeFullPool: true,
};

async function register(activityId: string, at: number) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO activity_registrations(id,activity_id,user_id,password_id,ordinal,recipient_id,registered_at) VALUES(?,?,?,?,1,?,?)",
  )
    .bind(
      id,
      activityId,
      person.id,
      `password-${activityId}`,
      `simulation:${person.externalId}`,
      at,
    )
    .run();
  return id;
}

beforeEach(async () => {
  [admin, sender, person] = await Promise.all([actor(), actor(), actor()]);
  asAdmin = { ...bindings, ADMIN_LINUX_DO_IDS: admin.externalId };
  merchantId = await merchant(sender, "发红包的商户");
});

afterEach(() => vi.restoreAllMocks());

describe("用户 · 领到", () => {
  it("lists shares and 报名 with where the money is, and never a 口令", async () => {
    const now = Date.now();
    const direct = await hongbao("商户直发的");
    const fish = await hongbao("🐟额的", { funding: "balance" });
    const waiting = await hongbao("还没开奖的", {
      money: draw,
      draw: "waiting",
    });
    const over = await hongbao("没中的", { money: draw, draw: "waiting" });
    const own = await hongbao("自己发的", { author: person });
    const paid = await claim(direct, now - 4000, {
      status: "confirmed",
      via: "token",
    });
    await claim(fish, now - 3000);
    await register(waiting, now - 2000);
    await register(over, now - 1000);
    await claim(own, now - 500);
    await env.DB.prepare(
      "UPDATE activities SET draw_state='empty',draw_reason='no_participants',draw_closed_at=?,ended_at=?,end_reason='expired' WHERE id=?",
    )
      .bind(now, now, over)
      .run();

    const { text, body } = await read<AdminCursorList<AdminUserJoined>>(
      `${person.id}/joined`,
    );
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain("sourcePassword");
    expect(body.nextCursor).toBeNull();
    expect(
      body.items.map((item) => [
        item.activity.title,
        item.kind,
        item.result,
        item.amount,
        item.payment?.status ?? null,
      ]),
    ).toEqual([
      ["自己发的", "claim", null, "1.25", null],
      ["没中的", "registration", "not_won", null, null],
      ["还没开奖的", "registration", "registered", null, null],
      ["🐟额的", "claim", null, "1.25", null],
      ["商户直发的", "claim", null, "1.25", "confirmed"],
    ]);
    expect(body.items[0]?.self).toBe(true);
    expect(body.items[3]?.activity.funding).toBe("balance");
    expect(body.items[4]).toMatchObject({
      id: paid,
      byToken: true,
      self: false,
      payment: { id: `payment-${paid}` },
      activity: { id: direct, authorId: sender.id },
    });
    expect(body.items[4]?.activity.authorName).toMatch(/^Code /);
  });

  it("pages twenty at a time with no gap where times tie", async () => {
    const at = Date.now() - HOUR;
    const expected: string[] = [];
    for (let index = 0; index < 45; index++) {
      const id = await hongbao(`第 ${index} 个`, { funding: "balance" });
      // Three times only: pages end in the middle of a tie.
      expected.push(await claim(id, at - (index % 3)));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const { body }: { body: AdminCursorList<AdminUserJoined> } = await read(
        `${person.id}/joined${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(45);
    expect([...seen].sort()).toEqual([...expected].sort());
  });

  it("reads a later page from its cursor on, by the person's own indexes", async () => {
    const plans: string[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        const bound = bind(...values);
        // The two walks, as the route itself writes them.
        if (sql.includes("UNION ALL"))
          pending.push(
            prepare(`EXPLAIN QUERY PLAN ${sql}`)
              .bind(...values)
              .all<{ detail: string }>()
              .then(({ results }) => {
                plans.push(...results.map((row) => row.detail));
              }),
          );
        return bound;
      };
      return statement;
    });
    const pending: Promise<void>[] = [];
    await read(
      `${person.id}/joined?cursor=${encodeURIComponent(`${Date.now()}:${crypto.randomUUID()}`)}`,
    );
    await Promise.all(pending);
    const text = plans.join("\n");
    // Sought to by the time and the id: not every row before it again.
    for (const seek of [
      /claims_user_time_idx \(user_id=\? AND \(claimed_at,id\)<\(\?,\?\)\)/,
      /activity_registrations_user_time_idx \(user_id=\? AND \(registered_at,id\)<\(\?,\?\)\)/,
    ])
      expect(text).toMatch(seek);
    expect(text).not.toMatch(/SCAN (c|r|a)\b/);
  });

  it("refuses a bad cursor, and anyone but the 站长", async () => {
    await read(`${person.id}/joined?cursor=nonsense`, 400);
    for (const part of ["joined", "sending", "tokens"])
      await read(`${person.id}/${part}`, 403, person);
  });
});

describe("用户 · 发出", () => {
  it("has the merchants, the current one first, with what holds each and no key", async () => {
    const now = Date.now();
    await merchant(person, "旧的", { current: false, createdAt: now - 9000 });
    await merchant(person, "正在用的", {
      createdAt: now - HOUR,
      quotaUntil: now + HOUR,
    });
    const { text, body } = await read<AdminUserSending>(`${person.id}/sending`);
    expect(text).not.toContain("SECRET-KEY");
    expect(text).not.toContain("client-");
    expect(body.merchants).toMatchObject([
      {
        label: "正在用的",
        current: true,
        credential: "passed",
        stop: { by: "quota", until: now + HOUR },
      },
      { label: "旧的", current: false, stop: null },
    ]);
  });

  it("has the week's 份 while they are limited, and none otherwise", async () => {
    expect(
      (await read<AdminUserSending>(`${person.id}/sending`)).body.quota,
    ).toEqual({ limited: false });
    await env.DB.prepare(
      "UPDATE share_quota_settings SET enabled=1,version=version+1",
    ).run();
    const { quota } = (await read<AdminUserSending>(`${person.id}/sending`))
      .body;
    expect(quota).toMatchObject({ limited: true, packs: [] });
    if (quota.limited) {
      expect(quota.weekly).toBeGreaterThan(0);
      expect(quota.weeks[0]?.used).toBe(0);
    }
    await read(`${crypto.randomUUID()}/sending`, 404);
  });
});

describe("用户 · 令牌", () => {
  it("lists them without the address each was used from", async () => {
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO personal_tokens
      (id,user_id,name,token_hash,last_four,created_at,expires_at,last_used_at,last_used_ip,use_count)
      VALUES (?,?,'脚本',?,'ab12',?,?,?,'203.0.113.9',7)`)
      .bind(
        crypto.randomUUID(),
        person.id,
        crypto.randomUUID(),
        now - HOUR,
        now + HOUR,
        now - 1000,
      )
      .run();
    const { text, body } = await read<{ tokens: AdminUserToken[] }>(
      `${person.id}/tokens`,
    );
    expect(text).not.toContain("203.0.113.9");
    expect(text).not.toContain("lastUsedIp");
    expect(body.tokens).toMatchObject([
      { name: "脚本", lastFour: "ab12", status: "active", useCount: 7 },
    ]);
  });
});
