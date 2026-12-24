// 红包信息 (docs/judge-address-design.md §13.2): what a page's or a
// service's own server reads of a 红包 — whether it runs, whose it is, its
// 判定器, the params everyone sees, its pool and its times — in a shape
// kept as it is, so no server reads the site's own pages' data. Anyone's to
// read, as the 红包 page is; a draft says whose it is and its page, but no
// params (they may still change).

import {
  formatUnitAmount,
  type HongbaoInfo,
  type LdcActivityInput,
  ldcTotalMinor,
  RAISE_LIMITS,
} from "@hb/contracts";
import { Hono } from "hono";
import type { ApiBindings, ApiContext } from "../env";
import { ledgerPool } from "../judge/ledger";
import { backendJudge } from "../judge/public";
import { judgeUnitOf, stepText } from "../points/judge";
import { attachedPagesOn } from "./attached-page";
import { publicScopeWithPeople } from "./claim-scope";
import { activityNotFound } from "./errors";
import { hidesRaises, judgeDeclaresRaises, raisable } from "./raise-rules";
import { activityStatus, configuration, pageAtOf } from "./service";
import { type ActivityRow, findActivity } from "./storage";

/** Its last 加注, oldest first; nothing read while it has none. */
async function lastRaises(env: ApiBindings, row: ActivityRow) {
  if (row.raiseCount === 0) return [];
  const { results } = await env.DB.prepare(`SELECT r.seq AS n, u.username,
      r.amount_minor AS amount, r.created_at AS at
    FROM activity_raises r JOIN users u ON u.id = r.user_id
    WHERE r.activity_id = ? ORDER BY r.seq DESC LIMIT ?`)
    .bind(row.id, RAISE_LIMITS.info)
    .all<{ n: number; username: string; amount: number; at: number }>();
  return results.reverse();
}

export async function hongbaoInfo(
  env: ApiBindings,
  id: string,
): Promise<HongbaoInfo> {
  const row = await findActivity(env, id);
  if (!row) activityNotFound();
  const status = activityStatus(row);
  const config = configuration(row) as LdcActivityInput;
  const pageUrl = row.pageStoppedAt === null ? config.pageUrl : undefined;
  const [author, page] = await Promise.all([
    env.DB.prepare("SELECT external_id AS id FROM users WHERE id = ?")
      .bind(row.authorId)
      .first<{ id: string }>(),
    // As the 红包 page's own read (withPageSwitch): the settings only for
    // one that has a page.
    pageUrl ? attachedPagesOn(env).then((on) => (on ? pageUrl : null)) : null,
  ]);
  const sender = String(author?.id ?? "");
  const since = page ? pageAtOf(row) : null;
  const pageAt = since === null ? null : new Date(since).toISOString();
  if (status === "draft") return { id: row.id, status, sender, page, pageAt };
  const coded = row.participationMode === "code";
  const unit = judgeUnitOf(row);
  // With what 加注 put in (docs/raise-design.md §7), but for a 模糊 固定均分
  // one: over 每份, which is public, it tells how many 份 are left.
  const hidden = hidesRaises(row) && config.money.mode === "fixed";
  const pool = ldcTotalMinor(config) + (hidden ? 0 : row.raisedMinor);
  const raised = hidesRaises(row) ? null : row.raisedMinor;
  const [code, left, scope, raises] = await Promise.all([
    coded ? backendJudge(env, row) : null,
    coded ? ledgerPool(env, row.id) : null,
    publicScopeWithPeople(env, config.scope),
    raisable(row) && (!coded || (await judgeDeclaresRaises(env, id)))
      ? lastRaises(env, row)
      : null,
  ]);
  return {
    id: row.id,
    status: status === "active" ? "active" : "ended",
    paused: code?.paused ?? false,
    sender,
    judge: code?.judge ?? null,
    fingerprint: code?.fingerprint ?? null,
    params: code?.params ?? {},
    // A game's own server budgets with these, and binds what it signs to
    // this 红包 by openedAt, which its judge is given too (§13.7).
    // 三方积分 (docs/third-party-points-design.md §10): its unit, 最小单位
    // and system; the integers in steps, as its judge counts.
    unit: unit.unit,
    step: stepText(unit.step),
    points: unit.points,
    pool: formatUnitAmount(pool, unit.step),
    raised: raised === null ? null : formatUnitAmount(raised, unit.step),
    // One by one, so a game says who and how much (raise-design.md §10).
    raises:
      raises?.map((raise) => ({
        n: raise.n,
        username: raise.username,
        amount:
          raised === null ? null : formatUnitAmount(raise.amount, unit.step),
        units: raised === null ? null : raise.amount / unit.step,
        at: new Date(raise.at).toISOString(),
      })) ?? null,
    unclaimed: left === null ? null : formatUnitAmount(left, unit.step),
    units: {
      pool: pool / unit.step,
      raised: raised === null ? null : raised / unit.step,
      unclaimed: left === null ? null : Math.trunc(left / unit.step),
    },
    openedAt: new Date(row.openedAt ?? 0).toISOString(),
    deadlineAt:
      row.deadline === null ? null : new Date(row.deadline).toISOString(),
    page,
    pageAt,
    // The people by name only (their faces are the 红包 page's).
    scope: scope
      ? {
          ...(scope.levels ? { levels: scope.levels } : {}),
          ...(scope.users
            ? { users: scope.users.map(({ username }) => ({ username })) }
            : {}),
        }
      : null,
  };
}

/** GET /api/hongbao/:id: for servers, and pages, anywhere. */
export const hongbaoInfoRoutes = new Hono<ApiContext>().get(
  "/hongbao/:id",
  async (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Cache-Control", "no-store");
    return c.json(await hongbaoInfo(c.env, c.req.param("id")));
  },
);
