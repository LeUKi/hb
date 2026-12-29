import { env } from "cloudflare:test";
import { emptyActivityInput } from "@hb/contracts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { emailAssociatedData } from "../src/auth/oauth";
import type { ApiBindings } from "../src/env";
import { sendMissedEvents } from "../src/notices/events";
import { sweepPermits } from "../src/notices/mini";
import { handleNoticeBatch, notify, sweepNotices } from "../src/notices/outbox";
import { runMaintenance } from "../src/scheduled";
import { encryptString } from "../src/security/crypto";
import {
  type Actor,
  actor,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";

// 私信通知 when the database, the queue or the 社区 fails for a moment
// (docs/notification-design.md §2.3): everyone is told, and told once.

const MINUTE = 60_000;
const GAME = `export function judge() { return { add: 10, message: "记下了" }; }`;
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add", expect: { pending: 10 } }],
});

let author: Actor;
let enqueued: string[] = [];
/** So many puts on the queue fail first. */
let queueDown = 0;
const bindings = {
  ...env,
  APP_ORIGIN: origin,
  NOTICE_QUEUE: {
    sendBatch: async (messages: Iterable<{ body: { id: string } }>) => {
      if (queueDown > 0) {
        queueDown -= 1;
        throw new Error("queue sendBatch failed");
      }
      enqueued.push(...[...messages].map(({ body }) => body.id));
    },
  },
} as unknown as ApiBindings;
/** With a mailbox to send from. */
const mailing = {
  ...bindings,
  NOTICE_SMTP_USER: "site@linux.do",
  NOTICE_SMTP_TOKEN: "token",
} as ApiBindings;

beforeAll(async () => {
  const admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit: 100,
    daily_open_limit_plus: 100,
  });
  await plus(author);
  await give(admin, author, "100.00");
  await check(author, GAME, TESTS);
  await env.DB.prepare(
    "UPDATE mini_settings SET notices_on=1,kinds_off='[]' WHERE id='global'",
  ).run();
});
afterEach(() => {
  vi.restoreAllMocks();
  enqueued = [];
  queueDown = 0;
});

const draft = () =>
  createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: { ...coded({}, { code: GAME, tests: TESTS }), title: "三国杀" },
  });

/** `count` 微通知 kept for `label`. */
async function fill(userId: string, label: string, count = 1, at = Date.now()) {
  for (let index = 0; index < count; index += 1)
    await env.DB.prepare(
      `INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
       VALUES (?1,?2,?3,?4,'https://linux.do/mini-app-api/notification-deliveries','message',?7,'ready',?5,?6,?5)`,
    )
      .bind(
        `mp_${crypto.randomUUID()}`,
        userId,
        crypto.randomUUID(),
        await encryptString("token", bindings, `mini-permit:${userId}`),
        at,
        Date.now() + 30 * 86_400_000,
        label,
      )
      .run();
}
const kept = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT reserved_for AS label FROM mini_permits WHERE user_id=? AND state='ready' ORDER BY 1",
    )
      .bind(userId)
      .all<{ label: string }>()
  ).results.map(({ label }) => label);

const statusOf = (key: string) =>
  env.DB.prepare("SELECT status FROM notifications WHERE dedupe_key=?")
    .bind(key)
    .first<string>("status");
const waiting = (id: string) =>
  env.DB.prepare(
    "SELECT COUNT(*) AS n FROM opening_watchers WHERE activity_id=?",
  )
    .bind(id)
    .first<number>("n");
const watch = (id: string, userId: string) =>
  env.DB.prepare(
    "INSERT INTO opening_watchers (activity_id,user_id,created_at,mail) VALUES (?,?,?,0)",
  )
    .bind(id, userId, Date.now())
    .run();

const watchSquare = (userId: string) =>
  env.DB.prepare(
    "INSERT INTO square_watchers (user_id,created_at,mail) VALUES (?,?,0)",
  )
    .bind(userId, Date.now() - MINUTE)
    .run();

function delivery(ids: string[]) {
  const acked: string[] = [];
  const retried: { id: string; delay?: number }[] = [];
  const batch = {
    queue: "hb-local-notices",
    messages: ids.map((id) => ({
      id,
      body: { type: "notice.send", id },
      timestamp: new Date(),
      attempts: 1,
      ack: () => acked.push(id),
      retry: (options?: { delaySeconds?: number }) =>
        retried.push({ id, delay: options?.delaySeconds }),
    })),
    ackAll() {},
    retryAll() {},
  } as unknown as MessageBatch<unknown>;
  return { batch, acked, retried };
}
const noMail = (async () => {
  throw new Error("no mail for these");
}) as unknown as Parameters<typeof handleNoticeBatch>[2];

/** The database, `fails` asked before each statement or batch is run. */
const failing = (fails: (sql: string) => boolean) =>
  new Proxy(env.DB, {
    get(target, key) {
      if (key === "prepare")
        return (sql: string) => {
          const refuse = () => {
            if (fails(sql)) throw new Error("D1_ERROR: writes refused");
          };
          const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
            new Proxy(statement, {
              get(inner, name) {
                const value = Reflect.get(inner, name);
                if (typeof value !== "function") return value;
                if (name === "bind")
                  return (...values: unknown[]) => wrap(inner.bind(...values));
                return async (...args: unknown[]) => {
                  refuse();
                  return value.apply(inner, args);
                };
              },
            });
          return wrap(target.prepare(sql));
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

/** The database, the answer to this one's opening lost once written. */
function losing(id: string) {
  let lost = false;
  const DB = new Proxy(env.DB, {
    get(db, name) {
      const value = Reflect.get(db, name);
      if (name === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const results = await db.batch(statements);
          if (
            !lost &&
            (await db
              .prepare("SELECT opened_at FROM activities WHERE id=?")
              .bind(id)
              .first("opened_at")) !== null
          ) {
            lost = true;
            throw new Error("D1_ERROR: network connection lost");
          }
          return results;
        };
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  return { DB, lost: () => lost };
}

/** Someone the 社区 can mail. */
async function mailable() {
  const person = await actor();
  const externalId = await env.DB.prepare(
    "SELECT external_id FROM users WHERE id=?",
  )
    .bind(person.id)
    .first<string>("external_id");
  await env.DB.prepare("UPDATE users SET email_ciphertext=? WHERE id=?")
    .bind(
      await encryptString(
        `${externalId}@privaterelay.linux.do`,
        bindings,
        emailAssociatedData("linux_do", externalId ?? ""),
      ),
      person.id,
    )
    .run();
  return person;
}
async function mailTo(person: Actor) {
  await notify(bindings, {
    userId: person.id,
    kind: "tip_received",
    key: `tip_received:${crypto.randomUUID()}`,
    subject: "s",
    body: "b",
  });
  return enqueued.at(-1) ?? "";
}

describe("everyone is written down", () => {
  const crowd = async () => {
    const ids = Array.from({ length: 250 }, () => crypto.randomUUID());
    await env.DB.prepare(
      `INSERT INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
       SELECT value,'linux_do','w_'||substr(value,1,8),'w_'||substr(value,1,8),'W',1,?2,?2 FROM json_each(?1)`,
    )
      .bind(JSON.stringify(ids), Date.now())
      .run();
    const draw = crypto.randomUUID();
    return {
      notices: ids.map((userId) => ({
        userId,
        kind: "draw_won" as const,
        key: `draw_won:${draw}:${userId}`,
        subject: "你中了",
        body: "你中了",
      })),
      written: () =>
        env.DB.prepare(
          "SELECT COUNT(*) AS n FROM notifications WHERE dedupe_key LIKE ?",
        )
          .bind(`draw_won:${draw}:%`)
          .first<number>("n"),
    };
  };

  it("past the first hundred when a put on the queue fails, the cron queueing those left", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { notices, written } = await crowd();
    queueDown = 1;
    expect(await notify(bindings, notices)).toBe(true);
    expect(await written()).toBe(250);
    expect(enqueued).toHaveLength(150);
    await sweepNotices(bindings, Date.now() + 11 * MINUTE);
    expect(new Set(enqueued).size).toBeGreaterThanOrEqual(250);
  });

  it("when one write fails, and says so when it fails twice, the rest written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const times of [1, 2]) {
      const { notices, written } = await crowd();
      let left = times;
      const DB = failing(
        (sql) => sql.startsWith("INSERT INTO notifications") && left-- > 0,
      );
      expect(await notify({ ...bindings, DB }, notices)).toBe(times === 1);
      expect(await written()).toBe(times === 1 ? 250 : 150);
    }
  });
});

describe("an opening nobody was told of", () => {
  it("is told of though the answer to its write was lost", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [saved, person] = [await draft(), await actor()];
    await fill(person.id, `opening:${saved.id}`);
    await watch(saved.id, person.id);
    const { DB, lost } = losing(saved.id);
    await openActivity({ ...bindings, DB }, saved.id, author.id, saved.version);
    expect(lost()).toBe(true);
    expect(await statusOf(`opening_watch:${saved.id}:${person.id}`)).toBe(
      "queued",
    );
    expect(await waiting(saved.id)).toBe(0);
  });

  it("is made good by the cron when their notices could not be written, or it was cut short", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [saved, person] = [await draft(), await actor()];
    await fill(person.id, `opening:${saved.id}`);
    await watch(saved.id, person.id);
    const key = `opening_watch:${saved.id}:${person.id}`;
    const DB = failing((sql) => sql.startsWith("INSERT INTO notifications"));
    await openActivity({ ...bindings, DB }, saved.id, author.id, saved.version);
    expect(await statusOf(key)).toBeNull();
    // Still waiting, their 微通知 kept for it.
    expect(await waiting(saved.id)).toBe(1);
    const slot = Math.ceil(Date.now() / 900_000) * 900_000 + 900_000;
    await runMaintenance(bindings, slot);
    expect(await statusOf(key)).toBe("queued");
    expect(await waiting(saved.id)).toBe(0);
    expect(await kept(person.id)).toEqual([`opening:${saved.id}`]);
  });

  it("is told once to who waits for it and for the 广场's next, their notice late", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [saved, person] = [await draft(), await actor()];
    await fill(person.id, `opening:${saved.id}`);
    await fill(person.id, "square");
    await watch(saved.id, person.id);
    await watchSquare(person.id);
    // Written neither time; the 广场's right after would be.
    let left = 2;
    const DB = failing(
      (sql) => sql.startsWith("INSERT INTO notifications") && left-- > 0,
    );
    await openActivity({ ...bindings, DB }, saved.id, author.id, saved.version);
    expect(await waiting(saved.id)).toBe(1);
    await sendMissedEvents(bindings, Date.now() + 2 * MINUTE);
    expect(await statusOf(`opening_watch:${saved.id}:${person.id}`)).toBe(
      "queued",
    );
    expect(await statusOf(`square_watch:${saved.id}:${person.id}`)).toBeNull();
    expect(await kept(person.id)).toEqual([`opening:${saved.id}`, "square"]);
    await env.DB.prepare("DELETE FROM square_watchers").run();
  });

  it("is told of in the 广场 though the answer to a 限时开奖's opening was lost", async () => {
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: {
        ...emptyActivityInput(),
        title: "开奖",
        rewardType: "ldc",
        funding: "balance",
        merchantId: "",
        participationMode: "password",
        passwords: ["暗号2026"],
        forceDedicated: true,
        joinSquare: true,
        allocation: "random",
        money: {
          mode: "timed_draw",
          totalAmount: "1.00",
          count: 2,
          participantLimit: null,
          countdownSeconds: 600,
          algorithm: "double_mean_v1",
          distributeFullPool: true,
        },
      },
    });
    const person = await actor();
    await fill(person.id, "square");
    await watchSquare(person.id);
    const { DB, lost } = losing(saved.id);
    await openActivity({ ...bindings, DB }, saved.id, author.id, saved.version);
    expect(lost()).toBe(true);
    expect(await statusOf(`square_watch:${saved.id}:${person.id}`)).toBe(
      "queued",
    );
  });

  it("keeps the 广场's 微通知 for the next 红包 when no notice was written for it", async () => {
    const [saved, person] = [await draft(), await actor()];
    // Spent (spendSquare) as the opening was cut short.
    await fill(person.id, `square:${saved.id}`, 1, Date.now() - 11 * MINUTE);
    await sweepPermits(bindings, Math.ceil(Date.now() / 900_000) * 900_000);
    expect(await kept(person.id)).toEqual(["square"]);
    expect(
      await env.DB.prepare("SELECT mail FROM square_watchers WHERE user_id=?")
        .bind(person.id)
        .first<number>("mail"),
    ).toBe(0);
  });
});

it("tells a sender of a pause whose own word was lost, once", async () => {
  const saved = await draft();
  await openActivity(bindings, saved.id, author.id, saved.version);
  const key = `judge_paused:${saved.id}`;
  await sendMissedEvents(bindings, Date.now() + 2 * MINUTE);
  expect(await statusOf(key)).toBeNull();
  await env.DB.prepare(
    "UPDATE activity_code SET paused_at=? WHERE activity_id=?",
  )
    .bind(Date.now(), saved.id)
    .run();
  await sendMissedEvents(bindings, Date.now() + 2 * MINUTE);
  expect(await statusOf(key)).toBe("queued");
  enqueued = [];
  await sendMissedEvents(bindings, Date.now() + 2 * MINUTE);
  expect(enqueued).toEqual([]);
});

describe("its tries", () => {
  it.each([undefined, "NOTIFICATION_RATE_LIMITED"])(
    "are spread when the 社区 is asked too fast (code %s), one post each, whatever else is on the queue",
    async (code) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const person = await actor();
      await fill(person.id, "any", 4);
      const key = `judge:${crypto.randomUUID()}:${person.id}:1`;
      await notify(bindings, {
        userId: person.id,
        kind: "judge_wake",
        key,
        subject: "s",
        body: "b",
        mini: { title: "t", text: "x", kind: "judge", only: true },
      } as Parameters<typeof notify>[1]);
      const id = enqueued.at(-1) ?? "";
      let posts = 0;
      const run = async () => {
        const each = delivery([id]);
        await handleNoticeBatch(
          each.batch,
          bindings,
          noMail,
          undefined,
          (async () => {
            posts += 1;
            return Response.json({ code }, { status: 429 });
          }) as typeof fetch,
        );
        return each;
      };
      expect((await run()).retried).toEqual([{ id, delay: 60 }]);
      expect(posts).toBe(1);
      // Another message of the same notice, before its time: let go.
      expect((await run()).acked).toEqual([id]);
      expect(posts).toBe(1);
      const real = Date.now.bind(Date);
      vi.spyOn(Date, "now").mockImplementation(() => real() + MINUTE);
      expect((await run()).retried).toEqual([{ id, delay: 300 }]);
      expect(posts).toBe(2);
      expect(await statusOf(key)).toBe("queued");
    },
  );

  it("send no mail while the database reads and does not write", async () => {
    const id = await mailTo(await mailable());
    const DB = failing((sql) => /^\s*(UPDATE|INSERT|DELETE)/.test(sql));
    let went = 0;
    const each = delivery([id]);
    await handleNoticeBatch(
      each.batch,
      { ...mailing, DB },
      async (_account, mails) => {
        went += mails.length;
        return [];
      },
    );
    expect(went).toBe(0);
    expect(each.retried).toEqual([{ id, delay: 60 }]);
  });

  it("wait no gap for anyone after a 微通知, which is not a mail, only for its own reader", async () => {
    const person = await mailable();
    await env.DB.prepare(
      `INSERT INTO notifications (id,user_id,kind,dedupe_key,subject,body,status,attempts,created_at,updated_at,sent_at,channel)
       VALUES (?1,?2,'judge_wake',?1,'s','b','sent',1,?3,?3,?3,'mini')`,
    )
      .bind(`nt_${crypto.randomUUID()}`, person.id, Date.now())
      .run();
    const id = await mailTo(person);
    let seen: unknown;
    await handleNoticeBatch(
      delivery([id]).batch,
      mailing,
      async (_account, mails, _open, pace) => {
        seen = { lastAny: pace?.lastAny, people: pace?.lastSent?.size };
        return mails.map((mail) => ({
          id: mail.id,
          ok: true as const,
          at: Date.now(),
          via: "linux_do" as const,
        }));
      },
    );
    expect(seen).toEqual({ lastAny: undefined, people: 1 });
  });
});
