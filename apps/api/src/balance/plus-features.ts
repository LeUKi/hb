// What 🐟额 PLUS adds (docs/balance-design.md §13), written only here and
// sent only to those who may read it (plus.ts, the invitation's page).

import { formatCount } from "@hb/contracts";

export type PlusFeature = { name: string; text: string };

/** PLUS's numbers from 判定器设置. */
export const plusJudgeLimits = (settings: {
  dailyOpenLimitPlus: number;
  dailyDeployLimitPlus: number;
}) => ({
  opens: settings.dailyOpenLimitPlus,
  deploys: settings.dailyDeployLimitPlus,
});

/**
 * PLUS 多出, in the bubble and on the invitation's page alike. 代码判定红包
 * is everyone's since 2026-10-28: PLUS opens and deploys more a day (判定器设置).
 * 转入 is everyone's too while 转入对所有人开放 is on, and is not listed then
 * (docs/topup-open-design.md §3.3); the 站长's own first line stays.
 */
export function plusFeatures(
  judge: { opens: number; deploys: number },
  topupOpen: boolean,
  /** 每周的份数 while 限制发放份数 is on (docs/send-quota-design.md §3). */
  weeklyShares: number | null,
  owner = false,
): PlusFeature[] {
  return [
    ...(owner
      ? [{ name: "补加和扣回", text: "给自己记🐟" }]
      : topupOpen
        ? []
        : [{ name: "转入", text: "把 Credit 的 LDC 转进🐟额" }]),
    { name: "转账", text: "转给别人的🐟额或 Credit 账户" },
    { name: "开放接口", text: "接入网站或程序" },
    // 三方积分 (docs/third-party-points-design.md §1): /points.
    { name: "三方积分", text: "用你网站的积分发红包" },
    {
      name: "代码判定红包",
      text: `每天能开放 ${judge.opens} 个、部署 ${judge.deploys} 次`,
    },
    ...(weeklyShares !== null && !owner
      ? [
          {
            name: "发红包",
            text: `每周能发 ${formatCount(weeklyShares)} 份`,
          },
        ]
      : []),
    // 打赏 (docs/tip-design.md §2): more cards, and tipping from 🐟额.
    { name: "打赏卡", text: "最多 30 张" },
    { name: "🐟额打赏", text: "用🐟额打赏别人，不用输密码" },
    { name: "邀请", text: "请别人也开通" },
  ];
}
