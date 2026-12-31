// 网站管理 · 判定器.
import type { AdminLifecycle } from "./admin-activities";
import type { ActivityAuthor } from "./index";

/** 判定器's 用量 (redesign/07 §10): what the 份 were used for. */
export type AdminJudgeUsageCounts = {
  /** 份: 判定器 by UTC day, as Cloudflare bills Dynamic Workers. */
  rows: number;
  /** 部署新版本 and 重新跑测试. */
  deploys: number;
  reruns: number;
  /** Claims judged (paid or not). */
  claims: number;
  timeouts: number;
  /** Of the timeouts, those that moved on to a fresh sandbox (换了实例). */
  switches: number;
  /** 联网: requests judgments sent out (§9.7). */
  fetches: number;
  /** check() and 试一试 a sender asked for (docs/judge-square-design.md §3, §6). */
  tries: number;
  /** check() and explain() as senders filled the form (§3.3, 填表试算). */
  fills: number;
};

/**
 * 网站管理 · 判定器's 用量 (docs/programmable-hongbao-design.md §7): today
 * and this month (UTC, as billed), the estimate past the free allowance,
 * the last 30 days, and this month's top people and 红包.
 */
export type AdminJudgeUsage = {
  readAt: number;
  /** The UTC day ("2026-10-25") and its month ("2026-10"). */
  day: string;
  month: string;
  today: AdminJudgeUsageCounts;
  thisMonth: AdminJudgeUsageCounts;
  /** 份 free a month, and the price of each past them, in USD. */
  freeRows: number;
  pricePerRow: number;
  /** max(0, thisMonth.rows − freeRows) × pricePerRow, in USD. */
  estimatedCost: number;
  /** 每月判定器上限 (判定器设置). */
  monthlyLimit: number;
  /** The last 30 UTC days, oldest first, today last; none used counts 0. */
  days: { day: string; rows: number }[];
  /**
   * 出错暂停的红包: running 代码判定红包 whose 判定器 failed enough times
   * in a row that nobody can claim (docs/programmable-hongbao-design.md
   * §3), or once in a 到点执行 (docs/judge-wake-design.md §2.4). They never start again by themselves: their author can end them,
   * the 站长 can 停用. The newest pause first, up to 20.
   */
  paused: {
    activity: { id: string; title: string; author: ActivityAuthor };
    /** When claims paused, and whether a 到点执行 did it. */
    pausedAt: number;
    pausedByWake?: true;
    /** 份 claimed so far, and in all: null from protocol 5 on, a pool. */
    claimed: number;
    total: number | null;
  }[];
  /** 部署最多的人: new versions deployed this month, and 份 on them. */
  people: { user: ActivityAuthor; deploys: number; rows: number }[];
  /** 占用最多的红包: 份 this month, and claims judged this month. */
  hongbao: {
    activity: {
      id: string;
      title: string;
      author: ActivityAuthor;
      status: AdminLifecycle;
      /** 站长 stopped it (停用). */
      stopped?: true;
    };
    rows: number;
    judgments: number;
  }[];
};

/** 网站管理 · 判定器's 后端 (docs/judge-hooks-design.md §3). */
export type AdminJudgeBackends = {
  readAt: number;
  /** Sites 还在进行的红包 use, those of the most 红包 first, up to 100. */
  inUse: {
    origin: string;
    /** It pushes 事件 to some of them. */
    pushes: boolean;
    hongbao: number;
    /** The 判定器 they are of, up to 3, and how many in all. */
    judges: { id: string; name: string }[];
    judgeCount: number;
    /** All its 公钥 were changed at once, in the last 7 days: when. */
    keysReplacedAt?: number;
  }[];
  /** 停用了的, the newest first. */
  stopped: {
    id: string;
    origin: string;
    reason: string | null;
    stoppedAt: number;
    /** When the 红包 that use it were stopped too; null: they go on. */
    hongbaoStoppedAt: number | null;
    /** 还在进行的红包 that use it. */
    hongbao: number;
  }[];
};
