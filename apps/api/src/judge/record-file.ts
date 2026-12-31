// 下载完整记录 (docs/programmable-hongbao-design.md §6): every judgment of a
// 代码判定红包 as its code was given it, for its sender to replay with the
// kit. A long one is more than a query answers or a Worker holds: it is read
// a page at a time and sent as it is read. One written with hooks has a file
// of its own (docs/judge-hooks-design.md §6): its runs, all in one list.
import {
  type JudgeNote,
  type LdcActivityInput,
  ldcTotalMinor,
  maxEachOf,
} from "@hb/contracts";
import type {
  HookName,
  HookPlayer,
  HookRecords,
  Json,
  JudgeRecords,
  RecordedAnswer,
  RecordedRun,
  SubmitInput,
  View,
} from "../../../../kit/judge";
import {
  HOOK_RECORDS,
  LEDGER_PROTOCOL,
  revealsAtEnd,
} from "../../../../kit/runtime/index.mjs";
import { attemptAssociatedData } from "../activities/claim-service";
import { ActivityError } from "../activities/errors";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { judgeUnitOf, stepText } from "../points/judge";
import { decryptString } from "../security/crypto";
import type { StoredWrite } from "./hook-room";
import { givenData } from "./hook-run";
import { declarationsFor, judgedParams } from "./params";
import { publicJudge } from "./public";
import { ownedCode } from "./records";
import { wakeData, wakeFetches } from "./run-outcome";
import { sealedNow } from "./sealed";
import { fetchesOf, findJudgeRow, hooksOf, judgeData } from "./storage";
import { RECORD_PAGE, wakesOf } from "./wake";

/** 分 in the unit the code counts in. */
type InSteps = (minor: number) => number;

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
  /** Written with hooks: which of them it ran. */
  hook: HookName | null;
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
    j.fetches_ciphertext AS fetchesCiphertext, j.view, j.ends, j.ledger_ciphertext AS ledgerCiphertext, j.hook, j.link,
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

/** Something sealed, opened; undefined where there is none. */
const opened = async <T>(
  env: ApiBindings,
  sealed: string | null,
  data: string,
) =>
  sealed === null
    ? undefined
    : (JSON.parse(await decryptString(sealed, env, data)) as T);

const stateOfRow = (env: ApiBindings, activityId: string, row: JudgmentRow) =>
  opened<Json>(
    env,
    row.stateCiphertext,
    `${judgeData(activityId, "state")}:${row.rowId}`,
  );
const ledgerOfRow = <T>(
  env: ApiBindings,
  activityId: string,
  row: JudgmentRow,
) =>
  opened<T>(
    env,
    row.ledgerCiphertext,
    `${judgeData(activityId, "ledger")}:${row.rowId}`,
  );

/** Every judgment in order, each page read as it is asked for. */
async function* judgmentRows(env: ApiBindings, activityId: string) {
  let after = -1;
  for (;;) {
    const { results } = await env.DB.prepare(
      `${JUDGMENTS} WHERE j.activity_id = ? AND j.sequence > ? ORDER BY j.sequence LIMIT ?`,
    )
      .bind(activityId, after, RECORD_PAGE)
      .all<JudgmentRow>();
    yield results;
    const last = results.at(-1);
    if (!last || results.length < RECORD_PAGE) return;
    after = last.sequence;
  }
}

type Judgment = JudgeRecords["judgments"][number];
type Verdict = Judgment["verdict"];

/** A judgment of judge()'s, as it was written. */
async function judgmentOf(
  env: ApiBindings,
  activity: ActivityRow,
  row: JudgmentRow,
  inSteps: InSteps,
): Promise<Judgment> {
  const [state, fetches] = await Promise.all([
    stateOfRow(env, activity.id, row),
    fetchesOf(env, activity.id, row.rowId, row.fetchesCiphertext),
  ]);
  // Protocol 5 (docs/multi-prize-design.md §3.2): as it was written —
  // add and settle, or { ok, amount } — with player and others.
  const ledger = await ledgerOfRow<{
    add: number;
    settle: boolean;
    shorthand: boolean;
    player: NonNullable<Verdict["player"]>;
    others: NonNullable<Verdict["others"]>;
  }>(env, activity.id, row);
  if (ledger) {
    ledger.add = inSteps(ledger.add);
    ledger.others = ledger.others.map((other) =>
      other.add === undefined ? other : { ...other, add: inSteps(other.add) },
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
}

async function* judgmentsOf(
  env: ApiBindings,
  activity: ActivityRow,
  inSteps: InSteps,
) {
  for await (const rows of judgmentRows(env, activity.id))
    yield* await Promise.all(
      rows.map((row) => judgmentOf(env, activity, row, inSteps)),
    );
}

/** What one person's item of an answer was, from what is kept of it. */
const playerAnswer = (
  id: number,
  write: StoredWrite,
  said: { message?: string | null | undefined; announce?: string | null },
  inSteps: InSteps,
): NonNullable<RecordedAnswer["players"]>[number] => ({
  id,
  ...(write.add !== 0 ? { add: inSteps(write.add) } : {}),
  ...(write.settle ? { settle: true } : {}),
  ...(write.same ? { sameState: true as const } : {}),
  ...(write.state !== undefined ? { state: write.state } : {}),
  ...(write.view !== undefined ? { view: write.view } : {}),
  ...(write.link !== undefined ? { param: write.link } : {}),
  ...(said.message ? { message: said.message } : {}),
  ...(write.notify ? { notify: true } : {}),
  ...(write.last ? { last: true } : {}),
  ...(write.timers ? { timers: write.timers } : {}),
  ...(write.reminders ? { reminders: write.reminders } : {}),
  ...(said.announce ? { announce: said.announce } : {}),
});

/** What a run wrote of the 红包 itself (hook-room.ts hongbaoRecord). */
type HongbaoWrite = Pick<RecordedAnswer, "timer" | "notices" | "reveal"> & {
  sameState?: true;
};
const hongbaoAnswer = (
  { timer, notices, reveal, sameState }: HongbaoWrite,
  row: { state: Json | undefined; view: string | null; ends: number },
): RecordedAnswer => ({
  ...(sameState ? { sameState } : {}),
  ...(row.state !== undefined ? { state: row.state } : {}),
  ...(row.view !== null ? { view: JSON.parse(row.view) as View | null } : {}),
  ...(timer !== undefined ? { timer } : {}),
  ...(notices !== undefined ? { notices } : {}),
  ...(reveal !== undefined ? { reveal } : {}),
  ...(row.ends === 1 ? { end: true } : {}),
});

/** A submission's run, what a backend submitted for someone among them. */
async function submittedRun(
  env: ApiBindings,
  activityId: string,
  row: JudgmentRow,
  inSteps: InSteps,
): Promise<{ sequence: number; run: RecordedRun }> {
  type Kept = StoredWrite &
    HongbaoWrite & {
      source: SubmitInput["source"];
      event?: string;
      player: Pick<StoredWrite, "state" | "view" | "link">;
      others: (StoredWrite & { id: number })[];
    };
  const [state, ledger, input, fetches] = await Promise.all([
    stateOfRow(env, activityId, row),
    ledgerOfRow<Kept>(env, activityId, row),
    inputOf(env, activityId, row),
    fetchesOf(env, activityId, row.rowId, row.fetchesCiphertext),
  ]);
  if (!ledger || !row.hook)
    throw new Error("A judgment of a hook has no ledger");
  const id = Number(row.externalId);
  const self = playerAnswer(id, { ...ledger, ...ledger.player }, row, inSteps);
  const players = [
    ...(Object.keys(self).length > 1 ? [self] : []),
    ...ledger.others.map((other) =>
      playerAnswer(other.id, other, { message: other.message }, inSteps),
    ),
  ];
  return {
    sequence: row.sequence,
    run: {
      hook: row.hook,
      at: row.at,
      title: row.title,
      user: {
        id,
        username: row.username,
        name: row.givenName ?? row.username,
        avatar: row.givenAvatar,
        level: row.level as HookPlayer["level"],
        attempts: row.attempt,
      },
      ...(input === "" ? {} : { input }),
      ...(row.link !== null ? { param: row.link } : {}),
      source: ledger.source,
      ...(ledger.event ? { eventId: ledger.event } : {}),
      answer: {
        ...(players.length > 0 ? { players } : {}),
        ...hongbaoAnswer(ledger, { ...row, state }),
      },
      ...(fetches.length > 0 ? { fetches } : {}),
    },
  };
}

/** A run nobody submitted for, and how many judgments there were before it. */
type AloneRun = { before: number; run: RecordedRun };
async function* aloneRuns(
  env: ApiBindings,
  activityId: string,
  inSteps: InSteps,
): AsyncGenerator<AloneRun> {
  let after = 0;
  for (;;) {
    const { results } = await env.DB.prepare(`SELECT n, hook, due_at AS dueAt,
        ran_at AS at, judged_before AS before, title, state_ciphertext AS stateCiphertext, view, ends,
        fetches_ciphertext AS fetchesCiphertext, ledger_ciphertext AS ledgerCiphertext, given_ciphertext AS givenCiphertext
      FROM judge_wakes WHERE activity_id = ? AND ran_at IS NOT NULL AND n > ? ORDER BY n LIMIT ?`)
      .bind(activityId, after, RECORD_PAGE)
      .all<{
        n: number;
        hook: HookName;
        dueAt: number;
        at: number;
        before: number;
        title: string;
        stateCiphertext: string | null;
        view: string | null;
        ends: number;
        fetchesCiphertext: string | null;
        ledgerCiphertext: string;
        givenCiphertext: string | null;
      }>();
    const last = results.at(-1);
    if (!last) return;
    // What it told each, and its lines in 动态: beside what it wrote, which
    // has them no second time.
    const [told, announced] = await Promise.all([
      env.DB.prepare(`SELECT n, position, message FROM judge_wake_moves
        WHERE activity_id = ? AND n > ? AND n <= ? AND message IS NOT NULL`)
        .bind(activityId, after, last.n)
        .all<{ n: number; position: number; message: string }>(),
      env.DB.prepare(`SELECT a.run_n AS n, u.external_id AS externalId, a.text FROM activity_announcements a
        JOIN users u ON u.id = a.user_id WHERE a.activity_id = ? AND a.run_n > ? AND a.run_n <= ?`)
        .bind(activityId, after, last.n)
        .all<{ n: number; externalId: string; text: string }>(),
    ]);
    const messages = new Map(
      told.results.map((one) => [`${one.n}:${one.position}`, one.message]),
    );
    const lines = new Map(
      announced.results.map((one) => [`${one.n}:${one.externalId}`, one.text]),
    );
    yield* await Promise.all(
      results.map(async ({ n, hook, before, ...row }) => {
        const [state, ledger, given, fetches] = await Promise.all([
          opened<Json>(env, row.stateCiphertext, wakeData(activityId, n)),
          opened<
            HongbaoWrite &
              Pick<RecordedRun, "due"> & {
                players: (StoredWrite & { id: number })[];
              }
          >(
            env,
            row.ledgerCiphertext,
            `${judgeData(activityId, "ledger")}:${wakeFetches(n)}`,
          ),
          opened<
            Pick<
              RecordedRun,
              "raises" | "event" | "reason" | "events" | "canRetry"
            >
          >(env, row.givenCiphertext, givenData(activityId, n)),
          fetchesOf(env, activityId, wakeFetches(n), row.fetchesCiphertext),
        ]);
        if (!ledger) throw new Error("A run of a hook has no ledger");
        const players = ledger.players.map((write, position) =>
          playerAnswer(
            write.id,
            write,
            {
              message: messages.get(`${n}:${position}`),
              announce: lines.get(`${n}:${write.id}`) ?? null,
            },
            inSteps,
          ),
        );
        return {
          before,
          run: {
            hook,
            at: row.at,
            title: row.title,
            n,
            dueAt: row.dueAt,
            ...(ledger.due ? { due: ledger.due } : {}),
            ...given,
            answer: {
              ...(players.length > 0 ? { players } : {}),
              ...hongbaoAnswer(ledger, { ...row, state }),
            },
            ...(fetches.length > 0 ? { fetches } : {}),
          },
        };
      }),
    );
    if (results.length < RECORD_PAGE) return;
    after = last.n;
  }
}

/** Every run there was, in the order they ran, the opening's first. */
async function* hookRuns(
  env: ApiBindings,
  activityId: string,
  opening: string | null,
  inSteps: InSteps,
): AsyncGenerator<RecordedRun> {
  // onHongbaoOpen's, as hook-open.ts keeps it.
  const setup = await opened<
    Pick<RecordedRun, "hook" | "at" | "title"> & RecordedAnswer
  >(env, opening, judgeData(activityId, "setup"));
  if (setup) {
    const { hook, at, title, ...answer } = setup;
    yield { hook, at, title, answer };
  }
  const alone = aloneRuns(env, activityId, inSteps);
  let next = await alone.next();
  for await (const rows of judgmentRows(env, activityId))
    for (const { sequence, run } of await Promise.all(
      rows.map((row) => submittedRun(env, activityId, row, inSteps)),
    )) {
      while (!next.done && next.value.before <= sequence) {
        yield next.value.run;
        next = await alone.next();
      }
      yield run;
    }
  while (!next.done) {
    yield next.value.run;
    next = await alone.next();
  }
}

/** What a file is made of: what it says once, then each of its lists. */
type RecordFile = {
  facts: object;
  /** One with nothing in it is left out, but for `always`. */
  lists: { name: string; items: AsyncIterable<unknown>; always?: true }[];
};

async function fileOf(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<RecordFile> {
  const [judge, open] = await Promise.all([
    findJudgeRow(env, activity.id),
    publicJudge(env, activity),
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
  // 协议第三版: what it was sent with, and the secret ones' seal (§3).
  const params = judge.protocol >= 3 ? await judgedParams(env, judge) : null;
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
        ).results.map(({ at, amount }) => ({ at, amount: inSteps(amount) }));
  const facts: Omit<JudgeRecords, "protocol" | "network" | "judgments"> = {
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
    ...(raises.length > 0 ? { raises } : {}),
  };
  const hooks = hooksOf(judge);
  if (hooks) {
    const told: Omit<HookRecords, "runs" | "judgments"> = {
      protocol: HOOK_RECORDS,
      hooks: hooks.names,
      ...(hooks.network ? { network: hooks.network } : {}),
      ...facts,
    };
    return {
      facts: { ...told, judgments: [] },
      lists: [
        {
          name: "runs",
          items: hookRuns(env, activity.id, judge.setupCiphertext, inSteps),
          always: true,
        },
      ],
    };
  }
  // 协议第四版: what setup() answered at opening.
  const setup = await opened<NonNullable<JudgeRecords["setup"]>>(
    env,
    judge.setupCiphertext,
    judgeData(activity.id, "setup"),
  );
  return {
    facts: {
      // The protocol it opened with: what a replay runs (§4.7).
      protocol: judge.protocol,
      ...(judge.network !== null
        ? { network: JSON.parse(judge.network) as string[] }
        : {}),
      ...facts,
      ...(setup ? { setup } : {}),
    },
    lists: [
      // 到点执行 (docs/judge-wake-design.md §3): a replay runs each after as
      // many judgments as it had before it.
      ...(ledgered
        ? [{ name: "wakes", items: wakesOf(env, activity.id, inSteps) }]
        : []),
      {
        name: "judgments",
        items: judgmentsOf(env, activity, inSteps),
        always: true,
      },
    ],
  };
}

/** The file's text, bit by bit. */
async function* textOf({ facts, lists }: RecordFile) {
  yield JSON.stringify(facts).slice(0, -1);
  for (const { name, items, always } of lists) {
    let some = false;
    for await (const item of items) {
      yield `${some ? "," : `,"${name}":[`}${JSON.stringify(item)}`;
      some = true;
    }
    if (some) yield "]";
    else if (always) yield `,"${name}":[]`;
  }
  yield "}";
}

/**
 * 下载完整记录: every judgment as the code was given it; of a 封票红包 only
 * once it is over (docs/judge-wake-design.md §5), as nearly all of it says
 * what others submitted. What may refuse it is asked before any is sent.
 */
export async function recordFile(
  env: ApiBindings,
  activityId: string,
  authorId: string,
): Promise<ReadableStream<Uint8Array>> {
  const activity = await ownedCode(env, activityId, authorId);
  if (await sealedNow(env, activity))
    throw new ActivityError(
      409,
      "JUDGE_SEALED",
      "大家的提交在结束前保密，红包结束后才能下载判定记录。",
    );
  const text = textOf(await fileOf(env, activity));
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await text.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await text.return();
    },
  });
}
