// judge()'s second argument: what is particular to 红包, nothing Node or
// the Web standards already give (docs/programmable-hongbao-design.md §4.5).
import { personalCode, sameCode, timeWindow, totp } from "./codes.mjs";
import { evenOf, formatUnits, luckyOf } from "./money.mjs";
import { createRandom } from "./random.mjs";
import { normalizeText } from "./text.mjs";
import { timeParts } from "./time.mjs";

/**
 * Tools with no one submitting, for setup() and wake()
 * (docs/judge-wake-design.md §1): judge()'s without userRandom. `seed` is
 * setupSeed's or wakeSeed's (seeds.mjs), `settled` how many were paid;
 * `next` is what Math.random() becomes meanwhile.
 */
export function createSetupTools({ hongbao, settled, now }, seed) {
  const random = createRandom(seed);
  const tools = Object.freeze({
    random: random.api,
    money: Object.freeze({
      even: (n) => evenOf(hongbao, settled, n),
      lucky: (kind = "double", n) =>
        luckyOf(kind, hongbao, settled, n, random.fill),
      // 三方积分: in its 最小单位, as hongbao.step says (money.mjs).
      format: (amount) => formatUnits(amount, hongbao.step),
    }),
    code: Object.freeze({
      personal: (key, parts, length) => personalCode(key, parts, length),
      totp: (secret, options = {}) => totp(secret, { ...options, now }),
      window: (seconds) => timeWindow(now, seconds),
      same: (input, code) => sameCode(input, code),
    }),
    text: Object.freeze({ normalize: (text) => normalizeText(text) }),
    time: Object.freeze({ parts: (timeZone) => timeParts(now, timeZone) }),
  });
  return { tools, next: random.api.next };
}

/**
 * Tools for one submission. `seeds` are this submission's and this
 * person's (seeds.mjs); `next` is what Math.random() becomes meanwhile.
 * Protocol 5's money shares out what is unclaimed into n, less those paid
 * (claims), n by default submission.hongbao.count (money.mjs).
 */
export function createTools({ hongbao, claims, now }, seeds) {
  const { tools, next } = createSetupTools(
    { hongbao, settled: claims.length, now },
    seeds.submission,
  );
  return {
    tools: Object.freeze({
      ...tools,
      userRandom: createRandom(seeds.user).api,
    }),
    next,
  };
}
