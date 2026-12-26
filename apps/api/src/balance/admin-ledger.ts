// 网站管理 · 🐟额's 对账 (docs/balance-design.md §7, §12): where the ledger
// disagrees with itself, and with which person, 转出, 红包 or 转账. It reads
// the ledger through, so it is read with the page, on 刷新 and by the timer
// once an hour, never by a poll (redesign/07 §10). What the last one found
// is kept for 概览.
import type {
  AdminLedgerCheck,
  AdminOverview,
  LedgerPart,
} from "@hb/contracts";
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
      -- Open and not all taken: one active lock; ended a while ago: none
      -- left. A draw still to come out holds its own on purpose
      -- (refundStatement) and has its own line on 概览.
      (a.ended_at IS NULL) != EXISTS(SELECT 1 FROM balance_locks l WHERE l.activity_id=a.id AND l.status='active')
        AND (a.ended_at IS NULL OR (a.ended_at < ${databaseNow} - 1800000
          AND (a.draw_state IS NULL OR a.draw_state IN ('completed','empty'))))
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

/** 概览's copy of the last check: a row beside the 排行榜's, as admin/days.ts has. */
export const LEDGER_KEPT_SQL =
  "SELECT computed_at AS checkedAt,entries FROM rank_snapshots WHERE board='site' AND range='ledger'";
/** An hour, less the timer's own lateness. */
const CHECK_EVERY_MS = 58 * 60_000;
/** Found again this long after: not work that was still going in. */
const AGAIN_AFTER_MS = 4 * 60_000;

/** `places`: which, and the first check that found it. No name, no amount. */
type KeptPart = {
  kind: LedgerPart;
  count: number;
  places: [id: string, since: number][];
};
type KeptRow = Record<string, unknown> | null | undefined;

const keptOf = (row: KeptRow) =>
  typeof row?.checkedAt === "number" && typeof row.entries === "string"
    ? {
        checkedAt: row.checkedAt,
        parts: JSON.parse(row.entries) as KeptPart[],
      }
    : null;

const readKept = async (env: ApiBindings) =>
  keptOf(await env.DB.prepare(LEDGER_KEPT_SQL).first());

/** 对账, and what it found kept for 概览. */
export async function checkLedger(env: ApiBindings): Promise<AdminLedgerCheck> {
  const before = new Map(
    ((await readKept(env))?.parts ?? []).flatMap(({ kind, places }) =>
      places.map(([id, since]) => [`${kind}:${id}`, since] as const),
    ),
  );
  const check = await ledgerCheck(env);
  const parts: KeptPart[] = check.parts.map(({ kind, count, items }) => ({
    kind,
    count,
    places: items.map(({ id }) => [
      id,
      before.get(`${kind}:${id}`) ?? check.checkedAt,
    ]),
  }));
  await env.DB.prepare(
    `INSERT INTO rank_snapshots (board,range,computed_at,entries) VALUES ('site','ledger',?,?)
    ON CONFLICT(board,range) DO UPDATE SET computed_at=excluded.computed_at,entries=excluded.entries
    WHERE excluded.computed_at>rank_snapshots.computed_at`,
  )
    .bind(check.checkedAt, JSON.stringify(parts))
    .run();
  return check;
}

const sureOf = (checkedAt: number, { places }: KeptPart) =>
  places.filter(([, since]) => checkedAt - since >= AGAIN_AFTER_MS);

/**
 * What 概览 warns of: only places two checks have found. The seven parts
 * are one moment of the ledger, so half a batch is never seen; work done in
 * two steps (a payment ended, its 转出 settled a moment later) may be.
 */
export function ledgerTrouble(row: KeptRow): AdminOverview["ledger"] {
  const kept = keptOf(row);
  if (!kept) return null;
  let count = 0;
  const times: number[] = [];
  for (const part of kept.parts) {
    const sure = sureOf(kept.checkedAt, part);
    // Only some of a kind are named: all of those sure, so is the count.
    count += sure.length === part.places.length ? part.count : sure.length;
    times.push(...sure.map(([, since]) => since));
  }
  return count > 0 ? { count, since: Math.min(...times) } : null;
}

/** The timer's: once an hour, and on its next run when something new was found. */
export async function checkLedgerWhenDue(env: ApiBindings, now = Date.now()) {
  const kept = await readKept(env);
  const unsure = kept?.parts.some(
    (part) => sureOf(kept.checkedAt, part).length < part.places.length,
  );
  if (kept && !unsure && now - kept.checkedAt < CHECK_EVERY_MS) return;
  await checkLedger(env);
}
