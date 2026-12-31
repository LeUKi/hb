// 后端推送事件 (docs/judge-hooks-design.md §3): a 玩法's own server pushes an
// event to a 红包 of its, and asks what became of it. No account signs in
// here: a token its backend signed for this one event says who (backend-
// auth.ts). A push is answered once it is kept, never when it has run.
import { type Context, Hono } from "hono";
import { ActivityError, activityNotFound } from "../activities/errors";
import { RateLimitedError } from "../balance/errors";
import type { ApiContext } from "../env";
import { activityObject } from "../runtime/objects";
import { bodyDigest, checkBackendToken } from "./backend-auth";
import {
  EVENT_LIMITS,
  type EventBody,
  eventStatus,
  isEventId,
  readEventBody,
} from "./events";
import { readUpTo } from "./gateway";
import { hooksOf } from "./storage";

type EventContext = Context<ApiContext>;

const HONGBAO_ID = /^[a-f0-9-]{36}$/;

/**
 * Before anything is read: so many a minute from one address for one 红包.
 * Not by the address alone, which every server on Workers shares.
 */
async function limited(c: EventContext, activityId: string) {
  const address = c.req.header("CF-Connecting-IP") ?? "";
  const outcome = await c.env.BACKEND_CALLS?.limit({
    key: `${address}:${activityId}`,
  });
  if (outcome && !outcome.success) throw new RateLimitedError(60);
}

/** The backend an opened 红包 takes events from, and the hooks it has. */
async function backendOf(c: EventContext, activityId: string) {
  const row = HONGBAO_ID.test(activityId)
    ? await c.env.DB.prepare(`SELECT c.hooks FROM activities a LEFT JOIN activity_code c ON c.activity_id = a.id
        WHERE a.id = ? AND a.opened_at IS NOT NULL AND a.deleted_at IS NULL`)
        .bind(activityId)
        .first<{ hooks: string | null }>()
    : null;
  if (!row) activityNotFound();
  const opened = hooksOf(row);
  if (!opened?.backend)
    throw new ActivityError(
      400,
      "BACKEND_UNDECLARED",
      "这个红包的判定器没写 backend，不收后端推送。",
    );
  return { backend: opened.backend, names: opened.names };
}

const siteOf = (c: EventContext) =>
  c.env.APP_ORIGIN || new URL(c.req.url).origin;

async function answer(c: EventContext, activityId: string, eventId: string) {
  const status = await eventStatus(c.env, activityId, eventId);
  if (!status)
    throw new ActivityError(
      404,
      "EVENT_NOT_FOUND",
      `没收到过编号 ${eventId} 的事件，或者红包结束超过 ${EVENT_LIMITS.keptMs / 86_400_000} 天，结果已经删掉。`,
    );
  return c.json(status, status.finishedAt === null ? 202 : 200);
}

export const eventRoutes = new Hono<ApiContext>()
  .post("/hongbao/:id/events", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id").toLowerCase();
    await limited(c, id);
    const { backend, names } = await backendOf(c, id);
    const bytes = await readUpTo(c.req.raw, EVENT_LIMITS.itemsBytes);
    if (bytes === null)
      throw new ActivityError(
        413,
        "EVENT_TOO_LARGE",
        `一次推送最大 ${EVENT_LIMITS.itemsBytes / 1024} KB。`,
      );
    const event: EventBody = readEventBody(new TextDecoder().decode(bytes));
    const digest = await bodyDigest(bytes);
    const key = await checkBackendToken(c.env, c.req.header("Authorization"), {
      backend,
      site: siteOf(c),
      activityId: id,
      eventId: event.id,
      digest,
    });
    const hook =
      event.kind === "users" ? "onBackendUserEvent" : "onBackendEvent";
    if (!names.includes(hook))
      throw new ActivityError(
        400,
        "BACKEND_UNDECLARED",
        `这个红包的判定器没写 ${hook}，不收这种推送。`,
      );
    const response = await activityObject(c.env, id).fetch(
      `https://activity.internal/internal/activities/${id}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...event, origin: backend, key, digest }),
      },
    );
    if (!response.ok) {
      c.header("Retry-After", response.headers.get("Retry-After") ?? undefined);
      return c.json(
        await response.json<Record<string, unknown>>(),
        response.status as 409,
      );
    }
    await response.arrayBuffer();
    return answer(c, id, event.id);
  })
  .get("/hongbao/:id/events/:eventId", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id").toLowerCase();
    const eventId = c.req.param("eventId");
    await limited(c, id);
    if (!isEventId(eventId))
      throw new ActivityError(
        400,
        "EVENT_INVALID",
        "事件的编号要是 1–64 个字母、数字、点、下划线或短横线。",
      );
    const { backend } = await backendOf(c, id);
    await checkBackendToken(c.env, c.req.header("Authorization"), {
      backend,
      site: siteOf(c),
      activityId: id,
      eventId,
      digest: null,
    });
    return answer(c, id, eventId);
  });
