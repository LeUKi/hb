// Who stops a 后端 (backend-stops.ts) and what they see of the sites 判定器
// use: the 站长 in 网站管理, for every 判定器, and a 判定器's author on its
// own page, for theirs.
import type {
  AdminJudgeBackendStop,
  AdminJudgeBackends,
  JudgeBackend,
  JudgeDeclarations,
  JudgeNetworkEntry,
} from "@hb/contracts";
import { fixedAddresses } from "../../../../kit/runtime/index.mjs";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import type { ApiBindings } from "../env";
import { activityObject } from "../runtime/objects";
import { sitesOf } from "./backend-stops";
import { endWaitsSql } from "./ending";
import { ownJudge } from "./judges";

type Running = {
  activityId: string;
  judge: { id: string; name: string } | null;
  backend: string | null;
  sites: string[];
};

/** 还在进行的红包 that use a site of their 判定器's, `judgeId`'s or all. */
async function runningOnline(
  env: ApiBindings,
  judgeId: string | null = null,
): Promise<Running[]> {
  const { results } =
    await env.DB.prepare(`SELECT a.id AS activityId, c.judge_id AS judgeId, j.name AS judgeName, c.network,
        json_extract(c.hooks, '$.backend') AS backend
      FROM activities a JOIN activity_code c ON c.activity_id = a.id LEFT JOIN judges j ON j.id = c.judge_id
      WHERE a.reward_type = 'ldc' AND a.deleted_at IS NULL AND a.opened_at IS NOT NULL
        AND (a.ended_at IS NULL OR ${endWaitsSql("a", "c", databaseNow)})
        AND (c.network IS NOT NULL OR json_extract(c.hooks, '$.backend') IS NOT NULL)
        AND (?1 IS NULL OR c.judge_id = ?1) ORDER BY a.opened_at`)
      .bind(judgeId)
      .all<{
        activityId: string;
        judgeId: string | null;
        judgeName: string | null;
        network: string | null;
        backend: string | null;
      }>();
  return results.map(
    ({ activityId, judgeId, judgeName, network, backend }) => ({
      activityId,
      judge:
        judgeId === null || judgeName === null
          ? null
          : { id: judgeId, name: judgeName },
      backend,
      sites: sitesOf(
        network === null ? null : (JSON.parse(network) as string[]),
        backend,
      ),
    }),
  );
}

const already = () =>
  new ActivityError(409, "BACKEND_STOPPED_ALREADY", "它已经停用了。");

/** 停用 by the 站长, or by a 判定器's author for `judgeId`. */
const stopStatement = (
  env: ApiBindings,
  actorId: string,
  stop: { origin: string; judgeId: string; reason: string | null },
  hongbao: boolean,
) =>
  env.DB.prepare(`INSERT INTO judge_backend_stops (id, origin, judge_id, reason, stopped_at, stopped_by_user_id,
        hongbao_stopped_at, hongbao_stopped_by_user_id)
      VALUES (?1, ?2, ?3, ?4, ${databaseNow}, ?5, CASE WHEN ?6 THEN ${databaseNow} END, CASE WHEN ?6 THEN ?5 END)
      ON CONFLICT DO NOTHING`).bind(
    crypto.randomUUID(),
    stop.origin,
    stop.judgeId,
    stop.reason,
    actorId,
    Number(hongbao),
  );

/** The 站长 stops a site for every 判定器, and the 红包 that use it if asked. */
export async function stopBackend(
  env: ApiBindings,
  adminId: string,
  { origin, reason, hongbao }: AdminJudgeBackendStop,
) {
  const stopped = await stopStatement(
    env,
    adminId,
    { origin, judgeId: "", reason },
    hongbao,
  ).run();
  if (stopped.meta.changes === 0) throw already();
}

/** And later on, one stopped without them: the 红包 that use it. */
export async function stopBackendHongbao(
  env: ApiBindings,
  adminId: string,
  id: string,
) {
  const stopped =
    await env.DB.prepare(`UPDATE judge_backend_stops SET hongbao_stopped_at = ${databaseNow}, hongbao_stopped_by_user_id = ?
      WHERE id = ? AND judge_id = '' AND lifted_at IS NULL AND hongbao_stopped_at IS NULL`)
      .bind(adminId, id)
      .run();
  if (stopped.meta.changes === 0)
    throw new ActivityError(
      409,
      "BACKEND_STOP_CHANGED",
      "它的状态变了，刷新后再看。",
    );
}

/** 恢复: what was stopped by the 站长 (`judgeId` ""), or by its author. */
export async function liftBackend(
  env: ApiBindings,
  actorId: string,
  stop: { id: string } | { origin: string; judgeId: string },
) {
  const lifted =
    await env.DB.prepare(`UPDATE judge_backend_stops SET lifted_at = ${databaseNow}, lifted_by_user_id = ?1
      WHERE lifted_at IS NULL AND ${"id" in stop ? "id = ?2 AND judge_id = ''" : "origin = ?2 AND judge_id = ?3"}`)
      .bind(
        actorId,
        ...("id" in stop ? [stop.id] : [stop.origin, stop.judgeId]),
      )
      .run();
  if (lifted.meta.changes === 0)
    throw new ActivityError(
      409,
      "BACKEND_STOP_CHANGED",
      "它已经恢复了，刷新后再看。",
    );
}

/** How many of them at once, and for how long at most in one go. */
const STOPS_AT_ONCE = 5;
const STOPPING_MS = 20_000;

/**
 * The 红包 the 站长 asked to stop with a site: each in its own Durable
 * Object, as 停用 of one is (stop.ts). Right after the request, and by the
 * maintenance task for those left. None opens meanwhile (opening.ts).
 */
export async function stopLeftHongbao(env: ApiBindings) {
  const { results: stops } = await env.DB.prepare(
    `SELECT origin, hongbao_stopped_by_user_id AS adminId FROM judge_backend_stops
      WHERE lifted_at IS NULL AND hongbao_stopped_at IS NOT NULL`,
  ).all<{ origin: string; adminId: string }>();
  if (stops.length === 0) return;
  const adminOf = new Map(stops.map((stop) => [stop.origin, stop.adminId]));
  const left = (await runningOnline(env)).flatMap(({ activityId, sites }) => {
    const adminId = sites.flatMap((site) => adminOf.get(site) ?? [])[0];
    return adminId === undefined ? [] : [{ activityId, adminId }];
  });
  const until = Date.now() + STOPPING_MS;
  while (left.length > 0 && Date.now() < until)
    await Promise.all(
      left.splice(0, STOPS_AT_ONCE).map(async ({ activityId, adminId }) => {
        const response = await activityObject(env, activityId).fetch(
          `https://activity.internal/internal/activities/${activityId}/stop`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ adminId }),
          },
        );
        await response.body?.cancel();
        // 409: it ended just then.
        if (!response.ok && response.status !== 409)
          console.error("judge_backend_hongbao_stop_failed", {
            activityId,
            status: response.status,
          });
      }),
    );
}

/** How long a site's 公钥 all changed at once is said to those it matters to. */
const KEYS_REPLACED_MS = 7 * 24 * 60 * 60_000;

/** When those sites changed all their 公钥 (backend-auth.ts), lately. */
async function keysReplaced(env: ApiBindings) {
  const { results } =
    await env.DB.prepare(`SELECT origin, replaced_at AS at FROM judge_backend_keys
      WHERE replaced_at > ?`)
      .bind(Date.now() - KEYS_REPLACED_MS)
      .all<{ origin: string; at: number }>();
  const when = new Map(results.map(({ origin, at }) => [origin, at]));
  return (origin: string) => {
    const at = when.get(origin);
    return at === undefined ? {} : { keysReplacedAt: at };
  };
}

const IN_USE = 100;
const JUDGES_NAMED = 3;

/** 网站管理's: the sites in use, and those stopped. */
export async function adminBackends(
  env: ApiBindings,
): Promise<AdminJudgeBackends> {
  const [running, replaced, stops] = await Promise.all([
    runningOnline(env),
    keysReplaced(env),
    env.DB.prepare(`SELECT id, origin, reason, stopped_at AS stoppedAt, hongbao_stopped_at AS hongbaoStoppedAt
      FROM judge_backend_stops WHERE judge_id = '' AND lifted_at IS NULL ORDER BY stopped_at DESC`).all<
      Omit<AdminJudgeBackends["stopped"][number], "hongbao">
    >(),
  ]);
  const uses = new Map<
    string,
    { pushes: boolean; hongbao: number; judges: Map<string, string> }
  >();
  for (const { sites, backend, judge } of running)
    for (const site of sites) {
      const use = uses.get(site) ?? {
        pushes: false,
        hongbao: 0,
        judges: new Map(),
      };
      use.pushes ||= backend === site;
      use.hongbao += 1;
      if (judge) use.judges.set(judge.id, judge.name);
      uses.set(site, use);
    }
  const stopped = new Set(stops.results.map(({ origin }) => origin));
  return {
    readAt: Date.now(),
    inUse: [...uses]
      .filter(([origin]) => !stopped.has(origin))
      .sort(([, one], [, other]) => other.hongbao - one.hongbao)
      .slice(0, IN_USE)
      .map(([origin, { pushes, hongbao, judges }]) => ({
        origin,
        pushes,
        hongbao,
        judges: [...judges]
          .slice(0, JUDGES_NAMED)
          .map(([id, name]) => ({ id, name })),
        judgeCount: judges.size,
        ...replaced(origin),
      })),
    stopped: stops.results.map((stop) => ({
      ...stop,
      hongbao: uses.get(stop.origin)?.hongbao ?? 0,
    })),
  };
}

/** Versions looked at for the sites a 判定器 names: older ones by their 红包. */
const VERSIONS = 5;

/** The sites the newest versions of one's own 判定器 name, but for a 地址参数. */
async function sitesNamed(env: ApiBindings, userId: string, judgeId: string) {
  await ownJudge(env, judgeId, userId);
  const { results } =
    await env.DB.prepare(`SELECT network, declarations FROM judge_versions
      WHERE judge_id = ? AND passed = 1 AND withdrawn_at IS NULL ORDER BY n DESC LIMIT ${VERSIONS}`)
      .bind(judgeId)
      .all<{ network: string | null; declarations: string | null }>();
  const sites = new Map<string, boolean>();
  for (const { network, declarations } of results) {
    const list = network ? (JSON.parse(network) as JudgeNetworkEntry[]) : null;
    const { hooks } = (
      declarations === null ? {} : JSON.parse(declarations)
    ) as Partial<JudgeDeclarations>;
    const backend = typeof hooks?.backend === "string" ? hooks.backend : null;
    for (const site of sitesOf(list && fixedAddresses(list), backend))
      sites.set(site, sites.get(site) === true || site === backend);
  }
  return sites;
}

/**
 * The sites a 判定器's own 红包 use, and those its newest versions name: for
 * its author, who stops them for it alone.
 */
export async function judgeBackends(
  env: ApiBindings,
  userId: string,
  judgeId: string,
): Promise<JudgeBackend[]> {
  const [named, running, replaced, stops] = await Promise.all([
    sitesNamed(env, userId, judgeId),
    runningOnline(env, judgeId),
    keysReplaced(env),
    env.DB.prepare(`SELECT origin, judge_id AS judgeId, reason, stopped_at AS stoppedAt FROM judge_backend_stops
      WHERE lifted_at IS NULL AND judge_id IN ('', ?) ORDER BY judge_id DESC`)
      .bind(judgeId)
      .all<{
        origin: string;
        judgeId: string;
        reason: string | null;
        stoppedAt: number;
      }>(),
  ]);
  // The 站长's last, over its author's own.
  const stopOf = new Map(stops.results.map((stop) => [stop.origin, stop]));
  const sites = new Map(
    [...named].map(([origin, pushes]) => [origin, { pushes, hongbao: 0 }]),
  );
  for (const { sites: used, backend } of running)
    for (const site of used) {
      const use = sites.get(site) ?? { pushes: false, hongbao: 0 };
      sites.set(site, {
        pushes: use.pushes || backend === site,
        hongbao: use.hongbao + 1,
      });
    }
  for (const { origin, judgeId: own } of stops.results)
    if (own !== "" && !sites.has(origin))
      sites.set(origin, { pushes: false, hongbao: 0 });
  return [...sites].map(([origin, use]) => {
    const stop = stopOf.get(origin);
    return {
      origin,
      ...use,
      ...replaced(origin),
      stopped: stop
        ? {
            by: stop.judgeId === "" ? "site" : "author",
            at: new Date(stop.stoppedAt).toISOString(),
            reason: stop.reason,
          }
        : null,
    };
  });
}

/** A 判定器's author stops one of its sites for it (every 红包 it is in). */
export async function stopOwnBackend(
  env: ApiBindings,
  userId: string,
  judgeId: string,
  origin: string,
) {
  const sites = await judgeBackends(env, userId, judgeId);
  const site = sites.find((each) => each.origin === origin);
  if (!site)
    throw new ActivityError(404, "BACKEND_NOT_FOUND", "这个判定器没用到它。");
  if (site.stopped?.by === "author") throw already();
  await stopStatement(
    env,
    userId,
    { origin, judgeId, reason: null },
    false,
  ).run();
  return judgeBackends(env, userId, judgeId);
}

/** And lifts what they stopped themselves. */
export async function liftOwnBackend(
  env: ApiBindings,
  userId: string,
  judgeId: string,
  origin: string,
) {
  await ownJudge(env, judgeId, userId);
  await liftBackend(env, userId, { origin, judgeId });
  return judgeBackends(env, userId, judgeId);
}
