import {
  adminActivitiesQuerySchema,
  adminAuditQuerySchema,
  adminPausePaymentsSchema,
  adminPaymentDetailQuerySchema,
  adminPaymentsQuerySchema,
  adminStopTipCardSchema,
  adminUserJoinedQuerySchema,
  adminUsersQuerySchema,
  updateAttemptRateLimitsSchema,
} from "@hb/contracts";
import { Hono } from "hono";
import { validator } from "hono/validator";
import { stopAttachedPage } from "../activities/attached-page";
import { ActivityError } from "../activities/errors";
import { ActivityValidationError } from "../activities/routes";
import { requireAdminMutation } from "../auth/session";
import type { ApiContext } from "../env";
import { adminStopCard } from "../tips/cards";
import { activityDetail, listActivities } from "./activities";
import { audit } from "./audit";
import { adminDays } from "./days";
import { listMerchants, merchantDetail } from "./merchants";
import { overview } from "./overview";
import { pauseRealPayments } from "./payment-pause";
import { listPayments, paymentDetail } from "./payments";
import { parseAdminQuery } from "./query";
import { readConfig, updateRateLimits } from "./rate-limits";
import { settingsSummary } from "./settings";
import { listUserJoined, userSending, userTokens } from "./user-records";
import { listUsers, userDetail } from "./users";

export const adminRoutes = new Hono<ApiContext>()
  // Who may come here is asked before all of them (guard.ts, in app.ts).
  .use("/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .get("/admin/overview", async (c) => c.json(await overview(c.env)))
  .get("/admin/days", async (c) => c.json(await adminDays(c.env)))
  .get("/admin/activities", async (c) =>
    c.json(
      await listActivities(
        c.env,
        parseAdminQuery(adminActivitiesQuerySchema, c.req.query()),
      ),
    ),
  )
  .get("/admin/activities/:id", async (c) =>
    c.json(await activityDetail(c.env, c.req.param("id"))),
  )
  // 站长 stops a 打赏卡 (docs/tip-design.md §12): its owner sees why and
  // cannot start it again.
  .post(
    "/admin/tip-cards/:code/stop",
    validator("json", (value) => {
      const parsed = adminStopTipCardSchema.safeParse(value);
      if (!parsed.success)
        throw new ActivityError(
          400,
          "INVALID_STOP_REASON",
          parsed.error.issues[0]?.message ?? "写一下停用的原因",
        );
      return parsed.data;
    }),
    async (c) => {
      const session = await requireAdminMutation(c);
      await adminStopCard(
        c.env,
        session.user.id,
        c.req.param("code"),
        c.req.valid("json").reason,
      );
      return c.json({ stopped: true as const });
    },
  )
  // 暂停付款 (payment-pause.ts): only off. There is no way back here.
  .post(
    "/admin/real-payments/pause",
    validator("json", (value) => {
      const parsed = adminPausePaymentsSchema.safeParse(value);
      if (!parsed.success)
        throw new ActivityError(
          400,
          "INVALID_PAUSE_REASON",
          parsed.error.issues[0]?.message ?? "写一下暂停的原因",
        );
      return parsed.data;
    }),
    async (c) => {
      const session = await requireAdminMutation(c);
      return c.json({
        control: await pauseRealPayments(
          c.env,
          session.user.id,
          c.req.valid("json").reason,
        ),
      });
    },
  )
  // 停用附带网页 (docs/attached-page-design.md §1): for good.
  .post("/admin/activities/:id/stop-page", async (c) => {
    const session = await requireAdminMutation(c);
    return c.json(
      await stopAttachedPage(c.env, c.req.param("id"), session.user.id),
    );
  })
  .get("/admin/users", async (c) =>
    c.json(
      await listUsers(
        c.env,
        parseAdminQuery(adminUsersQuerySchema, c.req.query()),
      ),
    ),
  )
  .get("/admin/users/:id", async (c) =>
    c.json(await userDetail(c.env, c.req.param("id"))),
  )
  // What their detail's tabs read as each opens (user-records.ts).
  .get("/admin/users/:id/joined", async (c) =>
    c.json(
      await listUserJoined(
        c.env,
        c.req.param("id"),
        parseAdminQuery(adminUserJoinedQuerySchema, c.req.query()).cursor,
      ),
    ),
  )
  .get("/admin/users/:id/sending", async (c) =>
    c.json(await userSending(c.env, c.req.param("id"))),
  )
  .get("/admin/users/:id/tokens", async (c) =>
    c.json(await userTokens(c.env, c.req.param("id"))),
  )
  .get("/admin/payments", async (c) =>
    c.json(
      await listPayments(
        c.env,
        parseAdminQuery(adminPaymentsQuerySchema, c.req.query()),
      ),
    ),
  )
  .get(
    "/admin/payments/:id",
    validator("query", (query) =>
      parseAdminQuery(adminPaymentDetailQuerySchema, query),
    ),
    async (c) =>
      c.json(
        await paymentDetail(
          c.env,
          c.req.param("id"),
          c.req.valid("query").attemptsCursor,
        ),
      ),
  )
  .get("/admin/merchants", async (c) => c.json(await listMerchants(c.env)))
  .get("/admin/merchants/:id", async (c) =>
    c.json(await merchantDetail(c.env, c.req.param("id"))),
  )
  .get("/admin/audit", async (c) =>
    c.json(
      await audit(c.env, parseAdminQuery(adminAuditQuerySchema, c.req.query())),
    ),
  )
  // 网站设置's list of groups: how each stands now (settings.ts).
  .get("/admin/settings", async (c) => c.json(await settingsSummary(c.env)))
  .get("/admin/rate-limits", async (c) => c.json(await readConfig(c.env)))
  .patch("/admin/rate-limits", async (c) => {
    const session = await requireAdminMutation(c);
    const input = updateAttemptRateLimitsSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityValidationError(
        input.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      );
    return c.json(await updateRateLimits(c.env, session.user.id, input.data));
  });
