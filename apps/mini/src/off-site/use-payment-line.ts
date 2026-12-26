// Built in place of apps/web/src/lib/use-payment-line.ts (vite.config.ts):
// a pending payment's place in line is pushed to 红包站's own pages alone
// (docs/payout-line-design.md §3), so the mini app has no place to say and
// nothing to read again for one. Nothing here reaches the network.
export const useLineWords = () => null;
export const useLineResumed = () => {};
