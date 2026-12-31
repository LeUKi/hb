// Opening a 代码判定红包 (docs/programmable-hongbao-design.md §1, §5): the
// switch is on, its sender's openings today (more for 🐟额 PLUS) are not
// used up and this very code, deployed, passed these very tests. The SQL
// below holds the same inside the opening write.

import {
  type JudgeDeclarations,
  type JudgeParams,
  type LdcActivityInput,
  type LdcOpeningBlockedReason,
  ldcTotalMinor,
  normalizePageUrl,
} from "@hb/contracts";
import {
  defaultCount,
  LEDGER_PROTOCOL,
  readSetup,
  revealRows,
  setupSeed,
  VIEW_PROTOCOL,
  wakeTime,
} from "../../../../kit/runtime/index.mjs";
import { attachedPagesOn, checkFormPage } from "../activities/attached-page";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import { limitOutboundCheck } from "../activities/outbound-checks";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { hongbaoForJudge, judgeUnitOf } from "../points/judge";
import { startOfBeijingDay } from "../runtime/day";
import { encryptString } from "../security/crypto";
import { anyStopped, sitesOf } from "./backend-stops";
import {
  codeHongbaoAccess,
  openingProtocol,
  passedBefore,
  testsChanged,
} from "./check";
import { openingHook, setupFailedError } from "./hook-open";
import { keyNamesOf, missingKeys } from "./keys";
import { declarationsFor, openingParams } from "./params";
import { askedTwice, mayPass, setupInJudge } from "./sandbox";
import { leaksSealed } from "./sealed";
import { mayOpenHooks } from "./settings";
import { judgeAuthorOf } from "./square";
import {
  findJudgeRow,
  type JudgeRow,
  judgeData,
  type OpenedHooks,
  openingExports,
  readCode,
} from "./storage";
import { usageStatement } from "./usage";
import { wakeStatement } from "./wake";

/**
 * Whose run a 红包's code opens with — its own sender's, or for another's
 * 判定器 its author's (judge-square §15.3) — and the protocol it opens on
 * (check.ts openingProtocol); null when no run of it passed.
 */
export async function codeOpeningRun(
  env: ApiBindings,
  authorId: string,
  judge: JudgeRow,
) {
  const runBy = (await judgeAuthorOf(env, judge.judgeId)) ?? authorId;
  return {
    runBy,
    protocol: await openingProtocol(
      env,
      runBy,
      judge.fingerprint,
      judge.testsDigest,
    ),
  };
}

/**
 * A 封票 one's 附带网页 is its 判定器's own (docs/judge-wake-design.md §5):
 * whatever is typed goes through that page, so its sender does not pick
 * it. None while the 站长 has pages off, as none can be saved then.
 */
async function carriesSealedPage(
  env: ApiBindings,
  row: ActivityRow,
  declarations: JudgeDeclarations | null,
) {
  const page = declarations?.meta?.page;
  const carried =
    (JSON.parse(row.config) as { pageUrl?: string }).pageUrl ?? "";
  // Saved as normalizePageUrl writes it, so it is compared as that.
  const own = typeof page === "string" ? (normalizePageUrl(page) ?? "") : "";
  return carried === own || (carried === "" && !(await attachedPagesOn(env)));
}

async function openedToday(env: ApiBindings, authorId: string) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM activities WHERE author_id = ? AND participation_mode = 'code' AND opened_at >= ?",
  )
    .bind(authorId, startOfBeijingDay())
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/**
 * A 判定器 with a page of its own to fill the params on (docs/judge-wake-
 * design.md §7.2) opens no 红包, and times none, while that page does not
 * answer or may not be shown here. Asked only then: a read and a save never
 * call out. A refused opening can be sent again at once, so
 * its author has only so many a minute. With the 站长's switch for pages off
 * the site shows none and asks none.
 */
export async function requireFormPage(
  env: ApiBindings,
  authorId: string,
  declarations: JudgeDeclarations | null,
) {
  const page = declarations?.form?.page;
  if (!page || !(await attachedPagesOn(env))) return;
  await limitOutboundCheck(env, "form", authorId);
  const { problem } = await checkFormPage(env, page);
  if (problem)
    throw new ActivityError(
      409,
      "JUDGE_FORM_PAGE",
      `${problem}，先不能开放，草稿已保存。`,
    );
}

export async function codeOpeningBlocked(
  env: ApiBindings,
  row: ActivityRow,
): Promise<LdcOpeningBlockedReason | undefined> {
  const access = await codeHongbaoAccess(env, row.authorId);
  if (!access.enabled) return "CODE_HONGBAO_PAUSED";
  const judge = await findJudgeRow(env, row.id);
  if (!judge) return "JUDGE_CHECK_REQUIRED";
  // Another's 判定器 (judge-square §15.3): not once the 站长 took it
  // down; it opens with its author's run.
  if (
    judge.judgeId &&
    (await env.DB.prepare(
      "SELECT 1 FROM judges WHERE id = ? AND taken_down_at IS NOT NULL",
    )
      .bind(judge.judgeId)
      .first())
  )
    return "JUDGE_TAKEN_DOWN";
  // 撤回 (judge-square §17): a withdrawn version opens nothing.
  if (
    await env.DB.prepare(
      `SELECT 1 FROM activity_code c JOIN judge_versions v ON v.judge_id = c.judge_id AND v.n = c.judge_version
        WHERE c.activity_id = ? AND v.withdrawn_at IS NOT NULL`,
    )
      .bind(row.id)
      .first()
  )
    return "JUDGE_VERSION_WITHDRAWN";
  // 密钥 its version needs, not filled yet (docs/judge-key-design.md §3).
  const declarations = await declarationsFor(env, row.authorId, judge);
  if (missingKeys(declarations, await keyNamesOf(env, row.id)).length > 0)
    return "JUDGE_KEY_MISSING";
  const { runBy, protocol } = await codeOpeningRun(env, row.authorId, judge);
  const { fingerprint, testsDigest } = judge;
  if (protocol === null) {
    // A 旧判定器 (docs/multi-prize-design.md §3.6): passed, but only on a
    // protocol new 红包 no longer open on.
    if (await passedBefore(env, runBy, fingerprint, testsDigest))
      return "JUDGE_OLD_PROTOCOL";
    return (await testsChanged(env, runBy, fingerprint, testsDigest))
      ? "JUDGE_RERUN_REQUIRED"
      : "JUDGE_CHECK_REQUIRED";
  }
  const run = await env.DB.prepare(
    `SELECT network IS NOT NULL OR json_extract(hooks, '$.backend') IS NOT NULL AS networked, hooks IS NOT NULL AS hooks
      FROM judge_checks WHERE user_id = ? AND protocol = ? AND fingerprint = ? AND tests_digest = ?
        AND passed = 1 ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(runBy, protocol, fingerprint, testsDigest)
    .first<{ networked: number; hooks: number }>();
  // 新写法 (docs/judge-hooks-design.md §9): as far as the 站长 lets it out.
  if (run?.hooks === 1 && !mayOpenHooks(access.settings, access.owner))
    return "JUDGE_HOOKS_CLOSED";
  // 联网 (§9.7): code that goes online, or whose backend may push to it,
  // opens only while it is on; a 封票 one never does (docs/judge-wake-
  // design.md §5).
  const sealed = declarations?.meta?.sealed === true;
  const networked = run?.networked === 1;
  if (networked && !access.settings.networkEnabled)
    return "CODE_NETWORK_PAUSED";
  if (declarations && sealed) {
    if (leaksSealed(declarations, networked)) return "JUDGE_SEALED_INVALID";
    if (!(await carriesSealedPage(env, row, declarations)))
      return "JUDGE_SEALED_PAGE";
  }
  // Its params as its version declares them (judge-square §3); check()
  // runs as it opens (service.ts), not on every read.
  const { read } = await openingParams(env, row.authorId, judge);
  if ("problems" in read) return "JUDGE_PARAMS_INVALID";
  // 停用后端 (docs/judge-hooks-design.md §3): none opens to listen to a site
  // that is stopped, or to ask it.
  if (networked) {
    const { network, hooks } = await openingExports(
      env,
      row.id,
      protocol,
      read.values,
    );
    if (
      await anyStopped(
        env,
        judge.judgeId,
        sitesOf(network, hooks?.backend ?? null),
      )
    )
      return "JUDGE_BACKEND_STOPPED";
  }
  if ((await openedToday(env, row.authorId)) >= access.openLimit)
    return "CODE_HONGBAO_DAILY_LIMIT";
  return undefined;
}

/** The 站长 (balance/transfers.ts transferAccess), of the 红包 opening. */
const OWNER_OPENS = `EXISTS(SELECT 1 FROM merchants p WHERE p.kind='platform' AND p.usage_status='current' AND p.author_id=activities.author_id)`;

/**
 * Inside the opening UPDATE's CASE: one `?`, the start of today (北京时间).
 * Other kinds of 红包 pass. 🐟额 PLUS and the 站长 (balance/transfers.ts
 * transferAccess; the author's being active the UPDATE holds) open
 * daily_open_limit_plus a day.
 */
export const CODE_OPENING_ALLOWED = `(participation_mode != 'code' OR (
  EXISTS(SELECT 1 FROM judge_settings WHERE id='global' AND enabled=1)
  AND (NOT EXISTS(SELECT 1 FROM activity_code c WHERE c.activity_id=activities.id
      AND (c.network IS NOT NULL OR json_extract(c.hooks,'$.backend') IS NOT NULL))
    OR EXISTS(SELECT 1 FROM judge_settings WHERE id='global' AND network_enabled=1))
  AND (NOT EXISTS(SELECT 1 FROM activity_code c WHERE c.activity_id=activities.id AND c.hooks IS NOT NULL)
    OR (SELECT hooks_level FROM judge_settings WHERE id='global')>=CASE WHEN ${OWNER_OPENS} THEN 1 ELSE 2 END)
  AND (SELECT COUNT(*) FROM activities o WHERE o.author_id=activities.author_id AND o.participation_mode='code'
    AND o.opened_at>=?) < (SELECT CASE WHEN EXISTS(SELECT 1 FROM balance_members b WHERE b.user_id=activities.author_id)
      OR ${OWNER_OPENS}
      THEN daily_open_limit_plus ELSE daily_open_limit END FROM judge_settings WHERE id='global')))`;

export const codeOpeningDay = () => startOfBeijingDay();

/**
 * setup(params, hongbao) as a 红包 on protocol 4 opens (docs/judge-page-
 * design.md §2): once, a sandbox use as check() is, at `now`, Math.random()
 * drawn from its seed, so a replay draws the same. What it answered goes
 * in after the opening's UPDATE, the seed sealed as `commitment`: the
 * first state, what everyone sees and, for the records, setup()'s answer
 * itself; the rows it shows already of what is 结束后公开 (docs/judge-wake-
 * design.md §7.1); for code that exports wake() (§1) also how many 微通知 a
 * newcomer sets aside and the first time it waits for.
 * Nothing for code without setup() or an earlier protocol. Code not
 * deployed into a 判定器 has no declarations: the sandbox is asked, and
 * says nothing (null) when there is no setup().
 */
export async function openingSetup(
  env: ApiBindings,
  activity: ActivityRow,
  judge: JudgeRow,
  input: {
    protocol: number;
    /** 新写法: onHongbaoOpen (hook-open.ts) in place of setup(). */
    hooks: OpenedHooks | null;
    declarations: JudgeDeclarations | null;
    params: JudgeParams;
    config: LdcActivityInput;
    secret: string;
    commitment: string;
    now: number;
    deadline: number;
  },
): Promise<D1PreparedStatement[]> {
  const { protocol, hooks, now, declarations } = input;
  if (hooks) return openingHook(env, activity, judge, { ...input, hooks });
  if (protocol < VIEW_PROTOCOL || (declarations && !declarations.setup))
    return [];
  const code = await readCode(env, activity.id);
  await usageStatement(env, {
    now,
    fingerprint: judge.fingerprint,
    fresh: 0,
    protocol,
    userId: activity.authorId,
    tries: 1,
  }).run();
  const outcome = await askedTwice(() =>
    setupInJudge(
      env,
      { code, fingerprint: judge.fingerprint, fresh: 0, protocol },
      {
        params: input.params,
        // Protocol 5 has no shares: the compatible n and 0.01 (§3.5).
        hongbao:
          protocol >= LEDGER_PROTOCOL
            ? // A 三方积分红包's in its 最小单位 (points/judge.ts).
              hongbaoForJudge(
                {
                  title: activity.title,
                  total: ldcTotalMinor(input.config),
                  count: defaultCount(ldcTotalMinor(input.config)),
                  minEach: 1,
                  openedAt: now,
                  endsAt: input.deadline,
                },
                judgeUnitOf(activity),
              )
            : {
                title: activity.title,
                total: ldcTotalMinor(input.config),
                count: activity.totalCount,
                minEach: judge.minEachMinor,
              },
        now,
        seed: setupSeed(activity.id, input.secret),
      },
    ),
  );
  if ("failure" in outcome)
    throw setupFailedError(
      outcome.detail,
      mayPass(outcome) ? "JUDGE_UNAVAILABLE" : undefined,
    );
  if (outcome.answer === null && !declarations) return [];
  const read = readSetup(outcome.answer, protocol);
  if ("error" in read) throw setupFailedError(read.error.detail);
  const revealed = revealRows(
    declarations?.params ?? [],
    input.params,
    null,
    read.reveal,
  );
  if ("error" in revealed) throw setupFailedError(`setup 的 ${revealed.error}`);
  const view = read.view.keep ? undefined : read.view.value;
  // Counted only for a version whose 部署 found its wake() (§1).
  const wakes = protocol >= LEDGER_PROTOCOL && declarations?.wake === true;
  const first = wakes
    ? wakeTime(read.wakeAt, { now, endsAt: input.deadline, n: 1 })
    : null;
  const notices = wakes ? read.notices : null;
  const record = {
    at: now,
    title: activity.title,
    ...(read.state.keep ? {} : { state: read.state.value }),
    ...(read.view.keep ? {} : { view: read.view.value }),
    // As written, for a replay to compare: when it runs and how many are
    // asked for are the row's, wakeTime's work.
    ...(wakes && read.wakeAt !== null ? { wakeAt: read.wakeAt } : {}),
    ...(notices === null ? {} : { notices }),
    ...(read.reveal === null ? {} : { reveal: read.reveal }),
  };
  const opened =
    env.DB.prepare(`UPDATE activity_code SET state_ciphertext = ?1, view_summary = ?2, view_data = ?3,
      view_at = ?4, setup_ciphertext = ?5, notices = COALESCE(?8, notices), params_shown = ?9, updated_at = ${databaseNow}
    WHERE activity_id = ?6 AND seed_commitment = ?7`).bind(
      read.state.keep
        ? null
        : await encryptString(
            JSON.stringify(read.state.value),
            env,
            judgeData(activity.id, "state"),
          ),
      view?.summary ?? null,
      view?.data === undefined ? null : JSON.stringify(view.data),
      view === undefined ? null : now,
      await encryptString(
        JSON.stringify(record),
        env,
        judgeData(activity.id, "setup"),
      ),
      activity.id,
      input.commitment,
      // With no time to come, none is ever sent: nobody is asked for any.
      first ? notices : null,
      revealed.shown === null ? null : JSON.stringify(revealed.shown),
    );
  return first === null
    ? [opened]
    : [opened, wakeStatement(env, activity.id, { n: 1, dueAt: first, now })];
}
