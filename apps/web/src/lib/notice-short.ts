import { atom, getDefaultStore } from "jotai";

/**
 * 开放时通知我 or 有新红包时通知我 was pressed with too few 微通知 (docs/
 * notification-design.md §3.1): nothing is set yet. NoticeShortDialog leads
 * to the 社区小程序, where they are added, and sets it once there are enough.
 */
export type NoticeShort = {
  /** The 红包 it is of; null: 红包广场. */
  activityId: string | null;
  /** 微通知 to set aside for it, in all. */
  reserved: number;
};

export const noticeShortAtom = atom<NoticeShort | null>(null);

export const askForNotices = (short: NoticeShort) =>
  getDefaultStore().set(noticeShortAtom, short);
