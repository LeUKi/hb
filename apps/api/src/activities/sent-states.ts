import { type ActivitySummary, formatSignedAmount } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { codeIds, ledgerStates } from "../judge/ledger";

// 我发的 (redesign 07 §3): what a row of one's own 红包记录 says beyond the
// 红包's own columns. Read for the page's rows together, each only when some
// row can have it.

/** 代码判定: 奖池还剩 (multi-prize §4.5), and 结算中 once it is over (§2). */
export async function withSentStates(
  env: ApiBindings,
  items: ActivitySummary[],
): Promise<ActivitySummary[]> {
  const ledgers = await ledgerStates(env, codeIds(items));
  return items.map((item) => {
    const ledger = ledgers.get(item.id);
    return {
      ...item,
      ...(ledger && ledger.left !== null
        ? { poolLeft: formatSignedAmount(ledger.left) }
        : {}),
      ...(ledger?.settling ? { settling: true as const } : {}),
    };
  });
}
