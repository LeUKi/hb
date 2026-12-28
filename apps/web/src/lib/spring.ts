/**
 * Springs for things that travel and may be sent elsewhere on the way: the
 * card that grows into its 红包 page (card-flight.ts), a 红包 being sent
 * (send-off.ts). Each value's place and speed at any time are known (a
 * formula, not steps), so a change of mind goes on from both. Every part is
 * played by the browser from keyframes worked out beforehand: transform and
 * opacity only, on the compositor, whatever the page is doing meanwhile.
 */

export const lerp = (from: number, to: number, p: number) =>
  from + (to - from) * p;
export const clamp = (value: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, value));
/** 0 until `from`, 1 after `to`, straight between. */
export const ramp = (p: number, from: number, to: number) =>
  clamp((p - from) / (to - from));

type Way = {
  /** Seconds before it starts. */
  delay?: number;
  /** Starts here instead of where it is. */
  from?: number;
  /** Speed to start with, on top of what it has. */
  push?: number;
} & (
  | {
      /** A spring: seconds a swing takes, how much of it is held back. */
      period: number;
      damping: number;
      /** How still counts as arrived (larger: later). */
      still?: number;
    }
  | { duration: number; ease?: (t: number) => number }
);

type Track = { at: number; speed: number; to: number; way: Way };

function trackAt({ at, speed, to, way }: Track, seconds: number) {
  const t = seconds - (way.delay ?? 0);
  if (t <= 0) return [at, 0] as const;
  if ("duration" in way) {
    const k = clamp(t / way.duration);
    return [lerp(at, to, way.ease ? way.ease(k) : k), 0] as const;
  }
  const w = (2 * Math.PI) / way.period;
  const z = way.damping;
  const y = at - to;
  if (z >= 1) {
    const b = speed + w * y;
    const e = Math.exp(-w * t);
    return [to + e * (y + b * t), e * (b - w * (y + b * t))] as const;
  }
  const q = w * Math.sqrt(1 - z * z);
  const e = Math.exp(-z * w * t);
  const b = (speed + z * w * y) / q;
  const c = Math.cos(q * t);
  const s = Math.sin(q * t);
  return [
    to + e * (y * c + b * s),
    e * (-z * w * (y * c + b * s) + q * (b * c - y * s)),
  ] as const;
}

function lasts({ at, speed, to, way }: Track) {
  const delay = way.delay ?? 0;
  if ("duration" in way) return delay + way.duration;
  if (at === to && !speed) return 0;
  const w = (2 * Math.PI) / way.period;
  return delay + (way.still ?? 7.2) / (Math.min(way.damping, 1) * w);
}

export type Values<K extends string> = Record<K, number>;
/** Transform and opacity; a corner only where nothing else would do. */
type Frame = { transform?: string; opacity?: number; borderRadius?: string };
export type Part<K extends string> = readonly [
  node: Element,
  frame: (values: Values<K>) => Frame,
];

const now = () => Number(document.timeline.currentTime ?? performance.now());

export class SpringMotion<K extends string> {
  parts: Part<K>[] = [];
  private tracks: Record<K, Track>;
  private playing: Animation[] = [];
  /** When the tracks began; null: with the next frame drawn. */
  private began: number | null = now();
  /**
   * When the frame they began with was drawn, as near as the page itself
   * can tell: until the browser has said when (`began`), which it does
   * between two tasks. Sent elsewhere before that, right behind the first
   * frame, they would start over from rest on the screen.
   */
  private drawn: number | null = null;
  /** Seconds all of them take together. */
  private length = 0;
  private turn = 0;

  constructor(start: Values<K>) {
    this.tracks = {} as Record<K, Track>;
    for (const key of this.keys(start))
      this.tracks[key] = {
        at: start[key],
        speed: 0,
        to: start[key],
        way: { duration: 0.001 },
      };
  }

  private keys(of: object) {
    return Object.keys(of) as K[];
  }

  private seconds() {
    const since = this.began ?? this.drawn;
    return since === null ? 0 : Math.max(0, (now() - since) / 1000);
  }

  read(): Values<K> {
    const t = this.seconds();
    const values = {} as Values<K>;
    for (const key of this.keys(this.tracks))
      values[key] = trackAt(this.tracks[key], t)[0];
    return values;
  }

  /**
   * Send these values on, from where they are and at the speed they have;
   * the others stay on their way. Resolves true once all is still, false
   * when sent elsewhere first.
   */
  go(targets: Partial<Record<K, readonly [to: number, way: Way]>>) {
    const t = this.seconds();
    const since = this.began ?? this.drawn;
    const moving = since !== null && t < this.length;
    for (const key of this.keys(this.tracks)) {
      const track = this.tracks[key];
      const [at, speed] = trackAt(track, t);
      const next = targets[key];
      if (next) {
        const [to, way] = next;
        const still = way.from !== undefined || Boolean(way.delay);
        this.tracks[key] = {
          at: way.from ?? at,
          speed: (still ? 0 : speed) + (way.push ?? 0),
          to,
          way,
        };
        continue;
      }
      const { way } = track;
      const delay = Math.max(0, (way.delay ?? 0) - t);
      this.tracks[key] = {
        at,
        // A push still to come is kept with it.
        speed: delay > 0 ? track.speed : speed,
        to: track.to,
        way:
          "duration" in way
            ? {
                duration: Math.max(
                  0.001,
                  way.duration - Math.max(0, t - (way.delay ?? 0)),
                ),
                delay,
              }
            : { ...way, delay },
      };
    }
    // On its way already: from this moment exactly. From rest: with the
    // first frame that shows it, however long that one takes to be drawn.
    this.began = moving ? Math.max(now(), since) : null;
    this.drawn = null;
    return this.play();
  }

  /** The parts changed (another page's, now that it is there). */
  recast(parts: Part<K>[]) {
    for (const animation of this.playing) animation.cancel();
    this.playing = [];
    this.parts = parts;
  }

  private play() {
    const before = this.playing;
    this.playing = [];
    this.turn += 1;
    const turn = this.turn;
    const keys = this.keys(this.tracks);
    this.length = Math.max(
      0.034,
      ...keys.map((key) => lasts(this.tracks[key])),
    );
    const steps = Math.ceil(this.length * 60);
    const states: Values<K>[] = [];
    for (let step = 0; step <= steps; step++) {
      const values = {} as Values<K>;
      for (const key of keys)
        values[key] =
          step === steps
            ? this.tracks[key].to
            : trackAt(this.tracks[key], step / 60)[0];
      states.push(values);
    }
    for (const [node, frame] of this.parts) {
      const animation = node.animate(states.map(frame) as Keyframe[], {
        duration: (steps / 60) * 1000,
        easing: "linear",
        fill: "both",
      });
      if (this.began !== null) animation.startTime = this.began;
      this.playing.push(animation);
    }
    // After the new ones are in place, so nothing is drawn without either.
    for (const animation of before) animation.cancel();
    const first = this.playing[0];
    if (!first) return Promise.resolve(true);
    if (this.began === null) {
      const waits = () => turn === this.turn && this.began === null;
      const draws = () => {
        if (waits()) this.drawn = performance.now();
      };
      requestAnimationFrame(() => {
        draws();
        // Once more behind the frame, which may take long.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          draws();
          port1.close();
        };
        port2.postMessage(null);
      });
      void first.ready.then(
        () => {
          if (waits()) this.began = Number(first.startTime ?? now());
        },
        () => {},
      );
    }
    return first.finished.then(
      () => turn === this.turn,
      () => false,
    );
  }

  /** Straight to the end (it stays there until cleared). */
  finish() {
    for (const animation of this.playing) animation.finish();
  }

  /** Let go: every part is as the page has it. */
  clear() {
    this.turn += 1;
    this.recast([]);
  }
}
