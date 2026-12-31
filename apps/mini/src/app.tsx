import type {
  ClaimDetail,
  MiniHongbaoResponse,
  MiniLiveMessage,
  RegistrationDetail,
} from "@hb/contracts";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { MotionConfig } from "motion/react";
import {
  type CSSProperties,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CardCover } from "../../web/src/components/hongbao/card-cover";
import {
  dropFlight,
  isFlownTo,
  liftedCard,
  pageArrived,
} from "../../web/src/components/hongbao/card-flight";
import { useDrawStep } from "../../web/src/components/hongbao/clock";
import { HongbaoHero } from "../../web/src/components/hongbao/hero";
import { LiveViewers } from "../../web/src/components/hongbao/live-viewers";
import { NoteContent } from "../../web/src/components/hongbao/note-content";
import { RosterPanel } from "../../web/src/components/hongbao/roster-panel";
import {
  sealOf,
  useDrawMoments,
} from "../../web/src/components/hongbao/seal-state";
import { SelfClaimDialog } from "../../web/src/components/hongbao/self-claim-dialog";
import { COVER_RESERVE } from "../../web/src/components/hongbao/use-cover-state";
import type { Hongbao } from "../../web/src/components/hongbao/use-hongbao";
import type { OmniMessage } from "../../web/src/components/omnibox/state";
import { WindowDialog } from "../../web/src/components/shell/window-dialog";
import {
  type WindowInfo,
  WindowInfoProvider,
} from "../../web/src/components/shell/window-info";
import {
  buttonHeight,
  buttonRadius,
  useButtonShape,
} from "../../web/src/components/ui/button";
import { Reveal } from "../../web/src/components/ui/reveal";
import { SquircleFill } from "../../web/src/components/ui/squircle";
import { activityCode, RED_PACKET } from "../../web/src/lib/activity-route";
import { passwordMatchResult } from "../../web/src/lib/attempt-history-result";
import { AvatarSourceContext } from "../../web/src/lib/avatar-source";
import { cn } from "../../web/src/lib/cn";
import {
  EmbeddedContext,
  SiteLinkContext,
  SiteOpenContext,
} from "../../web/src/lib/embedded";
import { haptic } from "../../web/src/lib/haptics";
import {
  hongbaoOf,
  luckOf,
  mineOf,
  type PasswordView,
  publicViewOf,
  rosterOf,
} from "../../web/src/lib/hongbao";
import {
  livePlaceAtom,
  liveViewersAtom,
  paymentMoves,
} from "../../web/src/lib/live-state";
import { MAINTENANCE } from "../../web/src/lib/maintenance";
import { inspectPassword } from "../../web/src/lib/password-rules";
import { useRosterList } from "../../web/src/lib/roster";
import { askSelfClaim } from "../../web/src/lib/self-claim";
import type { NoticeFor } from "./api";
import {
  claimHongbao,
  HongbaoError,
  readHongbao,
  submissionId,
  useLive,
} from "./api";
import { forumAvatars } from "./avatars";
import { SiteMark } from "./block";
import { Board, Notices, useExtras } from "./extras";
import { Home } from "./home";
import { withPushed } from "./live-merge";
import { NoticePage } from "./notice-page";
import { PointsCopyContext } from "./off-site/points";
import { OwnLineContext } from "./off-site/use-payment-line";
import { OpenLink, openOnSite, siteLink, sitePath } from "./open-link";
import {
  focusPasswordBox,
  keepCooldown,
  PasswordBox,
  useCooling,
} from "./password-box";
import { useRecentPasswords } from "./recent-passwords";
import type { MiniSdk } from "./sdk";
import { SendPage } from "./send-page";
import { sendingAtom } from "./send-state";
import { CoverSkeleton, glimpseOf, ReadFailed, Sheet } from "./sheet";
import { Stage, useStage } from "./stage";
import { TestPage } from "./test-page";
import { CardPage, TipScreen } from "./tips";

// 社区小程序 (docs/mini-app-design.md §7): the 红包 page of 红包站, its own
// parts — the cover that folds small once taken part, its head, numbers and
// 我的结果, 「N 人在看」 — drawn with the forum's data. Only the way to take
// part is the mini app's: 红包站's 口令 box under the seal (password-box.tsx),
// and 在红包站打开 where the forum cannot (代码判定, a human check, a
// name 红包站 cannot take). What leads off the page is left out (lib/embedded.ts).

/**
 * A timed draft with no live connection up is read at its time and again
 * this much later, should its object's clock run late (scheduled-opening
 * §4). With one up, the push that it opened brings it: no reads at all.
 */
const OPENING_RECHECK_MS = 3_000;

/** An open 名单 reads its lists again at most this often (红包站's too). */
const ROSTER_FOLLOW_MS = 10_000;
/** At the end, those with a 称号 read it once more spread over this. */
const ROSTER_END_SPREAD_MS = 10_000;
/** A draw's registrants read their result within this (lib/claims.ts too). */
const DRAW_READ_SPREAD_MS = 3_000;
/** Not read then: again this much later, and each time after twice that. */
const DRAW_REREAD_MS = 15_000;
const DRAW_REREAD_MAX_MS = 300_000;

const noPasswords: PasswordView = { known: [], hidden: 0, canVerify: false };
const noop = () => {};
/** The cover's sizes are the app's own (postSizes), on what holds it all. */
const noSizes = {};

/** A read with nothing in it, for the hooks before the first one lands. */
const emptyRead = {
  id: "",
  title: "",
  rewardType: "ldc",
  status: "active",
  author: { id: "", username: "", displayName: "", avatarUrl: null },
  forceDedicated: false,
  topicUrl: null,
  openedAt: null,
  deadlineAt: null,
  quantity: { mode: "hidden" },
  beforeInfo: "",
} satisfies MiniHongbaoResponse["activity"];

/** Why this is done on 红包站, and the way there: all there is to do here. */
function OnSite({
  sdk,
  to,
  children,
}: {
  sdk: MiniSdk;
  to: string;
  children: string;
}) {
  return (
    <div className="flex flex-col items-center gap-3">
      <p className="text-sm text-balance text-ink-2">{children}</p>
      <OpenLink sdk={sdk} to={to} variant="primary" size="md" />
    </div>
  );
}

/** The address's slash, darker than 红包站's bar has it: on glass. */
function Slash() {
  return <span className="px-0.5 font-medium text-ink-2">/</span>;
}

/** Smaller than this, in px, the 表情码's emoji cannot be told apart. */
const CODE_LEAST = 12;

/**
 * Where 分享 is on 红包站 (page-actions.tsx), across from 「N 人在看」: the
 * 红包's address as 红包站 writes it, /🧧/ and its 表情码, and the copy
 * icon, which copies that link; beside it, the open icon, which opens the
 * 红包 on 红包站 (中转, open-link.tsx). The code shrinks until all 14 fit
 * (the address bar's FitCode, its room the row's less the open button rather
 * than its own); below CODE_LEAST, as beside 「N 人在看」 on a phone, the two
 * are icons alone, no address with its code missing.
 */
function AddressActions({
  sdk,
  id,
  live,
}: {
  sdk: MiniSdk;
  id: string;
  /** 「N 人在看」 is there, or about to be. */
  live: boolean;
}) {
  // 「N 人在看」 across from it grows with its number.
  const viewers = useAtomValue(liveViewersAtom);
  const digits = live
    ? String(viewers?.id === id ? viewers.count : 1).length
    : 0;
  /** Too narrow for the code at a size to read: the copy icon alone. */
  const [short, setShort] = useState(false);
  const shape = useButtonShape(buttonRadius.sm, buttonHeight.sm);
  const code = activityCode(id);
  const rowRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState(15);
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const [opening, setOpening] = useState<"idle" | "busy" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1200);
    return () => window.clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (opening !== "failed") return;
    const timer = window.setTimeout(() => setOpening("idle"), 1200);
    return () => window.clearTimeout(timer);
  }, [opening]);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const text = codeRef.current;
    const button = buttonRef.current;
    const open = openRef.current;
    if (!row || !text || !button || !open) return;
    // Its width at 15px, once. The room is the row's less the open button
    // and the gap, the copy button's padding, slashes, 🧧 and icon: none of
    // them follow the code, so they too are measured once, before a narrow
    // row hides them.
    text.style.fontSize = "15px";
    const natural = text.scrollWidth;
    const rest = open.offsetWidth + 6 + button.offsetWidth - text.offsetWidth;
    const fit = () => {
      const fits = (15 * (row.clientWidth - rest)) / natural - 0.1;
      setShort(fits < CODE_LEAST);
      const next = Math.max(CODE_LEAST, Math.min(15, fits));
      text.style.fontSize = `${next}px`;
      setSize(next);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const copy = () =>
    void sdk.clipboard.writeText(siteLink(id)).then(
      () => {
        haptic("light");
        setState("done");
      },
      () => setState("failed"),
    );
  const open = () => {
    if (opening === "busy") return;
    setOpening("busy");
    void openOnSite(sdk, sitePath(id)).then((opened) =>
      setOpening(opened === "failed" ? "failed" : "idle"),
    );
  };
  return (
    <div
      className="pointer-events-none sticky top-3 z-20 mt-3 -mb-3 h-0"
      data-hb-part="actions"
    >
      <div
        ref={rowRef}
        className="absolute top-0 right-3 left-(--from) flex justify-end gap-1.5 @wide/window:right-5"
        style={
          {
            // Past the way back (sheet.tsx) and 「N 人在看」.
            "--from": `calc(var(--back, 0rem) + ${digits ? 7.25 + digits * 0.6 : 0.75}rem)`,
          } as CSSProperties
        }
      >
        {/* 分享's glass; the icon says what pressing it does. */}
        <button
          ref={buttonRef}
          type="button"
          className={cn(
            "btn btn-secondary pointer-events-auto h-9 shrink-0 gap-1.5 text-sm [&_svg]:size-4",
            short ? "w-9" : "px-3",
          )}
          style={shape}
          aria-label="复制红包链接"
          title="复制红包链接"
          onClick={copy}
        >
          <SquircleFill radius={buttonRadius.sm} />
          <span
            aria-hidden="true"
            className={cn("items-center", short ? "hidden" : "flex")}
          >
            <Slash />
            <span className="font-emoji">{RED_PACKET}</span>
            <Slash />
            <span
              ref={codeRef}
              className="font-emoji whitespace-nowrap"
              style={{ fontSize: size }}
            >
              {code}
            </span>
          </span>
          {state === "done" ? (
            <Check className="text-success" aria-hidden="true" />
          ) : state === "failed" ? (
            <X className="text-danger" aria-hidden="true" />
          ) : (
            <Copy aria-hidden="true" />
          )}
        </button>
        <button
          ref={openRef}
          type="button"
          className="btn btn-secondary pointer-events-auto size-9 shrink-0 p-0 [&_svg]:size-4"
          style={shape}
          aria-label="在红包站打开"
          title="在红包站打开"
          aria-disabled={opening === "busy" || undefined}
          onClick={open}
        >
          <SquircleFill radius={buttonRadius.sm} />
          {opening === "failed" ? (
            <X className="text-danger" aria-hidden="true" />
          ) : (
            <ExternalLink aria-hidden="true" />
          )}
        </button>
        <span role="status" className="sr-only">
          {state === "done"
            ? "已复制"
            : state === "failed"
              ? "没能复制"
              : opening === "failed"
                ? "没能打开"
                : ""}
        </span>
      </div>
    </div>
  );
}

function Page({
  sdk,
  id,
  reduced,
}: {
  sdk: MiniSdk;
  id: string;
  reduced: boolean;
}) {
  const [data, setData] = useState<MiniHongbaoResponse | null>(null);
  /** When their own part of it came (its payment's place in line). */
  const [ownAt, setOwnAt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  /** A claim made here, now: the opening plays. */
  const [fresh, setFresh] = useState(false);
  const [typed, setTyped] = useState("");
  /** The seal was pressed on a 口令 红包: its field is out. */
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<OmniMessage | null>(null);
  /** Bumped by each wrong 口令: the box flashes. */
  const [mismatch, setMismatch] = useState(0);
  /** A submission whose answer was lost: the same one goes again. */
  const [lost, setLost] = useState<{ id: string; password: string } | null>(
    null,
  );
  /** 红包站 asked them to sign in there first: why. */
  const [signIn, setSignIn] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  /** The forum's name for them: their own row in the 名单 (for showing). */
  const [forumName, setForumName] = useState<string | null>(null);
  /** Not signed in to the 社区: it lets the app reach nothing. */
  const [guest, setGuest] = useState(false);
  /** Their 社区 id: whose 最近输入 to show. */
  const [forumId, setForumId] = useState<number | null>(null);
  const recent = useRecentPasswords(sdk, forumId);
  const cooling = useCooling();
  const store = useStore();
  const queryClient = useQueryClient();
  /** What the home's lists say of it, for the page before it is read. */
  const [glimpse] = useState(() =>
    glimpseOf(queryClient.getQueryData(["mini-home"]), id),
  );
  // Opened on the home: its red has been growing into this page since the
  // press (card-flight.ts), a card's own data drawn as its first frame.
  const [flown] = useState(() => isFlownTo(id));
  const [card] = useState(() => liftedCard(id));
  const article = useRef<HTMLDivElement>(null);
  /** That page's cover height: the cover goes on from it. */
  const skeleton = useRef<number | null>(null);
  const setViewers = useSetAtom(liveViewersAtom);
  const setPlace = useSetAtom(livePlaceAtom);
  const seq = useRef(0);
  const reading = useRef<Promise<void> | null>(null);
  const readAt = useRef(0);

  const lostNow = useRef(lost);
  lostNow.current = lost;
  const read = useCallback(() => {
    reading.current ??= readHongbao(sdk, id)
      .then((next) => {
        setData(next);
        setOwnAt(Date.now());
        setFailure(null);
        // A sign-up never answered, and the draw is out without it: it is
        // not coming any more.
        const step = next.activity.draw?.state;
        if (
          lostNow.current &&
          (step === "completed" || step === "empty") &&
          !next.participation.registration
        ) {
          setLost(null);
          setMessage({
            tone: "neutral",
            text: "刚才的报名没有成功，这个红包已经结束了。",
          });
        }
      })
      .catch((error: unknown) => {
        setFailure(
          error instanceof HongbaoError
            ? error.code === "ACTIVITY_NOT_FOUND"
              ? "没有找到这个红包，可能已经删除了。"
              : error.message
            : "连不上红包站，请再试一次。",
        );
      })
      .finally(() => {
        reading.current = null;
        readAt.current = Date.now();
      });
    return reading.current;
  }, [sdk, id]);

  useEffect(() => {
    void read();
  }, [read]);

  useEffect(() => {
    if (!sdk.permissions.has("user.read")) return;
    sdk.user.getCurrent().then(
      (user) => {
        setForumName(user?.username ?? null);
        setForumId(user?.id ?? null);
        setGuest(user === null);
      },
      () => {},
    );
  }, [sdk]);

  /** Read again, at most once a second however often it is asked. */
  const readSoon = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reread = useCallback(() => {
    if (readSoon.current) return;
    readSoon.current = setTimeout(
      () => {
        readSoon.current = null;
        void read();
      },
      Math.max(0, readAt.current + 1000 - Date.now()),
    );
  }, [read]);

  // 重新发送 and the like, on 红包站: the result card opens this link.
  const SiteLink = useMemo(
    () =>
      function SiteLink() {
        return <OpenLink sdk={sdk} to={sitePath(id)} />;
      },
    [sdk, id],
  );
  // Another page of 红包站 (a 三方积分's 详情页), the same way.
  const siteOpen = useCallback(
    (path: string) => void openOnSite(sdk, path),
    [sdk],
  );
  const activity = data ? hongbaoOf(data.activity) : null;
  const view = publicViewOf(data?.activity ?? emptyRead);

  // 名单, read once its dialog is open, as the 红包 page reads it
  // (use-hongbao-data.ts): a draw's winners once drawn, its sign-ups. By
  // one with a share, once without it: their 称号 (手气王) are in it.
  const draw = data?.activity.reward?.mode === "timed_draw";
  const listed = rosterOpen && data?.activity.status !== "draft";
  const share =
    data?.participation.claim ?? data?.participation.registration?.claim;
  const claimsShown =
    Boolean(listed || share) &&
    (!draw || data?.activity.draw?.state === "completed");
  const registrationsShown = Boolean(listed) && draw;
  const claimsList = useRosterList(id, "claims", {
    enabled: claimsShown,
    viewer: forumName,
    poll: () => false,
  });
  const registrationsList = useRosterList(id, "registrations", {
    enabled: registrationsShown,
    viewer: forumName,
    poll: () => false,
  });
  // Its kind names the 名单 on the cover (a draw's 报名 or 中奖名单).
  const roster = rosterOf(
    view,
    claimsList.rows,
    registrationsList.rows,
    claimsList.luck,
  );
  const mine = data ? mineOf(data.participation, view, roster) : null;
  const drawStep = useDrawStep(view);
  const reveal = useDrawMoments(mine, drawStep);
  // The numbers above the lists moved: they are behind, read when the
  // 名单 opens; while it is open, again at most once per ROSTER_FOLLOW_MS
  // after the last read, as 红包站's (use-hongbao-data.ts). Every open 名单
  // reading on each claim was 2026-11-04's storm, and here each read also
  // spends the 社区's calls a claim needs (2026-11-05). Closed, only the end
  // is read, once, by those whose 称号 may change with it: 手气王 is lost to
  // a larger share, and only the first few (their row is there) gain any.
  const counts = data
    ? JSON.stringify([
        data.activity.quantity,
        data.activity.draw,
        data.activity.status,
      ])
    : "";
  const stage = data
    ? `${data.activity.status}|${data.activity.draw?.state ?? ""}`
    : "";
  const rosterRead = Math.max(
    claimsList.query.dataUpdatedAt,
    registrationsList.query.dataUpdatedAt,
  );
  // Of the lists shown, the one read longest ago: a draw's 中奖名单 coming
  // does not make its 报名名单 current.
  const rosterSeen = Math.min(
    claimsShown ? claimsList.query.dataUpdatedAt : Infinity,
    registrationsShown ? registrationsList.query.dataUpdatedAt : Infinity,
  );
  const rosterReading =
    claimsList.query.isFetching || registrationsList.query.isFetching;
  const seenCounts = useRef({ counts, stage });
  const [rosterBehind, setRosterBehind] = useState<{
    since: number;
    /** The end came: when to read it once more, open or not. */
    endAt: number | null;
  } | null>(null);
  /** As of the last render: the claims read or being read, any being read. */
  const asked = useRef({ claims: false, reading: false });
  useEffect(() => {
    const before = seenCounts.current;
    if (counts === before.counts) return;
    seenCounts.current = { counts, stage };
    // The page's own first read: nothing older to follow.
    if (before.counts === "") return;
    void queryClient.invalidateQueries({
      queryKey: ["activity-roster", id],
      refetchType: "none",
    });
    // Not read yet: what comes will be the end's anyway.
    const ended = before.stage !== stage && asked.current.claims;
    const now = Date.now();
    setRosterBehind((current) => ({
      // A read on its way may be from just before this: it does not count.
      since: asked.current.reading ? Infinity : now,
      endAt:
        current?.endAt ??
        (ended ? now + Math.random() * ROSTER_END_SPREAD_MS : null),
    }));
  }, [counts, stage, id, queryClient]);
  // After the effect above, which asks about before the change it saw.
  const claimsRead =
    claimsList.query.dataUpdatedAt > 0 || claimsList.query.isFetching;
  useEffect(() => {
    asked.current = { claims: claimsRead, reading: rosterReading };
  });
  const titled =
    claimsList.rows.some((row) => row.you) ||
    luckOf(claimsList.luck, share?.id).length > 0;
  const refetchClaims = claimsList.query.refetch;
  const refetchRegistrations = registrationsList.query.refetch;
  useEffect(() => {
    if (!rosterBehind || rosterReading) return;
    // Read since (the 名单 opening does): nothing to follow.
    if (rosterBehind.endAt === null && rosterSeen > rosterBehind.since)
      return setRosterBehind(null);
    const at = listed
      ? rosterRead + ROSTER_FOLLOW_MS
      : titled
        ? rosterBehind.endAt
        : null;
    if (at === null) return;
    const timer = setTimeout(
      () => {
        setRosterBehind(null);
        if (claimsShown) void refetchClaims({ cancelRefetch: false });
        if (registrationsShown)
          void refetchRegistrations({ cancelRefetch: false });
      },
      Math.max(0, at - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [
    rosterBehind,
    listed,
    titled,
    rosterReading,
    rosterRead,
    rosterSeen,
    claimsShown,
    registrationsShown,
    refetchClaims,
    refetchRegistrations,
  ]);
  // Read already for their 称号: again as it opens, as anyone's first is. A
  // 余量模糊 红包 says nothing as people claim, so its list has no other cue.
  const openRoster = () => {
    setRosterOpen(true);
    if (claimsShown) void refetchClaims({ cancelRefetch: false });
  };

  // Over for the live channel (api activities/live.ts liveEnded): a draw
  // once its result is out, not when it closes, or its viewers never hear
  // who won (2026-11-05).
  const drawState = data?.activity.draw?.state;
  const over = data?.activity.draw
    ? drawState === "completed" || drawState === "empty"
    : view.ended;
  const live = useLive(
    sdk,
    id,
    // Running, timed to open, or over with their payment still on its way;
    // a plain draft has no channel (its object answers 410).
    Boolean(
      activity &&
        activity.participation !== "code" &&
        (data?.activity.status === "draft"
          ? data.activity.scheduledOpenAt !== undefined
          : !over || paymentMoves(mine?.payment)),
    ),
    (live: MiniLiveMessage) => {
      if (live.type === "mine") return reread();
      // Theirs alone, so it has no number (docs/payout-line-design.md §3).
      if (live.type === "place") {
        const { type: _, ...place } = live;
        return setPlace({ id, at: Date.now(), ...place });
      }
      // As 红包站's own (lib/live.ts): the number only tells of one missed
      // (read it all again); what each brings is current. A new connection
      // opens with the read and who is watching at the same number.
      const skipped = seq.current > 0 && live.seq > seq.current + 1;
      seq.current = Math.max(seq.current, live.seq);
      if (live.type === "viewers") setViewers({ id, count: live.count });
      else if (live.type === "changed") reread();
      else
        setData((current: MiniHongbaoResponse | null) =>
          current
            ? {
                ...current,
                // Whole, but for what the push leaves out (live-merge.ts).
                activity: withPushed(current.activity, live.activity),
              }
            : current,
        );
      if (skipped) reread();
    },
    reread,
  );

  // 定时开放 (scheduled-opening §4): the push says it opened. Only with no
  // connection up at its time is it read, then and a little after; past
  // that, a connection that cannot come up reads it as it retries.
  const opensAt =
    data?.activity.status === "draft" && data.activity.scheduledOpenAt
      ? Date.parse(data.activity.scheduledOpenAt)
      : null;
  useEffect(() => {
    if (opensAt === null) return;
    const left = opensAt - Date.now();
    if (left <= 0) return;
    const timers = [left + 50, left + OPENING_RECHECK_MS].map((wait) =>
      setTimeout(() => {
        if (!live.current) void read();
      }, wait),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [opensAt, live, read]);

  // 公告 and 微通知 for it: again once they signed up. Not as it opens:
  // everyone waiting would ask at once, just as they claim.
  const registered = Boolean(data?.participation.registration);
  // Their result (lib/claims.ts): the push that brings a draw's closes the
  // channel (`over`), so nothing else would say it is out. Asked until it is
  // here, ever less often; also by one whose sign-up was never answered.
  const signedUp = data?.participation.registration?.status;
  const unread =
    data?.activity.draw !== undefined &&
    over &&
    (signedUp === undefined
      ? lost !== null
      : signedUp === "registered" || signedUp === "drawing");
  useEffect(() => {
    if (!unread) return;
    let wait = DRAW_REREAD_MS;
    let timer = setTimeout(function ask() {
      reread();
      timer = setTimeout(ask, wait + Math.random() * DRAW_READ_SPREAD_MS);
      wait = Math.min(wait * 2, DRAW_REREAD_MAX_MS);
    }, Math.random() * DRAW_READ_SPREAD_MS);
    return () => clearTimeout(timer);
  }, [unread, reread]);
  // The home behind it lists what one took: read again on the way back (Root),
  // not now, with everyone else's claims.
  const taken = data ? registered || Boolean(data.participation.claim) : null;
  const wasTaken = useRef(taken);
  useEffect(() => {
    if (wasTaken.current === false && taken)
      void queryClient.invalidateQueries({
        queryKey: ["mini-home"],
        refetchType: "none",
      });
    wasTaken.current = taken;
  }, [taken, queryClient]);
  const extras = useExtras(
    sdk,
    "hongbao",
    id,
    [registered, over].join(),
    data !== null && !guest,
  );
  const ownLine = useMemo(
    () => ({
      line: (
        data?.participation.claim ?? data?.participation.registration?.claim
      )?.payment?.line,
      readAt: ownAt,
      readAgain: reread,
    }),
    [data?.participation, ownAt, reread],
  );

  const there = activity !== null;
  const away = !there && (guest || failure !== null);
  useLayoutEffect(() => {
    if (away) dropFlight(id);
    else if (there && article.current) pageArrived(id, article.current);
  }, [there, away, id]);

  if (!activity && guest) return <SignInFirst />;
  if (!activity)
    return failure ? (
      <ReadFailed why={failure} onRetry={read} />
    ) : card ? (
      <CardCover record={card} sizes={noSizes} />
    ) : (
      <CoverSkeleton
        id={id}
        glimpse={glimpse}
        onMeasure={(height) => {
          skeleton.current = height;
        }}
      />
    );

  const author = data?.author ?? false;
  const seal = sealOf({
    activity,
    view,
    mine,
    standing: null,
    author,
    spinning: claiming,
    gate: null,
    retry: false,
    cooling: false,
    drawStep,
  });
  const elsewhere =
    activity.participation === "code"
      ? "这个红包由判定器判定，要在红包站里领。"
      : activity.humanCheck
        ? "这个红包要先通过人机验证，要在红包站里领。"
        : null;
  // Open, but to be taken part in on 红包站 (or, a sandbox build on the
  // production site, only looked at): the seal says why, faded.
  const blocked =
    seal.phase === "closed" && !seal.draft
      ? elsewhere
        ? "在社区里领不了"
        : data?.lookOnly
          ? "沙箱里只能看，正式版上线后才能领"
          : signIn !== null
            ? "先到红包站登录一次"
            : null
      : null;
  const open =
    seal.phase === "closed" && !seal.draft && !seal.paused && !blocked;
  const password = activity.participation === "password";

  const verb = seal.isDraw ? "报名" : "领取";
  const claim = async () => {
    const typedPassword = password ? typed : "";
    const submission =
      lost?.password === typedPassword ? lost.id : submissionId();
    const note = (status: "matched" | "unmatched" | "unconfirmed") => {
      if (password) recent.add({ password: typedPassword, status });
    };
    setClaiming(true);
    setMessage(null);
    try {
      // A first-timer's account is named as the forum says (§7).
      const forumUser =
        !data?.known && sdk.permissions.has("user.read")
          ? await sdk.user.getCurrent().catch(() => null)
          : null;
      const result = await claimHongbao(sdk, id, {
        submissionId: submission,
        ...(password ? { password: typedPassword } : {}),
        ...(forumUser
          ? {
              forumUser: { username: forumUser.username, name: forumUser.name },
            }
          : {}),
      });
      setLost(null);
      keepCooldown(result.attemptCooldown);
      // Already taken part, the 口令 typed now may be any: as it is said.
      if (
        result.result === "incorrect" ||
        "claim" in result ||
        "registration" in result
      ) {
        const matched = passwordMatchResult(result);
        note(
          matched === null ? "unconfirmed" : matched ? "matched" : "unmatched",
        );
      }
      const keep = (
        claimDetail: ClaimDetail | null,
        registration: RegistrationDetail | null,
      ) => {
        setOwnAt(Date.now());
        setData((current: MiniHongbaoResponse | null) =>
          current
            ? {
                ...current,
                known: true,
                participation: { claim: claimDetail, registration },
              }
            : current,
        );
      };
      if (result.result === "claimed" || result.result === "already_claimed") {
        setFresh(result.result === "claimed");
        keep(result.claim, null);
      } else if (
        result.result === "registered" ||
        result.result === "already_registered"
      ) {
        setFresh(result.result === "registered");
        keep(null, result.registration);
      } else if (result.result === "incorrect") {
        haptic("error");
        setMismatch((count) => count + 1);
        setMessage({ tone: "danger", text: "口令不正确，请重新尝试。" });
      } else if (result.result === "draft")
        setMessage({
          tone: "neutral",
          text: `红包还没开放，暂时不能${verb}。`,
        });
      else void read();
    } catch (error) {
      if (error instanceof HongbaoError) keepCooldown(error.cooldown);
      // No answer, or 红包站 failed: it may have gone through. The same
      // submission is kept, so asking again never takes part twice.
      if (
        !(error instanceof HongbaoError) ||
        error.lost ||
        (error.status >= 500 && error.code !== MAINTENANCE)
      ) {
        setLost({ id: submission, password: typedPassword });
        note("unconfirmed");
        setMessage({
          tone: "warning",
          text: password
            ? `还没收到这次${verb}的结果。点“重试原提交”再发一次，不会重复${verb}。`
            : `还没收到这次${verb}的结果，请再点一次，不会重复${verb}。`,
        });
        return;
      }
      setLost(null);
      // A press that met a 余额不足 wait just begun (payout-stop-design §6):
      // read the 红包 again so its seal pauses now, not at the sweep's push
      // (sweep 2026-11-21, F1).
      if (error.code === "MERCHANT_FUNDS_PAUSED") void read();
      if (error.code === "SIGN_IN_FIRST") setSignIn(error.message);
      else setMessage({ tone: "warning", text: error.message });
    } finally {
      setClaiming(false);
    }
  };

  // 自领 (docs/self-claim-design.md): the sender's first share of their own
  // 红包 is asked about first, as on 红包站.
  const send = async () => {
    if (
      author &&
      lost === null &&
      !(await askSelfClaim(store, id, seal.isDraw ? "draw" : "share"))
    )
      return;
    await claim();
  };

  // The seal: a 口令 红包 brings out its box first, as on 红包站, then
  // sends what is in it; the others claim at once.
  const retry = lost !== null && lost.password === (password ? typed : "");
  const press = () => {
    if (!open || claiming) return;
    haptic("light");
    if (password && !asking) {
      setAsking(true);
      return;
    }
    if (password && !retry) {
      // The box says what is wrong with it; its button counts the seconds.
      if (!inspectPassword(typed).valid || cooling) return focusPasswordBox();
    }
    void send();
  };

  const hongbao: Hongbao = {
    view,
    roster,
    passwords: noPasswords,
    openVerify: noop,
    openRoster,
    openNote: () => setNoteOpen(true),
    mine,
    standing: null,
    // 代码判定 is played on the site (lib/judge-entry.ts).
    entry: null,
    phase: seal.phase,
    fresh,
    reveal,
    // As a page's own claim on 红包站 (no command box to fly back first).
    openDelay: 0.15,
    reduced,
    gate: null,
    author,
    draft: seal.draft,
    isDraw: seal.isDraw,
    glyph: seal.glyph,
    sealState: blocked ? "muted" : seal.sealState,
    sealLabel: blocked ?? seal.sealLabel,
    hint:
      blocked ??
      (open && password && asking && !claiming
        ? `输入口令，再点「${verb}」`
        : seal.hint),
    drawing: seal.drawing,
    drawStep,
    cooldown: false,
    announcement: seal.announcement,
    press,
    // 取消排队 is the site's own for now (docs/claim-capacity-design.md §3).
    leaveQueue: null,
    leaving: false,
    leaveError: null,
    message: null,
  };
  const sitePage = sitePath(activity.id);

  const action = (
    <>
      <Reveal show={open && password && asking}>
        <PasswordBox
          activityId={id}
          value={typed}
          onChange={(next) => {
            setTyped(next);
            setMessage(null);
          }}
          onSend={press}
          verb={verb}
          pending={claiming}
          retry={retry}
          message={message}
          mismatch={mismatch}
          recent={recent.entries}
          onShown={recent.refresh}
          onClearRecent={recent.clear}
        />
      </Reveal>
      {message && !password && (
        <p role="status" className="text-sm text-ink-2">
          {message.text}
        </p>
      )}
      {blocked && elsewhere && (
        <OnSite sdk={sdk} to={sitePage}>
          {elsewhere}
        </OnSite>
      )}
      {blocked && !elsewhere && signIn !== null && (
        <OnSite sdk={sdk} to={sitePage}>
          {signIn}
        </OnSite>
      )}
    </>
  );

  return (
    <SiteLinkContext.Provider value={SiteLink}>
      <SiteOpenContext.Provider value={siteOpen}>
        <PointsCopyContext.Provider value={data?.pointsCopy ?? null}>
          <div
            ref={article}
            className={cn(
              "relative flex flex-col pb-4 [overflow-anchor:none] @roomy/window:pb-7",
              !flown && "hb-arrive",
            )}
            data-phase={seal.phase}
            data-fly-page={id}
          >
            <LiveViewers activityId={id} running={!view.ended} plain />
            <AddressActions sdk={sdk} id={id} live={!view.ended} />
            <p className="sr-only" role="status">
              {seal.announcement}
            </p>
            <OwnLineContext.Provider value={ownLine}>
              <HongbaoHero
                activity={activity}
                hongbao={hongbao}
                action={action}
                arriveFrom={flown ? null : skeleton.current}
                fromRed={!flown && !glimpse.code}
              />
            </OwnLineContext.Provider>
            {/* As wide as 我的结果's cards above it. */}
            <div className="mx-auto grid w-full max-w-[36rem] gap-2 px-5 pt-3 empty:hidden">
              <Notices
                sdk={sdk}
                place="hongbao"
                id={id}
                source={extras}
                opened={data?.activity.status !== "draft"}
              />
              <Board sdk={sdk} items={extras.extras?.board} quiet />
            </div>
            <WindowDialog
              open={noteOpen}
              onClose={() => setNoteOpen(false)}
              labelledBy="note-title"
              width="34rem"
            >
              <NoteContent
                activity={activity}
                onClose={() => setNoteOpen(false)}
              />
            </WindowDialog>
            {/* 名单弹窗: 红包站's, everyone's view of it (the sender's own, with
          口令 and payments, is on 红包站). */}
            <WindowDialog
              open={rosterOpen}
              onClose={() => setRosterOpen(false)}
              labelledBy="roster-title"
              width="30rem"
            >
              <RosterPanel
                data={{
                  activity,
                  view,
                  roster,
                  author: false,
                }}
                lists={{
                  claims: claimsList.query,
                  registrations: registrationsList.query,
                }}
                viewer={forumName}
                onClose={() => setRosterOpen(false)}
              />
            </WindowDialog>
            <SelfClaimDialog />
          </div>
        </PointsCopyContext.Provider>
      </SiteOpenContext.Provider>
    </SiteLinkContext.Provider>
  );
}

/**
 * A page of the app's own, no 红包 on it: its words, and 红包站's mark and
 * address at its foot. Its height is set, not the frame's: the 社区's frame
 * takes the page's (docs/mini-app-design.md §4).
 */
function Notice({ title, children }: { title: string; children: string }) {
  return (
    <div className="flex min-h-[24rem] flex-col px-6 pt-10 pb-6 text-center">
      <div className="grid flex-1 content-center justify-items-center gap-2">
        <p className="text-lg text-balance text-ink">{title}</p>
        <p className="max-w-[26rem] text-sm text-balance text-ink-2">
          {children}
        </p>
      </div>
      <div className="mt-8">
        <SiteMark />
      </div>
    </div>
  );
}

/**
 * Someone not signed in to the 社区, as a post's reader may be: the 社区
 * lets the app reach nothing for them (no network, no copying).
 */
function SignInFirst() {
  return (
    <Notice title="登录社区后就能看到这个红包。">
      没登录时，社区不让小程序连到红包站。登录以后，红包就显示在这里，在帖子里就能领。
    </Notice>
  );
}

/** The same, opened to the app's own page. */
function SignInAtHome() {
  return (
    <Notice title="登录社区后就能领红包、发红包。">
      没登录时，社区不让小程序连到红包站。登录以后，刷新这一页就能用。
    </Notice>
  );
}

/** The same, opened straight to 发红包 (`?page=send`). */
function SignInToSend() {
  return (
    <Notice title="登录社区后就能在这里发红包。">
      没登录时，社区不让小程序连到红包站。登录以后，刷新这一页就能发。
    </Notice>
  );
}

/** The same, opened straight to 增加微通知 (`?page=notice`). */
function SignInToAdd() {
  return (
    <Notice title="登录社区后就能增加微通知。">
      没登录时，社区不让小程序连到红包站。登录以后，刷新这一页就能增加。
    </Notice>
  );
}

type Props = {
  sdk: MiniSdk;
  /** The 红包 the forum link names (`?hb=`), if any. */
  id: string | null;
  /** The 打赏卡 it names (`?tip=`), if any. */
  tip: string | null;
  /** 通知测试页 (`?page=test`) or 发红包 (`?page=send`), opened at once. */
  page: "test" | "send" | null;
  /** 增加微通知 (`?page=notice`), opened at once, and what for. */
  notice: NoticeFor | null;
  reduced: boolean;
};
const PropsContext = createContext<Props | null>(null);

/** What the home leads to, in the app itself. */
type Place =
  | { to: "home" }
  | { to: "test" }
  | { to: "send" }
  | { to: "notice"; target: NoticeFor }
  | { to: "tip"; code: string }
  /** `sent`: just sent here; its 小程序代码 is one step back. */
  | { to: "hongbao"; id: string; sent?: boolean };

const home: Place = { to: "home" };
const hongbaoAt = (place: Place) => (place.to === "hongbao" ? place.id : null);
const isHome = (place: Place) => place.to === "home";

function Root() {
  const props = useContext(PropsContext);
  const stage = useStage<Place>(
    props?.notice
      ? { to: "notice", target: props.notice }
      : { to: props?.page ?? "home" },
    home,
  );
  const { open, back } = stage;
  // One's 红包 went out, on 发红包 or after leaving it: the home reads its
  // lists again.
  const client = useQueryClient();
  const sent = useAtomValue(sendingAtom)?.phase === "opened";
  useEffect(() => {
    if (sent) void client.invalidateQueries({ queryKey: ["mini-home"] });
  }, [sent, client]);
  // The home stays under what is opened on it: back on it, and still, what
  // is no longer fresh is read again, as if it were opened anew.
  const { way, stack } = stage.pages;
  const onHome = way === null && stack.at(-1)?.place.to === "home";
  useEffect(() => {
    if (!onHome) return;
    for (const queryKey of [
      ["mini-home"],
      ["mini-tips"],
      ["mini-extras", "home"],
    ])
      void client.refetchQueries({ queryKey, type: "active", stale: true });
  }, [onHome, client]);
  if (!props) return null;
  const { sdk, reduced } = props;
  if (props.tip) return <TipScreen sdk={sdk} code={props.tip} />;
  if (props.id && !props.notice)
    return (
      <Sheet>
        <Page sdk={sdk} id={props.id} reduced={reduced} />
      </Sheet>
    );
  const show = (place: Place) => {
    switch (place.to) {
      case "home":
        return (
          <Home
            sdk={sdk}
            guest={<SignInAtHome />}
            onOpen={(id) => open({ to: "hongbao", id })}
            onTip={(code) => open({ to: "tip", code })}
            onSend={() => open({ to: "send" })}
            onTest={() => open({ to: "test" })}
          />
        );
      case "test":
        return <TestPage sdk={sdk} onBack={back} />;
      case "notice":
        return (
          <NoticePage
            sdk={sdk}
            target={place.target}
            guest={<SignInToAdd />}
            onBack={back}
          />
        );
      case "tip":
        return <CardPage sdk={sdk} code={place.code} onBack={back} />;
      case "send":
        return (
          <SendPage
            sdk={sdk}
            guest={<SignInToSend />}
            onBack={back}
            onOpen={(id) => open({ to: "hongbao", id, sent: true })}
          />
        );
      case "hongbao":
        return (
          <Sheet back={{ label: place.sent ? "发红包" : "首页", onBack: back }}>
            <Page sdk={sdk} id={place.id} reduced={reduced} />
          </Sheet>
        );
    }
  };
  return (
    <Stage {...stage} hongbao={hongbaoAt} isHome={isHome}>
      {show}
    </Stage>
  );
}

/**
 * The site's parts read the router (links, the 附带网页's 红包): one page
 * in memory, nothing to go to.
 */
export function createMiniRouter() {
  return createRouter({
    routeTree: createRootRoute({ component: Root }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

/** The frame as the 红包 page's window (its sizes, its narrow layout). */
function useFrameInfo(): WindowInfo {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const compact = width < 640;
  const roomy = width >= 960;
  return useMemo(() => ({ compact, roomy, radius: 0 }), [compact, roomy]);
}

/**
 * The 红包's sizes in a post (the site's are hero.tsx's sizeVars): a lower
 * big cover and a smaller seal, as the type (mini.css) is a step smaller
 * where it is drawn big (docs/mini-app-design.md §4). Fixed ones: the frame
 * grows with the page, up to the forum's limit, and they would follow it.
 */
function postSizes(compact: boolean) {
  return {
    "--hb-cover": compact ? "368px" : "392px",
    "--hb-curve": "43.2px",
    "--seal": compact ? "72px" : "80px",
    "--hb-reserve": `${COVER_RESERVE}px`,
  } as CSSProperties;
}

export function App({
  sdk,
  id,
  tip,
  page,
  notice,
  mode,
  reduced,
  router,
}: Props & {
  mode: "light" | "dark";
  router: ReturnType<typeof createMiniRouter>;
}) {
  const info = useFrameInfo();
  const props = useMemo(
    () => ({ sdk, id, tip, page, notice, reduced }),
    [sdk, id, tip, page, notice, reduced],
  );
  const [avatars] = useState(() => forumAvatars(sdk));
  // The 名单's lists (lib/roster.ts), read through the forum.
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>
        <EmbeddedContext.Provider value={true}>
          <AvatarSourceContext.Provider value={avatars}>
            <WindowInfoProvider value={info}>
              <PropsContext.Provider value={props}>
                {/* The 红包 page's window: its dialogs and hints are drawn in it. */}
                <div
                  data-window-layer
                  className="hb-mini relative"
                  data-mode={mode}
                  data-motion={reduced ? "reduce" : undefined}
                  style={postSizes(info.compact)}
                >
                  <RouterProvider router={router} />
                </div>
              </PropsContext.Provider>
            </WindowInfoProvider>
          </AvatarSourceContext.Provider>
        </EmbeddedContext.Provider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
