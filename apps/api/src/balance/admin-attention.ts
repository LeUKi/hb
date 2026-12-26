// What of 🐟额 waits for the 站长 (docs/balance-design.md §7): the one rule
// 要处理's list, its count, 概览 and the tab's number all go by.
import { ADMIN_WITHDRAWAL_SLOW_MS } from "@hb/contracts";

/**
 * A 转入 needs a look: a flag, or Credit turned down the platform app's key.
 * balance_topups_attention_idx (db/schema.ts) has this same condition, word
 * for word: changed here alone, each count reads every 转入 again.
 */
export const topupNeedsLook = `(t.flag IS NOT NULL OR (t.status!='credited' AND t.last_check_result='credentials'))`;

/**
 * A 转出 needs a look while 发放中 and its payment is held (daily limit,
 * the platform account's LDC, its credentials), unclear, or with an admin
 * (Credit's answer did not match), or simply slow.
 */
export function withdrawalNeedsLook(now = Date.now()) {
  return `(w.status='sending' AND EXISTS(SELECT 1 FROM payment_tasks p WHERE p.withdrawal_id=w.id
    AND (p.status IN ('attention','waiting') OR p.unknown_outcome=1 OR w.created_at<${now - ADMIN_WITHDRAWAL_SLOW_MS})))`;
}
