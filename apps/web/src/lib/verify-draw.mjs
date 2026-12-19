// hb.lafi.sh 开奖证明 v2、v3 的独立验证脚本，无外部依赖（Node 18 以上）：
//   node verify.mjs 数据.json
// 数据.json 是 🎲 页面“下载全部数据”存下的文件。限时开奖会从 drand 官方节点
// 再取一次那一轮随机数。算法见 🎲 页面，这里从头算一遍，不用本站的任何代码。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const data = JSON.parse(readFileSync(process.argv[2], "utf8"));
const sha = (input) => createHash("sha256").update(input).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const minor = (text) => {
  const [whole, part = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, "0"));
};
let failed = false;
const check = (label, ok) => {
  console.log(`${ok ? "✓" : "✗"} ${label}`);
  if (!ok) failed = true;
};

// 字节流：SHA-256("<种子>:0")、SHA-256("<种子>:1")……接起来，按顺序取用。
function stream(seed) {
  let block = Buffer.alloc(0);
  let counter = 0;
  return (count) => {
    const out = [];
    while (out.length < count) {
      if (block.length === 0) block = createHash("sha256").update(`${seed}:${counter++}`).digest();
      out.push(block[0]);
      block = block.subarray(1);
    }
    return out;
  };
}
// 取整：取够位数的字节，高位多余的清零，按大端读成整数，超出范围就丢掉重取。
function int(min, max, take) {
  const range = max - min + 1n;
  if (range === 1n) return min;
  const bits = (range - 1n).toString(2).length;
  const size = Math.ceil(bits / 8);
  for (;;) {
    const bytes = take(size);
    bytes[0] &= 255 >>> (size * 8 - bits);
    const value = bytes.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
    if (value < range) return min + value;
  }
}
const small = (a, b) => (a < b ? a : b);
const large = (a, b) => (a > b ? a : b);
// 二倍均值，或初始均值上下 50%（每份都留够后面的）。三方积分按最小单位
// 拆：总数先换成“多少个最小单位”，拆完再乘回去；LDC 的最小单位是 1 分。
const step = BigInt(data.activity?.step ?? 1);
// 每人上限（money.maxEach）：每份都不超过它，后面的每份也都留得下；没有它就不封顶。
const capOf = (money) => (money.maxEach ? minor(money.maxEach) / step : null);
function amounts(algorithm, total, count, take, cap = null) {
  return units(algorithm, total / step, count, take, cap).map((n) => n * Number(step));
}
function units(algorithm, total, count, take, cap) {
  const twice = 2n * BigInt(count);
  const even = (3n * total + twice - 1n) / twice;
  const [lower, upper] = [large(total / twice, 1n), cap !== null ? small(even, cap) : even];
  const out = [];
  for (let left = BigInt(count), rest = total; left > 0n; left--) {
    const [lo, hi] =
      algorithm === "double_mean_v1"
        ? left === 1n
          ? [rest, rest]
          : cap !== null
            ? [large(1n, rest - (left - 1n) * cap), small(small(rest - left + 1n, (2n * rest) / left), cap)]
            : [1n, small(rest - left + 1n, (2n * rest) / left)]
        : [large(lower, rest - (left - 1n) * upper), small(upper, rest - (left - 1n) * lower)];
    out.push(int(lo, hi, take));
    rest -= out.at(-1);
  }
  return out.map(Number);
}
const pick = (min, max, take) => Number(int(BigInt(min), BigInt(max), take));
function floyd(population, count, take) {
  const picked = new Set();
  for (let value = population - count + 1; value <= population; value++) {
    const candidate = pick(1, value, take);
    picked.add(picked.has(candidate) ? value : candidate);
  }
  return [...picked];
}
function shuffle(items, take) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = pick(0, i, take);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// 加注（v3）：按第几笔排好。
const raises = [...(data.raises ?? [])].sort((a, b) => a.seq - b.seq);
// 加金额：没领的每份先加“加的钱 × 这一份 ÷ 没领的合计”取整的数，剩下的
// 零头一分一分给余数最大的几份，余数一样时位置靠前的先得。
function spread(shares, plus) {
  const sum = shares.reduce((total, share) => total + BigInt(share), 0n);
  const parts = shares.map((share) => BigInt(plus) * BigInt(share));
  const left = BigInt(plus) - parts.reduce((total, part) => total + part / sum, 0n);
  const order = parts
    .map((part, index) => ({ index, rest: part % sum }))
    .sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
  const extra = new Set(order.slice(0, Number(left)).map((part) => part.index));
  return shares.map((share, index) => share + Number(parts[index] / sum) + (extra.has(index) ? 1 : 0));
}

if (data.kind !== "none" && data.version !== 2 && data.version !== 3) {
  console.log("这份数据要用新版的验证脚本。");
  process.exit(1);
}
if ((data.kind === "draw" && !data.result) || (data.kind === "queue" && !data.secret)) {
  console.log("还没到能验证的时候：开奖或结束后，再从 🎲 页面下载数据。");
  process.exit(1);
}
const { activity } = data;
const raised = data.version === 3;
// 开放时的钱；限时开奖加过注的，奖池和名额都算上加注。
const money = activity.money;
if (data.kind === "draw") {
  const { drand, roster, result } = data;
  const round = await (await fetch(`https://api.drand.sh/${drand.chainHash}/public/${drand.round}`)).json();
  check(`drand 第 ${drand.round} 轮：官方节点给的一样`, round.randomness === drand.randomness);
  check("随机数是签名的 SHA-256", sha(Buffer.from(drand.signature, "hex")) === drand.randomness);
  const lines = roster.entries.map((entry) => `${entry.ordinal}:${entry.registrationId}`);
  check(`名单哈希（${lines.length} 人）`, sha(lines.join("\n")) === roster.hash);
  if (raised) {
    const records = raises.map((raise) => [raise.seq, raise.kind, raise.amountMinor, raise.shares, raise.id].join(":"));
    check(`加注指纹（${raises.length} 笔）`, sha(records.join("\n")) === data.raiseHash);
  }
  const parts = [activity.id, roster.hash, ...(raised ? [data.raiseHash] : []), drand.round, drand.randomness];
  const seed = sha([`hb.lafi.sh/draw/v${data.version}`, ...parts].join("\n"));
  check("种子", seed === data.seed);
  const take = stream(seed);
  const places = money.count + raises.reduce((sum, raise) => sum + raise.shares, 0);
  const prize = minor(money.totalAmount) + raises.reduce((sum, raise) => sum + BigInt(raise.amountMinor), 0n);
  const count = Math.min(lines.length, places);
  const picked = floyd(lines.length, count, take);
  const pool = money.distributeFullPool && count < places ? count : places;
  // 人少时发完奖池，也只到每人上限为止，超出的不发。
  const cap = capOf(money);
  const total = cap !== null ? small(prize, cap * step * BigInt(pool)) : prize;
  const prizes = count ? amounts(money.algorithm, total, pool, take, cap) : [];
  const positions = count
    ? shuffle(
        floyd(pool, count, take).map((n) => n - 1),
        take,
      )
    : [];
  const ordinals = [...picked].sort((a, b) => a - b);
  check("抽到的序号", same(picked, result?.picked));
  check("金额", same(prizes, result?.amounts));
  const winners = ordinals.map((ordinal, i) => ({
    ordinal,
    position: positions[i],
    amountMinor: prizes[positions[i]],
  }));
  check("每个中奖者拿到的", same(winners, result?.winners));
} else if (data.kind === "queue") {
  check("封存值", sha(["hb.lafi.sh/queue/v2", activity.id, data.secret].join("\n")) === data.commitment);
  const take = stream(sha(["hb.lafi.sh/queue/v2/seed", activity.id, data.secret].join("\n")));
  const queue =
    money.mode === "random"
      ? shuffle(amounts(money.algorithm, minor(money.totalAmount), money.count, take, capOf(money)), take)
      : shuffle(
          money.amounts.map((amount) => Number(minor(amount))),
          take,
        );
  const shown = data.queue?.map((item) => item.amountMinor);
  if (raised) {
    const custom = money.mode === "custom";
    const batches = raises.filter((raise) => raise.kind === "shares");
    const sealed = (raise, name) => [name, activity.id, raise.seq, raise.secret];
    check(
      `每批加注的封存值（${batches.length} 批）`,
      batches.every((raise) => {
        const filled = custom ? [(raise.amounts ?? []).join(",")] : [];
        return sha([...sealed(raise, "hb.lafi.sh/raise/v1"), ...filled].join("\n")) === raise.commitment;
      }),
    );
    // 开放时的各份：第一笔加金额以前领走的和封存的一样，后面的只会更多。
    const first = raises.find((raise) => raise.kind === "amount");
    const kept = first ? first.claimedBefore : queue.length;
    check(
      `开放时的金额和顺序（${queue.length} 份）`,
      queue.every((amount, i) => (i < kept ? shown?.[i] === amount : shown?.[i] >= amount)),
    );
    let fits = raises.every((raise, i) => raise.seq === i + 1);
    for (const raise of raises) {
      const { claimedBefore: before, amountMinor, shares } = raise;
      fits &&= before >= 0 && before < queue.length && raise.totalBefore === queue.length;
      fits &&= amountMinor >= (raise.kind === "shares" ? Math.max(shares, 1) : 1);
      if (!fits) break;
      // 加注的时间晚于它前面最后一份的领取时间。
      if (before > 0) fits &&= raise.at > Date.parse(data.queue?.[before - 1]?.claim?.claimedAt);
      if (raise.kind === "amount") {
        queue.push(...spread(queue.splice(before), amountMinor));
        continue;
      }
      const filled = raise.amounts ?? [];
      fits &&= !custom || (filled.length === shares && filled.reduce((sum, amount) => sum + amount, 0) === amountMinor);
      if (!fits) break;
      const take = stream(sha(sealed(raise, "hb.lafi.sh/raise/v1/seed").join("\n")));
      // 加注不看每人上限。
      const batch = custom ? [...filled] : amounts(money.algorithm, BigInt(amountMinor), shares, take);
      queue.push(...shuffle(batch, take));
    }
    check(`按加注重算的队列（${raises.length} 笔，${queue.length} 份）`, fits && same(queue, shown));
  } else check(`金额和顺序（${queue.length} 份）`, same(queue, shown));
  const taken = data.queue?.filter((item) => item.claim).length ?? 0;
  check(
    `按领取先后发出（${taken} 人）`,
    data.queue?.every((item, i) => !!item.claim === i < taken),
  );
} else check("这份数据没有可以验证的随机部分", false);
console.log(failed ? "有对不上的地方。" : "全部一致。");
process.exitCode = failed ? 1 : 0;
