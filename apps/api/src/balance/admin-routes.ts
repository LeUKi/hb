// 网站管理 · 🐟额 (docs/balance-design.md §7, §9.2). Writes check the exact
// Origin, the session, CSRF and the admin, in that order.
import {
  adminAdjustmentsQuerySchema,
  adminBalanceRecordsQuerySchema,
  adminMembersQuerySchema,
  adminRevokeApiKeySchema,
  adminTopupsQuerySchema,
  adminTransfersQuerySchema,
  adminWithdrawalsQuerySchema,
  balanceAdjustmentSchema,
  cancelPlusSchema,
  confirmTopupSchema,
  createInviteLinkSchema,
  releaseWithdrawalSchema,
  savePlatformAppSchema,
  settleTopupSchema,
  updateBalanceSettingsSchema,
} from "@hb/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { ActivityError } from "../activities/errors";
import { ActivityValidationError } from "../activities/routes";
import { parseAdminQuery } from "../admin/query";
import { requireAdmin, requireAdminMutation } from "../auth/session";
import type { ApiContext } from "../env";
import { beginCredentialVerification } from "../payments/verification";
import { requireAppOrigin } from "../security/http";
import {
  adminBalanceOverview,
  adminUserBalance,
  balanceWaiting,
  listAdminAttention,
} from "./admin";
import { balanceFlow } from "./admin-flow";
import { checkLedger } from "./admin-ledger";
import {
  adminTopupDetail,
  adminWithdrawalDetail,
  listAdminAdjustments,
  listAdminTopups,
  listAdminTransfers,
  listAdminWithdrawals,
} from "./admin-records";
import { adminRevokeApiKey } from "./api-keys";
import { balanceError } from "./errors";
import {
  cancelMembership,
  createInviteLink,
  listAdminInvites,
  listAdminMembers,
  listInviteLinks,
  stopInviteLink,
} from "./invites";
import {
  adjustBalance,
  decodeRecordCursor,
  listRecords,
  ownerHolding,
  readAccount,
} from "./ledger";
import {
  platformAppView,
  readPlatformApp,
  readPlatformAppRow,
  savePlatformApp,
} from "./platform-app";
import {
  readBalanceSettings,
  recentBalanceSettingChanges,
  updateBalanceSettings,
} from "./settings";
import {
  checkTopup,
  confirmTopup,
  readTopup,
  settleTopup,
  topupView,
} from "./topups";
import { releaseWithdrawal } from "./withdrawal-release";

const body = bodyLimit({
  maxSize: 32 * 1024,
  onError: () => {
    throw new ActivityError(413, "PAYLOAD_TOO_LARGE", "提交内容过大");
  },
});

async function parsed<T extends z.ZodType>(
  c: Context<ApiContext>,
  schema: T,
): Promise<z.infer<T>> {
  const result = schema.safeParse(await c.req.json().catch(() => null));
  if (!result.success)
    throw new ActivityValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  return result.data;
}

function cursorOf(c: Context<ApiContext>) {
  const cursor = c.req.query("cursor");
  return cursor === undefined || cursor === "" ? undefined : cursor;
}

export const balanceAdminRoutes = new Hono<ApiContext>()
  .use("/admin/balance/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await requireAdmin(c);
    await next();
  })
  .get("/admin/balance/overview", async (c) =>
    c.json(await adminBalanceOverview(c.env)),
  )
  // What moves while the page is open: every 30 s (admin.ts).
  .get("/admin/balance/waiting", async (c) =>
    c.json(await balanceWaiting(c.env)),
  )
  // With the page and on 刷新, never by a poll.
  .get("/admin/balance/flow", async (c) => c.json(await balanceFlow(c.env)))
  .get("/admin/balance/ledger-check", async (c) =>
    c.json(await checkLedger(c.env)),
  )
  .get("/admin/balance/topups", async (c) => {
    const { cursor, ...query } = parseAdminQuery(
      adminTopupsQuerySchema,
      c.req.query(),
    );
    return c.json(await listAdminTopups(c.env, query, cursor));
  })
  .get("/admin/balance/topups/:id", async (c) => {
    const detail = await adminTopupDetail(c.env, c.req.param("id"));
    if (!detail) balanceError(404, "TOPUP_NOT_FOUND", "没有找到这笔转入");
    return c.json(detail);
  })
  .post("/admin/balance/topups/:id/check", async (c) => {
    await requireAdminMutation(c);
    const row = await readTopup(c.env, c.req.param("id"));
    if (!row) balanceError(404, "TOPUP_NOT_FOUND", "没有找到这笔转入");
    return c.json({ topup: topupView(await checkTopup(c.env, row, "admin")) });
  })
  .post("/admin/balance/topups/:id/confirm", body, async (c) => {
    const session = await requireAdminMutation(c);
    const { reason } = await parsed(c, confirmTopupSchema);
    return c.json({
      topup: topupView(
        await confirmTopup(c.env, session.user.id, c.req.param("id"), reason),
      ),
    });
  })
  // 处理好了: its mark goes, its status and 🐟 stay (topups.ts).
  .post("/admin/balance/topups/:id/settle", body, async (c) => {
    await requireAdminMutation(c);
    const { trouble } = await parsed(c, settleTopupSchema);
    return c.json({
      topup: topupView(await settleTopup(c.env, c.req.param("id"), trouble)),
    });
  })
  .get("/admin/balance/attention", async (c) =>
    c.json(await listAdminAttention(c.env, cursorOf(c))),
  )
  .get("/admin/balance/withdrawals", async (c) => {
    const { cursor, ...query } = parseAdminQuery(
      adminWithdrawalsQuerySchema,
      c.req.query(),
    );
    return c.json(await listAdminWithdrawals(c.env, query, cursor));
  })
  .get("/admin/balance/withdrawals/:id", async (c) => {
    const detail = await adminWithdrawalDetail(c.env, c.req.param("id"));
    if (!detail) balanceError(404, "WITHDRAWAL_NOT_FOUND", "没有找到这笔转出");
    return c.json(detail);
  })
  // 结束这笔转出: its result can never be found (withdrawal-release.ts).
  .post("/admin/balance/withdrawals/:id/release", body, async (c) => {
    const session = await requireAdminMutation(c);
    const { reason } = await parsed(c, releaseWithdrawalSchema);
    const id = c.req.param("id");
    await releaseWithdrawal(c.env, session.user.id, id, reason);
    return c.json(await adminWithdrawalDetail(c.env, id));
  })
  .get("/admin/balance/members", async (c) => {
    const { cursor, ...query } = parseAdminQuery(
      adminMembersQuerySchema,
      c.req.query(),
    );
    return c.json(
      await listAdminMembers(c.env, decodeRecordCursor(cursor), query),
    );
  })
  .get("/admin/balance/invites", async (c) =>
    c.json(await listAdminInvites(c.env, decodeRecordCursor(cursorOf(c)))),
  )
  // 通用链接 (docs/balance-design.md §13): the link is in the answer only.
  .get("/admin/balance/invite-links", async (c) =>
    c.json(await listInviteLinks(c.env, decodeRecordCursor(cursorOf(c)))),
  )
  .post("/admin/balance/invite-links", body, async (c) => {
    const session = await requireAdminMutation(c);
    const input = await parsed(c, createInviteLinkSchema);
    return c.json(
      await createInviteLink(
        c.env,
        session.user.id,
        input,
        requireAppOrigin(c.env),
      ),
    );
  })
  .post("/admin/balance/invite-links/:id/stop", async (c) => {
    const session = await requireAdminMutation(c);
    return c.json(
      await stopInviteLink(c.env, session.user.id, c.req.param("id")),
    );
  })
  .get("/admin/balance/adjustments", async (c) => {
    const { cursor, ...query } = parseAdminQuery(
      adminAdjustmentsQuerySchema,
      c.req.query(),
    );
    return c.json(await listAdminAdjustments(c.env, query, cursor));
  })
  // 转账 (balance-design §16): the list, and stopping someone's key.
  .get("/admin/balance/transfers", async (c) => {
    const { cursor, ...query } = parseAdminQuery(
      adminTransfersQuerySchema,
      c.req.query(),
    );
    return c.json(await listAdminTransfers(c.env, query, cursor));
  })
  .post("/admin/balance/api-keys/:id/revoke", body, async (c) => {
    const session = await requireAdminMutation(c);
    const input = await parsed(c, adminRevokeApiKeySchema);
    return c.json({
      key: await adminRevokeApiKey(
        c.env,
        session.user.id,
        c.req.param("id"),
        input.reason,
      ),
    });
  })
  .get("/admin/balance/users/:id", async (c) =>
    c.json(await adminUserBalance(c.env, c.req.param("id"), cursorOf(c))),
  )
  // 取消 PLUS: their 🐟 stay (invites.ts).
  .post("/admin/balance/users/:id/cancel-plus", body, async (c) => {
    const session = await requireAdminMutation(c);
    const { reason } = await parsed(c, cancelPlusSchema);
    return c.json(
      await cancelMembership(c.env, session.user.id, c.req.param("id"), reason),
    );
  })
  // All of one person's 明细, 20 at a time, by kind.
  .get("/admin/balance/users/:id/records", async (c) => {
    const { filter = "all", cursor } = parseAdminQuery(
      adminBalanceRecordsQuerySchema,
      c.req.query(),
    );
    return c.json(
      await listRecords(c.env, c.req.param("id"), filter, cursor, {
        locked: true,
      }),
    );
  })
  .post("/admin/balance/users/:id/adjustments", body, async (c) => {
    const session = await requireAdminMutation(c);
    const input = await parsed(c, balanceAdjustmentSchema);
    const adjustment = await adjustBalance(
      c.env,
      session.user.id,
      c.req.param("id"),
      input,
    );
    // And what the person has now, for the rows that say it (用户's list).
    return c.json({
      adjustment,
      account: await readAccount(c.env, c.req.param("id")),
    });
  })
  .get("/admin/balance/settings", async (c) => {
    const [settings, recentChanges, platformApp, owner] = await Promise.all([
      readBalanceSettings(c.env),
      recentBalanceSettingChanges(c.env),
      readPlatformApp(c.env),
      ownerHolding(c.env),
    ]);
    return c.json({ settings, recentChanges, platformApp, owner });
  })
  .patch("/admin/balance/settings", body, async (c) => {
    const session = await requireAdminMutation(c);
    const input = await parsed(c, updateBalanceSettingsSchema);
    return c.json({
      settings: await updateBalanceSettings(c.env, session.user.id, input),
    });
  })
  .put("/admin/balance/platform-app", body, async (c) => {
    const session = await requireAdminMutation(c);
    const input = await parsed(c, savePlatformAppSchema);
    const row = await savePlatformApp(c.env, session.user.id, input);
    const job = await beginCredentialVerification(c.env, row.id);
    if (job) c.executionCtx.waitUntil(job());
    return c.json({ platformApp: await platformAppView(c.env, row) });
  })
  // 重新检查: the key again, when Credit could not be reached.
  .post("/admin/balance/platform-app/check", async (c) => {
    await requireAdminMutation(c);
    const row = await readPlatformAppRow(c.env);
    if (!row) balanceError(404, "PLATFORM_APP_NOT_FOUND", "还没有平台应用");
    const job = await beginCredentialVerification(c.env, row.id);
    if (job) c.executionCtx.waitUntil(job());
    return c.json({ platformApp: await platformAppView(c.env, row) });
  });
