// One 加注 (docs/raise-design.md §5): looked up by its request first, so one
// whose answer was lost says what it did; then one batch of reads, the
// checks, and one batch of writes that stands or falls as a whole (the
// triggers of migration 0080 hold it). Written in the 红包's own line, as
// its claims are. Every refusal here means nothing was taken.
import {
  ACTIVITY_LIMITS,
  amountToMinor,
  bytesToHex,
  formatCount,
  formatFullAmount,
  type LdcActivityInput,
  type LdcMoney,
  ldcTotalMinor,
  RAISE_LIMITS,
  type RaiseEntry,
  type RaiseInput,
  raiseBatch,
  raiseCommitment,
  raiseMinimum,
  raiseMinimumShares,
  raiseSplit,
} from "@hb/contracts";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { raiseStatements } from "../balance/hongbao";
import { tableRow } from "../db/rows";
import { activities, activityRaises } from "../db/schema";
import type { ApiBindings } from "../env";
import { raiseTimerStatement } from "../judge/timers";
import {
  checkTake,
  outOfShares,
  outOfSharesError,
  takeStatements,
  tooFewShares,
} from "../quota/shares";
import {
  allowsRealClaim,
  controlsOf,
  type PlatformControls,
  platformControlsStatement,
  simulatesPayments,
  stageBalanceHongbao,
} from "../runtime/controls";
import { encryptString, sha256Hex } from "../security/crypto";
import { ActivityError, activityNotFound } from "./errors";
import { databaseNow } from "./lifecycle";
import { type RaiseMaker, type RaiseRow, raiseEntry } from "./raise-queries";
import {
  judgeRaiseStatement,
  raisableMoney,
  sealedQueue,
  unsealedRandom,
} from "./raise-rules";
import { type ActivityRow, insertInventoryRows } from "./storage";

/** What a batch's secret is encrypted with; its 开奖证明 reads it back. */
export const raiseSecretData = (activityId: string, seq: number) =>
  `raise:${activityId}:${seq}`;

/** Refused: the sentence of §3.9, and that nothing was taken. */
function refuse(
  status: ContentfulStatusCode,
  code: string,
  sentence: string,
): never {
  throw new ActivityError(status, code, `${sentence}没有扣款。`);
}

function changed(): never {
  refuse(409, "RAISE_CHANGED", "红包刚刚有变化，请看过新的数字再确认。");
}

function unavailable(): never {
  refuse(409, "RAISE_UNAVAILABLE", "这个红包现在不能加注。");
}

/** Sent for another kind of 红包 than this one, which no page of ours does. */
function malformed(): never {
  refuse(400, "INVALID_REQUEST", "填写的内容不对，请重新填写。");
}

type RaiseMoney = NonNullable<ReturnType<typeof raisableMoney>>;

type Facts = {
  /** This confirmation's own, when it was written before. */
  earlier: RaiseRow | undefined;
  maker: RaiseMaker;
  active: boolean;
  /** Its author's account: what nobody takes goes back there. */
  authorActive: boolean;
  row: ActivityRow | undefined;
  switchedOn: boolean;
  controls: PlatformControls;
  /** How many this person has on it already, and their 可用. */
  mine: number;
  availableMinor: number;
  /** Its last claim's; 代码判定: its last judgment's or 到点执行's if later. */
  lastTakenAt: number;
  /** 代码判定 (§10): what its 判定器 says; null for any other kind. */
  judge: { declared: boolean; running: boolean; told: boolean } | null;
  now: number;
};

/** Everything a 加注 is checked against, each read by its key or index. */
async function readFacts(
  env: ApiBindings,
  activityId: string,
  userId: string,
  requestId: string,
): Promise<Facts> {
  const [earlier, activity, settings, controls, person, code] =
    await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(
        "SELECT * FROM activity_raises WHERE user_id=? AND request_id=?",
      ).bind(userId, requestId),
      env.DB.prepare(
        "SELECT * FROM activities WHERE id=? AND reward_type='ldc' AND deleted_at IS NULL",
      ).bind(activityId),
      env.DB.prepare(
        "SELECT hongbao_enabled AND raise_enabled AS on_ FROM balance_settings WHERE id='global'",
      ),
      platformControlsStatement(env),
      env.DB.prepare(`SELECT u.id,u.username,u.display_name,u.avatar_url,u.active,
        (SELECT s.active FROM activities a JOIN users s ON s.id=a.author_id WHERE a.id=?2) AS author_active,
        (SELECT COUNT(*) FROM activity_raises WHERE activity_id=?2 AND user_id=?1) AS mine,
        COALESCE((SELECT available_minor FROM balance_accounts WHERE user_id=?1),0) AS available_minor,
        COALESCE((SELECT MAX(claimed_at) FROM claims WHERE activity_id=?2),0) AS last_claimed_at,
        ${databaseNow} AS now
      FROM users u WHERE u.id=?1`).bind(userId, activityId),
      judgeRaiseStatement(env, activityId),
    ]);
  const judge = code?.results[0];
  const user = person?.results[0];
  if (!user) throw new Error("Missing user");
  return {
    earlier: tableRow(activityRaises, earlier?.results[0]),
    maker: {
      id: String(user.id),
      username: String(user.username),
      displayName: String(user.display_name),
      avatarUrl: user.avatar_url === null ? null : String(user.avatar_url),
    },
    active: user.active === 1,
    authorActive: user.author_active === 1,
    row: tableRow(activities, activity?.results[0]),
    switchedOn: settings?.results[0]?.on_ === 1,
    controls: controlsOf(controls?.results[0]),
    mine: Number(user.mine),
    availableMinor: Number(user.available_minor),
    lastTakenAt: Math.max(
      Number(user.last_claimed_at),
      Number(judge?.last_judged_at ?? 0),
    ),
    judge: judge
      ? {
          declared: judge.declared === 1,
          running: judge.running === 1,
          told: judge.told === 1,
        }
      : null,
    now: Number(user.now),
  };
}

/** The same confirmation says the same; amounts as numbers, not as typed. */
function digestOf(activityId: string, input: RaiseInput) {
  const minor = (value?: string) =>
    value === undefined ? null : amountToMinor(value);
  return sha256Hex(
    `activity-raise:${JSON.stringify([
      activityId,
      input.kind,
      minor(input.amount),
      minor(input.perShare),
      minor(input.maxAmount),
      input.count ?? null,
      input.amounts?.map(amountToMinor) ?? null,
    ])}`,
  );
}

/** Claims of it wait (站长关了真实发放): a 加注 would only lock 🐟 in it. */
function claimsPaused(
  env: ApiBindings,
  row: ActivityRow,
  controls: PlatformControls,
) {
  return row.paymentMode === "real"
    ? !stageBalanceHongbao(env, row.funding) && !allowsRealClaim(env, controls)
    : !simulatesPayments(env);
}

/** Of a kind that takes 加注, and not over: once opened, neither turns back. */
function requireRunning(facts: Facts, row: ActivityRow) {
  const money = raisableMoney(row) ?? unavailable();
  if (money.mode === "code" && !facts.judge?.declared) unavailable();
  if (row.openedAt === null)
    refuse(409, "RAISE_NOT_OPEN", "红包还没开放，不能加注。");
  if (unsealedRandom(row, money)) unavailable();
  const passed = row.deadline === null || row.deadline <= facts.now;
  if (money.mode === "timed_draw") {
    const closed = row.drawState === "settling";
    if (!closed && (row.endedAt !== null || row.drawState !== "waiting"))
      refuse(409, "RAISE_ENDED", "红包已经结束。");
    if (closed || passed) refuse(409, "RAISE_DRAW_CLOSED", "报名已经截止。");
  } else {
    if (row.claimedCount >= row.totalCount)
      refuse(409, "RAISE_EXHAUSTED", "红包已经领完。");
    if (row.endedAt !== null || row.archivedAt !== null || passed)
      refuse(409, "RAISE_ENDED", "红包已经结束。");
  }
  return money;
}

/** Theirs on it, and everyone's: these only grow. */
function requireRoom(facts: Facts, row: ActivityRow) {
  if (facts.mine >= RAISE_LIMITS.perPerson)
    refuse(
      409,
      "RAISE_LIMIT_PERSON",
      `你在这个红包里已经加注 ${RAISE_LIMITS.perPerson} 笔，不能再加。`,
    );
  if (row.raiseCount >= RAISE_LIMITS.perActivity)
    refuse(
      409,
      "RAISE_LIMIT_ACTIVITY",
      `这个红包已经加注 ${RAISE_LIMITS.perActivity} 笔，不能再加。`,
    );
}

/** §2, in the order it is told: what the 红包 is, where it stands, who asks. */
function requireRaisable(env: ApiBindings, facts: Facts, row: ActivityRow) {
  const money = requireRunning(facts, row);
  if (!facts.switchedOn) refuse(403, "RAISE_DISABLED", "加注暂时关闭。");
  if (!row.allowRaise && row.authorId !== facts.maker.id)
    refuse(403, "RAISE_NOT_ALLOWED", "红包作者没有打开“允许加注”。");
  if (
    claimsPaused(env, row, facts.controls) ||
    (money.mode === "code" && !facts.judge?.running)
  )
    refuse(403, "RAISE_PAUSED", "红包暂时不能领取，现在不能加注。");
  if (!facts.active || !facts.authorActive) unavailable();
  requireRoom(facts, row);
  return money;
}

/** What it takes and adds, in 分 (§1.1). */
type Plan = {
  amountMinor: number;
  shareCount: number;
  /** 固定均分加金额: on each unclaimed share. */
  unitMinor: number | null;
  /** 自定义金额加名额: each new share's, as filled in. */
  amounts: number[] | null;
  /** 固定均分加名额: what each new share is. */
  eachMinor: number | null;
};

const nothingAdded = { unitMinor: null, amounts: null, eachMinor: null };

function tooSmall(sentence = "每笔加注至少 1 🐟。"): never {
  refuse(400, "RAISE_TOO_SMALL", sentence);
}

function amountPlan(
  row: ActivityRow,
  money: RaiseMoney,
  input: RaiseInput,
): Plan {
  if (money.mode !== "fixed") {
    if (input.amount === undefined) malformed();
    const amountMinor = amountToMinor(input.amount);
    if (amountMinor < RAISE_LIMITS.minMinor) tooSmall();
    return { ...nothingAdded, amountMinor, shareCount: 0 };
  }
  if (input.perShare === undefined || input.maxAmount === undefined)
    malformed();
  const unitMinor = amountToMinor(input.perShare);
  const maxMinor = amountToMinor(input.maxAmount);
  const amountMinor = unitMinor * (row.totalCount - row.claimedCount);
  if (maxMinor < RAISE_LIMITS.minMinor) tooSmall();
  // More shares unclaimed than the dialog counted: never past its 最多扣.
  if (amountMinor > maxMinor) changed();
  if (amountMinor < RAISE_LIMITS.minMinor)
    tooSmall("没领的份数变少了，这笔加注不到 1 🐟。");
  return { ...nothingAdded, amountMinor, shareCount: 0, unitMinor };
}

function sharesPlan(
  row: ActivityRow,
  money: RaiseMoney,
  input: RaiseInput,
): Plan {
  // 代码判定 has no 份: only its pool grows (§10).
  if (money.mode === "code") malformed();
  const custom = money.mode === "custom";
  if (custom !== (input.amounts !== undefined)) malformed();
  const amounts = input.amounts?.map(amountToMinor) ?? null;
  const shareCount = amounts ? amounts.length : (input.count ?? malformed());
  const room = ACTIVITY_LIMITS.rewards - row.totalCount;
  if (shareCount > room)
    refuse(
      400,
      "RAISE_TOO_MANY_SHARES",
      room > 0
        ? `一个红包最多 ${formatCount(ACTIVITY_LIMITS.rewards)} 份，现在最多还能加 ${room} 份。`
        : `这个红包已经有 ${formatCount(ACTIVITY_LIMITS.rewards)} 份，不能再加名额。`,
    );
  const asked = amounts
    ? amounts.reduce((sum, amount) => sum + amount, 0)
    : amountToMinor(input.amount ?? malformed());
  const openedMinor = ldcTotalMinor({ money } as LdcActivityInput);
  if (money.mode === "fixed") {
    // As large as an unclaimed share is now.
    const eachMinor = openedMinor / money.count + row.raiseUnitMinor;
    const amountMinor = eachMinor * shareCount;
    if (amountMinor !== asked) changed();
    if (amountMinor < RAISE_LIMITS.minMinor)
      tooSmall(
        `每笔加注至少 1 🐟，这个红包至少加 ${raiseMinimumShares(eachMinor)} 份。`,
      );
    return { ...nothingAdded, amountMinor, shareCount, eachMinor };
  }
  if (asked < RAISE_LIMITS.minMinor) tooSmall();
  const totalMinor = openedMinor + row.raisedMinor;
  const least = raiseMinimum({
    totalMinor,
    totalCount: row.totalCount,
    shares: shareCount,
  });
  if (asked < least) {
    const average = formatFullAmount(Math.round(totalMinor / row.totalCount));
    refuse(
      400,
      "RAISE_SHARES_TOO_SMALL",
      money.mode === "timed_draw"
        ? `现在平均每个名额 ${average} LDC，加 ${shareCount} 个至少要 ${formatFullAmount(least)} 🐟。`
        : `现在平均每份 ${average} LDC，加 ${shareCount} 份至少要 ${formatFullAmount(least)} 🐟。`,
    );
  }
  return { ...nothingAdded, amountMinor: asked, shareCount, amounts };
}

/** Every check of §1 and §2; what it comes to when none refuses. */
function planOf(env: ApiBindings, facts: Facts, input: RaiseInput) {
  const row = facts.row ?? activityNotFound();
  const money = requireRaisable(env, facts, row);
  const plan =
    input.kind === "amount"
      ? amountPlan(row, money, input)
      : sharesPlan(row, money, input);
  if (plan.amountMinor > facts.availableMinor)
    refuse(
      409,
      "BALANCE_INSUFFICIENT",
      `🐟额可用只有 ${formatFullAmount(Math.max(0, facts.availableMinor))} 🐟，不够这笔加注。`,
    );
  return { row, money, plan };
}

/** What this confirmation did the first time, if it was made (§1.3). */
function earlierOf(facts: Facts, digest: string): RaiseEntry | null {
  if (!facts.earlier) return null;
  if (facts.earlier.requestDigest !== digest)
    refuse(409, "RAISE_REQUEST_REUSED", "这次加注的内容变了，请重新填写。");
  return raiseEntry(facts.earlier, facts.maker);
}

/**
 * Before it joins the 红包's line: the answer it already has, or a refusal
 * that can never turn into a yes. Null: it goes into the line, which checks
 * it all. What may still change (the switches, 可用, the numbers) is told
 * only there: this confirmation's first sending may be waiting in the line
 * yet, and go through once it has changed back.
 */
export async function checkRaise(
  env: ApiBindings,
  activityId: string,
  userId: string,
  input: RaiseInput,
): Promise<RaiseEntry | null> {
  const facts = await readFacts(env, activityId, userId, input.requestId);
  const earlier = earlierOf(facts, await digestOf(activityId, input));
  if (earlier) return earlier;
  const row = facts.row ?? activityNotFound();
  if (row.openedAt !== null) {
    requireRunning(facts, row);
    requireRoom(facts, row);
  }
  return null;
}

/**
 * 加金额 on 拼手气 or 自定义金额: what each unclaimed share gets (§6.1). They
 * must be the last ones of the queue, which its 开奖证明 rebuilds from.
 */
async function splitStatement(
  env: ApiBindings,
  row: ActivityRow,
  amountMinor: number,
) {
  const left =
    await env.DB.prepare(`SELECT i.id,i.position,i.amount_minor AS amountMinor
    FROM reward_inventory i WHERE i.activity_id=?1 AND i.position>=?2
      AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=i.activity_id AND c.inventory_id=i.id)
    ORDER BY i.position`)
      .bind(row.id, row.claimedCount)
      .all<{ id: string; position: number; amountMinor: number }>();
  const shares = left.results;
  if (
    shares.length !== row.totalCount - row.claimedCount ||
    shares.some((share, index) => share.position !== row.claimedCount + index)
  )
    unavailable();
  const plus = raiseSplit(
    shares.map((share) => share.amountMinor),
    amountMinor,
  );
  // MATERIALIZED: without it SQLite walks the whole list for every share.
  return env.DB.prepare(`WITH j(id, plus) AS MATERIALIZED (
      SELECT json_extract(value,'$.id'), json_extract(value,'$.plus') FROM json_each(?1)
    )
    UPDATE reward_inventory AS i SET amount_minor = i.amount_minor + j.plus
    FROM j
    WHERE i.activity_id = ?2 AND i.id = j.id
      AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.activity_id = i.activity_id AND c.inventory_id = i.id)`).bind(
    JSON.stringify(
      shares.flatMap((share, index) => {
        const add = plus[index] ?? 0;
        return add > 0 ? [{ id: share.id, plus: add }] : [];
      }),
    ),
    row.id,
  );
}

/** 加名额 on a sealed queue: the batch's own secret, 封存值 and shares. */
async function sealBatch(
  env: ApiBindings,
  activityId: string,
  seq: number,
  money: LdcMoney,
  plan: Plan,
) {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const secret = bytesToHex(bytes);
  const batch = { activityId, seq, secret, amounts: plan.amounts };
  return {
    commitment: raiseCommitment(batch),
    secretCiphertext: await encryptString(
      secret,
      env,
      raiseSecretData(activityId, seq),
    ),
    amounts: raiseBatch({
      ...batch,
      money,
      amountMinor: plan.amountMinor,
      shares: plan.shareCount,
    }),
  };
}

/** The shares as it leaves them (§1.2): made larger, or put at the end. */
async function inventoryStatements(
  env: ApiBindings,
  row: ActivityRow,
  money: RaiseMoney,
  plan: Plan,
  sealed: { amounts: number[] } | null,
  now: number,
) {
  // 限时开奖: none until it is drawn; its pool and 名额 are on the 红包's row.
  // 代码判定: a share is made as someone is settled, from what the lock has.
  if (money.mode === "timed_draw" || money.mode === "code") return [];
  if (plan.shareCount > 0) {
    const amounts =
      plan.eachMinor !== null
        ? new Array<number>(plan.shareCount).fill(plan.eachMinor)
        : (sealed?.amounts ?? plan.amounts ?? unavailable());
    return [
      insertInventoryRows(
        env.DB,
        amounts.map((amountMinor, index) => ({
          id: crypto.randomUUID(),
          activityId: row.id,
          position: row.totalCount + index,
          kind: "ldc" as const,
          ciphertext: null,
          amountMinor,
          createdAt: now,
        })),
      ),
    ];
  }
  if (plan.unitMinor === null)
    return [await splitStatement(env, row, plan.amountMinor)];
  return [
    // Whichever nobody took: claimed in random order, they are anywhere.
    env.DB.prepare(`UPDATE reward_inventory SET amount_minor = amount_minor + ?
      WHERE activity_id = ? AND NOT EXISTS (
        SELECT 1 FROM claims c WHERE c.activity_id = reward_inventory.activity_id AND c.inventory_id = reward_inventory.id)`).bind(
      plan.unitMinor,
      row.id,
    ),
  ];
}

/** A predicate that fails the whole batch when it does not hold. */
const guard = (condition: string, name: string) =>
  `SELECT json(CASE WHEN ${condition} THEN '{}' ELSE '' END) AS ${name}`;

/** Still as it was read, and still taking 加注, as it is written. */
function unchangedStatement(
  env: ApiBindings,
  row: ActivityRow,
  userId: string,
) {
  return env.DB.prepare(
    guard(
      `EXISTS(SELECT 1 FROM activities WHERE id=?1 AND deleted_at IS NULL AND opened_at IS NOT NULL
        AND ended_at IS NULL AND claimed_count=?2 AND total_count=?3 AND raise_count=?4 AND draw_state IS ?5
        AND deadline>${databaseNow} AND (allow_raise=1 OR author_id=?6))
      AND EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND hongbao_enabled=1 AND raise_enabled=1)
      AND EXISTS(SELECT 1 FROM users WHERE id=?6 AND active=1)`,
      "raise_unchanged_guard",
    ),
  ).bind(
    row.id,
    row.claimedCount,
    row.totalCount,
    row.raiseCount,
    row.drawState,
    userId,
  );
}

/**
 * §4.5: what the lock has left is what the unclaimed shares come to; for
 * 代码判定, all it held but what its shares took.
 */
function balancedStatement(env: ApiBindings, row: ActivityRow, plan: Plan) {
  if (row.participationMode === "code")
    return env.DB.prepare(
      guard(
        `EXISTS(SELECT 1 FROM balance_locks WHERE activity_id=?1 AND status='active'
          AND remaining_minor=amount_minor-(SELECT COALESCE(SUM(amount_minor),0) FROM reward_inventory WHERE activity_id=?1))`,
        "raise_balanced_guard",
      ),
    ).bind(row.id);
  return row.drawState !== null
    ? env.DB.prepare(
        guard(
          `EXISTS(SELECT 1 FROM balance_locks WHERE activity_id=? AND status='active' AND remaining_minor=amount_minor)`,
          "raise_balanced_guard",
        ),
      ).bind(row.id)
    : env.DB.prepare(
        guard(
          `(SELECT remaining_minor FROM balance_locks WHERE activity_id=?1 AND status='active')
            =(SELECT SUM(i.amount_minor) FROM reward_inventory i WHERE i.activity_id=?1
              AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=i.activity_id AND c.inventory_id=i.id))
          AND (SELECT COUNT(*) FROM reward_inventory WHERE activity_id=?1)=?2`,
          "raise_balanced_guard",
        ),
      ).bind(row.id, row.totalCount + plan.shareCount);
}

/**
 * One 加注, in the 红包's line (§5). `added` is false when the same
 * confirmation had been written before: nothing new to tell anyone. `told`:
 * its 判定器 is to hear of it, within the minute (judge/timers.ts).
 */
export async function raiseActivity(
  env: ApiBindings,
  activityId: string,
  userId: string,
  input: RaiseInput,
): Promise<{
  raise: RaiseEntry;
  added: boolean;
  told: boolean;
  authorId: string | null;
}> {
  const digest = await digestOf(activityId, input);
  const facts = await readFacts(env, activityId, userId, input.requestId);
  const earlier = earlierOf(facts, digest);
  if (earlier)
    return { raise: earlier, added: false, told: false, authorId: null };
  const { row, money, plan } = planOf(env, facts, input);
  const told = facts.judge?.told === true;
  const seq = row.raiseCount + 1;
  // After every claim before it, whichever clock those were written by: its
  // 开奖证明 checks that (§6.2). After every judgment and 到点执行 too: a
  // replay tells by the times which had it in the pool (judge/records.ts).
  const now = Math.max(facts.now, facts.lastTakenAt + 1);
  // 加名额 are its maker's 份 this week (docs/send-quota-design.md §2),
  // each as one: how long the 红包 stays open was not theirs to set.
  const raiseId = crypto.randomUUID();
  const take = {
    userId,
    activityId,
    raiseId,
    shares: plan.shareCount,
    firstPosition: row.totalCount,
    opensAt: now,
    openMs: 0,
  };
  const checked = plan.shareCount > 0 ? await checkTake(env, take) : null;
  if (checked && !checked.enough)
    throw tooFewShares(take, checked, "没有扣款。");
  const sealed =
    plan.shareCount > 0 && sealedQueue(row, money)
      ? await sealBatch(env, activityId, seq, money, plan)
      : null;
  const raise: RaiseRow = {
    id: raiseId,
    activityId,
    userId,
    seq,
    kind: input.kind,
    amountMinor: plan.amountMinor,
    shareCount: plan.shareCount,
    unitMinor: plan.unitMinor,
    claimedBefore: row.claimedCount,
    totalBefore: row.totalCount,
    amounts: plan.amounts ? JSON.stringify(plan.amounts) : null,
    commitment: sealed?.commitment ?? null,
    secretCiphertext: sealed?.secretCiphertext ?? null,
    secret: null,
    revealedAt: null,
    requestId: input.requestId,
    requestDigest: digest,
    createdAt: now,
  };
  const inventory = await inventoryStatements(
    env,
    row,
    money,
    plan,
    sealed,
    now,
  );
  try {
    await env.DB.batch([
      unchangedStatement(env, row, userId),
      env.DB.prepare(`INSERT INTO activity_raises
        (id,activity_id,user_id,seq,kind,amount_minor,share_count,unit_minor,claimed_before,total_before,
          amounts,commitment,secret_ciphertext,request_id,request_digest,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        raise.id,
        activityId,
        userId,
        seq,
        raise.kind,
        raise.amountMinor,
        raise.shareCount,
        raise.unitMinor,
        raise.claimedBefore,
        raise.totalBefore,
        raise.amounts,
        raise.commitment,
        raise.secretCiphertext,
        raise.requestId,
        raise.requestDigest,
        now,
      ),
      ...raiseStatements(env, raise, row.authorId),
      ...(checked
        ? takeStatements(env, take, checked.room, checked.units, now)
        : []),
      ...inventory,
      balancedStatement(env, row, plan),
      // It takes effect here (activities_raise_guard). Not its version: the
      // sender's open 📝 and the claims on their way go on as they were.
      env.DB.prepare(`UPDATE activities SET raise_count=raise_count+1,raise_people=raise_people+?,
        raised_minor=raised_minor+?,raised_shares=raised_shares+?,raise_unit_minor=raise_unit_minor+?,
        total_count=total_count+?,updated_at=? WHERE id=?`).bind(
        facts.mine === 0 ? 1 : 0,
        raise.amountMinor,
        raise.shareCount,
        raise.unitMinor ?? 0,
        // 代码判定's total_count is its pool in 分 (protocol 5).
        money.mode === "code" ? raise.amountMinor : raise.shareCount,
        now,
        activityId,
      ),
      ...(told
        ? [raiseTimerStatement(env, activityId, { n: seq, at: now })]
        : []),
    ]);
  } catch (error) {
    // Written after all (its answer was lost on the way), or why not now.
    const again = await readFacts(env, activityId, userId, input.requestId);
    const written = earlierOf(again, digest);
    if (written)
      return { raise: written, added: true, told, authorId: row.authorId };
    planOf(env, again, input);
    if (outOfShares(error))
      throw await outOfSharesError(env, take, "没有扣款。");
    // A statement refused, so the whole batch was: nothing was taken. The
    // 红包 moved between the read and the write, or a trigger holds it.
    if (String(error).includes("malformed JSON")) changed();
    if (String(error).includes("SQLITE_CONSTRAINT")) {
      console.error("activity_raise_refused", {
        activityId,
        reason: error instanceof Error ? error.message : "",
      });
      unavailable();
    }
    throw error;
  }
  return {
    raise: raiseEntry(raise, facts.maker),
    added: true,
    told,
    authorId: row.authorId,
  };
}
