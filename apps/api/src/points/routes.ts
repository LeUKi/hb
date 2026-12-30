// 三方积分's routes (docs/third-party-points-design.md): the public detail
// page and the form's list, the owner's 配置页 and 自检, a sender's key,
// and the 站长's panel.
import {
  pointsKeySchema,
  pointsSelfTestInputSchema,
  pointsSystemConfigSchema,
} from "@hb/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { type ZodType, z } from "zod";
import { ActivityError } from "../activities/errors";
import { limitOutboundCheck } from "../activities/outbound-checks";
import {
  getOptionalSession,
  requireAdmin,
  requireAdminMutation,
  requireAuth,
  requireProtectedMutation,
} from "../auth/session";
import type { ApiContext } from "../env";
import {
  adminOverview,
  adminSystemDetail,
  failPayout,
  markChangesSeen,
  pointsSystemOfHongbao,
  requeryPayout,
} from "./admin";
import { listPointsEvents } from "./events";
import {
  availableNow,
  type Committed,
  committedElsewhere,
  keyView,
  listMyKeys,
  readKey,
  removeKey,
  saveKey,
} from "./keys";
import {
  attentionPayouts,
  listCallRecords,
  listHongbaoPayouts,
  listHongbaoRecords,
  listSenders,
  POINTS_PAYOUT_FILTERS,
  type PointsPayoutFilter,
  payoutTotals,
  pointsTrend,
  pointsUsage,
  searchPayouts,
  unknownPayouts,
  unsentPayouts,
} from "./records";
import { listSelfTests, runSelfTest } from "./self-test";
import {
  copyOf,
  createSystem,
  listOnlineSystems,
  listOwnSystems,
  ownerView,
  pauseSystem,
  publicOf,
  readPointsSettings,
  requireOwnSystem,
  requireSystem,
  resumeSystem,
  retireSystem,
  reviewSystem,
  setRateByAdmin,
  submitSystem,
  updatePointsSettings,
  updateSystem,
} from "./systems";

const body = bodyLimit({
  maxSize: 64 * 1024,
  onError: () => {
    throw new ActivityError(413, "REQUEST_TOO_LARGE", "请求太大了");
  },
});

function json<T>(schema: ZodType<T>, code: string) {
  return validator("json", (value) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new ActivityError(
        400,
        code,
        parsed.error.issues[0]?.message ?? "请检查填写的内容",
      );
    return parsed.data;
  });
}

const updateSchema = z.strictObject({
  version: z.number().int().positive(),
  config: pointsSystemConfigSchema,
});
const keySchema = z.strictObject({ key: pointsKeySchema });

/**
 * 暂停's reason (third-party-points §17): an optional JSON body
 * `{ reason }`; none, or anything else, is no reason.
 */
async function pauseReasonOf(request: Request) {
  const text = await request.text().catch(() => "");
  if (!text || text.length > 2000) return "";
  try {
    const value = JSON.parse(text) as { reason?: unknown };
    return typeof value.reason === "string" ? value.reason : "";
  } catch {
    return "";
  }
}
const reviewSchema = z
  .strictObject({
    approve: z.boolean(),
    note: z.string().trim().max(200),
  })
  // 退回 says what to change: its adder reads it in the notice.
  .refine((value) => value.approve || value.note !== "", {
    path: ["note"],
    message: "写一下要改什么",
  });
const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  version: z.number().int().positive(),
});

const filterOf = (value: string | undefined): PointsPayoutFilter =>
  value && Object.hasOwn(POINTS_PAYOUT_FILTERS, value)
    ? (value as PointsPayoutFilter)
    : "all";

/**
 * 发放记录 and 调用记录 (§7), the same for the 站长 and the issuer: the
 * overview (totals, 要处理的), the 红包 a page at a time, one 红包's
 * payouts, a search, or the calls. The 站长's (`admin`) name the people by
 * this site's id, keep 要处理的 to what only they can settle, and have the
 * others that did not go in a list of their own (近 7 天没发出).
 */
async function records(
  env: ApiContext["Bindings"],
  systemId: string,
  query: {
    kind?: string;
    filter?: string;
    before?: string;
    hongbao?: string;
    q?: string;
    problems?: string;
    open?: string;
  },
  admin = false,
) {
  switch (query.kind) {
    case "calls":
      return listCallRecords(
        env,
        systemId,
        query.before,
        query.problems === "1",
      );
    case "hongbao":
      return listHongbaoRecords(env, systemId, query.before, undefined, {
        admin,
        open: query.open === "1",
      });
    case "senders":
      return { items: await listSenders(env, systemId, admin) };
    case "payouts":
      return listHongbaoPayouts(
        env,
        systemId,
        query.hongbao ?? "",
        filterOf(query.filter),
        query.before,
        undefined,
        admin,
      );
    case "search":
      return {
        items: await searchPayouts(env, systemId, query.q ?? "", admin),
      };
    default: {
      if (admin && query.kind === "unsent")
        return unsentPayouts(env, systemId, query.before);
      const [totals, attention] = await Promise.all([
        payoutTotals(env, systemId),
        admin ? unknownPayouts(env, systemId) : attentionPayouts(env, systemId),
      ]);
      return { totals, attention };
    }
  }
}

export const pointsRoutes = new Hono<ApiContext>()
  // The form's choices: the switch, and the systems online (§8).
  .get("/points", async (c) => {
    const [settings, items] = await Promise.all([
      readPointsSettings(c.env),
      listOnlineSystems(c.env),
    ]);
    return c.json({ enabled: settings.enabled, items });
  })
  // 详情页 (§9): anyone; a signed-in person sees their own key too.
  .get("/points/:id", async (c) => {
    const row = await requireSystem(c.env, c.req.param("id"));
    const session = await getOptionalSession(c);
    const [owner, key] = await Promise.all([
      c.env.DB.prepare("SELECT username FROM users WHERE id=?")
        .bind(row.owner_id)
        .first<{ username: string }>(),
      session ? readKey(c.env, row.id, session.user.id) : null,
    ]);
    return c.json({
      system: {
        ...publicOf(row),
        ...copyOf(row),
        ownerUsername: owner?.username ?? "",
        onlineAt: row.online_at,
        mine: session?.user.id === row.owner_id,
        // Paused: by whom, and why when they wrote it (§17).
        ...(row.status === "paused"
          ? {
              pausedBy: row.paused_by === "admin" ? "admin" : "owner",
              pauseReason: row.pause_reason,
            }
          : {}),
      },
      key: keyView(key),
    });
  })
  // 我的 → 三方积分密钥 (§8): the keys one has pasted, wherever.
  .get("/me/points-keys", async (c) => {
    const session = await requireAuth(c);
    return c.json({ items: await listMyKeys(c.env, session.user.id) });
  })
  // 我接入的三方积分 (§1).
  .get("/me/points", async (c) => {
    const session = await requireAuth(c);
    return c.json(await listOwnSystems(c.env, session.user.id));
  })
  .post(
    "/me/points",
    body,
    json(pointsSystemConfigSchema, "INVALID_POINTS"),
    async (c) => {
      const session = await requireProtectedMutation(c);
      return c.json({
        system: await createSystem(c.env, session.user.id, c.req.valid("json")),
      });
    },
  )
  // The issuer's own 发放记录 and 调用记录 (§7).
  .get("/me/points/:id/records", async (c) => {
    const session = await requireAuth(c);
    const row = await requireOwnSystem(
      c.env,
      session.user.id,
      c.req.param("id"),
    );
    return c.json(await records(c.env, row.id, c.req.query()));
  })
  // The issuer's own 近 14 天走势, over its 发放记录: read as the page opens.
  .get("/me/points/:id/trend", async (c) => {
    const session = await requireAuth(c);
    const row = await requireOwnSystem(
      c.env,
      session.user.id,
      c.req.param("id"),
    );
    return c.json({ trend: await pointsTrend(c.env, row.id) });
  })
  .get("/me/points/:id", async (c) => {
    const session = await requireAuth(c);
    const row = await requireOwnSystem(
      c.env,
      session.user.id,
      c.req.param("id"),
    );
    return c.json({
      system: ownerView(row),
      tests: await listSelfTests(c.env, row.id),
    });
  })
  .patch(
    "/me/points/:id",
    body,
    json(updateSchema, "INVALID_POINTS"),
    async (c) => {
      const session = await requireProtectedMutation(c);
      const input = c.req.valid("json");
      return c.json({
        system: await updateSystem(
          c.env,
          session.user.id,
          c.req.param("id"),
          input.config,
          input.version,
        ),
      });
    },
  )
  // 接入自检 (§4): runs in this request, 11 calls at most.
  .post(
    "/me/points/:id/self-test",
    body,
    json(pointsSelfTestInputSchema, "INVALID_POINTS_TEST"),
    async (c) => {
      const session = await requireProtectedMutation(c);
      const result = await runSelfTest(
        c.env,
        session.user.id,
        c.req.param("id"),
        c.req.valid("json"),
      );
      return c.json({
        test: { id: result.id, passed: result.passed, steps: result.steps },
        system: ownerView(result.system),
      });
    },
  )
  .post("/me/points/:id/submit", async (c) => {
    const session = await requireProtectedMutation(c);
    return c.json({
      system: await submitSystem(c.env, session.user.id, c.req.param("id")),
    });
  })
  .post("/me/points/:id/pause", async (c) => {
    const session = await requireProtectedMutation(c);
    return c.json({
      system: await pauseSystem(
        c.env,
        session.user.id,
        c.req.param("id"),
        false,
        await pauseReasonOf(c.req.raw),
      ),
    });
  })
  .post("/me/points/:id/resume", async (c) => {
    const session = await requireProtectedMutation(c);
    return c.json({
      system: await resumeSystem(
        c.env,
        session.user.id,
        c.req.param("id"),
        false,
      ),
    });
  })
  .post("/me/points/:id/retire", async (c) => {
    const session = await requireProtectedMutation(c);
    return c.json({
      system: await retireSystem(
        c.env,
        session.user.id,
        c.req.param("id"),
        false,
      ),
    });
  })
  // A sender's key (§8): paste or replace, remove, and 额度 now.
  .put(
    "/me/points/:id/key",
    body,
    json(keySchema, "INVALID_POINTS_KEY"),
    async (c) => {
      const session = await requireProtectedMutation(c);
      // Calls the issuer, before payouts do, as 额度 below does.
      await limitOutboundCheck(c.env, "balance", session.user.id);
      return c.json(
        await saveKey(
          c.env,
          session.user.id,
          c.req.param("id"),
          c.req.valid("json").key,
        ),
      );
    },
  )
  .delete("/me/points/:id/key", async (c) => {
    const session = await requireProtectedMutation(c);
    return c.json(await removeKey(c.env, session.user.id, c.req.param("id")));
  })
  .get("/me/points/:id/balance", async (c) => {
    const session = await requireAuth(c);
    const row = await requireSystem(c.env, c.req.param("id"));
    // Each one calls the issuer and counts toward its calls a second (§5),
    // which payouts keep to: so many a minute a person (outbound-checks.ts,
    // sweep 2026-11-21).
    await limitOutboundCheck(c.env, "balance", session.user.id);
    // What the sender's other 红包 of this system may still pay, open or
    // ended, as opening counts it and in its order (pointsOpeningProblem),
    // so the form's line says 不够 before 保存并开放 does. The form asks only
    // for a new 红包 or an unopened draft, which committedElsewhere never
    // counts: nothing to leave out (sweep 2026-11-21 R3-SEND-5). `unsure`
    // apart, so a page says 不够 only where it is.
    let committed: Committed = { total: 0, unsure: 0 };
    const result = await availableNow(c.env, session.user.id, row, {
      placed: async () => {
        committed = await committedElsewhere(
          c.env,
          session.user.id,
          row.id,
          "",
        );
      },
    });
    return c.json({
      ...result,
      ...(result.kind === "ok"
        ? { committed: committed.total, unsure: committed.unsure }
        : {}),
      key: keyView(await readKey(c.env, row.id, session.user.id)),
    });
  })
  // The 站长's panel (§7).
  .get("/admin/points", async (c) => {
    await requireAdmin(c);
    return c.json(await adminOverview(c.env));
  })
  .patch(
    "/admin/points/settings",
    body,
    json(settingsSchema, "INVALID_POINTS_SETTINGS"),
    async (c) => {
      const session = await requireAdminMutation(c);
      return c.json({
        settings: await updatePointsSettings(
          c.env,
          session.user.id,
          c.req.valid("json"),
        ),
      });
    },
  )
  .get("/admin/points/:id/records", async (c) => {
    await requireAdmin(c);
    const row = await requireSystem(c.env, c.req.param("id"));
    return c.json(await records(c.env, row.id, c.req.query(), true));
  })
  // A 红包's 发放记录, from a link that does not know its system.
  .get("/admin/points/hongbao/:id", async (c) => {
    await requireAdmin(c);
    return c.json(await pointsSystemOfHongbao(c.env, c.req.param("id")));
  })
  .get("/admin/points/:id", async (c) => {
    await requireAdmin(c);
    return c.json(await adminSystemDetail(c.env, c.req.param("id")));
  })
  .post(
    "/admin/points/:id/review",
    body,
    json(reviewSchema, "INVALID_POINTS_REVIEW"),
    async (c) => {
      const session = await requireAdminMutation(c);
      return c.json({
        system: await reviewSystem(
          c.env,
          session.user.id,
          c.req.param("id"),
          c.req.valid("json"),
        ),
      });
    },
  )
  .post("/admin/points/:id/:action{pause|resume|retire}", async (c) => {
    const session = await requireAdminMutation(c);
    const id = c.req.param("id");
    const action = c.req.param("action");
    const system =
      action === "pause"
        ? await pauseSystem(
            c.env,
            session.user.id,
            id,
            true,
            await pauseReasonOf(c.req.raw),
          )
        : action === "resume"
          ? await resumeSystem(c.env, session.user.id, id, true)
          : await retireSystem(c.env, session.user.id, id, true);
    return c.json({ system });
  })
  // 用量 and 近 14 天走势 (§17 第二批), for the detail beside the list.
  .get("/admin/points/:id/usage", async (c) => {
    await requireAdmin(c);
    const id = c.req.param("id");
    await requireSystem(c.env, id);
    const [usage, trend] = await Promise.all([
      pointsUsage(c.env, id),
      pointsTrend(c.env, id),
    ]);
    return c.json({ usage, trend });
  })
  // 站长调每秒最多调用 (§17 第三批).
  .post("/admin/points/:id/rate", async (c) => {
    const session = await requireAdminMutation(c);
    const body = (await c.req.json().catch(() => null)) as {
      rate?: unknown;
    } | null;
    return c.json({
      system: await setRateByAdmin(
        c.env,
        session.user.id,
        c.req.param("id"),
        Number(body?.rate),
      ),
    });
  })
  // 操作记录 (§17): newest first, 50 a page.
  .get("/admin/points/:id/events", async (c) => {
    await requireAdmin(c);
    const id = c.req.param("id");
    await requireSystem(c.env, id);
    return c.json(
      await listPointsEvents(c.env, id, c.req.query("cursor") ?? undefined),
    );
  })
  .post("/admin/points/:id/changes/seen", async (c) => {
    await requireAdminMutation(c);
    await markChangesSeen(c.env, c.req.param("id"));
    return c.json({ ok: true });
  })
  .post("/admin/points/payouts/:id/requery", async (c) => {
    const session = await requireAdminMutation(c);
    await requeryPayout(c.env, c.req.param("id"), session.user.id);
    return c.json({ ok: true });
  })
  .post("/admin/points/payouts/:id/fail", async (c) => {
    const session = await requireAdminMutation(c);
    await failPayout(c.env, c.req.param("id"), session.user.id);
    return c.json({ ok: true });
  });
