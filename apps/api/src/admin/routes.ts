import {
  adminActivitiesQuerySchema,
  adminAuditQuerySchema,
  adminPaymentDetailQuerySchema,
  adminPaymentsQuerySchema,
  adminStopTipCardSchema,
  adminUsersQuerySchema,
  updateAttemptRateLimitsSchema,
} from "@hb/contracts";
import { Hono } from "hono";
import { validator } from "hono/validator";
import { stopAttachedPage } from "../activities/attached-page";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import { ActivityValidationError } from "../activities/routes";
import { assertCsrf, requireAdmin } from "../auth/session";
import type { ApiContext } from "../env";
import { adminStopCard } from "../tips/cards";
import { activityDetail, listActivities } from "./activities";
import { audit } from "./audit";
import { overview } from "./overview";
import { listPayments, paymentDetail } from "./payments";
import { parseAdminQuery } from "./query";
import { readConfig } from "./rate-limits";
import { listUsers, userDetail } from "./users";

export const adminRoutes = new Hono<ApiContext>()
  .use("/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await requireAdmin(c);
    await next();
  })
  .get("/admin/overview", async (c) => c.json(await overview(c.env)))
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
  // 停用附带网页 (docs/attached-page-design.md §1): for good.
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
      const session = await requireAdmin(c);
      assertCsrf(c, session);
      await adminStopCard(
        c.env,
        session.user.id,
        c.req.param("code"),
        c.req.valid("json").reason,
      );
      return c.json({ stopped: true as const });
    },
  )
  .post("/admin/activities/:id/stop-page", async (c) => {
    const session = await requireAdmin(c);
    assertCsrf(c, session);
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
  .get("/admin/audit", async (c) =>
    c.json(
      await audit(c.env, parseAdminQuery(adminAuditQuerySchema, c.req.query())),
    ),
  )
  .get("/admin/rate-limits", async (c) => c.json(await readConfig(c.env)))
  .patch("/admin/rate-limits", async (c) => {
    const session = await requireAdmin(c);
    assertCsrf(c, session);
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
    const { expectedVersion, homeIntervalSeconds, activityIntervalSeconds } =
      input.data;
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`SELECT json(CASE WHEN EXISTS(
          SELECT 1 FROM attempt_rate_limits WHERE id='global' AND version=?
        ) THEN '{}' ELSE '' END)`).bind(expectedVersion),
        c.env.DB.prepare(`INSERT INTO attempt_rate_limit_changes
          (id,actor_user_id,previous_version,next_version,previous_home_interval_seconds,
          home_interval_seconds,previous_activity_interval_seconds,activity_interval_seconds,created_at)
          SELECT ?,?,version,version+1,home_interval_seconds,?,activity_interval_seconds,?,${databaseNow}
          FROM attempt_rate_limits WHERE id='global'`).bind(
          crypto.randomUUID(),
          session.user.id,
          homeIntervalSeconds,
          activityIntervalSeconds,
        ),
        c.env.DB.prepare(`UPDATE attempt_rate_limits SET version=version+1,
          home_interval_seconds=?,activity_interval_seconds=?,updated_at=${databaseNow},updated_by_user_id=?
          WHERE id='global' AND version=?`).bind(
          homeIntervalSeconds,
          activityIntervalSeconds,
          session.user.id,
          expectedVersion,
        ),
      ]);
    } catch (error) {
      const current = await readConfig(c.env);
      if (current.config.version !== expectedVersion)
        throw new ActivityError(
          409,
          "RATE_LIMIT_CONFIG_CONFLICT",
          "网站设置已发生变化，请刷新后再试。当前输入已保留。",
        );
      throw error;
    }
    return c.json(await readConfig(c.env));
  });
