import { atom, getDefaultStore } from "jotai";

/**
 * 小程序通知 (docs/mini-app-design.md §11): a reminder was just set here and
 * the 社区小程序 could tell it too, once they agree there. Asked in
 * MiniOfferDialog; 不用了 holds the question for a month in this browser.
 */
export type MiniOffer = {
  /** The 红包 it is of; null: 红包广场's next one. */
  activityId: string | null;
};

export const miniOfferAtom = atom<MiniOffer | null>(null);

const HELD = "hb.mini-offer-held";
const HOLD_MS = 30 * 86_400_000;
/** Where storage is not kept (a private window): this load's. */
let heldNow = false;

function held() {
  try {
    return (
      heldNow || Date.now() - Number(localStorage.getItem(HELD) ?? 0) < HOLD_MS
    );
  } catch {
    return heldNow;
  }
}

export function holdMiniOffer() {
  heldNow = true;
  try {
    localStorage.setItem(HELD, String(Date.now()));
  } catch {
    // Not kept: this load's alone.
  }
}

/**
 * After a reminder was saved: asks, if the server offers it. `wanted`: they
 * have not called it off since; called off, the question goes too.
 */
export function offerMini(
  view: { miniOffer?: boolean },
  wanted: boolean,
  activityId: string | null,
) {
  if (!wanted) getDefaultStore().set(miniOfferAtom, null);
  else if (view.miniOffer && !held())
    getDefaultStore().set(miniOfferAtom, { activityId });
}
