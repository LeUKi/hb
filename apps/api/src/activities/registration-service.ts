import type {
  AttemptCooldown,
  ClaimActivityInput,
  ClaimResult,
  ParticipationMode,
  RegistrationDetail,
} from "@hb/contracts";
import { tableRow } from "../db/rows";
import {
  activities,
  activityPasswords,
  redemptionSubmissions,
} from "../db/schema";
import type { ApiBindings } from "../env";
import { assertMerchantFunded } from "../payments/funds-stop";
import {
  type ActivityAttempt,
  type AttemptRow,
  assertAttemptAllowed,
  attemptStatement,
  attemptWriteStatements,
  bindDiscoveryStatement,
  checkAttempt,
  discoveryBindingGuard,
  readAttemptCooldowns,
} from "../runtime/attempt-cooldown";
import {
  allowsRealClaim,
  controlsOf,
  type PlatformControls,
  platformControlsStatement,
  simulatesPayments,
  stageBalanceHongbao,
} from "../runtime/controls";
import { encryptString } from "../security/crypto";
import {
  checkInScope,
  type ScopeViewer,
  scopeViewerStatement,
} from "./claim-scope";
import {
  attemptAssociatedData,
  bindFingerprint,
  type ClaimVia,
  findSubmission,
  recipientOf,
  type SubmissionRow,
  submissionPasswordMatched,
} from "./claim-service";
import { timedDrawMoney } from "./draw-storage";
import { ActivityError, activityNotFound } from "./errors";
import {
  type ActivityExecutionPolicy,
  permitsRealActivity,
} from "./execution-policy";
import { requireHumanCheck } from "./human-check";
import { databaseNow } from "./lifecycle";
import { assertParticipationMode, participationRequest } from "./participation";
import {
  getRegistrationDetail,
  registrationDetailsOf,
} from "./registration-queries";
import { activityStatus } from "./service";
import { type ActivityRow, findActivity } from "./storage";

// 限时开奖's sign-ups (docs/claim-capacity-design.md §3 限时开奖的报名).
// Each is checked outside its 红包's line (admitDrawEntry) and answered
// there when that decides it; one let in waits for a turn, which writes
// those waiting together (writeDrawEntries). Each used to take the line for
// all of it, over a second apiece whatever came of it: on 2026-12-31 a
// three-minute draw took 16 sign-ups and told 135 people it was over.

async function result(
  env: ApiBindings,
  row: SubmissionRow,
): Promise<ClaimResult> {
  if (row.purpose !== "register")
    throw new Error("Not a registration submission");
  if (row.outcome === "registered" || row.outcome === "already_registered") {
    if (!row.registrationId)
      throw new Error("Registration submission has no entry");
    return {
      result: row.outcome,
      passwordMatched: submissionPasswordMatched(row),
      registration: await getRegistrationDetail(
        env,
        row.registrationId,
        row.userId,
      ),
    };
  }
  if (["incorrect", "draft", "ended", "archived"].includes(row.outcome))
    return {
      result: row.outcome as "incorrect" | "draft" | "ended" | "archived",
      passwordMatched: submissionPasswordMatched(row),
    };
  throw new Error("Invalid terminal registration submission");
}

/** What a sign-up's checks read, in one D1 batch (as readClaimContext). */
async function readEntryContext(
  env: ApiBindings,
  activityId: string,
  userId: string,
  submissionId: string,
  passwordDigest: string | null,
  continuation: ActivityAttempt | undefined,
) {
  const [
    activity,
    previous,
    registration,
    controls,
    attempt,
    viewer,
    password,
  ] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      "SELECT * FROM activities WHERE id = ? AND reward_type = 'ldc' AND deleted_at IS NULL",
    ).bind(activityId),
    env.DB.prepare(
      "SELECT * FROM redemption_submissions WHERE user_id = ? AND submission_id = ?",
    ).bind(userId, submissionId),
    env.DB.prepare(
      "SELECT id FROM activity_registrations WHERE activity_id = ? AND user_id = ?",
    ).bind(activityId, userId),
    platformControlsStatement(env),
    attemptStatement(env, userId, continuation),
    scopeViewerStatement(env, userId),
    // No 口令 (a direct sign-up): matches none.
    env.DB.prepare(
      "SELECT * FROM activity_passwords WHERE activity_id = ? AND digest = ?",
    ).bind(activityId, passwordDigest),
  ]);
  const first = (read: D1Result<Record<string, unknown>> | undefined) =>
    read?.results[0];
  const registrationId = first(registration)?.id;
  return {
    activity: tableRow(activities, first(activity)),
    previous: tableRow(redemptionSubmissions, first(previous)),
    registrationId: typeof registrationId === "string" ? registrationId : null,
    controls: controlsOf(first(controls)),
    attempt: first(attempt) as AttemptRow | undefined,
    viewer: first(viewer) as ScopeViewer | undefined,
    password: tableRow(activityPasswords, first(password)),
  };
}

/** Whether this 红包 pays out for real now, and whether by a test's leave. */
function realPermission(
  env: ApiBindings,
  activity: ActivityRow,
  controls: PlatformControls,
  executionPolicy?: ActivityExecutionPolicy,
) {
  // Stage's 🐟额红包 are let through as a test's would be (controls.ts).
  const testPermission =
    permitsRealActivity(activity.id, executionPolicy) ||
    stageBalanceHongbao(env, activity.funding);
  return {
    testPermission,
    realPermitted:
      testPermission ||
      (activity.paymentMode === "real" && allowsRealClaim(env, controls)),
  };
}

/** SQL: a 红包 takes sign-ups as the write sees it (takesBindings). */
const TAKES_ENTRIES = `reward_type='ldc' AND deleted_at IS NULL
  AND opened_at IS NOT NULL AND ended_at IS NULL AND archived_at IS NULL AND draw_state='waiting'
  AND deadline>${databaseNow}
  AND (funding='points' OR (payment_mode='simulation' AND ?=1) OR (payment_mode='real' AND ?=1 AND (?=1 OR EXISTS(SELECT 1 FROM platform_controls WHERE id='global' AND allow_real_claim=1))))`;

type Permission = ReturnType<typeof realPermission>;

const takesBindings = (env: ApiBindings, permission: Permission) => [
  Number(simulatesPayments(env)),
  Number(permission.realPermitted),
  Number(permission.testPermission),
];

/** A sign-up let in, waiting for its turn (writeDrawEntries). */
export type DrawEntry = {
  activityId: string;
  userId: string;
  submissionId: string;
  mode: ParticipationMode;
  fingerprint: string;
  continuation: ActivityAttempt | undefined;
  /** The 红包's settings it was checked against, and what let it in. */
  config: string;
  permission: Permission;
  passwordId: string | null;
  recipientId: string;
  /** Its submission's id, and what was typed (encrypted for that id). */
  rowId: string;
  typed: { ciphertext: string; digest: string | null } | null;
  /** Sent from the 社区小程序 or with a 个人令牌 (activity_registrations.via). */
  via: ClaimVia | undefined;
};

/** A write that did not go through, on the 红包 as of `version`. */
export type EntryFailure = { failed: unknown; version: number };

/** How often one whose write lost to another is checked and tried again. */
export const ENTRY_TRIES = 5;

export const entryBusy = () =>
  new ActivityError(503, "ACTIVITY_BUSY", "报名繁忙，请使用原提交重试");

/** What is typed on a 口令红包's page is counted (07 §7). */
function attemptEventStatement(
  env: ApiBindings,
  rowId: string,
  typed: NonNullable<DrawEntry["typed"]>,
  matched: boolean,
) {
  return env.DB.prepare(`INSERT INTO attempt_events
      (id,submission_row_id,activity_id,user_id,ciphertext,digest,matched,matched_password_id,validated_at)
      SELECT ?,id,activity_id,user_id,?,?,?,matched_password_id,validated_at FROM redemption_submissions WHERE id=?`).bind(
    crypto.randomUUID(),
    typed.ciphertext,
    typed.digest,
    Number(matched),
    rowId,
  );
}

/** `behind`: past its close and not marked so, its draw still to be made. */
type Admission =
  | { answer: ClaimResult; behind?: boolean }
  | { entry: DrawEntry };

/**
 * A sign-up's checks, which need not wait in the 红包's line, as a claim's
 * (admitActivityClaim): what they read is read at once, and what they
 * decide (sent before, signed up already, over, a wrong 口令) is written and
 * answered here. Otherwise the entry to be written in a turn: nothing of it
 * is kept until then, so one an interruption loses is sent again.
 */
export async function admitDrawEntry(
  env: ApiBindings,
  activityId: string,
  userId: string,
  input: ClaimActivityInput,
  options: {
    executionPolicy?: ActivityExecutionPolicy;
    humanVerified?: boolean;
    via?: ClaimVia;
    /** Its write just before: thrown when nothing here explains it. */
    failure?: EntryFailure;
  } = {},
): Promise<Admission> {
  const { mode, fingerprint, passwordDigest, continuation } =
    await participationRequest(env, activityId, input, "register");
  let { failure } = options;
  for (let tries = 0; tries < ENTRY_TRIES; tries += 1) {
    const read = await readEntryContext(
      env,
      activityId,
      userId,
      input.submissionId,
      passwordDigest,
      continuation,
    );
    const { activity, previous, registrationId, password } = read;
    if (previous)
      return {
        answer: await result(
          env,
          bindFingerprint(previous, fingerprint, "register"),
        ),
      };
    // A draft is recorded as such (result "draft"), for anyone: 404 only
    // for a 红包 that is not there (05 §5).
    if (!activity) activityNotFound();
    assertParticipationMode(activity, mode);
    if (!timedDrawMoney(activity))
      throw new Error("Activity is not a timed draw");
    const status = activityStatus(activity);
    if (registrationId || status !== "active") {
      checkAttempt(read.attempt, "activity", continuation, {
        checkCooldown: false,
      });
      const guard = discoveryBindingGuard(userId, continuation);
      try {
        const written = await env.DB.batch<Record<string, unknown>>([
          ...(continuation
            ? [bindDiscoveryStatement(env, userId, continuation)]
            : []),
          env.DB.prepare(`INSERT INTO redemption_submissions
            (id,activity_id,user_id,submission_id,fingerprint,purpose,participation_mode,outcome,registration_id,created_at,finished_at)
            VALUES (?,?,?,?,CASE WHEN ${guard.sql} THEN ? ELSE NULL END,'register',?,?,?,${databaseNow},${databaseNow})
            RETURNING *`).bind(
            crypto.randomUUID(),
            activityId,
            userId,
            input.submissionId,
            ...guard.bindings,
            fingerprint,
            mode,
            registrationId ? "already_registered" : status,
            registrationId,
          ),
        ]);
        const saved = tableRow(
          redemptionSubmissions,
          written.at(-1)?.results[0],
        );
        if (!saved) throw new Error("Registration outcome was not saved");
        return {
          answer: await result(env, saved),
          behind: status === "ended" && activity.drawState === "waiting",
        };
      } catch (error) {
        const winner = await findSubmission(env, userId, input.submissionId);
        if (winner)
          return {
            answer: await result(
              env,
              bindFingerprint(winner, fingerprint, "register"),
            ),
          };
        await assertAttemptAllowed(env, userId, "activity", continuation, {
          checkCooldown: false,
        });
        throw error;
      }
    }
    if (activity.paymentMode === "simulation" && !simulatesPayments(env))
      throw new ActivityError(
        400,
        "SIMULATION_NOT_AVAILABLE",
        "此环境不支持新的模拟奖励报名。",
      );
    const permission = realPermission(
      env,
      activity,
      read.controls,
      options.executionPolicy,
    );
    // 三方积分 pays through its issuer, not Credit.
    if (
      activity.paymentMode === "real" &&
      activity.funding !== "points" &&
      !permission.realPermitted
    )
      throw new ActivityError(
        409,
        "REAL_LDC_CLAIMS_PAUSED",
        "LDC 红包暂时不能报名，已经报了名的照常开奖。",
      );
    await assertMerchantFunded(env, activity);
    // 报名范围: someone outside never reaches the 口令 or its cooldown.
    checkInScope(activity, read.viewer);
    checkAttempt(read.attempt, "activity", continuation);
    const matched = mode === "direct" || password !== undefined;
    // As for claims: asked only when the sign-up would go ahead.
    if (matched)
      requireHumanCheck(env, activity, options.humanVerified ?? false);
    if (failure?.version === activity.version) throw failure.failed;
    const rowId = crypto.randomUUID();
    // Every 口令红包 counts what is typed on its page (07 §7), encrypted.
    const typed =
      "password" in input
        ? {
            ciphertext: await encryptString(
              input.password,
              env,
              attemptAssociatedData(activityId, rowId),
            ),
            digest: passwordDigest,
          }
        : null;
    if (matched) {
      if (!activity.paymentMode)
        throw new Error("LDC activity has no payment mode");
      return {
        entry: {
          activityId,
          userId,
          submissionId: input.submissionId,
          mode,
          fingerprint,
          continuation,
          config: activity.config,
          permission,
          passwordId: password?.id ?? null,
          recipientId: recipientOf(
            read.viewer && {
              externalId: read.viewer.external_id,
              username: read.viewer.username,
            },
            activity.paymentMode,
          ).id,
          rowId,
          typed,
          via: options.via,
        },
      };
    }
    // A wrong 口令 takes no place, so it is written here: guarded by the
    // 口令 still being none of its, not by the 红包's version, which others
    // signing up move.
    try {
      await env.DB.batch([
        ...attemptWriteStatements(env, userId, "activity", rowId, continuation),
        env.DB.prepare(`UPDATE activities SET version = CASE WHEN participation_mode=? AND ${TAKES_ENTRIES}
          AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1)
          AND NOT EXISTS(SELECT 1 FROM activity_registrations WHERE activity_id=activities.id AND user_id=?)
          AND NOT EXISTS(SELECT 1 FROM activity_passwords WHERE activity_id=activities.id AND digest=?)
          THEN version ELSE NULL END WHERE id=?`).bind(
          mode,
          ...takesBindings(env, permission),
          userId,
          userId,
          passwordDigest,
          activityId,
        ),
        env.DB.prepare(`INSERT INTO redemption_submissions
          (id,activity_id,user_id,submission_id,fingerprint,purpose,participation_mode,outcome,created_at,validated_at,finished_at)
          VALUES (?,?,?,?,?,'register',?,'incorrect',${databaseNow},${databaseNow},${databaseNow})`).bind(
          rowId,
          activityId,
          userId,
          input.submissionId,
          fingerprint,
          mode,
        ),
        ...(typed ? [attemptEventStatement(env, rowId, typed, false)] : []),
      ]);
      return { answer: { result: "incorrect", passwordMatched: false } };
    } catch (error) {
      failure = { failed: error, version: activity.version };
    }
  }
  throw entryBusy();
}

/**
 * One sign-up's writes: its attempt, its submission, its place and the
 * count, which closes the 红包 at its 人数上限, all or nothing. `place`: how
 * many are written before it in the same batch, each moving the version on.
 */
function entryStatements(
  env: ApiBindings,
  activity: ActivityRow,
  entry: DrawEntry,
  registrationId: string,
  place: number,
) {
  const { activityId, userId, mode, rowId, typed } = entry;
  const direct = mode === "direct";
  const full =
    "registered_count+1=json_extract(config,'$.money.participantLimit')";
  return [
    ...attemptWriteStatements(
      env,
      userId,
      "activity",
      rowId,
      entry.continuation,
    ),
    env.DB.prepare(`UPDATE activities SET version = CASE WHEN version=? AND participation_mode=? AND ${TAKES_ENTRIES}
      AND registered_count<9007199254740991
      AND (json_extract(config,'$.money.participantLimit') IS NULL OR registered_count<json_extract(config,'$.money.participantLimit'))
      AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1)
      AND NOT EXISTS(SELECT 1 FROM activity_registrations WHERE activity_id=activities.id AND user_id=?)
      THEN version ELSE NULL END WHERE id=?`).bind(
      activity.version + place,
      mode,
      ...takesBindings(env, entry.permission),
      userId,
      userId,
      activityId,
    ),
    // A direct one is pending until its place is in, which asks for it
    // (activity_registrations_insert_guard); a 口令 one is written finished.
    ...(direct
      ? [
          env.DB.prepare(`INSERT INTO redemption_submissions
            (id,activity_id,user_id,submission_id,fingerprint,purpose,participation_mode,outcome,created_at,validated_at)
            VALUES (?,?,?,?,?,'register','direct','pending',${databaseNow},${databaseNow})`).bind(
            rowId,
            activityId,
            userId,
            entry.submissionId,
            entry.fingerprint,
          ),
        ]
      : []),
    // After everyone already in, whatever the clock: the 名单 goes by the
    // time, then the id, and those written together share theirs.
    env.DB.prepare(`INSERT INTO activity_registrations
      (id,activity_id,user_id,password_id,ordinal,recipient_id,registered_at,via)
      SELECT ?,id,?,?,registered_count+1,?,
        MAX(${databaseNow},COALESCE((SELECT MAX(registered_at) FROM activity_registrations WHERE activity_id=activities.id),0)+?),?
      FROM activities WHERE id=? AND reward_type='ldc'`).bind(
      registrationId,
      userId,
      entry.passwordId,
      entry.recipientId,
      place === 0 ? 1 : 0,
      entry.via ?? null,
      activityId,
    ),
    direct
      ? env.DB.prepare(`UPDATE redemption_submissions SET outcome='registered',
          registration_id=?,finished_at=${databaseNow}
          WHERE id=? AND purpose='register' AND participation_mode='direct' AND outcome='pending'`).bind(
          registrationId,
          rowId,
        )
      : env.DB.prepare(`INSERT INTO redemption_submissions
          (id,activity_id,user_id,submission_id,fingerprint,purpose,participation_mode,outcome,matched_password_id,registration_id,created_at,validated_at,finished_at)
          VALUES (?,?,?,?,?,'register',?,'registered',?,?,${databaseNow},${databaseNow},${databaseNow})`).bind(
          rowId,
          activityId,
          userId,
          entry.submissionId,
          entry.fingerprint,
          mode,
          entry.passwordId,
          registrationId,
        ),
    ...(typed ? [attemptEventStatement(env, rowId, typed, true)] : []),
    env.DB.prepare(`UPDATE activities SET registered_count=registered_count+1,
      draw_state=CASE WHEN ${full} THEN 'settling' ELSE draw_state END,
      draw_closed_at=CASE WHEN ${full} THEN ${databaseNow} ELSE draw_closed_at END,
      draw_reason=CASE WHEN ${full} THEN 'full' ELSE draw_reason END,
      ended_at=CASE WHEN ${full} THEN ${databaseNow} ELSE ended_at END,
      end_reason=CASE WHEN ${full} THEN 'exhausted' ELSE end_reason END,
      version=version+1,updated_at=${databaseNow} WHERE id=?`).bind(activityId),
  ];
}

/**
 * How a turn left a sign-up: in (its registration), not written, or `again`:
 * the 红包 is over, full or changed since its checks, so to be checked again.
 */
export type EntryWritten = { written: string } | EntryFailure | "again";

/**
 * Let-in sign-ups of one 红包 written in one turn of its line, in order:
 * together in one batch, or, when one of them cannot go along, each alone,
 * so the rest are none the worse for it.
 */
export async function writeDrawEntries(
  env: ApiBindings,
  entries: DrawEntry[],
): Promise<EntryWritten[]> {
  const activityId = entries[0]?.activityId;
  if (!activityId) return [];
  // One that could not be read leaves them to be checked again, never
  // those already in told they are not.
  const read = () => findActivity(env, activityId).catch(() => undefined);
  /** Places left as of `row`, for one checked against these settings. */
  const room = (row: ActivityRow | undefined, entry: DrawEntry) =>
    row && activityStatus(row) === "active" && row.config === entry.config
      ? (timedDrawMoney(row)?.participantLimit ?? Number.MAX_SAFE_INTEGER) -
        row.registeredCount
      : 0;
  const answers = entries.map((): EntryWritten => "again");
  // Those written together share a time: their ids rise in line order.
  const ids = entries.map(() => crypto.randomUUID()).sort();
  let activity = await read();
  if (entries.length > 1) {
    const row = activity;
    const together: { index: number; statements: D1PreparedStatement[] }[] = [];
    entries.forEach((entry, index) => {
      if (!row || room(row, entry) <= together.length) return;
      together.push({
        index,
        statements: entryStatements(
          env,
          row,
          entry,
          ids[index] as string,
          together.length,
        ),
      });
    });
    if (together.length === 0) return answers;
    try {
      await env.DB.batch(together.flatMap((one) => one.statements));
      for (const { index } of together)
        answers[index] = { written: ids[index] as string };
      return answers;
    } catch {
      activity = undefined;
    }
  }
  for (const [index, entry] of entries.entries()) {
    activity ??= await read();
    if (!activity || room(activity, entry) <= 0) continue;
    const written = ids[index] as string;
    try {
      await env.DB.batch(entryStatements(env, activity, entry, written, 0));
      answers[index] = { written };
      activity = {
        ...activity,
        version: activity.version + 1,
        registeredCount: activity.registeredCount + 1,
      };
    } catch (failed) {
      answers[index] = { failed, version: activity.version };
      activity = undefined;
    }
  }
  return answers;
}

const registered = (
  entry: Pick<DrawEntry, "mode">,
  registration: RegistrationDetail,
): ClaimResult => ({
  result: "registered",
  passwordMatched: entry.mode === "password" ? true : null,
  registration,
});

/** A sign-up's answer, with its person's attempt interval as of then. */
export type EntryAnswer = {
  result: ClaimResult;
  cooldown: AttemptCooldown | undefined;
};

/**
 * The answers of sign-ups written in one turn, read once for all of them,
 * after it and outside the line (as claimAnswers). By registration.
 */
export async function entryAnswers(
  env: ApiBindings,
  written: { entry: DrawEntry; registrationId: string }[],
) {
  const [details, cooldowns] = await Promise.all([
    registrationDetailsOf(
      env,
      written.map((one) => one.registrationId),
    ),
    readAttemptCooldowns(
      env,
      written.map((one) => one.entry.userId),
    ),
  ]);
  const answers = new Map<string, EntryAnswer>();
  for (const { entry, registrationId } of written) {
    const detail = details.get(registrationId);
    if (detail)
      answers.set(registrationId, {
        result: registered(entry, detail),
        cooldown: cooldowns.get(entry.userId),
      });
  }
  return answers;
}

/** One written sign-up's answer, read for it alone. */
export async function entryAnswer(
  env: ApiBindings,
  entry: DrawEntry,
  registrationId: string,
) {
  return registered(
    entry,
    await getRegistrationDetail(env, registrationId, entry.userId),
  );
}

/**
 * A sign-up all in one, checked and written: for one that comes before its
 * 红包 opens, in the line whole (durable-objects.ts claimOne).
 */
export async function registerForDraw(
  env: ApiBindings,
  activityId: string,
  userId: string,
  input: ClaimActivityInput,
  executionPolicy?: ActivityExecutionPolicy,
  humanVerified = false,
  /** Sent from the 社区小程序 or with a 个人令牌 (activity_registrations.via). */
  via?: ClaimVia,
): Promise<ClaimResult> {
  let failure: EntryFailure | undefined;
  for (let tries = 0; tries < ENTRY_TRIES; tries += 1) {
    const admitted = await admitDrawEntry(env, activityId, userId, input, {
      executionPolicy,
      humanVerified,
      via,
      failure,
    });
    if ("answer" in admitted) return admitted.answer;
    const { entry } = admitted;
    const [made] = await writeDrawEntries(env, [entry]);
    if (typeof made === "object" && "written" in made)
      return entryAnswer(env, entry, made.written);
    failure = typeof made === "object" ? made : undefined;
  }
  throw entryBusy();
}
