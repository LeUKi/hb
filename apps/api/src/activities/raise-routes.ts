// 加注's routes (docs/raise-design.md §7). The site's own pages only: a
// 个人令牌 neither adds nor reads one's own list, though the totals it
// reads of a 红包 count every 加注.
import { type RaiseEntry, raiseInputSchema } from "@hb/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import {
  getOptionalSession,
  requireAuth,
  requireProtectedMutation,
} from "../auth/session";
import { RequestIssuesError } from "../balance/errors";
import type { ApiContext } from "../env";
import { activityObject } from "../runtime/objects";
import { ActivityError } from "./errors";
import { listActivityRaises, listMyRaises } from "./raise-queries";
import { checkRaise } from "./raise-service";
import { getPublicActivity } from "./service";

const cursorQuery = validator("query", (value): { cursor?: string } => {
  if (value.cursor !== undefined && typeof value.cursor !== "string")
    throw new ActivityError(400, "INVALID_CURSOR", "分页标识无效");
  return { cursor: value.cursor };
});

/** Mounted outside the typed chain (app.ts, TS2589): plain fetch on the web. */
export const raiseRoutes = new Hono<ApiContext>()
  .use("/activities/:id/raises", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .use("/me/raises", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .post(
    "/activities/:id/raises",
    // 1000 shares' amounts and then some.
    bodyLimit({
      maxSize: 64 * 1024,
      onError: () => {
        throw new ActivityError(413, "PAYLOAD_TOO_LARGE", "提交内容过大");
      },
    }),
    validator("json", (value) => {
      const parsed = raiseInputSchema.safeParse(value);
      if (!parsed.success)
        throw new RequestIssuesError(
          parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
          "填写的内容不对，请重新填写。没有扣款。",
        );
      return parsed.data;
    }),
    async (c) => {
      const session = await requireProtectedMutation(c);
      const id = c.req.param("id");
      const userId = session.user.id;
      const input = c.req.valid("json");
      let raise = await checkRaise(c.env, id, userId, input);
      if (!raise) {
        const response = await activityObject(c.env, id).fetch(
          `https://activity.internal/internal/activities/${encodeURIComponent(id)}/raise`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId, ...input }),
          },
        );
        if (!response.ok) return response;
        raise = (await response.json<{ raise: RaiseEntry }>()).raise;
      }
      return c.json({
        raise,
        activity: await getPublicActivity(c.env, id, userId),
      });
    },
  )
  // Whoever may read its 领取名单; its sender signed in reads all of a 模糊 one.
  .get("/activities/:id/raises", cursorQuery, async (c) =>
    c.json(
      await listActivityRaises(
        c.env,
        c.req.param("id"),
        (await getOptionalSession(c))?.user.id,
        c.req.valid("query").cursor,
      ),
    ),
  )
  .get("/me/raises", cursorQuery, async (c) => {
    const session = await requireAuth(c);
    return c.json(
      await listMyRaises(c.env, session.user.id, c.req.valid("query").cursor),
    );
  });
