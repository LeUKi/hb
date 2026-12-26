import type { MiddlewareHandler } from "hono";
import { requireAdmin, requireAdminMutation } from "../auth/session";
import type { ApiContext } from "../env";

/**
 * Before anything under /api/admin (redesign/07 §10), whichever file its
 * route is in: reading needs the 站长, and a write needs the exact Origin,
 * the session and its CSRF token too. It runs before a route looks at what
 * was sent, so someone else learns nothing about what it takes. A write
 * asks again for itself, as it needs to know who is writing; the reads in
 * admin/routes.ts have only this.
 */
export const adminGuard: MiddlewareHandler<ApiContext> = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD") await requireAdmin(c);
  else await requireAdminMutation(c);
  await next();
};
