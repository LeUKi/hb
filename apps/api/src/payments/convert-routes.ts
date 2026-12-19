import { amountToMinor, convertClaimPaymentSchema } from "@hb/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getClaimDetail } from "../activities/claim-queries";
import { ActivityError } from "../activities/errors";
import { requireAdmin, requireProtectedMutation } from "../auth/session";
import type { ApiContext } from "../env";
import { claimConvertStats, convertClaimPayment } from "./convert";

const body = bodyLimit({
  maxSize: 8 * 1024,
  onError: () => {
    throw new ActivityError(413, "PAYLOAD_TOO_LARGE", "提交内容过大");
  },
});

// Mounted outside the typed chain (app.ts): the web calls it with plain
// fetch.
export const convertRoutes = new Hono<ApiContext>()
  // A payment Credit turned down for want of an account: its claimant puts
  // it into their 🐟额 (docs/claim-convert-design.md §6.3), or sends it
  // again (/me/claims/:id/resend).
  .post("/me/claims/:id/convert", body, async (c) => {
    const session = await requireProtectedMutation(c);
    const input = convertClaimPaymentSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_CONVERSION", "请检查到账数量");
    const id = c.req.param("id");
    await convertClaimPayment(
      c.env,
      session.user.id,
      id,
      amountToMinor(input.data.credit),
    );
    return c.json({ claim: await getClaimDetail(c.env, id, session.user.id) });
  })
  .get("/admin/claim-conversions", async (c) => {
    await requireAdmin(c);
    return c.json({ stats: await claimConvertStats(c.env) });
  });
