/**
 * 落金 (docs/redesign/11-motion.md §4): something of the reader's went
 * through (a transfer, a top-up, a card made), and a little of the 红包's own
 * gold comes off it: one ring and a handful of specks, for under a second.
 * The opening (05 §11) is the large version and stays the 红包's alone.
 *
 * A small canvas over the element, gone with the last speck: nothing is
 * drawn at rest. No React, so a click handler or an effect calls it.
 */
const goldColors = ["#f3c65f", "#e4ab3c", "#cf8f2f", "#ffe3a0"];
const goldRing = "#e9bd62";
/** Room around the element for the specks to fall in. */
const ROOM = 96;
const LIFE = 0.9;

type GoldOptions = {
  pieces?: number;
  /**
   * Other colours than gold, the ring in the first of them: a 打赏卡 is
   * never the 红包's gold, so its specks are its own palette's
   * (docs/tip-design.md §4).
   */
  colors?: string[];
  /** It falls to the end even when the element goes (a page left at once). */
  outlive?: boolean;
};

export function dropGold(
  element: Element | null | undefined,
  { pieces = 26, colors, outlive = false }: GoldOptions = {},
) {
  if (
    !element?.isConnected ||
    document.hidden ||
    document.querySelector('[data-motion="reduce"]') ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  const box = element.getBoundingClientRect();
  if (box.width < 1) return;
  const width = box.width + ROOM * 2;
  const height = box.height + ROOM * 2;
  const scale = Math.min(1.5, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.gold = "";
  Object.assign(canvas.style, {
    position: "fixed",
    left: `${box.left - ROOM}px`,
    top: `${box.top - ROOM}px`,
    width: `${width}px`,
    height: `${height}px`,
    pointerEvents: "none",
    zIndex: "2147483000",
  });
  const context = canvas.getContext("2d");
  if (!context) return;
  document.body.append(canvas);

  const own = colors?.filter(Boolean);
  const specks = own?.length ? own : goldColors;
  const ringColor = own?.[0] ?? goldRing;
  const x = width / 2;
  const y = height / 2;
  // Off the element's edge, so a wide button sheds along its whole width.
  const bits = Array.from({ length: pieces }, (_, index) => {
    const angle = (index / pieces) * Math.PI * 2 + Math.random() * 0.4;
    const speed = 90 + Math.random() * 190;
    return {
      x: x + (Math.cos(angle) * box.width) / 2,
      y: y + (Math.sin(angle) * box.height) / 2,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 110,
      size: 2.5 + Math.random() * 3,
      turn: 8 + Math.random() * 10,
      color: specks[index % specks.length] ?? goldRing,
    };
  });
  const ring = Math.min(box.height / 2 + 2, box.width / 2 + 2, 28);
  const started = performance.now();
  let last = started;
  const draw = (time: number) => {
    const age = Math.max(0, time - started) / 1000;
    // Late frames (or another tab) shorten it rather than play it late.
    const step = Math.min(0.05, Math.max(0, time - last) / 1000);
    last = time;
    if (age > LIFE || (!outlive && !element.isConnected)) {
      canvas.remove();
      return;
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    const spread = Math.min(1, age / 0.5);
    if (spread < 1) {
      const grow = (1 - (1 - spread) ** 3) * 22;
      context.globalAlpha = 0.85 * (1 - spread) ** 1.4;
      context.strokeStyle = ringColor;
      context.lineWidth = Math.max(0.4, 3 * (1 - spread));
      context.beginPath();
      context.roundRect(
        x - box.width / 2 - grow,
        y - box.height / 2 - grow,
        box.width + grow * 2,
        box.height + grow * 2,
        ring + grow,
      );
      context.stroke();
    }
    const drag = Math.exp(-2.6 * step);
    for (const bit of bits) {
      bit.vx *= drag;
      bit.vy = bit.vy * drag + 620 * step;
      bit.x += bit.vx * step;
      bit.y += bit.vy * step;
      context.globalAlpha = Math.min(1, (1 - age / LIFE) * 2.4);
      context.fillStyle = bit.color;
      const across =
        bit.size * (0.25 + 0.75 * Math.abs(Math.cos(age * bit.turn)));
      context.fillRect(
        bit.x - across / 2,
        bit.y - bit.size / 2,
        across,
        bit.size,
      );
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

/**
 * dropGold for something the server has just confirmed: after `delay`, and
 * only once the page is looked at (the payer was in Credit 站's tab when it
 * went through). Returns what calls it off, for an effect to clean up with.
 */
export function goldWhenSeen(
  element: () => Element | null | undefined,
  {
    delay = 0,
    onDrop,
    ...options
  }: GoldOptions & { delay?: number; onDrop?: () => void } = {},
) {
  let timer: number | undefined;
  const wait = () => {
    if (document.hidden) return;
    document.removeEventListener("visibilitychange", wait);
    timer = window.setTimeout(() => {
      onDrop?.();
      dropGold(element(), options);
    }, delay);
  };
  document.addEventListener("visibilitychange", wait);
  wait();
  return () => {
    document.removeEventListener("visibilitychange", wait);
    window.clearTimeout(timer);
  };
}
