// Built in place of apps/web/src/lib/notices.ts (vite.config.ts): 开放时通知我
// and a 判定器's 微通知 need a session on 红包站, and the 红包 page leaves them
// out here (lib/embedded.ts), words and all. Nothing here reaches the network.
export const watchWords = {};
export const judgeWatchId = "judge-watch";

export function useOpeningWatch(): never {
  throw new Error("开放时通知我要到红包站。");
}

export function useSetOpeningWatch(): never {
  throw new Error("开放时通知我要到红包站。");
}

export function useJudgeNotices(): never {
  throw new Error("判定器的通知要到红包站。");
}

export function useSetJudgeNotice(): never {
  throw new Error("判定器的通知要到红包站。");
}
