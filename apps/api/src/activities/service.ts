import {
  ACTIVITY_LIMITS,
  type ActivityEndReason,
  type ActivityHistoryFilters,
  type ActivityInput,
  type ActivityList,
  type ActivityRewardSummary,
  type ActivityStatus,
  type ActivitySummary,
  ARCHIVE_DELAY_MS,
  activityInputSchema,
  amountToMinor,
  attachedPageOf,
  boundedMeanLimits,
  type CreateActivityInput,
  DEFAULT_DURATION_MS,
  formatAmount,
  formatSignedAmount,
  fundingOf,
  keepMaxEach,
  type LdcActivityInput,
  type LdcOpeningBlockedReason,
  ldcAmounts,
  ldcRewardCount,
  ldcTotalMinor,
  type ManagedActivity,
  newActivityInputSchema,
  normalizePageUrl,
  normalizeTopicLink,
  type PublicActivity,
  type PublicJudge,
  type PublicQuantity,
  readClaimScope,
  sameBlocked,
  sameLdcMoney,
  shareCapMessage,
  shareCapOf,
  shareCapProblem,
  storedActivitySchema,
  type UpdateActivityInput,
  withShareCap,
} from "@hb/contracts";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { seedCommitment } from "../../../../kit/runtime/index.mjs";
import {
  balanceOpeningBlocked,
  balancePaymentMode,
  insufficientMessage,
  lockStatements,
  requireBalanceFunding,
} from "../balance/hongbao";
import { readBalanceSettings } from "../balance/settings";
import { createDb } from "../db/client";
import { activities, users } from "../db/schema";
import type { ApiBindings } from "../env";
import { passedCheck, requireCodeHongbao } from "../judge/check";
import { migrateJudgesOf } from "../judge/judges";
import { keyNamesOf, saveKeysStatement } from "../judge/keys";
import { ledgerPool, pendingTotal } from "../judge/ledger";
import {
  CODE_OPENING_ALLOWED,
  codeOpeningBlocked,
  codeOpeningDay,
  codeOpeningRun,
  openingSetup,
  requireFormPage,
} from "../judge/opening";
import {
  declarationsFor,
  openingParams,
  paramsRejected,
  paramsRejectedError,
  sealParamsStatement,
} from "../judge/params";
import { pausedByWake } from "../judge/pause";
import { isOver, publicJudge } from "../judge/public";
import { sealedInPlay, sealedNow } from "../judge/sealed";
import { judgeAuthorOf, judgeSourceOf } from "../judge/square";
import {
  dropJudgeStatement,
  findJudgeRow,
  newSeed,
  openingExports,
  readJudgeInput,
  sameJudge,
  saveJudgeStatements,
  sealSeedStatement,
  textDigest,
} from "../judge/storage";
import { noticeOpened, noticeSquareOpened } from "../notices/events";
import { fundsPausedOf } from "../payments/funds-stop";
import { ownedMerchant } from "../payments/merchants";
import {
  PUBLICATION_VERIFICATION_MS,
  publicationEligibility,
  publicationMessages,
} from "../payments/publication";
import {
  beginCredentialVerification,
  credentialVerificationView,
} from "../payments/verification";
import {
  activityPointsOf,
  noneOpenedSince,
  openedSoFar,
  pointsBlockedReason,
  pointsOpeningProblem,
  requirePointsFunding,
  snapshotOf,
} from "../points/funding";
import { readSystem } from "../points/systems";
import {
  checkTake,
  outOfShares,
  outOfSharesError,
  retakeStatements,
  staysTooLong,
} from "../quota/shares";
import {
  allowsRealOpening,
  readPlatformControls,
  simulatesPayments,
  stageBalanceHongbao,
  timedDrawsOpen,
} from "../runtime/controls";
import { digestPassword } from "../security/crypto";
import {
  attachedPageLocked,
  requirePageSwitch,
  withPageSwitch,
} from "./attached-page";
import {
  publicScope,
  publicScopeWithPeople,
  resolveBlocked,
  resolveScope,
  sameScope,
} from "./claim-scope";
import { drawSummary, timedDrawMoney } from "./draw-storage";
import {
  ActivityError,
  activityConflict,
  activityNotFound,
  invalidActivity,
} from "./errors";
import {
  type ActivityExecutionPolicy,
  permitsRealActivity,
} from "./execution-policy";
import {
  activityListFields,
  activityListStatusSql,
  historyStatusCounts,
  historyStatusKeeps,
  historyStatusTotal,
  rewardFilterSql,
} from "./history-query";
import { humanCheckAvailable, humanCheckMethodOf } from "./human-check";
import { viewersOver } from "./live";
import { activityRaise, judgeTakesRaises, takesRaises } from "./raise-rules";
import {
  openingRandomVersion,
  publicDrawProof,
  sealQueue,
} from "./random-proof";
import {
  recordSearch,
  recordSearchScope,
  recordSearchSql,
} from "./record-search";
import { raiseFaces, rosterPreview } from "./roster-preview";
import { withSentStates } from "./sent-states";
import {
  type ActivityRow,
  activityWriteGuard,
  findActivity,
  insertInventoryRows,
  insertPasswordRows,
  ownedActivity,
  prepareLdcInventory,
  preparePasswords,
  privateRows,
  privateSnapshot,
  readPrivateContent,
} from "./storage";
import { storedViewerStats } from "./viewer-stats";

export { deleteActivity } from "./deletion";

type StoredConfig = Omit<LdcActivityInput, "passwords" | "judge">;
const databaseNow =
  "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

/**
 * As the row keeps it. 允许加注 and 改发到对方的🐟额 are columns alone: the version
 * before them refuses a configuration with a key it does not know, and must
 * still read what this one saved, should it have to come back.
 */
function configJson(config: object, pageAt: number | null) {
  return JSON.stringify({
    ...config,
    allowRaise: undefined,
    convertToBalance: undefined,
    pageAt: pageAt ?? undefined,
  });
}

/**
 * When its page's address was put in (红包信息's pageAt); null when it has
 * none, or was saved before this was kept. In the config beside the address
 * and nowhere in what `configuration` gives: the server's own, no input's.
 */
export function pageAtOf(row: ActivityRow): number | null {
  const saved = JSON.parse(row.config) as { pageUrl?: string; pageAt?: number };
  return saved.pageUrl ? (saved.pageAt ?? null) : null;
}

function storedConfig(input: ActivityInput): StoredConfig {
  // 代码判定's code is kept apart, encrypted (judge/storage.ts).
  const { passwords: _passwords, judge: _judge, ...config } = input;
  const topic = normalizeTopicLink(config.topicUrl);
  return {
    ...config,
    participationMode: config.participationMode ?? "password",
    ...(config.money.mode === "timed_draw"
      ? {
          money: {
            ...config.money,
            totalAmount: formatAmount(amountToMinor(config.money.totalAmount)),
          },
        }
      : {}),
    topicUrl: topic?.topicUrl ?? "",
    // 附带网页: kept as the URL standard writes it, not at all when empty;
    // opened on entering only with a page (attached-page §2.7).
    pageUrl: normalizePageUrl(config.pageUrl ?? "") ?? undefined,
    pageAutoOpen:
      normalizePageUrl(config.pageUrl ?? "") && config.pageAutoOpen
        ? true
        : undefined,
    // Kept only with the check on; one without a method is Turnstile.
    humanCheckMethod: humanCheckMethodOf(config) ?? undefined,
    // The roster is always public (redesign 06 §2): no switches are kept.
    showRecipientList: undefined,
    showRecipientUsername: undefined,
    showRecipientTime: undefined,
    showRecipientAmount: undefined,
  };
}

/**
 * Whether a refused payment goes into its claimant's 🐟额
 * (docs/claim-convert-design.md §7). Only 商户直发 LDC has one to refuse;
 * a save without the choice keeps `stored`, as a page from before it sends.
 */
function convertsToBalance(input: LdcActivityInput, stored: boolean) {
  return fundingOf(input) === "merchant" && (input.convertToBalance ?? stored);
}

/**
 * 允许加注 turned on while 加注's switch is off (docs/raise-design.md §3.9);
 * one already on is kept as it was.
 */
async function requireRaiseSwitch(env: ApiBindings) {
  if (!(await readBalanceSettings(env)).raiseEnabled)
    throw new ActivityError(
      409,
      "RAISE_DISABLED",
      "加注暂时关闭，现在不能打开“允许加注”。",
    );
}

/**
 * 允许加注 on a 代码判定 one is for a 判定器 whose version declares
 * meta.raise (docs/raise-design.md §10): asked each time a draft is saved,
 * as its 判定器 may have been changed.
 */
async function requireJudgeRaise(env: ApiBindings, input: LdcActivityInput) {
  if (input.money.mode !== "code") return;
  const { judge } = input;
  const declared =
    judge?.judgeId &&
    (await env.DB.prepare(
      `SELECT 1 FROM judge_versions WHERE judge_id=?1 AND ${judge.version !== undefined ? "n=?2" : "fingerprint=?2"}
        AND json_extract(declarations,'$.meta.raise')=1`,
    )
      .bind(judge.judgeId, judge.version ?? (await textDigest(judge.code)))
      .first());
  if (!declared)
    throw new ActivityError(
      400,
      "JUDGE_NOT_FOR_RAISES",
      "这个判定器没有声明支持加注，不能打开“允许加注”。",
    );
}

/** Turned on where the chosen check has no keys: claims could not ask for it. */
function humanCheckUnavailable(): never {
  throw new ActivityError(
    400,
    "HUMAN_CHECK_UNAVAILABLE",
    "这里还没有接通人机验证，暂时不能开启。",
  );
}

function activityTopicUrl(row: ActivityRow) {
  return row.topicId
    ? `https://linux.do/t/${row.topicId}/${row.postNumber ?? 1}`
    : null;
}

export function configuration(row: ActivityRow): StoredConfig {
  const { pageAt: _pageAt, ...saved } = JSON.parse(
    row.config,
  ) as StoredConfig & { pageAt?: number };
  return {
    ...saved,
    // A first-version 领取范围 kept its levels as a range.
    scope: readClaimScope(saved.scope),
    rewardType: "ldc",
    participationMode: row.participationMode,
    topicUrl: activityTopicUrl(row) ?? "",
    quantityVisibility:
      saved.quantityVisibility === "fuzzy" ? "fuzzy" : "exact",
    showRecipientList: undefined,
    showRecipientUsername: undefined,
    showRecipientTime: undefined,
    showRecipientAmount: undefined,
    joinSquare: row.joinSquare,
    allowTokens: row.allowTokens,
    allowRaise: row.allowRaise,
    convertToBalance: row.convertToBalance,
  } as StoredConfig;
}

function iso(value: number | null) {
  return value === null ? null : new Date(value).toISOString();
}

function deadlineDurationMs(deadline: ActivityInput["deadline"]) {
  if (deadline.mode !== "duration") return null;
  if (!("value" in deadline)) return DEFAULT_DURATION_MS;
  const multiplier =
    deadline.unit === "minutes"
      ? 60_000
      : deadline.unit === "days"
        ? 86_400_000
        : 3_600_000;
  const duration = deadline.value * multiplier;
  return Number.isSafeInteger(duration) && duration > 0 ? duration : null;
}

/**
 * How long it would stay open from `at` (docs/send-quota-design.md §7): a
 * 限时开奖 by its latest draw. NaN when its deadline says nothing usable.
 */
export function openMsFrom(config: StoredConfig, at: number) {
  if (config.deadline.mode === "at") return Date.parse(config.deadline.at) - at;
  if (
    config.money.mode === "timed_draw" &&
    config.money.countdownSeconds !== undefined
  )
    return config.money.countdownSeconds * 1000;
  return deadlineDurationMs(config.deadline) ?? Number.NaN;
}

function sameDeadlineConfig(
  left: ActivityInput["deadline"],
  right: ActivityInput["deadline"],
) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function activityStatus(
  row: ActivityRow,
  now = Date.now(),
): ActivityStatus {
  if (row.openedAt === null) return "draft";
  if (row.archivedAt !== null) return "archived";
  const end =
    row.endedAt ??
    (row.deadline !== null && row.deadline <= now ? row.deadline : null);
  if (end === null)
    return row.claimedCount >= row.totalCount ? "ended" : "active";
  return now >= end + ARCHIVE_DELAY_MS &&
    row.drawState !== "waiting" &&
    row.drawState !== "settling"
    ? "archived"
    : "ended";
}

export function rewardSummary(
  row: ActivityRow,
  exact = true,
): ActivityRewardSummary {
  const config = JSON.parse(row.config) as LdcActivityInput;
  const money = config.money;
  const opened = ldcTotalMinor(config);
  // With its 加注 (docs/raise-design.md §4.6); row.totalCount has their 份.
  const total = opened + row.raisedMinor;
  return {
    mode: money.mode,
    // A fixed unit amount and its pool together disclose the hidden count.
    ...(exact || money.mode !== "fixed"
      ? { totalAmount: formatAmount(total) }
      : {}),
    ...(exact ? { count: row.totalCount } : {}),
    ...(money.mode === "fixed"
      ? {
          // An unclaimed one's, every 加金额 on it.
          unitAmount: formatAmount(opened / money.count + row.raiseUnitMinor),
        }
      : {}),
    ...("algorithm" in money ? { algorithm: money.algorithm } : {}),
    ...(money.mode === "timed_draw"
      ? {
          ...(exact ? { participantLimit: money.participantLimit } : {}),
          distributeFullPool: money.distributeFullPool,
        }
      : {}),
    // A draft from before protocol 5 still says its 每份至少.
    ...(money.mode === "code" && money.minEach
      ? { minEach: formatAmount(amountToMinor(money.minEach)) }
      : {}),
  };
}

export function projectActivitySummary(row: ActivityRow): ActivitySummary {
  return {
    id: row.id,
    title: row.title,
    rewardType: "ldc",
    participationMode: row.participationMode,
    forceDedicated: row.forceDedicated,
    status: activityStatus(row),
    version: row.version,
    createdAt: new Date(row.createdAt).toISOString(),
    openedAt: iso(row.openedAt),
    deadlineAt: iso(row.deadline),
    topicUrl: activityTopicUrl(row),
    totalCount: row.totalCount,
    claimedCount: row.claimedCount,
    reward: rewardSummary(row),
    ...(row.funding === "balance" ? { funding: "balance" as const } : {}),
    ...activityPointsOf(row),
    ...(row.paymentMode ? { paymentMode: row.paymentMode } : {}),
    ...(drawSummary(row) ? { draw: drawSummary(row) } : {}),
    ...endingOf(row),
    ...scheduleOf(row),
    // 加注, for its sender, 模糊 or not (docs/raise-design.md §3.6).
    ...(row.raiseCount > 0
      ? {
          raise: {
            amount: formatAmount(row.raisedMinor),
            people: row.raisePeople,
            count: row.raiseCount,
          },
        }
      : {}),
  };
}

/**
 * Why it ended, as stored when it did: pages guessed it from the deadline,
 * and named a 红包 ended early 已过期 once that had passed (redesign 07 §1).
 * `stopped` and `fundsStopped` stay for the pages that read them.
 */
export function endingOf(row: { endReason: ActivityEndReason | null }) {
  return {
    ...(row.endReason ? { endReason: row.endReason } : {}),
    ...(row.endReason === "stopped" ? { stopped: true as const } : {}),
    ...(row.endReason === "funds" ? { fundsStopped: true as const } : {}),
  };
}

/** 定时开放 (docs/scheduled-opening-design.md): its time, or why it failed. */
function scheduleOf(row: ActivityRow) {
  return {
    ...(row.openedAt === null && row.scheduledOpenAt !== null
      ? { scheduledOpenAt: new Date(row.scheduledOpenAt).toISOString() }
      : {}),
    ...(row.openedAt === null &&
    row.scheduledOpenAt === null &&
    row.scheduleFailedAt !== null &&
    row.scheduleFailure
      ? {
          scheduleFailure: {
            at: new Date(row.scheduleFailedAt).toISOString(),
            reason: row.scheduleFailure,
          },
        }
      : {}),
  };
}

/** A 🐟额红包 timed to open holds its 🐟 already (scheduled-opening §3). */
export async function holdsBalance(env: ApiBindings, activityId: string) {
  return Boolean(
    await env.DB.prepare(
      "SELECT 1 FROM balance_locks WHERE activity_id = ? AND purpose = 'activity' AND status = 'active'",
    )
      .bind(activityId)
      .first(),
  );
}

/**
 * A 代码判定 三方积分红包 whose 判定器 does not count in 最小单位 (docs/
 * third-party-points-design.md §10): known from the version it was saved
 * with, so said before opening — in the draft's own view, and by 保存并定时
 * on the spot rather than at its time (sweep 2026-11-21). With no 判定器
 * that passed yet, JUDGE_CHECK_REQUIRED says the rest.
 */
export async function judgeNotForPoints(env: ApiBindings, row: ActivityRow) {
  if (row.funding !== "points" || row.participationMode !== "code")
    return false;
  const judge = await findJudgeRow(env, row.id);
  if (!judge) return false;
  const declarations = await declarationsFor(env, row.authorId, judge);
  return declarations?.meta?.points !== true;
}

async function openingBlockedReason(
  env: ApiBindings,
  row: ActivityRow,
): Promise<LdcOpeningBlockedReason | undefined> {
  if (row.openedAt !== null || row.rewardType !== "ldc") return undefined;
  return (
    (await fundingBlockedReason(env, row)) ??
    (await sharesBlockedReason(env, row, Date.now()))
  );
}

/**
 * Open too long, or more 份 than its week has left, opened now (docs/
 * send-quota-design.md §2, §7). One timed to open was held to both then.
 */
async function sharesBlockedReason(
  env: ApiBindings,
  row: ActivityRow,
  now: number,
): Promise<LdcOpeningBlockedReason | undefined> {
  if (row.scheduledOpenAt !== null) return undefined;
  const openMs = openMsFrom(configuration(row), now);
  if (staysTooLong(openMs)) return "DEADLINE_TOO_LONG";
  // Past its deadline, or without 份 yet: opening says so itself.
  if (row.participationMode === "code" || !(openMs > 0) || row.totalCount < 1)
    return undefined;
  const checked = await checkTake(env, openingTake(row, now, openMs));
  return checked && !checked.enough ? "SHARE_QUOTA_INSUFFICIENT" : undefined;
}

export const openingTake = (
  row: ActivityRow,
  opensAt: number,
  openMs: number,
) => ({
  userId: row.authorId,
  activityId: row.id,
  shares: row.totalCount,
  firstPosition: 0,
  opensAt,
  openMs,
});

async function fundingBlockedReason(
  env: ApiBindings,
  row: ActivityRow,
): Promise<LdcOpeningBlockedReason | undefined> {
  if (row.funding === "balance") {
    if (timedDrawMoney(row) && !timedDrawsOpen(env, row.funding))
      return "TIMED_DRAW_NOT_ENABLED";
    if (
      row.paymentMode === "real" &&
      !stageBalanceHongbao(env, row.funding) &&
      !allowsRealOpening(env, await readPlatformControls(env))
    )
      return "REAL_LDC_NOT_ENABLED";
    const balance = await balanceOpeningBlocked(
      env,
      row.authorId,
      configuration(row),
      await holdsBalance(env, row.id),
    );
    if (balance === "BALANCE_HONGBAO_PAUSED") return balance;
    return (
      (row.participationMode === "code"
        ? await codeOpeningBlocked(env, row)
        : undefined) ?? balance
    );
  }
  // 三方积分: what can be told without asking the issuer; 额度 is asked
  // when it opens (docs/third-party-points-design.md §5).
  if (row.funding === "points") {
    if (timedDrawMoney(row) && !timedDrawsOpen(env, row.funding))
      return "TIMED_DRAW_NOT_ENABLED";
    return (
      (await pointsBlockedReason(env, row)) ??
      (row.participationMode === "code"
        ? await codeOpeningBlocked(env, row)
        : undefined) ??
      ((await judgeNotForPoints(env, row)) ? "JUDGE_NOT_FOR_POINTS" : undefined)
    );
  }
  // 商户直发 saved before its sender had a merchant (07 发多少).
  if (!row.merchantId) return "MERCHANT_NEEDED";
  if (timedDrawMoney(row) && !timedDrawsOpen(env, row.funding))
    return "TIMED_DRAW_NOT_ENABLED";
  const merchant = await ownedMerchant(env, row.merchantId, row.authorId);
  return (
    (row.participationMode === "code"
      ? await codeOpeningBlocked(env, row)
      : undefined) ??
    (await publicationEligibility(env, merchant)).reason ??
    undefined
  );
}

/** Admission persists quickly; the DO schedules the network check outside its mutation queue. */
export async function prepareActivityOpening(
  env: ApiBindings,
  id: string,
  authorId: string,
) {
  const row = await ownedActivity(env, id, authorId);
  if (timedDrawMoney(row) && !timedDrawsOpen(env, row.funding)) return null;
  if (row.openedAt !== null || row.paymentMode !== "real" || !row.merchantId)
    return null;
  const merchant = await ownedMerchant(env, row.merchantId, authorId);
  const eligibility = await publicationEligibility(env, merchant);
  if (
    eligibility.reason === "REAL_LDC_NOT_ENABLED" ||
    eligibility.reason === "MERCHANT_LEGACY"
  )
    return null;
  const check = await credentialVerificationView(
    env,
    merchant.id,
    merchant.credentialVersion,
  );
  if (
    check.status === "passed" &&
    check.checkedAt &&
    Date.parse(check.checkedAt) >= Date.now() - PUBLICATION_VERIFICATION_MS
  )
    return null;
  return beginCredentialVerification(env, merchant.id);
}

async function author(env: ApiBindings, authorId: string) {
  const result = await createDb(env.DB)
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatarUrl: users.avatarUrl,
      active: users.active,
    })
    .from(users)
    .where(eq(users.id, authorId))
    .get();
  if (!result) activityNotFound();
  const { active, ...shown } = result;
  return { active, shown };
}

async function managed(
  env: ApiBindings,
  row: ActivityRow,
): Promise<ManagedActivity> {
  // One sent before 判定器 gets its own as its sender first reads it
  // (docs/judge-square-design.md §14.3).
  if (row.participationMode === "code")
    await migrateJudgesOf(env, { activityId: row.id });
  const [snapshot, activityAuthor, judgeRow] = await Promise.all([
    privateSnapshot(env, row.id),
    author(env, row.authorId).then((sentBy) => sentBy.shown),
    row.participationMode === "code" ? findJudgeRow(env, row.id) : undefined,
  ]);
  const pool =
    row.participationMode === "code" ? await ledgerPool(env, row.id) : null;
  return {
    ...projectActivitySummary(snapshot.row),
    // Protocol 5 has no shares: 奖池还剩 instead (multi-prize §4.5).
    ...(pool !== null ? { poolLeft: formatSignedAmount(pool) } : {}),
    author: activityAuthor,
    config: storedActivitySchema.parse({
      ...configuration(snapshot.row),
      // 黑名单 under the names its people have now.
      blocked: await resolveBlocked(env, configuration(snapshot.row).blocked),
      passwords: snapshot.content.passwords,
      ...(judgeRow ? { judge: await readJudgeInput(env, judgeRow) } : {}),
    }),
    openingBlockedReason: await openingBlockedReason(env, snapshot.row),
    ...(snapshot.added.length > 0 ? { addedPasswords: snapshot.added } : {}),
    ...(snapshot.row.pageStoppedAt !== null
      ? { pageStopped: true as const }
      : {}),
    ...(judgeRow
      ? {
          // Another's 判定器 passed its author's run (judge-square §15.3).
          judgePassed: await passedCheck(
            env,
            (await judgeAuthorOf(env, judgeRow.judgeId)) ?? row.authorId,
            judgeRow.fingerprint,
            judgeRow.testsDigest,
          ),
          ...(await judgeSourceOf(
            env,
            row.authorId,
            judgeRow.judgeId,
            judgeRow.judgeVersion,
          ).then((judgeSource) => (judgeSource ? { judgeSource } : {}))),
          ...(judgeRow.pausedAt !== null ? { judgePaused: true as const } : {}),
          ...(pausedByWake(judgeRow)
            ? { judgePausedByWake: true as const }
            : {}),
          ...(judgeRow.pausedAt === null &&
          !isOver(row) &&
          (await pendingTotal(env, row.id)) !== 0
            ? { judgePending: true as const }
            : {}),
          ...(judgeRow.sealed && !isOver(row)
            ? { judgeSealed: { held: await sealedInPlay(env, row.id) } }
            : {}),
          ...(row.funding === "balance" && (await judgeTakesRaises(env, row))
            ? { judgeRaises: true as const }
            : {}),
          ...(await keyNamesOf(env, row.id).then((judgeKeys) =>
            judgeKeys.length > 0 ? { judgeKeys } : {},
          )),
        }
      : {}),
  };
}

export async function getManagedActivity(
  env: ApiBindings,
  id: string,
  authorId: string,
) {
  return managed(env, await ownedActivity(env, id, authorId));
}

function publicQuantity(
  row: ActivityRow,
  config: StoredConfig,
): PublicQuantity {
  const remaining = Math.max(0, row.totalCount - row.claimedCount);
  if (config.quantityVisibility === "fuzzy")
    return {
      mode: "fuzzy",
      level:
        remaining === 0
          ? "empty"
          : remaining / row.totalCount > 0.5
            ? "plenty"
            : remaining / row.totalCount > 0.2
              ? "limited"
              : "low",
    };
  return {
    mode: "exact",
    total: row.totalCount,
    claimed: row.claimedCount,
    remaining,
  };
}

export async function getPublicActivity(
  env: ApiBindings,
  id: string,
  viewerId?: string,
): Promise<PublicActivity> {
  const row = await findActivity(env, id);
  // A draft too, for whoever has its link (05 §5): 未开放.
  if (!row) activityNotFound();
  const sender = row.authorId === viewerId;
  const status = activityStatus(row);
  const takes = takesRaises(row);
  const [
    drawProof,
    scope,
    judge,
    pool,
    funds,
    viewers,
    settings,
    judgeTakes,
    faces,
  ] = await Promise.all([
    publicDrawProof(env, row),
    publicScopeWithPeople(env, configuration(row).scope),
    publicJudge(env, row),
    row.participationMode === "code" ? ledgerPool(env, row.id) : null,
    // 商户余额不足: claims wait (docs/payout-stop-design.md §6).
    fundsPausedOf(env, row),
    // 在看人数 once it is over (docs/viewer-stats-design.md §3).
    status === "ended" || status === "archived"
      ? storedViewerStats(env, row.id)
      : null,
    // 🐟额设置, one read for 附带网页's switch and 加注's (raise-design §4.8).
    takes || (configuration(row).pageUrl && row.pageStoppedAt === null)
      ? readBalanceSettings(env)
      : null,
    // 代码判定: its 判定器 says whether it takes 加注 (raise-design §10).
    takes ? judgeTakesRaises(env, row) : false,
    // The 加注名单入口's faces, once someone has (raise-design §3.1).
    row.openedAt !== null ? raiseFaces(env, row) : [],
  ]);
  const sentBy = await author(env, row.authorId);
  const projected = withPageSwitch(
    projectPublicActivity(row, sentBy.shown),
    settings,
  );
  const raise = activityRaise(
    row,
    Boolean(
      settings?.hongbaoEnabled &&
        settings.raiseEnabled &&
        sentBy.active &&
        judgeTakes,
    ),
    faces,
  );
  return {
    ...projected,
    ...(raise ? { raise } : {}),
    ...(viewers && viewersOver(projected) ? { viewers } : {}),
    // Protocol 5 has no shares: 奖池还剩 instead, a draft's whole pool too.
    ...(pool !== null
      ? { quantity: { mode: "pool" as const, left: formatSignedAmount(pool) } }
      : {}),
    ...(drawProof ? { drawProof } : {}),
    ...funds,
    ...(judge ? { judge: sender ? judge : publicJudgeOf(row, judge) } : {}),
    ...(scope ? { scope } : {}),
    // Why it cannot open yet is its sender's.
    ...(row.openedAt !== null
      ? { rosterPreview: await rosterPreview(env, row) }
      : sender
        ? { openingBlockedReason: await openingBlockedReason(env, row) }
        : {}),
  };
}

/**
 * A draft's code to anyone but its sender: no fingerprint or 联网 yet, as
 * the code may still change; both are public from its opening (§6, §9.5).
 */
function publicJudgeOf(row: ActivityRow, judge: PublicJudge): PublicJudge {
  if (row.openedAt !== null) return judge;
  const { fingerprint: _fingerprint, network: _network, ...rest } = judge;
  return rest;
}

export function projectPublicActivity(
  row: ActivityRow,
  activityAuthor: PublicActivity["author"],
): PublicActivity {
  const config = configuration(row);
  const status = activityStatus(row);
  return {
    id: row.id,
    title: row.title,
    rewardType: "ldc",
    participationMode: row.participationMode,
    status,
    author: activityAuthor,
    forceDedicated: row.forceDedicated,
    topicUrl: activityTopicUrl(row),
    openedAt: iso(row.openedAt),
    deadlineAt: iso(row.deadline),
    quantity: publicQuantity(row, config),
    reward: rewardSummary(row, config.quantityVisibility === "exact"),
    ...(row.funding === "balance" ? { funding: "balance" as const } : {}),
    ...activityPointsOf(row),
    ...(row.rewardType === "ldc" && row.paymentMode
      ? { paymentMode: row.paymentMode }
      : {}),
    beforeInfo: config.beforeInfo,
    ...(status === "ended" || status === "archived"
      ? { afterEndInfo: config.afterEndInfo }
      : {}),
    ...(drawSummary(row, config.quantityVisibility !== "fuzzy")
      ? { draw: drawSummary(row, config.quantityVisibility !== "fuzzy") }
      : {}),
    ...(humanCheckMethodOf(config)
      ? {
          humanCheck: true as const,
          humanCheckMethod: humanCheckMethodOf(config) ?? undefined,
        }
      : {}),
    ...(config.scope ? { scope: publicScope(config.scope) } : {}),
    ...endingOf(row),
    // 附带网页: not once the 站长 stopped it; the switch is the reader's
    // (withPageSwitch).
    ...(config.pageUrl && row.pageStoppedAt === null
      ? { page: attachedPageOf(config.pageUrl, config.pageAutoOpen === true) }
      : {}),
    // Not open yet: its deadline as set, for whoever has its link (05 §13),
    // and the time it opens by itself (scheduled-opening §6).
    ...(status === "draft"
      ? {
          ...(row.scheduledOpenAt !== null
            ? { scheduledOpenAt: new Date(row.scheduledOpenAt).toISOString() }
            : {}),
          draftDeadline: config.deadline,
          ...(config.money.mode === "timed_draw" &&
          config.money.countdownSeconds !== undefined
            ? { draftCountdownSeconds: config.money.countdownSeconds }
            : {}),
        }
      : {}),
  };
}

export async function listActivities(
  env: ApiBindings,
  authorId: string,
  cursor?: string,
  filters: ActivityHistoryFilters = {},
): Promise<ActivityList> {
  const type = filters.type ?? "all";
  const status = filters.status ?? "all";
  const search = recordSearch(filters.q, env.APP_ORIGIN);
  const scope = `author:${authorId}:${type}:${status}${recordSearchScope(search)}`;
  let before: { createdAt: number; id: string; scope?: string } | undefined;
  if (cursor) {
    try {
      before = JSON.parse(atob(cursor)) as typeof before;
      if (
        !before ||
        !Number.isSafeInteger(before.createdAt) ||
        typeof before.id !== "string" ||
        (before.scope !== undefined && before.scope !== scope) ||
        !/^[a-f0-9-]{36}$/i.test(before.id)
      ) {
        invalidActivity("分页标识无效");
      }
    } catch {
      invalidActivity("分页标识无效");
    }
  }
  const db = createDb(env.DB);
  // Newest opened first (a draft: newest made): one open for days after it
  // was written stood under those opened since. That order has no index, so
  // every one of the author's is read once here, for its place and for the
  // counts, which read them all before too; then the page's 20 in full.
  const mine = await db
    .select({
      id: activities.id,
      at: sql<number>`COALESCE(${activities.openedAt}, ${activities.createdAt})`,
      status: activityListStatusSql(),
    })
    .from(activities)
    .where(
      and(
        eq(activities.authorId, authorId),
        isNull(activities.deletedAt),
        rewardFilterSql(type),
        recordSearchSql(search),
      ),
    );
  const statusCounts = historyStatusCounts(
    mine.map((row) => ({ status: row.status, count: 1 })),
  );
  const newestFirst = (
    a: { at: number; id: string },
    b: { at: number; id: string },
  ) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const after = before && { at: before.createdAt, id: before.id };
  const listed = mine
    .filter(
      (row) =>
        historyStatusKeeps(row.status, status) &&
        (!after || newestFirst(after, row) < 0),
    )
    .sort(newestFirst);
  const page = listed.slice(0, 20);
  const last = page.at(-1);
  const rows = page.length
    ? await db
        .select()
        .from(activities)
        .where(
          inArray(
            activities.id,
            page.map((row) => row.id),
          ),
        )
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    items: await withSentStates(
      env,
      authorId,
      page.flatMap(({ id }) => {
        const row = byId.get(id);
        if (!row) return [];
        const summary = projectActivitySummary(row);
        return [
          {
            row,
            item: { ...summary, ...activityListFields(row, summary.status) },
          },
        ];
      }),
    ),
    total: historyStatusTotal(statusCounts, status),
    statusCounts,
    nextCursor:
      listed.length > 20 && last
        ? btoa(JSON.stringify({ createdAt: last.at, id: last.id, scope }))
        : null,
  };
}

export async function createActivity(
  env: ApiBindings,
  authorId: string,
  input: CreateActivityInput,
): Promise<ManagedActivity> {
  const db = createDb(env.DB);
  const requestDigest = await digestPassword(
    `activity-create:${JSON.stringify(input.activity)}`,
    env.PASSWORD_DIGEST_KEY,
  );
  const previous = () =>
    db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.authorId, authorId),
          eq(activities.creationRequestId, input.requestId),
          eq(activities.rewardType, "ldc"),
        ),
      )
      .get();
  const existing = await previous();
  if (existing) {
    if (existing.creationDigest !== requestDigest)
      activityConflict("同一创建请求不能更换红包内容");
    if (existing.deletedAt !== null)
      throw new ActivityError(
        410,
        "ACTIVITY_DELETED",
        "红包已删除，原创建请求不能重新创建红包",
      );
    return managed(env, existing);
  }
  const checked = newActivityInputSchema.safeParse(input.activity);
  if (!checked.success)
    invalidActivity(checked.error.issues[0]?.message ?? "请检查新红包的配置");
  // 每人上限 written into its money (docs/payout-cap-design.md §1), on a
  // copy: the request as sent is what its digest was taken of.
  input = { ...input, activity: withShareCap(input.activity) };
  const balance = fundingOf(input.activity) === "balance";
  const points = fundingOf(input.activity) === "points";
  if (input.activity.money.mode === "code")
    await requireCodeHongbao(env, authorId);
  if (input.activity.pageUrl) await requirePageSwitch(env);
  if (balance) await requireBalanceFunding(env);
  if (input.activity.allowRaise) {
    await requireRaiseSwitch(env);
    await requireJudgeRaise(env, input.activity);
  }
  const pointsSystem = points
    ? await requirePointsFunding(env, input.activity, true)
    : null;
  const merchant =
    balance || points || !input.activity.merchantId
      ? null
      : await ownedMerchant(env, input.activity.merchantId, authorId);
  if (merchant?.usageStatus === "legacy")
    throw new ActivityError(
      409,
      "MERCHANT_LEGACY",
      publicationMessages.MERCHANT_LEGACY,
    );
  if (merchant?.mode === "simulation" && !simulatesPayments(env))
    throw new ActivityError(
      400,
      "SIMULATION_NOT_AVAILABLE",
      "此环境不支持创建模拟红包。",
    );
  const humanCheck = humanCheckMethodOf(input.activity);
  if (humanCheck && !humanCheckAvailable(env, humanCheck))
    humanCheckUnavailable();
  const id = crypto.randomUUID();
  const now = Date.now();
  const config = {
    ...storedConfig(input.activity),
    convertToBalance: convertsToBalance(input.activity, false),
    scope: await resolveScope(env, input.activity.scope),
    blocked: await resolveBlocked(env, input.activity.blocked),
    points: pointsSystem ? snapshotOf(pointsSystem) : undefined,
  };
  const [passwords, inventory, judge] = await Promise.all([
    preparePasswords(env, id, input.activity.passwords, [], now),
    prepareLdcInventory(id, input.activity, [], now, pointsSystem?.step),
    input.activity.money.mode === "code" && input.activity.judge
      ? saveJudgeStatements(
          env,
          id,
          authorId,
          input.activity.judge,
          input.activity.money,
          now,
        )
      : null,
  ]);
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO activities
        (id, author_id, creation_request_id, creation_digest, title, reward_type, participation_mode, merchant_id, payment_mode, funding, force_dedicated, join_square, topic_id, post_number, allocation, config, total_count, draw_state, created_at, updated_at, points_system_id, allow_tokens, allow_raise, convert_to_balance)
        VALUES (?, CASE WHEN ?=0 OR EXISTS(SELECT 1 FROM users WHERE id=? AND active=1) THEN ? ELSE NULL END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        id,
        1,
        authorId,
        authorId,
        input.requestId,
        requestDigest,
        config.title,
        input.activity.rewardType,
        config.participationMode ?? "password",
        balance || points ? null : input.activity.merchantId || null,
        // No merchant yet: real, as one configured from the form is.
        balance || points
          ? balancePaymentMode(env)
          : (merchant?.mode ?? "real"),
        fundingOf(input.activity),
        Number(config.forceDedicated),
        Number(config.joinSquare),
        normalizeTopicLink(config.topicUrl)?.topicId ?? null,
        normalizeTopicLink(config.topicUrl)?.postNumber ?? 1,
        config.allocation,
        configJson(config, config.pageUrl ? now : null),
        ldcRewardCount(input.activity),
        input.activity.money.mode === "timed_draw" ? "waiting" : null,
        now,
        now,
        pointsSystem?.id ?? null,
        Number(config.allowTokens ?? true),
        Number(config.allowRaise ?? false),
        Number(config.convertToBalance),
      ),
      insertPasswordRows(env.DB, passwords),
      insertInventoryRows(env.DB, inventory),
      ...(judge ?? []),
    ]);
  } catch (error) {
    // A parallel retry may have won the unique (author, request) constraint.
    const winner = await previous();
    if (!winner) {
      throw error;
    }
    if (winner.creationDigest !== requestDigest)
      activityConflict("同一创建请求不能更换红包内容");
    if (winner.deletedAt !== null)
      throw new ActivityError(
        410,
        "ACTIVITY_DELETED",
        "红包已删除，原创建请求不能重新创建红包",
      );
    return managed(env, winner);
  }
  return getManagedActivity(env, id, authorId);
}

export async function updateActivity(
  env: ApiBindings,
  id: string,
  authorId: string,
  input: UpdateActivityInput,
) {
  const row = await ownedActivity(env, id, authorId);
  if (row.version !== input.version) activityConflict();
  // Timed to open, it changes as an opened one does (scheduled-opening §2).
  const fixed = row.openedAt !== null || row.scheduledOpenAt !== null;
  if (
    row.participationMode === "direct" &&
    input.activity.participationMode === undefined
  )
    throw new ActivityError(
      409,
      "PARTICIPATION_MODE_REQUIRED",
      "此红包使用新的参与方式，请刷新页面后再编辑",
    );
  if (
    fixed &&
    (input.activity.participationMode ?? "password") !== row.participationMode
  )
    invalidActivity("开放后不能修改参与方式");
  if (
    input.activity.quantityVisibility !== "exact" &&
    input.activity.quantityVisibility !== "fuzzy"
  )
    invalidActivity("数量展示仅支持精确或模糊");
  // 每人上限 (docs/payout-cap-design.md §1): a draft is held to it and has
  // it written into its money; one opened or timed keeps what it saved, so
  // one from before it edits as it was.
  if (fixed) {
    const saved = configuration(row);
    input = {
      ...input,
      activity: {
        ...input.activity,
        largeShares: saved.largeShares,
        money: keepMaxEach(input.activity.money, saved.money),
      },
    };
  } else {
    const capped = shareCapProblem(input.activity);
    if (capped) invalidActivity(shareCapMessage(capped));
    input = { ...input, activity: withShareCap(input.activity) };
  }
  const config = storedConfig(input.activity);
  // 对方没有 Credit 账户时，改发到对方的🐟额: opened or timed, its claimants
  // may be counting on it (docs/claim-convert-design.md §7).
  if (
    fixed &&
    row.convertToBalance &&
    input.activity.convertToBalance === false
  )
    invalidActivity("开启“对方没有 Credit 账户时，改发到对方的🐟额”后不能关闭");
  config.convertToBalance = convertsToBalance(
    input.activity,
    row.convertToBalance,
  );
  // 领取范围 is fixed once opened (docs/claim-scope-design.md §1).
  const storedScope = configuration(row).scope;
  if (fixed) {
    if (!sameScope(input.activity.scope, storedScope))
      invalidActivity("开放后不能修改领取范围");
    config.scope = storedScope;
  } else config.scope = await resolveScope(env, input.activity.scope);
  // 黑名单 changes until the 红包 ends (docs/claim-blocklist-design.md §1).
  // A save without it, as a page from before it sends, keeps the one there.
  const storedBlocked = configuration(row).blocked;
  const blocked = input.activity.blocked ?? storedBlocked;
  if (row.openedAt !== null && activityStatus(row) !== "active") {
    if (!sameBlocked(blocked, storedBlocked))
      invalidActivity("红包已经结束，不能再修改黑名单");
    config.blocked = storedBlocked;
  } else config.blocked = await resolveBlocked(env, blocked);
  const funding = fundingOf(input.activity);
  const balance = funding === "balance";
  const points = funding === "points";
  if (
    fixed &&
    (funding !== row.funding ||
      (points && input.activity.pointsSystemId !== row.pointsSystemId))
  )
    invalidActivity("开放后不能修改从哪发");
  if (balance && row.openedAt === null && row.funding !== "balance")
    await requireBalanceFunding(env);
  if (input.activity.allowRaise) {
    if (!row.allowRaise) await requireRaiseSwitch(env);
    if (!row.allowRaise || !fixed) await requireJudgeRaise(env, input.activity);
  }
  // 三方积分 (docs/third-party-points-design.md §8): checked while a draft,
  // on offer only when chosen now; a key, or a system paused since, is
  // opening's to check (07 发多少; sweep 2026-11-21).
  const pointsSystem =
    points && !fixed
      ? await requirePointsFunding(
          env,
          input.activity,
          row.funding !== "points" ||
            row.pointsSystemId !== input.activity.pointsSystemId,
        )
      : null;
  const coded = input.activity.money.mode === "code";
  if (coded && row.participationMode !== "code")
    await requireCodeHongbao(env, authorId);
  const merchant =
    balance || points || !input.activity.merchantId
      ? null
      : await ownedMerchant(env, input.activity.merchantId, authorId);
  // Its system as the 红包 shows it: written by the server only.
  config.points = points
    ? pointsSystem
      ? snapshotOf(pointsSystem)
      : configuration(row).points
    : undefined;
  if (merchant?.usageStatus === "legacy" && merchant.id !== row.merchantId)
    throw new ActivityError(
      409,
      "MERCHANT_LEGACY",
      publicationMessages.MERCHANT_LEGACY,
    );
  if (
    row.openedAt === null &&
    merchant?.mode === "simulation" &&
    !simulatesPayments(env)
  )
    throw new ActivityError(
      400,
      "SIMULATION_NOT_AVAILABLE",
      "此环境不支持编辑或绑定模拟红包的草稿。",
    );
  // 三方积分 pays through its issuer: the mode is only kept as it was.
  const nextPaymentMode = points
    ? (row.paymentMode ?? balancePaymentMode(env))
    : balance
      ? balancePaymentMode(env)
      : (merchant?.mode ?? row.paymentMode);
  if (row.paymentMode && nextPaymentMode !== row.paymentMode)
    invalidActivity("红包付款模式已固定，不能更换为不同模式的商户");
  if (fixed && config.forceDedicated !== row.forceDedicated)
    invalidActivity("开放后不能修改首页领取");
  // A draft is on no list yet: only an opened 红包 keeps 加入广场 (06 §9).
  if (fixed && row.joinSquare && !config.joinSquare)
    invalidActivity("加入红包广场后不能撤回");
  const oldConfig = configuration(row);
  const humanCheck = humanCheckMethodOf(config);
  if (
    humanCheck &&
    humanCheck !== humanCheckMethodOf(oldConfig) &&
    !humanCheckAvailable(env, humanCheck)
  )
    humanCheckUnavailable();
  // 封票 (docs/judge-wake-design.md §5): nobody is asked halfway for a
  // check they may not get past; the one it opened with may be turned off.
  if (
    humanCheck &&
    humanCheck !== humanCheckMethodOf(oldConfig) &&
    row.openedAt !== null &&
    (await sealedNow(env, row))
  )
    invalidActivity("这个红包开放后不能再打开人机验证，也不能换一种");
  // 附带网页 is fixed from opening until it is over, and for good once the
  // 站长 stopped it (docs/attached-page-design.md §1).
  if (
    (config.pageUrl ?? "") !== (oldConfig.pageUrl ?? "") ||
    Boolean(config.pageAutoOpen) !== Boolean(oldConfig.pageAutoOpen)
  ) {
    const over = ["ended", "archived"].includes(activityStatus(row));
    if (fixed && (!over || row.pageStoppedAt !== null))
      attachedPageLocked(row.pageStoppedAt !== null);
    if (config.pageUrl && config.pageUrl !== oldConfig.pageUrl)
      await requirePageSwitch(env);
  }
  const old = await privateRows(env, id);
  if (
    old.passwords.length > ACTIVITY_LIMITS.passwords &&
    config.participationMode !== "direct"
  ) {
    const existingDigests = new Set(
      old.passwords.map((password) => password.digest),
    );
    const inputDigests = await Promise.all(
      input.activity.passwords.map((password) =>
        digestPassword(password, env.PASSWORD_DIGEST_KEY),
      ),
    );
    if (
      inputDigests.length !== existingDigests.size ||
      inputDigests.some((digest) => !existingDigests.has(digest))
    )
      invalidActivity(
        `这个红包的口令已经超过 ${ACTIVITY_LIMITS.passwords} 个，原来的都要保留，也不能再加`,
      );
  } else if (input.activity.passwords.length > ACTIVITY_LIMITS.passwords)
    invalidActivity(`最多 ${ACTIVITY_LIMITS.passwords} 条有效口令`);
  const deadline = row.deadline;

  let added: string[] = [];
  if (fixed) {
    const oldContent = await readPrivateContent(env, id);
    if (
      input.activity.rewardType !== row.rewardType ||
      config.allocation !== row.allocation ||
      oldConfig.rewardType !== "ldc" ||
      (balance || points ? null : input.activity.merchantId || null) !==
        row.merchantId ||
      !sameLdcMoney(input.activity.money, oldConfig.money)
    ) {
      invalidActivity(
        "开放后不能修改奖励类型、付款商户、奖励内容、顺序或分配方式",
      );
    }
    // 口令 are only added, after the others, while it runs (business-spec
    // 开放后修改): claims, sign-ups and solves hold the ones it has.
    if (
      input.activity.passwords.length < oldContent.passwords.length ||
      oldContent.passwords.some(
        (password, index) => input.activity.passwords[index] !== password,
      )
    )
      invalidActivity("已有的口令不能修改、删除或调换顺序，只能添加");
    added = input.activity.passwords.slice(oldContent.passwords.length);
    if (added.length > 0) {
      if (row.participationMode !== "password")
        invalidActivity("这个红包不用口令");
      if (row.openedAt !== null && activityStatus(row) !== "active")
        invalidActivity("红包已经结束，不能再添加口令");
    }
    if (row.participationMode === "code") {
      const judgeRow = await findJudgeRow(env, id);
      if (
        !judgeRow ||
        !input.activity.judge ||
        !(await sameJudge(env, judgeRow, input.activity.judge))
      )
        invalidActivity("开放后不能换判定器");
    }
    if (timedDrawMoney(row)) {
      if (!sameDeadlineConfig(config.deadline, oldConfig.deadline))
        invalidActivity("限时开奖开放后不能修改开奖时间");
    } else {
      if (!sameDeadlineConfig(config.deadline, oldConfig.deadline))
        invalidActivity("开放后不能修改红包期限");
    }
  }

  const now = Date.now();
  const passwords =
    row.openedAt === null
      ? await preparePasswords(
          env,
          id,
          input.activity.passwords,
          old.passwords,
          now,
        )
      : [];
  // Added to an opened one: new rows after the others, which stay as they are.
  const firstPosition =
    Math.max(-1, ...old.passwords.map((password) => password.position)) + 1;
  const additions =
    row.openedAt !== null && added.length > 0
      ? (await preparePasswords(env, id, added, [], now)).map(
          (password, index) => ({
            ...password,
            position: firstPosition + index,
          }),
        )
      : [];
  const preserveLdcInventory =
    oldConfig.rewardType === "ldc" &&
    sameLdcMoney(input.activity.money, oldConfig.money);
  const inventory =
    row.openedAt === null && !preserveLdcInventory
      ? prepareLdcInventory(
          id,
          input.activity,
          old.inventory,
          now,
          pointsSystem?.step,
        )
      : [];
  // Setting a NOT NULL column to NULL makes a failed CAS abort the entire batch.
  const statements = [
    activityWriteGuard(env.DB, id, authorId, input.version),
    env.DB.prepare(`UPDATE activities SET
      version = CASE WHEN version = ? AND author_id = ? AND deleted_at IS NULL
      AND (?=0 OR EXISTS(SELECT 1 FROM users WHERE id=activities.author_id AND active=1))
      THEN version + 1 ELSE NULL END,
      title = ?, reward_type = ?, participation_mode = ?, merchant_id = ?, payment_mode = ?, funding = ?, force_dedicated = ?, join_square = ?, topic_id = ?, post_number = ?, allocation = ?, config = ?,
      -- Opened, it is what 加名额 made it, not the config's (raise-design §4.6).
      total_count = CASE WHEN opened_at IS NULL THEN ? ELSE total_count END,
      draw_state = ?, updated_at = ?, deadline = ?, points_system_id = ?, allow_tokens = ?, allow_raise = ?, convert_to_balance = ?
      WHERE id = ?`).bind(
      input.version,
      authorId,
      Number(input.activity.rewardType === "ldc" && row.openedAt === null),
      config.title,
      input.activity.rewardType,
      config.participationMode ?? "password",
      balance || points ? null : input.activity.merchantId || null,
      nextPaymentMode ?? null,
      fundingOf(input.activity),
      Number(config.forceDedicated),
      Number(config.joinSquare),
      normalizeTopicLink(config.topicUrl)?.topicId ?? null,
      normalizeTopicLink(config.topicUrl)?.postNumber ?? 1,
      config.allocation,
      configJson(
        config,
        config.pageUrl === oldConfig.pageUrl
          ? pageAtOf(row)
          : config.pageUrl
            ? now
            : null,
      ),
      ldcRewardCount(input.activity),
      row.openedAt === null
        ? input.activity.money.mode === "timed_draw"
          ? "waiting"
          : null
        : row.drawState,
      now,
      deadline,
      points ? (input.activity.pointsSystemId ?? null) : null,
      // 允许用令牌领: its sender's to change, opened or not (§8).
      Number(config.allowTokens ?? true),
      // 允许加注: the same.
      Number(config.allowRaise ?? false),
      Number(config.convertToBalance),
      id,
    ),
  ];
  // Only into a 红包 still running as it is written: past its deadline, the
  // cron may not have ended it yet.
  if (additions.length > 0)
    statements.push(
      env.DB.prepare(`SELECT json(CASE WHEN EXISTS (
        SELECT 1 FROM activities WHERE id = ? AND ended_at IS NULL AND archived_at IS NULL
          AND claimed_count < total_count AND deadline > ${databaseNow}
      ) THEN '{}' ELSE '' END) AS activity_running_guard`).bind(id),
      insertPasswordRows(env.DB, additions),
    );
  // Opened, its code is fixed; its 密钥 may still change (judge-key §3).
  if (row.openedAt !== null && coded && input.activity.judge?.keys) {
    const judgeRow = await findJudgeRow(env, id);
    const keys =
      judgeRow &&
      (await saveKeysStatement(
        env,
        id,
        await declarationsFor(env, authorId, judgeRow),
        input.activity.judge.keys,
        now,
      ));
    if (keys) statements.push(keys);
  }
  if (row.openedAt === null) {
    // After the activity's own row, which says whether it is 代码判定.
    if (input.activity.money.mode === "code" && input.activity.judge)
      statements.push(
        ...(await saveJudgeStatements(
          env,
          id,
          authorId,
          input.activity.judge,
          input.activity.money,
          now,
        )),
      );
    else if (row.participationMode === "code")
      statements.push(dropJudgeStatement(env, id));
    statements.push(
      env.DB.prepare(
        "DELETE FROM activity_passwords WHERE activity_id = ?",
      ).bind(id),
    );
    statements.push(insertPasswordRows(env.DB, passwords));
    if (!preserveLdcInventory) {
      statements.push(
        env.DB.prepare(
          "DELETE FROM reward_inventory WHERE activity_id = ?",
        ).bind(id),
      );
      statements.push(insertInventoryRows(env.DB, inventory));
    }
  }
  try {
    await env.DB.batch(statements);
  } catch (error) {
    const current = await ownedActivity(env, id, authorId);
    if (current.version !== input.version) activityConflict();
    if (additions.length > 0 && activityStatus(current) !== "active")
      invalidActivity("红包已经结束，不能再添加口令");
    throw error;
  }
  return getManagedActivity(env, id, authorId);
}

/**
 * 等的红包开放了 and 红包广场's 下一个红包 (docs/notification-design.md §3.1):
 * however it opened. Each once: a repeat tells nobody twice.
 */
export async function tellOpened(env: ApiBindings, id: string) {
  await noticeOpened(env, id);
  await noticeSquareOpened(env, id);
}

/**
 * Before 余额不够 that is not sure yet: what to do is wait, not top up. First,
 * as a phone shows two lines of it.
 */
export const SOON_KNOWN = "你有红包还没发完，请稍后再试。";

/**
 * Times an opening is begun again as another of its sender's 三方积分红包
 * opened meanwhile: one of so many at one moment opens each time.
 */
const OPENING_ROUNDS = 5;

export async function openActivity(
  env: ApiBindings,
  id: string,
  authorId: string,
  version: number,
  executionPolicy?: ActivityExecutionPolicy,
  openingExpectation?: { merchantId?: string; credentialVersion?: number },
  round = 1,
): Promise<ManagedActivity> {
  const row = await ownedActivity(env, id, authorId);
  if (row.openedAt !== null) return managed(env, row);
  if (timedDrawMoney(row) && !timedDrawsOpen(env, row.funding))
    throw new ActivityError(
      409,
      "TIMED_DRAW_NOT_ENABLED",
      "限时开奖尚未启用，草稿已保存。",
    );
  if (row.version !== version) activityConflict();
  // 商户直发 saved as a draft before its sender had a merchant.
  if (row.funding === "merchant" && !row.merchantId)
    throw new ActivityError(
      409,
      "MERCHANT_NEEDED",
      publicationMessages.MERCHANT_NEEDED,
    );
  if (
    openingExpectation?.merchantId &&
    openingExpectation.merchantId !== row.merchantId
  )
    activityConflict("红包的商户已变更，请刷新后重试");
  // Stage's 🐟额红包 open as a test's would (runtime/controls.ts).
  const testPermission =
    permitsRealActivity(row.id, executionPolicy) ||
    stageBalanceHongbao(env, row.funding);
  const publicationMerchant = row.merchantId
    ? await ownedMerchant(env, row.merchantId, authorId)
    : null;
  const expectedMerchantId = openingExpectation?.merchantId ?? row.merchantId;
  const expectedCredentialVersion =
    openingExpectation?.credentialVersion ??
    publicationMerchant?.credentialVersion ??
    null;
  if (
    openingExpectation?.credentialVersion &&
    openingExpectation.credentialVersion !==
      publicationMerchant?.credentialVersion
  )
    activityConflict("商户的密钥刚换过，确认商户没问题后再开放一次。");
  if (publicationMerchant) {
    const eligibility = await publicationEligibility(env, publicationMerchant);
    if (
      eligibility.reason &&
      !(testPermission && eligibility.reason !== "MERCHANT_LEGACY")
    )
      throw new ActivityError(
        eligibility.reason === "REAL_LDC_NOT_ENABLED" ? 400 : 409,
        eligibility.reason,
        publicationMessages[eligibility.reason],
      );
  }
  const privateContent = await readPrivateContent(env, id);
  const judgeRow =
    row.participationMode === "code" ? await findJudgeRow(env, id) : undefined;
  const checked = activityInputSchema.safeParse({
    ...configuration(row),
    passwords: privateContent.passwords,
    ...(judgeRow ? { judge: await readJudgeInput(env, judgeRow) } : {}),
  });
  if (!checked.success) invalidActivity("红包配置不完整，无法开放");
  // 每人上限 (docs/payout-cap-design.md §1), for a draft saved before it
  // too: over it, or split before it was kept, it is saved again first.
  const capped = shareCapProblem(checked.data);
  if (capped) invalidActivity(shareCapMessage(capped));
  const inventory = (await privateRows(env, id)).inventory;
  const shareCap = shareCapOf(checked.data);
  if (
    shareCap !== null &&
    inventory.some((item) => (item.amountMinor ?? 0) > shareCap)
  )
    invalidActivity("有一份超过了每人上限，请重新保存后再开放");
  const timed = checked.data.money.mode === "timed_draw";
  // 代码判定: each share is made when it is judged (judge/claims.ts).
  const coded = checked.data.money.mode === "code";
  if (
    timed &&
    (ldcRewardCount(checked.data) !== row.totalCount ||
      row.drawState !== "waiting" ||
      row.registeredCount !== 0)
  )
    invalidActivity("限时开奖配置与报名状态不一致，无法开放");
  if (inventory.length !== (timed || coded ? 0 : row.totalCount))
    invalidActivity("红包库存不完整，无法开放");
  const balance = row.funding === "balance";
  // Timed, it locked its 🐟 then: opening keeps that lock (scheduled-opening §3).
  const held = balance && (await holdsBalance(env, id));
  const opened = row.funding === "points" ? await openedSoFar(env, row) : null;
  if (balance) {
    if (row.paymentMode !== balancePaymentMode(env))
      invalidActivity("红包付款模式与环境不一致，无法开放");
    if (
      row.paymentMode === "real" &&
      !testPermission &&
      !allowsRealOpening(env, await readPlatformControls(env))
    )
      throw new ActivityError(
        400,
        "REAL_LDC_NOT_ENABLED",
        publicationMessages.REAL_LDC_NOT_ENABLED,
      );
    const blocked = await balanceOpeningBlocked(
      env,
      authorId,
      checked.data,
      held,
    );
    if (blocked)
      throw new ActivityError(
        409,
        blocked,
        blocked === "BALANCE_INSUFFICIENT"
          ? await insufficientMessage(env, authorId)
          : publicationMessages[blocked],
      );
  } else if (row.funding === "points") {
    // 三方积分 (docs/third-party-points-design.md §5): 额度 enough for this
    // and what the sender's others may still pay, ended ones not paid out
    // too, as long as no other opens before this one is written (`opened`).
    // A timed draw asks again before its draw.
    const problem = await pointsOpeningProblem(env, row);
    if (problem)
      throw new ActivityError(
        409,
        problem.passing ? "POINTS_UNREACHABLE" : "POINTS_OPENING_REFUSED",
        `${problem.unsure ? SOON_KNOWN : ""}${problem.message}。`,
      );
  } else {
    const merchant = await ownedMerchant(
      env,
      checked.data.merchantId,
      authorId,
    );
    if (row.paymentMode !== merchant.mode)
      invalidActivity("红包付款模式与商户配置不一致，无法开放");
  }
  // Split by the 最小单位 (三方积分; 1 for LDC and 🐟).
  const openingSystem =
    row.funding === "points" && row.pointsSystemId
      ? await readSystem(env, row.pointsSystemId)
      : null;
  const openingPoints = openingSystem ? snapshotOf(openingSystem) : null;
  const step = openingSystem?.step ?? 1;
  // 代码判定, from 🐟额 or a 商户 alike (docs/programmable-hongbao-design.md §1).
  const codeBlocked = coded ? await codeOpeningBlocked(env, row) : undefined;
  if (codeBlocked)
    throw new ActivityError(409, codeBlocked, publicationMessages[codeBlocked]);
  // 判定器's params (judge-square §3): past its check() once more, then
  // sealed as it opens.
  const opening =
    coded && judgeRow
      ? await openingParams(env, row.authorId, judgeRow)
      : undefined;
  // 三方积分 (docs/third-party-points-design.md §10): only a 判定器 that
  // counts in 最小单位 (meta.points) pays one.
  if (
    coded &&
    row.funding === "points" &&
    opening?.declarations?.meta?.points !== true
  )
    throw new ActivityError(
      409,
      "JUDGE_NOT_FOR_POINTS",
      publicationMessages.JUDGE_NOT_FOR_POINTS,
    );
  if (coded && judgeRow) {
    // Timed, check() is told that time, not when it got to open (judge-wake
    // §7): what it let through as it was timed, it lets through now.
    const asked = Date.now();
    const timedTo =
      row.scheduledOpenAt !== null && row.scheduledOpenAt <= asked
        ? row.scheduledOpenAt
        : null;
    const openedAt = timedTo ?? asked;
    const rejected = await paramsRejected(
      env,
      row,
      judgeRow,
      checked.data as LdcActivityInput,
      { openedAt, endsAt: openedAt + openMsFrom(configuration(row), openedAt) },
    );
    if (rejected) throw paramsRejectedError(rejected);
    // The page its params are filled on must be up to open a 红包 by hand,
    // but not one whose time has come: it was up as it was timed, the params
    // are fixed since, and its sender may be asleep (judge-wake §7.2).
    if (timedTo === null)
      await requireFormPage(env, row.authorId, opening?.declarations ?? null);
  }
  if (coded && ldcRewardCount(checked.data) !== row.totalCount)
    invalidActivity("红包金额与库存不一致，无法开放");
  if (
    !timed &&
    !coded &&
    (ldcRewardCount(checked.data) !== row.totalCount ||
      inventory.some(
        (item, index) =>
          item.kind !== "ldc" ||
          item.position !== index ||
          !Number.isSafeInteger(item.amountMinor) ||
          (item.amountMinor ?? 0) <= 0,
      ) ||
      inventory.reduce(
        (sum, item) => sum + BigInt(item.amountMinor ?? 0),
        0n,
      ) !== BigInt(ldcTotalMinor(checked.data)))
  )
    invalidActivity("红包金额与库存不一致，无法开放");
  if (
    step > 1 &&
    inventory.some((item) => (item.amountMinor ?? 0) % step !== 0)
  )
    invalidActivity("红包金额不是最小单位的整数倍，无法开放");
  if (checked.data.money.mode === "random") {
    const unitStep = BigInt(step);
    if (checked.data.money.algorithm === "double_mean_v1") {
      let remaining = BigInt(ldcTotalMinor(checked.data)) / unitStep;
      let count = BigInt(inventory.length);
      for (const item of inventory) {
        const amount = BigInt(item.amountMinor ?? 0) / unitStep;
        const reservingMinimum = remaining - count + 1n;
        const twiceMean = (2n * remaining) / count;
        const maximum =
          count === 1n
            ? remaining
            : reservingMinimum < twiceMean
              ? reservingMinimum
              : twiceMean;
        if (amount > maximum || (count === 1n && amount !== remaining))
          invalidActivity("红包金额超出随机算法范围，无法开放");
        remaining -= amount;
        count--;
      }
    } else if (checked.data.money.algorithm === "bounded_mean_v1") {
      const limits = boundedMeanLimits(
        ldcTotalMinor(checked.data) / step,
        ldcRewardCount(checked.data),
      );
      if (
        inventory.some(
          (item) =>
            (item.amountMinor ?? 0) / step < limits.min ||
            (item.amountMinor ?? 0) / step > limits.max,
        )
      )
        invalidActivity("红包金额超出随机算法范围，无法开放");
    }
  } else if (!timed && !coded) {
    const amounts = ldcAmounts(checked.data);
    if (inventory.some((item, index) => item.amountMinor !== amounts[index]))
      invalidActivity("红包金额与库存不一致，无法开放");
  }
  const now = Date.now();
  const durationMs = deadlineDurationMs(checked.data.deadline);
  const timedCountdown = timed && checked.data.deadline.mode === "duration";
  const countdownMs =
    checked.data.money.mode === "timed_draw" &&
    checked.data.money.countdownSeconds !== undefined
      ? checked.data.money.countdownSeconds * 1000
      : 0;
  const deadline =
    checked.data.deadline.mode === "at"
      ? Date.parse(checked.data.deadline.at)
      : timedCountdown
        ? now + countdownMs
        : durationMs === null
          ? Number.NaN
          : now + durationMs;
  if (!Number.isSafeInteger(deadline) || deadline > 8_640_000_000_000_000)
    invalidActivity("开奖时间超出有效范围");
  if (deadline <= now) invalidActivity("截止时间必须晚于正式开放时间");
  // 90 days at most, and its 份 of this week's (docs/send-quota-design.md
  // §2, §7). Opened at the time it was timed to, both were settled then.
  const onTime = row.scheduledOpenAt !== null && row.scheduledOpenAt <= now;
  if (!onTime && staysTooLong(deadline - now))
    throw new ActivityError(
      409,
      "DEADLINE_TOO_LONG",
      publicationMessages.DEADLINE_TOO_LONG,
    );
  const taken =
    onTime || coded
      ? []
      : await retakeStatements(env, openingTake(row, now, deadline - now), now);
  const config = {
    ...storedConfig(checked.data),
    // 三方积分: its system as it is now, as it opens.
    points: openingPoints ?? undefined,
    // Names noted by LINUX DO ID as late as can be, before they are fixed.
    scope: await resolveScope(env, checked.data.scope),
    blocked: await resolveBlocked(env, checked.data.blocked),
    deadline: timed
      ? checked.data.deadline
      : { mode: "at", at: new Date(deadline).toISOString() },
  };
  // Countdown starts when this UPDATE wins, while an absolute time stays fixed.
  // The same expression validates and writes the deadline within the batch.
  const openingDeadlineSql = timedCountdown ? `${databaseNow}+?` : "?";
  const openingDeadlineValue = timedCountdown ? countdownMs : deadline;
  // 开奖证明 v2: a queue's amounts and order are sealed now, with the opening.
  const randomVersion = openingRandomVersion(checked.data);
  const sealed =
    randomVersion !== null && !timed
      ? await sealQueue(env, id, checked.data.money, inventory, now, step)
      : null;
  if (
    sealed &&
    (sealed.inventory.length !== row.totalCount ||
      sealed.inventory.reduce(
        (sum, item) => sum + BigInt(item.amountMinor ?? 0),
        0n,
      ) !== BigInt(ldcTotalMinor(checked.data)))
  )
    invalidActivity("红包金额与库存不一致，无法开放");
  // 代码判定: its seed, the protocol it opens on, and from protocol 4
  // setup() once (docs/judge-page-design.md §2), all before the write.
  const seed = coded && judgeRow ? newSeed() : null;
  const codeRun =
    coded && judgeRow
      ? await codeOpeningRun(env, row.authorId, judgeRow)
      : undefined;
  // No run passed since codeOpeningBlocked looked: the guard would refuse.
  if (seed && codeRun?.protocol == null)
    throw new ActivityError(
      409,
      "JUDGE_CHECK_REQUIRED",
      publicationMessages.JUDGE_CHECK_REQUIRED,
    );
  const codeParams =
    opening && "values" in opening.read ? opening.read.values : {};
  const exported =
    seed && codeRun?.protocol != null
      ? await openingExports(env, id, codeRun.protocol, codeParams)
      : null;
  const setup =
    seed && judgeRow && codeRun?.protocol != null && opening && exported
      ? await openingSetup(env, row, judgeRow, {
          protocol: codeRun.protocol,
          hooks: exported.hooks,
          declarations: opening.declarations,
          params: codeParams,
          config: checked.data as LdcActivityInput,
          secret: seed,
          commitment: seedCommitment(id, seed),
          now,
          deadline,
        })
      : [];
  try {
    await env.DB.batch([
      activityWriteGuard(env.DB, id, authorId, version),
      ...(opened === null ? [] : [noneOpenedSince(env, row, opened)]),
      ...(sealed?.before ?? []),
      ...taken,
      // 代码判定's params and seed are sealed now; the opening checks the
      // seed is there.
      ...(opening?.declarations && "values" in opening.read
        ? [
            await sealParamsStatement(
              env,
              id,
              opening.declarations.params,
              opening.read.values,
            ),
          ]
        : []),
      ...(seed && codeRun?.protocol != null && exported
        ? [
            await sealSeedStatement(
              env,
              id,
              seed,
              seedCommitment(id, seed),
              codeRun.protocol,
              exported,
              opening?.declarations?.meta?.sealed === true,
            ),
          ]
        : []),
      env.DB.prepare(`UPDATE activities SET
      version = CASE WHEN version = ? AND author_id = ? AND deleted_at IS NULL AND opened_at IS NULL AND merchant_id IS ? AND ${openingDeadlineSql} > ${databaseNow} AND ${openingDeadlineSql} <= 8640000000000000
      AND reward_type='ldc'
      AND (funding IN ('balance','points') OR EXISTS(SELECT 1 FROM merchants m WHERE m.id=activities.merchant_id AND m.author_id=activities.author_id AND m.kind='author' AND m.usage_status='current'))
      AND (funding='merchant'
        OR (funding='balance' AND EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND hongbao_enabled=1))
        OR (funding='points' AND EXISTS(SELECT 1 FROM points_settings WHERE id='global' AND enabled=1)
          AND EXISTS(SELECT 1 FROM points_systems ps WHERE ps.id=activities.points_system_id AND ps.status='online')
          AND EXISTS(SELECT 1 FROM points_keys k WHERE k.system_id=activities.points_system_id AND k.author_id=activities.author_id AND k.removed_at IS NULL)))
      AND EXISTS(SELECT 1 FROM users WHERE id=activities.author_id AND active=1)
      AND ${CODE_OPENING_ALLOWED}
      AND (payment_mode IS NOT 'real' OR funding='points' OR ?=1 OR (
        EXISTS(SELECT 1 FROM platform_controls WHERE id='global' AND allow_real_open=1)
        AND (funding='balance' OR EXISTS(SELECT 1 FROM merchants m JOIN merchant_credentials c ON c.merchant_id=m.id AND c.version=m.credential_version
          WHERE m.id=activities.merchant_id AND c.version=? AND c.verification_status='passed' AND c.verification_checked_at>=${databaseNow}-600000))))
      THEN version + 1 ELSE NULL END,
      config = ?, opened_at = CASE WHEN json_extract(config,'$.money.mode')='timed_draw' THEN ${databaseNow} ELSE ? END,
      scheduled_open_at = NULL, schedule_failed_at = NULL, schedule_failure = NULL,
      updated_at = ?, deadline = ${openingDeadlineSql}, random_version = ? WHERE id = ?`).bind(
        version,
        authorId,
        expectedMerchantId,
        openingDeadlineValue,
        openingDeadlineValue,
        codeOpeningDay(),
        Number(testPermission),
        expectedCredentialVersion,
        configJson(config, pageAtOf(row)),
        now,
        now,
        openingDeadlineValue,
        randomVersion,
        id,
      ),
      ...(sealed ? [sealed.after] : []),
      // setup()'s state and view, once opened (activity_code_update_guard),
      // and the first 到点执行 it asked for.
      ...setup,
      // A 🐟额红包 locks its total in the same write (docs/balance-design.md
      // §14): not enough 可用 fails the whole opening.
      ...(balance && !held
        ? lockStatements(env, id, authorId, ldcTotalMinor(checked.data), now)
        : []),
    ]);
  } catch (error) {
    const current = await ownedActivity(env, id, authorId);
    if (current.openedAt !== null) {
      // A draft as this began: this very opening, only its answer lost, or
      // one at the same moment. Told as below, once either way.
      await tellOpened(env, id);
      return managed(env, current);
    }
    if (current.version !== version) activityConflict();
    // Another of the sender's opened since: 额度 is asked again, for it too.
    if (opened !== null && (await openedSoFar(env, row)) !== opened) {
      if (round >= OPENING_ROUNDS)
        throw new ActivityError(
          409,
          "POINTS_OPENING_BUSY",
          "你有别的红包正在同时开放。草稿已保存，可以再试一次。",
        );
      return openActivity(
        env,
        id,
        authorId,
        version,
        executionPolicy,
        openingExpectation,
        round + 1,
      );
    }
    const blocked = await openingBlockedReason(env, current);
    if (blocked)
      throw new ActivityError(
        409,
        blocked,
        blocked === "TIMED_DRAW_NOT_ENABLED"
          ? "限时开奖尚未启用，草稿已保存。"
          : blocked === "BALANCE_INSUFFICIENT"
            ? await insufficientMessage(env, authorId)
            : publicationMessages[blocked],
      );
    if (outOfShares(error))
      throw await outOfSharesError(
        env,
        openingTake(row, now, deadline - now),
        "草稿已保存。",
      );
    if (publicationMerchant) {
      const latestMerchant = await ownedMerchant(
        env,
        publicationMerchant.id,
        authorId,
      );
      if (latestMerchant.credentialVersion !== expectedCredentialVersion)
        activityConflict("商户的密钥刚换过，确认商户没问题后再开放一次。");
    }
    if (!timedCountdown && deadline <= Date.now())
      invalidActivity("截止时间必须晚于正式开放时间");
    if (timedCountdown && Date.now() + countdownMs > 8_640_000_000_000_000)
      invalidActivity("开奖时间超出有效范围");
    throw error;
  }
  await tellOpened(env, id);
  return getManagedActivity(env, id, authorId);
}
