// 付款's search (redesign/07 §10): what was typed is read by its shape, and
// each shape goes by its own index. One condition with everything in it
// (seven ORs over three joined tables) read every payment twice, each with
// its claim, 红包 and person: 265,900 rows a search at 29,700 payments.
import { normalizeActivityUuid } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { type BindValue, parseActivitySearch } from "./query";

/**
 * Where a list of payments starts from: a condition on payment_tasks `p`,
 * and the index it goes by. As the lead it is written plainly; beside a
 * narrower one its column carries a unary plus, so SQLite does not weigh it.
 */
export type PaymentLead = {
  index: string;
  sql: (lead: boolean) => string;
  values: BindValue[];
};

const column = (lead: boolean, name: string) => `${lead ? "" : "+"}p.${name}`;

const PRIMARY_KEY = "sqlite_autoindex_payment_tasks_1";

export const byIds = (sql: string, values: BindValue[]): PaymentLead => ({
  index: PRIMARY_KEY,
  sql: (lead) => `${column(lead, "id")} IN (${sql})`,
  values,
});

export const byActivity = (activityId: string): PaymentLead => ({
  index: "payment_tasks_claim_idx",
  sql: (lead) =>
    `${column(lead, "claim_id")} IN (SELECT id FROM claims WHERE activity_id=?)`,
  values: [activityId],
});

export const byMerchant = (merchantId: string): PaymentLead => ({
  index: "payment_tasks_merchant_time_idx",
  sql: (lead) => `${column(lead, "merchant_id")}=?`,
  values: [merchantId],
});

const byClaim = (claimId: string): PaymentLead => ({
  index: "payment_tasks_claim_idx",
  sql: (lead) => `${column(lead, "claim_id")}=?`,
  values: [claimId],
});

/**
 * Someone's payments by their LINUX DO ID, real and simulated, and those of
 * theirs turned into 🐟 (paid to the 站长, claim-convert-design §2.2), found
 * from their claims.
 */
const byPerson = (externalIds: string[]): PaymentLead => {
  const ids = JSON.stringify(externalIds);
  return byIds(
    `SELECT q.id FROM payment_tasks q INDEXED BY payment_tasks_recipient_status_idx
      WHERE q.recipient_id IN (SELECT value FROM json_each(?) UNION ALL SELECT 'simulation:' || value FROM json_each(?))
        AND q.conversion_id IS NULL
      UNION ALL SELECT q.id FROM users u JOIN claims c INDEXED BY claims_user_time_idx ON c.user_id=u.id
        JOIN payment_tasks q INDEXED BY payment_tasks_claim_idx ON q.claim_id=c.id
      WHERE u.provider='linux_do' AND u.external_id IN (SELECT value FROM json_each(?))
        AND q.conversion_id IS NOT NULL`,
    [ids, ids, ids],
  );
};

/** A 业务单号 of any kind: hb.lafi.sh_…, hb.lafi.sh_out_…, the earlier hb_…. */
const BUSINESS_NUMBER = /^hb[a-z]*(?:\.[a-z.]+)?_/i;
/** Credit's 订单号: a run of digits in it; never a name half typed. */
const ORDER_NUMBER = /^(?=.*\d{4})[A-Za-z0-9_-]{4,64}$/;

/** What an id of ours is the id of; the first that has it. */
async function whatIs(env: ApiBindings, id: string) {
  const row = await env.DB.prepare(
    `SELECT CASE
        WHEN EXISTS(SELECT 1 FROM payment_tasks WHERE id=?1) THEN 'payment'
        WHEN EXISTS(SELECT 1 FROM merchants WHERE id=?1) THEN 'merchant'
        WHEN EXISTS(SELECT 1 FROM activities WHERE id=?1) THEN 'activity'
        WHEN EXISTS(SELECT 1 FROM claims WHERE id=?1) THEN 'claim'
        WHEN EXISTS(SELECT 1 FROM balance_withdrawals WHERE id=?1) THEN 'withdrawal' END AS kind,
      (SELECT external_id FROM users WHERE id=?1) AS external`,
  )
    .bind(id)
    .first<{ kind: string | null; external: string | null }>();
  switch (row?.kind) {
    case "merchant":
      return byMerchant(id);
    case "activity":
      return byActivity(id);
    case "claim":
      return byClaim(id);
    case "withdrawal":
      return byIds("SELECT id FROM payment_tasks WHERE withdrawal_id=?", [id]);
    case "payment":
      return byIds("?", [id]);
    default:
      return row?.external ? byPerson([row.external]) : null;
  }
}

/**
 * The payments a search means; null when nothing has that name or number.
 * It takes a 业务单号, any id in full (付款, 红包, 商户, 用户), a Client ID,
 * a 红包 link or 表情码, a whole username or LINUX DO ID, and Credit's 订单号.
 */
export async function searchPayments(
  env: ApiBindings,
  typed: string,
): Promise<PaymentLead | null> {
  const q = typed.trim();
  const uuid = normalizeActivityUuid(q);
  if (uuid) return whatIs(env, uuid);
  // By Client ID and number: one index search for each app there ever was.
  if (BUSINESS_NUMBER.test(q)) {
    const task = await env.DB.prepare(
      `SELECT id FROM payment_tasks INDEXED BY payment_tasks_business_unique
        WHERE client_id IN (SELECT client_id FROM merchant_client_ids) AND business_no=? LIMIT 1`,
    )
      .bind(q)
      .first<{ id: string }>();
    if (task) return byIds("?", [task.id]);
  }
  const activity = parseActivitySearch(q, env.APP_ORIGIN);
  if (activity.kind === "activity") return byActivity(activity.id);
  if (activity.kind === "topic") return null;

  const name = q.replace(/^@/, "");
  const number = /^\d{1,20}$/.test(q);
  const [client, people, paid] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      "SELECT merchant_id AS id FROM merchant_client_ids WHERE client_id=?",
    ).bind(q),
    // Whole, in any case; LIKE would read everyone.
    env.DB.prepare(
      `SELECT external_id AS id FROM users INDEXED BY users_lower_username_idx
        WHERE lower(username)=lower(?) AND provider='linux_do' LIMIT 10`,
    ).bind(name),
    // A LINUX DO ID, signed in here or not.
    env.DB.prepare(
      `SELECT value AS id FROM json_each(?) WHERE
        EXISTS(SELECT 1 FROM users WHERE provider='linux_do' AND external_id=value)
        OR EXISTS(SELECT 1 FROM payment_tasks WHERE recipient_id IN (value,'simulation:' || value))`,
    ).bind(JSON.stringify(number ? [q] : [])),
  ]);
  const merchant = client?.results[0];
  if (merchant) return byMerchant(merchant.id);
  const found = [...(people?.results ?? []), ...(paid?.results ?? [])];
  if (found.length) return byPerson(found.map((row) => row.id));
  if (!ORDER_NUMBER.test(q) || BUSINESS_NUMBER.test(q)) return null;
  // No index has Credit's 订单号: this one reads the payments through, once,
  // only for what looks like one and is nobody's name or number.
  const order = await env.DB.prepare(
    "SELECT id FROM payment_tasks WHERE external_order_id=? LIMIT 1",
  )
    .bind(q)
    .first<{ id: string }>();
  return order ? byIds("?", [order.id]) : null;
}
