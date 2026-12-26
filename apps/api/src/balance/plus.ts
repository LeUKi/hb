// 🐟额 PLUS (docs/balance-design.md §13) on the 🐟额 page: what opening it
// adds goes only to a member (plus-features.ts); everyone else sees 乱码 in
// its place, as many rows as there are, nothing of what they say.
import type { ApiBindings } from "../env";
import { readJudgeSettings } from "../judge/settings";
import { plusWeeklyShares } from "../quota/settings";
import { memberOf, plusEndOf } from "./invites";
import { plusFeatures, plusJudgeLimits } from "./plus-features";
import { transferAccess } from "./transfers";

/**
 * The bubble on PLUS: whether this person has it (or is the 站长), who
 * invited them and since when, and what it adds — the words only for them.
 * Without it, when and why the 站长 cancelled it, if he did: for them alone.
 * `topupOpen` is 转入对所有人开放 from what the caller reads anyway: the
 * 🐟额 page with who may enter, 我的打赏 with its settings (still on the way).
 */
export async function plusOf(
  env: ApiBindings,
  userId: string,
  topupOpen: boolean | Promise<boolean>,
) {
  const [access, member, end, judge, open, weekly] = await Promise.all([
    transferAccess(env, userId),
    memberOf(env, userId),
    plusEndOf(env, userId),
    readJudgeSettings(env),
    topupOpen,
    plusWeeklyShares(env),
  ]);
  const plus = access.allowed;
  const limits = plusJudgeLimits(judge);
  return {
    plus,
    owner: access.owner,
    invitedBy: member?.invitedBy ?? null,
    since: member?.since ?? null,
    ended:
      end && !member && !access.owner
        ? { at: end.at, reason: end.reason }
        : null,
    features: plus ? plusFeatures(limits, open, weekly, access.owner) : null,
    featureCount: plusFeatures(limits, open, weekly).length,
    /** 转入对所有人开放 is on: 转入 is everyone's, not one of PLUS's. */
    topupOpen: open,
  };
}
