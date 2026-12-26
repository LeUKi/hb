import { type AttemptCooldown, readShareText } from "@hb/contracts";
import { ArrowRight, History, KeyRound, Wand, X } from "lucide-react";
import { useEffect, useState } from "react";
import { omniboxElements } from "../../web/src/components/omnibox/elements";
import { OmniboxField } from "../../web/src/components/omnibox/field";
import {
  MessageLine,
  resolveMessage,
} from "../../web/src/components/omnibox/message";
import type { OmniMessage } from "../../web/src/components/omnibox/state";
import {
  buttonHeight,
  buttonRadius,
  buttonVariants,
  useButtonShape,
} from "../../web/src/components/ui/button";
import { Spinner } from "../../web/src/components/ui/kbd";
import {
  MorphLabel,
  RollingNumber,
} from "../../web/src/components/ui/morph-label";
import { Reveal } from "../../web/src/components/ui/reveal";
import {
  Squircle,
  SquircleFill,
  SquirclePlate,
} from "../../web/src/components/ui/squircle";
import {
  applyAttemptCooldown,
  useAttemptCooldown,
  useCooldownActive,
} from "../../web/src/lib/attempt-cooldown";
import {
  inspectPassword,
  optimizePassword,
} from "../../web/src/lib/password-rules";
import { type EntryScheme, looksLikeAddress } from "../../web/src/lib/scheme";
import type { RecentPassword } from "./recent-passwords";

// 口令 box in the 社区 (docs/mini-app-design.md §12): 红包站's 指令框 as it is
// inside one 红包 — its field (what cannot be in a 口令 marked red, a wrong
// one flashing), the rules and the count as one types, 一键优化, a share text
// pasted whole, 最近输入, the cooldown on its button, 重试原提交. Its list is
// in the page, not over it: a post's frame is as tall as the page and cuts
// off what hangs past it. No commands, links or lookup over every 红包.

/** The one person here: whose cooldown it is (lib/attempt-cooldown.ts). */
const ME = "mini";

/** What an answer said of the next attempt, as 红包站's pages keep it. */
export const keepCooldown = (cooldown: AttemptCooldown | null | undefined) =>
  applyAttemptCooldown(ME, cooldown);
export const useCooling = () => useCooldownActive(ME);

export function focusPasswordBox() {
  const input = omniboxElements.input;
  input?.focus({ preventScroll: true });
  input?.setSelectionRange(input.value.length, input.value.length);
}

const LINE = 28;
const BOX = 56;
const BOX_RADIUS = 20;

/** The seconds left, in a leaf of its own: only it renders as they tick. */
function Cooldown() {
  const seconds = Math.max(1, useAttemptCooldown(ME).seconds);
  return (
    <>
      <span aria-hidden="true">
        <RollingNumber value={seconds} /> 秒
      </span>
      <span className="sr-only">还需等待 {seconds} 秒</span>
    </>
  );
}

export function PasswordBox({
  activityId,
  value,
  onChange,
  onSend,
  verb,
  pending,
  retry,
  message,
  mismatch,
  recent,
  onClearRecent,
  onShown,
}: {
  activityId: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  /** 领取, or a draw's 报名. */
  verb: string;
  pending: boolean;
  /** The last answer was lost: the same submission goes again. */
  retry: boolean;
  message: OmniMessage | null;
  /** Bumped by each wrong 口令: the field flashes. */
  mismatch: number;
  recent: RecentPassword[];
  onClearRecent: () => void;
  /** The box opened: another copy of the app may have added some. */
  onShown: () => void;
}) {
  const [focused, setFocused] = useState(false);
  // While an input method composes, the rules judge what was there before.
  const [composeBase, setComposeBase] = useState<string | null>(null);
  const cooling = useCooling();
  const shape = useButtonShape(buttonRadius.bar, buttonHeight.bar);
  useEffect(() => focusPasswordBox(), []);
  useEffect(() => onShown(), [onShown]);

  const judged = composeBase ?? value;
  const address = looksLikeAddress(judged);
  const scheme: EntryScheme = judged
    ? { kind: "password", ...inspectPassword(judged) }
    : { kind: "empty" };
  const optimized = optimizePassword(judged);
  const fix =
    scheme.kind === "password" &&
    !scheme.valid &&
    !address &&
    optimized &&
    optimized !== judged
      ? optimized
      : null;
  const said: OmniMessage | null = address
    ? { tone: "warning", text: "这里只能输入这个红包的口令。" }
    : resolveMessage(judged, scheme, message);
  // In the line's place while there is nothing to say, not under it: a
  // post's frame has room for one of them (miniAppEmbedHeight).
  const listed = value === "" && said === null && recent.length > 0;
  const shown: OmniMessage = said ?? {
    tone: "neutral",
    text: "输入的口令会匿名汇总给红包作者。",
  };
  const locked = pending || retry;
  const valid = scheme.kind === "password" && scheme.valid;
  const lines = Math.min(3, value.split(/\r\n|\r|\n|\u2028|\u2029/u).length);

  return (
    <div
      className="mx-auto mt-2 flex w-[min(30rem,calc(100cqw-2.5rem))] flex-col gap-2 text-left"
      data-hb-part="password-box"
    >
      <div
        className="relative"
        style={{ height: BOX + (lines - 1) * LINE }}
        data-omnibox-mode="expanded"
      >
        <SquirclePlate
          className="omnibox-plate"
          data-chrome="start"
          data-focus={focused ? "" : undefined}
          radius={BOX_RADIUS}
        />
        <Squircle radius={BOX_RADIUS}>
          <div
            className="omnibox-chrome relative flex h-full items-center gap-2 px-2"
            data-chrome="start"
          >
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center text-ink-3"
            >
              <KeyRound className="size-[18px]" />
            </span>
            <OmniboxField
              value={value}
              onChange={onChange}
              onEnter={onSend}
              onPaste={(text) => {
                // A share text pasted whole: this 红包's 口令 alone goes in.
                const shared = readShareText(text);
                if (
                  !shared?.password ||
                  (shared.activityId && shared.activityId !== activityId)
                )
                  return false;
                onChange(shared.password);
                return true;
              }}
              onCompositionChange={(composing) =>
                setComposeBase(composing ? value : null)
              }
              onFocusChange={setFocused}
              markInvalid={composeBase === null && !address}
              lines={lines}
              lineHeight={LINE}
              compact
              readOnly={locked}
              inactive={false}
              command={false}
              placeholder="输入口令"
              ariaLabel="口令"
              mismatch={mismatch}
            />
            {value !== "" && !locked && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange("");
                  focusPasswordBox();
                }}
                aria-label="清空输入"
                title="清空输入"
                className="grid size-9 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-fill-2 hover:text-ink-2"
              >
                <X className="size-[18px]" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              disabled={pending || (!retry && (cooling || !valid))}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onSend}
              className={buttonVariants({ variant: "primary", size: "bar" })}
              style={shape}
            >
              <SquircleFill radius={buttonRadius.bar} />
              <MorphLabel>
                {pending && <Spinner />}
                {pending ? (
                  "正在确认…"
                ) : retry ? (
                  "重试原提交"
                ) : cooling ? (
                  <Cooldown key="cooldown" />
                ) : (
                  verb
                )}
              </MorphLabel>
            </button>
          </div>
        </Squircle>
      </div>
      <Reveal show={fix !== null}>
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (fix) onChange(fix);
            focusPasswordBox();
          }}
          className="flex w-full items-center gap-2 rounded-[12px] bg-fill px-3 py-2 text-left text-sm transition-colors hover:bg-fill-2"
        >
          <Wand className="size-4 shrink-0 text-accent" aria-hidden="true" />
          <span className="shrink-0 font-medium text-ink">一键优化</span>
          <ArrowRight
            className="size-3.5 shrink-0 text-ink-3"
            aria-hidden="true"
          />
          <span className="sr-only">改为</span>
          <span className="min-w-0 font-mono text-ink [overflow-wrap:anywhere]">
            {fix}
          </span>
        </button>
      </Reveal>
      <Reveal show={!listed}>
        <div className="px-1">
          <MessageLine
            message={shown}
            count={valid && scheme.kind === "password" ? scheme.length : null}
            onAction={() => {}}
          />
        </div>
      </Reveal>
      <Reveal show={listed}>
        <div className="flex items-center gap-1.5 px-1 text-xs text-ink-3">
          <History className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="shrink-0">最近输入</span>
          <span className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">
            {recent.slice(0, 3).map((entry) => (
              <button
                key={entry.password}
                type="button"
                title={
                  entry.status === "matched"
                    ? "已匹配"
                    : entry.status === "unmatched"
                      ? "未匹配"
                      : "未确认"
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(entry.password);
                  focusPasswordBox();
                }}
                className="min-w-0 truncate rounded-full bg-fill px-2.5 py-0.5 font-mono text-ink-2 transition-colors hover:bg-fill-2 hover:text-ink"
              >
                {entry.password}
              </button>
            ))}
          </span>
          <button
            type="button"
            onClick={onClearRecent}
            className="shrink-0 rounded px-1 py-1 text-ink-3 hover:text-ink"
          >
            清空
          </button>
        </div>
      </Reveal>
    </div>
  );
}
