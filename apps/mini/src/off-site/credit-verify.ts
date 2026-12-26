// Built in place of apps/web/src/lib/credit-verify.ts (vite.config.ts): 验证
// LINUX DO Credit 账户 needs a session on 红包站, so nothing is known of it
// here and CreditVerify draws nothing (components/hongbao/credit-verify.tsx).
// It still calls both, each time it is drawn. Nothing here reaches the
// network.
export function useCreditVerify() {
  return { data: undefined };
}

export function useStartCreditVerify() {
  return {
    mutate(): never {
      throw new Error("验证 LINUX DO Credit 账户要到红包站。");
    },
  };
}
