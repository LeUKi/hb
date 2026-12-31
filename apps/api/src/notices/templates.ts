// What each 私信通知 says (docs/notification-design.md §6): a subject that
// says it all, a few short lines, one link, and where to turn it off.

import {
  encodeActivityEmoji,
  formatCount,
  MINI_APP_HONGBAO_PARAM,
  MINI_APP_PAGE_PARAM,
  PAYOUT_FUNDS_WAIT_DAYS,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { type MiniText, SQUARE_USED_UP } from "./mini";
import { bodyOf, nameOf, subjectOf, timeOf } from "./text";

/** `mini`: the same said by the mini app (notices/mini.ts), where it can be. */
export type Notice = { subject: string; body: string; mini?: MiniText };

function originOf(env: Pick<ApiBindings, "APP_ORIGIN">) {
  return (env.APP_ORIGIN || "https://hb.lafi.sh").replace(/\/+$/, "");
}

export function hongbaoUrl(env: Pick<ApiBindings, "APP_ORIGIN">, id: string) {
  return `${originOf(env)}/🧧/${encodeActivityEmoji(id)}`;
}

function off(env: Pick<ApiBindings, "APP_ORIGIN">) {
  return `${originOf(env)}/notifications`;
}

/** The 红包 it is of, opened in the mini app. */
const opens = (activityId: string) => ({
  [MINI_APP_HONGBAO_PARAM]: activityId,
});

const points = (name: string) => nameOf(name, "「", "」");

/** 限时开奖中了: the prize, and where it goes. */
export function drawWon(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    amount: string;
    funding: "merchant" | "balance" | "points";
  },
): Notice {
  const where =
    input.funding === "balance"
      ? "已经存进你的🐟额。"
      : input.funding === "points"
        ? "会发放到你在对方网站的账户。"
        : "会发放到你的 Credit 账户。";
  const title = `你在${nameOf(input.title)}中了 ${input.amount}`;
  const text = `${nameOf(input.title)}开奖了，你中了 ${input.amount}，${where}`;
  return {
    subject: subjectOf(title),
    body: bodyOf(
      [text],
      { label: "开奖结果", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
    mini: {
      kind: "draw",
      reservedFor: `draw:${input.activityId}`,
      title,
      text,
      query: opens(input.activityId),
    },
  };
}

/** 奖励发放暂停 for the day's limit: once a 红包 (payout-stop §4). */
export function payoutStuck(
  env: ApiBindings,
  input: { activityId: string; title: string; waiting: number },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}奖励发放暂停：今日额度已用完`),
    body: bodyOf(
      [
        `${name}已有 ${formatCount(input.waiting)} 人领取，你在 Credit 站今日的发放额度已用完，奖励暂未发放。系统将于明日 0 点后自动继续发放。这个红包只提醒这一次。`,
      ],
      { label: "查看红包", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/**
 * 奖励发放暂停 for want of funds: once a wait, over every 红包 of the
 * merchant, with when it is retried until (payout-stop §4).
 */
export function payoutWaiting(
  env: ApiBindings,
  input: { payments: number; amount: string; stopAt: number },
): Notice {
  return {
    subject: subjectOf("奖励发放暂停：Credit 余额不足"),
    body: bodyOf(
      [
        `你用 LDC 商户发的红包有 ${formatCount(input.payments)} 笔奖励（共 ${input.amount}）因你的 Credit 余额不足暂未发放，这些红包的新领取也已暂停。补足余额后，系统将自动继续发放；未发放的奖励全部发出后，领取自动恢复。`,
        `系统将自动重试至 ${timeOf(input.stopAt)}；届时仍未成功，未发放的奖励将终止发放，用这个商户发的进行中红包也将结束。`,
      ],
      { label: "付款记录", url: `${originOf(env)}/payments` },
      off(env),
    ),
  };
}

/** 红包 named in a 商户密钥失效 notice; the rest are counted. */
const KEY_TITLES = 3;

/**
 * 奖励发放暂停 for a key Credit turned down: which merchant, which 红包, and
 * where to put a new one. Once each time the key fails (payments/
 * refused-keys.ts).
 */
export function payoutKey(
  env: ApiBindings,
  input: {
    merchantId: string;
    label: string;
    /** Its 红包 with payments waiting, the most first. */
    titles: string[];
    payments: number;
    amount: string;
  },
): Notice {
  const named = input.titles
    .slice(0, KEY_TITLES)
    .map((title) => nameOf(title))
    .join("");
  const which =
    input.titles.length > KEY_TITLES
      ? `${named}等 ${formatCount(input.titles.length)} 个红包`
      : named;
  return {
    subject: subjectOf("奖励发放暂停：商户密钥失效"),
    body: bodyOf(
      [
        `你的 LDC 商户${nameOf(input.label, "“", "”")}的密钥没有通过 Credit 站的检查，${which}有 ${formatCount(input.payments)} 笔奖励（共 ${input.amount}）暂未发放。`,
        "更新密钥并通过检查后，系统将自动继续发放。密钥恢复之前不再提醒。",
      ],
      {
        label: "更新密钥",
        url: `${originOf(env)}/merchant/${encodeURIComponent(input.merchantId)}`,
      },
      off(env),
    ),
  };
}

/**
 * 奖励发放已终止, to the sender: three days short, what stopped, over
 * every 红包 of the merchant (payout-stop §4).
 */
export function payoutStopped(
  env: ApiBindings,
  input: {
    /** The 红包 with the most stopped, and how many 红包 in all. */
    firstTitle: string;
    activities: number;
    payments: number;
    amount: string;
  },
): Notice {
  const which =
    input.activities > 1
      ? `${nameOf(input.firstTitle)}等 ${formatCount(input.activities)} 个红包`
      : nameOf(input.firstTitle);
  return {
    subject: subjectOf("奖励发放已终止：Credit 余额不足"),
    body: bodyOf(
      [
        `你的 Credit 余额不足已持续 ${PAYOUT_FUNDS_WAIT_DAYS} 天，${which}中 ${formatCount(input.payments)} 笔奖励（共 ${input.amount}）的发放已终止，不再重试。用这个商户发的进行中红包已结束。`,
      ],
      { label: "付款记录", url: `${originOf(env)}/payments` },
      off(env),
    ),
  };
}

/**
 * 奖励发放失败, to a claimant: what they were to get from this 红包, and
 * that it stopped for the sender's balance (payout-stop §6, point 2).
 */
export function payoutFailed(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    amount: string;
    /**
     * Why: the sender's balance (default), one share over the day's limit,
     * Credit refused the 站长's payment of a 转入🐟额, or the claimant's own
     * for good (CLAIM_REFUSALS).
     */
    reason?: "funds" | "quota" | "convert" | "self_payment" | "validation";
  },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}的奖励发放失败`),
    body: bodyOf(
      [
        input.reason === "quota"
          ? `你在${name}领到的 ${input.amount}，超过了红包作者在 Credit 站每天能发出的额度，第二天重试仍未成功，发放已终止。`
          : input.reason === "convert"
            ? `LINUX DO Credit 站未找到你的账户，系统也未能把你在${name}领到的 ${input.amount} 转入🐟额，发放已终止。`
            : input.reason === "self_payment"
              ? `你在${name}领到的 ${input.amount} 没有发出。你的 Credit 账户就是这个红包的付款账户，不能付给自己，本次奖励发放已终止。`
              : input.reason === "validation"
                ? `你在${name}领到的 ${input.amount} 没有发出。Credit 站没有接受这笔付款，本次奖励发放已终止。`
                : `你在${name}领到的 ${input.amount}，因红包作者的 Credit 余额不足，系统自动重试 ${PAYOUT_FUNDS_WAIT_DAYS} 天仍未成功，发放已终止。`,
      ],
      { label: "查看红包", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/**
 * 一份超过每日额度 (docs/payout-cap-design.md §3): a share over 800 LDC
 * the day's limit refused on two days ended failed; its sender, once each.
 */
export function payoutOverLimit(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    amount: string;
    recipient: string;
  },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}有一份奖励发放已终止`),
    body: bodyOf(
      [
        `${name}中 ${input.recipient} 领到的 ${input.amount}，超过了你在 Credit 站每天能发出的额度，第二天重试仍未成功。这一份的发放已终止，不再重试。`,
      ],
      { label: "查看红包", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/** 定时开放没开成: why, as the 红包 page says it. */
export function scheduleFailed(
  env: ApiBindings,
  input: { activityId: string; title: string; reason: string },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}定时开放没开成`),
    body: bodyOf(
      [
        `${name}到点没能开放：${input.reason.replace(/[。.]$/u, "")}。已经退回草稿，可以重新定时，或者直接开放。`,
      ],
      { label: "去看看", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/**
 * 判定器出错，暂停领取: which failure it was, and that only its sender can
 * do something about it. Never why: a 封票红包's reasons wait for its end.
 */
export function judgePaused(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    byWake: boolean;
    /** 🐟额红包: what is left goes back to it. */
    refunds: boolean;
  },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}的判定器出错，暂停领取`),
    body: bodyOf(
      [
        `你的${name}的判定器${input.byWake ? "定时更新红包时出错" : "连续 5 次出错"}，已经暂停领取，不会自己恢复。`,
        `你可以在红包页提前结束：待结算的照常发放，剩下的${input.refunds ? "退回你的🐟额" : "不再发放"}。`,
      ],
      { label: "去看看", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/** 红包被站长停用. */
export function hongbaoStopped(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    refunds: boolean;
    atEnd: boolean;
  },
): Notice {
  const name = nameOf(input.title);
  return {
    subject: subjectOf(`${name}被站长停用了`),
    body: bodyOf(
      [
        `你的${name}被站长停用，${input.atEnd ? "结束时的计算不做了，每个人按已经算出的金额发放" : "不能再领了"}。${input.refunds ? "没发放的🐟会退回你的🐟额。" : ""}`,
      ],
      { label: "去看看", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

export type PointsStop =
  | "insufficient"
  | "key_invalid"
  | "key_removed"
  | "retired";

/** 三方积分红包提前结束: why, in the sender's words. */
export function pointsHongbaoEnded(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    system: string;
    stop: PointsStop;
    /** A 限时开奖 stopped before its draw. */
    beforeDraw: boolean;
  },
): Notice {
  const name = nameOf(input.title);
  const system = points(input.system);
  const why = {
    insufficient: `${system}余额不够`,
    key_invalid: `${system}的密钥失效了`,
    key_removed: `${system}的密钥删掉了`,
    retired: `${system}被下架了`,
  }[input.stop];
  return {
    subject: subjectOf(`${name}提前结束了：${why}`),
    body: bodyOf(
      [
        input.beforeDraw
          ? `${name}开奖前查了一次，${why}，所以没有开奖，红包结束了。`
          : `${name}提前结束了：${why}。已经发放的照常，剩下的不再发放。`,
      ],
      { label: "去看看", url: hongbaoUrl(env, input.activityId) },
      off(env),
    ),
  };
}

/** 收到打赏. */
export function tipReceived(
  env: ApiBindings,
  input: { tipper: string | null; amount: string; message: string | null },
): Notice {
  const who = input.tipper ? `@${input.tipper}` : "有位游客";
  const message = input.message?.trim();
  return {
    subject: subjectOf(`${who} 打赏了你 ${input.amount}`),
    body: bodyOf(
      [
        [
          `${who} 通过你的打赏卡打赏了你 ${input.amount}${message ? "：" : "。"}`,
          message ? `“${message}”` : "",
        ],
      ],
      { label: "去看打赏", url: `${originOf(env)}/tips` },
      off(env),
    ),
  };
}

/** 收到转账. */
export function transferReceived(
  env: ApiBindings,
  input: { sender: string; amount: string; remark: string | null },
): Notice {
  const remark = input.remark?.trim();
  return {
    subject: subjectOf(`@${input.sender} 转给你 ${input.amount}`),
    body: bodyOf(
      [
        [
          `@${input.sender} 用🐟额转给你 ${input.amount}${remark ? "：" : "。"}`,
          remark ? `“${remark}”` : "",
        ],
      ],
      { label: "去看🐟额", url: `${originOf(env)}/balance` },
      off(env),
    ),
  };
}

/** 收到转账, as a 退回: what came back, and of which 转账. */
export function transferReturned(
  env: ApiBindings,
  input: {
    transferId: string;
    sender: string;
    amount: string;
    remark: string | null;
    original: { amount: string; at: number };
  },
): Notice {
  const remark = input.remark?.trim();
  return {
    subject: subjectOf(`@${input.sender} 退回给你 ${input.amount}`),
    body: bodyOf(
      [
        [
          `@${input.sender} 退回给你 ${input.amount}${remark ? "：" : "。"}`,
          remark ? `“${remark}”` : "",
        ],
        [
          "已经存进你的🐟额。",
          // On two lines: broken by its width, the 🐟 left its number.
          `退的是你 ${timeOf(input.original.at)} 转给对方的`,
          `${input.original.amount}。`,
        ],
      ],
      {
        label: "去看这笔退回",
        url: `${originOf(env)}/balance?transfer=${encodeURIComponent(input.transferId)}`,
      },
      off(env),
    ),
  };
}

/** 判定器被撤下. */
export function judgeWithdrawn(
  env: ApiBindings,
  input: { judgeId: string; name: string; reason: string },
): Notice {
  const name = nameOf(input.name);
  const reason = input.reason.trim().replace(/[。.]$/u, "");
  return {
    subject: subjectOf(`你的判定器${name}被撤下了`),
    body: bodyOf(
      [
        `站长把你的判定器${name}从判定器广场撤下了。${reason ? `原因：${reason}。` : ""}`,
        "已经开放的红包照常，新红包选不到它了。",
      ],
      {
        label: "去看判定器",
        url: `${originOf(env)}/judges/${encodeURIComponent(input.judgeId)}`,
      },
      off(env),
    ),
  };
}

/** 三方积分 审核: through, or sent back with the 站长's words. */
export function pointsReviewed(
  env: ApiBindings,
  input: {
    systemId: string;
    name: string;
    approved: boolean;
    note: string | null;
  },
): Notice {
  const name = points(input.name);
  const note = input.note?.trim().replace(/[。.]$/u, "");
  return input.approved
    ? {
        subject: subjectOf(`你添加的${name}审核通过，上线了`),
        body: bodyOf(
          [`你添加的${name}审核通过，上线了。大家发红包时已经能选它。`],
          {
            label: "去看看",
            url: `${originOf(env)}/points/${encodeURIComponent(input.systemId)}`,
          },
          off(env),
        ),
      }
    : {
        subject: subjectOf(`你添加的${name}被退回了`),
        body: bodyOf(
          [
            `你添加的${name}审核没通过，退回了。${note ? `原因：${note}。` : ""}改好以后可以再提交。`,
          ],
          {
            label: "去设置",
            url: `${originOf(env)}/points/${encodeURIComponent(input.systemId)}/edit`,
          },
          off(env),
        ),
      };
}

/** 三方积分 paused, resumed or 下架 by the 站长. */
/** The 站长 changed a 三方积分's 每秒最多调用 (third-party-points §17). */
export function pointsRate(
  env: ApiBindings,
  input: { systemId: string; name: string; from: number; to: number },
): Notice {
  const name = points(input.name);
  return {
    subject: subjectOf(`${name}的每秒最多调用被站长改成了 ${input.to} 次`),
    body: bodyOf(
      [
        `站长把你添加的${name}的每秒最多调用从 ${input.from} 次改成了 ${input.to} 次。红包站调用你的接口时，每秒不会超过这个次数。你也可以在设置页自己改。`,
      ],
      {
        label: "去设置",
        url: `${originOf(env)}/points/${encodeURIComponent(input.systemId)}/edit`,
      },
      off(env),
    ),
  };
}

export function pointsStatus(
  env: ApiBindings,
  input: {
    systemId: string;
    name: string;
    action: "pause" | "resume" | "retire";
    reason?: string;
  },
): Notice {
  const name = points(input.name);
  const why = input.reason
    ? `原因：${input.reason.replace(/[。.]$/u, "")}。`
    : "";
  const said = {
    pause: {
      subject: `${name}被站长暂停了`,
      text: `站长暂停了你添加的${name}。${why}暂停期间不能用它发新红包，积分也暂停发放。`,
    },
    resume: {
      subject: `${name}恢复了`,
      text: `站长恢复了你添加的${name}，又能用了。`,
    },
    retire: {
      subject: `${name}被站长下架了`,
      text: `站长下架了你添加的${name}。用它的开放中红包都已经结束。`,
    },
  }[input.action];
  return {
    subject: subjectOf(said.subject),
    body: bodyOf(
      [said.text],
      {
        label: "去看看",
        url: `${originOf(env)}/points/${encodeURIComponent(input.systemId)}`,
      },
      off(env),
    ),
  };
}

/** 三方积分's interface stopped answering: once an outage. */
export function pointsBreaker(
  env: ApiBindings,
  input: { systemId: string; name: string },
): Notice {
  const name = points(input.name);
  return {
    subject: subjectOf(`${name}的接口连不上，积分发放暂停了`),
    body: bodyOf(
      [
        `你添加的${name}的接口连续 5 次没有回复，积分发放暂停 10 分钟，之后会再试。接口恢复前不再提醒。`,
      ],
      {
        label: "去看看",
        url: `${originOf(env)}/points/${encodeURIComponent(input.systemId)}`,
      },
      off(env),
    ),
  };
}

/** 等的红包开放了: no switch, the 红包's own button was it. */
export function openingWatch(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    author: string;
    deadline: number | null;
    /** Set before 微通知: by mail if none tells it. */
    mail: boolean;
  },
): Notice {
  const name = nameOf(input.title);
  const title = `你等的${name}开放了`;
  const text = `@${input.author} 的${name}开放了${input.deadline ? `，${timeOf(input.deadline)} 截止` : ""}。`;
  return {
    subject: subjectOf(title),
    body: bodyOf(
      [text],
      { label: "去领", url: hongbaoUrl(env, input.activityId) },
      null,
    ),
    mini: {
      kind: "opening",
      reservedFor: `opening:${input.activityId}`,
      ...(input.mail ? {} : { only: true }),
      title,
      text,
      query: opens(input.activityId),
    },
  };
}

/** 红包广场 有新红包: told for one 微通知 set aside for the 广场. */
export function squareOpened(
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    author: string;
    deadline: number | null;
    /** Set before 微通知: once, and by mail if none tells it. */
    mail: boolean;
    /** None left for the 广场 after this one. */
    last: boolean;
  },
): Notice {
  const name = nameOf(input.title);
  const title = `红包广场有新红包：${name}`;
  const text = `@${input.author} 的${name}刚在红包广场开放${input.deadline ? `，${timeOf(input.deadline)} 截止` : ""}。`;
  return {
    subject: subjectOf(title),
    body: bodyOf(
      [text, "这是你在红包广场设的那一次提醒。想再收到，回红包广场再设一次。"],
      { label: "去领", url: hongbaoUrl(env, input.activityId) },
      null,
    ),
    mini: {
      kind: "square",
      reservedFor: `square:${input.activityId}`,
      ...(input.mail ? {} : { only: true }),
      title,
      text: input.last ? `${text}\n\n${SQUARE_USED_UP}` : text,
      query: opens(input.activityId),
    },
  };
}

/** Their last 微通知 for the 广场 is about to lapse, and says so itself. */
export function squareEnding(env: ApiBindings, permitId: string): Notice {
  const title = "还要继续收红包广场的新红包通知吗？";
  const text =
    "你给红包广场预留的微通知一天内到期，先用它告诉你：以后有新红包不再通知你。想继续收，在小程序最下面给红包广场再增加 1 条。";
  return {
    subject: subjectOf(title),
    body: bodyOf(
      [text],
      { label: "红包广场", url: `${originOf(env)}/square` },
      null,
    ),
    mini: {
      kind: "square",
      reservedFor: `square:${permitId}`,
      only: true,
      title,
      text,
      query: { [MINI_APP_PAGE_PARAM]: "home" },
    },
  };
}

/**
 * What a 判定器 says, with whose 红包 it is before it, at most this long: the
 * 红包's address below it does not count, and is never cut.
 */
const JUDGE_TEXT = 200;

/** Said of a 红包 by its 判定器, for one 微通知 set aside for that 红包. */
function judgeNotice(
  env: ApiBindings,
  input: { activityId: string; author: string; message: string },
  title: string,
): Notice {
  const words = [...`@${input.author} 的红包：${input.message}`];
  const text =
    words.length > JUDGE_TEXT
      ? `${words.slice(0, JUDGE_TEXT).join("")}…`
      : words.join("");
  const url = hongbaoUrl(env, input.activityId);
  return {
    subject: subjectOf(title),
    body: bodyOf([text], { label: "去看看", url }, null),
    mini: {
      kind: "judge",
      reservedFor: `judge:${input.activityId}`,
      held: true,
      only: true,
      title,
      text: `${text}\n\n${url}`,
      query: opens(input.activityId),
    },
  };
}

/**
 * 判定器的通知 (docs/judge-wake-design.md §4): what the 红包's 判定器 said to
 * them at its time. Its address is a line of its own, to copy: the 社区 makes
 * no link of it, and its own button opens the mini app at home (justTold).
 */
export const judgeWake = (
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    author: string;
    message: string;
  },
) => judgeNotice(env, input, `你参加的${nameOf(input.title)}有新消息`);

/**
 * A reminder of the 红包 they turned on, at its time (docs/judge-hooks-design.md
 * §5): `about` is the title they chose it by.
 */
export const judgeReminder = (
  env: ApiBindings,
  input: {
    activityId: string;
    title: string;
    author: string;
    about: string;
    message: string;
  },
) => judgeNotice(env, input, `你参加的${nameOf(input.title)}：${input.about}`);
