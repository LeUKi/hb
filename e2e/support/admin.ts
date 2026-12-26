import type { Page } from "@playwright/test";
import type {
  AdminActivityDetail,
  AdminActivityListItem,
  AdminCursorList,
  AdminPaymentDetailResponse,
  AdminPaymentListItem,
  AdminUserListItem,
  AttemptRateLimitsResponse,
  ClaimConvertStats,
  MerchantPaymentDetail,
} from "../../packages/contracts/src";
import { type MockUser, viewer } from "./app";

// 网站管理 (migration phase 4) against a mocked admin API: the overview's
// checks lead to filtered lists, filters reach the server, details read
// their own part, and 网站设置 keeps what was typed through a conflict.

export const admin: MockUser = {
  ...viewer,
  id: "admin-e2e",
  username: "admin",
  displayName: "测试管理员",
  isAdmin: true,
};

export const hour = 3_600_000;
export const activityId = "aaaaaaaa-1111-4222-8333-444444444444";
export const draftId = "aaaaaaaa-1111-4222-8333-555555555555";
export const author = {
  id: "author-1",
  username: "linjian",
  displayName: "林间",
  avatarUrl: null,
};
export const recipientId = "user-2";

/** Answers one admin path (with any query); records each query it got. */
export async function answer(
  page: Page,
  path: string,
  body: (url: URL) => unknown,
  status = 200,
) {
  const seen: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === `/api/admin/${path}`,
    (route) => {
      const url = new URL(route.request().url());
      seen.push(url.searchParams);
      return route.fulfill({ status, json: body(url) });
    },
  );
  return seen;
}

export function list<T>(items: T[], total = items.length): AdminCursorList<T> {
  return { items, nextCursor: null, readAt: Date.now(), total };
}

export function activity(
  id: string,
  title: string,
  extra: Partial<AdminActivityListItem> = {},
): AdminActivityListItem {
  const created = Date.now() - 2 * hour;
  const draft = extra.lifecycle === "draft";
  return {
    id,
    title,
    authorId: author.id,
    authorDisplayName: author.displayName,
    participationMode: "password",
    rewardType: "ldc",
    paymentMode: "real",
    lifecycle: "active",
    totalCount: 3,
    claimedCount: 1,
    registeredCount: 0,
    drawState: null,
    topicId: null,
    postNumber: 0,
    createdAt: created,
    openedAt: draft ? null : created,
    endedAt: null,
    archivedAt: null,
    summary: {
      id,
      title,
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: true,
      status: draft ? "draft" : "active",
      version: 2,
      createdAt: new Date(created).toISOString(),
      openedAt: draft ? null : new Date(created).toISOString(),
      deadlineAt: draft ? null : new Date(created + 24 * hour).toISOString(),
      topicUrl: null,
      totalCount: 3,
      claimedCount: draft ? 0 : 1,
      reward: {
        mode: "fixed",
        totalAmount: "0.30",
        unitAmount: "0.10",
        count: 3,
      },
    },
    author,
    ...extra,
  };
}

export function activityDetail(
  item: AdminActivityListItem,
): AdminActivityDetail {
  return {
    ...item,
    updatedAt: item.createdAt,
    deadline: null,
    endReason: null,
    drawClosedAt: null,
    drawPublishedAt: null,
    passwordCount: 2,
    payments: {
      total: 1,
      pending: 0,
      confirmed: 1,
      attention: 0,
      failed: 0,
      unknown: 0,
    },
  };
}

export function user(
  id: string,
  displayName: string,
  extra: Partial<AdminUserListItem> = {},
): AdminUserListItem {
  return {
    id,
    externalId: id === recipientId ? "1002" : "1001",
    username: id,
    displayName,
    avatarUrl: null,
    active: true,
    admin: false,
    createdAt: Date.now() - 48 * hour,
    lastLoginAt: Date.now() - hour,
    trustLevel: 2,
    silenced: false,
    profileSeenAt: Date.now() - hour,
    fish: null,
    plus: false,
    ...extra,
  };
}

export function payment(
  extra: Partial<AdminPaymentListItem> = {},
): AdminPaymentListItem {
  return {
    id: "11111111-2222-4333-8444-555555555551",
    source: "claim",
    mode: "real",
    status: "waiting",
    reason: "credentials",
    unknownOutcome: false,
    amount: "0.10",
    businessNo: "hb_0123456789abcdef0123456789abcdef",
    externalOrderId: null,
    activityId,
    activityTitle: "周末红包",
    merchantId: "bbbbbbbb-1111-4222-8333-444444444444",
    merchantLabel: "默认商户",
    recipientId: "1002",
    recipientUsername: "xiaoman_old",
    currentRecipientUsername: "xiaoman",
    recipientDisplayName: "小满",
    recipientAvatarUrl: null,
    createdAt: Date.now() - 2 * hour,
    nextRunAt: Date.now() + hour,
    ...extra,
  };
}

export function paymentDetail(): AdminPaymentDetailResponse {
  const item = payment();
  const created = new Date(item.createdAt).toISOString();
  const view: MerchantPaymentDetail = {
    id: item.id,
    mode: "real",
    status: "waiting",
    reason: "credentials",
    confirmedAt: null,
    amount: item.amount,
    businessNo: item.businessNo,
    externalOrderId: null,
    createdAt: created,
    nextRunAt: new Date(item.nextRunAt).toISOString(),
    source: "claim",
    claimId: "claim-1",
    activityId,
    acceptanceId: null,
    config: {
      originalClientId: "old_client_2025",
      effectiveClientId: "old_client_2025",
      credentialVersion: 1,
      identityCorrectionVersion: 0,
      canRepairCredentials: false,
    },
    identityCorrections: [],
    recipientProfile: {
      username: "xiaoman",
      displayName: "小满",
      avatarUrl: null,
    },
    recoveryPolicy: "claim_same_order_v1",
    firstSendAt: created,
    endedAt: null,
    usernameCorrection: null,
    nextAction: "none",
    nextSendAt: null,
    nextQueryAt: null,
    sendBlockReason: null,
    orderObservedAt: null,
    orderEvidence: null,
    retryAuthorization: null,
    duplicateProbe: null,
    recipientId: item.recipientId,
    recipientUsername: item.recipientUsername,
    attemptCount: 1,
    reconciliationCount: 0,
    unknownOutcome: false,
    sendAcknowledgedAt: null,
    attempts: [
      {
        id: "attempt-1",
        operation: "send",
        purpose: "recovery",
        outcome: "rejected",
        reason: "credentials",
        httpStatus: 400,
        diagnosticSummary: null,
        recipientUsername: item.recipientUsername,
        credentialVersion: 1,
        startedAt: created,
        finishedAt: created,
      },
    ],
    nextAttemptsCursor: null,
  };
  return {
    draw: false,
    view,
    payment: {
      ...item,
      merchantClientId: "new_client_2026",
      claimId: "claim-1",
      acceptanceId: null,
      withdrawalId: null,
      attemptCount: 1,
      reconciliationCount: 0,
      nextAction: "none",
      nextSendAt: null,
      nextQueryAt: null,
      sendBlockReason: null,
      orderObservedAt: null,
      orderEvidence: null,
      sendAcknowledgedAt: null,
      confirmedAt: null,
      attempts: [],
      nextAttemptsCursor: null,
      lastSend: {
        at: item.createdAt,
        outcome: "unknown",
        reason: "http",
        httpStatus: 400,
        message: "数据库忙，请稍后再试",
      },
    },
  };
}

/**
 * 网站设置's API, checked by version like the server: a save against an
 * older version gets a 409. `saveElsewhere` is another admin saving.
 */
export async function mockRateLimits(page: Page) {
  const versions: AttemptRateLimitsResponse[] = [
    {
      config: {
        version: 2,
        homeIntervalSeconds: 5,
        activityIntervalSeconds: 2,
        updatedAt: Date.now() - hour,
        updatedByUserId: admin.id,
      },
      recentChanges: [
        {
          id: "change-2",
          actorUserId: admin.id,
          actorDisplayName: "测试管理员",
          previousVersion: 1,
          nextVersion: 2,
          previousHomeIntervalSeconds: 4,
          homeIntervalSeconds: 5,
          previousActivityIntervalSeconds: 2,
          activityIntervalSeconds: 2,
          createdAt: Date.now() - hour,
        },
      ],
    },
  ];
  const latest = () => versions.at(-1) as AttemptRateLimitsResponse;
  const save = (home: number, activity: number, by: string) =>
    versions.push({
      config: {
        version: latest().config.version + 1,
        homeIntervalSeconds: home,
        activityIntervalSeconds: activity,
        updatedAt: Date.now(),
        updatedByUserId: by,
      },
      recentChanges: latest().recentChanges,
    });
  const sent: {
    expectedVersion: number;
    homeIntervalSeconds: number;
    activityIntervalSeconds: number;
  }[] = [];
  let reads = 0;
  await page.route(
    (url) => url.pathname === "/api/admin/rate-limits",
    (route) => {
      if (route.request().method() !== "PATCH") {
        reads += 1;
        return route.fulfill({ json: latest() });
      }
      const body = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(body);
      if (body.expectedVersion !== latest().config.version)
        return route.fulfill({
          status: 409,
          json: { error: { code: "RATE_LIMIT_CONFIG_CONFLICT", message: "" } },
        });
      save(body.homeIntervalSeconds, body.activityIntervalSeconds, admin.id);
      return route.fulfill({ json: latest() });
    },
  );
  return {
    sent,
    reads: () => reads,
    saveElsewhere: (home: number, activity: number) =>
      save(home, activity, "admin-other"),
  };
}

/** What every 网站管理 page reads besides its own: nothing set up yet. */
export async function mockAdminBasics(page: Page) {
  // 🐟额's reads (a user's detail, 网站设置): nothing set up yet.
  await page.route(
    (url) => url.pathname.startsWith("/api/admin/balance/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/admin/balance/settings")
        return route.fulfill({
          json: {
            settings: {
              version: 1,
              topupEnabled: false,
              withdrawEnabled: false,
              topupFeePercent: 12,
              withdrawFeePercent: 12,
              withdrawMaxMinor: 100_000,
              claimConvertEnabled: false,
              claimConvertFeePercent: 15,
              allowlistEnabled: true,
              allowlist: [],
              updatedAt: Date.now() - hour,
            },
            recentChanges: [],
            platformApp: null,
          },
        });
      if (path.startsWith("/api/admin/balance/users/"))
        return route.fulfill({
          json: {
            account: { availableMinor: 0, lockedMinor: 0 },
            member: null,
            apiKeys: [],
            invitedCount: 0,
            items: [],
            nextCursor: null,
          },
        });
      return route.fulfill({
        status: 404,
        json: { error: { code: "NOT_FOUND", message: "未找到" } },
      });
    },
  );
  // 网站设置's other reads: how each group stands, and the groups a test
  // does not set up.
  for (const path of [
    "settings",
    "credit-verification",
    "notifications",
    "notifications/pace",
    "personal-tokens",
  ])
    await answer(
      page,
      path,
      () => ({ error: { code: "NOT_FOUND", message: "未找到" } }),
      404,
    );
  // 网站设置 reads them beside 发放失败转入🐟额: none made yet.
  await answer(page, "claim-conversions", () => ({
    stats: {
      paid: { count: 0, amount: "0.00", credit: "0.00" },
      direct: { count: 0, credit: "0.00" },
      sending: 0,
    } satisfies ClaimConvertStats,
  }));
}
