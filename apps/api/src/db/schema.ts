import { relations, sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull().default("linux_do"),
    externalId: text("external_id").notNull(),
    username: text("username").notNull(),
    displayName: text("display_name").notNull(),
    emailCiphertext: text("email_ciphertext"),
    avatarUrl: text("avatar_url"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    lastLoginAt: integer("last_login_at", { mode: "timestamp_ms" }),
    /**
     * From LINUX DO Connect at each sign-in (docs/claim-scope-design.md
     * §2): 信任等级 0–4 and 禁言, as of profileSeenAt. Null until the first
     * sign-in that read them.
     */
    trustLevel: integer("trust_level"),
    silenced: integer("silenced", { mode: "boolean" }),
    profileSeenAt: integer("profile_seen_at", { mode: "timestamp_ms" }),
    /**
     * 排行榜 (docs/leaderboard-design.md §2): shown by name on each board,
     * as this person chose. Null is the default: 发出 shown, 领到 匿名.
     */
    rankSentVisible: integer("rank_sent_visible", { mode: "boolean" }),
    rankReceivedVisible: integer("rank_received_visible", { mode: "boolean" }),
  },
  (table) => [
    uniqueIndex("users_provider_external_id_unique").on(
      table.provider,
      table.externalId,
    ),
    // By name, as written (the 社区小程序's pictures) or in any case (转账,
    // 邀请, 领取范围): the name leads, so the planner takes these over
    // (provider, external_id), whose provider=? alone reads every user
    // (2026-11-10: six of every ten rows D1 read).
    index("users_username_idx").on(table.username, table.provider),
    index("users_lower_username_idx").on(
      sql`lower(${table.username})`,
      table.provider,
    ),
    index("users_created_idx").on(
      sql`${table.createdAt} DESC`,
      sql`${table.id} DESC`,
    ),
  ],
);

/**
 * 排行榜's snapshots (docs/leaderboard-design.md §3): each board's full
 * order as of `computedAt`, read for 5 minutes, worked out again when
 * someone opens it later. `entries` is JSON: [userId, amountMinor,
 * activities, claims][], best first. Two rows are no board: 'site' / 'days'
 * keeps 概览's days for the 站长 (admin/days.ts), and 'site' / 'ledger' its
 * last 对账 (balance/admin-ledger.ts).
 */
export const rankSnapshots = sqliteTable(
  "rank_snapshots",
  {
    board: text("board", { enum: ["sent", "received", "site"] }).notNull(),
    range: text("range", {
      enum: ["week", "all", "days", "ledger"],
    }).notNull(),
    computedAt: integer("computed_at").notNull(),
    entries: text("entries").notNull(),
  },
  (table) => [primaryKey({ columns: [table.board, table.range] })],
);

export const attemptRateLimits = sqliteTable("attempt_rate_limits", {
  id: text("id").primaryKey(),
  version: integer("version").notNull(),
  homeIntervalSeconds: integer("home_interval_seconds").notNull(),
  activityIntervalSeconds: integer("activity_interval_seconds").notNull(),
  updatedAt: integer("updated_at").notNull(),
  updatedByUserId: text("updated_by_user_id"),
});

export const attemptRateLimitChanges = sqliteTable(
  "attempt_rate_limit_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    previousHomeIntervalSeconds: integer(
      "previous_home_interval_seconds",
    ).notNull(),
    homeIntervalSeconds: integer("home_interval_seconds").notNull(),
    previousActivityIntervalSeconds: integer(
      "previous_activity_interval_seconds",
    ).notNull(),
    activityIntervalSeconds: integer("activity_interval_seconds").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("attempt_rate_limit_changes_time_idx").on(table.createdAt, table.id),
  ],
);

export const accountAttemptCooldowns = sqliteTable(
  "account_attempt_cooldowns",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    origin: text("origin", { enum: ["home", "activity"] }).notNull(),
    attemptId: text("attempt_id").notNull(),
    acceptedAt: integer("accepted_at").notNull(),
    nextAllowedAt: integer("next_allowed_at").notNull(),
  },
);

export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    csrfToken: text("csrf_token").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

export const oauthAttempts = sqliteTable(
  "oauth_attempts",
  {
    stateHash: text("state_hash").primaryKey(),
    cookieHash: text("cookie_hash").notNull(),
    returnTo: text("return_to").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("oauth_attempts_expires_at_idx").on(table.expiresAt)],
);

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const activities = sqliteTable(
  "activities",
  {
    id: text("id").primaryKey(),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    creationRequestId: text("creation_request_id").notNull(),
    creationDigest: text("creation_digest").notNull(),
    version: integer("version").notNull().default(1),
    title: text("title").notNull(),
    merchantId: text("merchant_id").references(() => merchants.id),
    paymentMode: text("payment_mode", { enum: ["simulation", "real"] }),
    /**
     * 商户直发 (merchant_id pays each claim) or 🐟额红包 (the author's 🐟额,
     * locked at opening; no merchant). docs/balance-design.md §14.
     */
    funding: text("funding", { enum: ["merchant", "balance", "points"] })
      .notNull()
      .default("merchant"),
    /**
     * 三方积分 (docs/third-party-points-design.md): the points system that
     * pays each claim, from the author's key for it; only with funding
     * 'points'.
     */
    pointsSystemId: text("points_system_id").references(
      (): AnySQLiteColumn => pointsSystems.id,
    ),
    /**
     * Why a 三方积分红包 ended on its own (§5): insufficient or key_invalid
     * from the issuer, key_removed, or retired; end_reason is then 'points'.
     */
    pointsStopReason: text("points_stop_reason"),
    rewardType: text("reward_type", { enum: ["text", "ldc"] })
      .notNull()
      .default("text"),
    forceDedicated: integer("force_dedicated", { mode: "boolean" }).notNull(),
    /** 代码判定: the sender's code judges each submission (activity_code). */
    participationMode: text("participation_mode", {
      enum: ["password", "direct", "code"],
    })
      .notNull()
      .default("password"),
    joinSquare: integer("join_square", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * 允许用令牌领 (docs/personal-token-design.md §8): whether a 个人令牌
     * may claim it, get its 附带网页认人 or land a 口令 on it. Its sender
     * changes it at any time, opened or not.
     */
    allowTokens: integer("allow_tokens", { mode: "boolean" })
      .notNull()
      .default(true),
    /**
     * 允许加注 (docs/raise-design.md): whether anyone signed in may add their
     * own 🐟 to it. Its sender changes it at any time, and may add without it.
     */
    allowRaise: integer("allow_raise", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * What its 加注 came to (raise-design §4.6), moved only together with the
     * next activity_raises row: how many, by how many people, 分 in all,
     * 份 added, and 分 added to each 份 of a 固定均分.
     */
    raiseCount: integer("raise_count").notNull().default(0),
    raisePeople: integer("raise_people").notNull().default(0),
    raisedMinor: integer("raised_minor").notNull().default(0),
    raisedShares: integer("raised_shares").notNull().default(0),
    raiseUnitMinor: integer("raise_unit_minor").notNull().default(0),
    /**
     * 发放失败转入🐟额 (docs/claim-convert-design.md): a share Credit finds
     * no account for goes into the claimant's 🐟额. Once opened it can be
     * turned on, never off.
     */
    convertToBalance: integer("convert_to_balance", { mode: "boolean" })
      .notNull()
      .default(false),
    topicId: text("topic_id"),
    postNumber: integer("post_number").notNull().default(1),
    deletedAt: integer("deleted_at"),
    allocation: text("allocation", {
      enum: ["sequential", "random"],
    }).notNull(),
    config: text("config").notNull(),
    totalCount: integer("total_count").notNull(),
    claimedCount: integer("claimed_count").notNull().default(0),
    registeredCount: integer("registered_count").notNull().default(0),
    drawState: text("draw_state", {
      enum: ["waiting", "settling", "completed", "empty"],
    }),
    drawClosedAt: integer("draw_closed_at"),
    drawReason: text("draw_reason", { enum: ["full", "deadline", "manual"] }),
    drawPublishedAt: integer("draw_published_at"),
    /**
     * 开奖证明 (docs/draw-proof-design.md): 2 when the random parts follow
     * v2, set at opening; null for fixed money and anything opened before.
     */
    randomVersion: integer("random_version"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    openedAt: integer("opened_at"),
    deadline: integer("deadline"),
    endedAt: integer("ended_at"),
    /**
     * stopped: a 代码判定红包's 停用 by the 站长; judge: its code ended it
     * (docs/judge-page-design.md §2 end); funds: its merchant's Credit
     * balance stayed short three days (docs/payout-stop-design.md §1).
     */
    endReason: text("end_reason", {
      enum: [
        "expired",
        "exhausted",
        "manual",
        "stopped",
        "judge",
        "points",
        "funds",
      ],
    }),
    archivedAt: integer("archived_at"),
    /**
     * 附带网页 (docs/attached-page-design.md) the 站长 stopped: when and by
     * whom; the page is no longer shown. Never undone.
     */
    pageStoppedAt: integer("page_stopped_at"),
    pageStoppedByUserId: text("page_stopped_by_user_id").references(
      () => users.id,
    ),
    /**
     * 定时开放 (docs/scheduled-opening-design.md): a draft its ActivityDO
     * opens at this time; cleared when it opens or the timing is taken back.
     */
    scheduledOpenAt: integer("scheduled_open_at"),
    /** The last timing that could not open it: when, and why in words. */
    scheduleFailedAt: integer("schedule_failed_at"),
    scheduleFailure: text("schedule_failure"),
  },
  (table) => [
    uniqueIndex("activities_author_request_unique").on(
      table.authorId,
      table.creationRequestId,
    ),
    index("activities_author_created_idx").on(
      table.authorId,
      table.createdAt,
      table.id,
    ),
    index("activities_deadline_idx").on(table.deadline),
    // The lifecycle sweep's candidates (sweep 2026-11-21, B8): the 红包
    // running now, and those ended but not yet archived, so a run reads
    // these and not every 红包 ever sent.
    index("activities_running_idx")
      .on(table.id)
      .where(
        sql`${table.rewardType} = 'ldc' AND ${table.deletedAt} IS NULL AND ${table.openedAt} IS NOT NULL AND ${table.endedAt} IS NULL`,
      ),
    index("activities_unarchived_idx")
      .on(table.endedAt)
      .where(
        sql`${table.rewardType} = 'ldc' AND ${table.deletedAt} IS NULL AND ${table.openedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.archivedAt} IS NULL`,
      ),
    index("activities_topic_idx").on(table.topicId),
    // 操作记录 (admin/audit.ts): the few whose 附带网页 the 站长 stopped.
    index("activities_page_stopped_idx")
      .on(table.pageStoppedAt, table.id)
      .where(sql`${table.pageStoppedAt} IS NOT NULL`),
    index("activities_admin_created_idx")
      .on(sql`${table.createdAt} DESC`, sql`${table.id} DESC`)
      .where(sql`${table.deletedAt} IS NULL`),
    index("activities_reply_opened_idx")
      .on(
        table.topicId,
        table.postNumber,
        sql`${table.openedAt} DESC`,
        sql`${table.id} DESC`,
      )
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.archivedAt} IS NULL AND ${table.openedAt} IS NOT NULL`,
      ),
    // 三方积分's 发放记录 by 红包 (third-party-points §7): one system's
    // opened 红包, newest first.
    index("activities_points_opened_idx")
      .on(
        table.pointsSystemId,
        sql`${table.openedAt} DESC`,
        sql`${table.id} DESC`,
      )
      .where(
        sql`${table.pointsSystemId} IS NOT NULL AND ${table.openedAt} IS NOT NULL`,
      ),
    // 即将开放 on the 红包广场: drafts with a time, nearest first.
    index("activities_scheduled_idx")
      .on(table.scheduledOpenAt, table.id)
      .where(sql`${table.scheduledOpenAt} IS NOT NULL`),
    index("activities_square_opened_idx")
      .on(table.joinSquare, sql`${table.openedAt} DESC`, sql`${table.id} DESC`)
      .where(
        sql`${table.archivedAt} IS NULL AND ${table.openedAt} IS NOT NULL`,
      ),
    index("activities_topic_opened_idx")
      .on(table.topicId, sql`${table.openedAt} DESC`, sql`${table.id} DESC`)
      .where(
        sql`${table.archivedAt} IS NULL AND ${table.openedAt} IS NOT NULL`,
      ),
    check(
      "activities_payment_mode_valid",
      sql`${table.paymentMode} IS NULL OR ${table.paymentMode} IN ('simulation','real')`,
    ),
    check(
      "activities_ldc_payment_mode",
      sql`${table.rewardType} != 'ldc' OR ${table.paymentMode} IS NOT NULL`,
    ),
  ],
);

export const globalRedemptions = sqliteTable(
  "global_redemptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    submissionId: text("submission_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    passwordDigest: text("password_digest").notNull(),
    candidateIds: text("candidate_ids").notNull(),
    claimSubmissionId: text("claim_submission_id").notNull(),
    selectedActivityId: text("selected_activity_id"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("global_redemptions_user_submission_unique").on(
      table.userId,
      table.submissionId,
    ),
    index("global_redemptions_user_time_idx").on(table.userId, table.createdAt),
  ],
);

export const activityPasswords = sqliteTable(
  "activity_passwords",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    digest: text("digest").notNull(),
    ciphertext: text("ciphertext").notNull(),
    position: integer("position").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("activity_passwords_activity_digest_unique").on(
      table.activityId,
      table.digest,
    ),
    index("activity_passwords_digest_idx").on(table.digest),
  ],
);

export const rewardInventory = sqliteTable(
  "reward_inventory",
  {
    id: text("id").notNull(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    position: integer("position").notNull(),
    kind: text("kind", { enum: ["text", "ldc"] })
      .notNull()
      .default("text"),
    ciphertext: text("ciphertext"),
    amountMinor: integer("amount_minor"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    check(
      "reward_inventory_content",
      sql`(${table.kind} = 'text' AND ${table.ciphertext} IS NOT NULL AND ${table.amountMinor} IS NULL) OR (${table.kind} = 'ldc' AND ${table.ciphertext} IS NULL AND ${table.amountMinor} IS NOT NULL AND typeof(${table.amountMinor}) = 'integer' AND ${table.amountMinor} > 0 AND ${table.amountMinor} <= 9007199254740991)`,
    ),
    primaryKey({ columns: [table.activityId, table.id] }),
    uniqueIndex("text_inventory_activity_position_unique").on(
      table.activityId,
      table.position,
    ),
  ],
);

export const claims = sqliteTable(
  "claims",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    inventoryId: text("inventory_id").notNull(),
    passwordId: text("password_id").references(() => activityPasswords.id),
    claimedAt: integer("claimed_at").notNull(),
    /**
     * Where it was taken: "mini" in the forum's mini app, "token" with a
     * 个人令牌 (shown on the 名单); null on 红包站.
     */
    via: text("via", { enum: ["mini", "token"] }),
  },
  (table) => [
    foreignKey({
      columns: [table.activityId, table.inventoryId],
      foreignColumns: [rewardInventory.activityId, rewardInventory.id],
    }),
    uniqueIndex("claims_activity_user_unique").on(
      table.activityId,
      table.userId,
    ),
    uniqueIndex("claims_activity_inventory_unique").on(
      table.activityId,
      table.inventoryId,
    ),
    index("claims_user_time_idx").on(table.userId, table.claimedAt, table.id),
    index("claims_activity_time_idx").on(
      table.activityId,
      table.claimedAt,
      table.id,
    ),
  ],
);

export const redemptionSubmissions = sqliteTable(
  "redemption_submissions",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    submissionId: text("submission_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    participationMode: text("participation_mode", {
      enum: ["password", "direct", "code"],
    })
      .notNull()
      .default("password"),
    outcome: text("outcome", {
      enum: [
        "pending",
        "incorrect",
        "draft",
        "ended",
        "archived",
        "claimed",
        "already_claimed",
        "solved",
        "registered",
        "already_registered",
        "cancelled",
      ],
    }).notNull(),
    purpose: text("purpose", { enum: ["claim", "solve", "register"] })
      .notNull()
      .default("claim"),
    matchedPasswordId: text("matched_password_id").references(
      () => activityPasswords.id,
    ),
    claimId: text("claim_id").references(() => claims.id),
    registrationId: text("registration_id").references(
      () => activityRegistrations.id,
    ),
    createdAt: integer("created_at").notNull(),
    validatedAt: integer("validated_at"),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    uniqueIndex("redemption_submissions_user_key_unique").on(
      table.userId,
      table.submissionId,
    ),
    index("redemption_submissions_rate_idx").on(
      table.activityId,
      table.userId,
      table.validatedAt,
    ),
    index("redemption_submissions_pending_idx").on(
      table.outcome,
      table.activityId,
      table.createdAt,
      table.id,
    ),
    index("redemption_submissions_solved_idx").on(
      table.activityId,
      table.userId,
      table.purpose,
      table.outcome,
      table.matchedPasswordId,
    ),
  ],
);

/** Participation is not a claim: losing entries never require a reward or payment. */
export const activityRegistrations = sqliteTable(
  "activity_registrations",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    passwordId: text("password_id").references(() => activityPasswords.id),
    ordinal: integer("ordinal").notNull(),
    recipientId: text("recipient_id").notNull(),
    registeredAt: integer("registered_at").notNull(),
    /**
     * Where they signed up: "mini" in the forum's mini app, "token" with a
     * 个人令牌; null on 红包站.
     */
    via: text("via", { enum: ["mini", "token"] }),
  },
  (table) => [
    uniqueIndex("activity_registrations_user_unique").on(
      table.activityId,
      table.userId,
    ),
    uniqueIndex("activity_registrations_ordinal_unique").on(
      table.activityId,
      table.ordinal,
    ),
    index("activity_registrations_user_time_idx").on(
      table.userId,
      table.registeredAt,
      table.id,
    ),
    // A draw's 报名名单 and the five faces over it, in its own order, read
    // a page at a time and not every sign-up sorted (sweep 2026-11-21).
    index("activity_registrations_activity_time_idx").on(
      table.activityId,
      table.registeredAt,
      table.id,
    ),
    check(
      "activity_registrations_ordinal_positive",
      sql`typeof(${table.ordinal})='integer' AND ${table.ordinal}>0 AND ${table.ordinal}<=9007199254740991`,
    ),
  ],
);

/** A saved plan survives restarts and cannot be redrawn after publication failures. */
export const activityDrawPlans = sqliteTable(
  "activity_draw_plans",
  {
    activityId: text("activity_id")
      .primaryKey()
      .references(() => activities.id),
    participantCount: integer("participant_count").notNull(),
    payload: text("payload").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    check(
      "activity_draw_plans_count_valid",
      sql`typeof(${table.participantCount})='integer' AND ${table.participantCount}>=0 AND ${table.participantCount}<=9007199254740991`,
    ),
  ],
);

/**
 * 开奖证明 v2: what a 限时开奖 was drawn from (a drand round after closing and
 * the frozen roster), or a 拼手气's sealed secret. Written once, never deleted.
 */
export const activityRandomProofs = sqliteTable(
  "activity_random_proofs",
  {
    activityId: text("activity_id")
      .primaryKey()
      .references(() => activities.id),
    kind: text("kind", { enum: ["draw", "queue"] }).notNull(),
    version: integer("version").notNull(),
    round: integer("round"),
    roundAt: integer("round_at"),
    rosterHash: text("roster_hash"),
    rosterCount: integer("roster_count"),
    randomness: text("randomness"),
    signature: text("signature"),
    seed: text("seed"),
    fetchedAt: integer("fetched_at"),
    commitment: text("commitment"),
    secretCiphertext: text("secret_ciphertext"),
    secret: text("secret"),
    revealedAt: integer("revealed_at"),
    createdAt: integer("created_at").notNull(),
    /**
     * A raised 限时开奖's 加注指纹 and how many 加注 it covers (raise-design
     * §4.7): with them the proof is v3, though `version` stays 2.
     */
    raiseHash: text("raise_hash"),
    raiseCount: integer("raise_count"),
  },
  (table) => [
    check(
      "activity_random_proofs_shape",
      sql`${table.version} = 2 AND ((${table.kind} = 'draw' AND typeof(${table.round}) = 'integer' AND ${table.round} > 0
        AND typeof(${table.roundAt}) = 'integer' AND length(${table.rosterHash}) = 64
        AND typeof(${table.rosterCount}) = 'integer' AND ${table.rosterCount} >= 0
        AND ${table.commitment} IS NULL AND ${table.secretCiphertext} IS NULL AND ${table.secret} IS NULL AND ${table.revealedAt} IS NULL
        AND ((${table.randomness} IS NULL AND ${table.signature} IS NULL AND ${table.seed} IS NULL AND ${table.fetchedAt} IS NULL)
          OR (length(${table.randomness}) = 64 AND length(${table.signature}) = 96 AND length(${table.seed}) = 64 AND ${table.fetchedAt} IS NOT NULL)))
      OR (${table.kind} = 'queue' AND length(${table.commitment}) = 64 AND ${table.secretCiphertext} IS NOT NULL
        AND ${table.round} IS NULL AND ${table.roundAt} IS NULL AND ${table.rosterHash} IS NULL AND ${table.rosterCount} IS NULL
        AND ${table.randomness} IS NULL AND ${table.signature} IS NULL AND ${table.seed} IS NULL AND ${table.fetchedAt} IS NULL
        AND ((${table.secret} IS NULL AND ${table.revealedAt} IS NULL) OR (length(${table.secret}) = 64 AND ${table.revealedAt} IS NOT NULL))))`,
    ),
  ],
);

/**
 * 加注 (docs/raise-design.md §4.2): 🐟 someone added to an opened 🐟额红包,
 * onto its unclaimed 份 (amount) or as new ones at the end (shares). Only
 * appended; a batch's secret is written once, after the 红包 ends. The row
 * whose seq is the 红包's raise_count + 1 is the one being added: it takes
 * effect as the same batch moves raise_count on to it.
 */
export const activityRaises = sqliteTable(
  "activity_raises",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** Which 加注 of this 红包 it is, from 1. */
    seq: integer("seq").notNull(),
    kind: text("kind", { enum: ["amount", "shares"] }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    /** 份 added; 0 for an amount. */
    shareCount: integer("share_count").notNull(),
    /** An amount onto a 固定均分: 分 added to each unclaimed 份. */
    unitMinor: integer("unit_minor"),
    /** 份 claimed and 份 in all as it was made. */
    claimedBefore: integer("claimed_before").notNull(),
    totalBefore: integer("total_before").notNull(),
    /** New 份 of a 自定义金额: each one's 分 as entered, a JSON array. */
    amounts: text("amounts"),
    /** New 份 of a sealed queue: this batch's own 封存值 and secret. */
    commitment: text("commitment"),
    secretCiphertext: text("secret_ciphertext"),
    secret: text("secret"),
    revealedAt: integer("revealed_at"),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    /** Later than every claim of this 红包 before it. */
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("activity_raises_activity_seq_unique").on(
      table.activityId,
      table.seq,
    ),
    uniqueIndex("activity_raises_request_unique").on(
      table.userId,
      table.requestId,
    ),
    index("activity_raises_activity_user_idx").on(
      table.activityId,
      table.userId,
    ),
    index("activity_raises_user_time_idx").on(
      table.userId,
      table.createdAt,
      table.id,
    ),
    check(
      "activity_raises_valid",
      sql`typeof(${table.seq}) = 'integer' AND ${table.seq} BETWEEN 1 AND 100
        AND typeof(${table.amountMinor}) = 'integer' AND ${table.amountMinor} >= 100
        AND typeof(${table.shareCount}) = 'integer' AND ${table.claimedBefore} >= 0 AND ${table.totalBefore} >= 1
        AND ((${table.kind} = 'amount' AND ${table.shareCount} = 0 AND (${table.unitMinor} IS NULL OR ${table.unitMinor} >= 1) AND ${table.amounts} IS NULL
            AND ${table.commitment} IS NULL AND ${table.secretCiphertext} IS NULL AND ${table.secret} IS NULL AND ${table.revealedAt} IS NULL)
          OR (${table.kind} = 'shares' AND ${table.shareCount} BETWEEN 1 AND 1000 AND ${table.unitMinor} IS NULL
            AND ((${table.commitment} IS NULL AND ${table.secretCiphertext} IS NULL AND ${table.secret} IS NULL AND ${table.revealedAt} IS NULL)
              OR (${table.commitment} IS NOT NULL AND length(${table.commitment}) = 64 AND ${table.secretCiphertext} IS NOT NULL
                AND ((${table.secret} IS NULL AND ${table.revealedAt} IS NULL)
                  OR (${table.secret} IS NOT NULL AND length(${table.secret}) = 64 AND ${table.revealedAt} IS NOT NULL))))))`,
    ),
  ],
);

export const attemptEvents = sqliteTable(
  "attempt_events",
  {
    id: text("id").primaryKey(),
    submissionRowId: text("submission_row_id")
      .notNull()
      .references(() => redemptionSubmissions.id),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    ciphertext: text("ciphertext").notNull(),
    digest: text("digest").notNull(),
    matched: integer("matched", { mode: "boolean" }).notNull(),
    matchedPasswordId: text("matched_password_id").references(
      () => activityPasswords.id,
    ),
    validatedAt: integer("validated_at").notNull(),
    claimId: text("claim_id").references(() => claims.id),
  },
  (table) => [
    uniqueIndex("attempt_events_submission_unique").on(table.submissionRowId),
    uniqueIndex("attempt_events_claim_unique").on(table.claimId),
    index("attempt_events_activity_digest_idx").on(
      table.activityId,
      table.digest,
    ),
    index("attempt_events_activity_user_idx").on(
      table.activityId,
      table.userId,
    ),
  ],
);

export const merchants = sqliteTable(
  "merchants",
  {
    id: text("id").primaryKey(),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    clientId: text("client_id").notNull(),
    label: text("label").notNull(),
    usageStatus: text("usage_status", { enum: ["current", "legacy"] })
      .notNull()
      .default("current"),
    mode: text("mode", { enum: ["simulation", "real"] })
      .notNull()
      .default("simulation"),
    /** An author's own app, or the 🐟额 platform app (balance/platform-app.ts). */
    kind: text("kind", { enum: ["author", "platform"] })
      .notNull()
      .default("author"),
    version: integer("version").notNull().default(1),
    credentialVersion: integer("credential_version").notNull().default(1),
    pausedReason: text("paused_reason"),
    /**
     * Its Credit balance ran short: when the wait began, the first 余额不足
     * after its last payment through (docs/payout-stop-design.md §7). Kept
     * by the payments job; three days on, its unsent payments stop.
     */
    fundsWaitSince: integer("funds_wait_since"),
    /** The wait its sender was told of (the 奖励发放暂停 私信), once each. */
    fundsNoticedAt: integer("funds_noticed_at"),
    /**
     * Credit's daily limit refused one of its payments today
     * (docs/payout-cap-design.md §2): until when (just past Beijing
     * midnight), the smallest amount refused, and how many were. Before
     * then it tries only payments under that amount, a few more at most.
     */
    quotaUntil: integer("quota_until"),
    quotaBelow: integer("quota_below"),
    quotaRefusals: integer("quota_refusals").notNull().default(0),
    recoveryScannedAt: integer("recovery_scanned_at").notNull().default(0),
    manualCheckAt: integer("manual_check_at"),
    activeTaskId: text("active_task_id"),
    leaseToken: text("lease_token"),
    leaseUntil: integer("lease_until"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("merchants_client_unique").on(table.clientId),
    // The payments job's each-minute look (payments/funds-stop.ts).
    index("merchants_funds_wait_idx")
      .on(table.fundsWaitSince)
      .where(sql`${table.fundsWaitSince} IS NOT NULL`),
    uniqueIndex("merchants_author_current_unique")
      .on(table.authorId)
      .where(
        sql`${table.usageStatus} = 'current' AND ${table.kind} = 'author'`,
      ),
    uniqueIndex("merchants_platform_current_unique")
      .on(table.kind)
      .where(
        sql`${table.usageStatus} = 'current' AND ${table.kind} = 'platform'`,
      ),
    uniqueIndex("merchants_author_request_unique").on(
      table.authorId,
      table.requestId,
    ),
    index("merchants_author_created_idx").on(
      table.authorId,
      table.createdAt,
      table.id,
    ),
    check("merchants_mode_valid", sql`${table.mode} IN ('simulation','real')`),
    check(
      "merchants_usage_valid",
      sql`${table.usageStatus} IN ('current','legacy')`,
    ),
  ],
);

export const merchantCredentials = sqliteTable(
  "merchant_credentials",
  {
    id: text("id").primaryKey(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull().default(""),
    version: integer("version").notNull(),
    ciphertext: text("ciphertext").notNull(),
    verificationStatus: text("verification_status", {
      enum: ["unverified", "checking", "passed", "rejected", "unavailable"],
    })
      .notNull()
      .default("unverified"),
    verificationToken: text("verification_token"),
    verificationStartedAt: integer("verification_started_at"),
    verificationCheckedAt: integer("verification_checked_at"),
    verificationNextAt: integer("verification_next_at"),
    verificationReason: text("verification_reason"),
    verificationHttpStatus: integer("verification_http_status"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("merchant_credentials_version_unique").on(
      table.merchantId,
      table.version,
    ),
  ],
);

export const paymentAcceptances = sqliteTable(
  "payment_acceptances",
  {
    id: text("id").primaryKey(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    businessNo: text("business_no").notNull(),
    recipientId: text("recipient_id").notNull(),
    recipientUsername: text("recipient_username").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    sendConsumedAt: integer("send_consumed_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("payment_acceptances_business_unique").on(
      table.clientId,
      table.businessNo,
    ),
    check(
      "payment_acceptances_amount_positive",
      sql`typeof(${table.amountMinor}) = 'integer' AND ${table.amountMinor} > 0 AND ${table.amountMinor} <= 9007199254740991`,
    ),
  ],
);

/**
 * 发放失败转入🐟额 (docs/claim-convert-design.md §5.1): a claim whose payment
 * Credit found no account for, paid to the 站长's Credit account instead and
 * credited to the claimant in 🐟. At most one for a claim. `direct` when the
 * 红包's author is the 站长: no payment, credited at once.
 */
export const claimConversions = sqliteTable(
  "claim_conversions",
  {
    id: text("id").primaryKey(),
    claimId: text("claim_id")
      .notNull()
      .references(() => claims.id),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    /** The claimant, who gets the 🐟. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** The payment Credit refused. */
    taskId: text("task_id")
      .notNull()
      .references((): AnySQLiteColumn => paymentTasks.id),
    via: text("via", { enum: ["payment", "direct"] }).notNull(),
    /** The claimant's button, 15 minutes over, or the resend refused again. */
    triggeredBy: text("triggered_by", {
      enum: ["claimant", "lapse", "refused"],
    }).notNull(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    businessNo: text("business_no").notNull(),
    /** The 站长 and their Credit identity as it was made. */
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => users.id),
    recipientId: text("recipient_id").notNull(),
    recipientUsername: text("recipient_username").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    feePercent: integer("fee_percent").notNull(),
    feeMinor: integer("fee_minor").notNull(),
    creditMinor: integer("credit_minor").notNull(),
    settingsVersion: integer("settings_version").notNull(),
    status: text("status", { enum: ["sending", "done", "failed"] }).notNull(),
    /** The send_block_reason its payment ended with. */
    failureReason: text("failure_reason"),
    createdAt: integer("created_at").notNull(),
    creditedAt: integer("credited_at"),
    failedAt: integer("failed_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("claim_conversions_claim_unique").on(table.claimId),
    uniqueIndex("claim_conversions_task_unique").on(table.taskId),
    index("claim_conversions_user_credited_idx")
      .on(table.userId, table.creditedAt, table.id)
      .where(sql`${table.status} = 'done'`),
    index("claim_conversions_status_time_idx").on(
      table.status,
      table.updatedAt,
    ),
    check(
      "claim_conversions_kind_valid",
      sql`${table.via} IN ('payment','direct') AND ${table.triggeredBy} IN ('claimant','lapse','refused') AND ${table.status} IN ('sending','done','failed')`,
    ),
    check(
      "claim_conversions_money_valid",
      sql`${table.amountMinor} > 0 AND ${table.creditMinor} > 0 AND ${table.feeMinor} >= 0 AND ${table.amountMinor} = ${table.creditMinor} + ${table.feeMinor} AND ${table.feePercent} BETWEEN 0 AND 50`,
    ),
    check(
      "claim_conversions_times_valid",
      sql`(${table.status} = 'done') = (${table.creditedAt} IS NOT NULL) AND (${table.status} = 'failed') = (${table.failedAt} IS NOT NULL)`,
    ),
  ],
);

export const paymentTasks = sqliteTable(
  "payment_tasks",
  {
    id: text("id").primaryKey(),
    claimId: text("claim_id").references(() => claims.id),
    source: text("source", { enum: ["claim", "acceptance", "withdrawal"] })
      .notNull()
      .default("claim"),
    acceptanceId: text("acceptance_id").references(() => paymentAcceptances.id),
    /** A 🐟额 转出, sent by the platform app (docs/balance-design.md §5). */
    withdrawalId: text("withdrawal_id").references(
      (): AnySQLiteColumn => balanceWithdrawals.id,
    ),
    /**
     * 转入付款 (docs/claim-convert-design.md §4): the claim's second payment,
     * sent to the 站长 instead, whose 🐟 the claimant gets.
     */
    conversionId: text("conversion_id").references(
      (): AnySQLiteColumn => claimConversions.id,
    ),
    /** When a conversion took this payment's place; it ended failed, unsent. */
    supersededAt: integer("superseded_at"),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    businessNo: text("business_no").notNull(),
    recipientId: text("recipient_id").notNull(),
    recipientUsername: text("recipient_username"),
    amountMinor: integer("amount_minor").notNull(),
    mode: text("mode", { enum: ["simulation", "real"] }).notNull(),
    status: text("status", {
      enum: [
        "pending",
        "sending",
        "reconciling",
        "waiting",
        "confirmed",
        "attention",
        // 未发出: a 转出 Credit turned down for good, with no order made.
        "failed",
      ],
    })
      .notNull()
      .default("pending"),
    reason: text("reason"),
    externalOrderId: text("external_order_id"),
    attemptCount: integer("attempt_count").notNull().default(0),
    reconciliationCount: integer("reconciliation_count").notNull().default(0),
    unknownOutcome: integer("unknown_outcome", { mode: "boolean" })
      .notNull()
      .default(false),
    nextRunAt: integer("next_run_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    confirmedAt: integer("confirmed_at"),
    sendAcknowledgedAt: integer("send_acknowledged_at"),
    recoveryPolicy: text("recovery_policy", {
      enum: ["claim_same_order_v1", "withdrawal_same_order_v1"],
    }),
    parameterDigest: text("parameter_digest"),
    firstSendAt: integer("first_send_at"),
    nextAction: text("next_action", { enum: ["query", "send", "none"] })
      .notNull()
      .default("query"),
    nextSendAt: integer("next_send_at"),
    nextQueryAt: integer("next_query_at"),
    sendBackoffCount: integer("send_backoff_count").notNull().default(0),
    queryBackoffCount: integer("query_backoff_count").notNull().default(0),
    sendBlockReason: text("send_block_reason"),
    orderObservedAt: integer("order_observed_at"),
    orderEvidence: text("order_evidence", {
      enum: ["receipt", "query", "duplicate"],
    }),
    queriedSendCount: integer("queried_send_count"),
    recoveryVersion: integer("recovery_version").notNull().default(0),
    queriedRecoveryVersion: integer("queried_recovery_version"),
    queryRetryAfterAt: integer("query_retry_after_at"),
    /**
     * Since when it no longer holds up its merchant's line, its result still
     * unknown (payments/aside.ts); null for every other payment.
     */
    setAsideAt: integer("set_aside_at"),
  },
  (table) => [
    /** A claim has one payment that counts; see payments/current.ts. */
    uniqueIndex("payment_tasks_claim_current_unique")
      .on(table.claimId)
      .where(sql`${table.supersededAt} IS NULL`),
    /** The partial one above serves only reads that ask for superseded_at IS NULL. */
    index("payment_tasks_claim_idx").on(table.claimId),
    uniqueIndex("payment_tasks_conversion_unique")
      .on(table.conversionId)
      .where(sql`${table.conversionId} IS NOT NULL`),
    uniqueIndex("payment_tasks_acceptance_unique").on(table.acceptanceId),
    uniqueIndex("payment_tasks_withdrawal_unique").on(table.withdrawalId),
    check(
      "payment_tasks_source_valid",
      sql`(${table.source} = 'claim' AND ${table.claimId} IS NOT NULL AND ${table.acceptanceId} IS NULL AND ${table.withdrawalId} IS NULL) OR (${table.source} = 'acceptance' AND ${table.claimId} IS NULL AND ${table.acceptanceId} IS NOT NULL AND ${table.withdrawalId} IS NULL AND ${table.mode} = 'real') OR (${table.source} = 'withdrawal' AND ${table.claimId} IS NULL AND ${table.acceptanceId} IS NULL AND ${table.withdrawalId} IS NOT NULL AND ${table.mode} = 'real')`,
    ),
    uniqueIndex("payment_tasks_business_unique").on(
      table.clientId,
      table.businessNo,
    ),
    index("payment_tasks_due_idx").on(table.status, table.nextRunAt),
    // 网站管理's search by Credit 订单号. Not unique: nothing promises that.
    index("payment_tasks_external_order_idx")
      .on(table.externalOrderId)
      .where(sql`${table.externalOrderId} IS NOT NULL`),
    index("payment_tasks_merchant_active_order_idx")
      .on(table.merchantId, table.createdAt, table.id)
      .where(
        sql`${table.status} IN ('pending','waiting','reconciling','sending')`,
      ),
    // The few set aside (payments/aside.ts), which every step of a line asks
    // for: nothing is read where there are none.
    index("payment_tasks_merchant_aside_idx")
      .on(table.merchantId, table.createdAt, table.id)
      .where(
        sql`${table.setAsideAt} IS NOT NULL AND ${table.status} IN ('pending','waiting','reconciling','sending')`,
      ),
    // A merchant's open payments under another Client ID than its own
    // (payments/identity.ts): found without walking all of its open ones.
    index("payment_tasks_merchant_open_client_idx")
      .on(table.merchantId, table.clientId)
      .where(sql`${table.status} NOT IN ('confirmed','failed')`),
    index("payment_tasks_merchant_time_idx").on(
      table.merchantId,
      table.createdAt,
      table.id,
    ),
    index("payment_tasks_admin_time_idx").on(
      sql`${table.createdAt} DESC`,
      sql`${table.id} DESC`,
    ),
    index("payment_tasks_admin_status_time_idx").on(
      table.status,
      sql`${table.createdAt} DESC`,
      sql`${table.id} DESC`,
    ),
    index("payment_tasks_admin_mode_status_time_idx").on(
      table.mode,
      table.status,
      sql`${table.createdAt} DESC`,
      sql`${table.id} DESC`,
    ),
    /** Whether someone was ever paid here (docs/ldc-verify-design.md §1). */
    index("payment_tasks_recipient_status_idx").on(
      table.recipientId,
      table.status,
    ),
    check(
      "payment_tasks_mode_valid",
      sql`${table.mode} IN ('simulation','real')`,
    ),
    check(
      "payment_tasks_recipient_snapshot",
      sql`(${table.mode} = 'simulation' AND ${table.recipientId} LIKE 'simulation:%') OR (${table.mode} = 'real' AND ${table.recipientUsername} IS NOT NULL AND length(${table.recipientUsername}) > 0 AND ${table.recipientId} GLOB '[1-9]*' AND ${table.recipientId} NOT GLOB '*[^0-9]*' AND length(${table.recipientId}) <= 20)`,
    ),
    check(
      "payment_tasks_amount_positive",
      sql`typeof(${table.amountMinor}) = 'integer' AND ${table.amountMinor} > 0 AND ${table.amountMinor} <= 9007199254740991`,
    ),
  ],
);

export const paymentAttempts = sqliteTable(
  "payment_attempts",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => paymentTasks.id),
    token: text("token").notNull(),
    operation: text("operation", { enum: ["send", "query"] }).notNull(),
    outcome: text("outcome", {
      enum: ["started", "succeeded", "rejected", "unknown"],
    }).notNull(),
    reason: text("reason"),
    clientId: text("client_id"),
    identityCorrectionVersion: integer("identity_correction_version")
      .notNull()
      .default(0),
    noOrderEvidence: text("no_order_evidence", {
      enum: ["protocol_rejection_v1"],
    }),
    credentialVersion: integer("credential_version").notNull(),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    httpStatus: integer("http_status"),
    purpose: text("purpose", { enum: ["recovery", "probe"] })
      .notNull()
      .default("recovery"),
    diagnosticCiphertext: text("diagnostic_ciphertext"),
    recipientUsername: text("recipient_username"),
    parameterDigest: text("parameter_digest"),
  },
  (table) => [
    index("payment_attempts_task_time_idx").on(table.taskId, table.startedAt),
  ],
);

export const paymentRetryGrants = sqliteTable(
  "payment_retry_grants",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => paymentTasks.id),
    policy: text("policy", { enum: ["same_order_v1"] })
      .notNull()
      .default("same_order_v1"),
    parameterDigest: text("parameter_digest").notNull(),
    maxAdditionalSends: integer("max_additional_sends").notNull().default(5),
    usedAdditionalSends: integer("used_additional_sends").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    revokedAt: integer("revoked_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    check(
      "payment_retry_grants_policy_valid",
      sql`${table.policy} = 'same_order_v1'`,
    ),
    check(
      "payment_retry_grants_budget_valid",
      sql`${table.maxAdditionalSends} BETWEEN 1 AND 5 AND ${table.usedAdditionalSends} BETWEEN 0 AND ${table.maxAdditionalSends}`,
    ),
    check(
      "payment_retry_grants_expiry_valid",
      sql`${table.expiresAt} > ${table.createdAt} AND ${table.expiresAt} <= ${table.createdAt} + 86400000`,
    ),
  ],
);

export const paymentUsernameCorrections = sqliteTable(
  "payment_username_corrections",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => paymentTasks.id),
    originalUsername: text("original_username").notNull(),
    correctedUsername: text("corrected_username").notNull(),
    originalParameterDigest: text("original_parameter_digest").notNull(),
    correctedParameterDigest: text("corrected_parameter_digest").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    check(
      "payment_username_corrections_case_only",
      sql`${table.originalUsername} != ${table.correctedUsername} AND lower(${table.originalUsername}) = lower(${table.correctedUsername}) AND length(${table.correctedUsername}) BETWEEN 1 AND 255 AND ${table.correctedUsername} NOT GLOB '*[^A-Za-z0-9_-]*'`,
    ),
    check(
      "payment_username_corrections_digest_valid",
      sql`length(${table.originalParameterDigest}) = 64 AND ${table.originalParameterDigest} NOT GLOB '*[^0-9a-f]*' AND length(${table.correctedParameterDigest}) = 64 AND ${table.correctedParameterDigest} NOT GLOB '*[^0-9a-f]*' AND ${table.originalParameterDigest} != ${table.correctedParameterDigest}`,
    ),
  ],
);

export const paymentDuplicateProbes = sqliteTable(
  "payment_duplicate_probes",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => paymentTasks.id),
    baselineExternalOrderId: text("baseline_external_order_id").notNull(),
    parameterDigest: text("parameter_digest").notNull(),
    status: text("status", {
      enum: [
        "pending",
        "sending",
        "reconciling",
        "awaiting_evidence",
        "passed",
        "inconclusive",
        "conflict",
      ],
    })
      .notNull()
      .default("pending"),
    permitConsumedAt: integer("permit_consumed_at"),
    nextRunAt: integer("next_run_at").notNull(),
    queryCount: integer("query_count").notNull().default(0),
    reason: text("reason"),
    httpStatus: integer("http_status"),
    protocolVerifiedAt: integer("protocol_verified_at"),
    backendVerifiedAt: integer("backend_verified_at"),
    backendEvidenceDigest: text("backend_evidence_digest"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("payment_duplicate_probes_due_idx").on(table.status, table.nextRunAt),
    check(
      "payment_duplicate_probes_status_valid",
      sql`${table.status} IN ('pending','sending','reconciling','awaiting_evidence','passed','inconclusive','conflict')`,
    ),
    check(
      "payment_duplicate_probes_pass_evidence",
      sql`${table.status} != 'passed' OR (${table.protocolVerifiedAt} IS NOT NULL AND ${table.backendVerifiedAt} IS NOT NULL AND ${table.permitConsumedAt} IS NOT NULL)`,
    ),
  ],
);

export const paymentOutbox = sqliteTable(
  "payment_outbox",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => paymentTasks.id),
    createdAt: integer("created_at").notNull(),
    deliveredAt: integer("delivered_at"),
  },
  (table) => [
    uniqueIndex("payment_outbox_task_unique").on(table.taskId),
    index("payment_outbox_delivery_idx").on(table.deliveredAt, table.createdAt),
  ],
);

export const simulationControls = sqliteTable("simulation_controls", {
  merchantId: text("merchant_id")
    .primaryKey()
    .references(() => merchants.id),
  scenario: text("scenario", {
    enum: [
      "normal",
      "response_lost",
      "query_delayed",
      "query_unavailable",
      "insufficient_funds",
      "daily_limit",
      "invalid_credentials",
      "conflict",
      "no_recipient",
    ],
  })
    .notNull()
    .default("normal"),
  updatedAt: integer("updated_at").notNull(),
});

export const simulationOrders = sqliteTable(
  "simulation_orders",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(),
    businessNo: text("business_no").notNull(),
    recipientId: text("recipient_id").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    visibleAt: integer("visible_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("simulation_orders_business_unique").on(
      table.clientId,
      table.businessNo,
    ),
  ],
);

export const platformControls = sqliteTable(
  "platform_controls",
  {
    id: text("id").primaryKey(),
    version: integer("version").notNull().default(1),
    allowRealOpen: integer("allow_real_open", { mode: "boolean" })
      .notNull()
      .default(false),
    allowRealClaim: integer("allow_real_claim", { mode: "boolean" })
      .notNull()
      .default(false),
    allowRealSend: integer("allow_real_send", { mode: "boolean" })
      .notNull()
      .default(false),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    check("platform_controls_singleton", sql`${table.id} = 'global'`),
    check(
      "platform_controls_flags",
      sql`${table.allowRealOpen} IN (0,1) AND ${table.allowRealClaim} IN (0,1) AND ${table.allowRealSend} IN (0,1)`,
    ),
  ],
);

/**
 * Each 暂停付款 the 站长 made in 网站管理 (admin/payment-pause.ts), written
 * in the batch that turns allow_real_send off. Turning it on again is a
 * command (scripts/platform-controls.ts), which leaves no row here.
 */
export const platformControlChanges = sqliteTable(
  "platform_control_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("platform_control_changes_version_unique").on(
      table.nextVersion,
    ),
    index("platform_control_changes_time_idx").on(table.createdAt, table.id),
    check(
      "platform_control_changes_valid",
      sql`length(trim(${table.reason})) BETWEEN 1 AND 200 AND ${table.nextVersion} = ${table.previousVersion} + 1`,
    ),
  ],
);

export const queueProbes = sqliteTable("queue_probes", {
  id: text("id").primaryKey(),
  requestedAt: integer("requested_at").notNull(),
  consumedAt: integer("consumed_at"),
  lastSeenAt: integer("last_seen_at"),
  deliveryCount: integer("delivery_count").notNull().default(0),
});

export const maintenanceRuns = sqliteTable(
  "maintenance_runs",
  {
    job: text("job").primaryKey(),
    scheduledAt: integer("scheduled_at").notNull(),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    status: text("status", {
      enum: ["running", "succeeded", "failed"],
    }).notNull(),
    reason: text("reason"),
  },
  (table) => [
    check(
      "maintenance_runs_status",
      sql`${table.status} IN ('running','succeeded','failed')`,
    ),
  ],
);

export const merchantClientIds = sqliteTable(
  "merchant_client_ids",
  {
    clientId: text("client_id").primaryKey(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("merchant_client_ids_merchant_idx").on(table.merchantId)],
);

export const merchantConfigChanges = sqliteTable(
  "merchant_config_changes",
  {
    id: text("id").primaryKey(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    resultVersion: integer("result_version").notNull(),
    credentialVersion: integer("credential_version").notNull(),
    clientId: text("client_id").notNull(),
    purpose: text("purpose", { enum: ["current", "repair"] }).notNull(),
    taskId: text("task_id").references(() => paymentTasks.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("merchant_config_changes_request_unique").on(
      table.merchantId,
      table.requestId,
    ),
  ],
);

export const paymentIdentityCorrections = sqliteTable(
  "payment_identity_corrections",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => paymentTasks.id),
    version: integer("version").notNull(),
    originalClientId: text("original_client_id").notNull(),
    correctedClientId: text("corrected_client_id").notNull(),
    originalParameterDigest: text("original_parameter_digest").notNull(),
    correctedParameterDigest: text("corrected_parameter_digest").notNull(),
    merchantVersion: integer("merchant_version").notNull(),
    credentialVersion: integer("credential_version").notNull(),
    evidence: text("evidence", {
      enum: ["never_sent", "rejected_no_order"],
    }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("payment_identity_corrections_version_unique").on(
      table.taskId,
      table.version,
    ),
  ],
);

// 🐟额 (docs/balance-design.md). Every change to someone's 🐟额 is an
// entry; triggers (migration 0029) keep balance_accounts equal to their sum.

export const balanceSettings = sqliteTable(
  "balance_settings",
  {
    id: text("id").primaryKey(),
    version: integer("version").notNull(),
    topupEnabled: integer("topup_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    withdrawEnabled: integer("withdraw_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    topupFeePercent: integer("topup_fee_percent").notNull().default(12),
    withdrawFeePercent: integer("withdraw_fee_percent").notNull().default(12),
    withdrawMaxMinor: integer("withdraw_max_minor").notNull().default(100000),
    /** 🐟额红包 may be made and opened (docs/balance-design.md §14). */
    hongbaoEnabled: integer("hongbao_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 转账 may be made, on the page and the open API (balance-design §16). */
    transferEnabled: integer("transfer_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 附带网页 are shown and may be set (docs/attached-page-design.md). */
    pageEnabled: integer("page_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 打赏卡 may be made and tipped through (docs/tip-design.md). */
    tipEnabled: integer("tip_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 免密打赏: from one's own 商户 or 🐟额, without Credit 站's password. */
    tipPasswordFreeEnabled: integer("tip_password_free_enabled", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    /**
     * 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): someone never
     * paid here may have 0.01 LDC sent to their own Credit account.
     */
    creditVerifyEnabled: integer("credit_verify_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * 转入对所有人开放 (docs/topup-open-design.md): anyone signed in may
     * 转入, not only those with 🐟额 PLUS.
     */
    topupOpenEnabled: integer("topup_open_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 加注 (docs/raise-design.md): 🐟额红包 may take 🐟 others add. */
    raiseEnabled: integer("raise_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * 发放失败转入🐟额 (docs/claim-convert-design.md): a 商户直发 红包 may put
     * a share Credit finds no account for into its claimant's 🐟额, less this
     * percent. The column's CHECK (0–50) is written in 0081 by hand.
     */
    claimConvertEnabled: integer("claim_convert_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    claimConvertFeePercent: integer("claim_convert_fee_percent")
      .notNull()
      .default(15),
    updatedAt: integer("updated_at").notNull(),
    updatedByUserId: text("updated_by_user_id"),
  },
  (table) => [
    check("balance_settings_singleton", sql`${table.id} = 'global'`),
    check(
      "balance_settings_fees_valid",
      sql`${table.topupFeePercent} BETWEEN 0 AND 50 AND ${table.withdrawFeePercent} BETWEEN 0 AND 50`,
    ),
    check(
      "balance_settings_withdraw_max_valid",
      sql`${table.withdrawMaxMinor} >= 100`,
    ),
  ],
);

/**
 * An invitation to 转入 (docs/balance-design.md §13): for one LINUX DO
 * username, good for a day and for one use — or an admin's 通用链接, for
 * whoever has it, up to `maxUses` people until it expires or is stopped.
 * Only the link's digest is kept.
 */
export const balanceInvites = sqliteTable(
  "balance_invites",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    inviterUserId: text("inviter_user_id")
      .notNull()
      .references(() => users.id),
    /** The username it is for, in lower case; null for a 通用链接. */
    inviteeUsername: text("invitee_username"),
    createdAt: integer("created_at").notNull(),
    /** Null for a 通用链接 good for good. */
    expiresAt: integer("expires_at"),
    acceptedAt: integer("accepted_at"),
    acceptedUserId: text("accepted_user_id").references(() => users.id),
    /** A 通用链接's cap (null: any number), and how many have accepted it. */
    maxUses: integer("max_uses"),
    useCount: integer("use_count").notNull().default(0),
    stoppedAt: integer("stopped_at"),
    stoppedByUserId: text("stopped_by_user_id").references(() => users.id),
    /** A 通用链接's 附言, under the accept page's title. */
    note: text("note"),
  },
  (table) => [
    uniqueIndex("balance_invites_token_unique").on(table.tokenHash),
    index("balance_invites_inviter_time_idx").on(
      table.inviterUserId,
      table.createdAt,
      table.id,
    ),
    index("balance_invites_time_idx").on(table.createdAt, table.id),
    check(
      "balance_invites_valid",
      sql`(${table.expiresAt} IS NULL OR ${table.expiresAt} > ${table.createdAt}) AND length(${table.tokenHash}) = 64
        AND (${table.inviteeUsername} IS NULL OR (${table.inviteeUsername} = lower(${table.inviteeUsername}) AND length(${table.inviteeUsername}) BETWEEN 1 AND 60
          AND ${table.expiresAt} IS NOT NULL AND ${table.maxUses} IS NULL AND ${table.useCount} = 0 AND ${table.stoppedAt} IS NULL AND ${table.note} IS NULL))
        AND (${table.acceptedAt} IS NULL) = (${table.acceptedUserId} IS NULL)
        AND (${table.inviteeUsername} IS NOT NULL OR ${table.acceptedAt} IS NULL)
        AND (${table.maxUses} IS NULL OR ${table.maxUses} BETWEEN 1 AND 1000)
        AND ${table.useCount} >= 0 AND (${table.maxUses} IS NULL OR ${table.useCount} <= ${table.maxUses})
        AND (${table.stoppedAt} IS NULL) = (${table.stoppedByUserId} IS NULL)
        AND (${table.note} IS NULL OR length(${table.note}) BETWEEN 1 AND 100)`,
    ),
  ],
);

/**
 * Who may 转入 (and so invite), until the 站长 cancels it
 * (balance_member_ends), with who invited them and through which
 * invitation (a 通用链接 brings in several).
 */
export const balanceMembers = sqliteTable(
  "balance_members",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id),
    invitedByUserId: text("invited_by_user_id").references(() => users.id),
    inviteId: text("invite_id").references(() => balanceInvites.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("balance_members_invite_idx").on(table.inviteId),
    index("balance_members_inviter_idx").on(table.invitedByUserId),
  ],
);

/**
 * A 🐟额 PLUS the 站长 took back (balance/invites.ts, cancelMembership): the
 * membership as it was, by whom and why, written as its row goes. It comes
 * back only through a personal invitation made after this.
 */
export const balanceMemberEnds = sqliteTable(
  "balance_member_ends",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    invitedByUserId: text("invited_by_user_id").references(() => users.id),
    inviteId: text("invite_id").references(() => balanceInvites.id),
    /** When the membership had begun. */
    since: integer("since").notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("balance_member_ends_user_idx").on(table.userId, table.createdAt),
    index("balance_member_ends_time_idx").on(table.createdAt, table.id),
    index("balance_member_ends_invite_idx").on(table.inviteId),
    check(
      "balance_member_ends_valid",
      sql`length(trim(${table.reason})) BETWEEN 1 AND 200 AND ${table.createdAt} >= ${table.since}`,
    ),
  ],
);

export const balanceSettingChanges = sqliteTable(
  "balance_setting_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    /** The settings before and after, as JSON. */
    previous: text("previous").notNull(),
    next: text("next").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_setting_changes_version_unique").on(table.nextVersion),
    index("balance_setting_changes_time_idx").on(table.createdAt, table.id),
  ],
);

export const balanceAccounts = sqliteTable(
  "balance_accounts",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id),
    /** May go below 0, only by an admin's 扣回. */
    availableMinor: integer("available_minor").notNull().default(0),
    lockedMinor: integer("locked_minor").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    check("balance_accounts_locked_valid", sql`${table.lockedMinor} >= 0`),
  ],
);

export const balanceTopups = sqliteTable(
  "balance_topups",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    credentialVersion: integer("credential_version").notNull(),
    businessNo: text("business_no").notNull(),
    debitMinor: integer("debit_minor").notNull(),
    feeMinor: integer("fee_minor").notNull(),
    creditMinor: integer("credit_minor").notNull(),
    feePercent: integer("fee_percent").notNull(),
    settingsVersion: integer("settings_version").notNull(),
    orderName: text("order_name").notNull(),
    returnUrl: text("return_url").notNull(),
    status: text("status", { enum: ["pending", "unpaid", "credited"] })
      .notNull()
      .default("pending"),
    flag: text("flag", { enum: ["mismatch", "reversed"] }),
    externalOrderId: text("external_order_id"),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    createdAt: integer("created_at").notNull(),
    /** First time Credit gave back its cashier: “去 Credit 站确认” lasts 10 minutes from here. */
    submittedAt: integer("submitted_at"),
    creditedAt: integer("credited_at"),
    creditedBy: text("credited_by", { enum: ["auto", "admin"] }),
    creditedByUserId: text("credited_by_user_id"),
    creditReason: text("credit_reason"),
    lastCheckedAt: integer("last_checked_at"),
    lastCheckResult: text("last_check_result"),
    /** Claimed before each real check, so one 转入 is checked at most every 3 s. */
    checkClaimedAt: integer("check_claimed_at").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_topups_business_no_unique").on(table.businessNo),
    uniqueIndex("balance_topups_request_unique").on(
      table.userId,
      table.requestId,
    ),
    index("balance_topups_user_time_idx").on(
      table.userId,
      table.createdAt,
      table.id,
    ),
    index("balance_topups_status_time_idx").on(table.status, table.createdAt),
    // Those with a mark: the condition of topupNeedsLook
    // (balance/admin-attention.ts), in the same words, or it is not used.
    index("balance_topups_attention_idx")
      .on(table.createdAt, table.id)
      .where(
        sql`${table.flag} IS NOT NULL OR (${table.status} != 'credited' AND ${table.lastCheckResult} = 'credentials')`,
      ),
    // 操作记录: those the 站长 confirmed.
    index("balance_topups_confirmed_idx")
      .on(table.creditedAt, table.id)
      .where(sql`${table.creditedBy} = 'admin'`),
    check(
      "balance_topups_amounts_valid",
      sql`${table.debitMinor} BETWEEN 100 AND 200000 AND ${table.feeMinor} >= 0 AND ${table.creditMinor} > 0 AND ${table.debitMinor} = ${table.creditMinor} + ${table.feeMinor} AND ${table.feePercent} BETWEEN 0 AND 50`,
    ),
    check(
      "balance_topups_status_valid",
      sql`${table.status} IN ('pending','unpaid','credited') AND (${table.flag} IS NULL OR ${table.flag} IN ('mismatch','reversed'))`,
    ),
    check(
      "balance_topups_credited_valid",
      sql`(${table.status} = 'credited') = (${table.creditedAt} IS NOT NULL AND ${table.creditedBy} IN ('auto','admin'))`,
    ),
  ],
);

/**
 * 转账 through 对方的收银台 (docs/balance-design.md §16): an order made with
 * the recipient's LDC 商户, paid at Credit 站 from the payer's own Credit
 * account. Nothing passes 🐟额; this only says how the order stands.
 */
export const balanceCheckouts = sqliteTable(
  "balance_checkouts",
  {
    id: text("id").primaryKey(),
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => users.id),
    toUserId: text("to_user_id")
      .notNull()
      .references(() => users.id),
    /** The recipient as named when it was made. */
    toUsername: text("to_username").notNull(),
    toLinuxDoId: text("to_linux_do_id").notNull(),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    credentialVersion: integer("credential_version").notNull(),
    businessNo: text("business_no").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    remark: text("remark"),
    orderName: text("order_name").notNull(),
    returnUrl: text("return_url").notNull(),
    status: text("status", { enum: ["pending", "unpaid", "paid"] })
      .notNull()
      .default("pending"),
    flag: text("flag", { enum: ["mismatch", "reversed"] }),
    externalOrderId: text("external_order_id"),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    createdAt: integer("created_at").notNull(),
    /** First time Credit gave back its cashier: “去 Credit 站确认” lasts 10 minutes from here. */
    submittedAt: integer("submitted_at"),
    paidAt: integer("paid_at"),
    lastCheckedAt: integer("last_checked_at"),
    lastCheckResult: text("last_check_result"),
    /** Claimed before each real check, so one is checked at most every 3 s. */
    checkClaimedAt: integer("check_claimed_at").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_checkouts_business_no_unique").on(table.businessNo),
    uniqueIndex("balance_checkouts_request_unique").on(
      table.fromUserId,
      table.requestId,
    ),
    index("balance_checkouts_from_time_idx").on(
      table.fromUserId,
      table.createdAt,
      table.id,
    ),
    index("balance_checkouts_to_status_time_idx").on(
      table.toUserId,
      table.status,
      table.createdAt,
      table.id,
    ),
    check(
      "balance_checkouts_valid",
      sql`${table.amountMinor} BETWEEN 100 AND 200000 AND ${table.fromUserId} <> ${table.toUserId}
        AND ${table.status} IN ('pending','unpaid','paid') AND (${table.flag} IS NULL OR ${table.flag} IN ('mismatch','reversed'))
        AND (${table.status} = 'paid') = (${table.paidAt} IS NOT NULL)
        AND (${table.remark} IS NULL OR length(${table.remark}) BETWEEN 1 AND 64)`,
    ),
  ],
);

export const balanceTopupChecks = sqliteTable(
  "balance_topup_checks",
  {
    id: text("id").primaryKey(),
    topupId: text("topup_id")
      .notNull()
      .references(() => balanceTopups.id),
    trigger: text("trigger", {
      enum: ["user", "page", "admin", "submit"],
    }).notNull(),
    /** paid, unpaid, not_found, credentials, unavailable or mismatch. */
    result: text("result").notNull(),
    httpStatus: integer("http_status"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("balance_topup_checks_topup_idx").on(table.topupId, table.createdAt),
  ],
);

export const balanceAdjustments = sqliteTable(
  "balance_adjustments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    direction: text("direction", { enum: ["add", "deduct"] }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    reason: text("reason").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_adjustments_request_unique").on(table.requestId),
    index("balance_adjustments_user_time_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("balance_adjustments_time_idx").on(table.createdAt, table.id),
    check(
      "balance_adjustments_valid",
      sql`${table.direction} IN ('add','deduct') AND ${table.amountMinor} > 0 AND length(${table.reason}) BETWEEN 1 AND 200`,
    ),
  ],
);

export const balanceEntries = sqliteTable(
  "balance_entries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /**
     * hongbao: a 🐟额红包's share, into its claimant's 可用; transfer_out and
     * transfer_in: a 转账 to the other's 🐟额, out of one and into the other;
     * raise and raise_lock: a 加注, out of its maker's 可用 and into the
     * 红包作者's lock (docs/raise-design.md §4.3).
     */
    kind: text("kind", {
      enum: [
        "topup",
        "adjustment",
        "lock",
        "unlock",
        "deduct",
        "hongbao",
        "transfer_out",
        "transfer_in",
        "raise",
        "raise_lock",
      ],
    }).notNull(),
    availableDeltaMinor: integer("available_delta_minor").notNull(),
    lockedDeltaMinor: integer("locked_delta_minor").notNull().default(0),
    topupId: text("topup_id").references(() => balanceTopups.id),
    adjustmentId: text("adjustment_id").references(() => balanceAdjustments.id),
    /** A lock (转出, 🐟额红包): balance_locks, checked by trigger. */
    lockId: text("lock_id"),
    /** A 🐟额红包's claim: its share's deduct and its hongbao. */
    claimId: text("claim_id").references(() => claims.id),
    /** A 转账 to the other's 🐟额: its two entries. */
    transferId: text("transfer_id").references(() => balanceTransfers.id),
    /** A 加注's two entries: activity_raises, checked by trigger. */
    raiseId: text("raise_id"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_entries_topup_unique")
      .on(table.topupId)
      .where(sql`${table.kind} = 'topup'`),
    uniqueIndex("balance_entries_adjustment_unique")
      .on(table.adjustmentId)
      .where(sql`${table.kind} = 'adjustment'`),
    // A lock is made once and given back at most once.
    uniqueIndex("balance_entries_lock_unique")
      .on(table.lockId)
      .where(sql`${table.kind} = 'lock'`),
    uniqueIndex("balance_entries_unlock_unique")
      .on(table.lockId)
      .where(sql`${table.kind} = 'unlock'`),
    // A claim's share leaves the lock once and arrives once.
    uniqueIndex("balance_entries_claim_deduct_unique")
      .on(table.claimId)
      .where(sql`${table.kind} = 'deduct' AND ${table.claimId} IS NOT NULL`),
    uniqueIndex("balance_entries_claim_hongbao_unique")
      .on(table.claimId)
      .where(sql`${table.kind} = 'hongbao'`),
    // A 转账 leaves once and arrives once.
    uniqueIndex("balance_entries_transfer_out_unique")
      .on(table.transferId)
      .where(sql`${table.kind} = 'transfer_out'`),
    uniqueIndex("balance_entries_transfer_in_unique")
      .on(table.transferId)
      .where(sql`${table.kind} = 'transfer_in'`),
    index("balance_entries_user_time_idx").on(
      table.userId,
      table.createdAt,
      table.id,
    ),
    // 明细's 领到红包 lines, newest first, without walking the account's
    // 转账 and deducts (sweep 2026-11-21).
    index("balance_entries_hongbao_idx")
      .on(table.userId, table.createdAt, table.id)
      .where(sql`${table.kind} = 'hongbao'`),
    // A 加注 leaves its maker once and reaches the lock once.
    uniqueIndex("balance_entries_raise_unique")
      .on(table.raiseId)
      .where(sql`${table.kind} = 'raise'`),
    uniqueIndex("balance_entries_raise_lock_unique")
      .on(table.raiseId)
      .where(sql`${table.kind} = 'raise_lock'`),
    // 明细's 加注 lines, newest first.
    index("balance_entries_raise_idx")
      .on(table.userId, table.createdAt, table.id)
      .where(sql`${table.kind} = 'raise'`),
    check(
      "balance_entries_shape_valid",
      sql`(${table.kind} = 'topup' AND ${table.topupId} IS NOT NULL AND ${table.availableDeltaMinor} > 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'adjustment' AND ${table.adjustmentId} IS NOT NULL AND ${table.availableDeltaMinor} != 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'lock' AND ${table.lockId} IS NOT NULL AND ${table.availableDeltaMinor} < 0 AND ${table.lockedDeltaMinor} = -${table.availableDeltaMinor} AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'unlock' AND ${table.lockId} IS NOT NULL AND ${table.availableDeltaMinor} > 0 AND ${table.lockedDeltaMinor} = -${table.availableDeltaMinor} AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'deduct' AND ${table.lockId} IS NOT NULL AND ${table.availableDeltaMinor} = 0 AND ${table.lockedDeltaMinor} < 0 AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'hongbao' AND ${table.lockId} IS NOT NULL AND ${table.claimId} IS NOT NULL AND ${table.availableDeltaMinor} > 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'transfer_out' AND ${table.transferId} IS NOT NULL AND ${table.availableDeltaMinor} < 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'transfer_in' AND ${table.transferId} IS NOT NULL AND ${table.availableDeltaMinor} > 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.claimId} IS NULL AND ${table.raiseId} IS NULL)
        OR (${table.kind} = 'raise' AND ${table.raiseId} IS NOT NULL AND ${table.lockId} IS NOT NULL AND ${table.availableDeltaMinor} < 0 AND ${table.lockedDeltaMinor} = 0 AND ${table.claimId} IS NULL)
        OR (${table.kind} = 'raise_lock' AND ${table.raiseId} IS NOT NULL AND ${table.lockId} IS NOT NULL AND ${table.availableDeltaMinor} = 0 AND ${table.lockedDeltaMinor} > 0 AND ${table.claimId} IS NULL)`,
    ),
  ],
);

/**
 * A 转出 (docs/balance-design.md §5): its 🐟 locked when asked for, sent by
 * the platform app through the payment queue (payment_tasks.withdrawal_id),
 * then 已发放 (taken) or 未发出 (given back). Fixed once made.
 */
export const balanceWithdrawals = sqliteTable(
  "balance_withdrawals",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    merchantId: text("merchant_id")
      .notNull()
      .references(() => merchants.id),
    clientId: text("client_id").notNull(),
    businessNo: text("business_no").notNull(),
    /** The Credit account it goes to, as it was asked for. */
    recipientId: text("recipient_id").notNull(),
    recipientUsername: text("recipient_username").notNull(),
    debitMinor: integer("debit_minor").notNull(),
    feeMinor: integer("fee_minor").notNull(),
    creditMinor: integer("credit_minor").notNull(),
    feePercent: integer("fee_percent").notNull(),
    settingsVersion: integer("settings_version").notNull(),
    status: text("status", { enum: ["sending", "sent", "failed"] })
      .notNull()
      .default("sending"),
    failureReason: text("failure_reason", {
      enum: ["recipient", "self_payment", "configuration", "validation"],
    }),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    createdAt: integer("created_at").notNull(),
    sentAt: integer("sent_at"),
    failedAt: integer("failed_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_withdrawals_business_no_unique").on(table.businessNo),
    uniqueIndex("balance_withdrawals_request_unique").on(
      table.userId,
      table.requestId,
    ),
    index("balance_withdrawals_user_time_idx").on(
      table.userId,
      table.createdAt,
      table.id,
    ),
    index("balance_withdrawals_status_time_idx").on(
      table.status,
      table.createdAt,
    ),
    index("balance_withdrawals_time_idx").on(table.createdAt, table.id),
    check(
      "balance_withdrawals_amounts_valid",
      // Under 1 🐟 too since 0042: all of 可用 at once (balance-design §5).
      sql`${table.debitMinor} > 0 AND ${table.feeMinor} >= 0 AND ${table.creditMinor} > 0 AND ${table.debitMinor} = ${table.creditMinor} + ${table.feeMinor} AND ${table.feePercent} BETWEEN 0 AND 50`,
    ),
    check(
      "balance_withdrawals_status_valid",
      sql`(${table.status} = 'sending' AND ${table.sentAt} IS NULL AND ${table.failedAt} IS NULL AND ${table.failureReason} IS NULL)
        OR (${table.status} = 'sent' AND ${table.sentAt} IS NOT NULL AND ${table.failedAt} IS NULL AND ${table.failureReason} IS NULL)
        OR (${table.status} = 'failed' AND ${table.sentAt} IS NULL AND ${table.failedAt} IS NOT NULL AND ${table.failureReason} IN ('recipient','self_payment','configuration','validation'))`,
    ),
  ],
);

/**
 * A 转出 the 站长 ended by hand (balance/withdrawal-release.ts): sent once
 * with no answer, refused since, and never found at Credit. Written before
 * its payment may end as failed and its 🐟 go back; one so ended is never
 * sent again (both held by triggers, 0089).
 */
export const balanceWithdrawalReleases = sqliteTable(
  "balance_withdrawal_releases",
  {
    withdrawalId: text("withdrawal_id")
      .primaryKey()
      .references(() => balanceWithdrawals.id),
    taskId: text("task_id")
      .notNull()
      .references(() => paymentTasks.id),
    /** The lookup, moments before, that found no order. */
    lookupAttemptId: text("lookup_attempt_id")
      .notNull()
      .references(() => paymentAttempts.id),
    /** Why Credit refused it; "http" when in words this site does not know. */
    refusal: text("refusal", {
      enum: [
        "recipient",
        "self_payment",
        "configuration",
        "validation",
        "http",
      ],
    }).notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_withdrawal_releases_task_unique").on(table.taskId),
    index("balance_withdrawal_releases_time_idx").on(
      table.createdAt,
      table.withdrawalId,
    ),
    check(
      "balance_withdrawal_releases_valid",
      sql`${table.refusal} IN ('recipient','self_payment','configuration','validation','http') AND length(trim(${table.reason})) BETWEEN 1 AND 200`,
    ),
  ],
);

/**
 * 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): each try, a 0.01
 * LDC 转出 from the 站长's 🐟额 to the person's own Credit account. Its
 * result is its 转出's.
 */
export const creditVerifications = sqliteTable(
  "credit_verifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    withdrawalId: text("withdrawal_id")
      .notNull()
      .references(() => balanceWithdrawals.id),
    requestId: text("request_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("credit_verifications_withdrawal_unique").on(
      table.withdrawalId,
    ),
    uniqueIndex("credit_verifications_request_unique").on(
      table.userId,
      table.requestId,
    ),
    index("credit_verifications_user_time_idx").on(
      table.userId,
      table.createdAt,
    ),
  ],
);

/**
 * 开放接口密钥 (docs/balance-design.md §16): a 🐟额 PLUS member's key for
 * the open API, only its digest kept. Stopped by its owner or an admin and
 * never started again; its last 转账 and running totals ride in each
 * 转账's batch.
 */
export const balanceApiKeys = sqliteTable(
  "balance_api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The key's last 4 characters, to tell keys apart in the list. */
    lastFour: text("last_four").notNull(),
    dailyLimitMinor: integer("daily_limit_minor"),
    createdAt: integer("created_at").notNull(),
    lastTransferAt: integer("last_transfer_at"),
    lastTransferIp: text("last_transfer_ip"),
    transferCount: integer("transfer_count").notNull().default(0),
    transferTotalMinor: integer("transfer_total_minor").notNull().default(0),
    revokedAt: integer("revoked_at"),
    /** An admin's stop: who, and why (the owner's own leaves both empty). */
    revokedByUserId: text("revoked_by_user_id").references(() => users.id),
    revokeReason: text("revoke_reason"),
  },
  (table) => [
    uniqueIndex("balance_api_keys_token_unique").on(table.tokenHash),
    index("balance_api_keys_user_idx").on(table.userId, table.createdAt),
    check(
      "balance_api_keys_valid",
      sql`length(${table.name}) BETWEEN 1 AND 20 AND length(${table.lastFour}) = 4
        AND (${table.dailyLimitMinor} IS NULL OR ${table.dailyLimitMinor} >= 1)
        AND ${table.transferCount} >= 0 AND ${table.transferTotalMinor} >= 0
        AND (${table.revokedAt} IS NOT NULL OR (${table.revokedByUserId} IS NULL AND ${table.revokeReason} IS NULL))
        AND (${table.revokedByUserId} IS NULL OR length(${table.revokeReason}) BETWEEN 1 AND 200)`,
    ),
  ],
);

/**
 * A 转账 (docs/balance-design.md §16): 🐟 from one person to another's 🐟额
 * (its two entries, at once), or to their Credit account (a 转出 to them,
 * balance_withdrawals). Made from the page (request_id) or an open API key
 * (out_transfer_no, the caller's own); fixed once made. A 退回 is one too,
 * naming the 转账 it returns; all of one's never pass its amount (trigger
 * in migration 0097).
 */
export const balanceTransfers = sqliteTable(
  "balance_transfers",
  {
    id: text("id").primaryKey(),
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => users.id),
    toUserId: text("to_user_id")
      .notNull()
      .references(() => users.id),
    destination: text("destination", {
      enum: ["balance", "credit"],
    }).notNull(),
    withdrawalId: text("withdrawal_id").references(() => balanceWithdrawals.id),
    amountMinor: integer("amount_minor").notNull(),
    apiKeyId: text("api_key_id").references(() => balanceApiKeys.id),
    outTransferNo: text("out_transfer_no"),
    requestId: text("request_id"),
    requestDigest: text("request_digest").notNull(),
    remark: text("remark"),
    /** The recipient as it was made: LINUX DO ID and username. */
    recipientExternalId: text("recipient_external_id").notNull(),
    recipientUsername: text("recipient_username").notNull(),
    createdAt: integer("created_at").notNull(),
    /** A 退回: the 转账 its sender had received and sends back, or part of. */
    returnOf: text("return_of").references(
      (): AnySQLiteColumn => balanceTransfers.id,
    ),
  },
  (table) => [
    uniqueIndex("balance_transfers_out_no_unique")
      .on(table.apiKeyId, table.outTransferNo)
      .where(sql`${table.apiKeyId} IS NOT NULL`),
    uniqueIndex("balance_transfers_request_unique")
      .on(table.fromUserId, table.requestId)
      .where(sql`${table.requestId} IS NOT NULL`),
    uniqueIndex("balance_transfers_withdrawal_unique")
      .on(table.withdrawalId)
      .where(sql`${table.withdrawalId} IS NOT NULL`),
    index("balance_transfers_from_time_idx").on(
      table.fromUserId,
      table.createdAt,
      table.id,
    ),
    index("balance_transfers_to_time_idx").on(
      table.toUserId,
      table.createdAt,
      table.id,
    ),
    index("balance_transfers_key_time_idx").on(table.apiKeyId, table.createdAt),
    index("balance_transfers_time_idx").on(table.createdAt, table.id),
    index("balance_transfers_return_idx")
      .on(table.returnOf)
      .where(sql`${table.returnOf} IS NOT NULL`),
    check(
      "balance_transfers_valid",
      sql`${table.amountMinor} > 0 AND ${table.fromUserId} != ${table.toUserId}
        AND ((${table.destination} = 'balance' AND ${table.withdrawalId} IS NULL)
          OR (${table.destination} = 'credit' AND ${table.withdrawalId} IS NOT NULL AND ${table.amountMinor} >= 100))
        AND ((${table.apiKeyId} IS NULL AND ${table.outTransferNo} IS NULL AND ${table.requestId} IS NOT NULL)
          OR (${table.apiKeyId} IS NOT NULL AND length(${table.outTransferNo}) BETWEEN 1 AND 64 AND ${table.requestId} IS NULL))
        AND (${table.remark} IS NULL OR length(${table.remark}) BETWEEN 1 AND 64)`,
    ),
  ],
);

/**
 * 🐟 held for something (docs/balance-design.md §4): a 转出 now, a 🐟 红包
 * later. Locked once, then given back (released) or taken (spent); its
 * entries move it (triggers in migration 0030).
 */
export const balanceLocks = sqliteTable(
  "balance_locks",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    purpose: text("purpose", { enum: ["withdrawal", "activity"] }).notNull(),
    withdrawalId: text("withdrawal_id").references(() => balanceWithdrawals.id),
    /** A 🐟额红包's: one lock each (checked by trigger). */
    activityId: text("activity_id"),
    amountMinor: integer("amount_minor").notNull(),
    remainingMinor: integer("remaining_minor").notNull(),
    status: text("status", { enum: ["active", "released", "spent"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("balance_locks_withdrawal_unique").on(table.withdrawalId),
    // One lock holding a 红包's 🐟 at a time: a 定时开放 taken back gave
    // its lock back, and timing it again makes another.
    uniqueIndex("balance_locks_activity_unique")
      .on(table.activityId)
      .where(sql`${table.status} = 'active'`),
    index("balance_locks_user_status_idx").on(table.userId, table.status),
    // An account's own 🐟额红包, for 明细's 发红包 and 退回 lines, without
    // its 转出 locks (sweep 2026-11-21).
    index("balance_locks_activity_user_idx")
      .on(table.userId)
      .where(sql`${table.purpose} = 'activity'`),
    check(
      "balance_locks_purpose_valid",
      sql`(${table.purpose} = 'withdrawal' AND ${table.withdrawalId} IS NOT NULL AND ${table.activityId} IS NULL)
        OR (${table.purpose} = 'activity' AND ${table.activityId} IS NOT NULL AND ${table.withdrawalId} IS NULL)`,
    ),
    check(
      "balance_locks_amounts_valid",
      sql`${table.amountMinor} > 0 AND ${table.remainingMinor} BETWEEN 0 AND ${table.amountMinor}
        AND (${table.status} = 'active' OR ${table.remainingMinor} = 0)
        AND ${table.status} IN ('active','released','spent')`,
    ),
  ],
);

/**
 * 判定器 (docs/judge-square-design.md §1): code made to be used again, by
 * its author for now — a name and a line, whether its code is public before
 * a 红包 ends (§2), and the versions deployed into it (judgeVersions).
 */
export const judges = sqliteTable(
  "judges",
  {
    id: text("id").primaryKey(),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** 结束后公开 or 一直公开 (§2): only ever from the first to the second. */
    codePublic: text("code_public", { enum: ["ended", "always"] })
      .notNull()
      .default("ended"),
    /** 复制一份来改 (§8): the one it was copied from. */
    basedOnJudgeId: text("based_on_judge_id").references(
      (): AnySQLiteColumn => judges.id,
    ),
    /** 加入判定器广场 (§8): when; null while it is not in it. */
    listedAt: integer("listed_at"),
    /** 允许站长选入精选 (§8, §9): on by default. */
    featurable: integer("featurable", { mode: "boolean" })
      .notNull()
      .default(true),
    /** 站长撤下 (§8): when, why (its author reads it) and by whom. */
    takenDownAt: integer("taken_down_at"),
    takenDownReason: text("taken_down_reason"),
    takenDownBy: text("taken_down_by").references(() => users.id),
    /**
     * 公告 (§20): its author's words to those who send 红包 with it, up to
     * JUDGE_NOTICE_MAX characters; when they last changed them.
     */
    notice: text("notice"),
    noticeAt: integer("notice_at"),
    /** 标为过时 (§20): when its author said it is no longer kept up. */
    outdatedAt: integer("outdated_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("judges_author_idx").on(table.authorId, table.updatedAt),
    check(
      "judges_shape",
      sql`length(${table.name}) BETWEEN 1 AND 20 AND ${table.name} = trim(${table.name})
        AND length(${table.description}) <= 60 AND ${table.description} = trim(${table.description})
        AND ${table.codePublic} IN ('ended', 'always')
        AND typeof(${table.createdAt}) = 'integer' AND typeof(${table.updatedAt}) = 'integer'`,
    ),
  ],
);

/**
 * A 判定器's numbers (§8 卡片, §15.2): 红包 opened with it (the 站长's
 * 停用 ones not counted), its judgments, its claims, the latest opening,
 * and the version others use — the newest that passed on the current
 * protocol and opened a 红包. Worked out again by the maintenance task.
 */
export const judgeStats = sqliteTable(
  "judge_stats",
  {
    judgeId: text("judge_id")
      .primaryKey()
      .references(() => judges.id),
    hongbao: integer("hongbao").notNull(),
    judged: integer("judged").notNull(),
    claimed: integer("claimed").notNull(),
    lastOpenedAt: integer("last_opened_at"),
    publicN: integer("public_n"),
    refreshedAt: integer("refreshed_at").notNull(),
  },
  (table) => [
    index("judge_stats_used_idx").on(table.hongbao, table.lastOpenedAt),
    index("judge_stats_recent_idx").on(table.lastOpenedAt),
  ],
);

/**
 * 站长精选 (§9, §23): a 判定器 in the 广场, in the 站长's order. It keeps to
 * its author's newest version that opened a 红包 by itself, `n` the one it
 * started from; pinned, it stays at `n`.
 */
export const judgeFeatures = sqliteTable(
  "judge_features",
  {
    judgeId: text("judge_id")
      .primaryKey()
      .references(() => judges.id),
    n: integer("n").notNull(),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("judge_features_position_idx").on(table.position)],
);

/**
 * The 站长's changes to the 广场 (§9, §15.4 操作记录): 撤下, 恢复, and
 * 精选 put in, taken out, moved, pinned at a version or on the newest by
 * itself again (`version`, until 0102: moved on to another by hand).
 */
export const judgeSquareChanges = sqliteTable(
  "judge_square_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => users.id),
    judgeId: text("judge_id")
      .notNull()
      .references(() => judges.id),
    action: text("action", {
      enum: [
        "take_down",
        "restore",
        "feature",
        "unfeature",
        "move",
        "version",
        "pin",
        "follow",
      ],
    }).notNull(),
    /** The 判定器's name then; the reason, the version, the place. */
    name: text("name").notNull(),
    reason: text("reason"),
    n: integer("n"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("judge_square_changes_time_idx").on(table.createdAt)],
);

/**
 * A 判定器's versions (§1): each code deployed into it, numbered in order,
 * kept encrypted with the tests of its last run, as that run read it — on
 * which protocol, whether it passed, and what the code declares (meta,
 * params, hongbao, check; 联网's addresses). The code never changes; a
 * rerun of other tests moves the rest on.
 */
export const judgeVersions = sqliteTable(
  "judge_versions",
  {
    judgeId: text("judge_id")
      .notNull()
      .references(() => judges.id),
    n: integer("n").notNull(),
    fingerprint: text("fingerprint").notNull(),
    codeCiphertext: text("code_ciphertext").notNull(),
    protocol: integer("protocol").notNull(),
    testsCiphertext: text("tests_ciphertext").notNull(),
    testsDigest: text("tests_digest").notNull(),
    passed: integer("passed", { mode: "boolean" }).notNull(),
    /** JudgeDeclarations as JSON, from a run on protocol 3 on. */
    declarations: text("declarations"),
    network: text("network"),
    deployedAt: integer("deployed_at").notNull(),
    checkedAt: integer("checked_at").notNull(),
    /**
     * 撤回 (§17): the newest that passed, before it opened a 红包; it
     * opens nothing after, and stays as it is.
     */
    withdrawnAt: integer("withdrawn_at"),
  },
  (table) => [
    primaryKey({ columns: [table.judgeId, table.n] }),
    uniqueIndex("judge_versions_code_unique").on(
      table.judgeId,
      table.fingerprint,
    ),
    check(
      "judge_versions_shape",
      sql`typeof(${table.n}) = 'integer' AND ${table.n} >= 1
        AND length(${table.fingerprint}) = 64 AND length(${table.testsDigest}) = 64
        AND ${table.protocol} IN (1, 2, 3, 4, 5) AND ${table.passed} IN (0, 1)
        AND (${table.declarations} IS NULL OR (${table.protocol} >= 3 AND json_valid(${table.declarations})))
        AND (${table.network} IS NULL OR (${table.protocol} >= 2 AND json_valid(${table.network})
          AND json_type(${table.network}) = 'array' AND json_array_length(${table.network}) BETWEEN 1 AND 3))
        AND typeof(${table.deployedAt}) = 'integer' AND typeof(${table.checkedAt}) = 'integer'
        AND ${table.deployedAt} <= ${table.checkedAt}`,
    ),
  ],
);

/**
 * 代码判定红包 (docs/programmable-hongbao-design.md): its judge.js and
 * tests.json (encrypted, like 口令), the prompt and 每份至少; from opening
 * its sealed seed, the code's state and how its judgments go. The code and
 * the seed are kept in the clear once it is over, never changed after.
 */
export const activityCode = sqliteTable(
  "activity_code",
  {
    activityId: text("activity_id")
      .primaryKey()
      .references(() => activities.id),
    protocol: integer("protocol").notNull(),
    prompt: text("prompt").notNull(),
    /** judge.js's SHA-256: published at opening. */
    fingerprint: text("fingerprint").notNull(),
    codeCiphertext: text("code_ciphertext").notNull(),
    testsCiphertext: text("tests_ciphertext").notNull(),
    testsDigest: text("tests_digest").notNull(),
    minEachMinor: integer("min_each_minor").notNull(),
    seedCommitment: text("seed_commitment"),
    seedCiphertext: text("seed_ciphertext"),
    /** What the code last kept (encrypted JSON); null until it keeps one. */
    stateCiphertext: text("state_ciphertext"),
    /** Judgments in a row the code failed; five pause claims. */
    failuresInRow: integer("failures_in_row").notNull().default(0),
    /** Which of four sandboxes it runs in: moved on after a timeout. */
    sandbox: integer("sandbox").notNull().default(0),
    pausedAt: integer("paused_at"),
    /** 站长's 停用. */
    stoppedAt: integer("stopped_at"),
    stoppedByUserId: text("stopped_by_user_id").references(() => users.id),
    code: text("code"),
    seed: text("seed"),
    revealedAt: integer("revealed_at"),
    /**
     * The draft's deployed versions (JudgeVersions, encrypted JSON, §5 版本
     * and 换回): numbered by the form, kept as the code is; fixed from
     * opening.
     */
    versionsCiphertext: text("versions_ciphertext"),
    /**
     * 联网 (protocol 2, §9): the addresses judge.js may ask (JSON array of
     * prefixes), set at opening from its deploy; null without network.
     */
    network: text("network"),
    /**
     * Its 判定器 (docs/judge-square-design.md §1), and the version its code
     * is, when it is one deployed there (fixed from opening).
     */
    judgeId: text("judge_id").references(() => judges.id),
    judgeVersion: integer("judge_version"),
    /** The params its sender filled (§3, encrypted JSON); null without. */
    paramsCiphertext: text("params_ciphertext"),
    /**
     * From opening on protocol 3 (§3 保密参数): the params everyone sees
     * (JSON), and the secret ones sealed — their 封存值 and salt — kept in
     * the clear once it is over.
     */
    paramsPublic: text("params_public"),
    paramsCommitment: text("params_commitment"),
    paramsSaltCiphertext: text("params_salt_ciphertext"),
    paramsSecret: text("params_secret"),
    paramsSalt: text("params_salt"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    /**
     * 联网 (judge-square §7): the addresses of another's 判定器 its sender
     * confirmed, as JSON; asked again once they change.
     */
    networkAck: text("network_ack"),
    /**
     * Protocol 4 (docs/judge-page-design.md §2): what everyone sees, as the
     * last judgment (or setup()) wrote it — its line and its data as JSON,
     * null for none — and when it was written.
     */
    viewSummary: text("view_summary"),
    viewData: text("view_data"),
    viewAt: integer("view_at"),
    /**
     * setup()'s answer at opening, as JudgeRecords["setup"] (encrypted
     * JSON: its state is the code's own until the end); null without one.
     */
    setupCiphertext: text("setup_ciphertext"),
    /**
     * Protocol 5 (docs/multi-prize-design.md §2): everyone's pending
     * together, kept with each move, so what is unclaimed (the pool less
     * what was paid and this) is read in one row.
     */
    pendingMinor: integer("pending_minor").notNull().default(0),
    /**
     * Protocol 5: when everyone was settled after it ended (结算中 until
     * then) and the rest went back; null while open or settling.
     */
    settledAt: integer("settled_at"),
    /**
     * 封票 (docs/judge-wake-design.md §5): its version's meta.sealed, set
     * at opening and fixed from then; until it ends not even its sender
     * sees what anyone submitted.
     */
    sealed: integer("sealed", { mode: "boolean" }).notNull().default(false),
    /**
     * 微通知 a newcomer sets aside with their first submission (§4), as
     * setup() or the last wake() that said so has it.
     */
    notices: integer("notices").notNull().default(0),
    /**
     * reveal (§7.1): the rows its code already shows of its 结束后公开
     * tables and lists, { key: rows } as JSON in the clear; null for none.
     */
    paramsShown: text("params_shown"),
    /**
     * Written with hooks (docs/judge-hooks-design.md §3): what it opened
     * with, `{ names, backend, network }` as JSON — the hooks it exports,
     * its backend's address and each hook's own network, params filled in.
     * Null for judge.js written the old way, judge() and wake().
     */
    hooks: text("hooks"),
    /** What its runs besides submissions were written with so far (§6), in bytes. */
    runBytes: integer("run_bytes").notNull().default(0),
    /**
     * The last of those runs, by its number, while whom it settled are still
     * being paid, some at a time (§6): nothing else runs before they are.
     */
    settlingRun: integer("settling_run"),
    /**
     * onHongbaoEnd (§8), once its deadline passed or its sender ended it:
     * when its run was first tried since nothing kept it from running, when it
     * asked to run again, and when that was over (its answer written, or
     * given up); from then everyone is settled.
     */
    endFirstAt: integer("end_first_at"),
    endNextAt: integer("end_next_at"),
    endRanAt: integer("end_ran_at"),
  },
  (table) => [
    // 判定器广场 (judge-square §8): the 红包 each 判定器 and version opened.
    index("activity_code_judge_idx").on(table.judgeId, table.judgeVersion),
    // 结算中: the ended protocol 5 红包 the sweep still settles.
    index("activity_code_settling_idx")
      .on(table.activityId)
      .where(sql`${table.protocol} >= 5 AND ${table.settledAt} IS NULL`),
    // Those a run has not settled everyone of: the sweep sees to them.
    index("activity_code_settling_run_idx")
      .on(table.activityId)
      .where(sql`${table.settlingRun} IS NOT NULL`),
    // 操作记录: those the 站长 stopped.
    index("activity_code_stopped_idx")
      .on(table.stoppedAt, table.activityId)
      .where(sql`${table.stoppedAt} IS NOT NULL`),
    check(
      "activity_code_shape",
      sql`${table.protocol} IN (1, 2, 3, 4, 5) AND length(${table.fingerprint}) = 64 AND length(${table.testsDigest}) = 64
        AND (${table.network} IS NULL OR (${table.protocol} >= 2 AND json_valid(${table.network})
          AND json_type(${table.network}) = 'array' AND json_array_length(${table.network}) BETWEEN 1 AND 3))
        AND length(${table.prompt}) <= 40
        AND typeof(${table.minEachMinor}) = 'integer' AND ${table.minEachMinor} > 0
        AND (${table.seedCommitment} IS NULL) = (${table.seedCiphertext} IS NULL)
        AND (${table.seedCommitment} IS NULL OR length(${table.seedCommitment}) = 64)
        AND typeof(${table.failuresInRow}) = 'integer' AND ${table.failuresInRow} BETWEEN 0 AND 5
        AND typeof(${table.sandbox}) = 'integer' AND ${table.sandbox} BETWEEN 0 AND 3
        AND (${table.stoppedAt} IS NULL) = (${table.stoppedByUserId} IS NULL)
        AND (${table.code} IS NULL) = (${table.revealedAt} IS NULL)
        AND (${table.seed} IS NULL) = (${table.revealedAt} IS NULL)
        AND (${table.seed} IS NULL OR length(${table.seed}) = 64)
        AND (${table.judgeVersion} IS NULL OR (${table.judgeId} IS NOT NULL
          AND typeof(${table.judgeVersion}) = 'integer' AND ${table.judgeVersion} >= 1))
        AND (${table.paramsPublic} IS NULL OR json_valid(${table.paramsPublic}))
        AND (${table.paramsCommitment} IS NULL) = (${table.paramsSaltCiphertext} IS NULL)
        AND (${table.paramsCommitment} IS NULL OR length(${table.paramsCommitment}) = 64)
        AND (${table.paramsSecret} IS NULL) = (${table.paramsSalt} IS NULL)
        AND (${table.paramsSecret} IS NULL OR (${table.paramsCommitment} IS NOT NULL
          AND ${table.revealedAt} IS NOT NULL AND json_valid(${table.paramsSecret})))
        AND (${table.viewSummary} IS NULL OR length(${table.viewSummary}) BETWEEN 1 AND 200)
        AND (${table.viewData} IS NULL OR (json_valid(${table.viewData}) AND length(CAST(${table.viewData} AS BLOB)) <= 16384))
        AND (${table.viewAt} IS NULL OR (${table.protocol} >= 4 AND typeof(${table.viewAt}) = 'integer'))
        AND ((${table.viewSummary} IS NULL AND ${table.viewData} IS NULL) OR ${table.viewAt} IS NOT NULL)
        AND (${table.setupCiphertext} IS NULL OR ${table.protocol} >= 4)
        AND typeof(${table.pendingMinor}) = 'integer' AND ${table.pendingMinor} >= 0
        AND (${table.protocol} >= 5 OR (${table.pendingMinor} = 0 AND ${table.settledAt} IS NULL))
        AND (${table.settledAt} IS NULL OR (typeof(${table.settledAt}) = 'integer' AND ${table.pendingMinor} = 0))`,
    ),
  ],
);

/**
 * 密钥 (docs/judge-key-design.md): a 代码判定红包's, as its sender filled
 * them — encrypted JSON `{ key: value }`, the names filled beside it — added
 * by the gateway to requests to their own address, never given to the code
 * nor shown again. Changed any time; gone once the 红包 is over.
 */
export const activityKeys = sqliteTable(
  "activity_keys",
  {
    activityId: text("activity_id")
      .primaryKey()
      .references(() => activities.id),
    /** The keys filled, as a JSON array: what a read may say. */
    names: text("names").notNull(),
    ciphertext: text("ciphertext").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    check(
      "activity_keys_shape",
      sql`json_valid(${table.names}) AND json_type(${table.names}) = 'array'
        AND json_array_length(${table.names}) BETWEEN 1 AND 3
        AND typeof(${table.updatedAt}) = 'integer'`,
    ),
  ],
);

/**
 * One judgment: a claimant's submission and what the code answered. Inputs
 * are in attempt_events, as for 口令. Written once.
 */
export const codeJudgments = sqliteTable(
  "code_judgments",
  {
    submissionRowId: text("submission_row_id")
      .primaryKey()
      .references(() => redemptionSubmissions.id),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** Its place among this 红包's judgments, from 0. */
    sequence: integer("sequence").notNull(),
    /** Times this person was judged before (Submission.user.attempts). */
    attempt: integer("attempt").notNull(),
    /** As the code was given them, for replaying it (§6). */
    title: text("title").notNull(),
    username: text("username").notNull(),
    level: integer("level"),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    /** What the code asked, what is paid (pulled into the share's range). */
    askedMinor: integer("asked_minor"),
    paidMinor: integer("paid_minor"),
    note: text("note", { enum: ["floor", "cap", "last"] }),
    message: text("message"),
    /** The state it set, if it set one (encrypted JSON). */
    stateCiphertext: text("state_ciphertext"),
    /**
     * 联网 (§9): its requests and their answers, as the gateway saw them
     * (encrypted JSON); null when it asked nothing.
     */
    fetchesCiphertext: text("fetches_ciphertext"),
    /** Submission.now. */
    judgedAt: integer("judged_at").notNull(),
    /**
     * Protocol 4 (docs/judge-page-design.md §2): the view it wrote, as JSON
     * (`null` cleared it); null when it kept the one there. Its line in 动态
     * is in activity_announcements. Held by code_judgments_insert_guard.
     */
    view: text("view"),
    /** It ended the 红包 (end). */
    ends: integer("ends", { mode: "boolean" }).notNull().default(false),
    /**
     * Protocol 5 (docs/multi-prize-design.md §3.2): what it wrote besides
     * the shared state and view — { add, settle, shorthand, player,
     * others } as written (encrypted JSON: the own states are the code's).
     * What each move came to is in code_judgment_moves.
     */
    ledgerCiphertext: text("ledger_ciphertext"),
    /**
     * Protocol 5 (docs/liebian-design.md §1): the 链接参数 it was sent
     * with (submission.param), 1–64 of A–Z a–z 0–9 - _; null for none.
     */
    link: text("link"),
    /**
     * Protocol 5 (docs/judge-protocol-additions.md §1): their 昵称 and
     * picture as the code was given them, for replaying it; null for a
     * judgment before 0085 (and a picture they do not have).
     */
    displayName: text("display_name"),
    avatarUrl: text("avatar_url"),
    /** The hook that judged it; null for judge(). */
    hook: text("hook", {
      enum: ["onUserJoin", "onUserSubmit", "onBackendUserEvent"],
    }),
  },
  (table) => [
    uniqueIndex("code_judgments_attempt_unique").on(
      table.activityId,
      table.userId,
      table.attempt,
    ),
    uniqueIndex("code_judgments_sequence_unique").on(
      table.activityId,
      table.sequence,
    ),
    // The ones that end their 红包, for the sweep to finish any it missed.
    index("code_judgments_ends_idx")
      .on(table.activityId)
      .where(sql`${table.ends} = 1`),
    // 判定记录 · 领到的 (docs/judge-records-design.md §1.1): shares only.
    index("code_judgments_claimed_idx")
      .on(table.activityId, table.sequence)
      .where(sql`${table.ok} = 1`),
    // 参与名单 and wake()'s players (docs/judge-wake-design.md §1, §6):
    // everyone judged, by when they first were.
    index("code_judgments_first_idx")
      .on(table.activityId, table.sequence, table.userId)
      .where(sql`${table.attempt} = 0`),
    // 我的记录: one person's judgments, newest first, a page at a time
    // (sweep 2026-11-21).
    index("code_judgments_user_time_idx").on(
      table.activityId,
      table.userId,
      table.judgedAt,
      table.submissionRowId,
    ),
    check(
      "code_judgments_shape",
      sql`typeof(${table.attempt}) = 'integer' AND ${table.attempt} >= 0
        AND typeof(${table.sequence}) = 'integer' AND ${table.sequence} >= 0
        AND (${table.level} IS NULL OR (typeof(${table.level}) = 'integer' AND ${table.level} BETWEEN 0 AND 4))
        AND (${table.message} IS NULL OR length(${table.message}) BETWEEN 1 AND 100)
        AND ((${table.ok} = 1 AND typeof(${table.askedMinor}) = 'integer'
            AND typeof(${table.paidMinor}) = 'integer' AND ${table.paidMinor} > 0
            AND (${table.note} IS NULL OR ${table.note} IN ('floor','cap','last')))
          OR (${table.ok} = 0 AND ${table.askedMinor} IS NULL AND ${table.paidMinor} IS NULL AND ${table.note} IS NULL))`,
    ),
  ],
);

/**
 * 动态 (docs/judge-page-design.md §2 announce, protocol 4): the lines a
 * 代码判定红包's judgments wrote for everyone, numbered from 0 in order,
 * each with who was judged and which judgment; a hook's run
 * (docs/judge-hooks-design.md §6) with who it is about and which run. Only
 * ever added to.
 */
export const activityAnnouncements = sqliteTable(
  "activity_announcements",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    n: integer("n").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    submissionRowId: text("submission_row_id").references(
      () => codeJudgments.submissionRowId,
    ),
    /** The judge_wakes run that wrote it; one of the two is set. */
    runN: integer("run_n"),
    text: text("text").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.n] }),
    uniqueIndex("activity_announcements_judgment_unique").on(
      table.submissionRowId,
    ),
    foreignKey({
      name: "activity_announcements_run_fk",
      columns: [table.activityId, table.runN],
      foreignColumns: [judgeWakes.activityId, judgeWakes.n],
    }),
    check(
      "activity_announcements_shape",
      sql`typeof(${table.n}) = 'integer' AND ${table.n} >= 0
        AND (${table.submissionRowId} IS NULL) <> (${table.runN} IS NULL)
        AND length(${table.text}) BETWEEN 1 AND 100
        AND typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * 判定记录 · 按人 (docs/judge-records-design.md §4): each person a 代码判定红包
 * judged, kept as each judgment is written (claims.ts) — how many times,
 * whether one was a share and how much, the first and the latest — so the
 * list and 参与名单 · 挑战 read a page of people, not every judgment.
 */
export const codeJudgePeople = sqliteTable(
  "code_judge_people",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    judged: integer("judged").notNull(),
    claimed: integer("claimed", { mode: "boolean" }).notNull(),
    paidMinor: integer("paid_minor"),
    firstAt: integer("first_at").notNull(),
    lastAt: integer("last_at").notNull(),
    /** Protocol 5 (docs/multi-prize-design.md §2): their pending now. */
    pendingMinor: integer("pending_minor").notNull().default(0),
    /** Protocol 5: player.state (encrypted JSON), the code's own. */
    ownStateCiphertext: text("own_state_ciphertext"),
    /** Protocol 5: player.view, only theirs to see (encrypted JSON). */
    ownViewCiphertext: text("own_view_ciphertext"),
    /**
     * Protocol 5: settled, once — by the code or as the 红包 ended — with
     * what (0: nothing paid), and the claim when it paid.
     */
    settledAt: integer("settled_at"),
    settledMinor: integer("settled_minor"),
    claimId: text("claim_id").references(() => claims.id),
    /**
     * Protocol 5 (docs/liebian-design.md §1): player.param, the 链接参数
     * their 分享 carries as ?p=; null for none.
     */
    link: text("link"),
    /**
     * 新写法 (docs/judge-hooks-design.md §7): the last run that has a 微通知
     * for them, by its number, or the submission by its id; and whether one
     * said it was the last they hear of (`last`), with none after it.
     */
    notice: text("notice"),
    toldLast: integer("told_last", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.userId] }),
    index("code_judge_people_recent_idx").on(
      table.activityId,
      table.lastAt,
      table.userId,
    ),
    index("code_judge_people_most_idx").on(
      table.activityId,
      table.judged,
      table.lastAt,
      table.userId,
    ),
    index("code_judge_people_claimed_idx").on(
      table.activityId,
      table.claimed,
      table.lastAt,
      table.userId,
    ),
    // 结算中: who is left to settle, first judged first.
    index("code_judge_people_unsettled_idx")
      .on(table.activityId, table.firstAt, table.userId)
      .where(sql`${table.settledAt} IS NULL`),
    // 我参与的: what one has played and has no claim of, by when they began.
    index("code_judge_people_user_idx")
      .on(table.userId, table.firstAt, table.activityId)
      .where(sql`${table.claimed} = 0`),
    check(
      "code_judge_people_shape",
      sql`typeof(${table.judged}) = 'integer' AND ${table.judged} >= 1
        AND ((${table.claimed} = 1 AND typeof(${table.paidMinor}) = 'integer' AND ${table.paidMinor} > 0)
          OR (${table.claimed} = 0 AND ${table.paidMinor} IS NULL))
        AND typeof(${table.firstAt}) = 'integer' AND ${table.lastAt} >= ${table.firstAt}
        AND typeof(${table.pendingMinor}) = 'integer' AND ${table.pendingMinor} >= 0
        AND ((${table.settledAt} IS NULL AND ${table.settledMinor} IS NULL AND ${table.claimId} IS NULL)
          OR (typeof(${table.settledAt}) = 'integer' AND typeof(${table.settledMinor}) = 'integer'
            AND ${table.settledMinor} >= 0 AND ${table.pendingMinor} = 0
            AND (${table.settledMinor} > 0) = (${table.claimId} IS NOT NULL)
            AND ${table.claimed} = (${table.settledMinor} > 0)
            AND ${table.paidMinor} IS NULLIF(${table.settledMinor}, 0)))`,
    ),
  ],
);

/**
 * Protocol 5 (docs/multi-prize-design.md §4.1, §4.2): each person a
 * judgment moved — the one judged (position 0), then its others in order —
 * with what the code said to add, their pending before and after, whether
 * it settled them and what it told them. 我的记录 and the 判定记录
 * timeline read these; written once, with the judgment.
 */
export const codeJudgmentMoves = sqliteTable(
  "code_judgment_moves",
  {
    submissionRowId: text("submission_row_id")
      .notNull()
      .references(() => codeJudgments.submissionRowId),
    position: integer("position").notNull(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    addMinor: integer("add_minor").notNull(),
    beforeMinor: integer("before_minor").notNull(),
    afterMinor: integer("after_minor").notNull(),
    settles: integer("settles", { mode: "boolean" }).notNull(),
    /** What others[] told them (null for the one judged: theirs is the reply). */
    message: text("message"),
    /**
     * A hook's (docs/judge-hooks-design.md §7): to be told by 微通知 too,
     * and whether it is the last, as judge_wake_moves has them. Never set
     * by judge().
     */
    notify: integer("notify", { mode: "boolean" }).notNull().default(false),
    last: integer("last", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.submissionRowId, table.position] }),
    uniqueIndex("code_judgment_moves_person_unique").on(
      table.submissionRowId,
      table.userId,
    ),
    // 我的记录: one person's moves, theirs and others', newest first.
    index("code_judgment_moves_person_idx").on(
      table.activityId,
      table.userId,
      table.createdAt,
    ),
    // 我的记录: others' judgments that moved this person, a page at a time
    // and counted, without their own (sweep 2026-11-21).
    index("code_judgment_moves_others_idx")
      .on(
        table.activityId,
        table.userId,
        table.createdAt,
        table.position,
        table.submissionRowId,
      )
      .where(sql`${table.position} > 0`),
    check(
      "code_judgment_moves_shape",
      sql`typeof(${table.position}) = 'integer' AND ${table.position} BETWEEN 0 AND 10
        AND typeof(${table.addMinor}) = 'integer'
        AND typeof(${table.beforeMinor}) = 'integer' AND ${table.beforeMinor} >= 0
        AND typeof(${table.afterMinor}) = 'integer' AND ${table.afterMinor} >= 0
        AND (${table.message} IS NULL OR (${table.position} > 0 AND length(${table.message}) BETWEEN 1 AND 100))
        AND typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * 到点执行 (docs/judge-wake-design.md §2): the nth wake() of a protocol 5
 * 红包, waiting for its time while ran_at is null (one at most) and then as
 * it ran. Its guards (0099) are code_judgments': open, not ended, paused or
 * stopped, once written never changed. One still waiting as its 红包 ends
 * is deleted, unless it failed.
 *
 * A 红包 written with hooks (docs/judge-hooks-design.md §6) keeps its runs
 * besides submissions here too, numbered the same way, each written as it
 * ran, `hook` saying which: what is still to come waits in judge_timers.
 */
export const judgeWakes = sqliteTable(
  "judge_wakes",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    /** Which, from 1. */
    n: integer("n").notNull(),
    /** When it runs, as the site took what the code asked (§2.1). */
    dueAt: integer("due_at").notNull(),
    createdAt: integer("created_at").notNull(),
    /** Its 超时 so far (§2.4), and the last thing that went wrong. */
    tries: integer("tries").notNull().default(0),
    /** Why it failed, as code_failures has it; set as it paused the 红包. */
    failure: text("failure", {
      enum: ["threw", "timeout", "invalid", "memory"],
    }),
    failureDetail: text("failure_detail"),
    /** WakeInput.now; null while it waits. */
    ranAt: integer("ran_at"),
    /** Judgments before it, for replaying it in its place. */
    judgedBefore: integer("judged_before"),
    /** The 红包's title then. */
    title: text("title"),
    /** The state it set, if it set one (encrypted JSON). */
    stateCiphertext: text("state_ciphertext"),
    /** The view it wrote, as code_judgments.view has it. */
    view: text("view"),
    /** wakeAt and notices as it wrote them; null when it wrote none. */
    wakeAt: integer("wake_at"),
    notices: integer("notices"),
    /** reveal (§7.1) as it wrote it (JSON); null when it wrote none. */
    reveal: text("reveal"),
    /** It ended the 红包 (end). */
    ends: integer("ends", { mode: "boolean" }).notNull().default(false),
    /** Its 微通知 are written (§4), or it had none to write. */
    notifiedAt: integer("notified_at"),
    /** 联网 (§1): the requests it sent and what came back (encrypted JSON). */
    fetchesCiphertext: text("fetches_ciphertext"),
    /** The hook it ran; null for wake(). */
    hook: text("hook", {
      enum: [
        "onUserTimer",
        "onHongbaoTimer",
        "onHongbaoRaise",
        "onHongbaoEnd",
        "onBackendEvent",
      ],
    }),
    /** The backend's event it ran for (its own id). */
    eventId: text("event_id"),
    /** What a hook was given besides the 红包 and its people (encrypted JSON). */
    givenCiphertext: text("given_ciphertext"),
    /**
     * What a hook wrote besides what has a column here (encrypted JSON):
     * each person's own part, timers and 动态, and the 红包's timer.
     */
    ledgerCiphertext: text("ledger_ciphertext"),
    /** What it counts for in activity_code.run_bytes; 0 for wake(). */
    bytes: integer("bytes").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.n] }),
    uniqueIndex("judge_wakes_waiting_unique")
      .on(table.activityId)
      .where(sql`${table.ranAt} IS NULL`),
    // The five-minute sweep: those due and not run (§2.5); one whose 红包
    // ended first is deleted by it.
    index("judge_wakes_due_idx")
      .on(table.dueAt, table.activityId)
      .where(sql`${table.ranAt} IS NULL AND ${table.failure} IS NULL`),
    // And those run whose 微通知 are not written.
    index("judge_wakes_untold_idx")
      .on(table.ranAt, table.activityId)
      .where(sql`${table.ranAt} IS NOT NULL AND ${table.notifiedAt} IS NULL`),
    index("judge_wakes_ends_idx")
      .on(table.activityId)
      .where(sql`${table.ends} = 1`),
    check(
      "judge_wakes_shape",
      sql`typeof(${table.n}) = 'integer' AND ${table.n} >= 1
        AND typeof(${table.dueAt}) = 'integer' AND typeof(${table.createdAt}) = 'integer'
        AND ((${table.hook} IS NULL AND ${table.dueAt} > ${table.createdAt} AND ${table.eventId} IS NULL
            AND ${table.givenCiphertext} IS NULL AND ${table.ledgerCiphertext} IS NULL AND ${table.bytes} = 0)
          OR (${table.hook} IS NOT NULL AND ${table.hook} IN ('onUserTimer','onHongbaoTimer','onHongbaoRaise','onHongbaoEnd','onBackendEvent')
            AND typeof(${table.ranAt}) = 'integer' AND ${table.createdAt} = ${table.ranAt} AND ${table.ledgerCiphertext} IS NOT NULL
            AND typeof(${table.bytes}) = 'integer' AND ${table.bytes} >= 1
            AND (${table.hook} = 'onBackendEvent') = (${table.eventId} IS NOT NULL)))
        AND typeof(${table.tries}) = 'integer' AND ${table.tries} >= 0
        AND ((${table.failure} IS NULL) = (${table.failureDetail} IS NULL))
        AND ${table.ends} IN (0, 1)
        AND (${table.wakeAt} IS NULL OR typeof(${table.wakeAt}) = 'integer')
        AND (${table.notices} IS NULL OR (typeof(${table.notices}) = 'integer' AND ${table.notices} BETWEEN 0 AND 20))
        AND ((${table.ranAt} IS NULL AND ${table.judgedBefore} IS NULL AND ${table.title} IS NULL AND ${table.stateCiphertext} IS NULL
            AND ${table.view} IS NULL AND ${table.wakeAt} IS NULL AND ${table.notices} IS NULL AND ${table.reveal} IS NULL AND ${table.ends} = 0 AND ${table.notifiedAt} IS NULL)
          OR (typeof(${table.ranAt}) = 'integer' AND ${table.ranAt} >= ${table.dueAt} AND ${table.failure} IS NULL
            AND typeof(${table.judgedBefore}) = 'integer' AND ${table.judgedBefore} >= 0 AND ${table.title} IS NOT NULL
            AND (${table.notifiedAt} IS NULL OR typeof(${table.notifiedAt}) = 'integer')))`,
    ),
  ],
);

/**
 * One person a 到点执行 moved or spoke to (WakeOther), as
 * code_judgment_moves has them for a judgment. The numbers follow the pool
 * and never below 0: before and after are what they had.
 */
export const judgeWakeMoves = sqliteTable(
  "judge_wake_moves",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    n: integer("n").notNull(),
    /** Its place among others, from 0. */
    position: integer("position").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    addMinor: integer("add_minor").notNull(),
    beforeMinor: integer("before_minor").notNull(),
    afterMinor: integer("after_minor").notNull(),
    /** It settled them (a hook's; wake() settles nobody). */
    settles: integer("settles", { mode: "boolean" }).notNull().default(false),
    message: text("message"),
    /** To be told by 微通知, if they have one set aside for it (§4). */
    notify: integer("notify", { mode: "boolean" }).notNull().default(false),
    /** The last they are told, unless notified again: the rest set aside go back. */
    last: integer("last", { mode: "boolean" }).notNull().default(false),
    /** The wake's ran_at. */
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.n, table.position] }),
    foreignKey({
      name: "judge_wake_moves_wake_fk",
      columns: [table.activityId, table.n],
      foreignColumns: [judgeWakes.activityId, judgeWakes.n],
    }),
    // 我的记录 and the last thing it told them: one person's, newest first.
    uniqueIndex("judge_wake_moves_person_unique").on(
      table.activityId,
      table.userId,
      table.n,
    ),
    check(
      "judge_wake_moves_shape",
      sql`typeof(${table.position}) = 'integer' AND ${table.position} BETWEEN 0 AND 4999
        AND typeof(${table.addMinor}) = 'integer'
        AND typeof(${table.beforeMinor}) = 'integer' AND ${table.beforeMinor} >= 0
        AND typeof(${table.afterMinor}) = 'integer' AND ${table.afterMinor} >= 0
        AND (${table.message} IS NULL OR length(${table.message}) BETWEEN 1 AND 200)
        AND ${table.notify} IN (0, 1) AND (${table.notify} = 0 OR ${table.message} IS NOT NULL)
        AND ${table.settles} IN (0, 1)
        AND typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * 时间表 (docs/judge-hooks-design.md §5): what a 红包 written with hooks is
 * still to run or say, and when: its own timer, each person's timers and
 * the reminders they may turn on. A row is taken away once it ran, was put
 * off or taken back, as its person settles and as the 红包 ends.
 */
export const judgeTimers = sqliteTable(
  "judge_timers",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    /** Whose it is; "" for the 红包's own and for 加注. */
    userId: text("user_id").notNull(),
    kind: text("kind", {
      enum: ["hongbao", "raise", "user", "reminder"],
    }).notNull(),
    /**
     * What the code calls it; "" for the 红包's own; for 加注, the first of
     * them (activity_raises.seq) onHongbaoRaise has not been told of.
     */
    key: text("key").notNull(),
    /** On the minute. */
    dueAt: integer("due_at").notNull(),
    createdAt: integer("created_at").notNull(),
    /** Its 超时 so far. */
    tries: integer("tries").notNull().default(0),
    /** A reminder's words. */
    title: text("title"),
    message: text("message"),
    /** A reminder its person turned on; the others always. */
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    primaryKey({
      columns: [table.activityId, table.userId, table.kind, table.key],
    }),
    // What is next to run in one 红包, past however many reminders are on
    // before it; what is next of all, and the five-minute sweep's.
    index("judge_timers_run_idx")
      .on(table.activityId, table.dueAt)
      .where(sql`${table.kind} <> 'reminder'`),
    index("judge_timers_next_idx")
      .on(table.activityId, table.dueAt)
      .where(sql`${table.enabled} = 1`),
    index("judge_timers_due_idx")
      .on(table.dueAt, table.activityId)
      .where(sql`${table.enabled} = 1`),
    check(
      "judge_timers_shape",
      sql`${table.kind} IN ('hongbao','raise','user','reminder') AND (${table.kind} IN ('hongbao','raise')) = (${table.userId} = '')
        AND (${table.kind} = 'hongbao') = (${table.key} = '') AND length(${table.key}) <= 32
        AND typeof(${table.dueAt}) = 'integer' AND ${table.dueAt} % 60000 = 0 AND typeof(${table.createdAt}) = 'integer'
        AND typeof(${table.tries}) = 'integer' AND ${table.tries} >= 0
        AND (${table.kind} = 'reminder') = (${table.title} IS NOT NULL) AND (${table.title} IS NULL) = (${table.message} IS NULL)
        AND (${table.title} IS NULL OR (length(${table.title}) BETWEEN 1 AND 20 AND length(${table.message}) BETWEEN 1 AND 200))
        AND ${table.enabled} IN (0, 1) AND (${table.enabled} = 1 OR ${table.kind} = 'reminder')`,
    ),
  ],
);

/**
 * A hook's run besides submissions that went wrong
 * (docs/judge-hooks-design.md §6), as code_failures has a submission's: it
 * has no place among the runs, and what it was for may run again.
 */
export const judgeRunFailures = sqliteTable(
  "judge_run_failures",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    hook: text("hook").notNull(),
    eventId: text("event_id"),
    kind: text("kind", {
      enum: ["threw", "timeout", "invalid", "memory"],
    }).notNull(),
    detail: text("detail").notNull(),
    /** It paused the 红包. */
    paused: integer("paused", { mode: "boolean" }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("judge_run_failures_activity_time_idx").on(
      table.activityId,
      table.createdAt,
    ),
    check(
      "judge_run_failures_shape",
      sql`${table.hook} IN ('onUserTimer','onHongbaoTimer','onHongbaoRaise','onHongbaoEnd','onBackendEvent')
        AND ${table.kind} IN ('threw','timeout','invalid','memory') AND length(${table.detail}) <= 500
        AND ${table.paused} IN (0, 1) AND typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * Judgments whose 微通知 are still to be written
 * (docs/judge-hooks-design.md §7): put in with the judgment, taken out once
 * they are. A run's are noted on it instead (judge_wakes.notified_at).
 */
export const judgeNoticesDue = sqliteTable(
  "judge_notices_due",
  {
    submissionRowId: text("submission_row_id")
      .primaryKey()
      .references(() => codeJudgments.submissionRowId),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("judge_notices_due_time_idx").on(table.createdAt, table.activityId),
    check(
      "judge_notices_due_shape",
      sql`typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * What a 红包's backend pushed to it (docs/judge-hooks-design.md §3, §6):
 * kept as it came before it is answered, then run in the 红包's own line, one
 * event at a time. `users`: each item a submission for someone who takes
 * part (onBackendUserEvent), written as any other is; `hongbao`: one run
 * (onBackendEvent), a row of judge_wakes. Gone 7 days after the 红包 ends.
 */
export const judgeEvents = sqliteTable(
  "judge_events",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    /** The backend's own id for it: one that comes twice runs once. */
    id: text("id").notNull(),
    /** From 1, in the order they came. */
    seq: integer("seq").notNull(),
    kind: text("kind", { enum: ["users", "hongbao"] }).notNull(),
    /** Of a hongbao one, what the backend calls it. */
    type: text("type"),
    /** The backend, and which of its keys signed it (RFC 7638 thumbprint). */
    origin: text("origin").notNull(),
    key: text("key").notNull(),
    /** Of the body as it was signed (base64url SHA-256). */
    digest: text("digest").notNull(),
    /** What it says (encrypted JSON), until it is done. */
    bodyCiphertext: text("body_ciphertext"),
    items: integer("items").notNull(),
    /**
     * What became of a users one's items so far (JSON): `[index, id, code]`
     * each, and of one that was judged its submission's row.
     */
    results: text("results"),
    /** The run of a hongbao one (judge_wakes.n). */
    runN: integer("run_n"),
    /** Null while it waits or runs. */
    outcome: text("outcome", {
      enum: ["done", "failed", "ended", "paused", "stopped", "key", "full"],
    }),
    /** Why its code failed it. */
    detail: text("detail"),
    arrivedAt: integer("arrived_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.id] }),
    uniqueIndex("judge_events_seq_unique").on(table.activityId, table.seq),
    // One at a time; and the five-minute sweep's: those not done.
    uniqueIndex("judge_events_waiting_unique")
      .on(table.activityId)
      .where(sql`${table.finishedAt} IS NULL`),
    // People's items still to be judged, or their results to be written.
    index("judge_events_items_idx")
      .on(table.activityId)
      .where(
        sql`${table.kind} = 'users' AND ${table.bodyCiphertext} IS NOT NULL`,
      ),
    index("judge_events_finished_idx").on(table.finishedAt),
    check(
      "judge_events_shape",
      sql`length(${table.id}) BETWEEN 1 AND 64 AND ${table.id} NOT GLOB '*[^A-Za-z0-9._-]*'
        AND typeof(${table.seq}) = 'integer' AND ${table.seq} >= 1
        AND ${table.kind} IN ('users','hongbao') AND (${table.kind} = 'hongbao') = (${table.type} IS NOT NULL)
        AND typeof(${table.items}) = 'integer' AND ${table.items} BETWEEN 1 AND 500
        AND (${table.kind} = 'users' OR (${table.items} = 1 AND ${table.results} IS NULL))
        AND (${table.runN} IS NULL OR (${table.kind} = 'hongbao' AND ${table.outcome} IS NOT NULL AND ${table.outcome} = 'done'))
        AND (${table.outcome} IS NULL OR ${table.outcome} IN ('done','failed','ended','paused','stopped','key','full'))
        AND (${table.outcome} IS NULL) = (${table.finishedAt} IS NULL)
        AND (${table.detail} IS NULL OR length(${table.detail}) <= 500)
        AND typeof(${table.arrivedAt}) = 'integer' AND (${table.finishedAt} IS NULL OR typeof(${table.finishedAt}) = 'integer')`,
    ),
  ],
);

/**
 * The public keys each backend publishes at /.well-known/hb-keys.json, as
 * last read (docs/judge-hooks-design.md §3): what it signs with is checked by
 * them, never by any older than five minutes when something comes in.
 */
export const judgeBackendKeys = sqliteTable(
  "judge_backend_keys",
  {
    origin: text("origin").primaryKey(),
    /** `[{ kid, x, y, thumbprint }]`; null while none were ever read. */
    keys: text("keys"),
    fetchedAt: integer("fetched_at"),
    /** The last try, and what went wrong with it. */
    triedAt: integer("tried_at").notNull(),
    failure: text("failure"),
    /** When none of those before was among those read. */
    replacedAt: integer("replaced_at"),
  },
  (table) => [
    check(
      "judge_backend_keys_shape",
      sql`(${table.keys} IS NULL) = (${table.fetchedAt} IS NULL) AND (${table.keys} IS NULL OR json_valid(${table.keys}))
        AND typeof(${table.triedAt}) = 'integer'`,
    ),
  ],
);

/**
 * 停用的后端: nothing it pushes is taken, and no 判定器 reaches it. By the
 * 站长 for every 判定器 (judge_id empty), by a 判定器's author for their own.
 * The 站长 may stop every 红包 that uses it too (hongbao_stopped_at), then or
 * later; those left over are the maintenance task's (backend-stops.ts).
 */
export const judgeBackendStops = sqliteTable(
  "judge_backend_stops",
  {
    id: text("id").primaryKey(),
    origin: text("origin").notNull(),
    judgeId: text("judge_id").notNull().default(""),
    /** The 站长's words, which the authors of the 判定器 it was used by read. */
    reason: text("reason"),
    stoppedAt: integer("stopped_at").notNull(),
    stoppedByUserId: text("stopped_by_user_id")
      .notNull()
      .references(() => users.id),
    hongbaoStoppedAt: integer("hongbao_stopped_at"),
    hongbaoStoppedByUserId: text("hongbao_stopped_by_user_id").references(
      () => users.id,
    ),
    liftedAt: integer("lifted_at"),
    liftedByUserId: text("lifted_by_user_id").references(() => users.id),
  },
  (table) => [
    uniqueIndex("judge_backend_stops_active_unique")
      .on(table.origin, table.judgeId)
      .where(sql`${table.liftedAt} IS NULL`),
    // 操作记录 (admin/audit.ts): each move the 站长 made, by when.
    index("judge_backend_stops_admin_idx")
      .on(table.stoppedAt)
      .where(sql`${table.judgeId} = ''`),
    index("judge_backend_stops_hongbao_idx")
      .on(table.hongbaoStoppedAt)
      .where(sql`${table.hongbaoStoppedAt} IS NOT NULL`),
    index("judge_backend_stops_lifted_idx")
      .on(table.liftedAt)
      .where(sql`${table.judgeId} = '' AND ${table.liftedAt} IS NOT NULL`),
    check(
      "judge_backend_stops_shape",
      sql`(${table.reason} IS NULL OR length(${table.reason}) BETWEEN 1 AND 400) AND typeof(${table.stoppedAt}) = 'integer'
        AND (${table.hongbaoStoppedAt} IS NULL OR (${table.judgeId} = '' AND typeof(${table.hongbaoStoppedAt}) = 'integer'))
        AND (${table.hongbaoStoppedAt} IS NULL) = (${table.hongbaoStoppedByUserId} IS NULL)
        AND (${table.liftedAt} IS NULL OR typeof(${table.liftedAt}) = 'integer') AND (${table.liftedAt} IS NULL) = (${table.liftedByUserId} IS NULL)`,
    ),
  ],
);

/** A judgment the code failed: for its sender, who is told after five in a row. */
export const codeFailures = sqliteTable(
  "code_failures",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", {
      enum: ["threw", "timeout", "invalid", "memory"],
    }).notNull(),
    detail: text("detail").notNull(),
    createdAt: integer("created_at").notNull(),
    /** The hook that failed them; null for judge(). */
    hook: text("hook"),
    /** The backend's event it was one of (judge_events), its own id. */
    eventId: text("event_id"),
  },
  (table) => [
    index("code_failures_activity_time_idx").on(
      table.activityId,
      table.createdAt,
    ),
  ],
);

/**
 * 部署 (§5): one run of a sender's code and tests, counted per day. The
 * first run of a code by its sender deploys it; later ones rerun its tests
 * (migration 0041 holds `kind` to that). Written as it starts and finished
 * once, with `passed`, at its end.
 */
export const judgeChecks = sqliteTable(
  "judge_checks",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    protocol: integer("protocol").notNull(),
    fingerprint: text("fingerprint").notNull(),
    testsDigest: text("tests_digest").notNull(),
    passed: integer("passed", { mode: "boolean" }).notNull(),
    kind: text("kind", { enum: ["deploy", "rerun"] })
      .notNull()
      .default("deploy"),
    createdAt: integer("created_at").notNull(),
    /** Null while it runs, and for good when it was cut off. */
    finishedAt: integer("finished_at"),
    /**
     * 联网 (§9): the addresses the code exports (JSON array of prefixes),
     * written when the run finishes; null when it has none.
     */
    network: text("network"),
    /**
     * Written with hooks: what it exports (docs/judge-hooks-design.md §3),
     * `{ names, backend, only }` as JSON, written with the network. Null
     * when written the old way.
     */
    hooks: text("hooks"),
  },
  (table) => [
    index("judge_checks_user_time_idx").on(table.userId, table.createdAt),
    index("judge_checks_user_code_idx").on(
      table.userId,
      table.fingerprint,
      table.testsDigest,
    ),
    // 用量: the month's new versions, by person.
    index("judge_checks_kind_time_idx").on(table.kind, table.createdAt),
  ],
);

/**
 * 部署 (§5): a person's run under way. One at a time, so the day's counts
 * and 每月上限 a run read still hold when it is written; a run that died
 * leaves its lease to run out.
 */
export const judgeRunLeases = sqliteTable(
  "judge_run_leases",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id),
    token: text("token").notNull(),
    leaseUntil: integer("lease_until").notNull(),
  },
  (table) => [
    check(
      "judge_run_leases_valid",
      sql`length(${table.token}) = 36 AND typeof(${table.leaseUntil}) = 'integer'`,
    ),
  ],
);

/**
 * A 判定器's check() or 试一试 run for a sender (docs/judge-square-design.md
 * §3, §6): counted with runs toward the 50 a day nobody is shown (§5).
 */
export const judgeTries = sqliteTable(
  "judge_tries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: ["check", "try"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("judge_tries_user_time_idx").on(table.userId, table.createdAt),
    check(
      "judge_tries_shape",
      sql`${table.kind} IN ('check', 'try') AND typeof(${table.createdAt}) = 'integer'`,
    ),
  ],
);

/**
 * 判定器设置 (redesign/07 §10): 代码判定红包's switch, openings and deploys a
 * person may make a day (more for 🐟额 PLUS), and the 判定器 a month; one versioned row, written
 * as 🐟额's settings are.
 */
export const judgeSettings = sqliteTable(
  "judge_settings",
  {
    id: text("id").primaryKey(),
    version: integer("version").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    dailyOpenLimit: integer("daily_open_limit").notNull().default(3),
    /** 🐟额 PLUS and the 站长 open this many a day (2026-11-07). */
    dailyOpenLimitPlus: integer("daily_open_limit_plus").notNull().default(30),
    dailyDeployLimit: integer("daily_deploy_limit").notNull().default(2),
    /** 🐟额 PLUS and the 站长 deploy this many a day (2026-10-28). */
    dailyDeployLimitPlus: integer("daily_deploy_limit_plus")
      .notNull()
      .default(10),
    monthlyLimit: integer("monthly_limit").notNull().default(1000),
    /** 代码判定联网 (§9): off, code that exports network neither deploys nor opens. */
    networkEnabled: integer("network_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * 新写法 (docs/judge-hooks-design.md §9), who may deploy judge.js
     * written with hooks and who may open one: 0 nobody, 1 the 站长 both,
     * 2 the 站长 deploys and everyone opens, 3 everyone both.
     */
    hooksLevel: integer("hooks_level").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
    updatedByUserId: text("updated_by_user_id"),
  },
  (table) => [
    check("judge_settings_singleton", sql`${table.id} = 'global'`),
    check(
      "judge_settings_valid",
      sql`typeof(${table.version}) = 'integer' AND ${table.version} >= 1
        AND ${table.enabled} IN (0, 1) AND ${table.networkEnabled} IN (0, 1)
        AND typeof(${table.dailyOpenLimit}) = 'integer' AND ${table.dailyOpenLimit} BETWEEN 1 AND 1000
        AND typeof(${table.dailyOpenLimitPlus}) = 'integer' AND ${table.dailyOpenLimitPlus} BETWEEN 1 AND 1000
        AND typeof(${table.dailyDeployLimit}) = 'integer' AND ${table.dailyDeployLimit} BETWEEN 1 AND 1000
        AND typeof(${table.dailyDeployLimitPlus}) = 'integer' AND ${table.dailyDeployLimitPlus} BETWEEN 1 AND 1000
        AND typeof(${table.monthlyLimit}) = 'integer' AND ${table.monthlyLimit} BETWEEN 1 AND 1000000`,
    ),
  ],
);

export const judgeSettingChanges = sqliteTable(
  "judge_setting_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    /** The settings before and after, as JSON. */
    previous: text("previous").notNull(),
    next: text("next").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("judge_setting_changes_version_unique").on(table.nextVersion),
    index("judge_setting_changes_time_idx").on(table.createdAt, table.id),
  ],
);

/**
 * Every other setting's changes (admin/setting-changes.ts), from 0089 on:
 * `kind` is the table the setting is in, or the platform app's. `previous`
 * and `next` are JSON; a key's content is never in them, only which 版.
 */
export const settingChanges = sqliteTable(
  "setting_changes",
  {
    id: text("id").primaryKey(),
    kind: text("kind", {
      enum: [
        "notice_settings",
        "mini_settings",
        "personal_token_settings",
        "points_settings",
        "platform_app",
      ],
    }).notNull(),
    actorUserId: text("actor_user_id").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    previous: text("previous").notNull(),
    next: text("next").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("setting_changes_kind_time_idx").on(
      table.kind,
      table.createdAt,
      table.id,
    ),
  ],
);

/**
 * 发放份数额度 (docs/send-quota-design.md §3, §4, §6): one versioned row, its
 * switch off until the 站长 turns it on.
 */
export const shareQuotaSettings = sqliteTable(
  "share_quota_settings",
  {
    id: text("id").primaryKey(),
    version: integer("version").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    weeklyShares: integer("weekly_shares").notNull().default(3000),
    weeklySharesPlus: integer("weekly_shares_plus").notNull().default(3800),
    /** 额度包: a small and a large one, their prices in 分 of 🐟. */
    smallShares: integer("small_shares").notNull().default(100),
    smallMinor: integer("small_minor").notNull().default(1000),
    largeShares: integer("large_shares").notNull().default(1000),
    largeMinor: integer("large_minor").notNull().default(9000),
    packDays: integer("pack_days").notNull().default(14),
    updatedAt: integer("updated_at").notNull(),
    updatedByUserId: text("updated_by_user_id"),
  },
  (table) => [
    check("share_quota_settings_singleton", sql`${table.id} = 'global'`),
    check(
      "share_quota_settings_valid",
      sql`typeof(${table.version}) = 'integer' AND ${table.version} >= 1 AND ${table.enabled} IN (0, 1)
        AND typeof(${table.weeklyShares}) = 'integer' AND ${table.weeklyShares} BETWEEN 1 AND 1000000
        AND typeof(${table.weeklySharesPlus}) = 'integer' AND ${table.weeklySharesPlus} BETWEEN 1 AND 1000000
        AND typeof(${table.smallShares}) = 'integer' AND ${table.smallShares} BETWEEN 1 AND 1000000
        AND typeof(${table.largeShares}) = 'integer' AND ${table.largeShares} BETWEEN 1 AND 1000000
        AND typeof(${table.smallMinor}) = 'integer' AND ${table.smallMinor} >= 1
        AND typeof(${table.largeMinor}) = 'integer' AND ${table.largeMinor} >= 1
        AND typeof(${table.packDays}) = 'integer' AND ${table.packDays} BETWEEN 1 AND 365`,
    ),
  ],
);

export const shareQuotaSettingChanges = sqliteTable(
  "share_quota_setting_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    previousVersion: integer("previous_version").notNull(),
    nextVersion: integer("next_version").notNull(),
    /** The settings before and after, as JSON. */
    previous: text("previous").notNull(),
    next: text("next").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("share_quota_setting_changes_version_unique").on(
      table.nextVersion,
    ),
    index("share_quota_setting_changes_time_idx").on(table.createdAt, table.id),
  ],
);

/**
 * 额度包 bought (§4): one row a purchase, paid by the 转账 it names. What is
 * left of it is its shares less what share_quota_pack_uses took.
 */
export const shareQuotaPacks = sqliteTable(
  "share_quota_packs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    transferId: text("transfer_id")
      .notNull()
      .references(() => balanceTransfers.id),
    shares: integer("shares").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("share_quota_packs_transfer_unique").on(table.transferId),
    index("share_quota_packs_user_idx").on(table.userId, table.expiresAt),
    check(
      "share_quota_packs_valid",
      sql`typeof(${table.shares}) = 'integer' AND ${table.shares} >= 1
        AND typeof(${table.amountMinor}) = 'integer' AND ${table.amountMinor} >= 1
        AND ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

/**
 * What a 红包 (or a 加注's 加名额) took of its opener's 份数 (§2): `units`
 * in all, `pack_units` of them from 额度包, the rest from the free ones of
 * the week it opens in. Given back whole when its 定时开放 is taken back,
 * or for the 份 nobody took once it has ended: 额度包 first, so of the free
 * ones it keeps units - MAX(pack_units, returned_units). `released_at`:
 * settled, nothing more comes back.
 */
export const shareQuotaUses = sqliteTable(
  "share_quota_uses",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    raiseId: text("raise_id").references(() => activityRaises.id),
    /** Monday 0:00 in Beijing of the week it opens in, and when it opens. */
    weekAt: integer("week_at").notNull(),
    opensAt: integer("opens_at").notNull(),
    /** Its 份, from this place in the 红包 on (a 加名额 comes after). */
    firstPosition: integer("first_position").notNull(),
    shares: integer("shares").notNull(),
    /** How long it stays open, 3 days at least: shares × this ÷ 3 days. */
    rateMs: integer("rate_ms").notNull(),
    units: integer("units").notNull(),
    packUnits: integer("pack_units").notNull(),
    returnedUnits: integer("returned_units").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    releasedAt: integer("released_at"),
  },
  (table) => [
    uniqueIndex("share_quota_uses_activity_unique")
      .on(table.activityId)
      .where(sql`${table.raiseId} IS NULL AND ${table.releasedAt} IS NULL`),
    uniqueIndex("share_quota_uses_raise_unique")
      .on(table.raiseId)
      .where(sql`${table.raiseId} IS NOT NULL`),
    index("share_quota_uses_activity_idx").on(table.activityId),
    index("share_quota_uses_week_idx").on(
      table.userId,
      table.weekAt,
      table.units,
      table.packUnits,
      table.returnedUnits,
    ),
    check(
      "share_quota_uses_valid",
      sql`typeof(${table.shares}) = 'integer' AND ${table.shares} >= 1 AND ${table.firstPosition} >= 0
        AND typeof(${table.rateMs}) = 'integer' AND ${table.rateMs} >= 259200000
        AND typeof(${table.units}) = 'integer' AND ${table.units} >= ${table.shares}
        AND typeof(${table.packUnits}) = 'integer' AND ${table.packUnits} BETWEEN 0 AND ${table.units}
        AND typeof(${table.returnedUnits}) = 'integer' AND ${table.returnedUnits} BETWEEN 0 AND ${table.units}`,
    ),
  ],
);

/** Which 额度包 a use took from, the first to expire first (`seq`). */
export const shareQuotaPackUses = sqliteTable(
  "share_quota_pack_uses",
  {
    useId: text("use_id")
      .notNull()
      .references(() => shareQuotaUses.id),
    packId: text("pack_id")
      .notNull()
      .references(() => shareQuotaPacks.id),
    seq: integer("seq").notNull(),
    units: integer("units").notNull(),
    returned: integer("returned").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.useId, table.seq] }),
    index("share_quota_pack_uses_pack_idx").on(
      table.packId,
      table.units,
      table.returned,
    ),
    check(
      "share_quota_pack_uses_valid",
      sql`${table.seq} >= 0 AND typeof(${table.units}) = 'integer' AND ${table.units} >= 1
        AND typeof(${table.returned}) = 'integer' AND ${table.returned} BETWEEN 0 AND ${table.units}`,
    ),
  ],
);

/**
 * 用量记录 (§7): a 判定器 (its Dynamic Worker's ID) the first time it is
 * used on a UTC day, as Cloudflare bills them, and what used it that day.
 * Whose it is and which 红包 come from the first use (a deploy before
 * opening is its author's); kept 90 days.
 */
export const judgeUsage = sqliteTable(
  "judge_usage",
  {
    /** The UTC day, 2026-10-25. */
    day: text("day").notNull(),
    sandboxId: text("sandbox_id").notNull(),
    /** The protocol its runtime is (sandboxId's "v1", "v2"). */
    protocol: integer("protocol").notNull().default(1),
    fingerprint: text("fingerprint").notNull(),
    /**
     * A 联网 红包's own 判定器 (§9.7): its sandboxId names the 红包 after
     * the code, so the gateway knows whose requests it sends.
     */
    networked: integer("networked", { mode: "boolean" })
      .notNull()
      .default(false),
    /** Its sandbox after timeouts moved on (sandboxId's ":n"); 0 at first. */
    fresh: integer("fresh").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    activityId: text("activity_id").references(() => activities.id),
    deploys: integer("deploys").notNull().default(0),
    reruns: integer("reruns").notNull().default(0),
    /** Claims it judged (paid or not). */
    claims: integer("claims").notNull().default(0),
    timeouts: integer("timeouts").notNull().default(0),
    /** Of the timeouts, those that moved on to a fresh sandbox. */
    switches: integer("switches").notNull().default(0),
    /** 联网: requests its judgments sent out. */
    fetches: integer("fetches").notNull().default(0),
    /** 判定器's check() and 试一试 (docs/judge-square-design.md §3, §6). */
    tries: integer("tries").notNull().default(0),
    /**
     * check() and explain() as a sender fills the form (§3.3, 填表试算): not
     * the sender's runs a day, kept apart for the 站长.
     */
    fills: integer("fills").notNull().default(0),
    firstAt: integer("first_at").notNull(),
    lastAt: integer("last_at").notNull(),
  },
  (table) => [
    // Days in order: a month, the last 30 days and pruning read ranges.
    primaryKey({ columns: [table.day, table.sandboxId] }),
    check(
      "judge_usage_shape",
      sql`length(${table.fingerprint}) = 64
        AND ${table.protocol} IN (1, 2, 3, 4, 5) AND ${table.networked} IN (0, 1)
        AND (${table.networked} = 0 OR (${table.protocol} >= 2 AND ${table.activityId} IS NOT NULL))
        AND typeof(${table.fresh}) = 'integer' AND ${table.fresh} BETWEEN 0 AND 3
        AND ${table.sandboxId} = 'judge:v' || ${table.protocol} || ':' || ${table.fingerprint}
          || CASE WHEN ${table.networked} = 1 THEN ':' || ${table.activityId} ELSE '' END
          || CASE WHEN ${table.fresh} > 0 THEN ':' || ${table.fresh} ELSE '' END
        AND typeof(${table.fetches}) = 'integer' AND ${table.fetches} >= 0
        AND typeof(${table.tries}) = 'integer' AND ${table.tries} >= 0
        AND typeof(${table.firstAt}) = 'integer' AND typeof(${table.lastAt}) = 'integer' AND ${table.firstAt} <= ${table.lastAt}
        AND ${table.day} = strftime('%Y-%m-%d', ${table.firstAt} / 1000, 'unixepoch')
        AND typeof(${table.deploys}) = 'integer' AND ${table.deploys} >= 0
        AND typeof(${table.reruns}) = 'integer' AND ${table.reruns} >= 0
        AND typeof(${table.claims}) = 'integer' AND ${table.claims} >= 0
        AND typeof(${table.timeouts}) = 'integer' AND ${table.timeouts} >= 0
        AND typeof(${table.switches}) = 'integer' AND ${table.switches} BETWEEN 0 AND ${table.timeouts}`,
    ),
  ],
);

/**
 * 施工中 (docs/roadmap-design.md §6): each thing asked for, being built,
 * done or declined, and who asked; a merged one points at the one it went
 * into. Its votes are counted here as they are given (roadmap_votes).
 */
export const roadmapItems = sqliteTable(
  "roadmap_items",
  {
    id: text("id").primaryKey(),
    status: text("status", {
      enum: ["request", "building", "done", "declined", "merged"],
    }).notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    /** 不做's reason. */
    reason: text("reason"),
    mergedInto: text("merged_into").references(
      (): AnySQLiteColumn => roadmapItems.id,
    ),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    votes: integer("votes").notNull().default(0),
    startedAt: integer("started_at"),
    doneAt: integer("done_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("roadmap_items_hot_idx").on(
      table.status,
      table.votes,
      table.createdAt,
    ),
    index("roadmap_items_new_idx").on(table.status, table.createdAt),
    index("roadmap_items_done_idx").on(table.status, table.doneAt),
    check(
      "roadmap_items_shape",
      sql`length(${table.title}) BETWEEN 1 AND 40 AND ${table.title} = trim(${table.title})
        AND length(${table.detail}) <= 500 AND typeof(${table.votes}) = 'integer' AND ${table.votes} >= 0
        AND (${table.reason} IS NULL OR length(${table.reason}) BETWEEN 1 AND 100)
        AND ((${table.status} = 'merged') = (${table.mergedInto} IS NOT NULL))`,
    ),
  ],
);

/** The 站长's lines on one being built (§2.1), the latest on its card. */
export const roadmapNotes = sqliteTable(
  "roadmap_notes",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => roadmapItems.id),
    text: text("text").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("roadmap_notes_item_idx").on(table.itemId, table.createdAt),
    check("roadmap_notes_shape", sql`length(${table.text}) BETWEEN 1 AND 100`),
  ],
);

/** 点赞 (§2.4): one a person a thing. */
export const roadmapVotes = sqliteTable(
  "roadmap_votes",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => roadmapItems.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.userId] })],
);

/** 网站管理 · 施工 (§4): what the 站长 did, for 操作记录. */
export const roadmapChanges = sqliteTable(
  "roadmap_changes",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => users.id),
    itemId: text("item_id")
      .notNull()
      .references(() => roadmapItems.id),
    action: text("action", {
      enum: [
        "create",
        "start",
        "note",
        "done",
        "decline",
        "back",
        "merge",
        "hide",
        "unhide",
        "edit",
      ],
    }).notNull(),
    /** Its title then; the reason, the line, or what it went into. */
    title: text("title").notNull(),
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("roadmap_changes_time_idx").on(table.createdAt)],
);

/**
 * A 打赏卡 (docs/tip-design.md §2): what others tip its owner through, in
 * the 社区, on its ☕ page or embedded outside. Never deleted (its tips keep
 * pointing at it); stopped instead.
 */
export const tipCards = sqliteTable(
  "tip_cards",
  {
    id: text("id").primaryKey(),
    /** In its addresses: /☕/<code>, the mini app's `tip`. */
    code: text("code").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    /** Only its owner sees it. */
    name: text("name").notNull(),
    style: text("style", { enum: ["simple", "standard"] }).notNull(),
    palette: text("palette", {
      enum: ["lake", "coffee", "jade", "grape"],
    }).notNull(),
    /** Empty: the card reads “打赏 <昵称>”. */
    prompt: text("prompt").notNull().default(""),
    /** JSON: [{ amountMinor, label }], 1–4 of them. */
    amounts: text("amounts").notNull(),
    defaultIndex: integer("default_index").notNull().default(0),
    allowOther: integer("allow_other", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 目标 (标准 only): null is off; counted from goal_since. */
    goalMinor: integer("goal_minor"),
    goalSince: integer("goal_since"),
    showRecent: integer("show_recent", { mode: "boolean" })
      .notNull()
      .default(false),
    showTop: integer("show_top", { mode: "boolean" }).notNull().default(false),
    linkKind: text("link_kind", { enum: ["none", "profile", "topic"] })
      .notNull()
      .default("none"),
    linkTopicId: text("link_topic_id"),
    linkTitle: text("link_title"),
    linkUrl: text("link_url"),
    version: integer("version").notNull().default(1),
    stoppedAt: integer("stopped_at"),
    /** Stopped by the 站长, and why (the owner cannot start it again). */
    stoppedByAdminId: text("stopped_by_admin_id"),
    stopReason: text("stop_reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("tip_cards_code_unique").on(table.code),
    index("tip_cards_owner_idx").on(table.ownerId, table.createdAt, table.id),
    // 操作记录: those the 站长 stopped.
    index("tip_cards_admin_stopped_idx")
      .on(table.stoppedAt, table.id)
      .where(sql`${table.stoppedByAdminId} IS NOT NULL`),
    check(
      "tip_cards_valid",
      sql`length(${table.code}) BETWEEN 4 AND 16 AND ${table.defaultIndex} BETWEEN 0 AND 3
        AND (${table.goalMinor} IS NULL) = (${table.goalSince} IS NULL)
        AND (${table.goalMinor} IS NULL OR (${table.style} = 'standard' AND ${table.goalMinor} BETWEEN 100 AND 10000000))
        AND (${table.linkKind} = 'topic') = (${table.linkTopicId} IS NOT NULL)
        AND ${table.version} >= 1`,
    ),
  ],
);

/**
 * One tip (docs/tip-design.md §5): through Credit 站 into the owner's 商户
 * (an order this site makes and checks), from 🐟额 (a 转账, written with
 * it), or from the tipper's own 商户. A guest's has no tipper.
 */
export const tips = sqliteTable(
  "tips",
  {
    id: text("id").primaryKey(),
    cardId: text("card_id")
      .notNull()
      .references(() => tipCards.id),
    cardVersion: integer("card_version").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    tipperId: text("tipper_id").references(() => users.id),
    amountMinor: integer("amount_minor").notNull(),
    method: text("method", {
      enum: ["checkout", "merchant", "balance"],
    }).notNull(),
    message: text("message"),
    messageHidden: integer("message_hidden", { mode: "boolean" })
      .notNull()
      .default(false),
    status: text("status", {
      enum: ["pending", "done", "unpaid", "sending", "not_sent"],
    }).notNull(),
    notSentReason: text("not_sent_reason"),
    via: text("via", { enum: ["web", "mini", "embed"] }).notNull(),
    requestId: text("request_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    /** Credit 站: the owner's 商户 as it was when the order was made. */
    merchantId: text("merchant_id").references(() => merchants.id),
    clientId: text("client_id"),
    credentialVersion: integer("credential_version"),
    businessNo: text("business_no"),
    orderName: text("order_name"),
    returnUrl: text("return_url"),
    externalOrderId: text("external_order_id"),
    flag: text("flag", { enum: ["mismatch", "reversed"] }),
    submittedAt: integer("submitted_at"),
    lastCheckedAt: integer("last_checked_at"),
    lastCheckResult: text("last_check_result"),
    /** Claimed before each real check, so one is asked at most every 5 s. */
    checkClaimedAt: integer("check_claimed_at").notNull().default(0),
    /** 🐟额: the 转账 written with it. */
    transferId: text("transfer_id").references(() => balanceTransfers.id),
    /** 我的商户: the payment from the tipper's 商户. */
    paymentTaskId: text("payment_task_id"),
    createdAt: integer("created_at").notNull(),
    doneAt: integer("done_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("tips_request_unique")
      .on(table.tipperId, table.requestId)
      .where(sql`${table.tipperId} IS NOT NULL`),
    uniqueIndex("tips_guest_request_unique")
      .on(table.requestId)
      .where(sql`${table.tipperId} IS NULL`),
    uniqueIndex("tips_business_no_unique")
      .on(table.businessNo)
      .where(sql`${table.businessNo} IS NOT NULL`),
    uniqueIndex("tips_transfer_unique")
      .on(table.transferId)
      .where(sql`${table.transferId} IS NOT NULL`),
    index("tips_card_done_idx").on(table.cardId, table.status, table.doneAt),
    // A card's numbers and 总榜 read from the index alone (sweep 2026-11-21).
    index("tips_card_people_idx").on(
      table.cardId,
      table.status,
      table.flag,
      table.tipperId,
      table.amountMinor,
      table.doneAt,
    ),
    index("tips_owner_time_idx").on(table.ownerId, table.createdAt, table.id),
    index("tips_tipper_time_idx").on(table.tipperId, table.createdAt, table.id),
    index("tips_status_time_idx").on(table.status, table.createdAt),
    check(
      "tips_valid",
      sql`${table.amountMinor} BETWEEN 100 AND 200000
        AND (${table.tipperId} IS NULL OR ${table.tipperId} <> ${table.ownerId})
        AND (${table.message} IS NULL OR length(${table.message}) BETWEEN 1 AND 50)
        AND (${table.status} = 'done') = (${table.doneAt} IS NOT NULL)
        AND (${table.method} <> 'checkout' OR (${table.businessNo} IS NOT NULL AND ${table.merchantId} IS NOT NULL AND ${table.status} IN ('pending','done','unpaid')))
        AND (${table.method} <> 'balance' OR (${table.transferId} IS NOT NULL AND ${table.tipperId} IS NOT NULL AND ${table.status} = 'done'))
        AND (${table.method} <> 'merchant' OR (${table.tipperId} IS NOT NULL AND ${table.status} IN ('sending','done','not_sent')))`,
    ),
  ],
);

/**
 * 三方积分 (docs/third-party-points-design.md): another site's points a
 * PLUS member registered (§1), its config (§6), self-test (§4), review (§7)
 * and breaker (§5).
 */
export const pointsSystems = sqliteTable(
  "points_systems",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    status: text("status", {
      enum: ["draft", "reviewing", "online", "paused", "retired"],
    }).notNull(),
    name: text("name").notNull(),
    unit: text("unit").notNull(),
    /** 最小单位 in 分. */
    step: integer("step").notNull(),
    issuerName: text("issuer_name").notNull(),
    baseUrl: text("base_url").notNull(),
    host: text("host").notNull(),
    intro: text("intro").notNull().default(""),
    keyGuide: text("key_guide").notNull().default(""),
    noRecipient: text("no_recipient").notNull().default(""),
    arrival: text("arrival").notNull().default(""),
    notAllowed: text("not_allowed").notNull().default(""),
    insufficient: text("insufficient").notNull().default(""),
    keyInvalid: text("key_invalid").notNull().default(""),
    rate: integer("rate").notNull().default(10),
    /** Bumped when base_url or step change: a new self-test is needed. */
    endpointVersion: integer("endpoint_version").notNull().default(1),
    testKeyCiphertext: text("test_key_ciphertext"),
    testKeyVersion: integer("test_key_version").notNull().default(0),
    testRecipientId: text("test_recipient_id"),
    /** The last passed self-test, for this endpoint_version. */
    passedTestId: text("passed_test_id"),
    passedEndpointVersion: integer("passed_endpoint_version"),
    lastTestStartedAt: integer("last_test_started_at"),
    submittedAt: integer("submitted_at"),
    reviewedAt: integer("reviewed_at"),
    reviewedBy: text("reviewed_by").references(() => users.id),
    reviewNote: text("review_note"),
    onlineAt: integer("online_at"),
    /** Who paused it: the 站长 or the owner (retired too). */
    pausedBy: text("paused_by"),
    pausedAt: integer("paused_at"),
    /** Why it was paused, as its pauser wrote it (§17); cleared on 恢复. */
    pauseReason: text("pause_reason"),
    retiredAt: integer("retired_at"),
    /** 熔断 (§5): answers missed in a row, and until when it rests. */
    missedInRow: integer("missed_in_row").notNull().default(0),
    breakerUntil: integer("breaker_until"),
    /** 私信通知: this outage was told (notification-design §3.3); cleared on the next answer. */
    breakerNoticedAt: integer("breaker_noticed_at"),
    version: integer("version").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("points_systems_owner_idx").on(table.ownerId, table.createdAt),
    index("points_systems_status_idx").on(table.status, table.updatedAt),
    uniqueIndex("points_systems_name_unique")
      .on(sql`lower(${table.name})`)
      .where(sql`${table.status} <> 'retired'`),
    check(
      "points_systems_valid",
      sql`${table.status} IN ('draft','reviewing','online','paused','retired')
        AND ${table.step} BETWEEN 1 AND 10000000000
        AND ${table.rate} BETWEEN 1 AND 100
        AND ${table.version} >= 1 AND ${table.endpointVersion} >= 1
        AND length(${table.baseUrl}) BETWEEN 9 AND 200
        AND (${table.baseUrl} LIKE 'https://%' OR ${table.baseUrl} LIKE 'http://127.0.0.1:%')`,
    ),
  ],
);

/** Each change of a 三方积分's words (§6), before and after; seen by the 站长. */
export const pointsCopyChanges = sqliteTable(
  "points_copy_changes",
  {
    id: text("id").primaryKey(),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id),
    field: text("field").notNull(),
    before: text("before").notNull(),
    after: text("after").notNull(),
    createdAt: integer("created_at").notNull(),
    seenAt: integer("seen_at"),
  },
  (table) => [
    index("points_copy_changes_system_idx").on(table.systemId, table.createdAt),
    index("points_copy_changes_unseen_idx")
      .on(table.createdAt)
      .where(sql`${table.seenAt} IS NULL`),
  ],
);

/**
 * 操作记录 (docs/third-party-points-design.md §17): what happened to a
 * system and who did it — review, 暂停 and 恢复 with their reasons, 下架,
 * endpoint and rate changes, the breaker, self-tests, the 站长's actions on
 * payouts. Written with the change it records; never edited.
 */
export const pointsEvents = sqliteTable(
  "points_events",
  {
    id: text("id").primaryKey(),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    at: integer("at").notNull(),
    actor: text("actor", { enum: ["admin", "owner", "system"] }).notNull(),
    actorId: text("actor_id").references(() => users.id),
    action: text("action").notNull(),
    note: text("note"),
  },
  (table) => [
    index("points_events_system_time_idx").on(
      table.systemId,
      sql`${table.at} DESC`,
      sql`${table.id} DESC`,
    ),
    // 操作记录: the 站长's own moves.
    index("points_events_admin_time_idx")
      .on(table.at, table.id)
      .where(sql`${table.actor} = 'admin'`),
  ],
);

/** 接入自检 (§4): one run, its steps as JSON (keys masked). */
export const pointsSelfTests = sqliteTable(
  "points_self_tests",
  {
    id: text("id").primaryKey(),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    startedBy: text("started_by")
      .notNull()
      .references(() => users.id),
    endpointVersion: integer("endpoint_version").notNull(),
    baseUrl: text("base_url").notNull(),
    step: integer("step").notNull(),
    status: text("status", { enum: ["running", "passed", "failed"] }).notNull(),
    steps: text("steps").notNull().default("[]"),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    index("points_self_tests_system_idx").on(table.systemId, table.startedAt),
  ],
);

/** A sender's key at an issuer (§8): one each per points system, encrypted. */
export const pointsKeys = sqliteTable(
  "points_keys",
  {
    id: text("id").primaryKey(),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    ciphertext: text("ciphertext").notNull(),
    /** The account the issuer said the key pays from, at the last check. */
    accountId: text("account_id"),
    accountUsername: text("account_username"),
    status: text("status", { enum: ["ok", "invalid"] }).notNull(),
    checkedAt: integer("checked_at").notNull(),
    removedAt: integer("removed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("points_keys_owner_unique")
      .on(table.systemId, table.authorId)
      .where(sql`${table.removedAt} IS NULL`),
    index("points_keys_author_idx").on(table.authorId, table.createdAt),
  ],
);

/**
 * One payout of a 三方积分红包 (§5): a claim's share sent through the
 * issuer's 发放, its order number fixed. No queued waits: business answers
 * end it at once, missed answers are tried again at most three times.
 */
export const pointsPayments = sqliteTable(
  "points_payments",
  {
    id: text("id").primaryKey(),
    claimId: text("claim_id")
      .notNull()
      .references(() => claims.id),
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => users.id),
    recipientExternalId: text("recipient_external_id").notNull(),
    recipientUsername: text("recipient_username").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    outTradeNo: text("out_trade_no").notNull(),
    /**
     * pending (to send), sending (leased), confirmed, held (找不到收款人:
     * may be sent once more until resend_until), unknown (结果不明, for the
     * 站长), failed (未发出).
     */
    status: text("status", {
      enum: ["pending", "sending", "confirmed", "held", "unknown", "failed"],
    }).notNull(),
    /** The issuer's answer or ours: insufficient, no_recipient, network… */
    reason: text("reason"),
    tradeNo: text("trade_no"),
    /** Sends that got no answer, tried again at most three times. */
    misses: integer("misses").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    resendCount: integer("resend_count").notNull().default(0),
    resendUntil: integer("resend_until"),
    /** The next send or query is due then; null when nothing is left to do. */
    nextRunAt: integer("next_run_at"),
    /** Whether a query must come first: the last send got no answer. */
    queryFirst: integer("query_first", { mode: "boolean" })
      .notNull()
      .default(false),
    leaseToken: text("lease_token"),
    leaseUntil: integer("lease_until"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    doneAt: integer("done_at"),
  },
  (table) => [
    uniqueIndex("points_payments_claim_unique").on(table.claimId),
    uniqueIndex("points_payments_trade_unique").on(table.outTradeNo),
    index("points_payments_due_idx")
      .on(table.nextRunAt)
      .where(sql`${table.nextRunAt} IS NOT NULL`),
    // One 红包's payouts by status, the latest change first (§7 records).
    index("points_payments_activity_idx").on(
      table.activityId,
      table.status,
      table.updatedAt,
    ),
    index("points_payments_system_idx").on(
      table.systemId,
      table.status,
      table.updatedAt,
    ),
    index("points_payments_author_idx").on(table.authorId, table.createdAt),
    // The 5-minute sweep (§13): leases that outlived their run, and 找不到收款人
    // past their resend time (sweep 2026-11-21, B5).
    index("points_payments_status_lease_idx").on(
      table.status,
      table.leaseUntil,
    ),
    // 发放记录's search (§7): a recipient's payouts, and the issuer's number.
    index("points_payments_recipient_idx").on(
      table.systemId,
      table.recipientExternalId,
      table.updatedAt,
    ),
    index("points_payments_trade_no_idx")
      .on(table.tradeNo)
      .where(sql`${table.tradeNo} IS NOT NULL`),
    check(
      "points_payments_valid",
      sql`${table.amountMinor} > 0
        AND ${table.status} IN ('pending','sending','confirmed','held','unknown','failed')
        AND (${table.status} = 'confirmed') = (${table.tradeNo} IS NOT NULL)
        AND ${table.misses} BETWEEN 0 AND 3
        AND ${table.resendCount} BETWEEN 0 AND 1`,
    ),
  ],
);

/** Each call to an issuer (§7): for the 站长's numbers, kept 30 days. */
export const pointsCalls = sqliteTable(
  "points_calls",
  {
    id: text("id").primaryKey(),
    systemId: text("system_id")
      .notNull()
      .references(() => pointsSystems.id),
    kind: text("kind", { enum: ["balance", "transfer", "query"] }).notNull(),
    /** The answer's result, or none when there was no answer. */
    result: text("result").notNull(),
    httpStatus: integer("http_status"),
    ms: integer("ms").notNull(),
    paymentId: text("payment_id"),
    at: integer("at").notNull(),
  },
  (table) => [
    index("points_calls_system_time_idx").on(table.systemId, table.at),
    index("points_calls_time_idx").on(table.at),
  ],
);

/** The site switch for 三方积分 (§1), versioned like 🐟额's. */
export const pointsSettings = sqliteTable(
  "points_settings",
  {
    id: text("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [check("points_settings_singleton", sql`${table.id} = 'global'`)],
);

/**
 * 社区小程序's 中转 (docs/mini-app-design.md §8): the 社区 opens only the
 * exact addresses an app version declares, so the app opens one fixed
 * address here (/magic) and says first where it should lead. One row per
 * LINUX DO id, the last one asked; /magic reads it for whoever is signed in.
 */
export const miniHops = sqliteTable("mini_hops", {
  linuxDoId: text("linux_do_id").primaryKey(),
  /** A path on 红包站, or a Credit 站 address (an 打赏's cashier). */
  target: text("target").notNull(),
  createdAt: integer("created_at").notNull(),
});

/**
 * 私信通知 (docs/notification-design.md §2.3): every notice made, one per
 * event (dedupe_key), sent by the queue. The body is cleared after 30 days;
 * the row stays, so an event is never told twice.
 */
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status", {
      enum: ["queued", "sent", "skipped", "failed"],
    }).notNull(),
    /** Why skipped or failed. */
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    /** A queued row's: when it is next due (§2.3); the cron goes by it. */
    updatedAt: integer("updated_at").notNull(),
    sentAt: integer("sent_at"),
    /**
     * Which way a sent one went (§2.5): the 社区's mailbox, or Cloudflare's
     * 发信 once that is full. Each way's allowance is counted from these.
     */
    channel: text("channel", { enum: ["linux_do", "cloudflare", "mini"] }),
    /**
     * What it says as a 微通知, for the kinds that can go that way
     * (docs/mini-app-design.md §11): JSON, notices/mini.ts MiniText.
     */
    mini: text("mini"),
  },
  (table) => [
    uniqueIndex("notifications_dedupe_key_unique").on(table.dedupeKey),
    index("notifications_user_created_idx").on(table.userId, table.createdAt),
    index("notifications_status_updated_idx").on(table.status, table.updatedAt),
    index("notifications_created_idx").on(table.createdAt),
    index("notifications_channel_sent_idx").on(table.channel, table.sentAt),
  ],
);

/**
 * 微通知's permits (docs/mini-app-design.md §11): each is one private
 * message the 社区 will send for the mini app, because the person agreed to
 * it there, within 30 days. The token is sealed; its digest keeps one from
 * being kept twice. `sending` is held by a notice whose answer was lost: it
 * is asked again with the same token and words, which the 社区 sends once.
 */
export const miniPermits = sqliteTable(
  "mini_permits",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    tokenCiphertext: text("token_ciphertext").notNull(),
    deliveryUrl: text("delivery_url").notNull(),
    template: text("template").notNull(),
    /**
     * "any" (可用), or what it is set aside for (已预留): "square",
     * "opening:<红包>", "draw:<红包>". "square:<红包>": spent on it.
     */
    reservedFor: text("reserved_for").notNull(),
    state: text("state", {
      enum: ["ready", "sending", "used", "dead"],
    }).notNull(),
    noticeId: text("notice_id"),
    /** The words it was sent with, for asking again. */
    params: text("params"),
    /** The 社区's last answer about it, when it was not taken. */
    lastCode: text("last_code"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("mini_permits_token_unique").on(table.tokenHash),
    index("mini_permits_user_idx").on(
      table.userId,
      table.state,
      table.expiresAt,
    ),
    index("mini_permits_notice_idx")
      .on(table.noticeId)
      .where(sql`${table.noticeId} IS NOT NULL`),
    // The sweep's (notices/mini.ts): what is kept, and what is held.
    index("mini_permits_reserved_idx")
      .on(table.reservedFor)
      .where(sql`${table.state} = 'ready'`),
    index("mini_permits_held_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'sending'`),
    index("mini_permits_expires_idx").on(table.expiresAt),
  ],
);

/**
 * 社区小程序 in 网站管理 (docs/mini-app-design.md §11): 微通知 (off until
 * the version that has it is out), which kinds go that way, and its 公告.
 */
export const miniSettings = sqliteTable(
  "mini_settings",
  {
    id: text("id").primaryKey(),
    noticesOn: integer("notices_on", { mode: "boolean" })
      .notNull()
      .default(false),
    /** The kinds turned off, as JSON (MINI_NOTICE_KINDS). */
    kindsOff: text("kinds_off").notNull().default("[]"),
    /** 发红包 in the app (docs/mini-app-design.md §13). */
    sendOn: integer("send_on", { mode: "boolean" }).notNull().default(false),
    /** 公告, as JSON (MiniBoardEntry[]). */
    board: text("board").notNull().default("[]"),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [check("mini_settings_singleton", sql`${table.id} = 'global'`)],
);

/** A 私信通知 kind someone turned off (or back on): no row is on. */
export const notificationSettings = sqliteTable(
  "notification_settings",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.category] })],
);

/** 开放时通知我: who waits for a timed 红包 to open (§3.1). */
export const openingWatchers = sqliteTable(
  "opening_watchers",
  {
    activityId: text("activity_id")
      .notNull()
      .references(() => activities.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
    /** Set before 微通知 (2026-12-28): a mail tells it if no 微通知 does. */
    mail: integer("mail", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.userId] }),
    index("opening_watchers_user_idx").on(table.userId),
  ],
);

/**
 * 红包广场's 有新红包时通知我 (§3.1): one row a person, for as long as they
 * have a 微通知 set aside for it; each 红包 in the 广场 that opens and that
 * they may claim uses one.
 */
export const squareWatchers = sqliteTable("square_watchers", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: integer("created_at").notNull(),
  /** Set before 微通知 (2026-12-28): told once, by mail if no 微通知 does. */
  mail: integer("mail", { mode: "boolean" }).notNull().default(true),
});

/**
 * 私信通知's pace and allowances (docs/notification-design.md §2.3, §2.5),
 * set by the 站长 in 网站管理: the 社区 drops mail that comes too close
 * together, so any two wait `any_gap_seconds` and two to one person
 * `same_person_gap_seconds`; the 社区's mailbox sends at most
 * `linux_do_daily_cap` in any 24 hours, then Cloudflare's 发信 at most
 * `cloudflare_monthly_cap` a month (Beijing time), then none.
 */
export const noticeSettings = sqliteTable(
  "notice_settings",
  {
    id: text("id").primaryKey(),
    anyGapSeconds: integer("any_gap_seconds").notNull(),
    samePersonGapSeconds: integer("same_person_gap_seconds").notNull(),
    linuxDoDailyCap: integer("linux_do_daily_cap").notNull().default(50),
    cloudflareMonthlyCap: integer("cloudflare_monthly_cap")
      .notNull()
      .default(3000),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [check("notice_settings_singleton", sql`${table.id} = 'global'`)],
);

/**
 * 个人令牌 (docs/personal-token-design.md): someone's own token for scripts
 * and clients, standing for that one account. Only its digest is kept; it
 * runs out at expires_at, and a stop (its owner's, or an admin's with a
 * reason) is final. Its last use rides on each request, at most once a minute.
 */
export const personalTokens = sqliteTable(
  "personal_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The token's last 4 characters, to tell tokens apart in the list. */
    lastFour: text("last_four").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    lastUsedIp: text("last_used_ip"),
    useCount: integer("use_count").notNull().default(0),
    revokedAt: integer("revoked_at"),
    /** An admin's stop: who, and why (the owner's own leaves both empty). */
    revokedByUserId: text("revoked_by_user_id").references(() => users.id),
    revokeReason: text("revoke_reason"),
  },
  (table) => [
    uniqueIndex("personal_tokens_token_unique").on(table.tokenHash),
    index("personal_tokens_user_idx").on(table.userId, table.createdAt),
    // 操作记录: those the 站长 stopped.
    index("personal_tokens_admin_stopped_idx")
      .on(table.revokedAt, table.id)
      .where(sql`${table.revokedByUserId} IS NOT NULL`),
    check(
      "personal_tokens_valid",
      sql`length(${table.name}) BETWEEN 1 AND 20 AND length(${table.lastFour}) = 4
        AND ${table.expiresAt} > ${table.createdAt} AND ${table.useCount} >= 0
        AND (${table.revokedAt} IS NOT NULL OR (${table.revokedByUserId} IS NULL AND ${table.revokeReason} IS NULL))
        AND (${table.revokedByUserId} IS NULL OR length(${table.revokeReason}) BETWEEN 1 AND 200)`,
    ),
  ],
);

/**
 * 在看人数 (docs/viewer-stats-design.md): the most people on a 红包's live
 * channel at once and when, how many different people were ever on it, and
 * its curve (JSON, at most 240 points), as its ActivityDO last wrote them:
 * when the last viewer left, and when it saw the 红包 over. Read once it is
 * over, so that read never wakes the object.
 */
export const activityViewerStats = sqliteTable("activity_viewer_stats", {
  activityId: text("activity_id")
    .primaryKey()
    .references(() => activities.id),
  peak: integer("peak").notNull(),
  peakAt: integer("peak_at").notNull(),
  total: integer("total").notNull(),
  curve: text("curve"),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * 个人令牌's switch (docs/personal-token-design.md §8): off, every request
 * with a token is refused at once; the tokens themselves stay.
 */
export const personalTokenSettings = sqliteTable(
  "personal_token_settings",
  {
    id: text("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    check("personal_token_settings_singleton", sql`${table.id} = 'global'`),
  ],
);
