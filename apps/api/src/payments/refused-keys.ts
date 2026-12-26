// 商户密钥失效 (docs/notification-design.md §3.1): a merchant whose key Credit
// turned down sends nothing until its owner puts in another, and nothing
// ends that wait by itself. The payment engines are not changed: the
// credentials job runs this every five minutes, from what the tables say.
import type { ApiBindings } from "../env";
import { noticePayoutKey } from "../notices/events";
import { heldByKeySql } from "./credentials";

/**
 * The notice of a key's failure, while it lasts: the outbox keeps one row a
 * key, so its owner hears once, whatever is tried meanwhile. Once the key
 * passes, the row gives the name up (`OVER`), and a later failure is told.
 */
const OPEN = "payout_key:";
const OVER = "payout_key_over:";

/** SQL: `m`'s key now, as `k`. */
const CURRENT_KEY =
  "merchant_credentials k ON k.merchant_id=m.id AND k.version=m.credential_version";

export const REFUSED_KEY_QUERIES = {
  /** Reads only the failures still open: `;` follows `:`. */
  over: `UPDATE notifications SET dedupe_key='${OVER}'||id
    WHERE dedupe_key>='${OPEN}' AND dedupe_key<'payout_key;'
      AND EXISTS(SELECT 1 FROM merchants m JOIN ${CURRENT_KEY}
        WHERE m.id=substr(notifications.dedupe_key,${OPEN.length + 1})
          AND k.verification_status='passed')`,
  /** From the payments still in line, as no index has the keys refused. */
  refused: `SELECT q.merchant_id AS merchantId
    FROM (SELECT DISTINCT p.merchant_id
      FROM payment_tasks p INDEXED BY payment_tasks_merchant_active_order_idx
      WHERE p.status IN ('pending','waiting','reconciling','sending')
        AND ${heldByKeySql("p")}) q
    JOIN merchants m ON m.id=q.merchant_id JOIN ${CURRENT_KEY}
    WHERE m.kind='author' AND k.verification_status='rejected'
      AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key='${OPEN}'||m.id)`,
};

/**
 * Every five minutes: failures over are closed, new ones told to their
 * owners. A key that passes and fails again between two runs is one failure.
 */
export async function sweepRefusedKeys(env: ApiBindings) {
  await env.DB.prepare(REFUSED_KEY_QUERIES.over).run();
  const refused = await env.DB.prepare(REFUSED_KEY_QUERIES.refused).all<{
    merchantId: string;
  }>();
  for (const { merchantId } of refused.results)
    await noticePayoutKey(env, merchantId, `${OPEN}${merchantId}`);
}
