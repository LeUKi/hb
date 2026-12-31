import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { claimCancelRoutes } from "./activities/cancel-routes";
import { ActivityError } from "./activities/errors";
import { hongbaoInfoRoutes } from "./activities/hongbao-info";
import { pageIdentityRoutes } from "./activities/page-identity";
import { pageRoutes } from "./activities/page-routes";
import { participationRoutes } from "./activities/participation-routes";
import { passwordRoutes } from "./activities/password-routes";
import { raiseRoutes } from "./activities/raise-routes";
import { ActivityValidationError, activityRoutes } from "./activities/routes";
import { viewerRoutes } from "./activities/viewer-routes";
import { activityImageRoutes } from "./activity-images/routes";
import { adminGuard } from "./admin/guard";
import { adminRoutes } from "./admin/routes";
import { authRoutes } from "./auth/oauth";
import { personalTokenRoutes } from "./auth/personal-token-routes";
import { balanceAdminRoutes } from "./balance/admin-routes";
import { creditVerifyRoutes } from "./balance/credit-verify-routes";
import { RateLimitedError, RequestIssuesError } from "./balance/errors";
import { openRoutes } from "./balance/open-routes";
import { balanceRoutes } from "./balance/routes";
import { discoveryRoutes } from "./discovery/routes";
import type { ApiContext } from "./env";
import { eventRoutes } from "./judge/events-routes";
import { judgeRoutes } from "./judge/routes";
import { miniCors, miniRoutes } from "./mini/routes";
import { JudgeNoticesError } from "./notices/judge";
import { noticeRoutes } from "./notices/routes";
import { MerchantChangeConfirmationError } from "./payments/configuration";
import { convertRoutes } from "./payments/convert-routes";
import { merchantRoutes } from "./payments/routes";
import { pointsRoutes } from "./points/routes";
import { shareQuotaRoutes } from "./quota/routes";
import { rankRoutes } from "./rank/routes";
import { roadmapRoutes } from "./roadmap/routes";
import { AttemptCooldownError } from "./runtime/attempt-cooldown";
import {
  inMaintenanceMode,
  maintenanceResponse,
} from "./runtime/maintenance-mode";
import { stageLoadTestRoutes } from "./runtime/stage-load-test";
import { siteRoutes } from "./site/routes";
import { tipRoutes } from "./tips/routes";

export const app = new Hono<ApiContext>()
  // 社区小程序: the forum's CORS on every answer, 维护模式's too.
  .use("/api/mini/*", miniCors)
  // 维护模式: everything but the health check waits (runtime/maintenance-mode.ts).
  // A page opened at the API itself (signing in, the way back from LINUX DO)
  // goes to the start page instead, which says 系统维护中.
  .use("/api/*", async (c, next) => {
    if (!inMaintenanceMode(c.env) || c.req.path === "/api/health")
      return next();
    if (
      c.req.method === "GET" &&
      (c.req.header("Sec-Fetch-Mode") === "navigate" ||
        c.req.header("Accept")?.includes("text/html"))
    ) {
      c.header("Cache-Control", "no-store");
      return c.redirect("/", 302);
    }
    return c.json(maintenanceResponse, 503, {
      "Cache-Control": "no-store",
      "Retry-After": "60",
    });
  })
  // 网站管理: the 站长 alone, for every route below (admin/guard.ts).
  .use("/api/admin/*", adminGuard)
  .get("/api/health", (c) => c.json({ status: "ok" as const }))
  .route("/api", authRoutes)
  .route("/api", balanceAdminRoutes)
  .route("/api", activityImageRoutes)
  .route("/api", activityRoutes)
  .route("/api", passwordRoutes)
  .route("/api", discoveryRoutes)
  .route("/api", rankRoutes)
  .route("/api", judgeRoutes)
  .route("/api", merchantRoutes)
  .route("/api", balanceRoutes)
  .route("/api", openRoutes)
  .route("/api", tipRoutes)
  .notFound((c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "API route not found",
        },
      },
      404,
    ),
  )
  .onError((error, c) => {
    if (error instanceof ActivityError) {
      if (
        error instanceof AttemptCooldownError ||
        error instanceof RateLimitedError
      )
        c.header("Retry-After", String(error.retryAfter));
      return c.json(
        {
          ...(error instanceof AttemptCooldownError
            ? { attemptCooldown: error.attemptCooldown }
            : {}),
          ...(error instanceof JudgeNoticesError
            ? { judgeNotices: error.judgeNotices }
            : {}),
          error: {
            code: error.code,
            message: error.message,
            ...(error instanceof MerchantChangeConfirmationError
              ? {
                  impact: error.preview.impact,
                  confirmationToken: error.preview.confirmationToken,
                }
              : {}),
            ...(error instanceof ActivityValidationError ||
            error instanceof RequestIssuesError
              ? { issues: error.issues }
              : {}),
          },
        },
        error.status,
      );
    }
    if (error instanceof HTTPException) {
      return c.json(
        {
          error: {
            code: `HTTP_${error.status}`,
            message: error.message,
          },
        },
        error.status,
      );
    }

    console.error("api_error", {
      errorName: error instanceof Error ? error.name : typeof error,
    });

    return c.json(
      {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Unexpected API error",
        },
      },
      500,
    );
  });

export type AppType = typeof app;

// 附带网页认人 (docs/page-identity-design.md) and 红包信息 (docs/judge-
// address-design.md §13.2), for a page's own server: mounted outside the chain and
// on a plain Hono, so neither AppType nor this call merges its schema with
// theirs, past what TypeScript can instantiate (TS2589); the web calls
// these with plain fetch.
(app as unknown as Hono<ApiContext>).route("/api", pageIdentityRoutes);
(app as unknown as Hono<ApiContext>).route("/api", hongbaoInfoRoutes);
// 后端推送事件 (docs/judge-hooks-design.md §3), for such a server too.
(app as unknown as Hono<ApiContext>).route("/api", eventRoutes);
// 社区小程序 (docs/mini-app-design.md §7), the same way.
(app as unknown as Hono<ApiContext>).route("/api", miniRoutes);
// 取消排队 (docs/claim-capacity-design.md §3 第 1 期), the same way.
(app as unknown as Hono<ApiContext>).route("/api", claimCancelRoutes);
// 压测 accounts (docs/claim-capacity-design.md §3), on Stage only: 404 elsewhere.
(app as unknown as Hono<ApiContext>).route("/api", stageLoadTestRoutes);
// 三方积分 (docs/third-party-points-design.md), the same way.
(app as unknown as Hono<ApiContext>).route("/api", pointsRoutes);
// 私信通知 (docs/notification-design.md §4).
(app as unknown as Hono<ApiContext>).route("/api", noticeRoutes);
// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md), the same way.
(app as unknown as Hono<ApiContext>).route("/api", creditVerifyRoutes);
// 个人令牌 (docs/personal-token-design.md §5), the same way.
(app as unknown as Hono<ApiContext>).route("/api", personalTokenRoutes);
// 网站管理 and 施工中 (docs/roadmap-design.md), the same way: the web reads
// them with plain fetch, and 在看人数 on PublicActivity (2026-11-19) took the
// chain to the edge of what TypeScript instantiates; these give it room.
(app as unknown as Hono<ApiContext>).route("/api", adminRoutes);
(app as unknown as Hono<ApiContext>).route("/api", roadmapRoutes);
// 在看人数's card (docs/viewer-stats-design.md §3), the same way.
(app as unknown as Hono<ApiContext>).route("/api", viewerRoutes);
// The viewer's own part of a 红包, the same way: 待发放's place in it
// (docs/payout-line-design.md) was past the edge again.
(app as unknown as Hono<ApiContext>).route("/api", participationRoutes);
// 发放情况 and one's own place in the 名单, the same way.
(app as unknown as Hono<ApiContext>).route("/api", pageRoutes);
// 转入🐟额 (docs/claim-convert-design.md §7), the same way.
(app as unknown as Hono<ApiContext>).route("/api", convertRoutes);
// 加注 (docs/raise-design.md §7), the same way.
(app as unknown as Hono<ApiContext>).route("/api", raiseRoutes);
// 发放份数额度 (docs/send-quota-design.md), the same way.
(app as unknown as Hono<ApiContext>).route("/api", shareQuotaRoutes);
(app as unknown as Hono<ApiContext>).route("/api", siteRoutes);
