import { useLocation, useMatches } from "@tanstack/react-router";
import { useAtomValue, useSetAtom } from "jotai";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useActivityFacts } from "../../lib/activity-facts";
import { activityIdFromCode, senderPageTitle } from "../../lib/activity-route";
import { documentTitle } from "../../lib/brand";
import { type CommandId, commandById } from "../../lib/commands";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import { topicAddress } from "../../lib/results";
import { pageTitleAtom, viewEdgeAtom } from "../../lib/store";
import type { AdminSearch } from "../../router";
import { ClaimHelpView } from "../help/claim-help";
import { FishHelpView } from "../help/fish-help";
import { SendHelpView } from "../help/send-help";
import { TipsHelpView } from "../help/tips-help";
import { isFlownTo, liftedCard, stageMoved } from "../hongbao/card-flight";
import { isSentTo, sentMoved } from "../hongbao/send-off";
import { AdminActivities } from "../views/admin/admin-activities";
import { AdminAudit } from "../views/admin/admin-audit";
import { AdminBalance } from "../views/admin/admin-balance";
import { AdminArea } from "../views/admin/admin-frame";
import { AdminJudge } from "../views/admin/admin-judge";
import { AdminOverview } from "../views/admin/admin-overview";
import { AdminPayments } from "../views/admin/admin-payments";
import { AdminPoints } from "../views/admin/admin-points";
import {
  AdminPointsChanges,
  AdminPointsConfig,
  AdminPointsEvents,
  AdminPointsTests,
} from "../views/admin/admin-points-pages";
import { AdminPointsRecordsView } from "../views/admin/admin-points-records";
import { AdminRoadmap } from "../views/admin/admin-roadmap";
import { AdminSettings } from "../views/admin/admin-settings";
import { AdminUsers } from "../views/admin/admin-users";
import { BalanceCheckoutView } from "../views/balance-checkout-view";
import { BalanceKeysView } from "../views/balance-keys-view";
import { BalanceTopupView } from "../views/balance-topup-view";
import { BalanceView } from "../views/balance-view";
import { BalanceWithdrawalView } from "../views/balance-withdrawal-view";
import { DrawDataView } from "../views/draw-data-view";
import { HelpApiView } from "../views/help-api-view";
import { HelpCodeView } from "../views/help-code-view";
import { HelpPageView } from "../views/help-page-view";
import { HelpPointsView } from "../views/help-points-view";
import { HelpStartView } from "../views/help-start-view";
import { HelpTokenView } from "../views/help-token-view";
import { HelpView } from "../views/help-view";
import { HistoryView } from "../views/history-view";
import { HongbaoView } from "../views/hongbao-view";
import { InviteView } from "../views/invite-view";
import { JudgeNewView } from "../views/judge-new-view";
import { JudgeEditView, JudgeView } from "../views/judge-view";
import { JudgesView } from "../views/judges-view";
import { MagicView } from "../views/magic-view";
import { MeView } from "../views/me-view";
import { MerchantView } from "../views/merchant-view";
import { CommandPageView, MessageView } from "../views/message-view";
import { NewView } from "../views/new-view";
import { NotificationsView } from "../views/notifications-view";
import { PaymentView } from "../views/payment-view";
import { PaymentsView } from "../views/payments-view";
import { PointsDetailView } from "../views/points-detail-view";
import { PointsEditView } from "../views/points-edit-view";
import { PointsRecordsView } from "../views/points-records";
import { PointsView } from "../views/points-view";
import { RankView } from "../views/rank-view";
import { ResultsView } from "../views/results-view";
import { RoadmapView } from "../views/roadmap-view";
import { SenderView } from "../views/sender-view";
import { SquareView } from "../views/square-view";
import { StartView } from "../views/start-view";
import { StatusView } from "../views/status-view";
import { TipEditView } from "../views/tip-edit-view";
import { TipCardPageView, TipReceiptView } from "../views/tip-page-view";
import { TipsView } from "../views/tips-view";
import { HeldFrame } from "./held-frame";
import { WindowClip } from "./window-clip";

type Leaf = ReturnType<typeof useLeaf>;

/** The command pages (帮助 has its own view; 登录 is not a page). */
const commandPages: Record<
  Exclude<CommandId, "help" | "login" | "admin">,
  ReactNode
> = {
  new: <NewView />,
  square: <SquareView />,
  rank: <RankView />,
  history: <HistoryView />,
  balance: <BalanceView />,
  tips: <TipsView />,
  notifications: <NotificationsView />,
  points: <PointsView />,
  me: <MeView />,
  merchant: <MerchantView />,
  payments: <PaymentsView />,
  judges: <JudgesView />,
  roadmap: <RoadmapView />,
};

/**
 * 网站管理's pages, under one frame that stays (AdminArea). Their filters
 * come in as props from the match, like route params: a page that is leaving
 * keeps the search it was shown with instead of reading a route that is no
 * longer there.
 */
const adminPages: Record<string, (search: AdminSearch) => ReactNode> = {
  "/admin": () => <AdminOverview />,
  "/admin/activities": (search) => <AdminActivities search={search} />,
  "/admin/users": (search) => <AdminUsers search={search} />,
  "/admin/payments": (search) => <AdminPayments search={search} />,
  "/admin/balance": (search) => <AdminBalance search={search} />,
  "/admin/judge": (search) => <AdminJudge search={search} />,
  "/admin/roadmap": (search) => <AdminRoadmap search={search} />,
  "/admin/settings": () => <AdminSettings />,
  "/admin/audit": (search) => <AdminAudit search={search} />,
  "/admin/points": (search) => <AdminPoints search={search} />,
};

type PageMatch = ReturnType<typeof useMatches>[number];

/** What a match shows: its route and params (the id), and its search. */
const pageOf = (match: PageMatch | undefined) =>
  match && `${match.id} ${JSON.stringify(match.search)}`;

/**
 * The last route's match, the same object while it shows the same page: the
 * router makes a new one at every change of address, a dialog opening over
 * the page too, and the whole page rendered again under it.
 */
function useLeaf() {
  const kept = useRef<PageMatch | undefined>(undefined);
  return useMatches({
    select: (matches) => {
      const leaf = matches[matches.length - 1];
      if (pageOf(leaf) !== pageOf(kept.current)) kept.current = leaf;
      return kept.current;
    },
  });
}

function renderView(leaf: NonNullable<Leaf>): ReactNode {
  const params = leaf.params as Record<string, string>;
  switch (leaf.routeId) {
    case "/":
      return <StartView />;
    case "/🧧/$code": {
      const id = activityIdFromCode(params.code ?? "");
      return id ? (
        <HongbaoView id={id} />
      ) : (
        <MessageView title="红包地址不对" text="请检查链接是否完整。" />
      );
    }
    case "/🧧/$code/📝":
    case "/🧧/$code/📊":
    case "/🧧/$code/🧾": {
      const id = activityIdFromCode(params.code ?? "");
      const page = leaf.staticData.senderPage;
      return id && page ? (
        <SenderView id={id} page={page} />
      ) : (
        <MessageView title="红包地址不对" text="请检查链接是否完整。" />
      );
    }
    case "/🧧/$code/🎲": {
      const id = activityIdFromCode(params.code ?? "");
      return id ? (
        <DrawDataView id={id} />
      ) : (
        <MessageView title="红包地址不对" text="请检查链接是否完整。" />
      );
    }
    case "/☕/$code":
      return <TipCardPageView code={params.code ?? ""} />;
    case "/☕/$code/🧾/$tipId":
      return (
        <TipReceiptView code={params.code ?? ""} id={params.tipId ?? ""} />
      );
    case "/points/new":
      return <CommandPageView id="points" page={<PointsEditView />} />;
    case "/points/$id/edit":
      return (
        <CommandPageView
          id="points"
          page={<PointsEditView id={params.id ?? ""} />}
        />
      );
    case "/admin/points/$id/config":
      return (
        <CommandPageView
          id="admin"
          page={<AdminPointsConfig id={params.id ?? ""} />}
        />
      );
    case "/admin/points/$id/records":
      return (
        <CommandPageView
          id="admin"
          page={<AdminPointsRecordsView id={params.id ?? ""} />}
        />
      );
    case "/admin/points/$id/changes":
      return (
        <CommandPageView
          id="admin"
          page={<AdminPointsChanges id={params.id ?? ""} />}
        />
      );
    case "/admin/points/$id/tests":
      return (
        <CommandPageView
          id="admin"
          page={<AdminPointsTests id={params.id ?? ""} />}
        />
      );
    case "/admin/points/$id/events":
      return (
        <CommandPageView
          id="admin"
          page={<AdminPointsEvents id={params.id ?? ""} />}
        />
      );
    case "/points/$id/records":
      return (
        <CommandPageView
          id="points"
          page={<PointsRecordsView id={params.id ?? ""} />}
        />
      );
    case "/points/$id":
      return <PointsDetailView id={params.id ?? ""} />;
    case "/tips/new":
      return <CommandPageView id="tips" page={<TipEditView />} />;
    case "/tips/$code":
      return (
        <CommandPageView
          id="tips"
          page={<TipEditView code={params.code ?? ""} />}
        />
      );
    case "/invite/$token":
      return <InviteView token={params.token ?? ""} />;
    case "/magic":
      return <MagicView />;
    case "/🔑/$resultId":
      return <ResultsView kind="redeem" resultId={params.resultId ?? ""} />;
    case "/💬/$topicId/$postNumber": {
      const topic = topicAddress(params.topicId ?? "", params.postNumber ?? "");
      return topic ? (
        <ResultsView kind="topic" {...topic} />
      ) : (
        <MessageView title="未找到页面" text="地址不存在或已经停用。" />
      );
    }
    case "/merchant/$merchantId":
      return (
        <CommandPageView
          id="merchant"
          page={<MerchantView merchantId={params.merchantId ?? ""} />}
        />
      );
    case "/balance/$topupId":
      return (
        <CommandPageView
          id="balance"
          page={<BalanceTopupView id={params.topupId ?? ""} />}
        />
      );
    case "/balance/keys":
      return <CommandPageView id="balance" page={<BalanceKeysView />} />;
    case "/balance/out/$withdrawalId":
      return (
        <CommandPageView
          id="balance"
          page={<BalanceWithdrawalView id={params.withdrawalId ?? ""} />}
        />
      );
    case "/balance/pay/$checkoutId":
      return (
        <CommandPageView
          id="balance"
          page={<BalanceCheckoutView id={params.checkoutId ?? ""} />}
        />
      );
    case "/payments/$paymentId":
      return (
        <CommandPageView
          id="payments"
          page={<PaymentView id={params.paymentId ?? ""} />}
        />
      );
    case "/judges/new":
      return <JudgeNewView />;
    case "/judges/$judgeId":
      return (
        <CommandPageView
          id="judges"
          page={<JudgeView id={params.judgeId ?? ""} />}
        />
      );
    case "/judges/$judgeId/edit":
      return (
        <CommandPageView
          id="judges"
          page={<JudgeEditView id={params.judgeId ?? ""} />}
        />
      );
    case "/status":
      return <StatusView />;
    case "/help/api":
      return <HelpApiView />;
    case "/help/start":
      return <HelpStartView />;
    case "/help/code":
      return <HelpCodeView />;
    case "/help/page":
      return <HelpPageView />;
    case "/help/points":
      return <HelpPointsView />;
    case "/help/token":
      return <HelpTokenView />;
    case "/help/claim":
      return <ClaimHelpView />;
    case "/help/send":
      return <SendHelpView />;
    case "/help/tips":
      return <TipsHelpView />;
    case "/help/fish":
      return <FishHelpView />;
    default: {
      const command = leaf.staticData.command;
      const adminPage = adminPages[leaf.routeId];
      if (command === "admin" && adminPage)
        return (
          <CommandPageView
            id="admin"
            page={
              <AdminArea routeId={leaf.routeId}>
                {adminPage(leaf.search as AdminSearch)}
              </AdminArea>
            }
          />
        );
      if (command === "help") return <HelpView />;
      if (command && command !== "login" && command !== "admin")
        return <CommandPageView id={command} page={commandPages[command]} />;
      return <MessageView title="未找到页面" text="地址不存在或已经停用。" />;
    }
  }
}

/** The 红包 a route names, if any. */
function leafActivityId(leaf: Leaf) {
  const code = (leaf?.params as { code?: string } | undefined)?.code;
  return code ? activityIdFromCode(code) : null;
}

function titleFor(
  leaf: NonNullable<Leaf>,
  activityTitle: string | null,
  code: boolean,
) {
  const senderPage = leaf.staticData.senderPage;
  if (senderPage) {
    const page = senderPageTitle(senderPage, code);
    return documentTitle(activityTitle ? `${page} · ${activityTitle}` : page);
  }
  if (leaf.routeId === "/🧧/$code")
    return documentTitle(activityTitle ?? "红包");
  const { command, subpage } = leaf.staticData;
  // 网站管理's tabs say whose list it is (its 付款 is not your 付款记录).
  if (subpage)
    return documentTitle(
      command === "admin"
        ? `${commandById(command).title} · ${subpage}`
        : subpage,
    );
  if (command) return documentTitle(commandById(command).title);
  return documentTitle();
}

/** Scroll positions by history entry (this visit only). */
const scrolledTo = new Map<string, number>();
const scrollKeys = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

function ViewFrame({
  first,
  flown,
  start,
  bleed,
  lacquer,
  persistent,
  children,
}: {
  /** The first page of the visit: it does not come in, it is there. */
  first: boolean;
  /**
   * Its card is growing into it (card-flight.ts), or its cover comes down
   * (send-off.ts): it is there at once.
   */
  flown: boolean;
  start: boolean;
  bleed: boolean;
  /** What bleeds is a 代码判定红包's black lacquer. */
  lacquer: boolean;
  /**
   * One frame for several routes (网站管理's tabs): it follows each entry
   * it shows, keeping each one's scroll position.
   */
  persistent: boolean;
  children: ReactNode;
}) {
  const present = useIsPresent();
  const reduced = useReducedMotionPref();
  const scroller = useRef<HTMLDivElement>(null);
  const setEdge = useSetAtom(viewEdgeAtom);
  // Each history entry keeps where its page was scrolled: Back to a list
  // lands where it was left. Not the 红包 page (bleed), which places its
  // cover by the scroll position itself, nor the start page.
  const locationKey = useLocation({
    select: (location) =>
      (location.state as { __TSR_key?: string }).__TSR_key ?? "",
  });
  const pathname = useLocation({ select: (location) => location.pathname });
  const entry = useRef({ key: locationKey, pathname });
  // A filter written into the address replaces the entry with a new key on
  // the same path: the page follows it and takes its position along. Any
  // other change is a navigation (the location moves before the next page
  // is committed), and this page keeps the entry it was shown in.
  if (
    present &&
    entry.current.key !== locationKey &&
    (entry.current.pathname === pathname || persistent)
  ) {
    if (entry.current.pathname === pathname) {
      const saved = scrolledTo.get(entry.current.key);
      if (saved !== undefined) scrolledTo.set(locationKey, saved);
    }
    entry.current = { key: locationKey, pathname };
  }
  // A frame that stays places each new path's entry where it was left.
  const placeFor = persistent ? entry.current.pathname : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: placeFor starts it over
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !entry.current.key || bleed || start) return;
    const saved = scrolledTo.get(entry.current.key) ?? 0;
    // The page may still be arriving (its data loading): until the saved
    // position fits, keep it and try again as the content changes. The
    // reader scrolling, or a few seconds, ends the wait.
    let waiting = saved > 0;
    const apply = () => {
      element.scrollTop = saved;
      if (element.scrollTop >= saved - 1) stop();
    };
    const observer = new MutationObserver(() => {
      if (waiting) apply();
    });
    const timer = window.setTimeout(() => stop(), 4000);
    function stop() {
      waiting = false;
      observer.disconnect();
      window.clearTimeout(timer);
    }
    // Scrolling by hand, not a press inside the page (重试 on a page that
    // failed to load must not lose the place): the scrollbar, scroll keys.
    const reader = (event: Event) => {
      if (event.type === "pointerdown" && event.target !== element) return;
      if (
        event instanceof KeyboardEvent &&
        (!scrollKeys.has(event.key) ||
          (event.target instanceof Element &&
            event.target.closest("input, textarea, select, button, a")))
      )
        return;
      stop();
    };
    const readerEvents = ["wheel", "touchmove", "keydown", "pointerdown"];
    if (waiting) {
      observer.observe(element, { childList: true, subtree: true });
      apply();
    } else {
      // A frame that stays has the last tab's position: the new one starts
      // at the top.
      if (persistent) element.scrollTop = 0;
      stop();
    }
    for (const name of readerEvents)
      element.addEventListener(name, reader, { passive: true });
    // Not while waiting: a clamped position is not where the reader was.
    const remember = () => {
      if (!waiting) scrolledTo.set(entry.current.key, element.scrollTop);
    };
    element.addEventListener("scroll", remember, { passive: true });
    return () => {
      stop();
      for (const name of readerEvents)
        element.removeEventListener(name, reader);
      element.removeEventListener("scroll", remember);
    };
  }, [bleed, start, persistent, placeFor]);
  // The page on screen tells the 顶栏 what is beneath it; a leaving page
  // stops writing as soon as it starts to fade.
  useLayoutEffect(() => {
    if (!present) return;
    const element = scroller.current;
    const update = () => {
      // A 红包 page with its cover pinned under the bar is never "scrolled":
      // the bar sits on red either way, without a line across it.
      const scrolled =
        (element?.scrollTop ?? 0) > 0 &&
        !element?.querySelector(":scope > [data-cover-pinned]");
      setEdge((current) =>
        current.bleed === bleed &&
        current.lacquer === lacquer &&
        current.scrolled === scrolled
          ? current
          : { bleed, lacquer, scrolled },
      );
    };
    update();
    element?.addEventListener("scroll", update, { passive: true });
    return () => element?.removeEventListener("scroll", update);
  }, [bleed, lacquer, present, setEdge]);
  return (
    <HeldFrame>
      <motion.div
        ref={scroller}
        layoutScroll
        className={`view-scroll min-h-0 scroll-pt-(--bar-h) overflow-y-auto overscroll-y-contain pr-(--safe-right) pl-(--safe-left) ${
          bleed ? "" : "pt-(--bar-h)"
        }`}
        style={{ pointerEvents: present ? "auto" : "none" }}
        initial={
          first || flown
            ? false
            : start
              ? { opacity: 0 }
              : { opacity: 0, y: reduced ? 0 : 8 }
        }
        animate={{
          opacity: 1,
          y: 0,
          transition: {
            // Its parts come up and fade in by themselves (.arrive): the frame
            // only gets out of their way, or the two fades multiply and the
            // window stands empty for a moment.
            duration: reduced ? 0 : start ? durations.enter : durations.exit,
            delay: reduced ? 0 : 0.04,
            ease,
          },
        }}
        exit={{
          opacity: 0,
          transition: { duration: reduced ? 0 : durations.exit },
        }}
      >
        {children}
      </motion.div>
    </HeldFrame>
  );
}

/** Route views stacked in one cell so entering and leaving views overlap. */
export function ViewStage() {
  const leaf = useLeaf();
  const pageTitle = useAtomValue(pageTitleAtom);
  // The 红包 the route names, as its page has read it.
  const activity = useActivityFacts(leafActivityId(leaf));
  const activityTitle = activity?.title ?? null;
  const code = activity?.code !== undefined;
  useEffect(() => {
    if (leaf)
      document.title = pageTitle
        ? documentTitle(pageTitle.title)
        : titleFor(leaf, activityTitle, code);
  }, [leaf, pageTitle, activityTitle, code]);
  // The page the site opened on is there when the loader leaves.
  const first = useRef(true);
  const shown = leaf !== undefined && leaf !== null;
  useEffect(() => {
    if (shown) first.current = false;
  }, [shown]);
  // 点开 and back (card-flight.ts): the new page is there and scrolled to
  // its place (a child's layout effects run first), the old one still is.
  const activityId =
    leaf?.routeId === "/🧧/$code" ? leafActivityId(leaf) : null;
  const square = leaf?.routeId === "/square";
  const stood = useRef(activityId);
  useLayoutEffect(() => {
    const from = stood.current;
    stood.current = activityId;
    stageMoved(from, { activity: activityId, square });
    sentMoved(activityId);
  }, [activityId, square]);
  const flown =
    activityId !== null && (isFlownTo(activityId) || isSentTo(activityId));
  // The page renders again for its own reasons, not the stage's.
  const view = useMemo(() => leaf && renderView(leaf), [leaf]);
  if (!leaf) return null;
  const start = leaf.routeId === "/";
  const admin = leaf.staticData.command === "admin";
  return (
    <WindowClip>
      <main
        id="view"
        tabIndex={-1}
        className="absolute inset-0 isolate grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] outline-none [grid-template-areas:'stack']"
      >
        {/* No initial={false} here: Motion hands it down to all of the first
            page's parts, for good, so what came later on it (a claim's 礼花
            and ring) was mounted already over. The first frame holds still
            by itself instead (first). */}
        <AnimatePresence>
          {/* The 红包 page draws from the window's top edge, under the 顶栏,
              once it has its 红包 to draw. */}
          {/* 网站管理 keeps one frame for its tabs (AdminArea). */}
          <ViewFrame
            key={admin ? "admin" : leaf.id}
            first={first.current}
            flown={flown}
            start={start}
            bleed={activityId !== null && (activity !== null || flown)}
            // Not read yet: as the card it was opened from says.
            lacquer={
              activityId !== null &&
              (activity?.code != null ||
                liftedCard(activityId)?.activity.mode === "code")
            }
            persistent={admin}
          >
            {view}
          </ViewFrame>
        </AnimatePresence>
      </main>
    </WindowClip>
  );
}
