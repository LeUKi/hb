import type {
  ADMIN_AUDIT_GROUPS,
  AdminAuditEntry,
  AdminAuditKind,
} from "./admin-audit";

// 网站管理 · 操作记录's names (redesign/07 §10): the page writes them, and
// the server's search looks for them, so 转出 finds each time it was turned
// on or off.

/** A kind of change, on its tag and in the 筛选. */
export const ADMIN_AUDIT_KIND_LABELS: Record<AdminAuditKind, string> = {
  attempt_rate_limits: "口令尝试间隔",
  balance_settings: "🐟额设置",
  code_stop: "停用红包",
  page_stop: "停用附带网页",
  backend_stop: "停用后端",
  judge_settings: "判定器设置",
  share_quota_settings: "发放份数",
  platform_app: "平台应用",
  notice_settings: "私信通知",
  mini_settings: "社区小程序",
  personal_token_settings: "个人令牌",
  points_settings: "三方积分开关",
  balance_adjustment: "调整🐟额",
  topup_confirm: "确认到账",
  withdrawal_release: "结束转出",
  plus_cancel: "取消 PLUS",
  judge_square: "判定器广场",
  roadmap: "施工",
  tip_stop: "停用打赏卡",
  token_stop: "停用个人令牌",
  payment_pause: "暂停付款",
  points: "三方积分",
};

/** The settings kinds: what each of their values is called. */
export type AdminSettingKind = (typeof ADMIN_AUDIT_GROUPS)["settings"][number];

export const ADMIN_SETTING_LABELS: Record<
  AdminSettingKind,
  Record<string, string>
> = {
  attempt_rate_limits: {
    homeIntervalSeconds: "首页",
    activityIntervalSeconds: "红包页",
  },
  // Named as in 网站设置 (sweep 2026-11-21 ADM-10).
  balance_settings: {
    topupEnabled: "转入",
    topupOpenEnabled: "转入对所有人开放",
    withdrawEnabled: "转出",
    hongbaoEnabled: "🐟额红包",
    raiseEnabled: "加注",
    transferEnabled: "转账",
    pageEnabled: "附带网页",
    tipEnabled: "打赏",
    tipPasswordFreeEnabled: "免密打赏",
    creditVerifyEnabled: "验证 LINUX DO Credit 账户",
    claimConvertEnabled: "发放失败转入🐟额",
    topupFeePercent: "流转费率",
    withdrawFeePercent: "分发费率",
    claimConvertFeePercent: "奖励转入的费率",
    withdrawMaxMinor: "单笔转出上限",
    // From before invitations: only old changes have these two.
    allowlistEnabled: "白名单",
    allowlistCount: "白名单人数",
  },
  judge_settings: {
    enabled: "代码判定红包",
    networkEnabled: "代码判定联网",
    hooksLevel: "判定器新写法",
    dailyOpenLimit: "每人每天最多开放",
    dailyOpenLimitPlus: "开通 PLUS 的人每天最多开放",
    dailyDeployLimit: "每人每天部署",
    dailyDeployLimitPlus: "开通 PLUS 的人每天部署",
    monthlyLimit: "每月判定器上限",
  },
  share_quota_settings: {
    enabled: "限制发放份数",
    weeklyShares: "每周能发",
    weeklySharesPlus: "开通 PLUS 的人每周能发",
    smallShares: "小额度包",
    smallMinor: "小额度包价格",
    largeShares: "大额度包",
    largeMinor: "大额度包价格",
    packDays: "额度包有效期",
  },
  // Its key's own content is never kept, only which 版 it is.
  platform_app: {
    label: "名称",
    clientId: "Client ID",
    credentialVersion: "密钥",
  },
  notice_settings: {
    anyGapSeconds: "任意两封之间",
    samePersonGapSeconds: "同一个人的两封之间",
    linuxDoDailyCap: "社区邮箱 24 小时内最多发",
    cloudflareMonthlyCap: "Cloudflare 每月最多发",
  },
  mini_settings: {
    noticesOn: "开放微通知",
    opening: "等的红包开放了",
    draw: "限时开奖中奖了",
    square: "红包广场有新红包",
    judge: "判定器的通知",
    sendOn: "开放在小程序里发红包",
    board: "公告",
  },
  personal_token_settings: { enabled: "允许用个人令牌" },
  points_settings: { enabled: "三方积分红包" },
};

/** 判定器新写法's levels (`hooksLevel`), each at its own number. */
export const JUDGE_HOOKS_LEVELS = [
  "关",
  "只有站长",
  "大家能用",
  "全部开放",
] as const;

/** 补加 and 扣回, as the 🐟额 page says them. */
export const ADMIN_BALANCE_MOVES = { add: "补加", deduct: "扣回" } as const;

/** 判定器广场 (docs/judge-square-design.md §15.4): what the 站长 did. */
export const ADMIN_JUDGE_MOVES: Record<
  NonNullable<AdminAuditEntry["judge"]>["action"],
  string
> = {
  take_down: "撤下",
  restore: "恢复",
  feature: "选入精选",
  unfeature: "移出精选",
  move: "精选排序",
  version: "精选换版本",
  pin: "精选固定版本",
  follow: "精选自动用最新版",
};

/** 停用后端 (docs/judge-hooks-design.md §3): what the 站长 did. */
export const ADMIN_BACKEND_MOVES: Record<
  NonNullable<AdminAuditEntry["backend"]>["action"],
  string
> = {
  stop: "停用后端",
  stop_with_hongbao: "停用后端和用到它的红包",
  stop_hongbao: "把用到这个后端的红包也停用",
  lift: "恢复后端",
};

/** 施工中 (docs/roadmap-design.md §4): the 站长's move, in the tab's words. */
export const ADMIN_ROADMAP_MOVES: Record<
  NonNullable<AdminAuditEntry["roadmap"]>["action"],
  string
> = {
  create: "新建",
  start: "开工",
  note: "写进展",
  note_edit: "改进展",
  note_delete: "删掉进展",
  done: "完成",
  decline: "不做",
  back: "退回",
  merge: "标为重复",
  hide: "隐藏",
  unhide: "取消隐藏",
  edit: "改标题和说明",
};
