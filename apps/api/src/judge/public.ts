// A 代码判定红包's public side (docs/programmable-hongbao-design.md §6): the
// prompt, the code's fingerprint and the seed's 封存值 from opening; once it
// is over, the code and the seed, written out once and checked against
// both. A 判定器 made 一直公开 shows its code from opening on. Nobody's input and none of the code's state are ever here.
// From protocol 4 what everyone sees and 动态 too (announcements.ts).
import {
  formatSignedAmount,
  type JudgeAnnouncement,
  type JudgeDeclarations,
  type PublicJudge,
} from "@hb/contracts";
import {
  addressParams,
  keyParams,
  keyTarget,
  LEDGER_PROTOCOL,
  revealsAtEnd,
  seedCommitment,
} from "../../../../kit/runtime/index.mjs";
import { databaseNow } from "../activities/lifecycle";
import { activityStatus } from "../activities/service";
import type { ActivityRow } from "../activities/storage";
import { isAdministrator } from "../admin/authorization";
import type { ApiBindings } from "../env";
import { noticesAsked } from "../notices/judge";
import {
  ANNOUNCEMENTS_ON_PAGE,
  announcementTotal,
  latestAnnouncements,
  viewOf,
} from "./announcements";
import { endWaits } from "./ending";
import { dropKeysStatement } from "./keys";
import { ledgerPool } from "./ledger";
import { declarationsFor, revealedParams } from "./params";
import { pausedByWake } from "./pause";
import { noticeOf } from "./square";
import {
  codeOf,
  findJudgeRow,
  hooksOf,
  type JudgeRow,
  readSeed,
  textDigest,
} from "./storage";
import { nextHongbaoTimer } from "./timers";
import { waitingWake } from "./wake";

/** Over: ended, every share claimed, or its deadline passed. */
export function isOver(row: ActivityRow) {
  return (
    row.endedAt !== null ||
    row.claimedCount >= row.totalCount ||
    (row.deadline !== null && row.deadline <= Date.now())
  );
}

/**
 * Once it is over: the code, the seed and its secret params with their
 * salt (judge-square §3), each checked against what opening published,
 * written out once. Not while it waits for onHongbaoEnd: the backend that
 * asks would know what the code is about to draw (docs/judge-hooks-design.md §8).
 */
async function revealed(
  env: ApiBindings,
  row: ActivityRow,
  judge: JudgeRow,
  declarations: JudgeDeclarations | null,
) {
  if (judge.code !== null && judge.seed !== null)
    return {
      code: judge.code,
      seed: judge.seed,
      ...(judge.paramsSecret !== null && judge.paramsSalt !== null
        ? {
            secret: JSON.parse(judge.paramsSecret) as Record<string, unknown>,
            salt: judge.paramsSalt,
          }
        : {}),
    };
  if (
    row.openedAt === null ||
    !isOver(row) ||
    !judge.seedCommitment ||
    endWaits(row, judge) !== null
  )
    return null;
  const [code, seed, params] = await Promise.all([
    codeOf(env, judge),
    readSeed(env, judge),
    revealedParams(env, judge, declarations),
  ]);
  if (
    (await textDigest(code)) !== judge.fingerprint ||
    seedCommitment(row.id, seed) !== judge.seedCommitment
  )
    throw new Error(
      "代码判定红包's code or seed does not match what it published",
    );
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE activity_code SET code = ?, seed = ?, params_secret = ?, params_salt = ?,
      revealed_at = ${databaseNow}, updated_at = ${databaseNow}
      WHERE activity_id = ? AND revealed_at IS NULL`).bind(
        code,
        seed,
        params ? JSON.stringify(params.secret) : null,
        params?.salt ?? null,
        row.id,
      ),
      // 密钥 are never revealed: let go of them (docs/judge-key-design.md).
      dropKeysStatement(env, row.id),
    ]);
  } catch {
    // D1's clock a moment behind the deadline: shown on the next read.
    return null;
  }
  return { code, seed, ...(params ?? {}) };
}

/**
 * Its 判定器 (judge-square §10, §15.4): name, 说明, version and whose; whether
 * it is in the 广场 (its page open to anyone) and 站长精选 — and whether
 * its author made its code public all along (§2 代码公开).
 */
async function judgeOf(env: ApiBindings, judge: JudgeRow) {
  if (!judge.judgeId) return undefined;
  const row = await env.DB.prepare(
    `SELECT j.name, CASE WHEN j.taken_down_at IS NULL THEN j.description ELSE '' END AS description, j.code_public AS codePublic, u.username, u.display_name AS displayName,
        u.provider, u.external_id AS externalId, bu.username AS basedOn,
        j.outdated_at AS outdatedAt, j.notice, j.notice_at AS noticeAt,
        (j.listed_at IS NOT NULL AND j.taken_down_at IS NULL) AS listed,
        EXISTS(SELECT 1 FROM judge_features f WHERE f.judge_id = j.id) AS featured
      FROM judges j JOIN users u ON u.id = j.author_id
        LEFT JOIN judges b ON b.id = j.based_on_judge_id LEFT JOIN users bu ON bu.id = b.author_id
      WHERE j.id = ?`,
  )
    .bind(judge.judgeId)
    .first<{
      name: string;
      description: string;
      codePublic: "ended" | "always";
      username: string;
      displayName: string;
      provider: string;
      externalId: string;
      basedOn: string | null;
      outdatedAt: number | null;
      notice: string | null;
      noticeAt: number | null;
      listed: number;
      featured: number;
    }>();
  return row
    ? {
        shown: {
          id: judge.judgeId,
          name: row.name,
          ...(row.description ? { description: row.description } : {}),
          version: judge.judgeVersion,
          author: { username: row.username, displayName: row.displayName },
          listed: row.listed === 1,
          featured: row.featured === 1,
          bySiteOwner: isAdministrator(env, row.provider, row.externalId),
          basedOn: row.basedOn,
          ...noticeOf(row),
        },
        always: row.codePublic === "always",
      }
    : undefined;
}

/**
 * 已判定 N 次 (05 §4): every verdict, paid or not; failures never count.
 * Sequences run 0…N-1 (the insert guard, no updates, no deletes), so the
 * last one says it in one index seek, not a count of them all.
 */
export async function judgedCount(env: ApiBindings, activityId: string) {
  const row = await env.DB.prepare(
    "SELECT COALESCE(MAX(sequence) + 1, 0) AS count FROM code_judgments WHERE activity_id = ?",
  )
    .bind(activityId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

const paramsOf = (text: string | null) =>
  text === null ? null : (JSON.parse(text) as Record<string, unknown>);

/**
 * Its params everyone sees now: from opening those not sealed, and of a
 * sealed table or list the rows its code shows so far (`partial`,
 * docs/judge-wake-design.md §7.1), kept in the clear beside them; once it
 * is over the sealed ones whole; never a 密钥 (they are in none).
 */
function shownParams(
  declarations: JudgeDeclarations | null,
  judge: JudgeRow,
  out: { secret?: Record<string, unknown> } | null,
): NonNullable<PublicJudge["params"]> {
  const shown = paramsOf(judge.paramsPublic);
  if (!shown) return [];
  const rows = out?.secret ? null : paramsOf(judge.paramsShown);
  return (declarations?.params ?? []).flatMap((param) => {
    const { key } = param;
    const from = revealsAtEnd(param) ? out?.secret : shown;
    if (from && Object.hasOwn(from, key)) return [{ param, value: from[key] }];
    if (!rows || !Object.hasOwn(rows, key)) return [];
    // Its `default` may have the rows still to come: with the rest.
    const declared = { ...param };
    if ("default" in declared) delete declared.default;
    return [{ param: declared, value: rows[key], partial: true as const }];
  });
}

/**
 * A 代码判定红包 as a page's or a service's own server reads it (docs/
 * judge-address-design.md §13.2): its 判定器 and version, the code's
 * fingerprint, whether claims wait, and its params everyone sees now.
 */
export async function backendJudge(env: ApiBindings, row: ActivityRow) {
  const judge = await findJudgeRow(env, row.id);
  if (!judge) return null;
  const declarations =
    judge.paramsPublic !== null
      ? await declarationsFor(env, row.authorId, judge)
      : null;
  const out = await revealed(env, row, judge, declarations);
  return {
    judge: judge.judgeId
      ? { id: judge.judgeId, version: judge.judgeVersion ?? 0 }
      : null,
    fingerprint: judge.fingerprint,
    paused: judge.pausedAt !== null && activityStatus(row) === "active",
    params: Object.fromEntries(
      shownParams(declarations, judge, out).map(({ param, value }) => [
        param.key,
        value,
      ]),
    ),
  };
}

/**
 * When it next runs by itself, for everyone: with hooks its own time only,
 * never anybody's (docs/judge-hooks-design.md §5).
 */
async function nextRunOf(env: ApiBindings, row: ActivityRow, judge: JudgeRow) {
  if (
    activityStatus(row) !== "active" ||
    judge.pausedAt !== null ||
    judge.stoppedAt !== null
  )
    return null;
  return judge.hooks === null
    ? ((await waitingWake(env, row.id))?.dueAt ?? null)
    : nextHongbaoTimer(env, row.id);
}

export async function publicJudge(
  env: ApiBindings,
  row: ActivityRow,
): Promise<PublicJudge | undefined> {
  if (row.participationMode !== "code") return undefined;
  const judge = await findJudgeRow(env, row.id);
  if (!judge) return undefined;
  // Its params' names and kinds, once it has opened with some.
  const declarations =
    judge.paramsPublic !== null
      ? await declarationsFor(env, row.authorId, judge)
      : null;
  // Protocol 4: 动态's count and latest lines (announcements.ts).
  const lines = judge.protocol >= 4 && row.openedAt !== null;
  const [out, judged, by, total, latest, notices] = await Promise.all([
    revealed(env, row, judge, declarations),
    judgedCount(env, row.id),
    judgeOf(env, judge),
    lines ? announcementTotal(env, row.id) : 0,
    lines
      ? latestAnnouncements(env, row.id, ANNOUNCEMENTS_ON_PAGE)
      : ([] as JudgeAnnouncement[]),
    activityStatus(row) === "active" ? noticesAsked(env, judge) : 0,
  ]);
  const view = row.openedAt !== null ? viewOf(judge) : undefined;
  // 一直公开 (§2): the code from opening on; the seed still waits.
  const code =
    out?.code ??
    (by?.always && row.openedAt !== null
      ? await codeOf(env, judge)
      : undefined);
  const shown = paramsOf(judge.paramsPublic);
  const secrets = (declarations?.params ?? []).filter(revealsAtEnd);
  // 密钥 (docs/judge-key-design.md §4): that there are, never what; one to
  // an 地址参数 goes to the address filled in (judge-address §4).
  const keys = keyParams(declarations?.params ?? []).map((item) => ({
    label: item.label,
    to: keyTarget(item, shown),
  }));
  // 联网 (§9.5): public from opening, as the code it belongs to is; those
  // its sender filled in marked (docs/judge-address-design.md §7).
  const network =
    judge.network !== null ? (JSON.parse(judge.network) as string[]) : null;
  const hooks = hooksOf(judge);
  const backend = hooks?.backend ?? null;
  const filled = addressParams(declarations?.params ?? [])
    .map((item) => shown?.[item.key])
    .filter(
      (value): value is string =>
        typeof value === "string" && (network?.includes(value) ?? false),
    );
  // The site that pushes to it (docs/judge-hooks-design.md §3), said as
  // those are; from an 地址参数, it is its sender's too.
  if (backend !== null && typeof declarations?.hooks?.backend === "object")
    filled.push(backend);
  // Protocol 5: what the pool has left, and whether it is settling; and
  // when its wake() runs next (docs/judge-wake-design.md §2).
  const [left, nextRun] =
    judge.protocol >= LEDGER_PROTOCOL
      ? await Promise.all([ledgerPool(env, row.id), nextRunOf(env, row, judge)])
      : [null, null];
  const ledger =
    left === null
      ? null
      : {
          unclaimed: left,
          settling: row.endedAt !== null && judge.settledAt === null,
        };
  const params = shownParams(declarations, judge, out);
  return {
    protocol: judge.protocol,
    prompt: judge.prompt,
    fingerprint: judge.fingerprint,
    ...(network ? { network } : {}),
    ...(backend !== null ? { backend } : {}),
    ...(filled.length > 0 ? { networkFilled: filled } : {}),
    seedCommitment: judge.seedCommitment,
    judged,
    ...(ledger ? { unclaimed: formatSignedAmount(ledger.unclaimed) } : {}),
    ...(ledger?.settling ? { settling: true as const } : {}),
    ...(judge.pausedAt !== null && activityStatus(row) === "active"
      ? {
          paused: true as const,
          ...(pausedByWake(judge) ? { pausedByWake: true as const } : {}),
        }
      : {}),
    ...(judge.stoppedAt !== null ? { stopped: true as const } : {}),
    // 封票 (docs/judge-wake-design.md §5): said to everyone, over or not.
    ...(judge.sealed ? { sealed: true as const } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(out ? { seed: out.seed } : {}),
    ...(by ? { judge: by.shown } : {}),
    ...(params.length > 0 ? { params } : {}),
    ...(keys.length > 0 ? { keys } : {}),
    ...(judge.paramsCommitment
      ? {
          sealedParams: {
            count: secrets.length,
            commitment: judge.paramsCommitment,
            ...(out?.salt ? { salt: out.salt } : {}),
          },
        }
      : {}),
    ...(view ? { view } : {}),
    ...(total > 0 ? { announcements: { total, latest } } : {}),
    // A 到点执行 that ended it writes the same reason (wake.ts).
    ...(row.endReason === "judge" ? { endedByCode: true as const } : {}),
    ...(notices > 0 ? { notices } : {}),
    ...(nextRun !== null ? { wakeAt: new Date(nextRun).toISOString() } : {}),
    ...(hooks ? { hooks: true as const } : {}),
    ...(hooks?.names.includes("onUserJoin")
      ? {
          joins: true as const,
          ...(hooks.names.includes("onUserSubmit")
            ? {}
            : { joinOnly: true as const }),
        }
      : {}),
    ...(hooks?.pageOnly ? { pageOnly: true as const } : {}),
  };
}
