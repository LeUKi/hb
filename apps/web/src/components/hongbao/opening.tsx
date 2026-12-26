import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createOpeningFx,
  type OpeningFx,
  openingTimes,
  type Spot,
} from "./opening-fx";

/** Seconds from now until `at` seconds after `since` (performance.now()). */
export const secondsLeft = (since: number, at: number) =>
  Math.max(0, at - (performance.now() - since) / 1000);

/** A 手气王 known later than this after the claim is no part of its opening. */
const CROWN_WITHIN = 6;

/**
 * 开包 (docs/redesign/05 §11): 聚金, and 满堂彩 for a 手气王. The gold is on
 * a canvas over the page (opening-fx.ts), the rays under the result; both
 * are there only while they move. HongbaoHero draws it, on 红包站 and in the
 * 社区小程序 alike.
 */
export function Opening({
  frameRef,
  resultRef,
  waiting,
  play,
  won,
  king,
  since,
  delay,
}: {
  /** The cover's frame: the seal sits on the middle of its lower edge. */
  frameRef: RefObject<HTMLElement | null>;
  /** 我的结果, with the amount the gold makes. */
  resultRef: RefObject<HTMLElement | null>;
  /** A claim pressed on this page is being confirmed. */
  waiting: boolean;
  play: boolean;
  won: boolean;
  /** They have 手气王 (read with the 名单, a moment after the claim). */
  king: boolean;
  /** When the opening began (performance.now()). */
  since: number;
  /** D: seconds from then until the seal is pressed in. */
  delay: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const rays = useRef<HTMLDivElement>(null);
  const fx = useRef<OpeningFx | null>(null);
  const [alive, setAlive] = useState(false);
  const [played, setPlayed] = useState(false);
  const [crowned, setCrowned] = useState<"rays" | "over" | null>(null);
  const crowning =
    play &&
    king &&
    crowned === null &&
    performance.now() - since < CROWN_WITHIN * 1000;
  const wanted = waiting || (play && !played) || crowning;
  if (wanted && !alive) setAlive(true);

  // Read as it ends, by an engine made before.
  const playing = useRef(play);
  playing.current = play;

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!alive || !element) return;
    // The seal's own size, kept for when it is gone; a draw's result has
    // none, so as 红包站's --seal is worked out: a fifth of the page's width.
    const button = frameRef.current?.querySelector<HTMLElement>(
      '[data-hb-part="seal"]',
    );
    const r = button?.offsetWidth
      ? button.offsetWidth / 2
      : Math.min(56, Math.max(38, element.clientWidth * 0.1));
    const seal = (): Spot => {
      const frame = frameRef.current?.getBoundingClientRect();
      const own = element.getBoundingClientRect();
      if (!frame) return { x: own.width / 2, y: own.height / 2, r };
      return {
        x: frame.left - own.left + frame.width / 2,
        y: frame.bottom - own.top,
        r,
      };
    };
    const engine = createOpeningFx(element, {
      seal,
      onRest: (late) => {
        setAlive(false);
        if (!late || !playing.current) return;
        setPlayed(true);
        // Its rays too, if their time came while the page was not seen.
        setCrowned("over");
      },
    });
    fx.current = engine;
    return () => {
      engine.dispose();
      fx.current = null;
    };
  }, [alive, frameRef]);

  // Effects, not layout effects: 我的结果 comes after this in the page, and
  // its amount is measured.
  useEffect(() => {
    if (alive) fx.current?.gather(waiting);
  }, [alive, waiting]);

  useEffect(() => {
    if (!alive || !play || played) return;
    fx.current?.burst(
      secondsLeft(since, delay),
      won
        ? (resultRef.current?.querySelector<HTMLElement>(".hb-result-amount") ??
            null)
        : null,
    );
    // Burst once: StrictMode's second run makes a new canvas, and again.
    const timer = window.setTimeout(() => setPlayed(true), 1000);
    return () => window.clearTimeout(timer);
  }, [alive, play, played, won, since, delay, resultRef]);

  useEffect(() => {
    if (!alive || !crowning) return;
    const after = secondsLeft(since, delay + openingTimes.crown);
    fx.current?.crown(
      after,
      () =>
        resultRef.current?.querySelector<HTMLElement>(
          '.title-badge[data-title="highest"]',
        ) ?? null,
    );
    const timer = window.setTimeout(() => {
      const amount = resultRef.current
        ?.querySelector(".hb-result-amount")
        ?.getBoundingClientRect();
      const own = canvas.current?.getBoundingClientRect();
      if (amount && own && rays.current)
        rays.current.style.top = `${amount.top - own.top + amount.height / 2}px`;
      setCrowned("rays");
    }, after * 1000);
    return () => window.clearTimeout(timer);
  }, [alive, crowning, since, delay, resultRef]);

  if (!alive && crowned !== "rays") return null;
  return (
    <>
      {king && crowned !== "over" && (
        <div aria-hidden="true" className="hb-opening">
          <div
            ref={rays}
            className="hb-rays"
            data-play={crowned === "rays" || undefined}
            onAnimationEnd={() => setCrowned("over")}
          />
        </div>
      )}
      {alive && (
        <div aria-hidden="true" className="hb-opening z-40">
          <canvas
            ref={canvas}
            // Cut off at the page's end, never stretched (opening-fx.ts).
            className="block size-full object-cover object-left-top"
          />
        </div>
      )}
    </>
  );
}

/**
 * The amount the gold makes: its characters show one after another, gold as
 * the specks land in them, then in the result's own colour. One element per
 * character, so the text reads (and copies) as the amount.
 */
export function GatheredAmount({
  text,
  delay,
}: {
  text: string;
  delay: number;
}) {
  const glyphs = Array.from(text);
  return glyphs.map((glyph, index) => (
    <span
      // biome-ignore lint/suspicious/noArrayIndexKey: characters of one text.
      key={index}
      data-glyph=""
      className="hb-glyph"
      style={{
        animationDelay: `${delay + openingTimes.digits + openingTimes.digitsFor * (index / Math.max(1, glyphs.length - 1))}s`,
      }}
    >
      {glyph}
    </span>
  ));
}
