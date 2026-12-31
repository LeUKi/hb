import { applyD1Migrations, type D1Migration, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  claimed,
  converted,
  id,
  insert,
  now,
  type Row,
  refused,
  run,
  setUpSiteOwner,
  statement,
} from "./claim-convert-fixtures";

// 0096: a claimant's own payment refused as 不能转账给自己 or 金额不对 may end
// failed (docs/claim-convert-design.md §5.2). Real money: what else the
// evidence trigger turns down is held against 0089's, state by state.

const { TEST_LEGACY_DB: legacy, TEST_MIGRATIONS: all } = env as typeof env & {
  TEST_LEGACY_DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};
const TRIGGER = "payment_tasks_real_evidence_sticky";

/** The trigger as a migration writes it. */
function writtenIn(number: string) {
  const sql = all
    .find(({ name }) => name.startsWith(number))
    ?.queries.map((query) => query.replaceAll(/^--.*\n/gm, "").trim())
    .find((query) => query.startsWith(`CREATE TRIGGER ${TRIGGER} `));
  if (!sql) throw new Error(`No ${TRIGGER} in ${number}`);
  return sql.replace(/;$/, "");
}
/** Its condition: whether it turns the change from OLD to NEW down. */
const conditionOf = (sql: string) =>
  sql.slice(sql.indexOf("\nWHEN ") + 6, sql.lastIndexOf("\nBEGIN SELECT"));

beforeAll(setUpSiteOwner);

describe("the evidence trigger", () => {
  it("is 0089's, with its two limits to a conversion's payment gone", async () => {
    const inUse = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?",
    )
      .bind(TRIGGER)
      .first<string>("sql");
    const before = writtenIn("0089");
    const edits = [
      [
        "OR (NEW.conversion_id IS NOT NULL AND COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation')))",
        "OR COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation'))",
      ],
      [
        "OR (NEW.source='claim' AND NEW.conversion_id IS NOT NULL AND OLD.status='attention'",
        "OR (NEW.source='claim' AND OLD.status='attention'",
      ],
    ] as const;
    let after = before;
    for (const [from, to] of edits) {
      expect(before.split(from)).toHaveLength(2);
      after = after.replace(from, to);
    }
    expect(writtenIn("0096")).toBe(after);
    expect(inUse?.replace(/;$/, "")).toBe(after);
  });

  // Every combination of what it reads, before and after: SQL answers for
  // both conditions over the same made-up rows.
  it("lets through nothing else 0089's turned down, and turns nothing more down", async () => {
    const list = (...values: unknown[]) =>
      `json_each('${JSON.stringify(values)}')`;
    const states = list(
      ...["pending", "sending", "reconciling", "waiting"],
      ...["confirmed", "attention", "failed"],
    );
    const reasons = [
      ...["recipient", "self_payment", "validation", "configuration"],
      ...["funds", "quota", "http"],
    ];
    const proof = "protocol_rejection_v1";
    const refusal = ["send", "rejected", null, proof, 2];
    // What each payment's attempts came to; its id says which of these.
    const records = {
      none: [],
      refused: [refusal],
      unproved: [["send", "rejected", null, null, 2]],
      since: [refusal, ["send", "unknown", "timeout", null, 3]],
      flying: [refusal, ["send", "started", "", null, null]],
      lookup: [["query", "rejected", null, proof, 2]],
      // Its 转出 ended by the 站长 (0089), for the reason it was refused. A
      // claim never has that: here it is as one refused.
      released: [refusal],
    };
    const attempts = Object.entries(records).flatMap(([record, rows]) =>
      reasons.flatMap((reason) =>
        rows.map(([operation, outcome, said, evidence, finished], n) => [
          ...[`${record}:${reason}`, `${n}`, operation, outcome],
          ...[said ?? reason, evidence, n + 1, finished],
        ]),
      ),
    );
    const attemptColumns = [
      ...["task_id", "id", "operation", "outcome"],
      ...["reason", "no_order_evidence", "started_at", "finished_at"],
    ].map((name, index) => `value->>'$[${index}]' AS ${name}`);
    const releases = reasons.map((reason) => [`released:${reason}`, reason]);
    const { results } = await env.DB.prepare(
      `WITH payment_attempts AS (SELECT ${attemptColumns.join(",")} FROM json_each(?)),
      balance_withdrawal_releases AS (SELECT value->>'$[0]' AS task_id,value->>'$[1]' AS refusal FROM json_each(?))
      SELECT DISTINCT * FROM (
        SELECT OLD.status AS was,OLD.unknown_outcome AS wasUnknown,NEW.status AS becomes,
          NEW.unknown_outcome AS unknown,NEW.order_observed_at AS seen,NEW.external_order_id AS external,
          NEW.send_acknowledged_at AS acknowledged,NEW.send_block_reason AS reason,NEW.source AS source,
          NEW.conversion_id AS conversion,NEW.recovery_policy AS policy,NEW.record AS record,
          COALESCE((${conditionOf(writtenIn("0089"))}),0) AS before,
          COALESCE((${conditionOf(writtenIn("0096"))}),0) AS after
        FROM (SELECT 'real' AS mode,o.value AS status,u.value AS unknown_outcome,NULL AS confirmed_at,
            NULL AS order_observed_at,NULL AS order_evidence,NULL AS external_order_id,
            sent.value AS first_send_at,why.value AS reason
          FROM ${states} o,${list(0, 1)} u,${list(null, 1)} sent,${list("funds", "quota")} why) AS OLD,
          (SELECT record.value||':'||COALESCE(r.value,'') AS id,record.value AS record,n.value AS status,
            u.value AS unknown_outcome,NULL AS confirmed_at,NULL AS order_evidence,
            CASE order_.value WHEN 'observed' THEN 1 END AS order_observed_at,
            CASE order_.value WHEN 'external' THEN 'TRADE' END AS external_order_id,
            CASE order_.value WHEN 'acknowledged' THEN 1 END AS send_acknowledged_at,
            r.value AS send_block_reason,CASE s.value WHEN 'conversion' THEN 'claim' ELSE s.value END AS source,
            CASE s.value WHEN 'conversion' THEN 'a' END AS conversion_id,p.value AS recovery_policy,
            90000 AS amount_minor
          FROM ${states} n,${list(0, 1)} u,${list(null, "observed", "external", "acknowledged")} order_,
            ${list(...reasons, null)} r,${list("claim", "conversion", "withdrawal", "acceptance")} s,
            ${list("claim_same_order_v1", null)} p,${list(...Object.keys(records))} record) AS NEW)
      WHERE before!=after`,
    )
      .bind(JSON.stringify(attempts), JSON.stringify(releases))
      .all<Record<string, string | number | null>>();
    expect(results.length).toBeGreaterThan(0);
    for (const row of results)
      expect(row).toMatchObject({
        before: 1,
        after: 0,
        source: "claim",
        conversion: null,
        policy: "claim_same_order_v1",
        reason: expect.stringMatching(/^(self_payment|validation)$/),
        unknown: 0,
        seen: null,
        external: null,
        acknowledged: null,
      });
    // Two moves alone: no longer unclear, in attention, with the refusal its
    // last send; and ended from attention, with it on record and nothing in
    // flight. (The job asks for the last send there too: resend-rules.ts.)
    const moves = new Set(
      results.map(
        (row) =>
          `${row.wasUnknown ? "unclear" : "clear"} ${row.wasUnknown ? "any" : row.was} -> ${row.becomes}, ${row.record}`,
      ),
    );
    expect([...moves].sort()).toEqual([
      "clear attention -> failed, refused",
      "clear attention -> failed, released",
      "clear attention -> failed, since",
      "unclear any -> attention, refused",
      "unclear any -> attention, released",
    ]);
  }, 30_000);

  it("holds for the rows themselves", async () => {
    const end = (taskId: string, change = "") =>
      run(
        `UPDATE payment_tasks SET status='failed'${change} WHERE id=?`,
        taskId,
      );
    const kept = /observed real payment evidence cannot be cleared/;
    for (const reason of ["self_payment", "validation"]) {
      const f = await claimed({ reason });
      for (const seen of [
        "external_order_id='TRADE-1'",
        "order_observed_at=1",
        "send_acknowledged_at=1",
        "unknown_outcome=1",
      ])
        await expect(end(f.payment.id, `,${seen}`)).rejects.toThrow(kept);
      const flying = await claimed({ reason });
      await insert("payment_attempts", {
        id: id(),
        task_id: flying.payment.id,
        token: id(),
        operation: "query",
        outcome: "started",
        credential_version: 1,
        started_at: now + 5,
      });
      await expect(end(flying.payment.id)).rejects.toThrow(kept);
      for (const status of ["pending", "sending", "reconciling", "waiting"])
        await expect(
          end((await claimed({ reason, status })).payment.id),
        ).rejects.toThrow(kept);
      // Told so by nothing on record.
      const told = await claimed({ reason: "configuration" });
      await run(
        "UPDATE payment_tasks SET send_block_reason=? WHERE id=?",
        reason,
        told.payment.id,
      );
      await expect(end(told.payment.id)).rejects.toThrow(kept);

      await end(f.payment.id);
      await expect(
        run(
          "UPDATE payment_tasks SET status='attention' WHERE id=?",
          f.payment.id,
        ),
      ).rejects.toThrow(kept);
    }
    for (const reason of ["configuration", "conflict"])
      await expect(end((await claimed({ reason })).payment.id)).rejects.toThrow(
        kept,
      );
  });
});

/** What this file's 红包 are made of, as they stand, past the write guards. */
async function copyInto(db: D1Database) {
  const guards = (
    await db
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL",
      )
      .all<{ name: string; sql: string }>()
  ).results;
  const copies = [db.prepare("PRAGMA defer_foreign_keys=on")];
  for (const table of [
    "users",
    "merchants",
    "activities",
    "reward_inventory",
    "activity_passwords",
    "claims",
    "claim_conversions",
    "payment_tasks",
    "payment_attempts",
  ])
    for (const row of (
      await env.DB.prepare(`SELECT * FROM ${table}`).all<Row>()
    ).results) {
      // 0104 has it; the site then did not.
      if (table === "payment_tasks") delete row.set_aside_at;
      copies.push(statement(db, table, row));
    }
  await db.batch([
    ...guards.map(({ name }) => db.prepare(`DROP TRIGGER "${name}"`)),
    ...copies,
    ...guards.map(({ sql }) => db.prepare(sql)),
  ]);
}

it("changes no payment there is", async () => {
  await applyD1Migrations(
    legacy,
    all.filter(({ name }) => name < "0096"),
  );
  // As the site holds them: stopped, unclear, one of a conversion, one ended.
  const reasons = ["self_payment", "validation", "configuration", "recipient"];
  const made = [];
  for (const reason of reasons) made.push(await claimed({ reason }));
  const unclear = await claimed({ reason: "validation" });
  await run(
    "UPDATE payment_tasks SET status='reconciling',unknown_outcome=1 WHERE id=?",
    unclear.payment.id,
  );
  const c = await converted();
  await refused(c.second.id, "self_payment");
  await copyInto(legacy);

  const rowsOf = async (table: string) =>
    (await legacy.prepare(`SELECT * FROM ${table} ORDER BY id`).all<Row>())
      .results;
  const before = [
    await rowsOf("payment_tasks"),
    await rowsOf("payment_attempts"),
  ];
  expect(before[0]?.length).toBeGreaterThan(made.length + 2);
  await applyD1Migrations(
    legacy,
    all.filter(({ name }) => name < "0097"),
  );
  expect([
    await rowsOf("payment_tasks"),
    await rowsOf("payment_attempts"),
  ]).toEqual(before);
  const [stopped] = made;
  if (!stopped) throw new Error("None made");
  expect(
    (
      await legacy
        .prepare("UPDATE payment_tasks SET status='failed' WHERE id=?")
        .bind(stopped.payment.id)
        .run()
    ).meta.changes,
  ).toBeGreaterThan(0);
});
