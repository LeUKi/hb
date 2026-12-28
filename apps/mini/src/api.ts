import type {
  AttemptCooldown,
  ClaimResult,
  CreateTipInput,
  MiniBoardPlace,
  MiniClaimInput,
  MiniExtras,
  MiniHome,
  MiniHongbaoResponse,
  MiniHopInput,
  MiniLiveMessage,
  MiniPermitInput,
  MiniPracticeInput,
  MiniRosterKind,
  MiniRosterPage,
  MiniSendInput,
  MiniSendOpenInput,
  MiniSendOptions,
  MiniSendResult,
  MiniTestInput,
  MiniTestView,
  Tip,
  TipCard,
  TipCardView,
  TipList,
  TipResult,
} from "@hb/contracts";
import {
  MINI_NOTICE_COUNT_PARAM,
  MINI_NOTICE_FOR_PARAM,
  MINI_NOTICE_PAGE,
} from "@hb/contracts";
import { useEffect, useRef } from "react";
import type { MiniSdk, MiniSocket } from "./sdk";

// 红包站's mini app routes (docs/mini-app-design.md §7), through the SDK:
// the endpoints are manifest.json's, each request signed by the forum.

/** The SDK's refusals before anything is sent. */
const KEPT_BACK = new Set([
  "PERMISSION_DENIED",
  "ACCESS_DENIED",
  "ACCESS_REVOKED",
  "INVALID_ARGUMENTS",
]);

/** 红包站's answer when it says no, in its own words. */
export class HongbaoError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** When the next 口令 may be tried, where the answer says. */
    readonly cooldown: AttemptCooldown | null = null,
  ) {
    super(message);
  }

  /** Never answered: 红包站 may have got it, unless the 社区 kept it back. */
  get lost() {
    return this.status === 0 && !KEPT_BACK.has(this.code);
  }
}

/** The SDK's own failures (no network, a timeout) in plain words. */
function sdkError(error: unknown): HongbaoError {
  const code = (error as { code?: string } | null)?.code ?? "NETWORK";
  return new HongbaoError(
    0,
    code,
    code === "TIMEOUT"
      ? "红包站没有及时回答，请再试一次。"
      : code === "PERMISSION_DENIED" || code === "ACCESS_DENIED"
        ? "社区没有允许这个小程序联网。"
        : "连不上红包站，请再试一次。",
  );
}

/** The SDK waits for ever by itself: past this it is no answer (TIMEOUT). */
export const TIMEOUT_MS = 15_000;

async function call<T>(
  sdk: MiniSdk,
  endpoint: string,
  options: { query?: Record<string, string>; json?: unknown },
): Promise<T> {
  let response: Awaited<ReturnType<MiniSdk["http"]["request"]>>;
  try {
    response = await sdk.http.request(endpoint, {
      ...options,
      timeoutMs: TIMEOUT_MS,
    });
  } catch (error) {
    throw sdkError(error);
  }
  if (response.status >= 200 && response.status < 300)
    return response.body as T;
  const body = response.body as {
    error?: { code?: string; message?: string };
    attemptCooldown?: AttemptCooldown;
  } | null;
  const error = body?.error;
  // Its answer to an address it does not have, in English: a 红包站 older
  // than this app.
  const missing = response.status === 404 && error?.code === "NOT_FOUND";
  throw new HongbaoError(
    response.status,
    error?.code ?? `HTTP_${response.status}`,
    missing
      ? "红包站还没有开放这个功能，请过一会儿再试。"
      : (error?.message ?? "红包站出了点问题，请再试一次。"),
    body?.attemptCooldown ?? null,
  );
}

/** A submission's id: crypto.randomUUID, or the same from random bytes. */
export function submissionId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export const readHongbao = (sdk: MiniSdk, id: string) =>
  call<MiniHongbaoResponse>(sdk, "hongbao", { query: { id } });

export const claimHongbao = (sdk: MiniSdk, id: string, input: MiniClaimInput) =>
  call<ClaimResult>(sdk, "claim", { query: { id }, json: input });

export const readRoster = (
  sdk: MiniSdk,
  id: string,
  kind: MiniRosterKind,
  cursor: string | null,
) =>
  call<MiniRosterPage>(sdk, "roster", {
    query: { id, kind, ...(cursor ? { cursor } : {}) },
  });

/** The app's own page: what they took part in, 红包广场 (§12). */
export const readHome = (sdk: MiniSdk) => call<MiniHome>(sdk, "home", {});

/** What 红包站 adds to a page: 公告, and 微通知 it can offer (§11). */
const at = (place: MiniBoardPlace, id: string | null) => ({
  place,
  ...(id ? { id } : {}),
});
export const readExtras = (
  sdk: MiniSdk,
  place: MiniBoardPlace,
  id: string | null,
) => call<MiniExtras>(sdk, "extras", { query: at(place, id) });

export const keepPermit = (
  sdk: MiniSdk,
  place: MiniBoardPlace,
  id: string | null,
  input: MiniPermitInput,
) => call<MiniExtras>(sdk, "permit", { query: at(place, id), json: input });

/**
 * 增加微通知 (§15): what for, as the address had it. 红包站 alone reads it,
 * so what it comes to know later needs no new version of the app.
 */
export type NoticeFor = {
  what: string;
  id: string | null;
  count: string | null;
};
const noticeAt = ({ what, id, count }: NoticeFor) => ({
  place: MINI_NOTICE_PAGE,
  [MINI_NOTICE_FOR_PARAM]: what,
  ...(id ? { id } : {}),
  ...(count ? { [MINI_NOTICE_COUNT_PARAM]: count } : {}),
});
export const readNotice = (sdk: MiniSdk, target: NoticeFor) =>
  call<MiniExtras>(sdk, "extras", { query: noticeAt(target) });
export const addNotice = (
  sdk: MiniSdk,
  target: NoticeFor,
  input: MiniPermitInput | MiniPracticeInput,
) => call<MiniExtras>(sdk, "permit", { query: noticeAt(target), json: input });

export const askTest = (sdk: MiniSdk, input: MiniTestInput) =>
  call<MiniTestView>(sdk, "test", { json: input });

/** 发红包 (§13): what one can be sent with, one sent, a saved one opened. */
export const readSendOptions = (sdk: MiniSdk) =>
  call<MiniSendOptions>(sdk, "sendOptions", {});

export const sendHongbao = (sdk: MiniSdk, input: MiniSendInput) =>
  call<MiniSendResult>(sdk, "send", { json: input });

export const openSent = (sdk: MiniSdk, input: MiniSendOpenInput) =>
  call<MiniSendResult>(sdk, "sendOpen", { json: input });

/** Closed by the 红包's object for good: ended, push only, replaced. */
const FINAL_CODES = new Set([1000, 1008, 4001]);

/**
 * The 红包's live channel while `on`: one connection, kept as long as the
 * page is in sight (the 社区 sets no time on it since 2026-11-08; before,
 * a new one opened every 270 s, each a read for its 红包); a lost one comes
 * back after a pause. One that cannot connect (over since, say) asks for a
 * fresh read (`onLost`). None while the page is hidden. Gives whether a
 * connection is up now.
 */
export function useLive(
  sdk: MiniSdk,
  id: string,
  on: boolean,
  onMessage: (message: MiniLiveMessage) => void,
  onLost: () => void,
) {
  const listener = useRef(onMessage);
  listener.current = onMessage;
  const lost = useRef(onLost);
  lost.current = onLost;
  const up = useRef(false);
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let current: MiniSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    // A page out of sight (another tab, the app in the background) keeps no
    // connection: it would wake its 红包 for every change nobody sees.
    const away = () => document.visibilityState === "hidden";
    const open = async () => {
      if (stopped || away()) return;
      let socket: MiniSocket;
      try {
        socket = await sdk.webSocket.connect("live", {
          query: { id },
          timeoutMs: TIMEOUT_MS,
        });
        await socket.ready;
      } catch {
        failures += 1;
        lost.current();
        retry = setTimeout(open, Math.min(30_000, 2_000 * 2 ** (failures - 1)));
        return;
      }
      if (stopped) {
        void socket.close();
        return;
      }
      failures = 0;
      const previous = current;
      current = socket;
      up.current = true;
      socket.on("message", (value) =>
        listener.current(value as MiniLiveMessage),
      );
      socket.on("close", ({ code }) => {
        if (stopped || current !== socket) return;
        current = null;
        up.current = false;
        // Its own ends, as 红包站's page (lib/live.ts FINAL_CODES): over,
        // push only, or another of theirs took its place. Read it once and
        // stay off; coming back would close another (an endless ring).
        if (FINAL_CODES.has(code)) return lost.current();
        // Anything else (a deploy): back, spread over a few seconds so not
        // every page in the 社区 comes at once.
        retry = setTimeout(open, 1_000 + Math.random() * 2_000);
      });
      if (previous) void previous.close().catch(() => {});
    };
    // Back in sight: connected again (its first message is the 红包 as it
    // is now), and one's own part read, should a `mine` have gone by.
    const onVisibility = () => {
      if (stopped) return;
      if (away()) {
        clearTimeout(retry);
        const left = current;
        current = null;
        up.current = false;
        void left?.close().catch(() => {});
      } else if (!current) {
        failures = 0;
        lost.current();
        void open();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    void open();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      up.current = false;
      clearTimeout(retry);
      void current?.close().catch(() => {});
    };
  }, [sdk, id, on]);
  return up;
}

// 打赏 (docs/tip-design.md §5, §7): a card, a tip on it, “查一下”, and the
// app's home (one's own cards).

export type MiniTipView = TipCardView & { lookOnly: boolean };

export type MiniTipsHome = {
  known: boolean;
  cards: TipCard[];
  used: number;
  limit: number;
  enabled: boolean;
  /** Each card's last tips (by its code), for its page. */
  recent: Record<string, Tip[]>;
  week?: TipList["stats"];
};

export const readTip = (sdk: MiniSdk, code: string) =>
  call<MiniTipView>(sdk, "tip", { query: { id: code } });

export const createTip = (
  sdk: MiniSdk,
  code: string,
  input: CreateTipInput & {
    forumUser?: { username: string; name: string };
  },
) => call<TipResult>(sdk, "tipCreate", { query: { id: code }, json: input });

export const checkTip = (sdk: MiniSdk, code: string, tip: string) =>
  call<TipResult>(sdk, "tipCheck", { query: { id: code, tip } });

export const readTipsHome = (sdk: MiniSdk) =>
  call<MiniTipsHome>(sdk, "tipsHome", {});

/** 中转 (docs/mini-app-design.md §8): where 红包站's /magic leads them next. */
export const hop = (sdk: MiniSdk, to: string) =>
  call<{ ok: true }>(sdk, "hop", { json: { to } satisfies MiniHopInput });
