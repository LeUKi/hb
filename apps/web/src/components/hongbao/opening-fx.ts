/**
 * What flies in the opening (docs/redesign/05 §11), on one canvas over the
 * page: gold drawn to the seal while a claim is confirmed, the seal bursting
 * into gold that gathers into the amount, and for 手气王 the 五彩礼花.
 *
 * Plain canvas, no React and no requests, so the 社区小程序 runs it as it
 * is. Nothing is drawn at rest: the loop ends with the last piece, and says
 * so (onRest). On a device that cannot keep up, it draws fewer pieces.
 */

/** Seconds after the burst (D, when the seal is pressed in). */
export const openingTimes = {
  /** The seal gives way: rings, light, gold. */
  burst: 0.07,
  /** The cover starts to fold, and for how long. */
  fold: 0.1,
  foldFor: 0.5,
  /** What is around the amount fades in. */
  result: 0.52,
  /** The amount's characters, first to last. */
  digits: 0.6,
  digitsFor: 0.18,
  /** 称号. */
  titles: 0.95,
  /** 手气王: rays and 礼花 from here, its stamp lands this much later. */
  crown: 0.6,
  stamp: 0.45,
} as const;

/** px past the page's end: a draw's win makes the page this much taller. */
const ROOM = 120;

/** Seconds gold is drawn to the seal, however long the claim takes. */
const GATHER_FOR = 4;

const golds = ["#f3c65f", "#e4ab3c", "#cf8f2f", "#ffe3a0"];
/** Festive, and each still visible on the red cover. */
const festive = [
  "#f7c948", // gold
  "#ff6b81", // pink
  "#4cc9f0", // sky
  "#52d68a", // mint
  "#b388ff", // violet
  "#ff9f43", // orange
  "#fff3e2", // cream
];

const { PI, abs, cos, exp, hypot, max, min, random, sin } = Math;
const clamp = (value: number) => min(1, max(0, value));
const between = (from: number, to: number) => from + random() * (to - from);
const mix = (from: number, to: number, at: number) => from + (to - from) * at;

/** Where the seal sits, in the canvas's own pixels. */
export type Spot = { x: number; y: number; r: number };

/** A speck on its way to its place in the amount. */
type Home = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Its place, from the amount's top left corner. */
  tx: number;
  ty: number;
  go: number;
  /** When its character is there and it can go. */
  until: number;
  size: number;
  color: string;
};
/** A piece thrown up that falls again. */
type Loose = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  size: number;
  color: string;
  born: number;
  life: number;
  phase: number;
  turn: number;
  shape: "speck" | "strip" | "dot";
};
type Mote = { x: number; y: number; vx: number; vy: number; born: number };
type Ring = Spot & { to: number; width: number; born: number; life: number };

/** Specks for the amount, one per few pixels of its characters. */
function glyphPoints(amount: HTMLElement) {
  const box = amount.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(box.width) + 4;
  canvas.height = Math.ceil(box.height) + 4;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || box.width < 1) return [];
  const style = getComputedStyle(amount);
  const size = Number.parseFloat(style.fontSize);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const metrics = context.measureText("0");
  const ascent = metrics.fontBoundingBoxAscent || size * 0.9;
  const descent = metrics.fontBoundingBoxDescent || size * 0.2;
  const line = (box.height - (ascent + descent)) / 2 + ascent;
  const glyphs = [...amount.querySelectorAll<HTMLElement>("[data-glyph]")];
  // offsetLeft, not a rect: the characters are scaled down until they show.
  const starts = glyphs.map((glyph) => {
    const x = glyph.offsetLeft - amount.offsetLeft;
    context.fillText(glyph.textContent ?? "", x, line);
    return x;
  });
  const { data, width, height } = context.getImageData(
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const points: { x: number; y: number; glyph: number }[] = [];
  const step = size > 52 ? 3 : 2.5;
  for (let y = 0; y < height; y += step)
    for (let x = 0; x < width; x += step) {
      const at = ((y | 0) * width + (x | 0)) * 4 + 3;
      if ((data[at] ?? 0) < 110) continue;
      let glyph = 0;
      while (glyph + 1 < starts.length && (starts[glyph + 1] ?? 0) <= x)
        glyph += 1;
      points.push({ x, y, glyph });
    }
  return points;
}

/** A soft warm light, drawn once and stretched. */
function lightSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (context) {
    const light = context.createRadialGradient(64, 64, 0, 64, 64, 64);
    light.addColorStop(0, "rgb(255 246 214 / 1)");
    light.addColorStop(0.25, "rgb(255 222 150 / 0.62)");
    light.addColorStop(0.6, "rgb(255 196 110 / 0.2)");
    light.addColorStop(1, "rgb(255 190 100 / 0)");
    context.fillStyle = light;
    context.fillRect(0, 0, 128, 128);
  }
  return canvas;
}

export function createOpeningFx(
  canvas: HTMLCanvasElement,
  {
    seal,
    onRest,
  }: {
    seal: () => Spot;
    /** Nothing more to draw; `late`, cut short: nothing of it plays again. */
    onRest: (late: boolean) => void;
  },
) {
  const context = canvas.getContext("2d");
  // Specks a pixel or two wide: more than 1.5 is not seen, only paid for.
  const scale = min(1.5, window.devicePixelRatio || 1);
  let width = 0;
  let height = 0;
  /** The page's size, taken whenever it starts from still, and kept. */
  const measure = () => {
    canvas.style.width = "";
    canvas.style.maxHeight = "";
    width = canvas.clientWidth;
    // The 社区小程序's window is as tall as its page, which grows and folds
    // meanwhile: drawn as far below the seal as above it, and some way past
    // the page's end, from the start. What the page does not reach is cut
    // off (opening.tsx's object-fit), so it is never stretched. Nor by a
    // window made narrower.
    height = max(canvas.clientHeight + ROOM, Math.ceil(seal().y * 2));
    canvas.style.width = `${width}px`;
    canvas.style.maxHeight = `${height}px`;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  };

  let now = 0;
  let last = 0;
  let frame = 0;
  let pace = 16;
  let frames = 0;
  let thinned = false;
  let gathering = false;
  let gatheredAt = 0;
  let owed = 0;
  let due: { at: number; run: () => void }[] = [];
  let homes: Home[] = [];
  let loose: Loose[] = [];
  let motes: Mote[] = [];
  let rings: Ring[] = [];
  let glow: (Spot & { born: number; power: number }) | null = null;
  let light: HTMLCanvasElement | null = null;
  let amount: HTMLElement | null = null;

  const plan = (after: number, run: () => void) => {
    due.push({ at: now + after, run });
    start();
  };
  const ring = (spot: Spot, to: number, lineWidth: number, life: number) =>
    rings.push({ ...spot, to, width: lineWidth, born: now, life });

  const move = (step: number) => {
    for (const bit of homes) {
      if (now < bit.go) {
        const drag = exp(-3.6 * step);
        bit.vx *= drag;
        bit.vy = bit.vy * drag + 500 * step;
      } else {
        // Drawn in harder and harder, and held as it lands.
        const k = clamp((now - bit.go) / 0.3);
        const pull = mix(120, 900, k * k);
        const hold = mix(9, 46, k);
        bit.vx += ((bit.tx + home.x - bit.x) * pull - bit.vx * hold) * step;
        bit.vy += ((bit.ty + home.y - bit.y) * pull - bit.vy * hold) * step;
      }
      bit.x += bit.vx * step;
      bit.y += bit.vy * step;
    }
    for (const bit of loose) {
      if (now < bit.born) continue;
      const drag = exp(-bit.drag * step);
      bit.vx *= drag;
      bit.vy = bit.vy * drag + bit.gravity * step;
      bit.x += bit.vx * step;
      bit.y += bit.vy * step;
    }
  };

  const drawMotes = (step: number) => {
    if (!context || (!motes.length && !gathering)) return;
    const spot = seal();
    if (gathering) {
      // More and more, then steady; none for a long wait in line.
      const age = now - gatheredAt;
      if (age < GATHER_FOR) owed += step * mix(30, 100, clamp(age / 0.8));
      for (; owed > 1; owed -= 1) {
        const angle = between(-PI, PI);
        const away = between(90, 190);
        motes.push({
          x: spot.x + cos(angle) * away,
          y: spot.y + sin(angle) * away,
          vx: cos(angle + 1.6) * 120,
          vy: sin(angle + 1.6) * 120,
          born: now,
        });
      }
    }
    context.fillStyle = "#f0c264";
    motes = motes.filter((mote) => {
      const dx = spot.x - mote.x;
      const dy = spot.y - mote.y;
      const away = hypot(dx, dy) || 1;
      mote.vx += ((dx / away) * 1500 - mote.vx * 3) * step;
      mote.vy += ((dy / away) * 1500 - mote.vy * 3) * step;
      mote.x += mote.vx * step;
      mote.y += mote.vy * step;
      context.globalAlpha = clamp((now - mote.born) / 0.15) * 0.9;
      context.fillRect(mote.x - 1.3, mote.y - 1.3, 2.6, 2.6);
      return away > spot.r * 0.8 && now - mote.born < 1.5;
    });
  };

  const drawLight = () => {
    if (!context) return;
    if (glow && light) {
      const left = exp(-(now - glow.born) * 6.5);
      if (left < 0.02) glow = null;
      else {
        const r = glow.r * mix(6.5, 2, left);
        context.globalAlpha = left * glow.power;
        context.drawImage(light, glow.x - r, glow.y - r, r * 2, r * 2);
      }
    }
    context.strokeStyle = "#f3cf85";
    rings = rings.filter((one) => {
      const k = (now - one.born) / one.life;
      if (k > 1) return false;
      context.globalAlpha = 0.9 * (1 - k) ** 1.4;
      context.lineWidth = max(0.4, one.width * (1 - k));
      context.beginPath();
      context.arc(one.x, one.y, mix(one.r, one.to, 1 - (1 - k) ** 3), 0, 7);
      context.stroke();
      return true;
    });
  };

  const drawBits = () => {
    if (!context) return;
    let color = "";
    const paint = (next: string) => {
      if (next !== color) context.fillStyle = color = next;
    };
    homes = homes.filter((bit) => {
      const alpha = 1 - (now - bit.until - 0.05) / 0.2;
      if (alpha <= 0) return false;
      context.globalAlpha = min(1, alpha);
      paint(bit.color);
      const half = bit.size / 2;
      context.fillRect(bit.x - half, bit.y - half, bit.size, bit.size);
      return true;
    });
    loose = loose.filter((bit) => {
      const age = now - bit.born;
      if (age < 0) return true;
      if (age > bit.life || bit.y > height + 20) return false;
      context.globalAlpha = clamp((1 - age / bit.life) * 3);
      paint(bit.color);
      // Tumbling, drawn flat: it narrows and widens, never in 3D.
      const across =
        bit.size * mix(0.2, 1, abs(cos(bit.phase + age * bit.turn)));
      if (bit.shape === "strip") {
        const angle = bit.phase + age * 3;
        const c = cos(angle) * scale;
        const s = sin(angle) * scale;
        context.setTransform(c, s, -s, c, bit.x * scale, bit.y * scale);
        context.fillRect(-across / 2, -bit.size, across, bit.size * 1.9);
        context.setTransform(scale, 0, 0, scale, 0, 0);
      } else if (bit.shape === "dot") {
        context.beginPath();
        context.arc(bit.x, bit.y, bit.size * 0.42, 0, 7);
        context.fill();
      } else
        context.fillRect(
          bit.x - across / 2,
          bit.y - bit.size / 2,
          across,
          bit.size,
        );
      return true;
    });
    context.globalAlpha = 1;
  };

  /** The amount's corner on the canvas: it rides up as the cover folds. */
  const home = { x: 0, y: 0 };
  const follow = () => {
    if (!amount || !homes.length) return;
    const at = amount.getBoundingClientRect();
    const own = canvas.getBoundingClientRect();
    home.x = at.left - own.left;
    home.y = at.top - own.top;
  };

  const tick = (time: number) => {
    frame = 0;
    let real = max(1, time - last) / 1000;
    last = time;
    // Away in another tab: it is over, nothing plays late. A claim still
    // being confirmed goes on from here. A first frame may be slow, but not
    // this slow: it was answered in the other tab.
    if (real > 0.5 && (frames > 1 || real > 2)) {
      if (!gathering) {
        context?.clearRect(0, 0, width, height);
        onRest(true);
        return;
      }
      motes = [];
      real = 1 / 60;
    }
    frames += 1;
    if (frames > 2) pace += (real * 1000 - pace) * 0.2;
    if (!thinned && frames > 8 && pace > 26) {
      thinned = true;
      loose = loose.filter((_, index) => index % 2 === 0);
    }
    const steps = Math.ceil(real / (1 / 120));
    follow();
    for (let index = 0; index < steps; index += 1) {
      now += real / steps;
      const ready = due.filter((one) => one.at <= now);
      if (ready.length) {
        due = due.filter((one) => one.at > now);
        for (const one of ready) one.run();
        follow();
      }
      move(real / steps);
    }
    if (context) {
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
    }
    drawLight();
    drawMotes(real);
    drawBits();
    if (
      due.length ||
      homes.length ||
      loose.length ||
      motes.length ||
      rings.length ||
      glow ||
      (gathering && now - gatheredAt < GATHER_FOR)
    )
      frame = requestAnimationFrame(tick);
    // A long wait: still, until gather() or burst() says how it ended. What
    // was drawn last goes too.
    else if (gathering) context?.clearRect(0, 0, width, height);
    else onRest(false);
  };
  function start() {
    if (frame) return;
    measure();
    last = performance.now();
    frames = 0;
    frame = requestAnimationFrame(tick);
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }

  return {
    /** A claim on its way: gold is drawn to the seal, until told not to. */
    gather(on: boolean) {
      if (on === gathering) return;
      gathering = on;
      gatheredAt = now;
      owed = 0;
      if (on) start();
      else if (!frame) onRest(false);
    },

    /**
     * The seal bursts `after` seconds from now; `into` is the amount its
     * gold makes (none for a sign-up), its characters marked data-glyph.
     */
    burst(after: number, into: HTMLElement | null) {
      gathering = false;
      amount = into;
      // Measured now, before anything moves: not in the burst's own frame.
      const points = into ? glyphPoints(into) : [];
      const glyphs = into?.querySelectorAll("[data-glyph]").length ?? 0;
      const across = into?.offsetWidth || 1;
      light ??= lightSprite();
      const { burst, digits, digitsFor } = openingTimes;
      const many = canvas.clientWidth < 640 ? 560 : 820;
      const every = max(1, points.length / many);
      const shows = (glyph: number) =>
        now + after + digits + digitsFor * (glyph / max(1, glyphs - 1));
      const until = Array.from({ length: glyphs }, (_, glyph) => shows(glyph));
      plan(after + burst, () => {
        const spot = seal();
        glow = { ...spot, born: now, power: into ? 1 : 0.7 };
        ring({ ...spot, r: spot.r * 0.8 }, spot.r * 4.2, into ? 7 : 4, 0.5);
        if (into) ring({ ...spot, r: spot.r * 0.6 }, spot.r * 6, 2.5, 0.62);
        for (let at = 0; at < points.length; at += every) {
          const point = points[at | 0];
          if (!point) continue;
          const angle = between(0, PI * 2);
          const speed = between(160, 1150) * between(0.55, 1);
          const from = spot.r * 0.7 * random();
          homes.push({
            x: spot.x + cos(angle) * from,
            y: spot.y + sin(angle) * from,
            vx: cos(angle) * speed,
            vy: sin(angle) * speed - 260,
            tx: point.x,
            ty: point.y,
            go: now + 0.14 + 0.18 * (point.x / across) + random() * 0.08,
            until: until[point.glyph] ?? now,
            size: between(2.4, 3.6),
            color: golds[(random() * golds.length) | 0] ?? "#f3c65f",
          });
        }
        // By colour: one change of fill for each, not one per speck.
        homes.sort((a, b) => (a.color < b.color ? -1 : 1));
        for (let index = 0; index < (into ? 60 : 36); index += 1) {
          const angle = between(-PI, 0) + between(-0.3, 0.3);
          const speed = between(180, into ? 900 : 640);
          loose.push({
            x: spot.x,
            y: spot.y,
            vx: cos(angle) * speed,
            vy: sin(angle) * speed - 80,
            gravity: 1500,
            drag: 2.2,
            size: between(3, 7),
            color: golds[index % golds.length] ?? "#f3c65f",
            born: now,
            life: between(0.7, 1.25),
            phase: random() * 6,
            turn: between(9, 18),
            shape: "speck",
          });
        }
      });
    },

    /** 手气王: 五彩礼花 from both lower corners, a ring as its stamp lands. */
    crown(after: number, stamp: () => HTMLElement | null) {
      plan(after + 0.07, () => {
        // Fewer where frames already came late.
        const count = thinned ? 28 : width < 640 ? 60 : 96;
        // What shows of it by now: a folded page is shorter than it was.
        const floor = canvas.clientHeight || height;
        const reach = min(1.2, max(0.62, floor / 760));
        for (let index = 0; index < count; index += 1) {
          const left = index % 2 === 0;
          const angle = left
            ? between(-PI * 0.47, -PI * 0.3)
            : between(-PI * 0.7, -PI * 0.53);
          const speed = between(900, 2100) * reach;
          loose.push({
            x: left ? -8 : width + 8,
            y: floor * 0.96,
            vx: cos(angle) * speed,
            vy: sin(angle) * speed,
            gravity: 1150,
            drag: 1.9,
            size: between(7, 11),
            color: festive[index % festive.length] ?? "#f7c948",
            // A few a frame, not all at once.
            born: now + random() * 0.12,
            life: between(1.2, 1.9),
            phase: random() * 6,
            turn: between(7, 14),
            shape: (["strip", "speck", "dot"] as const)[index % 3] ?? "strip",
          });
        }
      });
      plan(after + openingTimes.stamp + 0.13, () => {
        const at = stamp()?.getBoundingClientRect();
        if (!at) return;
        const own = canvas.getBoundingClientRect();
        ring(
          {
            x: at.left - own.left + at.width / 2,
            y: at.top - own.top + at.height / 2,
            r: 12,
          },
          70,
          4,
          0.42,
        );
      });
    },

    dispose: stop,
  };
}

export type OpeningFx = ReturnType<typeof createOpeningFx>;
