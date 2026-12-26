// 网站管理 · 🐟额's 对账 (docs/balance-design.md §7, §12): where the ledger
// disagrees with itself, and with which person, 转出, 红包 or 转账. It reads
// the ledger through, so it is read once with the page and on 刷新, never on
// a timer (redesign/07 §10).
import type { AdminLedgerCheck, LedgerPart } from "@hb/contracts";
import { databaseNow } from "../activities/lifecycle";
import type { ApiBindings } from "../env";

/** How many of one kind are named; the count is of them all. */
const NAMED = 10;

/**
 * One statement for each kind (none has rows, normally; the triggers in
 * 0029, 0030 and 0033 keep it so): each row is one place that does not add
 * up, `total` how many there are, `id` and `label` what to open and see.
 */
const PARTS: { kind: LedgerPart; sql: string }[] = [
  {
    // An account against its entries, and against its open locks.
    kind: "account",
    sql: `SELECT COUNT(*) OVER () AS total,a.user_id AS id,
      (SELECT '@' || u.username FROM users u WHERE u.id=a.user_id) AS label
    FROM balance_accounts a WHERE
      (a.available_minor,a.locked_minor)!=(SELECT COALESCE(SUM(e.available_delta_minor),0),COALESCE(SUM(e.locked_delta_minor),0)
        FROM balance_entries e WHERE e.user_id=a.user_id)
      OR a.locked_minor!=COALESCE((SELECT SUM(l.remaining_minor) FROM balance_locks l WHERE l.user_id=a.user_id AND l.status='active'),0)`,
  },
  {
    // A 转出 against its lock and its payment.
    kind: "withdrawal",
    sql: `SELECT COUNT(*) OVER () AS total,w.id,'@' || w.recipient_username AS label
    FROM balance_withdrawals w WHERE
      (w.status='sending') != EXISTS(SELECT 1 FROM balance_locks l WHERE l.withdrawal_id=w.id AND l.status='active')
      OR (w.status='sending' AND EXISTS(SELECT 1 FROM payment_tasks p WHERE p.withdrawal_id=w.id AND p.status IN ('confirmed','failed')))
      OR NOT EXISTS(SELECT 1 FROM payment_tasks p WHERE p.withdrawal_id=w.id)`,
  },
  {
    // A 🐟额红包 against its lock, its claims (balance-design §14) and its 加注.
    kind: "hongbao",
    sql: `WITH lock_flows AS MATERIALIZED (
      -- What each lock gave out and what its claims took in, summed in one
      -- pass: per lock, three sums over the whole of balance_entries (no
      -- index by lock) read it three times for every 🐟额红包 (06 §12).
      SELECT lock_id,
        SUM(CASE WHEN kind='lock' THEN locked_delta_minor ELSE 0 END) AS opened,
        SUM(CASE WHEN kind='raise_lock' THEN locked_delta_minor ELSE 0 END) AS raised,
        -SUM(CASE WHEN kind IN ('deduct','unlock') THEN locked_delta_minor ELSE 0 END) AS released,
        -SUM(CASE WHEN kind='deduct' THEN locked_delta_minor ELSE 0 END) AS deducted,
        SUM(CASE WHEN kind='hongbao' THEN available_delta_minor ELSE 0 END) AS paid
      FROM balance_entries WHERE kind IN ('lock','raise_lock','deduct','unlock','hongbao') GROUP BY lock_id)
    SELECT COUNT(*) OVER () AS total,a.id,a.title AS label
    FROM activities a WHERE a.funding='balance' AND a.opened_at IS NOT NULL AND (
      -- Open and not all taken: one active lock; ended a while ago: none left.
      (a.ended_at IS NULL) != EXISTS(SELECT 1 FROM balance_locks l WHERE l.activity_id=a.id AND l.status='active')
        AND (a.ended_at IS NULL OR a.ended_at < ${databaseNow} - 1800000)
      -- What left the lock is what claims took (this 红包's lock only: a
      -- 转出's lock has its 扣走 and no 领到, and is not one of these). The
      -- locks are gone through once, for all of them: asked of each 红包 it
      -- walked every lock again, there being no index by 红包 since 0048
      -- (its index holds the active ones only).
      OR a.id IN (SELECT l.activity_id FROM balance_locks l LEFT JOIN lock_flows f ON f.lock_id=l.id
        WHERE l.purpose='activity' AND (l.amount_minor != l.remaining_minor + COALESCE(f.released,0)
          OR COALESCE(f.deducted,0) != COALESCE(f.paid,0)
          -- It holds what the opening locked and every 加注 since (raise-design §4.4).
          OR l.amount_minor != COALESCE(f.opened,0) + COALESCE(f.raised,0)))
      -- What it says its 加注 came to is what they came to.
      OR (a.raise_count,a.raised_minor,a.raised_shares) != (SELECT COUNT(*),COALESCE(SUM(r.amount_minor),0),
        COALESCE(SUM(r.share_count),0) FROM activity_raises r WHERE r.activity_id=a.id))`,
  },
  {
    // A 加注: one entry out of its maker's 可用, one into its 红包's lock,
    // both for its amount (raise-design §4.3).
    kind: "raise",
    sql: `SELECT COUNT(*) OVER () AS total,r.activity_id AS id,
      (SELECT a.title FROM activities a WHERE a.id=r.activity_id) AS label
    FROM activity_raises r WHERE NOT EXISTS(
      -- By the 加注, not by going through all its maker's.
      SELECT 1 FROM balance_entries o JOIN balance_entries i ON i.raise_id=o.raise_id AND i.kind='raise_lock' AND i.lock_id=o.lock_id
      JOIN balance_locks l ON l.id=o.lock_id AND l.activity_id=r.activity_id AND l.user_id=i.user_id
      WHERE o.raise_id=r.id AND o.kind='raise' AND +o.user_id=r.user_id
        AND -o.available_delta_minor=r.amount_minor AND i.locked_delta_minor=r.amount_minor)`,
  },
  {
    // Each claim of a 🐟额红包: one share out of the lock, the same share in.
    kind: "claim",
    sql: `SELECT COUNT(*) OVER () AS total,c.activity_id AS id,a.title AS label
    FROM claims c JOIN activities a ON a.id=c.activity_id WHERE a.funding='balance'
      AND NOT EXISTS(SELECT 1 FROM balance_entries d JOIN balance_entries h ON h.claim_id=d.claim_id AND h.kind='hongbao'
        WHERE d.claim_id=c.id AND d.kind='deduct' AND -d.locked_delta_minor=h.available_delta_minor)`,
  },
  {
    // A 转账 to 🐟额: one entry out, the same amount in (balance-design §16);
    // to a Credit account: its own 转出, the same amount to the same person.
    // A 退回 goes back the way its 转账 came; all of one's within its amount.
    kind: "transfer",
    sql: `SELECT COUNT(*) OVER () AS total,t.id,'@' || t.recipient_username AS label
    FROM balance_transfers t WHERE
      (t.destination='balance' AND NOT EXISTS(SELECT 1 FROM balance_entries o JOIN balance_entries i
        ON i.transfer_id=o.transfer_id AND i.kind='transfer_in' AND i.user_id=t.to_user_id AND i.available_delta_minor=t.amount_minor
        WHERE o.transfer_id=t.id AND o.kind='transfer_out' AND o.user_id=t.from_user_id AND -o.available_delta_minor=t.amount_minor))
      OR (t.destination='credit' AND NOT EXISTS(SELECT 1 FROM balance_withdrawals w WHERE w.id=t.withdrawal_id
        AND w.user_id=t.from_user_id AND w.debit_minor=t.amount_minor AND w.recipient_id=t.recipient_external_id))
      OR (t.return_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM balance_transfers o WHERE o.id=t.return_of AND o.return_of IS NULL
        AND o.destination='balance' AND o.from_user_id=t.to_user_id AND o.to_user_id=t.from_user_id
        AND o.amount_minor>=(SELECT SUM(r.amount_minor) FROM balance_transfers r WHERE r.return_of=o.id)))`,
  },
  {
    // 转入🐟额 (claim-convert-design §8.6): one that is done put its 🐟 in,
    // once; 🐟 naming one belong to one that is done; its payment over 10
    // minutes ago, it is settled.
    kind: "conversion",
    sql: `SELECT COUNT(*) OVER () AS total,b.activity_id AS id,
      (SELECT a.title FROM activities a WHERE a.id=b.activity_id) AS label
    FROM (
      SELECT v.activity_id FROM claim_conversions v WHERE v.status='done' AND NOT EXISTS(
        SELECT 1 FROM balance_entries e WHERE e.claim_id=v.claim_id AND e.kind='hongbao' AND e.lock_id=v.id
          AND e.user_id=v.user_id AND e.available_delta_minor=v.credit_minor)
      UNION ALL
      -- From the conversions (CROSS JOIN), not from every share or payment.
      SELECT v.activity_id FROM claim_conversions v CROSS JOIN balance_entries e ON e.claim_id=v.claim_id AND e.kind='hongbao'
        WHERE e.lock_id=v.id AND v.status IN ('sending','failed')
      UNION ALL
      SELECT v.activity_id FROM claim_conversions v CROSS JOIN payment_tasks p ON p.conversion_id=v.id
        WHERE v.status='sending' AND p.status IN ('confirmed','failed') AND p.updated_at < ${databaseNow} - 600000) b`,
  },
];

export async function ledgerCheck(env: ApiBindings): Promise<AdminLedgerCheck> {
  const results = await env.DB.batch<{
    total: number;
    id: string;
    label: string | null;
  }>(PARTS.map(({ sql }) => env.DB.prepare(`${sql} LIMIT ${NAMED}`)));
  const parts = PARTS.flatMap(({ kind }, index) => {
    const rows = results[index]?.results ?? [];
    const count = Number(rows[0]?.total ?? 0);
    if (count === 0) return [];
    // A 红包 with two claims that do not add up is one place to open.
    const named = new Map(rows.map((row) => [row.id, row.label ?? row.id]));
    return [
      {
        kind,
        count,
        items: [...named].map(([id, label]) => ({ id, label })),
      },
    ];
  });
  return {
    checkedAt: Date.now(),
    count: parts.reduce((sum, part) => sum + part.count, 0),
    parts,
  };
}
