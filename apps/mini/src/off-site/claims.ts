// Built in place of apps/web/src/lib/claims.ts (vite.config.ts): 重新发送
// and 转入🐟额 need a session on 红包站, and the mini app leaves them out
// (lib/embedded.ts). The result card keeps both hooks whatever it shows, so
// they are here, idle. Nothing here reaches the network.
const idle = {
  isPending: false,
  error: null,
  mutate: () => {},
  reset: () => {},
};
const nothing = () => {};

export const useResendPayment = () => idle;
export const useConvertPayment = () => idle;
/** Its claim is heard over the live channel alone. */
export const useReadClaimAgain = () => nothing;
