import {
  JUDGE_NOTICES_MAX,
  type JudgeAnnouncement,
  type JudgeNoticesView,
  type JudgeView,
  type MyJudgmentList,
  PAGE_IDENTITY_NONCE,
  PAGE_SHARE_TEXT_MAX,
  type PublicActivity,
  reminderKeysSchema,
} from "@hb/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  activityKeys,
  type PublicActivityDetail,
  readResponse,
} from "../../lib/activities";
import { activityPath, useCurrentActivityId } from "../../lib/activity-route";
import {
  attemptCooldownSnapshot,
  useCooldownActive,
} from "../../lib/attempt-cooldown";
import { useCachedQueryData } from "../../lib/cached-query";
import { liveJudgedAtom } from "../../lib/live-state";
import {
  noticeKeys,
  readReminders,
  useRemindForPage,
  useReserveForPage,
} from "../../lib/notices";
import { openOverlay } from "../../lib/overlay";
import { PageQuiet, sentSince } from "../../lib/page-asks";
import { pageStanding } from "../../lib/page-standing";
import {
  notFilled,
  notIdentified,
  notJudged,
  notReminded,
  notReserved,
  notShared,
  type PageSubmitReason,
  type PageSubmitResult,
  pageAllowed,
  pageAllowsAtom,
} from "../../lib/page-submit";
import {
  type ParticipationCache,
  participationKey,
} from "../../lib/participation-cache";
import { useSessionUser } from "../../lib/session";
import { currentTheme } from "../../lib/theme";
import { sdkUnitOf } from "../../lib/units";
import { useJudgeBoard } from "../hongbao/judge-board";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { mineOf } from "./page-mine";
import { peopleOf } from "./page-people";

// 附带网页 SDK (docs/judge-page-design.md §3, §11.8): what /sdk/v1.js in
// the page beside a 红包 asks, answered over postMessage. Only that frame
// is heard, and only from the address it was given; what is sent goes to
// that address only. Pushes start once the page has said hello.

/** What the SDK says of a 红包 (hongbao). */
function hongbaoOf(activity: PublicActivity, judged: number | null) {
  const quantity = activity.quantity;
  const money = sdkUnitOf(activity);
  // Of its params, the tables and lists shown in part so far (reveal, docs/
  // judge-wake-design.md §7.1); none, and the 红包 is told as ever.
  const partial = (activity.judge?.params ?? [])
    .filter((item) => item.partial)
    .map(({ param }) => param.key);
  return {
    id: activity.id,
    title: activity.title,
    url: `${window.location.origin}${activityPath(activity.id)}`,
    code: activity.participationMode === "code",
    // 参加 comes first (hb.join(), docs/judge-hooks-design.md §2).
    joins: activity.judge?.joins === true,
    status: activity.status === "archived" ? "ended" : activity.status,
    endedByCode: activity.judge?.endedByCode === true,
    unit: money.unit,
    // 三方积分 (docs/third-party-points-design.md §10): its 最小单位 and
    // system; amounts in its decimals.
    step: money.step,
    points: money.points,
    shares:
      quantity.mode === "exact"
        ? {
            total: quantity.total,
            claimed: quantity.claimed,
            remaining: quantity.remaining,
          }
        : null,
    pool: activity.reward?.totalAmount
      ? money.amount(activity.reward.totalAmount)
      : null,
    // What 加注 put in of it (raise-design §10); a 模糊 one's is not said.
    raised:
      activity.raise && activity.raise.amount === undefined
        ? null
        : money.amount(activity.raise?.amount ?? "0"),
    // Protocol 5: 奖池还剩 (multi-prize §4.4).
    unclaimed: quantity.mode === "pool" ? money.amount(quantity.left) : null,
    deadlineAt: activity.draw?.deadlineAt ?? activity.deadlineAt,
    judged,
    // Who sent it, as the 红包 page shows them (2026-11-13: a game shows
    // whose rules these are).
    sender: {
      name: activity.author.displayName,
      avatar: activity.author.avatarUrl,
    },
    // Its params everyone sees now, 结束后公开 ones once over; never a 密钥
    // (docs/judge-address-design.md §5).
    params: Object.fromEntries(
      (activity.judge?.params ?? []).map(({ param, value }) => [
        param.key,
        value,
      ]),
    ),
    ...(partial.length > 0 ? { partialParams: partial } : {}),
  };
}

/**
 * hb.me() (§11.12): the viewer's own standing — whether they can take part
 * now and why not, until when their cooldown runs (the server's clock),
 * what they got and whether it was paid. Only their name, never an id.
 */
function meOf(
  activity: PublicActivity | undefined,
  user: {
    displayName: string;
    username: string;
    avatarUrl: string | null;
    trustLevel: number | null;
  } | null,
  participation: ParticipationCache | undefined,
  cooldownUntil: number | null,
  allowed: boolean,
  notices: number | null,
) {
  if (!user) return { signedIn: false as const };
  const standing = activity
    ? pageStanding(activity, user, participation)
    : null;
  const claim = participation?.claim;
  const money = sdkUnitOf(activity ?? {});
  const unit = money.unit;
  const status = claim?.payment?.status;
  return {
    signedIn: true as const,
    name: user.displayName,
    avatar: user.avatarUrl,
    // This page may ask who they are without 红包站 asking them first
    // (docs/judge-protocol-additions.md §2).
    allowed,
    open: standing === null,
    ...(standing ? { why: standing } : {}),
    cooldownUntil,
    claim: claim?.amount
      ? {
          amount: money.amount(claim.amount),
          unit,
          // 自领 is never paid; a 🐟额红包's is in the 🐟额 at once.
          payment: claim.self
            ? ("none" as const)
            : !claim.payment || status === "confirmed"
              ? ("paid" as const)
              : status === "failed"
                ? ("failed" as const)
                : ("paying" as const),
        }
      : null,
    registered: Boolean(participation?.registration),
    // Judged once, their 参加 (hb.join()) among that; 代码判定 only.
    joined: participation?.standing != null,
    // Protocol 5 (multi-prize §4.4): 待结算 once judged, and settled or not.
    pending:
      participation?.standing?.pending != null
        ? money.amount(participation.standing.pending)
        : null,
    settled: participation?.standing?.settled === true,
    // 判定器微通知 (docs/judge-wake-design.md §4): how many are set aside for
    // this 红包, never how many they have; null when nothing is to be told.
    notices,
    // When the 判定器 next runs for them alone (docs/judge-hooks-design.md
    // §5), soonest first.
    timers: participation?.standing?.timers ?? [],
  };
}

/** hb.myView() (multi-prize §3.4, §4.4): what only the viewer sees. */
const myViewOf = (participation: ParticipationCache | undefined) => {
  const view = participation?.standing?.view;
  return view
    ? { summary: view.summary ?? null, data: view.data ?? null }
    : null;
};

const viewOf = (view: JudgeView | undefined) =>
  view
    ? { summary: view.summary ?? null, data: view.data ?? null, at: view.at }
    : null;

const lineOf = (line: JudgeAnnouncement) => ({
  n: line.n,
  at: line.at,
  user: { name: line.user.displayName, avatar: line.user.avatarUrl },
  text: line.text,
});

/** The viewer's own submissions, as `hb.mine()` gives them (page-mine.ts). */
async function readMine(
  activityId: string,
  next: string | null,
  money: ReturnType<typeof sdkUnitOf>,
) {
  const list = await readResponse<MyJudgmentList>(
    await fetch(
      `/api/activities/${encodeURIComponent(activityId)}/judgments${next ? `?cursor=${encodeURIComponent(next)}` : ""}`,
      { cache: "no-store" },
    ),
  );
  return mineOf(list, money);
}

/** A read that failed, as the SDK throws it. */
const notRead = (error: unknown) => ({
  code: "error",
  message: error instanceof Error ? error.message : "没有读到",
});

type Ask =
  | { hb: 1; id: number; type: "hello" }
  | { hb: 1; id: number; type: "submit"; input: string }
  | { hb: 1; id: number; type: "join" }
  | { hb: 1; id: number; type: "fill"; text: string }
  | { hb: 1; id: number; type: "login" }
  | { hb: 1; id: number; type: "people" }
  | { hb: 1; id: number; type: "form" }
  | { hb: 1; id: number; type: "mine"; next: string | null }
  | { hb: 1; id: number; type: "identity"; nonce?: string }
  | { hb: 1; id: number; type: "share"; text?: string }
  | { hb: 1; id: number; type: "reserve"; count: number }
  | { hb: 1; id: number; type: "reminders" }
  | { hb: 1; id: number; type: "remind"; keys: string[]; on: boolean };

/** Not judged because the visitor closed what they were asked. */
const CLOSED = new Set<PageSubmitReason>(["denied", "notices", "human_check"]);

/** Absent, or a string no longer than `max`: worth reading. */
const optionalText = (value: unknown, max: number) =>
  value === undefined || (typeof value === "string" && value.length <= max);

function askOf(data: unknown): Ask | null {
  if (typeof data !== "object" || data === null) return null;
  const ask = data as Record<string, unknown>;
  if (ask.hb !== 1 || !Number.isSafeInteger(ask.id)) return null;
  if (
    ask.type === "hello" ||
    ask.type === "join" ||
    ask.type === "login" ||
    ask.type === "people" ||
    ask.type === "reminders" ||
    ask.type === "form"
  )
    return ask as Ask;
  // Longer than any answer could be: not worth reading.
  if (
    ask.type === "submit" &&
    typeof ask.input === "string" &&
    ask.input.length <= 4000
  )
    return ask as Ask;
  if (
    ask.type === "fill" &&
    typeof ask.text === "string" &&
    ask.text.length <= 4000
  )
    return ask as Ask;
  if (
    ask.type === "mine" &&
    (ask.next === null ||
      (typeof ask.next === "string" && ask.next.length < 200))
  )
    return ask as Ask;
  if (
    ask.type === "identity" &&
    (ask.nonce === undefined ||
      (typeof ask.nonce === "string" && PAGE_IDENTITY_NONCE.test(ask.nonce)))
  )
    return ask as Ask;
  if (ask.type === "share" && optionalText(ask.text, 1000)) return ask as Ask;
  if (
    ask.type === "reserve" &&
    Number.isInteger(ask.count) &&
    Number(ask.count) >= 1 &&
    Number(ask.count) <= JUDGE_NOTICES_MAX
  )
    return ask as Ask;
  if (
    ask.type === "remind" &&
    reminderKeysSchema.safeParse(ask.keys).success &&
    typeof ask.on === "boolean"
  )
    return ask as Ask;
  return null;
}

/**
 * `hb.share()`'s line as 分享 puts it first: one line of at most
 * PAGE_SHARE_TEXT_MAX characters; blank is none; null if it breaks that.
 */
function shareLineOf(text: string | undefined): string | undefined | null {
  if (text === undefined) return undefined;
  const line = text.trim();
  if (/[\r\n]/.test(line) || Array.from(line).length > PAGE_SHARE_TEXT_MAX)
    return null;
  return line || undefined;
}

/**
 * Answers the page in `frame` (at `url`, the 附带网页 of `activityId`):
 * hello with the 红包 as it is, then its changes pushed; a submission
 * (or 参加) while its 红包 page is the one shown, one at a time; text for the box
 * (any 红包); the viewer's own record; everyone judged; their standing
 * (hb.me()) and the server's clock, pushed as they move; the login card,
 * asked for; a token saying who they are, for the page's own server (any
 * 红包, allowed first); 微通知 set aside for its 判定器's times, and the
 * reminders it offers them, each turned on or off. True once the page has
 * said hello.
 */
export function usePageBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  url: string,
  activityId: string | null,
  /** 链接参数 the page was loaded with; another one loads it again. */
  param: string | null,
) {
  const origin = new URL(url).origin;
  const user = useSessionUser();
  const onPage = useCurrentActivityId() === activityId;
  // Read as the 红包 page has it, not as one of its readers: a reader's
  // options become the query's, and this one has no way to read it.
  const activity = useCachedQueryData<PublicActivityDetail>(
    activityId ? activityKeys.public(activityId, user?.id ?? null) : null,
  )?.activity;
  const board = useJudgeBoard({ id: activityId ?? "", judge: activity?.judge });
  const pushed = useAtomValue(liveJudgedAtom);
  const judged = activity?.judge
    ? Math.max(
        activity.judge.judged,
        pushed?.id === activity.id ? pushed.count : 0,
      )
    : null;
  const hongbao = activity ? hongbaoOf(activity, judged) : null;
  const view = viewOf(board.view);
  const participation = useCachedQueryData<ParticipationCache>(
    activityId && user ? participationKey(user.id, activityId) : null,
  );
  // Re-renders as a cooldown starts and as it ends, not each second: hb.me()
  // holds its end, not what is left, so nothing pushed moves in between
  // (sweep 2026-11-21). The snapshot has the clock.
  const cooling = useCooldownActive(user?.id ?? null);
  const cooldown = attemptCooldownSnapshot(user?.id ?? null);
  const allows = useAtomValue(pageAllowsAtom);
  // biome-ignore lint/correctness/useExhaustiveDependencies: allows is when to read again
  const allowed = useMemo(
    () =>
      Boolean(user && activityId && pageAllowed(user.id, activityId, origin)),
    [user, activityId, origin, allows],
  );
  // As the 红包 page counts them (hero.tsx JudgeWatch), not read again here.
  const set = useCachedQueryData<JudgeNoticesView>(
    activityId && user ? noticeKeys.judge(activityId, user.id) : null,
  );
  const reserveForPage = useReserveForPage();
  const remindForPage = useRemindForPage();
  const me = meOf(
    activity,
    user,
    participation,
    cooling && cooldown ? cooldown.nextAllowedAt : null,
    allowed,
    set?.next?.reserved ?? null,
  );
  const myView = user ? myViewOf(participation) : null;
  // How far the server's clock is from this one (hb.now()): known once
  // signed in; 0 otherwise.
  const clock = cooldown ? cooldown.serverTime - cooldown.receivedAt : 0;
  const { submitForPage, fillForPage, identityForPage, openAccount } =
    useOmniboxController();
  const router = useRouter();
  // What the listener reads when a message comes, as of the last render.
  // hb.mine()'s amounts as the rest write them; LDC until it is read.
  const money = sdkUnitOf(activity ?? {});
  const now = useRef({
    hongbao,
    view,
    board,
    onPage,
    user,
    submitForPage,
    fillForPage,
    identityForPage,
    reserveForPage,
    remindForPage,
    openAccount,
    router,
    me,
    myView,
    clock,
    money,
  });
  now.current = {
    hongbao,
    view,
    board,
    onPage,
    user,
    submitForPage,
    fillForPage,
    identityForPage,
    reserveForPage,
    remindForPage,
    openAccount,
    router,
    me,
    myView,
    clock,
    money,
  };
  const [greeted, setGreeted] = useState(false);
  /** Said hello: what it has been sent, to push only what changed. */
  const link = useRef<{
    view: string;
    hongbao: string;
    line: number;
    me: string;
    myView: string;
    clock: number;
  } | null>(null);
  // What it opened over the window and the visitor closed, and what they
  // said no to: neither comes back at once (lib/page-asks.ts).
  const covered = useLocation({
    select: ({ state }) => Boolean(state.panel || state.omnibox),
  });
  const over = useRef({
    covered,
    /** When it last asked for something, still open; null: it did not. */
    asked: null as number | null,
    quiet: new PageQuiet(),
  });
  const looked = useRef((covered: boolean) => {
    const at = over.current;
    if (at.covered && !covered && at.asked !== null) {
      at.quiet.hush(sentSince(at.asked));
      at.asked = null;
    }
    at.covered = covered;
    return covered;
  });
  useEffect(() => {
    looked.current(covered);
  }, [covered]);
  const refused = useRef({
    submit: {
      quiet: new PageQuiet(),
      answer: notJudged("denied") as PageSubmitResult,
    },
    identity: new PageQuiet(),
    reserve: new PageQuiet(),
  });
  const busy = useRef({
    submit: false,
    mine: false,
    identity: false,
    reserve: false,
  });

  useEffect(() => {
    if (activityId === null) return;
    const listen = async (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || event.origin !== origin) return;
      const ask = askOf(event.data);
      if (!ask) return;
      const reply = (answer: { value: unknown } | { error: object }) =>
        target.postMessage({ hb: 1, re: ask.id, ...answer }, origin);
      const state = now.current;
      /** Whether it may open something over the window now. */
      const opens = () => {
        const { panel, omnibox } = state.router.state.location.state;
        if (looked.current(Boolean(panel || omnibox))) return false;
        const may = over.current.quiet.allows();
        if (may) over.current.asked = Date.now();
        return may;
      };
      // hb.form(): beside a 红包 no params are filled (params-page-bridge.ts
      // answers where they are, docs/judge-wake-design.md §7.2).
      if (ask.type === "form") return reply({ value: null });
      if (ask.type === "hello") {
        // Before the 红包 is read, it knocks again.
        if (!state.hongbao) return;
        link.current = {
          view: JSON.stringify(state.view),
          hongbao: JSON.stringify(state.hongbao),
          line: state.board.lines[0]?.n ?? -1,
          me: JSON.stringify(state.me),
          myView: JSON.stringify(state.myView),
          clock: state.clock,
        };
        setGreeted(true);
        reply({
          value: {
            hongbao: state.hongbao,
            viewer: state.user
              ? {
                  signedIn: true,
                  name: state.user.displayName,
                  avatar: state.user.avatarUrl,
                }
              : { signedIn: false },
            theme: currentTheme(),
            // 链接参数 (docs/liebian-design.md §1.1): the `?p=` this 红包
            // page was opened with; its hb.submit() sends the same.
            param,
            view: state.view,
            me: state.me,
            myView: state.myView,
            clock: state.clock,
          },
        });
        return;
      }
      if (ask.type === "login") {
        if (state.user) return reply({ value: { signedIn: true } });
        const open = state.onPage && opens();
        if (open) state.openAccount();
        return reply({ value: { signedIn: false, opened: open } });
      }
      if (ask.type === "submit" || ask.type === "join") {
        if (!state.onPage) return reply({ value: notJudged("away") });
        if (busy.current.submit || busy.current.reserve)
          return reply({ value: notJudged("busy") });
        if (!state.user && !opens())
          return reply({ value: notJudged("login") });
        const no = refused.current.submit;
        if (!no.quiet.allows()) return reply({ value: no.answer });
        busy.current.submit = true;
        try {
          const value = await state.submitForPage(
            activityId,
            ask.type === "join" ? null : ask.input,
            origin,
            param,
          );
          if (!value.judged && CLOSED.has(value.reason)) {
            no.answer = value;
            no.quiet.hush();
          }
          reply({ value });
        } finally {
          busy.current.submit = false;
        }
        return;
      }
      if (ask.type === "fill") {
        if (!state.onPage) return reply({ value: notFilled("away") });
        // Into the box as it is open; opened for it otherwise.
        if (!state.router.state.location.state.omnibox && !opens())
          return reply({ value: notFilled(state.user ? "busy" : "login") });
        return reply({ value: state.fillForPage(activityId, ask.text) });
      }
      if (ask.type === "share") {
        if (!state.onPage) return reply({ value: notShared("away") });
        const line = shareLineOf(ask.text);
        if (line === null) return reply({ value: notShared("bad_text") });
        // Something is open over the window already (a dialog, 分享 itself),
        // or it was closed only just now.
        if (!opens()) return reply({ value: notShared("busy") });
        openOverlay(state.router, {
          panel: "share",
          share: line !== undefined ? { text: line } : {},
        });
        return reply({ value: { shared: true } });
      }
      if (ask.type === "identity") {
        if (!state.onPage) return reply({ value: notIdentified("away") });
        if (busy.current.identity)
          return reply({ value: notIdentified("busy") });
        if (!refused.current.identity.allows())
          return reply({ value: notIdentified("denied") });
        busy.current.identity = true;
        try {
          const value = await state.identityForPage(
            activityId,
            origin,
            ask.nonce,
          );
          if (!value.identified && value.reason === "denied")
            refused.current.identity.hush();
          reply({ value });
        } finally {
          busy.current.identity = false;
        }
        return;
      }
      if (ask.type === "reserve" || ask.type === "remind") {
        const refuse = (reason: "away" | "login" | "not_joined" | "busy") =>
          reply({
            value:
              ask.type === "remind" ? notReminded(reason) : notReserved(reason),
          });
        if (!state.onPage) return refuse("away");
        if (!state.me.signedIn) return refuse("login");
        if (state.me.pending === null) return refuse("not_joined");
        // One question over the window at a time.
        const { panel, omnibox } = state.router.state.location.state;
        if (busy.current.reserve || busy.current.submit || panel || omnibox)
          return refuse("busy");
        const no = refused.current.reserve;
        // Closed only just now: this one opened nothing, so nobody closed it.
        if (!no.allows()) return refuse("busy");
        busy.current.reserve = true;
        try {
          const value =
            ask.type === "remind"
              ? await state.remindForPage(activityId, ask.keys, ask.on)
              : await state.reserveForPage(activityId, ask.count);
          if ("reason" in value && value.reason === "notices") no.hush();
          reply({ value });
        } finally {
          busy.current.reserve = false;
        }
        return;
      }
      if (ask.type === "reminders") {
        // Nobody else's, and none before they take part.
        if (!state.me.signedIn || state.me.pending === null)
          return reply({ value: [] });
        try {
          return reply({ value: await readReminders(activityId) });
        } catch (error) {
          return reply({ error: notRead(error) });
        }
      }
      if (ask.type === "people") {
        // Signed in or not: the 红包 page shows them to anyone (judge-wake §6).
        if (!state.hongbao?.code || state.hongbao.status === "draft")
          return reply({ value: [] });
        try {
          return reply({ value: await peopleOf(activityId) });
        } catch (error) {
          return reply({ error: notRead(error) });
        }
      }
      if (!state.user) return reply({ value: null });
      // Only a 代码判定红包 keeps submissions: none here.
      if (state.hongbao && !state.hongbao.code)
        return reply({ value: { total: 0, items: [], next: null } });
      if (busy.current.mine)
        return reply({
          error: { code: "busy", message: "上一次 hb.mine() 还没读完" },
        });
      busy.current.mine = true;
      try {
        reply({ value: await readMine(activityId, ask.next, state.money) });
      } catch (error) {
        reply({ error: notRead(error) });
      } finally {
        busy.current.mine = false;
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [activityId, param, frame, origin]);

  // Pushes: the view, the 红包, new lines of 动态 (oldest first).
  const viewText = JSON.stringify(view);
  const hongbaoText = JSON.stringify(hongbao);
  const meText = JSON.stringify(me);
  const myViewText = JSON.stringify(myView);
  const lines = board.lines;
  useEffect(() => {
    const sent = link.current;
    const target = frame.current?.contentWindow;
    if (!sent || !target) return;
    const push = (event: string, value: unknown) =>
      target.postMessage({ hb: 1, event, value }, origin);
    if (viewText !== sent.view) {
      sent.view = viewText;
      push("view", JSON.parse(viewText));
    }
    if (hongbaoText !== sent.hongbao && hongbaoText !== "null") {
      sent.hongbao = hongbaoText;
      push("hongbao", JSON.parse(hongbaoText));
    }
    if (meText !== sent.me) {
      sent.me = meText;
      push("me", JSON.parse(meText));
    }
    if (myViewText !== sent.myView) {
      sent.myView = myViewText;
      push("myView", JSON.parse(myViewText));
    }
    if (clock !== sent.clock) {
      sent.clock = clock;
      push("clock", clock);
    }
    const fresh = lines.filter((line) => line.n > sent.line).reverse();
    if (fresh.length > 0) {
      sent.line = fresh[fresh.length - 1]?.n ?? sent.line;
      push("announce", fresh.map(lineOf));
    }
  }, [viewText, hongbaoText, meText, myViewText, clock, lines, frame, origin]);
  return greeted;
}
