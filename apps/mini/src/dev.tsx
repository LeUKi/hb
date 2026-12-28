// Local only (`vite`, index.html): a stand-in for the forum's SDK, which its
// own preview does not provide, answering for the sample 红包 in
// dev-fixtures.ts (`?hb=password`, `direct`, `fish`, `draw`, `code`,
// `human`, `ended`, `stranger`, `taken`, `scheduled`, `self`, `preview`, `long`;
// none: no 红包; `?guest`: not signed in; `&title=`, `&note=`, `&after=`, `&pay=`,
// `&opens=`, `&late=`, `&nolive`, `&drawn=`, `&king`: a claim here is 手气王, `&line=N`:
// its payment N back in line; `?page=test`; `?page=send`, see dev-send.ts;
// `&nosend`: 发红包 is off; the home: `?empty`, `?board`, `?cards`, `?real`: as a
// member's really is, realHome below), people's pictures, and a bar to switch what
// the forum would — light or dark, reduced motion.
// Never in app.js.
import {
  CLAIM_REFUSALS,
  type DiscoveryCard,
  forumAvatar,
  MINI_HOP_PATH,
  type MiniClaimInput,
  type MiniExtras,
  type MiniHome,
  type MiniHongbaoResponse,
  type MiniHopInput,
  type MiniLiveMessage,
  type MiniNoticeAdd,
  type MiniNoticeAsk,
  type MiniTestInput,
  type MiniTestView,
  type RegistrationDetail,
} from "@hb/contracts";
import { caseNames, caseOf, claimOf, rosterPage } from "./dev-fixtures";
import { askWho, sendRequest } from "./dev-send";
import { fullLink, SITE } from "./open-link";
import type { LaunchParameters, MiniSdk, MiniSocket, MiniTheme } from "./sdk";

const query = new URLSearchParams(window.location.search);
const picked = query.get("hb");
const real = query.has("real");
let sample = picked ? caseOf(picked) : null;
// `&title=` and `&note=` try a sample with another title or 说明 (`&note=`
// empty: none), `&after=` another 附言, to see how tall the page gets.
if (sample) {
  const title = query.get("title");
  const note = query.get("note");
  if (title !== null) sample.read.activity.title = title;
  if (note !== null) sample.read.activity.beforeInfo = note;
  // `&after=`: the 附言 a claim here shows. `&pay=recipient`: its payment
  // refused, no Credit account (PAYMENT_RESEND_MINUTES to send it again); `&pay=unsent`:
  // past that, 未发出; `&pay=self_payment`, `&pay=validation`: refused for good.
  const after = query.get("after");
  const pay = query.get("pay");
  const claim = sample.claim;
  if ((after !== null || pay) && claim)
    sample.claim = (password) => {
      const result = claim(password);
      if (result.result !== "claimed") return result;
      if (after !== null) result.claim.afterClaimInfo = after;
      if (result.claim.payment && (pay === "recipient" || pay === "unsent"))
        result.claim.payment = {
          ...result.claim.payment,
          status: pay === "recipient" ? "attention" : "failed",
          reason: "recipient",
          ...(pay === "recipient"
            ? { resendUntil: new Date(Date.now() + 15 * 60_000).toISOString() }
            : {}),
        };
      if (result.claim.payment && pay && CLAIM_REFUSALS.includes(pay))
        result.claim.payment = {
          ...result.claim.payment,
          status: "failed",
          reason: pay,
        };
      return result;
    };
}
// `&opens=<s>` (the `scheduled` sample): it opens that many seconds from
// now, `&late=<s>` that much later still (红包站 paused), and the live
// channel says so then; with `&nolive` there is none, so only the page's
// own reads see it.
const opens = query.get("opens");
const opensAt = opens === null ? null : Date.now() + Number(opens) * 1000;
const openedAt = (opensAt ?? 0) + Number(query.get("late") ?? 0) * 1000;
// `&drawn=<s>` (the `draw` sample): drawn that many seconds from now, and
// one who signed up here has won. The live channel brings the draw alone.
const drawnAt = query.has("drawn")
  ? Date.now() + Number(query.get("drawn")) * 1000
  : null;
let signedUp: RegistrationDetail | null = null;
if (sample?.claim && drawnAt !== null) {
  const signUp = sample.claim;
  sample.claim = (password) => {
    const result = signUp(password);
    if ("registration" in result) signedUp = result.registration;
    return result;
  };
}
function drawn(read: MiniHongbaoResponse): MiniHongbaoResponse {
  const { activity } = read;
  if (!activity.draw) return read;
  return {
    ...read,
    activity: {
      ...activity,
      status: "ended",
      draw: { ...activity.draw, state: "completed", winnerCount: 5 },
    },
    participation: {
      claim: null,
      registration: signedUp && {
        ...signedUp,
        status: "won",
        claim: claimOf(activity, "13.28"),
      },
    },
  };
}
function readNow() {
  if (!sample) return null;
  if (drawnAt !== null && Date.now() >= drawnAt) return drawn(sample.read);
  const { read } = sample;
  if (opensAt === null || read.activity.status !== "draft") return read;
  if (Date.now() < openedAt)
    return {
      ...read,
      activity: {
        ...read.activity,
        scheduledOpenAt: new Date(opensAt).toISOString(),
      },
    };
  const { scheduledOpenAt: _, ...activity } = read.activity;
  return {
    ...read,
    activity: {
      ...activity,
      status: "active" as const,
      openedAt: new Date(openedAt).toISOString(),
      deadlineAt: new Date(openedAt + 3_600_000).toISOString(),
    },
  };
}
// The forum's default light and dark backgrounds and text.
const forum = {
  light: { background: "#ffffff", text: "#222222" },
  dark: { background: "#222222", text: "#dddddd" },
};
const mode = query.get("mode") === "dark" ? "dark" : "light";
let theme: MiniTheme = {
  mode,
  ...forum[mode],
  accent: "#d3282f",
  border: "#dddddd",
  locale: "zh_CN",
  reducedMotion: query.has("reduce"),
  viewport: { width: window.innerWidth, height: window.innerHeight },
};
const listeners = new Set<(theme: MiniTheme) => void>();
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** `?guest`: not signed in to the 社区, which then lets the app reach nothing. */
const guest = query.has("guest");
const denied = () =>
  Object.assign(new Error("Permission denied"), { code: "PERMISSION_DENIED" });
/** `?timeout=N`: the first N reads time out, as the SDK's do (`TIMEOUT`). */
let timeouts = Number(query.get("timeout") ?? 0);
/** Where the last 中转 asked /magic to lead (the `hop` endpoint). */
let hopTarget = "/";

/**
 * A member's picture, as the 社区 lends it (a Blob address): a tile in a
 * colour of their own; every seventh has none.
 */
function picture(id: number) {
  if (id % 7 === 3) return null;
  const hue = (id * 47) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 55% 55%)"/><circle cx="48" cy="38" r="18" fill="hsl(${hue} 60% 85%)"/><ellipse cx="48" cy="92" rx="34" ry="28" fill="hsl(${hue} 60% 85%)"/></svg>`;
  return URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
}

/** The live channel: who is watching, a claim now and then. */
function liveSocket(): MiniSocket {
  const handlers = { message: new Set<(value: unknown) => void>() };
  let seq = 1;
  let viewers = 3;
  const send = (message: MiniLiveMessage) => {
    for (const handler of handlers.message) handler(message);
  };
  const timer = window.setInterval(() => {
    viewers += Math.random() < 0.5 ? 1 : -1;
    seq += 1;
    send({ type: "viewers", count: Math.max(2, viewers), seq });
  }, 4000);
  if (query.has("viewers")) viewers = Number(query.get("viewers"));
  queueMicrotask(() => send({ type: "viewers", count: viewers, seq }));
  // `&line=N`: their payment N back, moving up two a second.
  let ahead = Number(query.get("line") ?? 0);
  const line = query.has("line")
    ? window.setInterval(() => {
        ahead = Math.max(0, ahead - 2);
        send({ type: "place", ahead });
      }, 1000)
    : undefined;
  // `&opens=`: its opening pushed as it happens, as the 红包's object does.
  const opening =
    opensAt === null
      ? undefined
      : window.setTimeout(
          () => {
            const read = readNow();
            seq += 1;
            if (read) send({ type: "activity", activity: read.activity, seq });
          },
          Math.max(0, openedAt - Date.now()),
        );
  const drawing =
    drawnAt === null || Date.now() >= drawnAt
      ? undefined
      : window.setTimeout(() => {
          const read = readNow();
          seq += 1;
          if (read) send({ type: "activity", activity: read.activity, seq });
        }, drawnAt - Date.now());
  return {
    ready: Promise.resolve(),
    close: async () => {
      window.clearTimeout(drawing);
      window.clearInterval(timer);
      window.clearInterval(line);
      window.clearTimeout(opening);
      return null;
    },
    on: ((event: string, listener: (value: unknown) => void) => {
      if (event === "message") handlers.message.add(listener);
      return () => handlers.message.delete(listener);
    }) as MiniSocket["on"],
  };
}

/** The sample 打赏卡 (`?tip=`): 简洁, 标准, or 标准 with its lists. */
const tipKind = query.get("tip");
let tipChecks = 0;
function tipCard() {
  const list = tipKind === "list";
  return {
    code: "demo23",
    version: 1,
    active: true,
    owner: {
      username: "lafish",
      displayName: "lafish",
      avatarUrl: picture(332940),
    },
    style: tipKind === "simple" ? ("simple" as const) : ("standard" as const),
    palette: "coffee",
    // As 红包站 serves 咖啡, the default (apps/api/src/tips/palettes.ts).
    colors: {
      light: { accent: "#9a5b23", ink: "#7a4515", button: "#9a5b23" },
      dark: { accent: "#e0a066", ink: "#f2c595", button: "#9a5b23" },
    },
    prompt: "觉得有用的话，请我喝杯咖啡",
    amounts: [1, 5, 10, 20].map((n) => ({ amountMinor: n * 100, label: "" })),
    defaultIndex: 2,
    allowOther: true,
    goal:
      tipKind === "standard"
        ? { amountMinor: 30000, reachedMinor: 12600 }
        : null,
    tipperCount: 23,
    recent: list
      ? [
          {
            id: "r1",
            person: { username: "aiko", displayName: "aiko", avatarUrl: null },
            amountMinor: 2000,
            method: "checkout" as const,
            message: "谢谢佬的分享，已经用上了",
            messageHidden: false,
            at: Date.now() - 180_000,
          },
          {
            id: "r2",
            person: null,
            amountMinor: 500,
            method: "checkout" as const,
            message: "路过，支持一下",
            messageHidden: false,
            at: Date.now() - 3_600_000,
          },
          {
            id: "r3",
            person: {
              username: "chen_x",
              displayName: "chen_x",
              avatarUrl: null,
            },
            amountMinor: 1000,
            method: "balance" as const,
            message: "期待下一篇",
            messageHidden: false,
            at: Date.now() - 10_800_000,
          },
        ]
      : null,
    top: list
      ? [
          {
            rank: 1,
            person: { username: "aiko", displayName: "aiko", avatarUrl: null },
            amountMinor: 8500,
          },
          {
            rank: 2,
            person: {
              username: "chen_x",
              displayName: "chen_x",
              avatarUrl: null,
            },
            amountMinor: 4000,
          },
        ]
      : null,
  };
}
function tipOf(
  status: "pending" | "done",
  method: "checkout" | "balance",
  amountMinor: number,
) {
  return {
    id: "tip-demo",
    card: { code: "demo23", name: null },
    direction: "out" as const,
    counterpart: { username: "lafish", displayName: "lafish", avatarUrl: null },
    amountMinor,
    method,
    message: null,
    messageHidden: false,
    status,
    notSentReason: null,
    via: "mini" as const,
    createdAt: Date.now(),
    doneAt: status === "done" ? Date.now() : null,
  };
}
function tipRequest(endpoint: string, options?: { json?: unknown }) {
  if (endpoint === "tip")
    return {
      card: tipCard(),
      viewer: {
        signedIn: true,
        own: false,
        methods: {
          checkout: { available: true, reason: null },
          merchant: null,
          balance: { availableMinor: 3230 },
        },
        passwordFree: true,
        paused: false,
        capEndpoint: null,
      },
      lookOnly: false,
    };
  if (endpoint === "tipCreate") {
    const input = options?.json as {
      method: "checkout" | "balance";
      amount: string;
    };
    const minor = Math.round(Number(input.amount) * 100);
    return input.method === "balance"
      ? { tip: tipOf("done", "balance", minor), payUrl: null }
      : {
          tip: tipOf("pending", "checkout", minor),
          payUrl: "https://credit.linux.do/paying?order_no=demo",
        };
  }
  if (endpoint === "tipCheck") {
    tipChecks += 1;
    return {
      tip: tipOf(tipChecks >= 2 ? "done" : "pending", "checkout", 1000),
      payUrl: null,
    };
  }
  if (endpoint === "tipsHome" && real)
    return {
      known: true,
      cards: [],
      used: 0,
      limit: 3,
      enabled: true,
      recent: {},
      week: { count: 0, people: 0, amountMinor: 0 },
    };
  if (endpoint === "tipsHome") {
    const card = tipCard();
    const { owner: _owner, recent: _recent, top: _top, ...rest } = card;
    return {
      known: true,
      cards: [
        {
          ...rest,
          name: "个人页",
          showRecent: false,
          showTop: false,
          link: { kind: "profile" },
          createdAt: Date.now(),
          updatedAt: Date.now(),
          stoppedAt: null,
          stoppedByAdmin: false,
          stopReason: null,
          week: { count: 6, amountMinor: 5800 },
        },
        // `?cards`: a second one, stopped since.
        ...(query.has("cards")
          ? [
              {
                ...rest,
                code: "demo24",
                active: false,
                name: "去年的教程合集",
                showRecent: false,
                showTop: false,
                link: { kind: "profile" },
                createdAt: Date.now(),
                updatedAt: Date.now(),
                stoppedAt: Date.now(),
                stoppedByAdmin: false,
                stopReason: null,
                week: { count: 2, amountMinor: 1500 },
              },
            ]
          : []),
      ],
      used: 1,
      limit: 3,
      enabled: true,
      // Its last tips, for its page: two people and a guest.
      recent: {
        [card.code]: [
          {
            ...tipOf("done", "balance", 1000),
            id: "tip-1",
            direction: "in" as const,
            counterpart: {
              username: "alice",
              displayName: "alice",
              avatarUrl: picture(1),
            },
            message: "整理得很清楚，谢谢",
          },
          {
            ...tipOf("done", "checkout", 500),
            id: "tip-2",
            direction: "in" as const,
            counterpart: null,
          },
          {
            ...tipOf("done", "checkout", 2000),
            id: "tip-3",
            direction: "in" as const,
            counterpart: {
              username: "chen_x",
              displayName: "chen_x",
              avatarUrl: picture(2),
            },
            message: "下次还来",
          },
        ],
      },
      week: query.has("cards")
        ? { count: 8, people: 5, amountMinor: 7300 }
        : { count: 6, people: 4, amountMinor: 5800 },
    };
  }
  return null;
}

// 公告 and 微通知 (extras.tsx), 首页 (home.tsx) and 测试页
// (test-page.tsx): permits kept here for the run.
const permits: MiniTestView["permits"] = [];
const sentTests: MiniTestView["sent"] = [];
const setFor = new Set<string>();
function extras(place: string): MiniExtras {
  const ready = permits.filter(({ state }) => state === "ready");
  const free = ready.filter(({ reservedFor }) => reservedFor === null);
  const kept = ready.filter(
    ({ reservedFor }) => reservedFor === "square",
  ).length;
  const ask = (
    what: MiniNoticeAsk["for"],
    title: string,
    button: string,
    done: string,
  ): MiniNoticeAsk => ({
    for: what,
    template: "message",
    reason: title,
    title,
    button,
    done,
    on: "id" in what && setFor.has(what.kind),
  });
  const activity = sample?.read.activity;
  const id = activity?.id ?? "";
  return {
    notices: real
      ? null
      : {
          ready: query.has("full") ? 500 : ready.length,
          free: query.has("full") ? 480 : free.length,
          soonest: ready[0]?.expiresAt ?? null,
          // `&full`: the most one may keep, as 红包站 says it.
          asks:
            place === "home" && query.has("full")
              ? [
                  {
                    ...ask(
                      { kind: "square" },
                      "",
                      "增加 1 条",
                      "红包广场有新红包时通知你（已预留 20 条）。红包广场最多预留 20 条，用掉一些后才能再加。",
                    ),
                    on: true,
                  },
                  {
                    ...ask(
                      { kind: "any" },
                      "",
                      "增加 1 条",
                      "可用的微通知（480 条）。每人最多 500 条微通知，已经加满了，收到通知用掉一些后才能再增加。",
                    ),
                    on: true,
                  },
                ]
              : place === "home"
                ? [
                    ask(
                      { kind: "square" },
                      `红包广场有新红包时通知你${kept ? `（已预留 ${kept} 条）` : ""}`,
                      "增加 1 条",
                      "",
                    ),
                    ask(
                      { kind: "any" },
                      `可用的微通知（${free.length} 条）`,
                      "增加 1 条",
                      "",
                    ),
                  ]
                : activity?.status === "draft"
                  ? [
                      ask(
                        { kind: "opening", id },
                        "红包开放时通知你",
                        "开放时通知我",
                        "已预留 1 条微通知，开放时私信你",
                      ),
                    ]
                  : activity?.draw
                    ? [
                        ask(
                          { kind: "draw", id },
                          "中奖了就私信你",
                          "中奖了告诉我",
                          "中奖了会用微通知私信你",
                        ),
                      ]
                    : [],
        },
    board: query.has("board")
      ? [
          {
            id: "b1",
            text: "加注上线了：红包开着的时候，谁都能往里加钱。小程序里还不能加，要到红包站。",
            button: { label: "去红包站看看", to: "/square" },
          },
        ]
      : [],
    send: !query.has("nosend"),
    tester: true,
  };
}
/**
 * 增加微通知 (`?page=notice&for=square|any|opening|draw`, `&n=` how many in
 * all): `&closed` none can be added, `&off` 微通知 is off, `&practice` as on
 * Stage, `&deny=` the 社区's no by its code, `&lose=` how many times 红包站
 * does not answer as one is given to it.
 */
function noticeAdd(): MiniNoticeAdd | null {
  if (query.has("off")) return null;
  const what = query.get("for") ?? "any";
  const title = sample?.read.activity.title ?? "周末红包";
  const kept = permits.filter(({ reservedFor }) => reservedFor === what).length;
  const missing = Math.max(0, Number(query.get("n") ?? 1) - kept);
  const practice = query.has("practice");
  const told =
    what === "opening"
      ? `“${title}”开放时，社区会私信你，用 1 条。`
      : what === "square"
        ? "红包广场有新红包时，社区会私信你，每个新红包用 1 条。"
        : "你等的红包开放、红包广场有新红包、参加的开奖中奖时，社区会私信你，每次用 1 条。";
  const none = (status: string, enough: string | null): MiniNoticeAdd => ({
    title: "增加微通知",
    lines: [told],
    status,
    missing: 0,
    enough,
    ask: null,
    practice,
  });
  if (query.has("closed"))
    return none(`“${title}”已经开放了，不用再等通知。`, null);
  if (what === "opening" && kept)
    return none("已预留 1 条", "预留好了，可以关掉这一页了。");
  return {
    title: "增加微通知",
    lines: [
      told,
      "每条能让社区私信你一次，30 天内有效。",
      practice
        ? "这里是练习：点一次直接增加 1 条，社区不会弹窗，也不会真的私信你。"
        : "点下面的按钮，社区会弹窗问你，同意一次增加 1 条。",
    ],
    status: [kept && `已预留 ${kept} 条`, missing && `还差 ${missing} 条`]
      .filter(Boolean)
      .join("，"),
    missing,
    enough: missing ? null : "预留好了，可以关掉这一页了。",
    ask: {
      for: { kind: what } as MiniNoticeAsk["for"],
      template: "message",
      reason: "红包广场有新红包时通知你",
      title: "",
      button: missing ? "增加 1 条" : "再加 1 条",
      done: "",
      on: false,
    },
    practice,
  };
}
let losing = Number(query.get("lose") ?? 0);
const homeSamples = new Map<string, NonNullable<typeof sample>>();
/**
 * `?real`: five 红包 taken, four of them 代码判定, all over; nothing in
 * 红包广场, no 打赏卡, 微通知 off. Each opens as it was left, taken.
 */
function realHome(): MiniHome {
  const taken = [
    ["code", "矿洞夺宝 · 多人试玩", "12.40"],
    ["code", "猜数字，越接近领得越多", "3.20"],
    ["password", "周末红包", "6.66"],
    ["code", "一起找出图里的二十只猫", "0.88"],
    ["code", "代码判定试玩第三场", "5.00"],
  ] as const;
  const items = taken.flatMap(([name, title, amount], index) => {
    const one = caseOf(name);
    if (!one) return [];
    const activity = {
      ...one.read.activity,
      id: `33333333-2222-4333-8444-55555555550${index}`,
      title,
      status: "ended" as const,
    };
    const claim = {
      ...claimOf(activity, amount),
      claimedAt: new Date(
        Date.now() - (index * 26 + 3) * 3_600_000,
      ).toISOString(),
      ...(name === "code"
        ? { judge: { input: "C7", message: "挖到了一块金子。", attempt: 3 } }
        : { sourcePassword: "你好社区朋友" }),
    };
    if (claim.payment) claim.payment.status = "confirmed";
    homeSamples.set(activity.id, {
      read: {
        ...one.read,
        activity,
        participation: { claim, registration: null },
      },
    });
    return [{ kind: "claim" as const, claim: { ...claim, activity } }];
  });
  return { joined: { items, total: items.length }, square: [] };
}
const sampleOf = (id: string) =>
  caseNames.map(caseOf).find((one) => one?.read.activity.id === id) ?? null;
function home(): MiniHome {
  if (real) return realHome();
  // Someone else's but for the last, one of them with a long name.
  const people = ["阿离", "七七不想上班只想睡觉", "BigFish"];
  const cards = (["password", "draw", "code", "scheduled"] as const)
    .map((name) => caseOf(name)?.read.activity)
    .filter((activity) => activity !== undefined)
    .map((activity, index) => {
      const displayName = people[index];
      return displayName
        ? {
            ...activity,
            author: {
              id: `author-${index}`,
              username: `user${index}`,
              displayName,
              avatarUrl: forumAvatar(String(1000 + index)),
            },
          }
        : activity;
    });
  const joined = (["direct", "fish"] as const).flatMap((name) => {
    const one = caseOf(name);
    const result = one?.claim?.(undefined);
    return one && result?.result === "claimed"
      ? [
          {
            kind: "claim" as const,
            claim: { ...result.claim, activity: one.read.activity },
          },
        ]
      : [];
  });
  return {
    joined: query.has("empty")
      ? { items: [], total: 0 }
      : {
          items: joined as unknown as MiniHome["joined"]["items"],
          total: 12,
        },
    square: query.has("empty")
      ? []
      : cards.map(
          (activity) =>
            ({ ...activity, myClaim: null }) as unknown as DiscoveryCard,
        ),
  };
}
function testView(): MiniTestView {
  return {
    version: "0.4.0",
    channel: "sandbox",
    noticesOn: false,
    permits: [...permits].reverse(),
    sent: [...sentTests].reverse(),
  };
}
function noticeRequest(
  endpoint: string,
  options?: { query?: Record<string, string>; json?: unknown },
) {
  if (endpoint === "home") return home();
  const place = options?.query?.place ?? "home";
  const answer = () =>
    place === "notice"
      ? { ...extras("home"), add: noticeAdd() }
      : extras(place);
  if (endpoint === "extras") return answer();
  if (endpoint === "permit") {
    if (losing > 0) {
      losing -= 1;
      throw Object.assign(new Error("Timed out"), { code: "TIMEOUT" });
    }
    const input = options?.json as {
      expiresAt?: number;
      for: { kind: string };
    };
    permits.push({
      id: `p${permits.length + 1}`,
      state: "ready",
      reservedFor: input.for.kind === "any" ? null : input.for.kind,
      lastCode: null,
      createdAt: Date.now(),
      expiresAt: input.expiresAt ?? Date.now() + 30 * 86_400_000,
    });
    setFor.add(input.for.kind);
    return answer();
  }
  if (endpoint !== "test") return null;
  const input = options?.json as MiniTestInput;
  if (input.action === "read") return testView();
  const permit = permits.find(({ id }) => id === input.permitId);
  if (permit) permit.state = "used";
  sentTests.push({
    id: `n${sentTests.length + 1}`,
    subject: input.title,
    status: input.delaySeconds ? "queued" : "sent",
    reason: null,
    createdAt: Date.now(),
    sentAt: input.delaySeconds ? null : Date.now(),
  });
  return {
    ...testView(),
    ...(input.delaySeconds ? {} : { answer: { status: 202, code: null } }),
  };
}

const sdk: MiniSdk = {
  ready: Promise.resolve(),
  permissions: { has: () => true },
  lifecycle: {
    ready: async () => console.info("[stand-in SDK] lifecycle.ready()"),
  },
  theme: {
    get: async () => theme,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
  launch: {
    getParameters: async (): Promise<LaunchParameters> => {
      const result: Record<string, string[]> = {};
      for (const key of new Set(query.keys())) result[key] = query.getAll(key);
      // The forum link carries the 红包's id; here the sample's.
      if (sample) result.hb = [sample.read.activity.id];
      return { query: result, hash: window.location.hash.slice(1) };
    },
  },
  user: {
    getCurrent: async (options) => {
      askWho(options);
      return guest
        ? null
        : {
            id: 332940,
            username: "lafish",
            name: "lafish",
            initials: "L",
            trustLevel: 2,
            avatarUrl: picture(332940),
          };
    },
    getById: async (id) => {
      await wait(150 + Math.random() * 300);
      return {
        id,
        username: `user${id}`,
        name: `user${id}`,
        initials: "U",
        trustLevel: 1,
        avatarUrl: picture(id),
      };
    },
  },
  http: {
    request: async (endpoint, options) => {
      if (guest) throw denied();
      await wait(endpoint === "claim" ? 900 : 500);
      if (timeouts > 0 && endpoint !== "claim") {
        timeouts -= 1;
        throw Object.assign(new Error("Timed out"), { code: "TIMEOUT" });
      }
      // 中转 (open-link.tsx): where /magic leads next.
      if (endpoint === "hop") {
        hopTarget = (options?.json as MiniHopInput | undefined)?.to ?? "/";
        return { status: 200, headers: {}, body: { ok: true } };
      }
      // 打赏 (`?tip=simple|standard|list`): a sample card and its tips.
      const tipAnswer = tipRequest(endpoint, options);
      if (tipAnswer) return { status: 200, headers: {}, body: tipAnswer };
      const noticeAnswer = noticeRequest(endpoint, options);
      if (noticeAnswer) return { status: 200, headers: {}, body: noticeAnswer };
      const sendAnswer = sendRequest(endpoint, options);
      if (sendAnswer) return { headers: {}, ...sendAnswer };
      // One opened from the home: its own sample, kept as it was left.
      const opened = options?.query?.id;
      if (!picked && opened) {
        const known = homeSamples.get(opened) ?? sampleOf(opened);
        if (known) homeSamples.set(opened, known);
        sample = known;
      }
      if (!sample)
        return {
          status: 404,
          headers: {},
          body: {
            error: { code: "ACTIVITY_NOT_FOUND", message: "未找到红包" },
          },
        };
      if (endpoint === "hongbao") {
        // How often the page reads it (`__hbReads`), for the timed sample.
        const counted = globalThis as { __hbReads?: number };
        counted.__hbReads = (counted.__hbReads ?? 0) + 1;
        return { status: 200, headers: {}, body: readNow() };
      }
      if (endpoint === "roster")
        return {
          status: 200,
          headers: {},
          body: rosterPage(
            options?.query?.kind === "registrations"
              ? "registrations"
              : "claims",
            options?.query?.cursor,
            query.has("king"),
          ),
        };
      const input = options?.json as MiniClaimInput;
      // A first-timer: an account from the forum's name, unless it is taken.
      if (!sample.read.known && (!input.forumUser || picked === "taken"))
        return {
          status: 403,
          headers: {},
          body: {
            error: {
              code: "SIGN_IN_FIRST",
              message:
                "这个用户名在红包站对应的是另一个账号，请先到红包站登录一次。",
            },
          },
        };
      return {
        status: 200,
        headers: {},
        body: sample.claim?.(input.password) ?? { result: "ended" },
      };
    },
  },
  webSocket: {
    connect: async () => {
      // `&nolive`: the 社区 gives no connection (too many, say).
      if (guest || query.has("nolive")) throw denied();
      return liveSocket();
    },
  },
  clipboard: {
    writeText: async (text) => {
      await navigator.clipboard?.writeText(text);
      return null;
    },
  },
  // The 社区 keeps these per app; here in this browser's own.
  localStorage: {
    getItem: async (key) => window.localStorage.getItem(`mini:${key}`),
    setItem: async (key, value) => {
      window.localStorage.setItem(`mini:${key}`, value);
      return null;
    },
    removeItem: async (key) => {
      window.localStorage.removeItem(`mini:${key}`);
      return null;
    },
  },
  notifications: {
    request: async (_template, { reason }) => {
      await wait(200);
      const no = query.get("deny");
      if (no) throw Object.assign(new Error("Refused"), { code: no });
      if (!window.confirm(`允许“红包”给你发一条通知？\n${reason}`))
        throw Object.assign(new Error("Cancelled"), {
          code: "USER_CANCELLED",
        });
      return {
        mode: "backend",
        token: `dev-${Math.random()}`,
        expiresAt: Date.now() + 30 * 86_400_000,
        deliveryUrl: "https://linux.do/mini-app-api/notification-deliveries",
      };
    },
  },
  // As the 社区 since its kit of 2026-11-08: only manifest.json's exact
  // links. /magic itself is 红包站's (a session there): here it leads on at once.
  links: {
    open: async (url) => {
      if (url !== `${SITE}${MINI_HOP_PATH}`)
        throw Object.assign(new Error("Link not allowed"), {
          code: "LINK_NOT_ALLOWED",
        });
      if (!window.confirm(`打开 ${url}？\n（替身：直接去 ${hopTarget}）`))
        throw Object.assign(new Error("Cancelled"), {
          code: "USER_CANCELLED",
        });
      window.open(fullLink(hopTarget), "_blank", "noopener,noreferrer");
      return null;
    },
  },
};
(globalThis as { miniApp?: MiniSdk }).miniApp = sdk;

function set(next: Partial<MiniTheme>) {
  theme = { ...theme, ...(next.mode && forum[next.mode]), ...next };
  for (const listener of listeners) listener(theme);
  paint();
}

const bar = document.getElementById("dev-bar");
function paint() {
  if (!bar) return;
  const pick = document.createElement("select");
  pick.setAttribute("aria-label", "示例红包");
  for (const name of ["", ...caseNames]) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name || "没有红包";
    option.selected = name === (picked ?? "");
    pick.append(option);
  }
  pick.addEventListener("change", () => {
    if (pick.value) query.set("hb", pick.value);
    else query.delete("hb");
    window.location.search = query.toString();
  });
  bar.replaceChildren(
    pick,
    ...[
      [
        theme.mode === "dark" ? "切到浅色" : "切到深色",
        () => set({ mode: theme.mode === "dark" ? "light" : "dark" }),
      ],
      [
        theme.reducedMotion ? "恢复动画" : "减少动画",
        () => set({ reducedMotion: !theme.reducedMotion }),
      ],
    ].map(([label, action]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label as string;
      button.addEventListener("click", action as () => void);
      return button;
    }),
  );
}
paint();

await import("./main");
