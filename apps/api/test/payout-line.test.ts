import { env } from "cloudflare:test";
import { PAYMENT_LINE_MAX } from "@hb/contracts";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accountPaymentDetail } from "../src/payments/account-queries";
import { linePlaces, paymentLine, paymentLineSql } from "../src/payments/line";
import { resetMerchantHistory } from "./reset-merchant-history";

// 待发放's place in its merchant's line (docs/payout-line-design.md).

const at = Date.parse("2026-12-25T04:00:00Z");
const author = "line-author";
const merchant = "line-merchant";
const hongbao = "line-hongbao";
const other = "line-hongbao-other";
let shares = 0;

// Payments of any state, made straight: what guards their making is tested
// where they are made. This file's database is its own.
beforeAll(async () => {
  const guards = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='payment_tasks'",
  ).all<{ name: string }>();
  await env.DB.batch(
    guards.results.map(({ name }) => env.DB.prepare(`DROP TRIGGER ${name}`)),
  );
});

beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  await env.DB.batch(
    [
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "claims",
      "reward_inventory",
      "activity_passwords",
      "activities",
      "merchants",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await env.DB.batch([
    person(author),
    person("another-author"),
    ...[
      [merchant, author],
      ["another-merchant", "another-author"],
    ].map(([id, sender]) =>
      env.DB.prepare(
        "INSERT INTO merchants(id,author_id,client_id,mode,label,request_id,request_digest,created_at,updated_at) VALUES(?,?,?,'simulation','m',?,'d',?,?)",
      ).bind(id, sender, `client-${id}`, `request-${id}`, at, at),
    ),
    ...[hongbao, other].map((id) =>
      env.DB.prepare(
        "INSERT INTO activities(id,author_id,creation_request_id,creation_digest,title,merchant_id,payment_mode,reward_type,force_dedicated,allocation,config,total_count,claimed_count,created_at,updated_at,opened_at,deadline) VALUES(?,?,?,'d','t',?,'simulation','ldc',0,'sequential','{}',9,0,?,?,?,?)",
      ).bind(id, author, `create-${id}`, merchant, at, at, at, at + 86_400_000),
    ),
    ...[hongbao, other].map((id) =>
      env.DB.prepare(
        "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,?,'x',0,?)",
      ).bind(`password-${id}`, id, id, at),
    ),
  ]);
});

function person(id: string) {
  return env.DB.prepare(
    "INSERT INTO users(id,external_id,username,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?)",
  ).bind(id, id, id, id, at, at);
}

/** `name`'s share of a 红包, its payment `second`s into the line. */
async function waits(
  name: string,
  second: number,
  options: { status?: string; activity?: string; merchant?: string } = {},
) {
  const activity = options.activity ?? hongbao;
  await env.DB.batch([
    person(name),
    env.DB.prepare(
      "INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at) VALUES(?,?,?,'ldc',10,?)",
    ).bind(`share-${name}`, activity, ++shares, at),
    env.DB.prepare(
      "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) VALUES(?,?,?,?,?,?)",
    ).bind(
      `claim-${name}`,
      activity,
      name,
      `share-${name}`,
      `password-${activity}`,
      at + second,
    ),
    env.DB.prepare(
      "INSERT INTO payment_tasks(id,source,claim_id,merchant_id,client_id,business_no,recipient_id,recipient_username,amount_minor,mode,status,next_run_at,created_at,updated_at) VALUES(?,'claim',?,?,'c',?,'simulation:1',?,10,'simulation',?,0,?,?)",
    ).bind(
      `pay-${name}`,
      `claim-${name}`,
      options.merchant ?? merchant,
      `hb_${name}`,
      name,
      options.status ?? "pending",
      at + second * 1000,
      at,
    ),
  ]);
}

const setMerchant = (assignments: string) =>
  env.DB.prepare(`UPDATE merchants SET ${assignments} WHERE id=?`)
    .bind(merchant)
    .run();

describe("a payment's place in its merchant's line", () => {
  it("counts the merchant's open payments before it, whatever 红包 they are from", async () => {
    await waits("done", 1, { status: "confirmed" });
    await waits("over", 2, { status: "failed" });
    await waits("stopped", 3, { status: "attention" });
    await waits("sending", 4, { status: "sending" });
    await waits("elsewhere", 5, { activity: other });
    await waits("second", 6);
    await waits("last", 7);
    await waits("stranger", 1, { merchant: "another-merchant" });

    expect(await paymentLine(env, "pay-elsewhere", at)).toEqual({ ahead: 1 });
    expect(await paymentLine(env, "pay-second", at)).toEqual({ ahead: 2 });
    expect(await paymentLine(env, "pay-last", at)).toEqual({ ahead: 3 });
    // Being sent, done, or not there: no place.
    for (const id of ["pay-sending", "pay-done", "pay-stopped", "none"])
      expect(await paymentLine(env, id, at)).toBeNull();

    // The same to everyone waiting in one 红包, and only to them.
    expect(await linePlaces(env, hongbao, at)).toEqual({
      places: new Map([
        ["second", 2],
        ["last", 3],
      ]),
      stalled: false,
      full: false,
    });
    expect((await linePlaces(env, other, at)).places).toEqual(
      new Map([["elsewhere", 1]]),
    );
    expect((await linePlaces(env, "no-such", at)).places.size).toBe(0);
  });

  it("tells the sender too, in its 付款详情, and only while it waits", async () => {
    await waits("done", 1, { status: "confirmed" });
    await waits("stuck", 2, { status: "waiting" });
    await waits("behind", 3);
    const line = async (id: string) =>
      (await accountPaymentDetail(env, author, id)).payment.line;
    expect(await line("pay-behind")).toEqual({ ahead: 1, stalled: true });
    expect(await line("pay-stuck")).toBeUndefined();
    expect(await line("pay-done")).toBeUndefined();
  });

  it("puts one sent again back where it was, so those behind move back", async () => {
    await waits("again", 1, { status: "attention" });
    await waits("behind", 2);
    expect(await paymentLine(env, "pay-behind", at)).toEqual({ ahead: 0 });
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='pending' WHERE id='pay-again'",
    ).run();
    expect(await paymentLine(env, "pay-behind", at)).toEqual({ ahead: 1 });
    expect((await linePlaces(env, hongbao, at)).places.get("behind")).toBe(1);
  });

  it("orders payments of the same moment by their id, as the line itself does", async () => {
    await waits("a", 1);
    await waits("b", 1);
    expect(await paymentLine(env, "pay-a", at)).toEqual({ ahead: 0 });
    expect(await paymentLine(env, "pay-b", at)).toEqual({ ahead: 1 });
    expect((await linePlaces(env, hongbao, at)).places).toEqual(
      new Map([
        ["a", 0],
        ["b", 1],
      ]),
    );
  });

  /** `behind` one payment, the read and the push alike: does it move? */
  const stands = async (now: number) => {
    const read = await paymentLine(env, "pay-behind", now);
    const { places, stalled } = await linePlaces(env, hongbao, now);
    expect(read).toEqual({
      ahead: places.get("behind"),
      ...(stalled ? { stalled } : {}),
    });
    return stalled;
  };

  it("says the line stands still once nothing in it has moved for 30 s", async () => {
    await waits("sending", 1, { status: "sending" });
    await waits("behind", 2);
    await setMerchant(`active_task_id='pay-sending',updated_at=${at}`);
    expect(await stands(at + 30_000)).toBe(false);
    expect(await stands(at + 30_001)).toBe(true);
    // An attempt began.
    await setMerchant(`updated_at=${at + 30_001}`);
    expect(await stands(at + 60_000)).toBe(false);
    // A line that was empty for long: the first has only just come.
    await setMerchant("active_task_id=NULL,updated_at=1");
    await env.DB.prepare(
      `UPDATE payment_tasks SET status='pending',updated_at=${at + 80_000} WHERE id='pay-sending'`,
    ).run();
    expect(await stands(at + 90_000)).toBe(false);
    // Not sent since (sends stopped).
    expect(await stands(at + 120_000)).toBe(true);
  });

  it("says so at once behind a payment that waits for the author's key, or stopped the line for the 站长", async () => {
    await waits("first", 1);
    await waits("behind", 2);
    await setMerchant(`updated_at=${at}`);
    expect(await stands(at)).toBe(false);
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='waiting',reason='credentials' WHERE id='pay-first'",
    ).run();
    expect(await stands(at)).toBe(true);
    const first = (assignments: string) =>
      env.DB.prepare(
        `UPDATE payment_tasks SET ${assignments} WHERE id='pay-first'`,
      ).run();
    // Refused for it and looked up since: each lookup touches both, and
    // still nothing goes out.
    await first(
      `status='reconciling',reason=NULL,send_block_reason='credentials',updated_at=${at}`,
    );
    expect(await stands(at)).toBe(true);
    // Sent, and looked up: an answer is near; not after the fourth in vain.
    await first("send_block_reason='order_observed',query_backoff_count=3");
    expect(await stands(at)).toBe(false);
    await first("query_backoff_count=4");
    expect(await stands(at)).toBe(true);
    await first(
      "status='attention',reason='conflict',send_block_reason='conflict'",
    );
    // Let go of: the next one's turn. Kept: nobody's.
    expect(await stands(at)).toBe(false);
    await setMerchant("active_task_id='pay-first'");
    expect(await stands(at)).toBe(true);
    expect(await paymentLine(env, "pay-behind", at)).toEqual({
      ahead: 0,
      stalled: true,
    });
  });

  it("has no places while the day's limit or the balance holds the line", async () => {
    await waits("first", 1);
    await waits("second", 2);
    const none = async (now: number) => {
      expect(await paymentLine(env, "pay-second", now)).toBeNull();
      expect(await linePlaces(env, hongbao, now)).toEqual({
        places: new Map(),
        stalled: false,
        full: false,
      });
    };
    await setMerchant(`quota_until=${at + 1}`);
    await none(at);
    // Over: they are back.
    expect(await paymentLine(env, "pay-second", at + 1)).toEqual({ ahead: 1 });
    expect((await linePlaces(env, hongbao, at + 1)).places.size).toBe(2);
    // One it refused goes first now: that line moves.
    await env.DB.prepare(
      `UPDATE payment_tasks SET status='waiting',reason='quota',updated_at=${at} WHERE id='pay-first'`,
    ).run();
    await setMerchant(`updated_at=${at}`);
    expect(await paymentLine(env, "pay-second", at + 1)).toEqual({ ahead: 1 });
    expect((await linePlaces(env, hongbao, at + 1)).stalled).toBe(false);
    await setMerchant(`quota_until=NULL,funds_wait_since=${at}`);
    await none(at);
  });

  it("counts no further than PAYMENT_LINE_MAX, reading the line's own index", async () => {
    const n = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${PAYMENT_LINE_MAX + 50})`;
    await env.DB.batch(
      [
        `INSERT INTO users(id,external_id,username,display_name,created_at,updated_at) ${n} SELECT 'fill-'||i,'fill-'||i,'fill-'||i,'x',1,1 FROM n`,
        `INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at) ${n} SELECT 'fill-'||i,'${other}',i,'ldc',10,1 FROM n`,
        `INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) ${n} SELECT 'fill-'||i,'${other}','fill-'||i,'fill-'||i,'password-${other}',1 FROM n`,
        `INSERT INTO payment_tasks(id,source,claim_id,merchant_id,client_id,business_no,recipient_id,recipient_username,amount_minor,mode,status,next_run_at,created_at,updated_at) ${n} SELECT 'fill-'||i,'claim','fill-'||i,'${merchant}','c','hb_fill_'||i,'simulation:1','x',10,'simulation','pending',0,${at}+i,1 FROM n`,
      ].map((sql) => env.DB.prepare(sql)),
    );
    await waits("behind", 60);
    expect(await paymentLine(env, "pay-behind", at)).toEqual({
      ahead: PAYMENT_LINE_MAX,
    });
    // Too far back to be among the places: the line says it is full.
    expect(await linePlaces(env, hongbao, at)).toMatchObject({
      places: new Map(),
      full: true,
    });
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN ${paymentLineSql(at)}`,
    )
      .bind("pay-behind")
      .all<{ detail: string }>();
    const steps = plan.results.map((row) => row.detail).join("\n");
    // A draw's payments share one moment: the id bounds those, too.
    for (const range of [
      "(merchant_id=? AND created_at<?)",
      "(merchant_id=? AND created_at=? AND id<?)",
    ])
      expect(steps).toContain(
        `SEARCH q USING INDEX payment_tasks_merchant_active_order_idx ${range}`,
      );
  });
});
