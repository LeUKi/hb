import type { JudgeNoticesNeeded } from "@hb/contracts";
import { atom, type useStore } from "jotai";

/**
 * 判定器微通知 (docs/judge-wake-design.md §4): someone's first submission to
 * a 红包 whose 判定器 tells people at its time, answered JUDGE_NOTICES. In
 * JudgeNoticesDialog they agree to set those aside, or add the ones missing
 * in the 社区小程序; the same submission then goes again. Or its 附带网页
 * asks for more of them (`kept`, hb.reserve()): set aside, and that is all;
 * or for what reminders take (hb.remind()), which are then turned on.
 */
export type JudgeNoticesRequest = JudgeNoticesNeeded & {
  activityId: string;
  /** When it was answered: what is counted after may have more. */
  at: number;
  /** hb.reserve(): how many of `usable` are set aside for it already. */
  kept?: number;
  /**
   * hb.remind(): the reminders they are for, and what each is called and
   * when it comes; nothing else about them is told. With too few for all of
   * them, the first `able` may be turned on alone (`first`, then agreed).
   */
  reminder?: {
    keys: string[];
    list: { title: string; at: number }[];
    able: number;
    first: (count: number) => void;
  };
  /** hb.reserve(): what they have is still being read; nothing to agree to. */
  reading?: boolean;
  /** The last try was not saved. */
  error?: string;
  /** Agreed: the submission is on its way again, and the dialog waits. */
  agreed: boolean;
  /** True to set them aside and send it again, false once closed. */
  resolve: (agree: boolean) => void;
};

export const judgeNoticesAtom = atom<JudgeNoticesRequest | null>(null);

type Store = ReturnType<typeof useStore>;

/**
 * Opens the dialog (or counts anew in it, asked again) and waits: true once
 * they agree or have enough, false if it was closed. Agreed, the dialog
 * stays until endJudgeNotices.
 */
export function askJudgeNotices(
  store: Store,
  request: JudgeNoticesNeeded &
    Pick<
      JudgeNoticesRequest,
      "activityId" | "kept" | "reminder" | "reading" | "error"
    >,
) {
  store.get(judgeNoticesAtom)?.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const current: JudgeNoticesRequest = {
      ...request,
      at: Date.now(),
      agreed: false,
      resolve: (agree) => {
        if (settled) return;
        settled = true;
        store.set(
          judgeNoticesAtom,
          agree ? { ...current, agreed: true } : null,
        );
        resolve(agree);
      },
    };
    store.set(judgeNoticesAtom, current);
  });
}

/** The submission is answered (or given up): the dialog closes. */
export function endJudgeNotices(store: Store) {
  store.get(judgeNoticesAtom)?.resolve(false);
  store.set(judgeNoticesAtom, null);
}
