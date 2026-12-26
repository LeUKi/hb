import {
  ACTIVITY_LIMITS,
  normalizePageUrl,
  pageLinkParamOf,
} from "@hb/contracts";
import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { normalizeActivityUuid } from "@/lib/ecoji-v2";
import { Shell } from "./components/shell/shell";
import {
  activityCode,
  activityIdFromCode,
  restoreForumEmojiAddress,
  type SenderPage,
} from "./lib/activity-route";
import type { CommandId } from "./lib/commands";
import { noteEntry } from "./lib/history-trail";
import { fillInHref, keepLinkFill } from "./lib/link-fill";
import { parseSearch, stringifySearch } from "./lib/search-params";

// Routes carry no components: the shell renders views itself so it can run
// enter/exit animations and keep the single omnibox outside the views.
// Addresses (docs/redesign/03 §7): 红包 at /🧧/<emoji code>, the two result
// pages at /🔑/<result> and /💬/<topic>/<post>, every other page an English
// "/" command path. The retired /activities/…, /e/…, /redeem/… and /topics/…
// addresses fall to "not found".

// Each route's static data: lib/route-data.d.ts.
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

/** The 玩法 /new may open on (not 代码判定: that one picks a 判定器). */
export const presetModes = ["fixed", "random", "custom", "timed_draw"] as const;
export type NewSearch = {
  judge?: string;
  mode?: (typeof presetModes)[number];
  participation?: "password" | "direct";
  /** A 附带网页 to start with (docs/attached-page-design.md §2.1). */
  page?: string;
  /** The 红包's title, with it. */
  title?: string;
  /** 用它发红包 on a 三方积分's page: the one to pay with. */
  points?: string;
  /** Where this tab keeps what the link had after its # (lib/link-fill.ts). */
  fill?: string;
  from?: string;
};

/** One against the rules is as if not written, as with `page`. */
function linkTitleOf(value: unknown): string | undefined {
  const title =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return title && Array.from(title).length <= ACTIVITY_LIMITS.titleCharacters
    ? title
    : undefined;
}

const rootRoute = createRootRoute({ component: Shell });

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  staticData: { chrome: "start" },
});
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/🧧/$code",
  staticData: { chrome: "docked" },
  // 链接参数 (docs/liebian-design.md §1.1): `?p=` is for the 附带网页 only;
  // one that breaks its rule is dropped.
  validateSearch: (search: Record<string, unknown>): { p?: string } => {
    const p = pageLinkParamOf(search.p);
    return p ? { p } : {};
  },
  beforeLoad: ({ params, search }) => {
    // Non-canonical spellings (e.g. extra variation selectors) and a bare
    // UUID settle on one address, its 链接参数 kept.
    const id =
      activityIdFromCode(params.code) ?? normalizeActivityUuid(params.code);
    if (id && params.code !== activityCode(id)) {
      throw redirect({
        to: "/🧧/$code",
        params: { code: activityCode(id) },
        search,
        replace: true,
      });
    }
  },
});
// The sender's pages: the same code check as the 红包 itself, so a loose
// spelling or a bare UUID settles on the one address.
const senderRoute = (emoji: string, page: SenderPage) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: `/🧧/$code/${emoji}`,
    staticData: { chrome: "docked", senderPage: page },
    beforeLoad: ({ params }) => {
      const id =
        activityIdFromCode(params.code) ?? normalizeActivityUuid(params.code);
      if (id && params.code !== activityCode(id)) {
        throw redirect({
          to: `/🧧/$code/${emoji}` as "/🧧/$code/📝",
          params: { code: activityCode(id) },
          replace: true,
        });
      }
    },
  });
const editRoute = senderRoute("📝", "edit");
const statsRoute = senderRoute("📊", "stats");
const paymentsOfRoute = senderRoute("🧾", "payments");
// 🎲 开奖数据 (docs/draw-proof-design.md §5): open to anyone.
const drawDataRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/🧧/$code/🎲",
  staticData: { chrome: "docked", subpage: "开奖数据" },
  beforeLoad: ({ params }) => {
    const id =
      activityIdFromCode(params.code) ?? normalizeActivityUuid(params.code);
    if (id && params.code !== activityCode(id)) {
      throw redirect({
        to: "/🧧/$code/🎲",
        params: { code: activityCode(id) },
        replace: true,
      });
    }
  },
});
const redeemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/🔑/$resultId",
  staticData: { chrome: "docked" },
});
// An invitation to 转入: its own page, open to anyone with the link.
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  staticData: { chrome: "docked", subpage: "邀请" },
});
// 社区小程序's 中转 (docs/mini-app-design.md §8): what its app asked to
// open, opened after a countdown; open to anyone, guests asked to sign in.
const magicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/magic",
  staticData: { chrome: "docked" },
});
const topicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/💬/$topicId/$postNumber",
  staticData: { chrome: "docked" },
});
// A post link without a floor means the first post.
const topicFirstPostRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/💬/$topicId",
  staticData: { chrome: "docked" },
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/💬/$topicId/$postNumber",
      params: { topicId: params.topicId, postNumber: "1" },
      replace: true,
    });
  },
});
const newRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/new",
  staticData: { chrome: "docked", command: "new" },
  // 用它发红包 (docs/judge-square-design.md §6): a 判定器 picked already.
  // 也发一个 / 再发一个同样的 (docs/play-again-design.md §2): a 玩法 and
  // 怎么领 chosen, or one's own sent 红包 to start from.
  validateSearch: (search: Record<string, unknown>): NewSearch => ({
    judge:
      typeof search.judge === "string" && search.judge
        ? search.judge
        : undefined,
    mode:
      typeof search.mode === "string" &&
      (presetModes as readonly string[]).includes(search.mode)
        ? (search.mode as NewSearch["mode"])
        : undefined,
    participation:
      search.participation === "password" || search.participation === "direct"
        ? search.participation
        : undefined,
    page:
      typeof search.page === "string"
        ? (normalizePageUrl(search.page) ?? undefined)
        : undefined,
    title: linkTitleOf(search.title),
    points:
      typeof search.points === "string" && /^[0-9a-f-]{36}$/.test(search.points)
        ? search.points
        : undefined,
    fill:
      typeof search.fill === "string" && /^f-[a-z0-9]{1,8}$/.test(search.fill)
        ? search.fill
        : undefined,
    from:
      typeof search.from === "string" && search.from ? search.from : undefined,
  }),
  // The 口令 and notes a link brings leave the address before anything is
  // shown or sent (lib/link-fill.ts).
  beforeLoad: ({ location, search }) => {
    const fill = fillInHref(location.href);
    if (!fill) return;
    const { from, judge, mode } = search;
    const id =
      mode && !from && !judge && Object.keys(fill).length > 0
        ? keepLinkFill(fill)
        : undefined;
    throw redirect({
      to: "/new",
      search: { ...search, fill: id },
      hash: "",
      replace: true,
    });
  },
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  staticData: { chrome: "docked", command: "history" },
});
// 我的打赏 (docs/tip-design.md §7): one's 打赏卡 and the tips on them.
const tipsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tips",
  staticData: { chrome: "docked", command: "tips" },
});
const notificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notifications",
  staticData: { chrome: "docked", command: "notifications" },
});
const pointsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/points",
  staticData: { chrome: "docked", command: "points" },
});
// A 打赏卡's own page, and a tip's, where Credit 站 sends its payer back.
const tipCardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/☕/$code",
  staticData: { chrome: "docked" },
});
const tipReceiptRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/☕/$code/🧾/$tipId",
  staticData: { chrome: "docked", subpage: "打赏详情" },
});
const balanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/balance",
  staticData: { chrome: "docked", command: "balance" },
});
const squareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/square",
  staticData: { chrome: "docked", command: "square" },
});
const rankRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rank",
  staticData: { chrome: "docked", command: "rank" },
});
const meRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/me",
  staticData: { chrome: "docked", command: "me" },
});
const merchantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/merchant",
  staticData: { chrome: "docked", command: "merchant" },
});
const paymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/payments",
  staticData: { chrome: "docked", command: "payments" },
});
const roadmapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/roadmap",
  staticData: { chrome: "docked", command: "roadmap" },
});
const judgesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/judges",
  staticData: { chrome: "docked", command: "judges" },
});
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  staticData: { chrome: "docked", command: "admin" },
});
// Pages below a command page: English paths (03 §7), same gate as the command.
const subRoute = <Path extends string>(
  path: Path,
  command: CommandId,
  title: string,
) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    staticData: { chrome: "docked", command, subpage: title },
  });
const merchantDetailRoute = subRoute(
  "/merchant/$merchantId",
  "merchant",
  "商户详情",
);
const balanceTopupRoute = subRoute("/balance/$topupId", "balance", "转入详情");
// A word where a 转入's id goes: the fixed path is matched first.
const balanceKeysRoute = subRoute("/balance/keys", "balance", "开放接口密钥");
const balanceWithdrawalRoute = subRoute(
  "/balance/out/$withdrawalId",
  "balance",
  "转出详情",
);
// A 转账 to 对方的收银台 (balance-design §16): Credit 站 brings the payer back.
const balanceCheckoutRoute = subRoute(
  "/balance/pay/$checkoutId",
  "balance",
  "付款详情",
);
const judgeRoute = subRoute("/judges/$judgeId", "judges", "判定器");
// One's own, to change (the user, 2026-11-22: apart from its 判定器页).
const judgeEditRoute = subRoute(
  "/judges/$judgeId/edit",
  "judges",
  "编辑判定器",
);
// 三方积分 (docs/third-party-points-design.md): one's systems and their
// 配置页; a system's 详情页 is anyone's (a 红包's tag leads there).
const pointsNewRoute = subRoute("/points/new", "points", "添加积分");
const pointsEditRoute = subRoute("/points/$id/edit", "points", "设置积分");
const pointsRecordsRoute = subRoute(
  "/points/$id/records",
  "points",
  "发放记录",
);
const pointsDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/points/$id",
  staticData: { chrome: "docked", subpage: "三方积分" },
});
const tipNewRoute = subRoute("/tips/new", "tips", "新建打赏卡");
const tipEditRoute = subRoute("/tips/$code", "tips", "编辑打赏卡");
// 写一个判定器 (judge-square §15.4); ?from=<编号> is 复制一份来改.
const judgeNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/judges/new",
  staticData: { chrome: "docked", command: "judges", subpage: "写一个判定器" },
  validateSearch: (search: Record<string, unknown>): { from?: string } => ({
    from:
      typeof search.from === "string" && search.from ? search.from : undefined,
  }),
});
const paymentDetailRoute = subRoute(
  "/payments/$paymentId",
  "payments",
  "付款详情",
);
// 网站管理's pages. Filters live in the address, so the overview can link
// straight to a filtered list (and a list can be shared or reloaded).
export type AdminSearch = {
  q?: string;
  /**
   * /admin/payments: one payment state, or `open` for all not over (概览's
   * 还没发完). /admin/activities reads it as `status`, its own name for it.
   */
  state?: string;
  /**
   * The status filter of /admin/activities, /admin/users, /admin/points and
   * /admin/roadmap; on /admin/balance, which of its lists is shown.
   */
  status?: string;
  /** Only the rows with something to look at: which kind, as each page has. */
  anomaly?: string;
  /** /admin/payments: real or simulated payments only. */
  mode?: string;
  /** A user's id (红包作者, 收款人) or a 红包's id, from another page. */
  author?: string;
  activity?: string;
  recipient?: string;
  /** The order, where a list has more than one. */
  sort?: string;
  /** /admin/users: 等级 ("lv2,lv3,unknown"), 🐟额 and login. */
  level?: string;
  fish?: string;
  login?: string;
  /** The row chosen in a list (its full id): its detail is open. */
  id?: string;
  /** Payments of one merchant, by its id. */
  merchant?: string;
  /** /admin/activities: 玩法, and what it pays from. */
  play?: string;
  funding?: string;
  /** A list's days, "2026-12-01": from and to, both included. */
  from?: string;
  to?: string;
  /** /admin/audit: what kind of change; /admin/payments: paid for what. */
  type?: string;
  /**
   * Which part of a page is shown: 网站设置's groups, 判定器's parts, 付款's
   * 商户, the tab of a 用户's detail.
   */
  part?: string;
  /** 三方积分's 发放记录: its tab. */
  tab?: string;
  /** Its filter; on 付款's 商户, `all` for those not stopped too. */
  filter?: string;
  /** The 红包 opened in it; /admin/points goes to that 红包's 发放记录. */
  hongbao?: string;
};
const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;
const adminRoute2 = <Path extends string>(path: Path, title: string) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    staticData: { chrome: "docked", command: "admin", subpage: title },
    validateSearch: (search: Record<string, unknown>): AdminSearch => ({
      q: text(search.q),
      state: text(search.state),
      status: text(search.status),
      anomaly: text(search.anomaly),
      mode: text(search.mode),
      author: text(search.author),
      activity: text(search.activity),
      recipient: text(search.recipient),
      sort: text(search.sort),
      level: text(search.level),
      fish: text(search.fish),
      login: text(search.login),
      id: text(search.id),
      merchant: text(search.merchant),
      play: text(search.play),
      funding: text(search.funding),
      from: text(search.from),
      to: text(search.to),
      type: text(search.type),
      part: text(search.part),
      tab: text(search.tab),
      filter: text(search.filter),
      hongbao: text(search.hongbao),
    }),
  });
const adminActivitiesRoute = adminRoute2("/admin/activities", "红包");
const adminUsersRoute = adminRoute2("/admin/users", "用户");
const adminPaymentsRoute = adminRoute2("/admin/payments", "付款");
const adminBalanceRoute = adminRoute2("/admin/balance", "🐟额");
const adminJudgeRoute = adminRoute2("/admin/judge", "判定器");
const adminRoadmapRoute = adminRoute2("/admin/roadmap", "施工");
const adminSettingsRoute = adminRoute2("/admin/settings", "网站设置");
const adminAuditRoute = adminRoute2("/admin/audit", "操作记录");
const adminPointsRoute = adminRoute2("/admin/points", "三方积分");
// One 三方积分's pages behind its detail (07 §10): each has its way back.
const adminPointsConfigRoute = adminRoute2(
  "/admin/points/$id/config",
  "三方积分配置",
);
const adminPointsRecordsRoute = adminRoute2(
  "/admin/points/$id/records",
  "发放记录",
);
const adminPointsChangesRoute = adminRoute2(
  "/admin/points/$id/changes",
  "文案改动",
);
const adminPointsTestsRoute = adminRoute2(
  "/admin/points/$id/tests",
  "接口测试记录",
);
const adminPointsEventsRoute = adminRoute2(
  "/admin/points/$id/events",
  "三方积分操作记录",
);
const helpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help",
  staticData: { chrome: "docked", command: "help" },
});
// 🐟额开放接口 (balance-design §16): the help page's own subpage.
const helpApiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/api",
  staticData: { chrome: "docked", command: "help", subpage: "🐟额开放接口" },
});
// 代码判定红包's 开发文档 (07 §12): the help page's own subpage too.
const helpCodeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/code",
  staticData: { chrome: "docked", command: "help", subpage: "代码判定红包" },
});
// 做一个玩法 (docs/kit-guide-design.md §8): where the docs for makers start.
const helpStartRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/start",
  staticData: { chrome: "docked", command: "help", subpage: "做一个玩法" },
});
// 附带网页's 接入说明 (docs/attached-page-design.md §3.1): a subpage too.
const helpPageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/page",
  staticData: { chrome: "docked", command: "help", subpage: "附带网页" },
});
// 三方积分's 接入说明 for an issuer (third-party-points §3–§5): a subpage too.
const helpPointsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/points",
  staticData: { chrome: "docked", command: "help", subpage: "三方积分" },
});
// 个人令牌's 接口说明 (docs/personal-token-design.md §3): a subpage too.
const helpTokenRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/token",
  staticData: { chrome: "docked", command: "help", subpage: "个人令牌" },
});
// 帮助中心's 领红包 (docs/help-center-design.md §4.1).
const helpClaimRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/claim",
  staticData: { chrome: "docked", command: "help", subpage: "领红包" },
});
// 帮助中心's 发红包 (docs/help-center-design.md §4.2).
const helpSendRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/send",
  staticData: { chrome: "docked", command: "help", subpage: "发红包" },
});
// 帮助中心's 收打赏 and 🐟额和 PLUS (docs/help-center-design.md §4.3, §4.4).
const helpTipsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/tips",
  staticData: { chrome: "docked", command: "help", subpage: "收打赏" },
});
const helpFishRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help/fish",
  staticData: { chrome: "docked", command: "help", subpage: "🐟额和 PLUS" },
});
// Production's connection check: kept, with no entry (06 §5).
const statusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/status",
  staticData: { chrome: "docked", subpage: "运行状态" },
});
const notFoundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "$",
  staticData: { chrome: "docked" },
});

const routeTree = rootRoute.addChildren([
  startRoute,
  activityRoute,
  editRoute,
  statsRoute,
  paymentsOfRoute,
  drawDataRoute,
  redeemRoute,
  inviteRoute,
  magicRoute,
  topicRoute,
  topicFirstPostRoute,
  newRoute,
  historyRoute,
  squareRoute,
  rankRoute,
  meRoute,
  merchantRoute,
  merchantDetailRoute,
  paymentsRoute,
  paymentDetailRoute,
  judgesRoute,
  judgeNewRoute,
  judgeRoute,
  judgeEditRoute,
  roadmapRoute,
  balanceRoute,
  balanceTopupRoute,
  balanceKeysRoute,
  balanceWithdrawalRoute,
  balanceCheckoutRoute,
  tipsRoute,
  notificationsRoute,
  pointsRoute,
  pointsNewRoute,
  pointsEditRoute,
  pointsRecordsRoute,
  pointsDetailRoute,
  tipNewRoute,
  tipEditRoute,
  tipCardRoute,
  tipReceiptRoute,
  adminRoute,
  adminActivitiesRoute,
  adminUsersRoute,
  adminPaymentsRoute,
  adminBalanceRoute,
  adminJudgeRoute,
  adminRoadmapRoute,
  adminSettingsRoute,
  adminAuditRoute,
  adminPointsRoute,
  adminPointsConfigRoute,
  adminPointsRecordsRoute,
  adminPointsChangesRoute,
  adminPointsTestsRoute,
  adminPointsEventsRoute,
  helpRoute,
  helpApiRoute,
  helpStartRoute,
  helpCodeRoute,
  helpPageRoute,
  helpPointsRoute,
  helpTokenRoute,
  helpClaimRoute,
  helpSendRoute,
  helpTipsRoute,
  helpFishRoute,
  statusRoute,
  notFoundRoute,
]);

// A link copied from a forum post has :name: for each emoji (/:red_envelope:/
// :chart_decreasing:…): the emoji go back into the address before the
// router reads it.
restoreForumEmojiAddress();

export const router = createRouter({
  routeTree,
  defaultPreload: false,
  scrollRestoration: false,
  parseSearch,
  stringifySearch,
});

// Each entry's page, for a subpage's 返回 (lib/history-trail.ts).
router.subscribe("onResolved", ({ toLocation }) =>
  noteEntry(toLocation.state.__TSR_index, toLocation.pathname),
);
