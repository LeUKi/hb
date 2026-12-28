import {
  FORUM_FRAME_MIN,
  formatCount,
  formatWholeAmount,
  forumAvatar,
  type Tip,
  type TipCard,
} from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, RotateCcw } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { tipCardHeight, tipForumEmbed } from "@/components/tips/embed";
import {
  previewOf,
  type TipCardActions,
  TipCardView,
} from "@/components/tips/tip-card";
import { Button } from "@/components/ui/button";
import { radius, Squircle } from "@/components/ui/squircle";
import { cn } from "@/lib/cn";
import {
  checkTip,
  createTip,
  HongbaoError,
  type MiniTipView,
  readTip,
  readTipsHome,
} from "./api";
import { Block, RowSheen, rowsClass, Sheen } from "./block";
import { OpenLink, openOnSite } from "./open-link";
import type { MiniSdk } from "./sdk";

// 打赏 in the 社区 (docs/tip-design.md §5, §7): a card (`?tip=<卡号>`), and
// on the app's home (home.tsx) one's own cards. Everyone here is known by the 社区:
// someone not signed in sees no card, only that they need to sign in.

/** Not signed in to the 社区: nothing of the card, only what to do. */
function SignInForTips() {
  return (
    <div className="mx-auto grid min-h-[76px] max-w-[460px] content-center justify-items-center gap-1 rounded-[22px] border border-dashed border-line px-4 py-3 text-center">
      <b className="text-[14.5px] font-semibold text-ink">
        登录社区后才能使用小程序
      </b>
      <span className="text-xs text-ink-3">登录以后刷新这一页就能看到</span>
    </div>
  );
}

/**
 * Not read: why, and 再试一次 unless trying again cannot help. Card-sized,
 * so it fits a 简洁 card's embed (2026-11-05: a timeout left only words).
 */
function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="mx-auto grid min-h-[76px] max-w-[460px] content-center justify-items-center gap-1.5 px-4 py-2 text-center">
      <p className="text-sm text-ink-2">{text}</p>
      {retry && (
        <Button variant="secondary" size="sm" onClick={retry}>
          <RotateCcw aria-hidden="true" />
          再试一次
        </Button>
      )}
    </div>
  );
}

export async function copy(sdk: MiniSdk, text: string) {
  try {
    await sdk.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The 社区 shows at least 320 under its bar (FORUM_FRAME_MIN), however
 * short the card: the page fills that, so no strip of the 社区's own
 * colour shows under it; whatever is shown sits at the top, the room
 * under it left empty (the user, 2026-11-05: centred looked odd).
 */
function InFrame({ children }: { children: ReactNode }) {
  return <div style={{ minHeight: FORUM_FRAME_MIN }}>{children}</div>;
}

/** A 打赏卡 embedded in a post or in 关于我. */
export function TipScreen({ sdk, code }: { sdk: MiniSdk; code: string }) {
  const [guest, setGuest] = useState<boolean | null>(null);
  const [view, setView] = useState<MiniTipView | null>(null);
  const [problem, setProblem] = useState<{
    text: string;
    gone: boolean;
  } | null>(null);
  const load = useCallback(() => {
    setProblem(null);
    return readTip(sdk, code).then(setView, (error: unknown) => {
      const gone = error instanceof HongbaoError && error.status === 404;
      setProblem({
        text: gone
          ? "这张打赏卡不在了。"
          : error instanceof Error
            ? error.message
            : "打赏卡没有读出来。",
        gone,
      });
    });
  }, [sdk, code]);
  useEffect(() => {
    void sdk.user.getCurrent().then(
      (user) => {
        setGuest(user === null);
        if (user) void load();
      },
      () => setGuest(true),
    );
  }, [sdk, load]);
  const actions = useMemo<TipCardActions>(
    () => ({
      deliver: "open",
      // Credit 站's cashier, through 红包站's 中转 (open-link.tsx).
      open: (url) => openOnSite(sdk, url),
      create: async (input) => {
        if (view?.lookOnly)
          throw new HongbaoError(
            403,
            "LOOK_ONLY",
            "沙箱里只能看，正式版上线后才能打赏。",
          );
        const user = await sdk.user.getCurrent().catch(() => null);
        return createTip(sdk, code, {
          ...input,
          ...(user
            ? { forumUser: { username: user.username, name: user.name } }
            : {}),
        });
      },
      check: (tipId) => checkTip(sdk, code, tipId),
    }),
    [sdk, code, view?.lookOnly],
  );
  if (guest)
    return (
      <InFrame>
        <div className="p-2">
          <SignInForTips />
        </div>
      </InFrame>
    );
  if (problem)
    return (
      <InFrame>
        <Problem
          text={problem.text}
          retry={problem.gone ? undefined : () => void load()}
        />
      </InFrame>
    );
  if (!view)
    return (
      <InFrame>
        <div className="p-2">
          <div className="loading-sheen mx-auto h-[76px] max-w-[460px] rounded-[22px] bg-fill" />
        </div>
      </InFrame>
    );
  // 6 at the sides: a card at its narrowest (288) fills the 300 of 关于我
  // without scrolling; 8 above and below, as 红包站's embed code allows
  // for (tipForumEmbed, 2026-11-05).
  return (
    <InFrame>
      <div className="overflow-x-auto px-1.5 py-2">
        <TipCardView
          card={view.card}
          viewer={view.viewer}
          actions={actions}
          onChanged={() => void load()}
        />
      </div>
    </InFrame>
  );
}

const styleName = { simple: "简洁", standard: "标准" } as const;

export function useTipsHome(sdk: MiniSdk) {
  return useQuery({
    queryKey: ["mini-tips"],
    queryFn: () => readTipsHome(sdk),
    // Back from another page a moment later: as it was.
    staleTime: 15_000,
  });
}

/** What came in within the last 7 days: "近 7 天 6 次 · 58 LDC". */
const weekLine = (week: TipCard["week"], all = "") =>
  `近 7 天${all} ${formatCount(week.count)} 次 · ${formatWholeAmount(week.amountMinor)} LDC`;

/**
 * 我的打赏, a block of the home: one's own cards, each opening to its last
 * tips. Making and changing them is on 红包站.
 */
export function MyTips({
  sdk,
  tips: { data, error, refetch },
  expected,
  onOpen,
}: {
  sdk: MiniSdk;
  tips: ReturnType<typeof useTipsHome>;
  /** How many cards there most likely are, while they are read. */
  expected: number;
  onOpen: (code: string) => void;
}) {
  const cards = data?.cards ?? [];
  // All of them together, unless the only one's own line says as much.
  const only = cards.length === 1 ? cards[0] : undefined;
  const week =
    cards.length && data?.week?.count !== only?.week.count
      ? data?.week
      : undefined;
  const none = (
    <div className="grid justify-items-start gap-2.5">
      <p className="text-sm text-ink-2">
        做一张打赏卡，贴在帖子末尾或个人页，别人点一下就能打赏你。
      </p>
      <OpenLink sdk={sdk} to="/tips" label="去红包站做一张" />
    </div>
  );
  return (
    <Block
      title="我的打赏"
      aside={
        cards.length ? (
          <OpenLink sdk={sdk} to="/tips" label="管理" aside />
        ) : null
      }
    >
      {error && !data ? (
        <div className="grid justify-items-start gap-2.5 text-sm text-ink-2">
          <p role="alert">{error.message}</p>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            <RotateCcw aria-hidden="true" />
            再试一次
          </Button>
        </div>
      ) : !data && expected ? (
        <div className={rowsClass}>
          {Array.from({ length: expected }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: they are all alike
            <RowSheen key={row} />
          ))}
        </div>
      ) : !data ? (
        <Sheen>{none}</Sheen>
      ) : !cards.length ? (
        none
      ) : (
        <>
          {week && (
            <p className="text-sm text-ink-2">{weekLine(week, "一共")}</p>
          )}
          <ul className={cn(rowsClass, "arrive-rows")}>
            {cards.map((item) => (
              <li key={item.code}>
                <Squircle radius={radius.row}>
                  <button
                    type="button"
                    onClick={() => onOpen(item.code)}
                    className="press flex h-16 w-full items-center gap-3 px-2 text-left hover:bg-fill-2"
                  >
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-base font-medium text-ink">
                        {item.name}
                      </span>
                      <span className="truncate text-xs text-ink-3">
                        {item.active ? "" : "已停用 · "}
                        {weekLine(item.week)}
                      </span>
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-ink-3"
                    />
                  </button>
                </Squircle>
              </li>
            ))}
          </ul>
        </>
      )}
    </Block>
  );
}

export function CopyButton({
  sdk,
  text,
  label,
  main = false,
}: {
  sdk: MiniSdk;
  text: string;
  label: string;
  /** The page's main button. */
  main?: boolean;
}) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  return (
    <Button
      variant={main ? "primary" : "secondary"}
      size={main ? "md" : "sm"}
      className="justify-self-start"
      onClick={() =>
        void copy(sdk, text).then((done) => {
          setState(done ? "done" : "failed");
          window.setTimeout(() => setState("idle"), 1600);
        })
      }
    >
      {state === "done" ? "已复制" : state === "failed" ? "没复制上" : label}
    </Button>
  );
}

/** One of their cards, opened on the home: what the home read of it. */
export function CardPage({
  sdk,
  code,
  onBack,
}: {
  sdk: MiniSdk;
  code: string;
  onBack: () => void;
}) {
  const { data } = useTipsHome(sdk);
  const found = data?.cards.find((card) => card.code === code);
  // Gone from the list meanwhile: as it was, until they go back.
  const [kept, setKept] = useState(found);
  if (found && found !== kept) setKept(found);
  const card = found ?? kept;
  return (
    card && (
      <CardDetail
        sdk={sdk}
        card={card}
        recent={data?.recent[code] ?? []}
        onBack={onBack}
      />
    )
  );
}

/** One card: back to the home at the top left. */
function CardDetail({
  sdk,
  card,
  recent,
  onBack,
}: {
  sdk: MiniSdk;
  card: TipCard;
  /** Its last tips, newest first (红包站 sends a few). */
  recent: Tip[];
  onBack: () => void;
}) {
  const [owner, setOwner] = useState({
    username: "",
    displayName: "",
    avatarUrl: null as string | null,
  });
  useEffect(() => {
    void sdk.user.getCurrent().then((user) => {
      if (user)
        setOwner({
          username: user.username,
          displayName: user.name || user.username,
          // By their 社区 id, as 红包站 names people here (avatars.ts): the
          // 社区's own address for it is no name, and drew only a letter.
          avatarUrl: forumAvatar(String(user.id)),
        });
    });
  }, [sdk]);
  const preview = previewOf(card, owner);
  // The card itself, with who tipped on it: the preview knows of nobody and
  // would say 还没有人打赏 over the very list below. Not read: the
  // preview after all, without its lists.
  const shown = useQuery({
    queryKey: ["mini-tip-card", card.code, card.version],
    queryFn: () => readTip(sdk, card.code),
    staleTime: 15_000,
  });
  return (
    <div className="hb-mini-page mx-auto grid max-w-[36rem] gap-3 px-4 pt-3 pb-8">
      <button
        type="button"
        onClick={onBack}
        className="justify-self-start py-1 text-sm text-ink-2"
      >
        ‹ 首页
      </button>
      <div className="flex items-baseline justify-between gap-3">
        <b className="truncate text-base text-ink">{card.name}</b>
        <span className="shrink-0 text-xs text-ink-3">
          {styleName[card.style]}
          {card.goal
            ? ` · 目标 ${formatWholeAmount(card.goal.amountMinor)} LDC`
            : ""}
        </span>
      </div>
      <div className="overflow-x-auto">
        {shown.isPending ? (
          <Sheen>
            <TipCardView card={preview} viewer={null} />
          </Sheen>
        ) : (
          <TipCardView
            card={shown.data?.card ?? previewOf(card, owner, false)}
            viewer={null}
          />
        )}
      </div>
      <CopyButton
        sdk={sdk}
        text={tipForumEmbed(
          card.code,
          owner.displayName || owner.username,
          tipCardHeight(preview),
        )}
        label="复制嵌入代码"
      />
      <div className="flex items-baseline justify-between gap-3 text-xs text-ink-3">
        <span>最近收到的</span>
        <span>
          近 7 天 {formatCount(card.week.count)} 次 ·{" "}
          {formatWholeAmount(card.week.amountMinor)} LDC
        </span>
      </div>
      {recent.length === 0 ? (
        <p className="text-sm text-ink-3">还没有人打赏过这张卡。</p>
      ) : (
        <ul className="grid gap-1">
          {recent.map((tip) => (
            <li key={tip.id} className="flex items-center gap-2 text-sm">
              <span className="max-w-[35%] shrink-0 truncate font-semibold">
                {tip.counterpart?.displayName ?? "游客"}
              </span>
              <span className="min-w-0 flex-1 truncate text-ink-2">
                {tip.messageHidden ? "留言已隐藏" : tip.message}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">
                {formatWholeAmount(tip.amountMinor)}{" "}
                {tip.method === "balance" ? "🐟" : "LDC"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
