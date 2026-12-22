// 发放份数额度's routes (docs/send-quota-design.md §5, §6): one's own, 额度包,
// and its settings in 网站管理. The site's own pages only: a 个人令牌 opens
// under the same limit and is told when it is short, but buys nothing.
import {
  buySharePackSchema,
  updateShareQuotaSettingsSchema,
} from "@hb/contracts";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ZodType } from "zod";
import { ActivityError } from "../activities/errors";
import { ActivityValidationError } from "../activities/routes";
import {
  requireAdmin,
  requireAdminMutation,
  requireAuth,
  requireProtectedMutation,
} from "../auth/session";
import type { ApiContext } from "../env";
import { buySharePack, shareQuotaOf } from "./packs";
import {
  readShareQuotaSettings,
  recentShareQuotaSettingChanges,
  updateShareQuotaSettings,
} from "./settings";

const smallBody = bodyLimit({
  maxSize: 8 * 1024,
  onError: () => {
    throw new ActivityError(413, "PAYLOAD_TOO_LARGE", "提交内容过大");
  },
});

async function parsed<T>(c: Context<ApiContext>, schema: ZodType<T>) {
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

/** Mounted outside the typed chain (app.ts, TS2589): plain fetch on the web. */
export const shareQuotaRoutes = new Hono<ApiContext>()
  .use("/me/share-quota/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  })
  .get("/me/share-quota", async (c) => {
    const { user } = await requireAuth(c);
    return c.json({ quota: await shareQuotaOf(c.env, user.id, user.isAdmin) });
  })
  .post("/me/share-quota/packs", smallBody, async (c) => {
    const { user } = await requireProtectedMutation(c);
    await buySharePack(c.env, user.id, await parsed(c, buySharePackSchema));
    return c.json({ quota: await shareQuotaOf(c.env, user.id, user.isAdmin) });
  })
  .get("/admin/share-quota/settings", async (c) => {
    await requireAdmin(c);
    const [settings, recentChanges] = await Promise.all([
      readShareQuotaSettings(c.env),
      recentShareQuotaSettingChanges(c.env),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({ settings, recentChanges });
  })
  .put("/admin/share-quota/settings", smallBody, async (c) => {
    const session = await requireAdminMutation(c);
    return c.json({
      settings: await updateShareQuotaSettings(
        c.env,
        session.user.id,
        await parsed(c, updateShareQuotaSettingsSchema),
      ),
    });
  });
