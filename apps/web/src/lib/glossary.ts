/**
 * What the things new people ask about mean, said once for every place that
 * explains them (docs/redesign/07-pages.md §1, 名词解释).
 */
export const glossary = {
  首页领取:
    "红包作者关闭首页领取后，口令只能在红包页输入。这类红包可在红包广场里找到入口。",
  发出合计:
    "大家从你的红包里领到的合计，包括🐟额红包。三方积分、你自己领的和发放失败的不算。",
  领到合计:
    "你领取和中奖的合计，包括🐟额红包和还没到账的。三方积分、领自己的红包和发放失败的不算。",
} as const;

export type GlossaryTerm = keyof typeof glossary;
