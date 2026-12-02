// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): where someone
// stands and starting a try, and 网站管理's numbers. Mounted outside the
// typed chain (app.ts), as 私信通知's are; the web reads them with plain
// fetch.

import { startCreditVerifySchema } from "@hb/contracts";
import { Hono } from "hono";
import { ActivityError } from "../activities/errors";
import {
  requireAdmin,
  requireAuth,
  requireProtectedMutation,
} from "../auth/session";
import type { ApiContext } from "../env";
import { flushPaymentOutbox } from "../payments/scheduler";
import {
  creditVerifyStats,
  creditVerifyView,
  startCreditVerify,
} from "./credit-verify";

export const creditVerifyRoutes = new Hono<ApiContext>()
  .use("/me/credit-verification", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .get("/me/credit-verification", async (c) => {
    const session = await requireAuth(c);
    return c.json({
      verification: await creditVerifyView(c.env, session.user.id),
    });
  })
  .post("/me/credit-verification", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = startCreditVerifySchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_CREDIT_VERIFY", "请求格式不对");
    const { view, taskId } = await startCreditVerify(
      c.env,
      session.user.id,
      input.data,
    );
    // Its payment starts now; the sweep catches it if this does not.
    if (taskId)
      c.executionCtx.waitUntil(
        flushPaymentOutbox(c.env, taskId).catch(() => {
          console.error("credit_verify_wake_failed", { taskId });
        }),
      );
    return c.json({ verification: view });
  })
  .get("/admin/credit-verification", async (c) => {
    await requireAdmin(c);
    return c.json({ stats: await creditVerifyStats(c.env) });
  });
