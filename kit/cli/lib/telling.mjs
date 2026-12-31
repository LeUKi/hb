// What a run did, in words: shared by npm run simulate and npm run page, for
// both ways of writing judge.js (simulate.mjs, hook-game.mjs, page.mjs).
import { say, shortJson, shownYuan } from "./words.mjs";

/** An amount with its sign: "+0.50", "−0.20". */
export const signed = (amount) =>
  `${amount < 0 ? "−" : "+"}${shownYuan(Math.abs(amount))}`;

/**
 * One person's move in words: "+0.50 · 待结算 1.20", "结算 1.20", and
 * why it moved less than the code said.
 */
export function moveText(move, settled) {
  const moved = move.after - move.before;
  const parts = moved === 0 ? [] : [signed(moved)];
  if (settled !== undefined)
    parts.push(settled > 0 ? `结算 ${shownYuan(settled)}` : "结算，没有领到");
  else if (moved !== 0 || move.after > 0)
    parts.push(`待结算 ${shownYuan(move.after)}`);
  else parts.push("金额没变");
  const pulled =
    moved === move.add
      ? ""
      : `（代码给 ${signed(move.add)}，${moved > move.add ? "扣到 0 为止" : "奖池不够，只加上这些"}）`;
  return `${parts.join(" · ")}${pulled}`;
}

/** Who was settled with money, in words: "小明 1.20、小红 0.30". */
export const settledText = (settled) =>
  settled
    .filter((person) => person.amount > 0)
    .map((person) => `${person.username} ${shownYuan(person.amount)}`)
    .join("、");

export const ENDED = {
  judge: "判定器结束了这个红包",
  empty: "奖池占满了，红包结束",
};

/**
 * The 微通知 each person set aside for this 红包 (docs/judge-wake-design.md
 * §4): as many as it asked for when they were first judged, one used each
 * time it tells them. Here everyone has enough, so nobody is asked.
 */
export function openNotices() {
  const left = new Map();
  /** Told before, and told it was the last (`last`), until told again. */
  const told = new Set();
  const out = new Set();
  return {
    /** Someone about to be judged: what they set aside now, 0 after the first time. */
    join(id, asked) {
      if (left.has(id)) return 0;
      left.set(id, asked);
      return asked;
    },
    /** How many they still have. */
    left: (id) => left.get(id) ?? 0,
    /** One used, when they have one. */
    use(id) {
      told.add(id);
      out.delete(id);
      const has = left.get(id) ?? 0;
      if (has > 0) left.set(id, has - 1);
      return has > 0;
    },
    /** All of theirs good for anything again: how many. */
    free(id) {
      out.add(id);
      const freed = left.get(id) ?? 0;
      left.set(id, 0);
      return freed;
    },
    /** Whether a time to come tells them anything, `asked` of a newcomer. */
    hears: (id, asked) => (asked > 0 || told.has(id)) && !out.has(id),
    /** hb.reserve(): this many in all, never fewer than there are. */
    reserve(id, count) {
      left.set(id, Math.max(left.get(id) ?? 0, count));
      return left.get(id);
    },
  };
}

/** Each 结束后公开 param with more rows public than before (§7.1), in words. */
export function shownLines({ shown, params }, before = null) {
  return Object.entries(shown ?? {})
    .filter(([key, { length }]) => length > (before?.[key]?.length ?? 0))
    .map(([key, { length }]) =>
      length === params[key].length
        ? `公开参数 ${key} 的全部 ${length} 行`
        : `公开参数 ${key} 的前 ${length} 行（共 ${params[key].length} 行）`,
    );
}

/** What everyone sees now (协议第四版), in a line. */
export function viewText(view) {
  if (view === null) return "清空了";
  const parts = [];
  if (view.summary !== undefined) parts.push(view.summary);
  if (view.data !== undefined) parts.push(`data ${shortJson(view.data, 200)}`);
  return parts.length > 0 ? parts.join("  ") : "空的";
}

/** A view and a line in 动态 it wrote, under the line they belong to. */
export function printPublic(print, { view, announce }) {
  if (view && !view.keep) say(print, `  公开：${viewText(view.value)}`, "    ");
  if (announce !== undefined) say(print, `  动态：${announce}`, "    ");
}
