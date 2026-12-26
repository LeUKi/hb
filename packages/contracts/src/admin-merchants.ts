// 网站管理 · 付款 · 商户: the merchants with payments still to go out, and
// what each of them waits for (redesign/07 §10). Read only.
import type { AdminMerchantStop, AdminPaymentListItem } from "./admin-payments";

export type AdminMerchantListItem = {
  id: string;
  label: string;
  clientId: string;
  /** An author's own app, or the 🐟额 platform app. */
  kind: "author" | "platform";
  mode: "simulation" | "real";
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  };
  /** Its payments not over yet: as many as 付款 lists for it under 没发完. */
  open: number;
  /** Of those, the ones for the 站长 to look at (发放异常). */
  attention: number;
  /** When the earliest of them was made. */
  oldestAt: number | null;
  /** Null: they go out one after another. */
  stop: AdminMerchantStop | null;
};

export type AdminMerchantList = {
  /** The stopped ones first, then by the longest wait. */
  items: AdminMerchantListItem[];
  /** More merchants have open payments than the list holds. */
  more: boolean;
  /** Real payments go out at all (the site's switches). */
  sending: boolean;
  readAt: number;
};

export type AdminMerchantDetail = AdminMerchantListItem & {
  /** What its open payments come to, and how many people they go to. */
  openAmount: string;
  people: number;
  /** The 红包 they come from, the most payments first (a few). */
  activities: { id: string; title: string; count: number }[];
  /** `activities` was read from only this many at the front of the line. */
  activitiesFrom: number | null;
  /** The payment at the front, which the others wait for. */
  front: AdminPaymentListItem | null;
};

export type AdminMerchantDetailResponse = {
  merchant: AdminMerchantDetail;
  sending: boolean;
};
