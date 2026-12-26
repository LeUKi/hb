// 开包's canvas (docs/redesign/05-hongbao.md §11): when it stops, and that it
// says so each time, or it would stay on the page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpeningFx } from "../../apps/web/src/components/hongbao/opening-fx";

let clock = 0;
let next: ((time: number) => void) | null = null;
/** So many frames, each `ms` after the last; how many were drawn. */
function run(frames: number, ms = 16) {
  let drawn = 0;
  for (let index = 0; index < frames; index += 1) {
    clock += ms;
    const frame = next;
    next = null;
    if (!frame) continue;
    drawn += 1;
    frame(clock);
  }
  return drawn;
}
/** A 2D context that takes anything. */
const context = () =>
  new Proxy({} as Record<string, unknown>, {
    get: (kept, key) =>
      key in kept
        ? kept[key as string]
        : () => ({ addColorStop: () => {}, data: [] }),
    set: (kept, key, value) => {
      kept[key as string] = value;
      return true;
    },
  });
const canvas = (clientHeight = 511) => ({
  clientWidth: 390,
  clientHeight,
  width: 0,
  height: 0,
  style: {} as Record<string, string>,
  getContext: context,
  getBoundingClientRect: () => ({ left: 0, top: 0 }),
});

beforeEach(() => {
  clock = 0;
  next = null;
  vi.stubGlobal("requestAnimationFrame", (frame: typeof next) => {
    next = frame;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    next = null;
  });
  vi.stubGlobal("performance", { now: () => clock });
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("document", { createElement: () => canvas() });
});
afterEach(() => vi.unstubAllGlobals());

function open(on = canvas()) {
  const rests: boolean[] = [];
  const fx = createOpeningFx(on as unknown as HTMLCanvasElement, {
    seal: () => ({ x: 195, y: 417, r: 36 }),
    onRest: (late) => rests.push(late),
  });
  return { fx, rests, on };
}

describe("开包's canvas", () => {
  it("is drawn past the page's end, for what the page grows by", () => {
    const { on } = open();
    expect(on.height).toBe(834 * 1.5);
    expect(on.style.maxHeight).toBe("834px");
    expect(open(canvas(900)).on.height).toBe(900 * 1.5);
  });

  it("draws nothing after four seconds in line, and ends when told", () => {
    const { fx, rests } = open();
    fx.gather(true);
    expect(run(400)).toBeLessThan(360);
    expect(run(100)).toBe(0);
    expect(rests).toEqual([]);
    fx.gather(false);
    expect(rests).toEqual([false]);
  });

  it("bursts after a long wait too", () => {
    const { fx, rests } = open();
    fx.gather(true);
    run(500);
    fx.burst(0.15, null);
    expect(run(20)).toBe(20);
    run(200);
    expect(rests).toEqual([false]);
  });

  it("goes on after another tab while it waits, so a refusal ends it", () => {
    const { fx, rests } = open();
    fx.gather(true);
    run(20);
    run(1, 3_000);
    expect(rests).toEqual([]);
    expect(run(20)).toBe(20);
    fx.gather(false);
    run(200);
    expect(rests).toEqual([false]);
  });

  it("is over, not late, after another tab while it plays", () => {
    const { fx, rests } = open();
    fx.burst(0.15, null);
    run(20);
    run(1, 3_000);
    expect(rests).toEqual([true]);
    expect(run(20)).toBe(0);
  });
});
