import { env } from "cloudflare:test";
import { emptyActivityInput } from "@hb/contracts";
import { passwordAssociatedData } from "../src/activities/storage";
import { encryptString } from "../src/security/crypto";

// A 商户直发 红包's claim whose payment Credit refused, and its 转入🐟额
// (docs/claim-convert-design.md), as rows: written past the service, as its
// batches write them.

export type Row = Record<string, string | number | null>;

export const statement = (db: D1Database, table: string, row: Row) => {
  const columns = Object.keys(row);
  return db
    .prepare(
      `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
    )
    .bind(...Object.values(row));
};
export const insert = (table: string, row: Row) =>
  statement(env.DB, table, row).run();
export const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();
export const id = () => crypto.randomUUID();
export const rows = (...list: Row[]) => list;

export const now = Date.now();
let nextExternalId = 910_000 + Math.floor(Math.random() * 10_000);
const DIGEST = "a".repeat(64);

type Person = { id: string; externalId: string; username: string };
/** The 站长, whose platform app and Credit account the LDC goes to. */
export let siteOwner: Person;

export const personRow = (who: Person): Row => ({
  id: who.id,
  external_id: who.externalId,
  username: who.username,
  display_name: "测试用户",
  created_at: now,
  updated_at: now,
});
export function newPerson(): Person {
  const externalId = String(nextExternalId++);
  return { id: id(), externalId, username: `convert_${externalId}` };
}
export async function person() {
  const who = newPerson();
  await insert("users", personRow(who));
  return who;
}
/** An author has one 商户 in use: made once, for each of their 红包. */
const shops = new Map<string, { id: string; client_id: string }>();

async function merchant(author: Person, kind: "author" | "platform") {
  const made = shops.get(`${kind}:${author.id}`);
  if (made) return made;
  const row = {
    id: id(),
    author_id: author.id,
    request_id: id(),
    request_digest: "test",
    client_id: `convert_${id()}`,
    label: "测试商户",
    mode: "real",
    kind,
    created_at: now,
    updated_at: now,
  } satisfies Row;
  await insert("merchants", row);
  shops.set(`${kind}:${author.id}`, row);
  return row;
}

/** A 口令 for a claim to name; what it says is not asked here. */
export const passwordRow = (
  activityId: string,
  ciphertext = "unused",
): Row => ({
  id: `password-${activityId}`,
  activity_id: activityId,
  digest: activityId,
  ciphertext,
  position: 0,
  created_at: now,
});

/** Each file's runtime starts with none. */
export async function setUpSiteOwner() {
  siteOwner = await person();
  await merchant(siteOwner, "platform");
}

/** A 商户直发 红包 claimed once, its payment as Credit left it. */
export async function claimed({
  author,
  claimant: taker,
  convert = 1,
  reason = "recipient",
  status = "attention",
}: {
  author?: Person;
  claimant?: Person;
  convert?: number;
  reason?: string;
  status?: string;
} = {}) {
  const sender = author ?? (await person());
  const claimant = taker ?? (await person());
  const shop = await merchant(sender, "author");
  const activityId = id();
  const inventoryId = id();
  const claimId = id();
  await insert("activities", {
    id: activityId,
    author_id: sender.id,
    creation_request_id: id(),
    creation_digest: "test",
    title: "转入测试",
    merchant_id: shop.id,
    payment_mode: "real",
    funding: "merchant",
    reward_type: "ldc",
    force_dedicated: 0,
    convert_to_balance: convert,
    join_square: 1,
    allocation: "sequential",
    config: JSON.stringify({
      ...emptyActivityInput(),
      merchantId: shop.id,
      money: { mode: "fixed", totalAmount: "37.60", count: 2 },
    }),
    total_count: 2,
    claimed_count: 1,
    created_at: now - 100,
    updated_at: now,
    opened_at: now - 50,
    deadline: now + 86_400_000,
  });
  await insert("reward_inventory", {
    id: inventoryId,
    activity_id: activityId,
    position: 0,
    kind: "ldc",
    amount_minor: 1880,
    created_at: now,
  });
  await insert(
    "activity_passwords",
    passwordRow(
      activityId,
      await encryptString(
        "测试口令",
        env,
        passwordAssociatedData(activityId, `password-${activityId}`),
      ),
    ),
  );
  await insert("claims", {
    id: claimId,
    activity_id: activityId,
    user_id: claimant.id,
    inventory_id: inventoryId,
    password_id: `password-${activityId}`,
    claimed_at: now,
  });
  const payment = {
    id: id(),
    claim_id: claimId,
    merchant_id: shop.id,
    client_id: shop.client_id,
    business_no: `hb.lafi.sh_${claimId.replaceAll("-", "")}`,
    recipient_id: claimant.externalId,
    recipient_username: claimant.username,
    amount_minor: 1880,
    mode: "real",
    recovery_policy: "claim_same_order_v1",
    parameter_digest: DIGEST,
    next_run_at: 0,
    created_at: now,
    updated_at: now,
  } satisfies Row;
  await insert("payment_tasks", payment);
  const f = { sender, claimant, shop, activityId, claimId, payment };
  await refused(payment.id, reason);
  await run("UPDATE payment_tasks SET status=? WHERE id=?", status, payment.id);
  return f;
}
export type Claimed = Awaited<ReturnType<typeof claimed>>;

/** Credit turned a payment down and made no order: the request, and the stop. */
export async function refused(taskId: string, reason: string) {
  await insert("payment_attempts", {
    id: id(),
    task_id: taskId,
    token: id(),
    operation: "send",
    outcome: "rejected",
    reason,
    no_order_evidence: "protocol_rejection_v1",
    http_status: 400,
    credential_version: 1,
    started_at: now,
    finished_at: now + 1,
  });
  await run(
    "UPDATE payment_tasks SET status='attention',reason=?1,send_block_reason=?1,first_send_at=? WHERE id=?",
    reason,
    now,
    taskId,
  );
}

export const conversionOf = (f: Claimed, change: Row = {}) => ({
  id: id(),
  claim_id: f.claimId,
  activity_id: f.activityId,
  user_id: f.claimant.id,
  task_id: f.payment.id,
  via: "payment",
  triggered_by: "claimant",
  merchant_id: f.shop.id,
  client_id: f.shop.client_id,
  business_no: `hb.lafi.sh_cv_${f.claimId.replaceAll("-", "")}`,
  recipient_user_id: siteOwner.id,
  recipient_id: siteOwner.externalId,
  recipient_username: siteOwner.username,
  amount_minor: 1880,
  fee_percent: 15,
  fee_minor: 282,
  credit_minor: 1598,
  settings_version: 1,
  status: "sending",
  created_at: now,
  updated_at: now,
  ...change,
});
export const supersede = (f: Claimed) =>
  run(
    "UPDATE payment_tasks SET status='failed',reason='converted',next_action='none',superseded_at=? WHERE id=?",
    now,
    f.payment.id,
  );
export const paymentOf = (
  f: Claimed,
  conversion: ReturnType<typeof conversionOf>,
  change: Row = {},
) => ({
  ...f.payment,
  id: id(),
  business_no: conversion.business_no,
  recipient_id: conversion.recipient_id,
  recipient_username: conversion.recipient_username,
  conversion_id: conversion.id,
  ...change,
});

/** Converted: the record, the refused payment superseded, the one to the 站长. */
export async function converted() {
  const f = await claimed();
  const conversion = conversionOf(f);
  await insert("claim_conversions", conversion);
  await supersede(f);
  const payment = paymentOf(f, conversion);
  await insert("payment_tasks", payment);
  return { ...f, conversion, second: payment };
}
export const confirm = (taskId: string) =>
  run(
    "UPDATE payment_tasks SET status='confirmed',external_order_id=?,order_observed_at=?,order_evidence='query',confirmed_at=? WHERE id=?",
    `TRADE-${taskId}`,
    now,
    now,
    taskId,
  );
export const finish = (conversionId: string, at = now + 5) =>
  run(
    "UPDATE claim_conversions SET status='done',credited_at=?1,updated_at=?1 WHERE id=?2",
    at,
    conversionId,
  );
export const credit = (
  conversion: ReturnType<typeof conversionOf>,
  change: Row = {},
) =>
  insert("balance_entries", {
    id: id(),
    user_id: conversion.user_id,
    kind: "hongbao",
    available_delta_minor: conversion.credit_minor,
    locked_delta_minor: 0,
    lock_id: conversion.id,
    claim_id: conversion.claim_id,
    created_at: now + 5,
    ...change,
  });
