import type {
  MiniBoardItem,
  MiniBoardPlace,
  MiniExtras,
  MiniNoticeAsk,
  MiniPermitInput,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Bell, BellRing, Megaphone } from "lucide-react";
import { useState } from "react";
import { Button } from "../../web/src/components/ui/button";
import { MorphLabel } from "../../web/src/components/ui/morph-label";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { haptic } from "../../web/src/lib/haptics";
import { HongbaoError, keepPermit, readExtras } from "./api";
import { Block } from "./block";
import { OpenLink } from "./open-link";
import type { MiniSdk, NoticePermit } from "./sdk";

// What 红包站 adds to a page of the app (docs/mini-app-design.md §11): 公告,
// which may lead to 红包站, and 微通知 — each press asks the 社区 once
// and gets one message's permit, which 红包站 keeps and later spends.

export type ExtrasSource = {
  extras: MiniExtras | undefined;
  /** Read, or not to be had. */
  settled: boolean;
  /** After a permit was kept: what 红包站 says now. */
  took: (next: MiniExtras) => void;
};

/** Read once beside the page, and again when `stage` says it is another. */
export function useExtras(
  sdk: MiniSdk,
  place: MiniBoardPlace,
  id: string | null,
  stage: string,
  enabled: boolean,
): ExtrasSource {
  const client = useQueryClient();
  const queryKey = ["mini-extras", place, id, stage];
  const { data, isPending } = useQuery({
    queryKey,
    queryFn: () => readExtras(sdk, place, id),
    enabled,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  return {
    extras: data,
    settled: !isPending,
    took: (next) => {
      client.setQueryData(queryKey, next);
      // The home says how many messages are left: read again once back on it.
      if (place !== "home")
        void client.invalidateQueries({
          queryKey: ["mini-extras", "home"],
          refetchType: "none",
        });
    },
  };
}

export const canAsk = (sdk: MiniSdk) =>
  sdk.permissions.has("notifications") && Boolean(sdk.notifications);

export const codeOf = (error: unknown) =>
  (error as { code?: string } | null)?.code ?? "UNKNOWN";

/**
 * Asks the 社区 for one message's permit. Called straight from a press: the
 * 社区 takes it only while the person is acting.
 */
export function askPermit(
  sdk: MiniSdk,
  ask: Pick<MiniNoticeAsk, "template" | "reason">,
): Promise<NoticePermit> {
  if (!sdk.notifications)
    return Promise.reject(
      Object.assign(new Error("这个版本的社区还不能发通知。"), {
        code: "UNSUPPORTED",
      }),
    );
  return sdk.notifications.request(ask.template, {
    mode: "backend",
    reason: ask.reason,
  });
}

/** The name a first-timer's account takes. */
export async function forumName(sdk: MiniSdk) {
  const user = await sdk.user.getCurrent().catch(() => null);
  return user
    ? { forumUser: { username: user.username, name: user.name } }
    : {};
}

/** A permit as 红包站 takes it. */
export const permitInput = async (
  sdk: MiniSdk,
  ask: Pick<MiniNoticeAsk, "template" | "for">,
  permit: NoticePermit,
): Promise<MiniPermitInput> => ({
  template: ask.template,
  token: permit.token,
  deliveryUrl: permit.deliveryUrl,
  expiresAt: permit.expiresAt,
  for: ask.for,
  ...(await forumName(sdk)),
});

/** Gives a permit to 红包站. */
export const handOver = async (
  sdk: MiniSdk,
  place: MiniBoardPlace,
  id: string | null,
  ask: Pick<MiniNoticeAsk, "template" | "for">,
  permit: NoticePermit,
) => keepPermit(sdk, place, id, await permitInput(sdk, ask, permit));

/** Refusals that trying again does not change. */
const NOT_THIS_VERSION = "这个版本还不能增加微通知，正式版才可以。";
const REFUSED: Record<string, string> = {
  NOTIFICATIONS_DISABLED:
    "你在社区里关掉了这个小程序的通知，重新打开后才能增加。",
  NOTIFICATION_PERMISSION_DENIED: NOT_THIS_VERSION,
  PERMISSION_DENIED: NOT_THIS_VERSION,
  USER_ACTIVATION_REQUIRED: "社区没有收到这次点击，请再按一次。",
};

/**
 * One press, one 条: the 社区 asks them, then `keep` gives what it gave to
 * 红包站. One that 红包站 did not get is kept here, and the next press gives
 * it again: they agreed to it already, and are not asked twice.
 */
export function useAdd<T>(
  sdk: MiniSdk,
  ask: Pick<MiniNoticeAsk, "template" | "reason" | "for">,
  keep: (permit: NoticePermit) => Promise<T>,
  took: (next: T) => void,
) {
  const [phase, setPhase] = useState<"asking" | "keeping" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [held, setHeld] = useState<NoticePermit | null>(null);
  const press = async () => {
    if (phase) return;
    setProblem(null);
    let permit = held;
    if (!permit) {
      setPhase("asking");
      try {
        // Nothing awaited before this: the 社区 takes it only in the press.
        permit = await askPermit(sdk, ask);
      } catch (error) {
        setPhase(null);
        // Their own no is an answer, not a problem.
        const code = codeOf(error);
        if (code !== "USER_CANCELLED")
          setProblem(REFUSED[code] ?? "社区没有答应这次申请，请稍后再试一次。");
        return;
      }
    }
    setPhase("keeping");
    try {
      const next = await keep(permit);
      setHeld(null);
      haptic("light");
      took(next);
    } catch (error) {
      // A no from 红包站 stands; anything else (no answer, busy) may go better next time.
      const no =
        error instanceof HongbaoError &&
        [400, 403, 404, 409, 413].includes(error.status);
      setHeld(no ? null : permit);
      setProblem(error instanceof Error ? error.message : "没有存上。");
    } finally {
      setPhase(null);
    }
  };
  return { phase, problem, held: held !== null, press };
}

/** The button's words, at each point of a press. */
export const addLabel = (
  phase: "asking" | "keeping" | null,
  held: boolean,
  button: string,
) =>
  phase === "asking"
    ? "等你同意…"
    : phase === "keeping"
      ? "正在增加…"
      : held
        ? "再试一次"
        : button;

function Ask({
  sdk,
  place,
  id,
  ask,
  took,
  plain = false,
}: {
  sdk: MiniSdk;
  place: MiniBoardPlace;
  id: string | null;
  ask: MiniNoticeAsk;
  took: (next: MiniExtras) => void;
  /** In a block titled 微通知: no bell before each, a smaller button. */
  plain?: boolean;
}) {
  const { phase, problem, held, press } = useAdd(
    sdk,
    ask,
    (permit) => handOver(sdk, place, id, ask, permit),
    took,
  );
  return (
    <div className="grid gap-1" data-hb-part="notice-ask">
      <div className="flex min-h-9 items-center gap-2.5">
        {ask.on ? (
          <BellRing
            aria-hidden="true"
            className="size-4 shrink-0 text-gold-ink"
          />
        ) : (
          !plain && (
            <Bell aria-hidden="true" className="size-4 shrink-0 text-ink-3" />
          )
        )}
        <span className="min-w-0 flex-1 text-sm text-ink">
          {ask.on ? ask.done : ask.title}
        </span>
        {!ask.on && (
          <Button
            variant="secondary"
            size={plain ? "xs" : "sm"}
            aria-disabled={phase !== null || undefined}
            onClick={() => void press()}
          >
            <MorphLabel>{addLabel(phase, held, ask.button)}</MorphLabel>
          </Button>
        )}
      </div>
      {problem && (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * What can be told to them about this 红包. Nothing while 微通知 is off
 * or the 社区 has none.
 */
export function Notices({
  sdk,
  place,
  id,
  source: { extras, took },
  opened = false,
}: {
  sdk: MiniSdk;
  place: MiniBoardPlace;
  id: string | null;
  source: ExtrasSource;
  /** The 红包 has opened since this was read: nothing to remind of. */
  opened?: boolean;
}) {
  const asks = extras?.notices?.asks.filter(
    (ask) => !(opened && ask.for.kind === "opening"),
  );
  if (!asks?.length || !canAsk(sdk)) return null;
  return (
    <Squircle radius={radius.card}>
      <div className="grid gap-1.5 bg-fill px-4 py-3 text-left">
        {asks.map((ask) => (
          <Ask
            key={JSON.stringify(ask.for)}
            sdk={sdk}
            place={place}
            id={id}
            ask={ask}
            took={took}
          />
        ))}
      </div>
    </Squircle>
  );
}

/** The home's: what can be asked for, and how many messages are left. */
export function HomeNotices({
  sdk,
  source: { extras, took },
}: {
  sdk: MiniSdk;
  source: ExtrasSource;
}) {
  const notices = extras?.notices;
  if (!notices?.asks.length || !canAsk(sdk)) return null;
  return (
    <Block
      title="微通知"
      aside={
        <span className="text-xs text-ink-3">
          共 {formatCount(notices.ready)} 条
        </span>
      }
    >
      <div className="grid gap-1">
        {notices.asks.map((ask) => (
          <Ask
            key={JSON.stringify(ask.for)}
            sdk={sdk}
            place="home"
            id={null}
            ask={ask}
            took={took}
            plain
          />
        ))}
      </div>
      <p className="text-xs text-ink-3">
        每条微通知能让社区私信你一次，30 天内有效。
      </p>
    </Block>
  );
}

function BoardLine({
  sdk,
  item,
  quiet,
}: {
  sdk: MiniSdk;
  item: MiniBoardItem;
  quiet: boolean;
}) {
  return (
    <Squircle radius={radius.card}>
      <div
        className={cn(
          "grid gap-2 px-4 py-3 text-left @wide/window:flex @wide/window:items-center @wide/window:gap-4",
          quiet ? "bg-fill" : "hb-note-card",
        )}
      >
        <p className="flex min-w-0 flex-1 items-start gap-2.5 text-sm text-ink">
          <Megaphone
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-gold-ink"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{item.text}</span>
        </p>
        {item.button && (
          // Under the words on a phone, at the row's end where it is wide.
          <div className="grid min-w-0 gap-2 pl-6.5 @wide/window:max-w-1/2 @wide/window:pl-0">
            <OpenLink sdk={sdk} to={item.button.to} label={item.button.label} />
          </div>
        )}
      </div>
    </Squircle>
  );
}

/** 公告, as the 站长 wrote them (网站管理 → 设置 → 社区小程序). */
export function Board({
  sdk,
  items,
  quiet = false,
}: {
  sdk: MiniSdk;
  items: MiniBoardItem[] | undefined;
  /**
   * Under a 红包: grey as 微通知, not a 附言's gold, as these are 红包站's
   * words and not the sender's.
   */
  quiet?: boolean;
}) {
  return items?.map((item) => (
    <BoardLine key={item.id} sdk={sdk} item={item} quiet={quiet} />
  ));
}
