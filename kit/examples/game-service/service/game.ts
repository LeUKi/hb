// 翻牌配对的一局：牌面只在服务上，网页每翻一张问一次服务。
// 一次翻两张，一样的就配上、一直翻开；不一样的两张都告诉网页，网页让人看一眼再盖回去，算翻错一次。
// 全配上就赢这一局；翻错超过上限就输这一局。没有计时：不用管网络慢的人吃亏（见 AGENTS.md 的“做游戏的经验”）。

export const LEVELS = {
  easy: { name: "简单", pairs: 6, cols: 4, misses: 8 },
  normal: { name: "普通", pairs: 8, cols: 4, misses: 10 },
  hard: { name: "困难", pairs: 10, cols: 5, misses: 10 },
} as const;
export type Level = keyof typeof LEVELS;

const FACES = ["🍎", "🍋", "🍇", "🍑", "🍒", "🥝", "🍍", "🥥", "🍉", "🍓"];

/** 一局的牌；存在数据库里，断线、重启后接着玩 */
export interface Deal {
  cards: string[];
  /** 已经配上的位置 */
  matched: number[];
  /** 翻开了一张、等第二张时是它的位置 */
  up: number | null;
  misses: number;
  /** 这一局完了：赢了拿多少（游戏里分完了可能是 0），输了 */
  result: { won: true; amount: number } | { won: false } | null;
}

/** 0 到 n-1 的随机整数（服务上的真随机，网页猜不到） */
const randomInt = (n: number) =>
  crypto.getRandomValues(new Uint32Array(1))[0] % n;

export function deal(level: Level, random = randomInt): Deal {
  const { pairs } = LEVELS[level];
  const cards = [...FACES.slice(0, pairs), ...FACES.slice(0, pairs)];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return { cards, matched: [], up: null, misses: 0, result: null };
}

export type Flip =
  | { bad: true }
  /** 第一张 */
  | { i: number; face: string }
  /** 第二张：和 other 配没配上；这一局完没完 */
  | {
      i: number;
      face: string;
      other: number;
      otherFace: string;
      match: boolean;
      done: "won" | "lost" | null;
    };

/** 翻第 i 张（改 d）。翻已经配上的、正翻着的、范围外的，或者这一局已经完了，都是 bad */
export function flip(d: Deal, i: number, level: Level): Flip {
  if (
    d.result ||
    !Number.isInteger(i) ||
    i < 0 ||
    i >= d.cards.length ||
    d.matched.includes(i) ||
    d.up === i
  )
    return { bad: true };
  const face = d.cards[i];
  if (d.up === null) {
    d.up = i;
    return { i, face };
  }
  const other = d.up;
  const otherFace = d.cards[other];
  d.up = null;
  const match = face === otherFace;
  if (match) d.matched.push(other, i);
  else d.misses += 1;
  const done =
    d.matched.length === d.cards.length
      ? "won"
      : d.misses > LEVELS[level].misses
        ? "lost"
        : null;
  return { i, face, other, otherFace, match, done };
}

/** 给网页看的：翻开着的牌（配上的和正翻着的那张），别的只给张数 */
export function shown(d: Deal) {
  const open: Record<number, string> = {};
  for (const i of d.matched) open[i] = d.cards[i];
  if (d.up !== null) open[d.up] = d.cards[d.up];
  return {
    size: d.cards.length,
    open,
    up: d.up,
    misses: d.misses,
    result: d.result,
  };
}
