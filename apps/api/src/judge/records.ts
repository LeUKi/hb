// A 代码判定红包's records, for its sender only (docs/programmable-hongbao-
// design.md §6, redesign/07 §6): the judgments the code failed, and the
// full records to replay with the kit. What each claim typed and both
// amounts are in the roster (claim-queries.ts).
import {
  type CodeFailureList,
  type JudgeNote,
  type LdcActivityInput,
  ldcTotalMinor,
  maxEachOf,
} from "@hb/contracts";
import type { Json, JudgeRecords } from "../../../../kit/judge";
import {
  LEDGER_PROTOCOL,
  revealsAtEnd,
} from "../../../../kit/runtime/index.mjs";
import { attemptAssociatedData } from "../activities/claim-service";
import { ActivityError } from "../activities/errors";
import { type ActivityRow, ownedActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { judgeUnitOf, stepText } from "../points/judge";
import { decryptString } from "../security/crypto";
import { declarationsFor, judgedParams } from "./params";
import { FAILURES_TO_PAUSE } from "./pause";
import { publicJudge } from "./public";
import { SEALED_DETAIL, sealedNow } from "./sealed";
import { fetchesOf, findJudgeRow, judgeData } from "./storage";
import { wakesOf } from "./wake";

export async function ownedCode(
  env: ApiBindings,
  activityId: string,
  authorId: string,
) {
  const activity = await ownedActivity(env, activityId, authorId);
  if (activity.participationMode !== "code")
    throw new ActivityError(
      404,
      "NOT_CODE_HONGBAO",
      "这个红包不是代码判定红包。",
    );
  return activity;
}

type JudgmentRow = {
  rowId: string;
  sequence: number;
  attempt: number;
  title: string;
  username: string;
  level: number | null;
  ok: number;
  asked: number | null;
  paid: number | null;
  note: JudgeNote | null;
  message: string | null;
  stateCiphertext: string | null;
  fetchesCiphertext: string | null;
  view: string | null;
  ends: number;
  /** Protocol 5: what it wrote besides the shared state and view. */
  ledgerCiphertext: string | null;
  /** Protocol 5: the 链接参数 it was sent with (submission.param). */
  link: string | null;
  /** Protocol 5: their 昵称 and picture as it was given them (0085). */
  givenName: string | null;
  givenAvatar: string | null;
  announce: string | null;
  at: number;
  externalId: string;
  displayName: string;
  avatarUrl: string | null;
  ciphertext: string;
  claimedAt: number | null;
};

const JUDGMENTS = `SELECT j.submission_row_id AS rowId, j.sequence, j.attempt, j.title, j.username, j.level,
    j.ok, j.asked_minor AS asked, j.paid_minor AS paid, j.note, j.message, j.state_ciphertext AS stateCiphertext,
    j.fetches_ciphertext AS fetchesCiphertext, j.view, j.ends, j.ledger_ciphertext AS ledgerCiphertext, j.link,
    j.display_name AS givenName, j.avatar_url AS givenAvatar, n.text AS announce,
    j.judged_at AS at, u.external_id AS externalId, u.display_name AS displayName, u.avatar_url AS avatarUrl,
    e.ciphertext, c.claimed_at AS claimedAt
  FROM code_judgments j JOIN users u ON u.id = j.user_id
  JOIN attempt_events e ON e.submission_row_id = j.submission_row_id
  JOIN redemption_submissions s ON s.id = j.submission_row_id
  LEFT JOIN claims c ON c.id = s.claim_id AND s.outcome = 'claimed'
  LEFT JOIN activity_announcements n ON n.submission_row_id = j.submission_row_id`;

const inputOf = (env: ApiBindings, activityId: string, row: JudgmentRow) =>
  decryptString(
    row.ciphertext,
    env,
    attemptAssociatedData(activityId, row.rowId),
  );

/** 出错记录: the latest fifty, and where the count to a pause stands. */
export async function listFailures(
  env: ApiBindings,
  activityId: string,
  authorId: string,
): Promise<CodeFailureList> {
  const activity = await ownedCode(env, activityId, authorId);
  const [failures, judge, closed] = await Promise.all([
    env.DB.prepare(`SELECT f.kind, f.detail, f.created_at AS at, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl
      FROM code_failures f JOIN users u ON u.id = f.user_id
      WHERE f.activity_id = ? ORDER BY f.created_at DESC, f.id DESC LIMIT 50`)
      .bind(activityId)
      .all<{
        kind: CodeFailureList["items"][number]["kind"];
        detail: string;
        at: number;
        username: string;
        displayName: string;
        avatarUrl: string | null;
      }>(),
    findJudgeRow(env, activityId),
    sealedNow(env, activity),
  ]);
  return {
    items: failures.results.map((row) => ({
      at: new Date(row.at).toISOString(),
      kind: row.kind,
      // 封票 (docs/judge-wake-design.md §5): it may quote what was typed.
      detail: closed ? SEALED_DETAIL : row.detail,
      user: {
        username: row.username,
        displayName: row.displayName,
        avatarUrl: row.avatarUrl,
      },
    })),
    failuresInRow: judge?.failuresInRow ?? 0,
    failuresToPause: FAILURES_TO_PAUSE,
    pausedAt:
      judge?.pausedAt == null ? null : new Date(judge.pausedAt).toISOString(),
  };
}

type Verdict = JudgeRecords["judgments"][number]["verdict"];

async function recordsOf(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<JudgeRecords> {
  const [judge, open, rows] = await Promise.all([
    findJudgeRow(env, activity.id),
    publicJudge(env, activity),
    env.DB.prepare(`${JUDGMENTS} WHERE j.activity_id = ? ORDER BY j.sequence`)
      .bind(activity.id)
      .all<JudgmentRow>(),
  ]);
  if (!judge?.seedCommitment || activity.openedAt === null)
    throw new ActivityError(404, "NOT_OPENED", "红包开放之后才有领取记录。");
  const config = JSON.parse(activity.config) as LdcActivityInput;
  const maxEach = maxEachOf(config.money);
  // Protocol 5's amounts as the code saw and wrote them: a 三方积分红包's in
  // its 最小单位 (points/judge.ts; docs/third-party-points-design.md §10).
  // The ledger keeps them in 分, multiplied by the step on the way in, so
  // dividing back is exact; LDC and 🐟 are step 1. Without it, npm run
  // replay read every such 红包 as 不一致 (sweep 2026-11-21).
  const ledgered = judge.protocol >= LEDGER_PROTOCOL;
  const unit = judgeUnitOf(activity);
  const inSteps = (minor: number) => (ledgered ? minor / unit.step : minor);
  const judgments = await Promise.all(
    rows.results.map(async (row) => {
      const state =
        row.stateCiphertext === null
          ? undefined
          : (JSON.parse(
              await decryptString(
                row.stateCiphertext,
                env,
                `${judgeData(activity.id, "state")}:${row.rowId}`,
              ),
            ) as Json);
      const fetches = await fetchesOf(
        env,
        activity.id,
        row.rowId,
        row.fetchesCiphertext,
      );
      // Protocol 5 (docs/multi-prize-design.md §3.2): as it was written —
      // add and settle, or { ok, amount } — with player and others.
      const ledger =
        row.ledgerCiphertext === null
          ? null
          : (JSON.parse(
              await decryptString(
                row.ledgerCiphertext,
                env,
                `${judgeData(activity.id, "ledger")}:${row.rowId}`,
              ),
            ) as {
              add: number;
              settle: boolean;
              shorthand: boolean;
              player: NonNullable<Verdict["player"]>;
              others: NonNullable<Verdict["others"]>;
            });
      if (ledger) {
        ledger.add = inSteps(ledger.add);
        ledger.others = ledger.others.map((other) =>
          other.add === undefined
            ? other
            : { ...other, add: inSteps(other.add) },
        );
      }
      const written: Verdict = ledger
        ? {
            ...(ledger.shorthand
              ? {
                  ok: ledger.settle,
                  ...(ledger.settle ? { amount: ledger.add } : {}),
                }
              : {
                  ...(ledger.add !== 0 ? { add: ledger.add } : {}),
                  ...(ledger.settle ? { settle: true as const } : {}),
                }),
            ...(Object.keys(ledger.player).length > 0
              ? { player: ledger.player }
              : {}),
            ...(ledger.others.length > 0 ? { others: ledger.others } : {}),
          }
        : {
            ok: row.ok === 1,
            ...(row.asked !== null ? { amount: row.asked } : {}),
          };
      return {
        at: row.at,
        input: await inputOf(env, activity.id, row),
        user: {
          id: Number(row.externalId),
          username: row.username,
          ...(row.givenName !== null
            ? { name: row.givenName, avatar: row.givenAvatar }
            : {}),
          level: row.level as 0 | 1 | 2 | 3 | 4 | null,
          attempts: row.attempt,
        },
        title: row.title,
        // 链接参数 (docs/liebian-design.md §1): replay gives it back.
        ...(row.link !== null ? { link: row.link } : {}),
        verdict: {
          ...written,
          ...(row.message ? { message: row.message } : {}),
          ...(state !== undefined ? { state } : {}),
          // 协议第四版 (docs/judge-page-design.md §2).
          ...(row.view !== null
            ? {
                view: JSON.parse(
                  row.view,
                ) as JudgeRecords["judgments"][number]["verdict"]["view"],
              }
            : {}),
          ...(row.announce !== null ? { announce: row.announce } : {}),
          ...(row.ends === 1 ? { end: true as const } : {}),
        },
        ...(row.paid !== null ? { paid: row.paid } : {}),
        ...(row.note ? { note: row.note } : {}),
        ...(row.claimedAt !== null ? { claimedAt: row.claimedAt } : {}),
        ...(fetches.length > 0 ? { fetches } : {}),
      };
    }),
  );
  // 协议第三版: what it was sent with, and the secret ones' seal (§3).
  const params = judge.protocol >= 3 ? await judgedParams(env, judge) : null;
  // 协议第四版: what setup() answered at opening.
  const setup =
    judge.setupCiphertext === null
      ? null
      : (JSON.parse(
          await decryptString(
            judge.setupCiphertext,
            env,
            judgeData(activity.id, "setup"),
          ),
        ) as NonNullable<JudgeRecords["setup"]>);
  // 加注 (docs/raise-design.md §10): a judgment at its time or after had it
  // in the pool (raise-service.ts and batch.ts keep their times in order).
  const raises =
    activity.raiseCount === 0
      ? []
      : (
          await env.DB.prepare(
            "SELECT created_at AS at, amount_minor AS amount FROM activity_raises WHERE activity_id = ? AND seq <= ? ORDER BY seq",
          )
            .bind(activity.id, activity.raiseCount)
            .all<{ at: number; amount: number }>()
        ).results;
  // 到点执行 (docs/judge-wake-design.md §3): a replay runs each after as
  // many judgments as it had before it.
  const wakes = ledgered ? await wakesOf(env, activity.id, inSteps) : [];
  return {
    // The protocol it opened with: what a replay runs (§4.7).
    protocol: judge.protocol,
    ...(params ? { params } : {}),
    ...(judge.paramsCommitment && open?.sealedParams
      ? {
          paramsSealed: {
            keys: (
              (await declarationsFor(env, activity.authorId, judge))?.params ??
              []
            )
              .filter(revealsAtEnd)
              .map((param) => param.key),
            commitment: judge.paramsCommitment,
            salt: open.sealedParams.salt ?? null,
          },
        }
      : {}),
    ...(judge.network !== null
      ? { network: JSON.parse(judge.network) as string[] }
      : {}),
    hongbao: {
      id: activity.id,
      // As it opened; what came in since is in raises.
      total: inSteps(ldcTotalMinor(config)),
      // Shares before protocol 5 only.
      ...(!ledgered
        ? { count: activity.totalCount, minEach: judge.minEachMinor }
        : {}),
      // From protocol 5 the code is told its unit (hongbaoForJudge): a
      // replay gives it the same, 🐟 and 三方积分 too.
      ...(ledgered
        ? {
            unit: unit.unit,
            step: stepText(unit.step),
            points: unit.points,
            // 每人上限 (docs/payout-cap-design.md §1): a replay holds
            // everyone's pending to it too.
            ...(maxEach === null ? {} : { maxEach: inSteps(maxEach) }),
          }
        : {}),
      openedAt: activity.openedAt,
      endsAt: activity.deadline ?? 0,
      fingerprint: judge.fingerprint,
      seedCommitment: judge.seedCommitment,
      seed: open?.seed ?? null,
    },
    ...(setup ? { setup } : {}),
    ...(raises.length > 0 ? { raises } : {}),
    ...(wakes.length > 0 ? { wakes } : {}),
    judgments,
  };
}

/**
 * 下载完整记录: every judgment as the code was given it; of a 封票红包 only
 * once it is over (docs/judge-wake-design.md §5), as nearly all of it says
 * what others submitted.
 */
export async function judgeRecords(
  env: ApiBindings,
  activityId: string,
  authorId: string,
) {
  const activity = await ownedCode(env, activityId, authorId);
  if (await sealedNow(env, activity))
    throw new ActivityError(
      409,
      "JUDGE_SEALED",
      "大家的提交在结束前保密，红包结束后才能下载判定记录。",
    );
  return recordsOf(env, activity);
}
