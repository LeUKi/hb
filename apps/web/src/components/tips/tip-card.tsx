import type {
  CreateTipInput,
  PublicTipCard,
  Tip,
  TipMethod,
  TipPaletteColors,
  TipResult,
  TipViewer,
} from "@hb/contracts";
import {
  formatAmount,
  formatCount,
  formatWholeAmount,
  TIP_LIMITS,
  type TipCard,
} from "@hb/contracts";
import { Check } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { CapProblem, capProblemText } from "../../lib/cap-problem";
import { cn } from "../../lib/cn";
import { goldWhenSeen } from "../../lib/gold";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import { agoLabel } from "../../lib/roster-time";
import { fullAmount, typedAmount } from "../../lib/units";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { isPlainEnter } from "../ui/field";
import { RollingNumber } from "../ui/morph-label";
import { radius, Squircle } from "../ui/squircle";
import { tipCardHeight } from "./embed";

// 打赏卡 (docs/tip-design.md §4, §5; mock docs/mocks/tips.html): one card,
// the same on 红包站's ☕ page, in the 社区's mini app and embedded outside.
// It keeps its height whatever step it shows; each step comes in from the
// side it moves to, the last one leaving the other way, both at once.

/** What the card does, wherever it is shown. */
export type TipCardActions = {
  create: (input: CreateTipInput) => Promise<TipResult>;
  check: (tipId: string) => Promise<TipResult>;
  /**
   * How a Credit 站 link reaches the viewer: opened (in a new tab, or
   * through `open` where the page cannot open one itself: the 社区 shows
   * where it goes and asks first), or copied.
   */
  deliver: "copy" | "open";
  copy?: (url: string) => Promise<boolean>;
  open?: (url: string) => Promise<"opened" | "cancelled" | "failed">;
  /** A guest's Cap token for this card (viewer.capEndpoint). */
  capToken?: () => Promise<string>;
};

const LIST_ROWS = TIP_LIMITS.cardListRows;
const MAX_WIDTH = { simple: 460, standard: 500 };

/** A card's preview: as anyone sees it, with no one tipping yet. */
export function previewOf(
  card: Pick<
    TipCard,
    | "code"
    | "version"
    | "active"
    | "style"
    | "palette"
    | "colors"
    | "prompt"
    | "amounts"
    | "defaultIndex"
    | "allowOther"
    | "goal"
    | "tipperCount"
  > & { showRecent?: boolean; showTop?: boolean },
  owner: { username: string; displayName: string; avatarUrl: string | null },
  withLists = true,
) {
  const standard = card.style === "standard";
  return {
    ...card,
    owner,
    recent: withLists && standard && card.showRecent ? [] : null,
    top: withLists && standard && card.showTop ? [] : null,
  };
}

/**
 * A card's colours as styles.css takes them (`.tip-card`): served with the
 * card (tip-design §12); its other tints are worked out from these there.
 */
export function paletteStyle(colors: TipPaletteColors) {
  return {
    "--tp-accent": colors.light.accent,
    "--tp-ink": colors.light.ink,
    "--tp-button": colors.light.button,
    "--tp-dark-accent": colors.dark.accent,
    "--tp-dark-ink": colors.dark.ink,
    "--tp-dark-button": colors.dark.button,
  } as CSSProperties;
}

/** The colours a card's specks fall in: its own, as it shows now. */
function specksOf(element: Element) {
  const style = getComputedStyle(element);
  return ["--t-accent", "--t-button", "--t-ink"].map((name) =>
    style.getPropertyValue(name).trim(),
  );
}

/** Its name in 网站管理, which is still to call formatWholeAmount itself. */
export const ldc = formatWholeAmount;

/** What one tip may be, under 其他数额. */
const amountRange = `${formatWholeAmount(TIP_LIMITS.amountMinMinor)}–${formatWholeAmount(TIP_LIMITS.amountMaxMinor)} LDC`;

/** How to try again on the card: its ‹, back a step (TIP-RAW-ERRORS). */
const AGAIN = "点“‹”再试";

/**
 * A small control's press area, 8px past it on every side (‹ is 28px, the
 * text buttons one line): thumbs in a 社区 post miss less. Its look and
 * the layout stay as they are; 8px is the gap to its neighbours, so it
 * never takes a press meant for one (sweep 2026-11-21, T8).
 */
const HIT_AREA = "relative after:absolute after:-inset-2";

/** A Credit 站 tip its order turned down: 没付, and no link to give. */
const turnedDown = (result: TipResult) =>
  result.tip.method === "checkout" &&
  result.tip.status === "unpaid" &&
  !result.payUrl;

type Step =
  | "idle"
  | "pick"
  | "other"
  | "pay"
  | "msg"
  | "making"
  | "link"
  | "confirm"
  | "sending"
  | "done"
  | "failed";

const ORDER: Record<Step, number> = {
  idle: 0,
  pick: 1,
  other: 2,
  pay: 3,
  msg: 4,
  making: 5,
  link: 6,
  confirm: 6,
  sending: 7,
  done: 8,
  failed: 8,
};

const slide = {
  enter: (direction: number) => ({ opacity: 0, x: 16 * direction }),
  center: { opacity: 1, x: 0 },
  exit: (direction: number) => ({ opacity: 0, x: -16 * direction }),
};

export function TipCardView({
  card,
  viewer,
  actions,
  onChanged,
  className,
}: {
  card: PublicTipCard;
  /** Null: a preview, nothing to press. */
  viewer: TipViewer | null;
  actions?: TipCardActions;
  /** A tip went through, or the card turned out changed: read it again. */
  onChanged?: () => void;
  className?: string;
}) {
  const reduced = useReducedMotionPref();
  const simple = card.style === "simple";
  const list = !simple && (card.recent !== null || card.top !== null);
  const height = tipCardHeight(card);
  const defaultAmount =
    card.amounts[card.defaultIndex]?.amountMinor ??
    card.amounts[0]?.amountMinor ??
    100;
  const [step, setStep] = useState<Step>("idle");
  const [direction, setDirection] = useState(1);
  const [picked, setPicked] = useState(defaultAmount);
  const [amount, setAmount] = useState(defaultAmount);
  const [other, setOther] = useState("");
  const [message, setMessage] = useState("");
  const [method, setMethod] = useState<TipMethod | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [payUrl, setPayUrl] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [checking, setChecking] = useState(false);
  const [missed, setMissed] = useState(false);
  const [cool, setCool] = useState(0);
  const [armed, setArmed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [tab, setTab] = useState<"recent" | "top">(
    card.recent ? "recent" : "top",
  );
  const requestId = useRef(crypto.randomUUID());
  // What was last asked under this request, and the tip it answered with
  // (sweep 2026-11-21, TIP-REGEN; see make()).
  const lastTry = useRef<{ method: TipMethod; message: string } | null>(null);
  const lastTip = useRef<string | null>(null);

  // A changed card (another default, other amounts) starts over.
  const shape = `${card.version}:${defaultAmount}`;
  const seenShape = useRef(shape);
  if (seenShape.current !== shape) {
    seenShape.current = shape;
    if (step === "idle") setPicked(defaultAmount);
  }

  const go = (next: Step, towards?: number) => {
    setDirection(towards ?? (ORDER[next] >= ORDER[step] ? 1 : -1));
    setStep(next);
  };

  const live = viewer !== null && actions !== undefined;
  // Nothing this viewer could pay with: say so on the card, not a row of
  // greyed choices behind 打赏 (a guest when its owner has no LDC 商户).
  const ways = viewer?.methods;
  const nothingToPay =
    ways !== undefined &&
    !ways.checkout.available &&
    !ways.balance &&
    !ways.merchant;
  // Its owner goes through every step as others would, and is stopped only
  // at the last, so what the card offers (no way to pay, say) shows to the
  // one who can fix it (the user, 2026-11-05).
  const own = Boolean(live && viewer.own);
  const blocked = !live
    ? null
    : !card.active
      ? "这张打赏卡已停用"
      : viewer.paused
        ? "打赏暂停"
        : !own && nothingToPay
          ? viewer.methods.checkout.reason === "offline"
            ? "这里暂时不能打赏"
            : "作者还没开通收款，暂时不能打赏"
          : null;

  useEffect(() => {
    if (step !== "confirm") return;
    setArmed(false);
    const timer = window.setTimeout(() => setArmed(true), 500);
    return () => window.clearTimeout(timer);
  }, [step]);

  // A new step replaces the last one's buttons, the one just pressed among
  // them, so focus fell to the top of the page, or of the 社区's frame
  // (sweep 2026-11-21, I10). If focus was in the card, or nowhere, it moves
  // into the new step (the old one, still leaving, is skipped): to the
  // field where the step is for typing (其他, 留言), else to the first
  // button, mostly ‹ 返回, so a second Enter cannot press on into the next
  // step. Other fields are left alone: focusing one opens a phone's
  // keyboard.
  const stage = useRef<HTMLDivElement>(null);
  const focusedStep = useRef(step);
  useEffect(() => {
    if (focusedStep.current === step) return;
    focusedStep.current = step;
    const root = stage.current;
    const active = document.activeElement;
    if (!root || (active && active !== document.body && !root.contains(active)))
      return;
    const pane = root.querySelector(`[data-step="${step}"]`);
    const target =
      pane?.querySelector<HTMLElement>("[data-step-focus]") ??
      pane?.querySelector<HTMLElement>("button:not(:disabled)");
    target?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (!cool) return;
    const timer = window.setTimeout(
      () => setCool((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [cool]);

  // While it waits for Credit 站: ask every 10 s, for at most 15 minutes.
  const settleLatest = useRef<(result: TipResult) => boolean>(() => false);
  useEffect(() => {
    if (step !== "link" || !delivered || !tip || !actions) return;
    const until = tip.createdAt + TIP_LIMITS.pollForMs;
    const timer = window.setInterval(() => {
      if (Date.now() > until) return window.clearInterval(timer);
      void actions.check(tip.id).then(
        (result) => settleLatest.current(result),
        () => {},
      );
    }, TIP_LIMITS.pollEveryMs);
    return () => window.clearInterval(timer);
  }, [step, delivered, tip, actions]);

  // 打赏 done (only ever the server's word, settle below): specks in the
  // card's own colours off its ✓, once (11-motion §4, tip-design §4).
  const doneMark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (step !== "done" || !doneMark.current) return;
    return goldWhenSeen(() => doneMark.current, {
      delay: 240,
      colors: specksOf(doneMark.current),
    });
  }, [step]);

  settleLatest.current = settle;
  function settle(result: TipResult) {
    setTip(result.tip);
    if (result.tip.status === "done") {
      setMine(result.tip.id);
      go("done", 1);
      onChanged?.();
      return true;
    }
    return false;
  }

  // Cap's codes (CAP_instr_blocked) and the browser's own words for a
  // failed fetch (“Failed to fetch”, “Load failed”) said plainly; a fetch
  // that never got an answer rejects with a TypeError, and the card's own
  // messages are plain Errors (sweep 2026-11-21, TIP-RAW-ERRORS). An
  // answer that was not JSON (a SyntaxError) or an abort is no answer
  // either, as lib/activities.ts failureText has it; the card keeps its own
  // copy of that rule because the 社区's mini app builds it with a stand-in
  // for lib/activities.ts (sweep 2026-11-21 E5).
  function fail(error: unknown) {
    const text =
      error instanceof CapProblem
        ? capProblemText(error.code, AGAIN)
        : error instanceof TypeError
          ? "连不上红包站，请再试一次。"
          : error instanceof Error &&
              !(error instanceof SyntaxError || error instanceof DOMException)
            ? error.message
            : "没有完成，请再试一次。";
    setProblem(text);
    go("failed", 1);
    if ((error as { code?: string }).code === "TIP_CARD_CHANGED") onChanged?.();
  }

  // A new tip from here on: a new request, and nothing of the last link
  // (its tip, its address, whether it was opened or asked about) carried
  // over to the next one.
  const fresh = () => {
    requestId.current = crypto.randomUUID();
    lastTry.current = null;
    lastTip.current = null;
    setTip(null);
    setPayUrl(null);
    setDelivered(false);
    setMissed(false);
    setCool(0);
  };

  const reset = () => {
    fresh();
    setMethod(null);
    setMessage("");
    setProblem(null);
    go("idle", -1);
  };

  const startPay = (minor: number) => {
    setAmount(minor);
    fresh();
    go("pay", 1);
  };

  async function make(chosen: TipMethod) {
    if (!actions) return;
    setMethod(chosen);
    // Its owner, at the last step: what others would do here, and no more.
    if (own)
      return fail(
        new Error(
          `这是你自己的打赏卡，不能打赏自己。别人到这一步会${
            chosen === "checkout"
              ? "去 Credit 站付款"
              : chosen === "balance"
                ? "从🐟额转给你"
                : "从对方的商户付给你"
          }。`,
        ),
      );
    const text = message.trim();
    // Back from a Credit 站 link (‹), then another 付法 or a 留言 added: a
    // new tip. The same request with other content is refused (“同一笔打赏
    // 不能换内容”), and a Credit 站 tip is paid only on Credit's own page,
    // so a new request cannot pay twice. After 🐟额 or 我的商户 the request
    // stays: one whose answer was lost may have gone through, and the
    // server refusing other content under it is what stops a second one
    // (sweep 2026-11-21, TIP-REGEN).
    const last = lastTry.current;
    if (
      last?.method === "checkout" &&
      (chosen !== "checkout" || last.message !== text)
    )
      fresh();
    lastTry.current = { method: chosen, message: text };
    let sent = requestId.current;
    const send = async () => {
      sent = requestId.current;
      const capToken =
        chosen === "checkout" && viewer?.capEndpoint && actions.capToken
          ? await actions.capToken()
          : undefined;
      return actions.create({
        requestId: sent,
        cardVersion: card.version,
        amount: formatAmount(amount),
        method: chosen,
        ...(text ? { message: text } : {}),
        ...(capToken ? { capToken } : {}),
      });
    };
    // No later press (another amount, say) has started a new tip since.
    const current = () => requestId.current === sent;
    try {
      let result = await send();
      if (settle(result)) return;
      // The link this card showed has expired (Credit 站 turned its order
      // down, or the 15-minute check found it unpaid): its request only
      // ever answers 没付 now. A new request is a new tip with a new 业务号
      // and a new link, at once (tip-design §5: “过期了按“‹”回去重新生成”).
      if (
        turnedDown(result) &&
        current() &&
        lastTip.current === result.tip.id
      ) {
        fresh();
        lastTry.current = { method: chosen, message: text };
        result = await send();
        if (settle(result)) return;
      }
      if (current()) {
        // Turned down as it was made: the next press asks for a new one.
        if (turnedDown(result)) fresh();
        else lastTip.current = result.tip.id;
      }
      if (result.payUrl) {
        setPayUrl(result.payUrl);
        go("link", 1);
      } else if (result.tip.status === "sending") go("sending", 1);
      else fail(new Error("Credit 站暂时没有回应，请稍后再试。"));
    } catch (error) {
      fail(error);
    }
  }

  const choose = (chosen: TipMethod) => {
    if (chosen === "checkout") {
      go("making", 1);
      setMethod(chosen);
      void make(chosen);
    } else {
      setMethod(chosen);
      go("confirm", 1);
    }
  };

  const confirm = () => {
    if (!armed || !method) return;
    go(method === "merchant" ? "sending" : "making", 1);
    void make(method);
  };

  async function deliver() {
    if (!payUrl || !actions) return;
    if (actions.deliver === "copy") {
      const copied = (await actions.copy?.(payUrl)) ?? false;
      if (!copied) {
        // Not copied (the 社区 asks first): the link itself, to select.
        setProblem(payUrl);
        return;
      }
    } else if (actions.open) {
      const opened = await actions.open(payUrl);
      // Their own no: as before the press. Not opened: the link, to select.
      if (opened === "cancelled") return;
      if (opened === "failed") {
        setProblem(payUrl);
        return;
      }
    }
    setProblem(null);
    setDelivered(true);
  }

  async function check() {
    if (!tip || !actions || checking || cool) return;
    setChecking(true);
    try {
      const result = await actions.check(tip.id);
      if (!settle(result)) {
        setMissed(true);
        setCool(5);
      }
    } catch {
      setMissed(true);
      setCool(5);
    } finally {
      setChecking(false);
    }
  }

  const owner = card.owner;
  const prompt = card.prompt || `打赏 ${owner.displayName}`;
  const goal = simple ? null : card.goal;
  const unit = method === "balance" ? "🐟" : "LDC";
  const thanks =
    !list || !card.recent
      ? message.trim()
        ? "谢谢！作者会看到你的留言"
        : "谢谢！"
      : message.trim()
        ? "谢谢！留言会出现在“最近”里"
        : "谢谢！会出现在“最近”里";
  const msgHint = card.recent ? "选填，大家看得到" : "选填，只有作者看得到";

  // ——— pieces ———
  const back = (to: Step) => (
    <button
      type="button"
      aria-label="返回"
      onClick={() => {
        setProblem(null);
        go(to, -1);
      }}
      className={cn(
        "tip-tap grid size-7 shrink-0 place-items-center rounded-lg text-xl leading-none text-ink-2 hover:bg-[var(--t-soft-2)]",
        HIT_AREA,
      )}
    >
      ‹
    </button>
  );
  const firstRow = (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar
        name={owner.displayName}
        src={owner.avatarUrl}
        size={simple ? 40 : 36}
      />
      {/* The 一句话 in up to two lines, and what is under it only when it
          took one: the head is two lines high and clips the rest, so the
          card keeps its height. A 目标, or why nothing can be tipped, always
          shows, and the 一句话 keeps to one line (2026-12-26). */}
      <div className="tip-head" data-keeps={goal || blocked ? "" : undefined}>
        <div className="tip-prompt">{prompt}</div>
        {goal && !blocked ? (
          <GoalLine goal={goal} />
        ) : (
          <div className="tip-under">
            {blocked ??
              (own
                ? "你自己的打赏卡：点开看别人看到的样子"
                : card.tipperCount
                  ? `${formatCount(card.tipperCount)} 人打赏过`
                  : "还没有人打赏")}
          </div>
        )}
      </div>
      {simple ? (
        <Button
          variant="primary"
          size="sm"
          className="tip-main"
          disabled={live && blocked !== null}
          onClick={() => go("pick", 1)}
        >
          打赏
        </Button>
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="tip-main"
          disabled={live && blocked !== null}
          onClick={() => startPay(picked)}
        >
          打赏 <RollingNumber value={formatWholeAmount(picked)} /> LDC
        </Button>
      )}
    </div>
  );
  const option = (
    minor: number,
    label: string,
    onPick: () => void,
    pressed?: boolean,
    key?: string,
  ) => (
    <Squircle key={key ?? minor} radius={radius.choice}>
      <button
        type="button"
        disabled={live && blocked !== null}
        aria-pressed={pressed}
        onClick={onPick}
        className="tip-option h-11 flex-1"
      >
        <b
          className={cn(
            "max-w-full truncate font-semibold tabular-nums",
            label ? "tip-label" : "text-[15px]",
          )}
        >
          {label || formatWholeAmount(minor)}
        </b>
        <small className="text-[11px] whitespace-nowrap text-ink-3">
          {label ? (
            <>
              {formatWholeAmount(minor)}
              <span className={cn(crowded && "tip-unit-crowded")}> LDC</span>
            </>
          ) : (
            "LDC"
          )}
        </small>
      </button>
    </Squircle>
  );
  const otherOption = card.allowOther ? (
    <Squircle radius={radius.choice}>
      <button
        type="button"
        disabled={live && blocked !== null}
        onClick={() => go("other", 1)}
        className="tip-option tip-other h-11 shrink-0"
      >
        <b className="text-[13.5px] font-semibold">其他</b>
        <small className="text-[11px] text-ink-3">自己填</small>
      </button>
    </Squircle>
  ) : null;
  // Side by side the choices are as wide as each other. With a longer
  // 说明 or four figures, a narrow card gives each what it needs instead,
  // and with many of them smaller type (styles.css, .tip-options).
  const long = (item: { amountMinor: number }) =>
    formatWholeAmount(item.amountMinor).length > 3;
  const fit =
    card.amounts.reduce((sum, item) => sum + item.label.length, 0) > 6
      ? "small"
      : card.amounts.some((item) => item.label.length > 2 || long(item))
        ? "own"
        : undefined;
  // Three or more of four figures under a 说明: no room for their unit on
  // the narrowest.
  const crowded =
    card.amounts.filter((item) => item.label && long(item)).length > 2;
  const options = (
    <div className="tip-options flex min-w-0 gap-1.5" data-fit={fit}>
      {card.amounts.map((item, index) =>
        option(
          item.amountMinor,
          item.label,
          () => setPicked(item.amountMinor),
          item.amountMinor === picked,
          `a${index}`,
        ),
      )}
      {otherOption}
    </div>
  );
  const methods = () => {
    const checkout = viewer?.methods.checkout;
    const reasons = own
      ? {
          no_merchant: "你还没配置商户",
          unverified: "商户密钥没通过",
          offline: "这里不能付",
        }
      : {
          no_merchant: "作者没开商户",
          unverified: "暂时不能用",
          offline: "这里不能付",
        };
    const checkoutNote = checkout?.available
      ? "要输密码"
      : reasons[checkout?.reason ?? "offline"];
    if (viewer && !viewer.signedIn)
      return (
        <div className="flex min-w-0 flex-1 gap-2">
          <Squircle radius={radius.choice}>
            <button
              type="button"
              onClick={() => choose("checkout")}
              disabled={!checkout?.available}
              className="tip-option is-first h-11 flex-1 grid-flow-col gap-2"
            >
              <b className="text-sm font-semibold">去 Credit 站付</b>
              <small className="text-[11px] opacity-80">{checkoutNote}</small>
            </button>
          </Squircle>
        </div>
      );
    const items: ReactNode[] = [
      <Squircle key="checkout" radius={radius.choice}>
        <button
          type="button"
          disabled={!checkout?.available}
          onClick={() => choose("checkout")}
          className={cn(
            "tip-option h-11 flex-1",
            checkout?.available && "is-first",
          )}
        >
          <b className="text-sm font-semibold">Credit 站</b>
          <small className="max-w-full truncate text-[11px] opacity-80">
            {checkoutNote}
          </small>
        </button>
      </Squircle>,
    ];
    if (viewer?.methods.merchant)
      items.push(
        <Squircle key="merchant" radius={radius.choice}>
          <button
            type="button"
            onClick={() => choose("merchant")}
            className="tip-option h-11 flex-1"
          >
            <b className="text-sm font-semibold">我的商户</b>
            <small className="text-[11px] text-ink-3">不用输密码</small>
          </button>
        </Squircle>,
      );
    if (viewer?.methods.balance)
      items.push(
        <Squircle key="balance" radius={radius.choice}>
          <button
            type="button"
            onClick={() => choose("balance")}
            className="tip-option h-11 flex-1"
          >
            <b className="text-sm font-semibold">🐟额</b>
            <small className="text-[11px] text-ink-3 tabular-nums">
              可用 {fullAmount(viewer.methods.balance.availableMinor)}
            </small>
          </button>
        </Squircle>,
      );
    return <div className="flex min-w-0 flex-1 gap-2">{items}</div>;
  };
  const sheen = (text: string) => (
    <Squircle radius={radius.choice}>
      <div className="loading-sheen grid h-10 place-items-center bg-[var(--t-soft-2)] text-[13.5px] font-medium text-[var(--t-ink)]">
        {text}
      </div>
    </Squircle>
  );
  const what = (
    <span className="min-w-0 flex-1 truncate text-sm">
      <b>{formatWholeAmount(amount)} LDC</b> 打赏给 @{owner.username}
    </span>
  );
  const waitLine = (short: boolean) =>
    checking ? (
      <>
        <span className="tip-dot" />
        正在查…
      </>
    ) : missed ? (
      short ? (
        "还没查到付款"
      ) : (
        "还没查到这笔付款，付完再查一下"
      )
    ) : (
      <>
        <span className="tip-dot" />
        {short
          ? "等你付款…"
          : actions?.deliver === "open"
            ? "等你在新页面付款…"
            : "等你在浏览器里付款…"}
      </>
    );
  const checkButton = (short: boolean) => (
    <Button
      variant={short ? "secondary" : "primary"}
      size="sm"
      className={short ? "shrink-0" : "flex-1"}
      disabled={checking || cool > 0}
      onClick={() => void check()}
    >
      {checking ? (
        "正在查…"
      ) : cool ? (
        <>
          再查一下（
          <RollingNumber value={cool} />）
        </>
      ) : missed ? (
        "再查一下"
      ) : short ? (
        "查一下"
      ) : (
        "我付好了，查一下"
      )}
    </Button>
  );
  const deliverButton = (wide: boolean) => (
    <Button
      variant={delivered ? "secondary" : "primary"}
      size="sm"
      className={wide ? "flex-1" : "shrink-0"}
      onClick={() => {
        // Opened inside the press, so no popup blocker stops it.
        if (actions?.deliver === "open" && !actions.open && payUrl)
          window.open(payUrl, "_blank", "noopener");
        void deliver();
      }}
    >
      {actions?.deliver === "open"
        ? delivered
          ? "再打开"
          : "去 Credit 站付款 ↗"
        : delivered
          ? "再复制"
          : "复制付款链接"}
    </Button>
  );
  const confirmText = () => {
    const amountText = `${fullAmount(amount)} ${unit}`;
    const merchant = viewer?.methods.merchant?.name ?? "";
    return {
      long:
        method === "balance"
          ? "从你的🐟额转出，不能撤回"
          : `从你的商户「${merchant}」发出，不能撤回`,
      mid:
        method === "balance"
          ? "从你的🐟额转出，不能撤回"
          : "从你的商户发出，不能撤回",
      short: method === "balance" ? "转出去不能撤回" : "发出去不能撤回",
      title: `${amountText} 打赏给 @${owner.username}`,
      titleShort: `${formatWholeAmount(amount)} ${unit} 给 @${owner.username}`,
    };
  };
  const doneRow = (
    <div className="flex min-w-0 items-center gap-2.5">
      <span ref={doneMark} aria-hidden="true" className="tip-done size-9">
        <Check className="draw-tick size-5" strokeWidth={3} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold">
          已打赏 {formatWholeAmount(amount)} {unit}
        </div>
        <div className="truncate text-xs text-ink-3">{thanks}</div>
      </div>
      <button
        type="button"
        onClick={reset}
        className={cn(
          "tip-tap shrink-0 text-[13px] font-semibold text-[var(--t-ink)]",
          HIT_AREA,
        )}
      >
        再打赏
      </button>
    </div>
  );
  const failedRow = (to: Step) => (
    <div className="flex min-w-0 items-center gap-2.5">
      {back(to)}
      <span className="min-w-0 flex-1 text-sm text-ink-2">{problem}</span>
    </div>
  );

  // ——— one row (简洁): every step fits in 50px ———
  const oneRow = (): ReactNode => {
    switch (step) {
      case "idle":
        return firstRow;
      case "pick":
        return (
          <div className="flex min-w-0 items-center gap-2">
            {back("idle")}
            <div
              className="tip-options flex min-w-0 flex-1 gap-1.5"
              data-fit={fit}
            >
              {card.amounts.map((item, index) =>
                option(
                  item.amountMinor,
                  item.label,
                  () => startPay(item.amountMinor),
                  undefined,
                  `p${index}`,
                ),
              )}
            </div>
          </div>
        );
      case "pay":
        return (
          <div className="flex min-w-0 items-center gap-2">
            {back("pick")}
            <span className="tip-v-wide grid shrink-0 justify-items-center leading-tight">
              <b className="text-[15px] font-semibold tabular-nums">
                {formatWholeAmount(amount)}
              </b>
              <small className="text-[11px] text-ink-3">LDC</small>
            </span>
            {methods()}
          </div>
        );
      case "making":
      case "sending":
        return (
          <div className="flex min-w-0 items-center gap-2">
            {back("pay")}
            <div className="min-w-0 flex-1">
              {sheen(
                step === "making" ? "正在生成付款链接…" : "正在从你的商户发出…",
              )}
            </div>
          </div>
        );
      case "link":
        return delivered ? (
          <div className="flex min-w-0 items-center gap-2">
            {back("pay")}
            <span className="min-w-0 flex-1 truncate text-sm text-ink-2">
              {waitLine(true)}
            </span>
            {checkButton(true)}
            {deliverButton(false)}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            {back("pay")}
            {problem ? (
              <span className="min-w-0 flex-1 truncate text-xs text-ink-3 select-all">
                {problem}
              </span>
            ) : null}
            {deliverButton(!problem)}
          </div>
        );
      case "confirm": {
        const text = confirmText();
        return (
          <div className="flex min-w-0 items-center gap-2">
            {back("pay")}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">
                <span className="tip-v-wide">{text.title}</span>
                <span className="tip-v-narrow">{text.titleShort}</span>
              </div>
              <div className="truncate text-xs text-ink-3">
                <span className="tip-v-long">{text.long}</span>
                <span className="tip-v-mid">{text.mid}</span>
                <span className="tip-v-short">{text.short}</span>
              </div>
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={!armed}
              onClick={confirm}
            >
              确认
            </Button>
          </div>
        );
      }
      case "done":
        return doneRow;
      case "failed":
        return failedRow("pay");
      default:
        return null;
    }
  };

  // ——— two rows (标准 without a list): every step fits in 90px ———
  const twoRows = (): ReactNode => {
    switch (step) {
      case "idle":
        return (
          <>
            {firstRow}
            {options}
          </>
        );
      case "other":
        return (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("idle")}
              <span className="flex-1 text-[15px] font-semibold">其他数额</span>
              <span className="text-xs text-ink-3">{amountRange}</span>
            </div>
            <OtherAmount value={other} onChange={setOther} onDone={startPay} />
          </>
        );
      case "pay":
        return (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("idle")}
              {what}
              <button
                type="button"
                onClick={() => go("msg", 1)}
                className={cn(
                  "tip-tap shrink-0 text-[13px] font-semibold text-[var(--t-ink)]",
                  HIT_AREA,
                )}
              >
                {message.trim() ? "留言 ✎" : "＋留言"}
              </button>
            </div>
            {methods()}
          </>
        );
      case "msg":
        return (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("pay")}
              <span className="flex-1 text-[15px] font-semibold">留言</span>
              <span className="text-xs text-ink-3">{msgHint}</span>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <TipInput
                value={message}
                onChange={setMessage}
                label="留言"
                placeholder="最多 50 个字"
                maxLength={TIP_LIMITS.messageMax}
                onEnter={() => go("pay", -1)}
                takesFocus
                enterKeyHint="done"
              />
              <Button variant="primary" size="sm" onClick={() => go("pay", -1)}>
                好
              </Button>
            </div>
          </>
        );
      case "making":
      case "sending":
        return (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("pay")}
              {what}
            </div>
            {sheen(
              step === "making" ? "正在生成付款链接…" : "正在从你的商户发出…",
            )}
          </>
        );
      case "link":
        return delivered ? (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("pay")}
              <span className="min-w-0 flex-1 truncate text-sm">
                {waitLine(false)}
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {deliverButton(false)}
              {checkButton(false)}
            </div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("pay")}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-sm",
                  problem && "text-ink-2 select-all",
                )}
              >
                {problem ?? "付款链接已生成，几分钟内有效"}
              </span>
            </div>
            <div className="flex min-w-0">{deliverButton(true)}</div>
          </>
        );
      case "confirm": {
        const text = confirmText();
        return (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {back("pay")}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">
                  {text.title}
                </div>
                <div className="truncate text-xs text-ink-3">
                  <span className="tip-v-long">{text.long}</span>
                  <span className="tip-v-mid">{text.mid}</span>
                </div>
              </div>
            </div>
            <div className="flex min-w-0">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                disabled={!armed}
                onClick={confirm}
              >
                确认打赏
              </Button>
            </div>
          </>
        );
      }
      case "done":
        return doneRow;
      case "failed":
        return failedRow("pay");
      default:
        return null;
    }
  };

  // ——— the whole card (标准 with a list): the list goes, the step takes its place ———
  const roomy = (): ReactNode => {
    if (step === "idle")
      return (
        <>
          <div className="grid h-[90px] content-center gap-2">
            {firstRow}
            {options}
          </div>
          <TipLists card={card} tab={tab} onTab={setTab} mine={mine} />
        </>
      );
    if (step === "done")
      return (
        <div className="grid h-full content-center justify-items-center gap-1.5 text-center">
          <span
            ref={doneMark}
            aria-hidden="true"
            className="tip-done mb-1 size-12"
          >
            <Check className="draw-tick size-6" strokeWidth={3} />
          </span>
          <div className="text-base font-semibold">
            已打赏 {formatWholeAmount(amount)} {unit}
          </div>
          <div className="text-xs text-ink-3">{thanks}</div>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={reset}
          >
            再打赏
          </Button>
        </div>
      );
    const amountBlock = (
      <div>
        <div className="text-[30px] font-bold leading-tight tabular-nums">
          {formatWholeAmount(amount)}{" "}
          <small className="text-sm font-semibold text-ink-3">
            {unit === "🐟" && step === "confirm" ? "🐟" : "LDC"}
          </small>
        </div>
        <div className="text-sm text-ink-2">打赏给 @{owner.username}</div>
      </div>
    );
    let body: ReactNode = null;
    let backTo: Step = "pay";
    if (step === "other") {
      backTo = "idle";
      body = (
        <>
          <div className="text-[15px] font-semibold">其他数额</div>
          <OtherAmount value={other} onChange={setOther} onDone={startPay} />
          <div className="text-xs text-ink-3">{amountRange}</div>
        </>
      );
    } else if (step === "pay") {
      backTo = "idle";
      body = (
        <>
          {amountBlock}
          <TipInput
            value={message}
            onChange={setMessage}
            label="留言"
            placeholder={`留言（${msgHint}）`}
            maxLength={TIP_LIMITS.messageMax}
          />
          {methods()}
        </>
      );
    } else if (step === "making" || step === "sending")
      body = (
        <>
          {amountBlock}
          {sheen(
            step === "making" ? "正在生成付款链接…" : "正在从你的商户发出…",
          )}
        </>
      );
    else if (step === "link")
      body = delivered ? (
        <>
          {amountBlock}
          <div className="text-sm">{waitLine(false)}</div>
          <div className="flex gap-2">
            {deliverButton(false)}
            {checkButton(false)}
          </div>
          <div className="text-xs text-ink-3">
            付完这里会自己变；没变就点“查一下”。
          </div>
        </>
      ) : (
        <>
          {amountBlock}
          <div className="flex">{deliverButton(true)}</div>
          <div
            className={cn(
              "text-xs text-ink-3",
              problem && "break-all select-all",
            )}
          >
            {problem ??
              (actions?.deliver === "open"
                ? "在新页面里输入 Credit 站的安全密码付款。链接几分钟内有效，过期了回来重新生成。"
                : "复制的是 Credit 站的付款页，在浏览器里打开，输入安全密码付款。几分钟内有效，过期了回来重新生成。")}
          </div>
        </>
      );
    else if (step === "confirm") {
      const text = confirmText();
      body = (
        <>
          {amountBlock}
          <div className="text-xs text-ink-3">
            <span className="tip-v-long">{text.long}</span>
            <span className="tip-v-mid">{text.mid}</span>
          </div>
          <div className="flex">
            <Button
              variant="primary"
              size="sm"
              className="flex-1"
              disabled={!armed}
              onClick={confirm}
            >
              确认打赏
            </Button>
          </div>
        </>
      );
    } else if (step === "failed")
      body = <div className="text-sm text-ink-2">{problem}</div>;
    return (
      <div className="grid h-full grid-rows-[auto_1fr] gap-1.5">
        <div className="flex">{back(backTo)}</div>
        <div className="grid min-w-0 content-center gap-2.5 pb-7">{body}</div>
      </div>
    );
  };

  const content = simple ? oneRow() : list ? roomy() : twoRows();
  const inner = height - 26;
  return (
    <Squircle radius={radius.pop}>
      <div
        // A preview looks as it will, and takes nothing.
        inert={!live || undefined}
        className={cn("tip-card px-3.5 py-3", className)}
        data-style={card.style}
        style={{
          ...paletteStyle(card.colors),
          height,
          maxWidth: MAX_WIDTH[card.style],
        }}
      >
        <div ref={stage} className="relative" style={{ height: inner }}>
          <AnimatePresence initial={false} custom={direction}>
            <motion.div
              key={step}
              data-step={step}
              custom={direction}
              variants={slide}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{
                duration: reduced ? 0 : 0.32,
                ease,
                opacity: { duration: reduced ? 0 : 0.24, ease },
              }}
              className={cn(
                "absolute inset-0 grid min-w-0 gap-2",
                !list || step !== "idle" ? "content-center" : "content-start",
              )}
            >
              {content}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Squircle>
  );
}

function TipInput({
  value,
  onChange,
  label,
  placeholder,
  maxLength,
  onEnter,
  takesFocus,
  inputMode,
  enterKeyHint,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Its name, said by screen readers: a placeholder is only a hint. */
  label: string;
  placeholder: string;
  maxLength: number;
  onEnter?: () => void;
  /** Its step is for typing it: focus comes here when the step opens. */
  takesFocus?: boolean;
  /** A phone's keyboard for it: numbers for an amount (sweep 2026-11-21, T3). */
  inputMode?: "decimal";
  /** The keyboard's Enter key, named only where Enter does something. */
  enterKeyHint?: "next" | "done";
}) {
  return (
    <Squircle radius={radius.input}>
      <input
        value={value}
        aria-label={label}
        data-step-focus={takesFocus || undefined}
        inputMode={inputMode}
        enterKeyHint={enterKeyHint}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (!onEnter || !isPlainEnter(event)) return;
          // Used up here: its step goes and focus moves to a button in the
          // next one, which the keypress still to come would press too.
          event.preventDefault();
          onEnter();
        }}
        // 16px: smaller, an iPhone zooms the page in on focus and leaves
        // it zoomed (the ☕ page, embeds outside the 社区; sweep 2026-11-21,
        // T2).
        className="h-10 min-w-0 flex-1 bg-white px-3 text-base text-ink shadow-[inset_0_0_0_1px_var(--t-line)] outline-none placeholder:text-ink-3 focus:shadow-[inset_0_0_0_2px_var(--t-accent)]"
      />
    </Squircle>
  );
}

function OtherAmount({
  value,
  onChange,
  onDone,
}: {
  value: string;
  onChange: (value: string) => void;
  onDone: (minor: number) => void;
}) {
  const typed = typedAmount(value);
  const parsed = /^\d{1,4}(\.\d{1,2})?$/.test(typed)
    ? Math.round(Number(typed) * 100)
    : null;
  const ok =
    parsed !== null &&
    parsed >= TIP_LIMITS.amountMinMinor &&
    parsed <= TIP_LIMITS.amountMaxMinor;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <TipInput
        value={value}
        onChange={onChange}
        label="其他数额"
        placeholder="多少 LDC"
        // “1,234.50”, copied with its separator, too.
        maxLength={8}
        onEnter={() => ok && onDone(parsed)}
        takesFocus
        inputMode="decimal"
        enterKeyHint="next"
      />
      <Button
        variant="primary"
        size="sm"
        disabled={!ok}
        onClick={() => ok && onDone(parsed)}
      >
        下一步
      </Button>
    </div>
  );
}

/**
 * How far a 目标 has come: a bar and “126 / 300” in LDC, or “12%” where the
 * figures leave the bar less than 24px. Both are there, in a box one line
 * high that wraps (styles.css): the figures go to the clipped second line
 * when they do not fit, and the percent, no wider than what they leave,
 * takes the first. No measuring, at any width.
 */
function GoalLine({ goal }: { goal: NonNullable<PublicTipCard["goal"]> }) {
  const part = goal.amountMinor
    ? (goal.reachedMinor / goal.amountMinor) * 100
    : 0;
  const bar = (
    <span className="tip-bar">
      <i style={{ width: `${Math.min(100, part)}%` }} />
    </span>
  );
  return (
    <div className="tip-goal">
      <span className="tip-goal-short" aria-hidden="true">
        {bar}
        {part > 0 && part < 1 ? "不到 1%" : `${Math.floor(part)}%`}
      </span>
      <span className="tip-goal-full">
        {bar}
        {formatWholeAmount(goal.reachedMinor)} /{" "}
        {formatWholeAmount(goal.amountMinor)}
      </span>
    </div>
  );
}

function amountTier(minor: number) {
  return minor >= 2000
    ? "tip-amount-tier-3"
    : minor >= 1000
      ? "tip-amount-tier-2"
      : "text-ink-2";
}

// The names slide sideways: in over 0.32 s from the side moved to, out
// over 0.18 s the other way, at once with less motion (tip-design §4).
// `direction` is 1 going to 总榜, -1 going back to 最近.
type ListTurn = { direction: number; reduced: boolean };
const listSlide = {
  enter: ({ direction }: ListTurn) => ({ opacity: 0, x: 12 * direction }),
  center: { opacity: 1, x: 0 },
  exit: ({ direction, reduced }: ListTurn) => ({
    opacity: 0,
    x: -12 * direction,
    transition: { duration: reduced ? 0 : 0.18, ease },
  }),
};

function TipLists({
  card,
  tab,
  onTab,
  mine,
}: {
  card: PublicTipCard;
  tab: "recent" | "top";
  onTab: (tab: "recent" | "top") => void;
  mine: string | null;
}) {
  const both = card.recent !== null && card.top !== null;
  const shown = both ? tab : card.recent ? "recent" : "top";
  const recent = (card.recent ?? []).slice(0, LIST_ROWS);
  const top = (card.top ?? []).slice(0, LIST_ROWS);
  const empty = shown === "recent" ? recent.length === 0 : top.length === 0;
  // The embed has no shell, so no MotionConfig: ask the system here.
  const reduced = useReducedMotionPref();
  // 总榜 sits right of 最近: going to it, the names move left.
  const turn: ListTurn = { direction: shown === "top" ? 1 : -1, reduced };
  return (
    <div className="relative grid min-w-0 gap-2 pt-2">
      <div className="flex h-6 min-w-0 items-center gap-2">
        {both ? (
          // The white face slides between the two halves, as the site's
          // Segmented does; it is the card's own (its colours, its size),
          // so not Segmented itself (sweep 2026-11-21, R3-TASTE-9).
          <span className="relative grid shrink-0 grid-cols-[1fr_1fr] rounded-[10px] bg-[color-mix(in_srgb,var(--t-accent)_10%,transparent)] p-0.5">
            <motion.span
              aria-hidden="true"
              className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-lg bg-white"
              initial={false}
              animate={{ x: shown === "top" ? "100%" : "0%" }}
              transition={{ duration: reduced ? 0 : durations.slide, ease }}
            />
            {(["recent", "top"] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={shown === key}
                onClick={() => onTab(key)}
                className={cn(
                  "relative rounded-lg px-2.5 py-0.5 text-[12.5px] transition-colors",
                  shown === key ? "font-semibold text-ink" : "text-ink-2",
                )}
              >
                {key === "recent" ? "最近" : "总榜"}
              </button>
            ))}
          </span>
        ) : (
          <span className="shrink-0 text-[12.5px] font-semibold text-ink-2">
            {shown === "recent" ? "最近打赏" : "总榜"}
          </span>
        )}
        <span className="flex-1" />
        <span className="truncate text-xs text-ink-3">
          这张卡 · {formatCount(card.tipperCount)} 人
        </span>
      </div>
      {/* The two lists overlap, the old one lifted out (popLayout), so the
          place is never empty between them; tip-design §4 times, and a
          plain swap when the system asks for less motion (sweep
          2026-11-21, R3-TASTE-9). */}
      <AnimatePresence initial={false} mode="popLayout" custom={turn}>
        <motion.div
          key={shown}
          custom={turn}
          variants={listSlide}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: reduced ? 0 : 0.32, ease }}
          className="grid min-w-0 gap-0.5"
        >
          {empty ? (
            <div className="grid h-[142px] place-items-center text-sm text-ink-3">
              还没有人打赏，来做第一个吧
            </div>
          ) : shown === "recent" ? (
            recent.map((row) => (
              <div
                key={row.id}
                className={cn(
                  "flex h-[34px] min-w-0 items-center gap-2 rounded-[10px] px-1 text-[13.5px]",
                  row.id === mine && "tip-mine",
                )}
              >
                <span className="max-w-[30%] shrink-0 truncate font-semibold">
                  {row.person ? row.person.displayName : "游客"}
                </span>
                <span className="min-w-0 flex-1 truncate text-ink-2">
                  {row.messageHidden ? "留言已隐藏" : row.message}
                </span>
                {/* The site's one “多久以前” (sweep 2026-11-21, A4): short
                    enough for the row, “昨天”, then “5 天前”. */}
                <span className="shrink-0 text-xs text-ink-3">
                  {agoLabel(row.at, Date.now(), {
                    days: true,
                    yesterday: true,
                  })}
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-lg px-2 py-0.5 font-semibold tabular-nums",
                    amountTier(row.amountMinor),
                  )}
                >
                  {formatWholeAmount(row.amountMinor)}
                  {row.method === "balance" ? " 🐟" : ""}
                </span>
              </div>
            ))
          ) : (
            top.map((row) => (
              <div
                key={row.person.username}
                className="flex h-[34px] min-w-0 items-center gap-2 px-1 text-[13.5px]"
              >
                <span className="w-5 shrink-0 text-center font-bold text-ink-3 tabular-nums">
                  {row.rank}
                </span>
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {row.person.displayName}
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-lg px-2 py-0.5 font-semibold tabular-nums",
                    amountTier(row.amountMinor),
                  )}
                >
                  {formatWholeAmount(row.amountMinor)}
                </span>
              </div>
            ))
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
