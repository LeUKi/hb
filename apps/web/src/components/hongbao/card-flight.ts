import type { SquareRecord } from "../../lib/records";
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
  type Letter,
  lettersOf,
  move,
  type Origin,
  px,
  reduced,
  stage,
  standing,
  type Words,
  wordsOf,
} from "./flight-parts";

/**
 * 点开 (docs/redesign/05 §12a): a card in 红包广场 grows into the cover of
 * its 红包 page, and Back shrinks the cover into the card again.
 *
 * What moves is a layer of its own between the two pages: the red, and
 * copies of the avatar, the name, the title and the seal, each going from
 * its place on the card to its place on the cover. The page's own are
 * hidden meanwhile ([data-flown], styles.css), and everything else on the
 * page rides along and fades in. When the red has landed the layer goes,
 * and what is drawn is the page itself. So neither the card nor the cover
 * knows about any of this, but for the data-fly marks on what travels.
 *
 * One way or the other, it is one motion (lib/spring.ts): Back halfway
 * turns it round from where it is, at the speed it has.
 *
 * 代码判定's black lacquer goes the same way (05 §14). Its 回纹 would be bent
 * on the way, so it fades off the card as it leaves and comes up on the
 * page's cover in the last of the way, where it is all but its own size.
 *
 * Not for: reduced motion, a card or a cover off the screen. Those keep the
 * fade.
 */

/** The red over the window's top edge once landed: its springing past. */
const OVER = 40;
/** The card's corner (HongbaoCard's Squircle). */
const CARD_CORNER = 20;

type Spot = { left: number; top: number; size: number };

/** One end of the way: the card, or the page. */
type Look = {
  left: number;
  width: number;
  top: number;
  bottom: number;
  curve: number;
  ended: boolean;
  /** 代码判定's lacquer, not red. */
  code: boolean;
  avatar: Spot & { element: HTMLElement };
  name: Words;
  title: Words;
  /** Its middle; none on the small cover. */
  seal: { x: number; size: number; element: HTMLElement } | null;
};

/**
 * p and seal: 0 on the card, 1 on the page (the seal swings more). head
 * and foot: px still to make up where the page turned out to have its title
 * or its curved edge elsewhere. fresh: what only the page's read brought.
 */
type Key = "p" | "seal" | "head" | "foot" | "fresh";
type Along = (values: Values<Key>) => number;

/** The card's look, or the page's; null when something is not there. */
function lookOf(root: HTMLElement, origin: Origin): Look | null {
  const one = (part: string) => root.querySelector<HTMLElement>(part);
  const red = one('.hb-card-cover, [data-hb-part="cover"]');
  const avatar = one('[data-fly="avatar"] .avatar-ring');
  const name = one('[data-fly="name"]');
  const title = one('[data-fly="title"]');
  if (!red || !avatar || !name || !title) return null;
  const box = red.getBoundingClientRect();
  const face = avatar.getBoundingClientRect();
  const seal = one(".hb-card-seal, .hb-seal");
  const coin = seal?.getBoundingClientRect();
  return {
    left: box.left - origin.left,
    width: box.width,
    top: box.top - origin.top,
    bottom: box.bottom - origin.top,
    // "50% 51.12px"
    curve: Number.parseFloat(
      getComputedStyle(red).borderBottomLeftRadius.split(" ").at(-1) ?? "0",
    ),
    ended: red.closest(".hb-ended") !== null,
    code: red.closest(".hb-code") !== null,
    avatar: {
      element: avatar,
      left: face.left - origin.left,
      top: face.top - origin.top,
      size: face.width,
    },
    name: wordsOf(name, origin),
    title: wordsOf(title, origin),
    seal:
      seal && coin
        ? {
            element: seal,
            x: coin.left - origin.left + coin.width / 2,
            size: coin.width,
          }
        : null,
  };
}

/**
 * The red of one that is over: what .hb-ended's filter makes of each colour
 * (saturate 0.18, brightness 0.92), worked out beforehand. As a filter it
 * would be worked out again in every frame of the way.
 */
function greyed(face: HTMLElement) {
  const probe = box("", { display: "none" });
  document.body.append(probe);
  for (const name of ["top", "mid", "bottom", "rim", "glow"]) {
    probe.style.color =
      name === "glow" ? "rgb(255 168 120)" : `var(--color-cover-${name})`;
    const [r = 0, g = 0, b = 0] = (
      getComputedStyle(probe).color.match(/[\d.]+/g) ?? []
    ).map(Number);
    const grey = 0.82 * (0.213 * r + 0.715 * g + 0.072 * b);
    const [x, y, z] = [r, g, b].map((part) => 0.92 * (grey + 0.18 * part));
    face.style.setProperty(
      name === "glow" ? "--glow" : `--color-cover-${name}`,
      `rgb(${x} ${y} ${z}${name === "glow" ? " / 0.24" : ""})`,
    );
  }
  probe.remove();
}

/**
 * One thing that travels, `inside` it as it is. Grey, that is `inside`'s
 * own: painted once with it, not worked out in every frame. On the lacquer
 * it is drawn in its gold, or its silver.
 */
function partOf(inside: HTMLElement, ended: boolean, code: boolean) {
  const node = box(code ? "hb-flight-part hb-code" : "hb-flight-part");
  if (ended) (code ? node : inside).classList.add("hb-ended");
  node.append(inside);
  return node;
}

class Flight {
  readonly id: string;
  private readonly host: HTMLElement;
  private readonly root = box("hb-flight");
  private readonly motion: SpringMotion<Key>;
  private card: Look;
  private page: Look;
  private article: HTMLElement;
  /** What it scrolls in, over the red while it travels. */
  private scroller: HTMLElement | null;
  /** The card itself, its red hidden while this one is out. */
  private cardElement: HTMLElement | null = null;
  private to: "page" | "card";
  /** The page as read, not its stand-in drawn from the card. */
  private real: boolean;
  private listening = new AbortController();

  constructor(
    id: string,
    host: HTMLElement,
    ends: { card: Look; page: Look },
    article: HTMLElement,
    real: boolean,
    from: "card" | "page",
    element: HTMLElement | null,
  ) {
    this.id = id;
    this.host = host;
    this.card = ends.card;
    this.page = ends.page;
    this.article = article;
    this.scroller = article.parentElement;
    this.real = real;
    this.to = from === "card" ? "page" : "card";
    const p = from === "card" ? 0 : 1;
    this.motion = new SpringMotion<Key>({
      p,
      seal: p,
      head: 0,
      foot: 0,
      fresh: real ? 1 : 0,
    });
    this.root.setAttribute("aria-hidden", "true");
    this.root.inert = true;
    host.append(this.root);
    this.cast();
    this.take(element);
  }

  /** Every part and where it is at any p: 0 on the card, 1 on the page. */
  private cast() {
    standing(this.article);
    const { card, page } = this;
    const parts: Part<Key>[] = [];
    const nodes: Element[] = [];
    const add = (node: Element, frame: Part<Key>[1]) => {
      nodes.push(node);
      parts.push([node, frame]);
    };
    const at =
      (from: number, to: number): Along =>
      (v) =>
        lerp(from, to, v.p);

    // The red: a window rounded above for its sides, a body stretched in
    // it, and the curved edge by itself, so that it is never bent.
    const height = page.bottom - page.top;
    const body = height - page.curve + OVER + 2;
    const left = at(card.left, page.left);
    const width = at(card.width / page.width, 1);
    const top = at(card.top, page.top - OVER);
    const bottom = (v: Values<Key>) =>
      lerp(card.bottom, page.bottom, v.p) + v.foot;
    const curve = (v: Values<Key>) =>
      lerp(card.curve, page.curve, clamp(v.p, 0, 1.1));
    const { code } = page;
    const paint = (ended: boolean, shows?: (p: number) => number) => {
      const face = box("hb-flight-face");
      if (code) face.classList.add("hb-code");
      if (ended && code) face.classList.add("hb-ended");
      else if (ended) greyed(face);
      face.style.setProperty("--w", px(page.width));
      face.style.setProperty("--h", px(height));
      face.style.setProperty("--c", px(page.curve));
      const drop = box("hb-flight-drop");
      const window = box("hb-flight-window", {
        height: px(body + 90),
        borderRadius: `${px((CARD_CORNER * page.width) / card.width)} ${px((CARD_CORNER * page.width) / card.width)} 0 0 / ${CARD_CORNER}px ${CARD_CORNER}px 0 0`,
      });
      const red = box("hb-flight-body", { height: px(body) });
      const edge = box("hb-flight-edge");
      window.append(red);
      face.append(drop, window, edge);
      nodes.push(face);
      const edgeAt = (v: Values<Key>) =>
        move(left(v), bottom(v) - curve(v), width(v), curve(v) / page.curve);
      parts.push(
        [drop, (v) => ({ transform: edgeAt(v), opacity: ramp(v.p, 0.4, 1) })],
        [window, (v) => ({ transform: move(left(v), top(v), width(v), 1) })],
        [
          red,
          (v) => ({
            transform: move(
              0,
              0,
              1,
              Math.max(0, bottom(v) - curve(v) + 2 - top(v)) / body,
            ),
          }),
        ],
        [edge, (v) => ({ transform: edgeAt(v) })],
      );
      if (code) {
        // Its rim is metal, 3px out from under the face.
        const rim = box("hb-flight-rim");
        edge.before(rim);
        parts.push([
          rim,
          (v) => ({
            transform: move(
              left(v),
              bottom(v) - curve(v) + lerp(2, 3, v.p),
              width(v),
              curve(v) / page.curve,
            ),
          }),
        ]);
        // The page's 回纹, in the face's own pieces, so where it lands it is
        // the page's to the pixel; and the card's, at its size, on its way out.
        for (const piece of [red, edge]) {
          const fret = box("hb-flight-fret");
          piece.append(fret);
          parts.push([fret, (v) => ({ opacity: ramp(v.p, 0.72, 1) })]);
        }
        const fret = box("hb-flight-card-fret", {
          width: px(card.width),
          height: px(card.bottom - card.top),
          borderRadius: `${CARD_CORNER}px ${CARD_CORNER}px 50% 50% / ${CARD_CORNER}px ${CARD_CORNER}px ${px(card.curve)} ${px(card.curve)}`,
        });
        face.append(fret);
        parts.push([
          fret,
          (v) => ({
            transform: move(left(v), top(v)),
            opacity: 1 - ramp(v.p, 0, 0.25),
          }),
        ]);
      }
      if (shows) parts.push([face, (v) => ({ opacity: shows(v.p) })]);
    };
    paint(page.ended);
    // Over for everyone but not for one who took part: grey turns to red.
    if (card.ended !== page.ended)
      paint(card.ended, (p) => 1 - ramp(p, 0.05, 0.6));
    const grey = card.ended && page.ended;

    // Who sent it.
    const { avatar } = page;
    add(partOf(copyOf(avatar.element), grey, code), (v) => ({
      transform: move(
        lerp(card.avatar.left, avatar.left, v.p),
        lerp(card.avatar.top, avatar.top, v.p) + v.head,
        lerp(card.avatar.size / avatar.size, 1, v.p),
      ),
    }));

    // Its words, in as few pieces as keep a line on either side.
    const words = (from: Words, to: Words) => {
      const scale = at(from.size / to.size, 1);
      const middle = (end: Words, line: number) =>
        end.top + (line + 0.5) * end.line;
      if (
        from.cut ||
        to.cut ||
        from.text !== to.text ||
        from.letters.length !== to.letters.length
      ) {
        // Not the same words on both: one fades into the other.
        const up = middle(from, 0) - middle(to, 0);
        for (const [end, shows] of [
          [from, (p: number) => 1 - ramp(p, 0, 0.35)],
          [to, (p: number) => ramp(p, 0.3, 0.75)],
        ] as const) {
          const copy = copyOf(end.element);
          copy.style.cssText = `width:${px(end.element.offsetWidth)};max-width:none;`;
          const node = partOf(
            copy,
            end === from ? card.ended : page.ended,
            code,
          );
          const rest = end === from ? 0 : 1;
          add(node, (v) => ({
            transform: move(end.left, end.top + up * (rest - v.p) + v.head, 1),
            opacity: shows(v.p),
          }));
        }
        return;
      }
      // In pieces, each on one line at either end.
      const pieces: { text: string; from: Letter; to: Letter }[] = [];
      from.letters.forEach((letter, index) => {
        const next = to.letters[index];
        const last = pieces.at(-1);
        if (!next) return;
        if (last?.from.line === letter.line && last.to.line === next.line)
          last.text += next.text;
        // A line does not begin with the space it was broken at.
        else if (next.text.trim())
          pieces.push({ text: next.text, from: letter, to: next });
      });
      const [lead] = pieces;
      if (!lead) return;
      const rise = (v: Values<Key>) =>
        lerp(middle(from, lead.from.line), middle(to, lead.to.line), v.p) +
        v.head;
      const put = (
        piece: string,
        line: number,
        x: Along,
        y: Along,
        size: Along,
        shows?: (p: number) => number,
      ) => {
        const node = partOf(lettersOf(piece, to, line), grey, code);
        add(node, (v) => ({
          transform: move(x(v), y(v) - (to.line / 2) * size(v), size(v)),
          ...(shows ? { opacity: shows(v.p) } : {}),
        }));
      };
      // Broken at the same places, every line goes as it is. Broken
      // elsewhere, the first piece does; the others would cross it and each
      // other, so they go where they were and come where they will be.
      const same = pieces.every((piece) => piece.from.line === piece.to.line);
      const start = middle(from, lead.from.line);
      const end = middle(to, lead.to.line);
      pieces.forEach((piece, index) => {
        const { from: a, to: b, text } = piece;
        const tall = middle(from, a.line) - start;
        const low = middle(to, b.line) - end;
        if (index === 0 || (same && pieces.length === 2)) {
          put(
            text,
            b.line,
            at(a.left, b.left),
            (v) => rise(v) + lerp(tall, low, v.p),
            scale,
          );
          return;
        }
        put(
          text,
          b.line,
          (v) => a.left + (lead.to.left - lead.from.left) * v.p,
          (v) => rise(v) + tall,
          () => from.size / to.size,
          (p) => 1 - ramp(p, 0.02, 0.28),
        );
        put(
          text,
          b.line,
          () => b.left,
          (v) => rise(v) + low,
          () => 1,
          (p) => ramp(p, 0.4, 0.75),
        );
      });
    };
    words(card.name, page.name);
    words(card.title, page.title);

    // The seal, on the edge all the way.
    const seals = [
      page.seal && ([page.seal, undefined] as const),
      card.seal &&
        (!page.seal ||
          page.seal.element.textContent !== card.seal.element.textContent) &&
        ([
          card.seal,
          (p: number) =>
            1 - ramp(p, page.seal ? 0.1 : 0, page.seal ? 0.6 : 0.4),
        ] as const),
    ];
    for (const entry of seals) {
      if (!entry) continue;
      const [seal, shows] = entry;
      const small = card.seal ?? seal;
      const large = page.seal ?? { ...seal, x: page.left + page.width / 2 };
      const copy = copyOf(seal.element);
      copy.style.cssText = "";
      copy.classList.remove(
        "absolute",
        "top-full",
        "left-1/2",
        "-translate-x-1/2",
        "-translate-y-1/2",
      );
      const node = partOf(
        copy,
        seal === page.seal ? page.ended : card.ended,
        code,
      );
      node.style.setProperty("--seal", px(seal.size));
      add(node, (v) => {
        const size = lerp(small.size, large.size, v.seal);
        return {
          transform: move(
            lerp(small.x, large.x, v.p) - size / 2,
            bottom(v) - size / 2,
            size / seal.size,
          ),
          ...(shows ? { opacity: shows(v.p) } : {}),
        };
      });
    }

    // The rest of the page rides with the head or the curved edge.
    const head = (v: Values<Key>) =>
      (card.title.top - page.title.top) * (1 - v.p) + v.head;
    const foot = (v: Values<Key>) =>
      (card.bottom - page.bottom) * (1 - v.p) + v.foot;
    const ride = (
      node: Element | null,
      y: (v: Values<Key>) => number,
      from: number,
      to: number,
      fresh: boolean,
    ) => {
      if (node)
        parts.push([
          node,
          (v) => ({
            transform: `translateY(${px(y(v))})`,
            opacity: ramp(v.p, from, to) * (fresh ? v.fresh : 1),
          }),
        ]);
    };
    const part = (name: string) => this.article.querySelector(name);
    ride(part('[data-fly="topic"]'), head, 0.7, 1, false);
    ride(part('[data-fly="chips"]'), head, 0.5, 0.85, false);
    ride(part('[data-hb-part="note"]'), head, 0.55, 0.9, true);
    ride(part('[data-hb-part="stats"]'), foot, 0.7, 1, false);
    for (const child of this.article.children)
      if (
        !child.matches('[data-hb-part="hero"], .sr-only') &&
        child.getBoundingClientRect().width > 0
      )
        ride(child, foot, 0.6, 0.95, true);

    this.root.replaceChildren(...nodes);
    this.motion.recast(parts);
  }

  private listen() {
    this.listening.abort();
    this.listening = new AbortController();
    const { signal } = this.listening;
    const rush = () => this.motion.finish();
    window.addEventListener("resize", rush, { signal });
    if (this.to === "page") {
      // Whoever goes on already gets the page as it will be.
      const began = performance.now();
      const press = () => {
        if (performance.now() - began > 200) rush();
      };
      const options = { signal, passive: true };
      this.scroller?.addEventListener("wheel", rush, options);
      this.scroller?.addEventListener("touchmove", rush, options);
      this.scroller?.addEventListener("pointerdown", press, options);
      this.scroller?.addEventListener("keydown", press, options);
      return;
    }
    // Back in the list, which may be scrolled on: the red goes with it.
    const list = this.cardElement?.closest(".view-scroll");
    const from = list?.scrollTop ?? 0;
    list?.addEventListener(
      "scroll",
      () => {
        this.root.style.transform = `translateY(${from - list.scrollTop}px)`;
      },
      { signal, passive: true },
    );
  }

  play() {
    this.article.dataset.flown = "";
    if (this.scroller) this.scroller.style.zIndex = "2";
    this.listen();
    const { motion } = this;
    void (
      this.to === "page"
        ? motion.go({
            p: [1, { period: 0.46, damping: 0.84 }],
            seal: [1, { period: 0.52, damping: 0.6, still: 5.5 }],
          })
        : motion.go({
            p: [0, { period: 0.42, damping: 0.86 }],
            seal: [0, { period: 0.42, damping: 0.8 }],
          })
    ).then((landed) => {
      if (landed) this.landed();
    });
  }

  private landed() {
    // Its data still to come: it rests on the page's place until then.
    if (this.to === "card" || this.real) this.end();
  }

  /** The page is there: its stand-in, or itself (again). */
  arrive(article: HTMLElement, real: boolean) {
    const page = lookOf(article, this.host.getBoundingClientRect());
    if (!page) {
      this.end();
      return;
    }
    const values = this.motion.read();
    const before = this.page;
    const turned = this.to === "card";
    this.root.style.transform = "";
    if (article !== this.article) this.release();
    this.article = article;
    this.scroller = article.parentElement;
    const fresh = real && !this.real;
    this.real = real;
    this.page = page;
    this.to = "page";
    this.cast();
    // What the card could not say (the 说明) moved the rest: from where
    // each is now, on to its new place.
    const settle = { period: 0.4, damping: 0.95 };
    void this.motion
      .go({
        head: [
          0,
          {
            ...settle,
            from: values.head + values.p * (before.title.top - page.title.top),
          },
        ],
        foot: [
          0,
          {
            ...settle,
            from: values.foot + values.p * (before.bottom - page.bottom),
          },
        ],
        ...(fresh
          ? { fresh: [1, { duration: 0.24, from: 0 }] }
          : real
            ? { fresh: [1, { duration: 0.001 }] }
            : {}),
        ...(turned
          ? {
              p: [1, { period: 0.46, damping: 0.84 }],
              seal: [1, { period: 0.52, damping: 0.6, still: 5.5 }],
            }
          : {}),
      })
      .then((landed) => {
        if (landed) this.landed();
      });
    article.dataset.flown = "";
    if (this.scroller) this.scroller.style.zIndex = "2";
    this.listen();
  }

  /** Back in the list: into this card. */
  back(element: HTMLElement, card: Look) {
    const values = this.motion.read();
    const before = this.card;
    this.card = card;
    this.take(element);
    this.to = "card";
    this.cast();
    this.motion.go({
      head: [
        0,
        {
          period: 0.4,
          damping: 0.95,
          from:
            values.head + (1 - values.p) * (before.title.top - card.title.top),
        },
      ],
    });
    this.play();
  }

  /** The card the red is out of (null: back in it). */
  private take(element: HTMLElement | null) {
    const cover = (card: HTMLElement | null) =>
      card?.querySelector<HTMLElement>(".hb-card-cover")?.style;
    cover(this.cardElement)?.removeProperty("visibility");
    cover(element)?.setProperty("visibility", "hidden");
    this.cardElement = element;
  }

  private release() {
    delete this.article.dataset.flown;
    this.scroller?.style.removeProperty("z-index");
  }

  end() {
    if (flight === this) flight = null;
    this.listening.abort();
    this.take(null);
    // A page on its way out keeps its red off: it fades without it.
    if (this.to === "page") this.release();
    this.motion.clear();
    this.root.remove();
  }

  /** Its page is not there: what is said instead stays. */
  drop() {
    this.release();
    this.fade();
  }

  /** Gone elsewhere: out with the page it was on. */
  fade() {
    if (flight === this) flight = null;
    this.listening.abort();
    this.take(null);
    this.root
      .animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 140,
        fill: "forwards",
      })
      .finished.finally(() => {
        this.motion.clear();
        this.root.remove();
      });
  }
}

let flight: Flight | null = null;
/** The card last opened, while its page is the one shown. */
let lifted: {
  record: SquareRecord;
  element: HTMLElement;
  look: Look | null;
} | null = null;

/** Enough of its red on the screen, below the 顶栏, to go from or to. */
function onScreen(look: Look, host: HTMLElement) {
  return look.bottom > 72 && look.top < host.clientHeight - 24;
}

/** A card is pressed: its page is to grow out of it. */
export function liftCard(element: HTMLElement | null, record: SquareRecord) {
  const { id } = record.activity;
  if (flight && flight.id !== id) flight.end();
  lifted = null;
  const host = stage();
  if (!host || !element || reduced()) return;
  const look = lookOf(element, host.getBoundingClientRect());
  if (look && onScreen(look, host)) lifted = { record, element, look };
}

/** The card this 红包 page was opened from: its first frame. */
export function liftedCard(id: string) {
  return lifted?.record.activity.id === id ? lifted.record : null;
}

/** This page is being grown into, or about to be: no entrance of its own. */
export function isFlownTo(id: string) {
  return liftedCard(id) !== null || flight?.id === id;
}

/**
 * A 红包 page (or its stand-in) is in the document, not yet drawn: called
 * from its layout effect. Placed once everything on it has settled, which
 * is before the frame is.
 */
export function pageArrived(id: string, article: HTMLElement) {
  const real = !article.hasAttribute("data-stand-in");
  const mine = () =>
    flight?.id === id || (lifted?.look && lifted.record.activity.id === id);
  if (!mine()) return;
  article.dataset.flown = "";
  queueMicrotask(() => {
    const host = stage();
    if (!article.isConnected) return;
    if (host && flight?.id === id) {
      flight.arrive(article, real);
      if (lifted) lifted.look = null;
      return;
    }
    const card = lifted?.look;
    const element = lifted?.element ?? null;
    const page =
      host && card ? lookOf(article, host.getBoundingClientRect()) : null;
    if (lifted) lifted.look = null;
    if (!host || !card || !page) {
      delete article.dataset.flown;
      return;
    }
    flight = new Flight(
      id,
      host,
      { card, page },
      article,
      real,
      "card",
      element,
    );
    flight.play();
  });
}

/** Nothing to land on after all (未找到红包, 读取失败). */
export function dropFlight(id: string) {
  if (flight?.id === id) flight.drop();
  if (lifted?.record.activity.id === id) lifted = null;
}

/**
 * The stage shows another page (view-stage.tsx, its layout effect: the new
 * one is there, scrolled to where it was left; the old one still is too).
 */
export function stageMoved(
  from: string | null,
  to: { activity: string | null; square: boolean },
) {
  if (to.activity) {
    if (lifted && lifted.record.activity.id !== to.activity) lifted = null;
    if (flight && flight.id !== to.activity) flight.fade();
    // Forward before its page was gone: the same page again.
    else if (flight) {
      const again = pageOf(to.activity);
      if (again) pageArrived(to.activity, again);
    }
    return;
  }
  lifted = null;
  const back = from && to.square ? from : null;
  if (!back || reduced()) {
    flight?.fade();
    return;
  }
  queueMicrotask(() => {
    const host = stage();
    const article = pageOf(back);
    const element = host?.querySelector<HTMLElement>(
      `[data-fly-card="${CSS.escape(back)}"]`,
    );
    if (article) standing(element?.closest(".view-scroll"));
    const origin = host?.getBoundingClientRect();
    const card = element && origin ? lookOf(element, origin) : null;
    const page = article && origin ? lookOf(article, origin) : null;
    if (
      !host ||
      !article ||
      !element ||
      !card ||
      !page ||
      page.bottom < 72 ||
      !onScreen(card, host)
    ) {
      flight?.fade();
      return;
    }
    // The list is still coming up into place (ViewFrame): where it will be.
    const frame = element.closest(".view-scroll");
    const rise = frame
      ? new DOMMatrix(getComputedStyle(frame).transform).m42
      : 0;
    raise(card, -rise);
    if (flight?.id !== back) {
      flight?.end();
      flight = new Flight(
        back,
        host,
        { card, page },
        article,
        true,
        "page",
        element,
      );
    }
    flight.back(element, card);
  });
}

function raise(look: Look, by: number) {
  look.top += by;
  look.bottom += by;
  look.avatar.top += by;
  look.name.top += by;
  look.title.top += by;
}

function pageOf(id: string) {
  const pages = document.querySelectorAll<HTMLElement>(
    `#view [data-fly-page="${CSS.escape(id)}"]`,
  );
  return pages[pages.length - 1] ?? null;
}
