// 红包信息（开发包 AGENTS.md 的“后端认人和读红包”）：GET <站>/api/hongbao/<编号>。
// 参数开放后不变；status、paused 30 秒读一次。读不到先用上次的，从没读到过就拒绝这一次。
// 再把红包作者填的参数换成一局的设置：读到不认识的值按默认，不信网页交来的。
import { LEVELS, type Level } from "./game";

export interface HongbaoInfo {
  id: string;
  status: "active" | "ended" | "draft";
  paused?: boolean;
  sender?: string;
  judge?: { id: string; version: number } | null;
  params?: Record<string, unknown>;
  unit?: string;
  step?: string;
  units?: { pool: number; unclaimed: number | null };
  openedAt?: string;
  deadlineAt?: string | null;
  scope?: { levels: number[]; users: { username: string }[] } | null;
}

export class HongbaoInfos {
  private kept = new Map<string, { info: HongbaoInfo; at: number }>();
  private fetch: typeof fetch;
  private now: () => number;

  constructor(
    private site: string,
    opts: { fetch?: typeof fetch; now?: () => number } = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 30 秒内用上次读到的；读不到也用上次的；从没读到过是 null。没有这个红包是 "missing" */
  async get(id: string): Promise<HongbaoInfo | "missing" | null> {
    const kept = this.kept.get(id);
    if (kept && this.now() - kept.at < 30_000) return kept.info;
    try {
      const r = await this.fetch(
        `${this.site}/api/hongbao/${encodeURIComponent(id)}`,
      );
      if (r.status === 404) return "missing";
      if (!r.ok) return kept?.info ?? null;
      const info = (await r.json()) as HongbaoInfo;
      this.kept.set(id, { info, at: this.now() });
      return info;
    } catch {
      return kept?.info ?? null;
    }
  }
}

/** 截止前多久收尾：不开新局，正在玩的结束、签凭证 */
export const CLOSE_BEFORE = 2 * 60_000;

export interface Settings {
  level: Level;
  /** 每人几局 */
  rounds: number;
  /** 每局奖励（最小单位） */
  prize: number;
}

const int = (v: unknown, min: number, max: number, dflt: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max
    ? (v as number)
    : dflt;

/** 把红包作者填的参数换成一局的设置。判定器的 check 已经挡过不合理的，这里只防读到奇怪的值 */
export function settingsOf(info: HongbaoInfo): Settings {
  const p = info.params ?? {};
  const pool = Math.max(1, info.units?.pool ?? 1);
  return {
    level: Object.hasOwn(LEVELS, String(p.level))
      ? (p.level as Level)
      : "normal",
    rounds: int(p.rounds, 1, 5, 3),
    prize: int(p.prize, 1, pool, Math.min(30, pool)),
  };
}

/** 领取范围（红包信息的 scope）：没有范围谁都行；等级在 levels 里，或者用户名（不分大小写）在 users 里 */
export function inScope(
  scope: HongbaoInfo["scope"],
  who: { level: number; username: string },
): boolean {
  if (!scope) return true;
  if (scope.levels?.includes(who.level)) return true;
  const name = who.username.toLowerCase();
  return !!scope.users?.some((u) => u.username.toLowerCase() === name);
}
