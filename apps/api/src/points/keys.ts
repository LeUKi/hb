// A sender's key at an issuer (docs/third-party-points-design.md §8): one
// each per points system, checked with 额度 when pasted, kept encrypted.
// Whose account it pays from is the issuer's word: shown, not required to
// be the sender's own (§1).

import { type LdcActivityInput, ldcTotalMinor } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { endWaitsSql } from "../judge/ending";
import { decryptString, encryptString } from "../security/crypto";
import { type IssuerCallOptions, issuerBalance } from "./issuer";
import { maskKey } from "./protocol";
import {
  closeEndedDraws,
  endOpenStatements,
  keepSealedOpen,
  type PointsSystemRow,
  pointsError,
  requireSystem,
} from "./systems";

export type PointsKeyRow = {
  id: string;
  system_id: string;
  author_id: string;
  version: number;
  ciphertext: string;
  account_id: string | null;
  account_username: string | null;
  status: "ok" | "invalid";
  checked_at: number;
  removed_at: number | null;
  created_at: number;
  updated_at: number;
};

const keyAad = (id: string, version: number) => `points-key:${id}:${version}`;

export async function readKey(
  env: ApiBindings,
  systemId: string,
  authorId: string,
) {
  return env.DB.prepare(
    `SELECT * FROM points_keys WHERE system_id=? AND author_id=? AND removed_at IS NULL`,
  )
    .bind(systemId, authorId)
    .first<PointsKeyRow>();
}

export function keySecret(env: ApiBindings, row: PointsKeyRow) {
  return decryptString(row.ciphertext, env, keyAad(row.id, row.version));
}

export function keyView(row: PointsKeyRow | null) {
  if (!row) return null;
  return {
    accountId: row.account_id,
    accountUsername: row.account_username,
    status: row.status,
    checkedAt: row.checked_at,
    updatedAt: row.updated_at,
  };
}
export type PointsKeyView = NonNullable<ReturnType<typeof keyView>>;

/**
 * 我的 → 三方积分密钥 (§8): every key one has pasted and not removed, with
 * the system it is for, last changed first. Never the key itself.
 */
export async function listMyKeys(env: ApiBindings, userId: string) {
  const rows = await env.DB.prepare(
    `SELECT k.account_id, k.account_username, k.status, k.checked_at,
       k.updated_at, s.id AS system_id, s.name, s.unit, s.step, s.issuer_name,
       s.host, s.status AS system_status
     FROM points_keys k JOIN points_systems s ON s.id = k.system_id
     WHERE k.author_id = ? AND k.removed_at IS NULL
     ORDER BY k.updated_at DESC`,
  )
    .bind(userId)
    .all<{
      account_id: string | null;
      account_username: string | null;
      status: "ok" | "invalid";
      checked_at: number;
      updated_at: number;
      system_id: string;
      name: string;
      unit: string;
      step: number;
      issuer_name: string;
      host: string;
      system_status: PointsSystemRow["status"];
    }>();
  return rows.results.map((row) => ({
    system: {
      id: row.system_id,
      name: row.name,
      unit: row.unit,
      step: row.step,
      issuerName: row.issuer_name,
      host: row.host,
      status: row.system_status,
    },
    key: {
      accountId: row.account_id,
      accountUsername: row.account_username,
      status: row.status,
      checkedAt: row.checked_at,
      updatedAt: row.updated_at,
    } satisfies PointsKeyView,
  }));
}

/**
 * A sender's payouts of a system whose answer is not known: being sent, to
 * be asked about, or 结果不明. Only the account that sent one finds it (§3
 * 查单), so until they are settled the key stays that account's: asked with
 * another's, the issuer has no such order, and it is sent a second time, or
 * written down as 未发出 though it is paid.
 */
const unansweredSql = (system: string, author: string) =>
  `FROM points_payments w WHERE w.system_id=${system} AND w.author_id=${author}
    AND w.status IN ('pending','sending','unknown') AND (w.status<>'pending' OR w.query_first=1)`;

/** Whose account sent them: the last key's, a removed one's too. */
const lastKeySql = (columns: string, system: string, author: string) =>
  `SELECT ${columns} FROM points_keys k WHERE k.system_id=${system} AND k.author_id=${author}
    ORDER BY k.created_at DESC,k.rowid DESC LIMIT 1`;

/** Why the write in saveKey did not take: another account's too early, or changed since. */
async function keyNotSaved(
  env: ApiBindings,
  system: PointsSystemRow,
  userId: string,
  accountId: string,
): Promise<never> {
  const last = await env.DB.prepare(
    lastKeySql(
      `k.account_id,k.account_username,k.status,k.removed_at,
        (SELECT COUNT(*) ${unansweredSql("?1", "?2")}) AS unanswered,
        (SELECT COUNT(*) ${unansweredSql("?1", "?2")} AND w.status='unknown') AS unknown`,
      "?1",
      "?2",
    ),
  )
    .bind(system.id, userId)
    .first<
      Pick<
        PointsKeyRow,
        "account_id" | "account_username" | "status" | "removed_at"
      > & { unanswered: number; unknown: number }
    >();
  if (!last || last.account_id === accountId || last.unanswered === 0)
    pointsError(409, "POINTS_KEY_CONFLICT", "密钥刚被改过，请刷新后重试");
  const account = `@${last.account_username ?? "?"}`;
  // With no key that works, waiting alone brings no answer; the 站长 may
  // settle what is 结果不明 without one.
  const gone =
    last.removed_at !== null
      ? "删掉"
      : last.status === "invalid"
        ? "失效"
        : null;
  const until =
    last.unknown === 0
      ? "等有了结果"
      : last.unknown === last.unanswered
        ? "等站长核对完"
        : `等都有了结果（其中 ${last.unknown} 笔要站长核对）`;
  return pointsError(
    409,
    "POINTS_KEY_ACCOUNT",
    `你有 ${last.unanswered} 笔发放还不确定 ${system.host} 有没有收到，只有原来的账户 ${account} 查得到${
      gone ? `，而它的密钥已经${gone}` : ""
    }。${
      gone && last.unknown < last.unanswered
        ? `请先填一把 ${account} 的密钥，`
        : ""
    }${until}，才能换成别的账户的密钥${
      gone && last.unknown === last.unanswered
        ? `；填回 ${account} 的密钥，站长就能再查一次`
        : ""
    }。`,
  );
}

function usable(system: PointsSystemRow) {
  if (system.status !== "online")
    pointsError(409, "POINTS_NOT_ONLINE", "这个积分现在没有上线");
}

/** Paste (or replace) one's key: checked with 额度 first (§8). */
export async function saveKey(
  env: ApiBindings,
  userId: string,
  systemId: string,
  key: string,
) {
  const system = await requireSystem(env, systemId);
  usable(system);
  const target = { id: system.id, baseUrl: system.base_url };
  const answer = await issuerBalance(env, target, key);
  if (answer.kind === "key_invalid")
    pointsError(400, "POINTS_KEY_INVALID", `${system.host} 说这把密钥无效`);
  if (answer.kind === "missed")
    pointsError(
      503,
      "POINTS_ISSUER_UNREACHABLE",
      `暂时连不上 ${system.host}，请稍后再试`,
    );
  if (answer.kind === "bad_answer")
    pointsError(
      503,
      "POINTS_ISSUER_BAD_ANSWER",
      `${system.host} 的回复看不懂，请联系发行方`,
    );
  const now = Date.now();
  const existing = await readKey(env, systemId, userId);
  // Another account's, over one that works: as good as taking it away
  // (removeKey), since an empty one ends the 红包 it pays for.
  if (existing?.status === "ok" && existing.account_id !== answer.accountId)
    await keepSealedOpen(env, systemId, userId);
  const id = existing?.id ?? crypto.randomUUID();
  const version = (existing?.version ?? 0) + 1;
  const ciphertext = await encryptString(key, env, keyAad(id, version));
  // Another account's waits for the answers (unansweredSql): asked in the
  // write itself, as a payout may be let through at any moment.
  let saved: D1Result;
  if (existing)
    saved = await env.DB.prepare(
      `UPDATE points_keys SET version=?1,ciphertext=?2,account_id=?3,account_username=?4,
        status='ok',checked_at=?5,updated_at=?5 WHERE id=?6 AND version=?7 AND removed_at IS NULL
        AND (account_id IS ?3
          OR NOT EXISTS(SELECT 1 ${unansweredSql("points_keys.system_id", "points_keys.author_id")}))`,
    )
      .bind(
        version,
        ciphertext,
        answer.accountId,
        answer.accountUsername,
        now,
        id,
        existing.version,
      )
      .run();
  else
    saved = await env.DB.prepare(
      `INSERT INTO points_keys (id,system_id,author_id,version,ciphertext,account_id,
        account_username,status,checked_at,created_at,updated_at)
       SELECT ?1,?2,?3,?4,?5,?6,?7,'ok',?8,?8,?8
       WHERE ?6 IS (${lastKeySql("k.account_id", "?2", "?3")})
         OR NOT EXISTS(SELECT 1 ${unansweredSql("?2", "?3")})`,
    )
      .bind(
        id,
        systemId,
        userId,
        version,
        ciphertext,
        answer.accountId,
        answer.accountUsername,
        now,
      )
      .run()
      .catch(() =>
        pointsError(409, "POINTS_KEY_CONFLICT", "密钥刚被改过，请刷新后重试"),
      );
  if (!saved.meta.changes)
    await keyNotSaved(env, system, userId, answer.accountId);
  console.info(
    JSON.stringify({
      event: "points_key_saved",
      systemId,
      userId: userId.slice(0, 8),
      key: maskKey(key),
    }),
  );
  return {
    key: keyView(await readKey(env, systemId, userId)),
    available: answer.available,
  };
}

/** 删掉密钥: the 红包 it pays for end at once (§8). */
export async function removeKey(
  env: ApiBindings,
  userId: string,
  systemId: string,
) {
  const existing = await readKey(env, systemId, userId);
  if (!existing) return { removed: false };
  await keepSealedOpen(env, systemId, userId);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE points_keys SET removed_at=?1,updated_at=?1 WHERE id=?2 AND removed_at IS NULL",
    ).bind(now, existing.id),
    ...endOpenStatements(env, systemId, "key_removed", now, userId),
  ]);
  await closeEndedDraws(env, systemId, now);
  return { removed: true };
}

/** 额度 now, with the saved key: for the form and the opening check. */
export async function availableNow(
  env: ApiBindings,
  userId: string,
  system: PointsSystemRow,
  options: Pick<IssuerCallOptions, "placed"> = {},
) {
  const row = await readKey(env, system.id, userId);
  if (!row) return { kind: "no_key" as const };
  const secret = await keySecret(env, row);
  const answer = await issuerBalance(
    env,
    { id: system.id, baseUrl: system.base_url },
    secret,
    options,
  );
  const now = Date.now();
  if (answer.kind === "ok" || answer.kind === "key_invalid")
    await env.DB.prepare(
      `UPDATE points_keys SET status=?1,checked_at=?2,
        account_id=COALESCE(?3,account_id),account_username=COALESCE(?4,account_username)
       WHERE id=?5 AND version=?6`,
    )
      .bind(
        answer.kind === "ok" ? "ok" : "invalid",
        now,
        answer.kind === "ok" ? answer.accountId : null,
        answer.kind === "ok" ? answer.accountUsername : null,
        row.id,
        row.version,
      )
      .run();
  if (answer.kind === "ok")
    return {
      kind: "ok" as const,
      available: answer.available,
      accountId: answer.accountId,
      accountUsername: answer.accountUsername,
    };
  if (answer.kind === "key_invalid") return { kind: "key_invalid" as const };
  return {
    kind: "unreachable" as const,
    // Never asked: it says nothing about the issuer.
    ...(answer.kind === "missed" && answer.miss === "no_place"
      ? { asked: false as const }
      : {}),
  };
}

/** What a sender's other 红包 of a system may still take from their 额度. */
export type Committed = {
  /** The most it can be. */
  total: number;
  /**
   * The part of it that may be out of 额度 already, or come to less: a send
   * not answered yet, a payout waiting for its 重新发送, the prizes of a
   * 限时开奖 closed but not drawn, and what nobody has claimed of one past
   * its deadline whose end is not written down yet, or waits to run.
   */
  unsure: number;
};

/**
 * What the sender's other 红包 of this system may still pay (§5), an open one
 * and one that has ended alike. Ending pays nothing: what its people have
 * coming is settled after (judge/ledger.ts settleEnded) and goes out at the
 * issuer's calls a second, so 额度 it was opened with stays its own until
 * then. Counted only while open, that same 额度 opened another 红包, whose
 * claims then left the first one's people unpaid for good (stopStatements).
 *
 * - Open: its pool, less what the sender claimed (自领 pays nothing) and the
 *   payouts that take nothing any more. A pool is counted as opening counts
 *   this one's (ldcTotalMinor): 自定义金额 keeps its rows, not a totalAmount,
 *   and read from SQL counted as nothing, so one 额度 opened twice (sweep
 *   2026-11-21). So until its end is written down, up to 5 minutes past its
 *   deadline (activities/lifecycle.ts): a 到点执行 begun before it may still
 *   give the rest away.
 * - Over but for onHongbaoEnd (judge/ending.ts): as an open one, which may
 *   still give all of its pool away.
 * - Ended: the payouts not done, the pending its code has not settled, and
 *   the pool of a 限时开奖 with sign-ups not drawn yet.
 * - Stopped (额度不够, its key or its system gone): only what is being sent
 *   this moment. The rest of it fails without a call.
 *
 * A payout may still take 额度 while it waits, is being sent, or waits for
 * its 重新发送. 结果不明 and its last query only ask: never sent again.
 */
export async function committedElsewhere(
  env: ApiBindings,
  userId: string,
  systemId: string,
  exceptActivityId: string,
): Promise<Committed> {
  const mayTake = `p.activity_id=a.id AND p.status IN ('pending','sending','held')
    AND p.reason IS NOT 'final_query' AND (p.status<>'held' OR p.resend_until>?4)
    AND (a.points_stop_reason IS NULL OR p.status='sending')`;
  const undrawn = `a.ended_at IS NOT NULL AND a.points_stop_reason IS NULL
    AND a.registered_count>0 AND COALESCE(a.draw_state,'') IN ('waiting','settling')`;
  const waits = `EXISTS(SELECT 1 FROM activity_code w WHERE w.activity_id=a.id AND ${endWaitsSql("a", "w", "?4")})`;
  const open = `(a.ended_at IS NULL OR ${waits})`;
  const rows = await env.DB.prepare(
    `SELECT ${open} AS open, (a.ended_at IS NULL AND a.deadline<=?4) OR ${waits} AS overdue,
       ${undrawn} AS undrawn,
       CASE WHEN ${open} OR (${undrawn}) THEN a.config END AS config,
       COALESCE((SELECT SUM(p.amount_minor) FROM points_payments p WHERE ${mayTake}),0) AS waiting,
       COALESCE((SELECT SUM(p.amount_minor) FROM points_payments p WHERE ${mayTake}
         AND (p.status<>'pending' OR p.query_first=1)),0) AS unanswered,
       CASE WHEN ${open} THEN
         COALESCE((SELECT SUM(p.amount_minor) FROM points_payments p WHERE p.activity_id=a.id),0)
         ELSE 0 END AS made,
       CASE WHEN ${open} THEN
         COALESCE((SELECT SUM(r.amount_minor) FROM claims c
           JOIN reward_inventory r ON r.id=c.inventory_id AND r.activity_id=c.activity_id
           WHERE c.activity_id=a.id AND c.user_id=a.author_id),0)
         ELSE 0 END AS own,
       CASE WHEN (a.ended_at IS NOT NULL OR a.deadline<=?4) AND a.points_stop_reason IS NULL
           AND EXISTS(SELECT 1 FROM activity_code c
             WHERE c.activity_id=a.id AND c.protocol>=5 AND c.settled_at IS NULL) THEN
         COALESCE((SELECT SUM(j.pending_minor) FROM code_judge_people j
           WHERE j.activity_id=a.id AND j.settled_at IS NULL AND j.user_id<>a.author_id),0)
         ELSE 0 END AS unsettled
     FROM activities a
     WHERE a.author_id=?1 AND a.points_system_id=?2 AND a.funding='points' AND a.id<>?3
       AND a.opened_at IS NOT NULL AND a.deleted_at IS NULL`,
  )
    .bind(userId, systemId, exceptActivityId, Date.now())
    .all<{
      open: number;
      overdue: number | null;
      undrawn: number;
      /** Only where its pool counts. */
      config: string | null;
      waiting: number;
      unanswered: number;
      made: number;
      own: number;
      unsettled: number;
    }>();
  const committed = { total: 0, unsure: 0 };
  for (const row of rows.results) {
    const pool = row.config
      ? ldcTotalMinor(JSON.parse(row.config) as LdcActivityInput)
      : 0;
    const coming = row.waiting + row.unsettled;
    const left = row.open
      ? Math.max(0, pool - row.own - (row.made - row.waiting))
      : pool + coming;
    committed.total += left;
    committed.unsure +=
      row.unanswered +
      (row.undrawn || row.overdue ? Math.max(0, left - coming) : 0);
  }
  return committed;
}
