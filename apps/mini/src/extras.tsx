import type {
  MiniBoardItem,
  MiniBoardPlace,
  MiniExtras,
  MiniNoticeAsk,
} from "@hb/contracts";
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
import { keepPermit, readExtras } from "./api";
import { Block } from "./block";
import { OpenLink } from "./open-link";
import type { MiniSdk, NoticePermit } from "./sdk";

// What 红包站 adds to a page of the app (docs/mini-app-design.md §11): 公告,
// which may lead to 红包站, and 小程序通知 — each press asks the 社区 once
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

/** Gives a permit to 红包站, with the name a first-timer's account takes. */
export async function handOver(
  sdk: MiniSdk,
  place: MiniBoardPlace,
  id: string | null,
  ask: Pick<MiniNoticeAsk, "template" | "for">,
  permit: NoticePermit,
) {
  const user = await sdk.user.getCurrent().catch(() => null);
  return keepPermit(sdk, place, id, {
    template: ask.template,
    token: permit.token,
    deliveryUrl: permit.deliveryUrl,
    expiresAt: permit.expiresAt,
    for: ask.for,
    ...(user
      ? { forumUser: { username: user.username, name: user.name } }
      : {}),
  });
}

/** Refusals that trying again does not change. */
const NOT_THIS_VERSION = "这个版本还不能申请通知，正式版才可以。";
const REFUSED: Record<string, string> = {
  NOTIFICATIONS_DISABLED:
    "你在社区里关掉了这个小程序的通知，重新打开后才能申请。",
  NOTIFICATION_PERMISSION_DENIED: NOT_THIS_VERSION,
  PERMISSION_DENIED: NOT_THIS_VERSION,
};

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
  /** In a block titled 小程序通知: no bell before each, a smaller button. */
  plain?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const press = () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    askPermit(sdk, ask)
      .then(
        (permit) =>
          handOver(sdk, place, id, ask, permit).then((next) => {
            haptic("light");
            took(next);
          }),
        (error: unknown) => {
          // Their own no is an answer, not a problem.
          const code = codeOf(error);
          if (code !== "USER_CANCELLED")
            setProblem(
              REFUSED[code] ?? "社区没有答应这次申请，请稍后再试一次。",
            );
        },
      )
      .catch((error: unknown) =>
        setProblem(error instanceof Error ? error.message : "没有存上。"),
      )
      .finally(() => setBusy(false));
  };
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
            aria-disabled={busy || undefined}
            onClick={press}
          >
            <MorphLabel>{busy ? "请稍等…" : ask.button}</MorphLabel>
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
 * What can be told to them about this 红包. Nothing while 小程序通知 is off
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
      title="小程序通知"
      aside={
        <span className="text-xs text-ink-3">还能收 {notices.ready} 条</span>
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
        每同意一次，30 天内能收到一条社区私信。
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
   * Under a 红包: grey as 小程序通知, not a 附言's gold, as these are 红包站's
   * words and not the sender's.
   */
  quiet?: boolean;
}) {
  return items?.map((item) => (
    <BoardLine key={item.id} sdk={sdk} item={item} quiet={quiet} />
  ));
}
