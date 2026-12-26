/**
 * What 点开 (card-flight.ts) and 发出 (send-off.ts) are made of: copies of
 * what a page shows, measured and put in a layer over the pages.
 */

export type Origin = { left: number; top: number };

/** One character: its line, and where on it. */
export type Letter = { text: string; left: number; line: number };

/** Words on one place: each character's line and where it begins. */
export type Words = {
  element: HTMLElement;
  text: string;
  letters: Letter[];
  left: number;
  top: number;
  size: number;
  line: number;
  /** Not all of it shows (…). */
  cut: boolean;
};

const smallestText = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function wordsOf(element: HTMLElement, origin: Origin): Words {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  const line = Number.parseFloat(style.lineHeight);
  const letters: Words["letters"] = [];
  const range = document.createRange();
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode())
    for (const { segment, index } of smallestText.segment(
      node.textContent ?? "",
    )) {
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const at = range.getBoundingClientRect();
      letters.push({
        text: segment,
        left: at.left - origin.left,
        line: Math.floor((at.top + at.height / 2 - box.top) / line),
      });
    }
  return {
    element,
    text: element.textContent ?? "",
    letters,
    left: box.left - origin.left,
    top: box.top - origin.top,
    size: Number.parseFloat(style.fontSize),
    line,
    cut:
      element.scrollHeight > element.clientHeight + line / 2 ||
      element.scrollWidth > element.clientWidth + 1,
  };
}

export const px = (value: number) => `${value.toFixed(2)}px`;
export const move = (x: number, y: number, scale = 1, scaleY = scale) =>
  `translate(${px(x)},${px(y)}) scale(${scale.toFixed(5)},${scaleY.toFixed(5)})`;

export function box(className: string, style?: Partial<CSSStyleDeclaration>) {
  const node = document.createElement("span");
  node.className = className;
  if (style) Object.assign(node.style, style);
  return node;
}

/** A picture copied is there at once, not decoded again a frame later. */
export function copyOf(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll("[id]")])
    node.removeAttribute("id");
  for (const picture of copy.querySelectorAll("img")) {
    picture.loading = "eager";
    picture.decoding = "sync";
  }
  return copy;
}

/** Words of its own, drawn as `like` draws them, wherever it is put. */
export function lettersOf(text: string, like: Words) {
  const style = getComputedStyle(like.element);
  const node = box("hb-flight-words", {
    font: style.font,
    lineHeight: px(like.line),
    letterSpacing: style.letterSpacing,
    color: style.color,
  });
  node.textContent = text;
  return node;
}

export const reduced = () =>
  document.querySelector("[data-motion=reduce]") !== null ||
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const stage = () => document.getElementById("view");

/**
 * Its parts do not come up in turn (.arrive, .arrive-rows): where one thing
 * travels into its place, the rest is there or rides along with it.
 */
export function standing(root: Element | null | undefined) {
  for (const animation of root?.getAnimations({ subtree: true }) ?? [])
    if (
      animation instanceof CSSAnimation &&
      animation.animationName === "arrive-up"
    )
      animation.finish();
}
