import {
  clamp,
  lerp,
  type Part,
  ramp,
  SpringMotion,
  type Values,
} from "../../lib/spring";
import {
  box,
  copyOf,
  lettersOf,
  move,
  type Origin,
  px,
  reduced,
  stage,
  type Words,
  wordsOf,
} from "./flight-parts";

/**
 * 发出 (docs/redesign/05 §12b): 保存并开放 went through. The step being
 * filled in becomes the letter, its title moving to where the cover has it;
 * the cover comes down over it, the seal lands with a ring and one sweep of
 * light, and 分享 opens by itself. A tap or a key goes straight to that.
 *
 * What comes down is the page's own cover, seal and all: only the letter,
 * what is written on it and the ring are a layer of this file's, under and
 * over the page, gone when it is done.
 *
 * Once for each opening, from the form that sent it: the form says so as it
 * leaves (formSent), its page takes it up as it arrives (pageOfSent), and
 * nothing is kept. Reloading, Back and Forward find nothing here.
 */

/** Seconds until the seal meets the cover. */
const HIT = 0.9;

type Rect = { left: number; top: number; width: number; height: number };

/** The form as it was when it left. */
type Left = {
  paper: Rect;
  /** The steps answered, over the paper: they slide into it. */
  strips: (Rect & { copy: HTMLElement })[];
  title: { text: string; left: number; middle: number; size: number } | null;
  color: string;
};

/**
 * t: the letter, 0 as the form's card. c: the cover, 0 above the window.
 * s: the seal, 0 in the air. h: px the cover gives under it. g: the ring.
 * b: what is below the cover.
 */
type Key = "f" | "t" | "c" | "s" | "h" | "g" | "b";

let waiting: { id: string; left: Left | null } | null = null;
let running: { id: string; stop: () => void } | null = null;

const rectOf = (element: Element, origin: Origin): Rect => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left: left - origin.left, top: top - origin.top, width, height };
};

function formLeft(host: HTMLElement): Left | null {
  const origin = host.getBoundingClientRect();
  const seen = (rect: Rect) =>
    rect.top + rect.height > 72 && rect.top < host.clientHeight - 24;
  const input = host.querySelector<HTMLInputElement>("#hb-title");
  const open = [...host.querySelectorAll<HTMLElement>(".step-card[data-open]")];
  const card =
    open.find((step) => step.contains(input)) ??
    open.filter((step) => seen(rectOf(step, origin))).at(-1);
  if (!card) return null;
  const paper = rectOf(card, origin);
  if (!seen(paper)) return null;
  const field = input && card.contains(input) ? input : null;
  const style = field && getComputedStyle(field);
  const at = field && rectOf(field, origin);
  return {
    paper,
    strips: [
      ...host.querySelectorAll<HTMLElement>(".step-card:not([data-open])"),
    ].flatMap((strip) => {
      const rect = rectOf(strip, origin);
      return seen(rect) && rect.top < paper.top
        ? [{ ...rect, copy: copyOf(strip) }]
        : [];
    }),
    title:
      field && style && at && field.scrollWidth <= field.clientWidth
        ? {
            text: field.value.trim() || field.placeholder,
            left: at.left + Number.parseFloat(style.paddingLeft),
            middle: at.top + at.height / 2,
            size: Number.parseFloat(style.fontSize),
          }
        : null,
    color: getComputedStyle(card).color,
  };
}

/**
 * The form's 红包 is open and its page comes next. `read`: the page has its
 * 红包 to draw at once; without it there is nothing to bring down, and only
 * 分享 opens.
 */
export function formSent(id: string, read: boolean) {
  running?.stop();
  const host = stage();
  const film = read && host && !reduced() && !document.hidden;
  waiting = { id, left: film ? formLeft(host) : null };
}

/** This page comes with the film: it is there at once (ViewFrame). */
export function isSentTo(id: string) {
  return waiting?.id === id && waiting.left !== null;
}

/** Another page is shown: nothing of it is left to happen. */
export function sentMoved(activity: string | null) {
  if (waiting && waiting.id !== activity) waiting = null;
  if (running && running.id !== activity) running.stop();
}

/** The 红包 page is there; `share` opens its 分享. */
export function pageOfSent(
  id: string,
  article: HTMLElement,
  share: () => void,
) {
  if (waiting?.id !== id) return;
  const { left } = waiting;
  waiting = null;
  if (left) {
    // Once React has placed the page (as card-flight.ts), still unpainted.
    queueMicrotask(() => {
      const host = stage();
      if (
        !host ||
        !article.isConnected ||
        !film(id, host, article, left, share)
      )
        plain(id, share);
    });
    return;
  }
  plain(id, share);
}

/** The page came in as any does: 分享 once it stands. */
function plain(id: string, share: () => void) {
  const timer = window.setTimeout(
    () => {
      running = null;
      share();
    },
    reduced() ? 0 : 500,
  );
  running = {
    id,
    stop: () => {
      window.clearTimeout(timer);
      running = null;
    },
  };
}

/** Its lines as they are broken, each by itself; not what is cut off. */
function linesOf(words: Words, shown: number) {
  const lines: { text: string; left: number }[] = [];
  for (const letter of words.letters) {
    if (letter.line >= shown) break;
    const line = lines[letter.line];
    if (line) line.text += letter.text;
    else lines[letter.line] = { text: letter.text, left: letter.left };
  }
  const last = lines.at(-1);
  if (words.cut && last) last.text = last.text.replace(/.$/u, "…");
  return lines;
}

function film(
  id: string,
  host: HTMLElement,
  article: HTMLElement,
  left: Left,
  share: () => void,
) {
  const one = (part: string) => article.querySelector<HTMLElement>(part);
  const frame = one('[data-hb-part="hero"]');
  const cover = one('[data-hb-part="cover"]');
  const inner = cover?.firstElementChild;
  const seal = one('[data-hb-part="seal"]');
  const title = one('[data-fly="title"]');
  const scroller = article.parentElement;
  if (!frame || !cover || !inner || !seal || !title || !scroller) return false;
  const origin = host.getBoundingClientRect();
  const red = rectOf(cover, origin);
  const coin = rectOf(seal, origin);
  const curve = Number.parseFloat(
    getComputedStyle(cover).borderBottomLeftRadius.split(" ").at(-1) ?? "0",
  );

  const under = box("hb-send");
  const over = box("hb-send hb-send-over");
  for (const layer of [under, over]) {
    layer.setAttribute("aria-hidden", "true");
    layer.inert = true;
  }
  const parts: Part<Key>[] = [];
  const add = (node: HTMLElement, frameOf: Part<Key>[1], layer = under) => {
    layer.append(node);
    parts.push([node, frameOf]);
  };
  /** Covered by now: nothing of the letter shows past the landed cover. */
  const until = (v: Values<Key>, opacity = 1) => (v.c > 0.985 ? 0 : opacity);

  // The letter: about as wide as the form's card, and as long as the cover
  // hides whole, down to its curve.
  const { paper } = left;
  const width = Math.min(red.width - 20, paper.width + 20);
  const side = Math.sqrt(1 - (width / red.width) ** 2);
  const letter = {
    left: red.left + (red.width - width) / 2,
    top: 72,
    height: red.top + red.height - curve * (1 - side) - 8 - 72,
  };
  const sx = paper.width / width;
  const sy = paper.height / letter.height;
  // The steps go first, under the letter.
  left.strips.forEach((strip, index) => {
    const node = box("hb-send-part", {
      width: px(strip.width),
      height: px(strip.height),
    });
    node.append(strip.copy);
    add(node, (v) => ({
      transform: move(
        strip.left,
        strip.top + (paper.top - strip.top + 6) * clamp(v.f, 0, 1.05),
      ),
      opacity: 1 - ramp(v.f, 0.35 + 0.1 * index, 0.7 + 0.1 * index),
    }));
  });
  add(
    box("hb-send-part hb-send-letter", {
      width: px(width),
      height: px(letter.height),
      borderRadius: `${px(16 / sx)} / ${px(16 / sy)}`,
    }),
    (v) => ({
      transform: move(
        lerp(paper.left, letter.left, v.t),
        lerp(paper.top, letter.top, v.t),
        lerp(sx, 1, v.t),
        lerp(sy, 1, v.t),
      ),
      opacity: until(v),
    }),
  );

  // What is written on it, where the cover will have it: as the cover's
  // edge comes past, ink turns into cream.
  const write = (element: HTMLElement | null, from: typeof left.title) => {
    if (!element) return;
    const words = wordsOf(element, origin);
    const shown = Math.max(1, Math.round(element.clientHeight / words.line));
    const lines = linesOf(words, shown);
    const single = lines.length === 1 && !words.cut ? lines[0] : undefined;
    lines.forEach((line, index) => {
      const node = box("hb-send-part");
      const text = lettersOf(line.text, words);
      text.style.color = left.color;
      node.append(text);
      const top = words.top + index * words.line;
      if (from && single && from.text === words.text) {
        const scale = from.size / words.size;
        add(node, (v) => ({
          transform: move(
            lerp(from.left, line.left, v.t),
            lerp(from.middle, top + words.line / 2, v.t) -
              (words.line / 2) * lerp(scale, 1, v.t),
            lerp(scale, 1, v.t),
          ),
          opacity: until(v),
        }));
        return;
      }
      add(node, (v) => ({
        transform: move(line.left, top + 14 * (1 - v.t)),
        opacity: until(v, ramp(v.t, 0.86, 1)),
      }));
    });
  };
  write(title, left.title);
  write(one('[data-fly="name"]'), null);

  // The cover itself, from above the window. What is on it stays where it
  // is meanwhile, uncovered by the red as it comes.
  const far = -(red.top + red.height + 40);
  parts.push(
    [frame, (v) => ({ transform: `translateY(${px(far * (1 - v.c) + v.h)})` })],
    [inner, (v) => ({ transform: `translateY(${px(-far * (1 - v.c))})` })],
    [
      seal,
      (v) => ({
        transform: `scale(${lerp(1.9, 1, v.s).toFixed(4)})`,
        opacity: ramp(v.s, 0.02, 0.4),
      }),
    ],
  );
  add(
    box("hb-send-part hb-send-ring", {
      width: px(coin.width),
      height: px(coin.height),
      transformOrigin: "50% 50%",
    }),
    (v) => ({
      transform: move(coin.left, coin.top, lerp(0.95, 2.3, v.g)),
      opacity: v.g > 0 && v.g < 1 ? 0.85 * (1 - v.g) : 0,
    }),
    over,
  );
  for (const child of article.children)
    if (
      !child.matches('[data-hb-part="hero"], .sr-only') &&
      child.getBoundingClientRect().width > 0
    )
      parts.push([
        child,
        (v) => ({
          transform: `translateY(${px(16 * (1 - v.b))})`,
          opacity: ramp(v.b, 0, 1),
        }),
      ]);

  host.append(under, over);
  scroller.style.zIndex = "2";
  const motion = new SpringMotion<Key>({
    f: 0,
    t: 0,
    c: 0,
    s: 0,
    h: 0,
    g: 0,
    b: 0,
  });
  motion.recast(parts);
  const done = motion.go({
    f: [1, { period: 0.4, damping: 0.95 }],
    t: [1, { period: 0.44, damping: 0.86, delay: 0.05 }],
    c: [1, { period: 0.48, damping: 0.86, delay: 0.36 }],
    s: [1, { duration: 0.15, delay: HIT - 0.15, ease: (k) => k ** 3 }],
    h: [0, { period: 0.26, damping: 0.42, delay: HIT, push: 190, still: 5 }],
    g: [1, { duration: 0.5, delay: HIT, ease: (k) => 1 - (1 - k) ** 3 }],
    b: [1, { period: 0.42, damping: 1, delay: HIT + 0.06 }],
  });
  const light = one(".hb-cover-sweep")?.animate(
    [{ transform: "translateX(-70%)" }, { transform: "translateX(70%)" }],
    {
      pseudoElement: "::after",
      duration: 600,
      delay: HIT * 1000,
      easing: "cubic-bezier(0.2, 0, 0, 1)",
    },
  );

  const listening = new AbortController();
  const clear = () => {
    listening.abort();
    motion.clear();
    light?.cancel();
    under.remove();
    over.remove();
    scroller.style.removeProperty("z-index");
    if (running === mine) running = null;
  };
  const mine = {
    id,
    // Left halfway: out with the page, as it is.
    stop: () => {
      listening.abort();
      running = null;
      const out = [under, over].map((layer) =>
        layer.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 140,
          fill: "forwards",
        }),
      );
      void Promise.allSettled(out.map((fade) => fade.finished)).then(clear);
    },
  };
  running = mine;
  skippable(listening.signal, () => motion.finish());
  void done.then((landed) => {
    if (!landed || running !== mine) return;
    clear();
    share();
  });
  return true;
}

/** A tap anywhere, a key, a scroll: to the end. The tap does only that. */
function skippable(signal: AbortSignal, skip: () => void) {
  const capture = { signal, capture: true };
  window.addEventListener(
    "pointerdown",
    () => {
      // What the same tap still brings (focus where it was, a click) is not
      // for the page, nor for 分享 opening under it.
      const tap = new AbortController();
      const swallow = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      const options = { signal: tap.signal, capture: true };
      window.addEventListener("mousedown", swallow, options);
      window.addEventListener("click", swallow, options);
      const over = () => window.setTimeout(() => tap.abort(), 100);
      window.addEventListener("pointerup", over, options);
      window.addEventListener("pointercancel", over, options);
      skip();
    },
    capture,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      skip();
    },
    capture,
  );
  window.addEventListener("wheel", skip, { signal, passive: true });
  window.addEventListener("resize", skip, { signal });
}
