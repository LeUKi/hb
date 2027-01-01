import {
  JUDGE_NOTICES_MAX,
  MINI_PERMIT_MAX,
  PAYMENT_LABELS,
  PAYMENT_RESEND_MINUTES,
  PAYOUT_FUNDS_WAIT_DAYS,
  type PaymentState,
} from "@hb/contracts";
import type { ReactNode } from "react";
import { RED_PACKET } from "../../lib/activity-route";
import {
  commands,
  featuresOf,
  gateFor,
  isVisible,
  roleOf,
} from "../../lib/commands";
import { schemeLabels } from "../../lib/scheme";
import { useSessionUser } from "../../lib/session";
import { CreditVerify } from "../hongbao/credit-verify";
import { GateChip } from "../omnibox/suggestions";
import { CommandLink } from "../shell/command-link";
import { radius, Squircle } from "../ui/squircle";
import { type HelpChapter, HelpDoc, HelpLink } from "./help-doc";
import { HumanCheckTest } from "./human-check-test";

// 领红包 (docs/help-center-design.md §4.1).

/** A name in a list, or the words on the page it is about. */
function Label({ children }: { children: ReactNode }) {
  return <b className="font-medium text-ink">{children}</b>;
}

const inputs: { label: string; example: string; note: string }[] = [
  {
    label: schemeLabels.password,
    example: "周末口令2026",
    note: "6–32 个字：汉字、英文字母或数字；查找并领取匹配的红包",
  },
  {
    label: schemeLabels.link,
    example: `/${RED_PACKET}/🔕🐋🌲…☕`,
    note: "红包地址或本站红包链接，直接打开红包",
  },
  {
    label: schemeLabels.emoji,
    example: "🔕🐋🌲…☕",
    note: "14 个表情组成的表情码",
  },
  {
    label: schemeLabels.uuid,
    example: "067e037a-d3f8-…",
    note: "红包的唯一编号",
  },
  {
    label: schemeLabels.topic,
    example: "https://linux.do/t/topic/2964597",
    note: "查看这个帖子里的红包",
  },
  { label: schemeLabels.command, example: "/history", note: "进入站内页面" },
];

/**
 * What a 小游戏红包 says before there is any payment: 待结算 on the 红包 page
 * and in 红包记录 (record-shapes.ts), 结算中 of the 红包 itself
 * (hongbao-card.tsx). Neither is a payout state.
 */
const beforePayout: [string, ReactNode][] = [
  [
    "待结算",
    <>
      已经记在你名下，还没有发给你，要等判定器给你结算，或者红包结束。见
      <HelpLink to="/help/claim#q-pending">待结算什么时候发给我</HelpLink>。
    </>,
  ],
  [
    "结算中",
    "红包已经结束，正在给大家结算。结算完才开始付款，页面会自己更新。",
  ],
];

/**
 * What each payout state means to the one who claimed, in the words of its
 * tag (PAYMENT_LABELS; payoutLabel in lib/payment-display.ts).
 */
const payoutStates: [
  PaymentState | "待重新发送" | "正在转入🐟额" | "已转入🐟额",
  ReactNode,
][] = [
  [
    "pending",
    "排着队，还没轮到。同一个商户的奖励按领取先后一笔一笔发，红包页上写着前面还有几笔、大约多久；关掉页面不影响到账。",
  ],
  ["sending", "正在发给 Credit 站。"],
  [
    "reconciling",
    "已经发出，Credit 站还没给出明确的结果，本站在核对原订单，不会重复发。",
  ],
  [
    "waiting",
    `奖励暂未发放，红包页上写着原因。红包作者的 LDC 商户余额不足的，补足后自动接着发放，${PAYOUT_FUNDS_WAIT_DAYS} 天后仍不足就终止发放；红包作者当天在 Credit 站的发放额度用完的，第二天 0 点后自动接着发放。`,
  ],
  [
    "待重新发送",
    <>
      LINUX DO Credit 站找不到你的账户，奖励还没有发。先去 Credit
      站开好账户，再回红包页点“重新发送”，{PAYMENT_RESEND_MINUTES}{" "}
      分钟内有效，只能点一次，见
      <HelpLink to="/help/claim#q-no-credit">
        提示没有 Credit 账户怎么办
      </HelpLink>
      。有“转入🐟额”按钮的，也可以选它。
    </>,
  ],
  ["正在转入🐟额", "这份奖励正在转入你在红包站的🐟额，Credit 站确认后就到账。"],
  ["已转入🐟额", "扣除分发费后，已经记入你在红包站的🐟额。"],
  ["confirmed", "到账了。"],
  [
    "attention",
    "发放停了下来，不会重复付款。有的要等红包作者处理，有的要等站长核对，有的几分钟内会变成“发放失败”，红包页上写着是哪一种。",
  ],
  ["failed", "本次发放已终止，红包页上写着原因。"],
];
const stateLabels: Partial<Record<string, string>> = PAYMENT_LABELS;

function InputTable() {
  return (
    <ul className="grid">
      {inputs.map((input) => (
        <li
          key={input.label}
          className="grid gap-x-4 gap-y-0.5 border-line border-b py-2.5 last:border-b-0 @wide/window:grid-cols-[6rem_1fr]"
        >
          <span className="font-medium text-ink">{input.label}</span>
          <span className="min-w-0">
            <span className="block truncate font-mono text-ink-2">
              {input.example}
            </span>
            <span className="block text-ink-3">{input.note}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function CommandTable() {
  const user = useSessionUser();
  const role = roleOf(user);
  const visible = commands.filter((command) =>
    isVisible(command, role, featuresOf(user)),
  );
  return (
    <ul className="-mx-1.5 grid gap-0.5">
      {visible.map((command) => {
        const Icon = command.icon;
        return (
          <li key={command.id}>
            <Squircle radius={radius.row}>
              <CommandLink
                command={command}
                // 登录 is a button, which centres its words: left, as the links.
                className="flex min-h-10 items-center gap-3 px-1.5 py-1.5 text-left press hover:bg-fill-2"
              >
                <Icon className="size-[18px] shrink-0 text-ink-2" />
                <span className="w-32 shrink-0 font-mono text-ink">
                  <span className="text-ink-3">/</span>
                  {command.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-ink-2">
                  {command.title}
                </span>
                {gateFor(command, role) && <GateChip />}
              </CommandLink>
            </Squircle>
          </li>
        );
      })}
    </ul>
  );
}

export const claimChapters: HelpChapter[] = [
  {
    id: "input",
    title: "输入框和口令",
    questions: [
      {
        id: "q-how",
        q: "怎么领一个红包？",
        a: (
          <>
            <p>
              有口令的，在首页的输入框里输入口令，匹配到红包后按回车，或者点右边的“领取”。拿到的是链接的，粘贴到输入框或直接打开，进到红包页后点红包上的“开”领取（限时开奖是点“报”报名）。
            </p>
            <p>
              小游戏红包点了“开”，多半还要接着玩，赢了才有钱，见
              <HelpLink to="/help/claim#play">玩小游戏红包</HelpLink>。
            </p>
            <p>领取要先用 LINUX DO 登录。</p>
          </>
        ),
      },
      {
        id: "q-inputs",
        q: "输入框能认出什么？",
        a: <InputTable />,
      },
      {
        id: "q-password-rules",
        q: "口令有什么要求？",
        a: "6–32 个字：汉字、英文字母或数字，区分大小写。输入里有全角字母数字或空格时，输入框会提示一键优化。",
      },
      {
        id: "q-no-match",
        q: "口令没错，为什么匹配不到红包？",
        a: (
          <>
            <p>
              可能是红包作者关闭了首页领取：口令只能在红包页输入，这类红包可在
              <HelpLink to="/square">红包广场</HelpLink>
              里找到入口；也可以把分享的整段文字粘贴到输入框。
            </p>
            <p>还没开放的红包也匹配不到。</p>
          </>
        ),
      },
      {
        id: "q-topic",
        q: "社区帖子里的红包怎么领？",
        a: "把帖子的地址粘贴到输入框，会列出这个帖子关联的红包。帖子里嵌着的红包卡片，可以直接在帖子里领；小游戏红包和要人机验证的红包，要到红包站领。",
      },
      {
        id: "q-commands",
        q: "有哪些命令？",
        a: (
          <>
            <p>
              在输入框里以 / 开头输入。也可以用中文、拼音全拼或拼音首字母，例如
              /历史、/lishi、/ls。
            </p>
            <CommandTable />
          </>
        ),
      },
    ],
  },
  {
    id: "play",
    title: "玩小游戏红包",
    description:
      "红包页上有“判定器”一行的，就是这种红包。判定器是一小段代码，由它决定谁领多少。",
    questions: [
      // source: apps/web/src/components/hongbao/seal-state.ts (hint), apps/web/src/lib/judge-entry.ts
      {
        id: "q-play",
        q: "点了“开”，为什么还没有钱？",
        a: (
          <>
            <p>
              点“开”可能只是参加，要接着玩，赢了才有钱。赢到的钱多半先记成“待结算”，过后才发给你。
            </p>
            <p>下一步做什么，看红包页上“开”下面的字：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>“待结算 1.20”这样的金额</Label>
                ：你已经赢到这么多，还没有发给你，见
                <HelpLink to="/help/claim#q-pending">
                  待结算什么时候发给我
                </HelpLink>
                。
              </li>
              <li>
                <Label>“点「开」参加”</Label>
                ：点一下就参加了，不用输入。参加以后这行字会变，告诉你接着做什么。
              </li>
              <li>
                <Label>“点「开」，输入后提交，由判定器判定”</Label>或
                <Label>“点「开」接着玩”</Label>
                ：点了会打开输入框，输入以后提交。
              </li>
              <li>
                <Label>“点「开」，在网页里玩”</Label>
                ：点了会打开红包的附带网页，在里面玩。有的还要在网页里点开始，才算参加。
              </li>
              <li>
                <Label>“已经参加了，等判定器结算”</Label>
                ：不用再做什么，等着就行。
              </li>
              <li>
                <Label>“已经结算了，没有领到”</Label>
                ：你在这个红包里已经玩完了，没有赢到钱。
              </li>
            </ul>
            <p>怎么算赢由玩法定，看红包的说明，和红包页“判定器”一行的介绍。</p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao/hero.tsx (Pending), apps/api/src/judge/hook-end.ts, docs/multi-prize-design.md §2
      {
        id: "q-pending",
        q: "待结算是什么，什么时候发给我？",
        a: (
          <>
            <p>
              待结算是已经记在你名下、还没有发给你的钱，写在“开”下面，还没有赢到时不显示。要先结算，也就是算清楚最后给你多少，再付款。这两种时候会给你结算：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>判定器给你结算</Label>
                ：什么时候结算由玩法定，有的答对了当场就结算，有的要等你玩完，或者等你选择收手。每个人在一个红包里只结算一次，结算以后不能再玩这个红包。
              </li>
              <li>
                <Label>红包结束</Label>
                ：到了截止时间（写在红包上）、奖池的钱分完了，或者红包提前结束，还没结算的人一起结算，不用你做什么。这时红包写着“结算中”，人多时要等一会儿，页面会自己更新。
              </li>
            </ul>
            <p>
              结算以前，待结算可能变多，也可能变少，最少扣到
              0。有的判定器在红包结束时还会再算最后一次，所以最后的金额可能和你之前看到的不一样。结算时是
              0 的，没有钱发；已经结算的，判定器不会再收回。
            </p>
            <p>
              关掉网页、红包暂停领取，待结算都还在。领 LDC
              的，要留意这两种情况，过了时间就不再发放：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>你没有 Credit 账户</Label>：付款时只有{" "}
                {PAYMENT_RESEND_MINUTES} 分钟补开，所以最好参加以前就开好，见
                <HelpLink to="/help/claim#q-no-credit">
                  提示没有 Credit 账户怎么办
                </HelpLink>
                。
              </li>
              <li>
                <Label>红包作者的 LDC 商户余额不足</Label>
                ：付款先停住，补足后自动接着发，最多等 {PAYOUT_FUNDS_WAIT_DAYS}{" "}
                天。
              </li>
            </ul>
            <p>
              结算以后多久到账，见
              <HelpLink to="/help/claim#q-when-paid">
                领到的什么时候到账
              </HelpLink>
              。
            </p>
          </>
        ),
      },
      // source: apps/web/src/lib/judge-runs.ts (runLabel), apps/web/src/components/hongbao/my-judgments.tsx (whoseOf), hero.tsx (OwnNext), judge-board.tsx (NextWake)
      {
        id: "q-changed",
        q: "我没操作，金额为什么变了？",
        a: (
          <>
            <p>
              这是玩法的一部分，不是有人动了你的账号。结算以前，判定器会按玩法给你加钱或扣钱，不用等你操作。已经结算的钱不会再变。
            </p>
            <p>
              每次变化都在红包页的“我的记录”里，写着金额怎么变、为什么变。页面上只放最近几条，点“全部
              N 条”看其余的。原因有这些：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>“定时更新”</Label>
                ：到了定好的时间，判定器自己算了一次，比如一个回合结束了，或者你的倒计时到了。
              </li>
              <li>
                <Label>“加注后更新”</Label>
                ：有人给这个红包加了钱，判定器重新算了一次。
              </li>
              <li>
                <Label>“结束时更新”</Label>：红包结束了，判定器算了最后一次。
              </li>
              <li>
                <Label>写着别人的名字，比如“小明的第 3 次”</Label>
                ：小明提交了一次，按玩法也改了你的金额。
              </li>
              <li>
                <Label>“由某网站更新”</Label>
                ：判定器连着一个网站，写着的就是它的网址。它送来了结果，比如比赛的比分，判定器按结果算了一次。
              </li>
              <li>
                <Label>“由某网站提交”</Label>：那个网站替你提交了一次，见
                <HelpLink to="/help/claim#q-by-backend">
                  我没有提交，为什么写着“由某网站提交”
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              “红包状态”里的“下次更新”，是整个红包下一次自己更新的时间。“开”下面的“你的记录下次更新”，是你一个人的倒计时。时间到了会加钱、扣钱还是结算，由玩法定，看红包的说明。关掉页面，倒计时也照样走。
            </p>
            <p>
              不想再被扣，看红包的说明里能不能收手：有的玩法让你随时收手，收手就是按现在的金额结算。没有这一步的，只能接着玩，或者等到红包结束。
            </p>
          </>
        ),
      },
      // source: apps/api/src/judge/hook-judging.ts (joinRefused, turnedAwayFor), apps/api/src/notices/judge.ts (returnNotices)
      {
        id: "q-join-refused",
        q: "为什么不让我参加？",
        a: (
          <>
            <p>
              先看写着的原因。在红包页参加的，原因写在“开”下面或弹窗里；在附带网页里参加的，一般写在网页里。多半是这几种：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>人满了</Label>
                ：这个红包不再收人了，只能等下一个红包。
              </li>
              <li>
                <Label>判定器不让参加</Label>
                ：比如已经开局了，中途不能加入。写着的原因是判定器给的，看不懂就问红包作者。
              </li>
              <li>
                <Label>没有预留微通知</Label>：见
                <HelpLink to="/help/claim#q-reserve">
                  参加要先预留微通知，是什么意思
                </HelpLink>
                。
              </li>
              <li>
                <Label>不在领取范围，或者在黑名单里</Label>：见
                <HelpLink to="/help/claim#cannot">领不到</HelpLink>。
              </li>
              <li>
                <Label>还没登录</Label>：先用 LINUX DO 登录。
              </li>
              <li>
                <Label>红包暂停领取</Label>：判定器出错的，见
                <HelpLink to="/help/claim#q-judge-error">
                  判定器出错了怎么办
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              判定器不让参加的，刚预留的微通知马上恢复可用。这也算尝试了一次，要隔几秒才能再点。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao/judge-notices-dialog.tsx, apps/web/src/lib/notices.ts (watchWords), apps/api/src/notices/judge.ts
      {
        id: "q-reserve",
        q: "参加要先预留微通知，是什么意思？",
        a: (
          <>
            <p>
              这个红包有新消息时会私信你，比如新的回合开始了。每条私信用 1 条
              <HelpLink to="/help/claim#q-mini-notices">微通知</HelpLink>
              ，所以参加以前要先留出几条，不留就不能参加。微通知不要钱，没用上的，红包结束后还能用在别处。
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>怎么预留</Label>
                ：参加时会弹窗，点“预留 N 条并提交”就行。
              </li>
              <li>
                <Label>不够怎么办</Label>
                ：弹窗会写还差几条。点“去小程序增加”，打开的是社区（LINUX
                DO）里的“红包”小程序，不是微信小程序。在里面点“启动应用”，再点“增加
                1
                条”，社区弹窗问你时点同意，还差几条就点几次。加够以后，红包页会自动预留并提交。
              </li>
              <li>
                <Label>明明有，却说不够</Label>
                ：快过期的用不上。红包一周内就结束的，微通知要能留到结束以后 2
                小时；还要开更久的，微通知要至少还有 7 天才过期。剩下不到 1
                天的，一律用不上。
              </li>
              <li>
                <Label>用完了</Label>
                ：还能接着玩，只是收不到私信。点“开”下面的“预留 1
                条”就能再收到；还没用完想多留的，点“再加 1
                条”。一个红包里最多预留 {JUDGE_NOTICES_MAX} 条。
              </li>
              <li>
                <Label>没用上</Label>
                ：红包结束后恢复可用，还是从增加那天算起 30 天内有效。
              </li>
            </ul>
            <p>
              中途不想收私信了，在
              <HelpLink to="/notifications">私信通知</HelpLink>
              里点这个红包的“取消预留”，微通知马上恢复可用，你也能接着玩。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/notifications-view.tsx (Reminders), apps/api/src/notices/reminders.ts
      {
        id: "q-reminders",
        q: "提醒怎么打开，怎么关掉？",
        a: (
          <>
            <p>
              在附带网页里打开，在
              <HelpLink to="/notifications">私信通知</HelpLink>
              的“打开的提醒”里逐条关掉。提醒是到了时间私信你一次，不会改你的金额；你没打开的不会发。
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>打开</Label>
                ：每条提醒用 1
                条为这个红包预留的微通知，不够时会弹窗让你多预留几条。一时凑不够的，点弹窗里的“先打开这
                N 条”，先开时间最近的几条。
              </li>
              <li>
                <Label>关掉</Label>
                ：在“私信通知”里关，附带网页打不开也不影响。附带网页里有开关的，在那里关也一样。
              </li>
              <li>
                <Label>关掉以后的微通知</Label>
                ：不会马上退回，还留给这个红包的其他私信，没用上的在红包结束后恢复可用。想马上拿回来，就点这个红包的“取消预留”，它的提醒会一起关掉。
              </li>
            </ul>
            <p>
              到了时间没收到，可能是微通知用完了，也可能是你已经结算、红包暂停领取或已经结束。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/shell/attached-page.tsx (GREET_MS, Silent, PageRisk), apps/web/src/lib/page-submit.ts
      {
        id: "q-page-play",
        q: "网页打不开、是空白的，或者没反应怎么办？",
        a: (
          <>
            <p>
              先点附带网页上方的“刷新”（一个带箭头的圆圈）。还不行，就关掉广告拦截插件，或者换个浏览器再打开红包页。
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>
                  写着“这个网页没有反应”，或者“附带网页没有反应，先刷新它”
                </Label>
                ：网页 10
                秒没有连上红包站，点旁边的“刷新”。只能在网页里玩的红包才会这样写，别的红包打不开时不会提示。
              </li>
              <li>
                <Label>点过“不允许”</Label>
                ：网页不能替你参加，也不能替你提交，所以看起来没反应。在网页里再点一次，会重新问你。
              </li>
              <li>
                <Label>找不到网页</Label>
                ：手机上点屏幕底部的“上拉查看附带网页”，电脑上点红包右上角的“附带网页”。
              </li>
              <li>
                <Label>在新标签页里玩</Label>
                ：小游戏要在红包页里的附带网页玩。单独打开它的网址，多半连不上红包，玩了不算数。
              </li>
            </ul>
            <p>
              网页打不开，玩法的时间也不会停：到时间没操作要扣钱的，还是会扣。剩下的待结算还在，红包结束时会给你结算。
            </p>
            <p>
              一直打不开，告诉红包作者，怎么找见
              <HelpLink to="/help/claim#q-code-stuck">
                一直领不到，该找谁
              </HelpLink>
              。附带网页不是红包站做的，多半是判定器的作者做的，红包站修不了。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/shell/attached-page.tsx (PageRisk), apps/web/src/components/shell/page-bridge.ts (meOf), apps/web/src/components/hongbao/page-permission-dialog.tsx, apps/api/src/judge/people.ts, docs/page-identity-design.md
      {
        id: "q-page-login",
        q: "附带网页要我“允许”，允许了会怎样？",
        a: (
          <>
            <p>
              允许以后，这个网页能替你参加和提交，还会知道你的用户名、LINUX DO
              数字 ID
              和信任等级。不允许，它就不能替你参加和提交，在网页里玩的小游戏也就玩不了。附带网页不是红包站做的，所以会先后问你两件事，第一件点“打开”，第二件才是点“允许”：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>“打开附带网页？”</Label>
                ：第一次打开一个网站时问。打开以后，它能看到你的 IP
                和浏览器信息、昵称、头像，和你在这个红包里的情况：提交过什么、待结算多少、领到多少、到账了没有、预留了几条微通知。
              </li>
              <li>
                <Label>“让这个网页知道你是谁、替你提交？”</Label>
                ：它第一次要确认你是谁，或者要替你提交时问。不是小游戏的红包只问“让这个网页知道你是谁？”，允许了它也不能替你提交。
              </li>
            </ul>
            <p>
              最坏的情况，是它没等你点就替你交了一次，用掉你的机会，或者按玩法让你的待结算变少。它只管得到这一个红包：拿不到你在红包站的登录，也动不了你的🐟额和已经到账的钱。“允许”点过以后没有收回的按钮，信得过再点。
            </p>

            <p>
              点了“不允许”，参加以后也还有这三件事。第一件一定会有，后两件要看判定器：
            </p>
            <ul className="grid gap-1.5">
              <li>
                你参加以后，就在公开的参与名单里。附带网页能读到名单上每个人的昵称、头像和数字
                ID。
              </li>
              <li>
                有的判定器自己连着一个网站，那个网站能替参加过的人提交。你对附带网页点了“不允许”，也拦不住它，见
                <HelpLink to="/help/claim#q-by-backend">
                  我没有提交，为什么写着“由某网站提交”
                </HelpLink>
                。
              </li>
              <li>
                要联网的判定器，可能把你输入的内容，连同数字
                ID、用户名、昵称、头像和等级，发给它访问的网站。
              </li>
            </ul>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao/my-judgments.tsx (whoseOf), apps/web/src/lib/cover-tags.ts (siteDoes), apps/api/src/judge/events.ts
      {
        id: "q-by-backend",
        q: "我没有提交，记录里为什么写着“由某网站提交”？",
        a: (
          <>
            <p>
              这是玩法设计好的，不是有人动了你的账号。判定器连着一个网站，它替你提交了一次，比如你在网页里玩完了，或者在社区帖子里回了帖，它就把结果交给判定器。你关掉了网页，结果也能交上去。
            </p>
            <p>
              只要你参加了这个红包，它就能替你提交，直到你结算为止，中途停不了。附带网页问你的“允许”，管的是那个网页，管不到它。没参加的人，它不能替人提交。它拿不到你在红包站的登录，也动不了你的🐟额和已经到账的钱。
            </p>
            <p>
              它提交了什么、判定器怎么回复、金额怎么变，都写在“我的记录”里。红包站没法核对它送来的结果对不对，觉得不对就找红包作者。
            </p>
            <p>
              参加以前想知道有没有这样的网站，点红包页的“判定器”一行，看“联网”里有没有写“会把结果推送过来”。
            </p>
          </>
        ),
      },
      // source: docs/judge-square-design.md §19, apps/web/src/components/hongbao/seal-state.ts, apps/web/src/components/hongbao/code-section.tsx (CodeEntry)
      {
        id: "q-code-stuck",
        q: "一直领不到，该找谁？",
        a: (
          <>
            <p>
              先看是不是还没到发钱的时候。红包页上写着“已经参加了，等判定器结算”或“结算中”的，等着就行。写着“待结算”或“下次更新”的，玩法可能还没完：看红包的说明，轮到你操作就去操作，有的玩法到时间没操作会扣钱。
            </p>
            <p>
              都没有写，再看判定器的回复。说答错了、机会用完了的，是玩法的结果。不管输入什么，回复都是同一句，多半是判定器或它连的网站出了问题，先找红包作者。红包上写着“某某的红包”，点那个名字，再点“在
              LINUX DO 查看”，就能到社区找到对方。
            </p>
            <p>
              判定器是一小段代码，决定谁领多少。它不是红包站写的，红包页的“判定器”一行写着是谁写的，和红包作者可能不是同一个人。红包站只负责运行它，按它的结果发钱。
            </p>
            <p>
              领到了却没到账的，看
              <HelpLink to="/help/claim#q-payout-states">发放状态</HelpLink>。
            </p>
          </>
        ),
      },
      // source: apps/api/src/judge/claims.ts (failed, recordFailure), apps/api/src/judge/pause.ts (FAILURES_TO_PAUSE), apps/api/src/judge/hook-run.ts
      {
        id: "q-judge-error",
        q: "判定器出错了怎么办？",
        a: (
          <>
            <p>这是判定器的问题，不是你的问题。看红包页写的是哪一种：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>“这次没有判定，可以再提交一次”</Label>
                ：这一次不算数，金额不变，再提交就行。一直这样，告诉红包作者。
              </li>
              <li>
                <Label>“判定器连续出错，暂停领取”</Label>或
                <Label>“判定器出错，暂停领取”</Label>
                ：判定器连续出错 5
                次，或者在定时更新、加注后更新时出错（超时这类会先自动再试几次），红包就会暂停领取，不会自己恢复。这时不能再参加和提交，不再定时更新，也不再私信你。
              </li>
            </ul>
            <p>
              暂停的是参加和提交，你赢到的钱还在。
              <HelpLink to="/help/claim#q-pending">待结算</HelpLink>
              停在现在的数，不会再加，也不会再扣，红包结束时按这个数给你结算、付款。什么时候结束，看红包上写的截止时间；红包作者也可以提前结束，等不及可以去提醒对方。
            </p>
          </>
        ),
      },
    ],
  },
  {
    id: "cannot",
    title: "领不到",
    questions: [
      {
        id: "q-not-in-scope",
        q: "为什么说我不在领取范围里？",
        a: (
          <>
            <p>
              红包作者可以限定谁能领：按 LINUX DO
              信任等级，或者指定几个人。两种都设了的，满足一种就能领。红包页上的领取范围写着具体是哪些。
            </p>
            <p>范围在开放后就不能改了。</p>
          </>
        ),
      },
      {
        id: "q-blocked",
        q: "为什么说我在黑名单里？",
        a: "红包作者可以给自己的红包设一份黑名单，名单里的人就算在领取范围里，也不能领这个红包（限时开奖是不能报名）。这份名单只管这一个红包，只有红包作者能把你去掉。已经领到的不受影响；有的小游戏红包，已经参加的人也能接着玩。",
      },
      {
        id: "q-level-stale",
        q: "信任等级升了，为什么还是领不了？",
        a: (
          <p>
            红包站记的是你最近一次登录时的信任等级。在提示里点“重新登录”，或者在
            <HelpLink to="/me">账号资料</HelpLink>
            里点“刷新资料”，就是新的等级。
          </p>
        ),
      },
      {
        id: "q-human-check",
        q: "人机验证加载不出来，或者没有通过",
        a: (
          <>
            <p>
              加载不出来多半是网络连不上验证服务，换个网络后点“重试”。没有通过的，点“重试”；一直不过的话，关掉广告拦截插件或换个浏览器再试。
            </p>
            <p>
              小游戏红包要人机验证的，参加和每次提交都要验证一次。反复出现是正常的，不是你没通过。
            </p>

            <p>
              人机验证只能在网页上完成。用脚本领的（见
              <HelpLink to="/help/claim#q-token">能用脚本领吗</HelpLink>
              ），过不了这一步。
            </p>
            <p>可以先在这里分别测一下，不会领取任何红包。</p>
            <HumanCheckTest />
          </>
        ),
      },
      {
        id: "q-too-often",
        q: "提示“尝试过于频繁”",
        a: "每试一次口令，或者在小游戏红包里每参加、提交一次，要隔几秒才能再来。页面上会写还要等几秒，到了再点就行。",
      },
      {
        id: "q-not-open",
        q: "红包还没开放、已领完或已结束",
        a: (
          <>
            <p>
              定时开放的红包，红包页上写着什么时候开放；点“开放时通知我”，预留 1
              条微通知，开放时会收到私信。
            </p>
            <p>已领完、已过期、已开奖或提前结束的红包不能再领。</p>
          </>
        ),
      },
    ],
  },
  {
    id: "after",
    title: "领到以后",
    questions: [
      {
        id: "q-when-paid",
        q: "领到的什么时候到账？",
        a: (
          <>
            <p>
              LDC 是 LINUX DO Credit 站的积分，🐟额是你在红包站里的余额，1 🐟
              就是 1 LDC。红包页上写着领的是哪一种。
            </p>
            <p>
              LDC：领取后本站马上发起付款，通常几秒内确认。同一个红包很多人一起领的时候，奖励按领取先后一笔一笔发，排在后面的要等几分钟，红包页上写着你前面还有几笔。Credit
              站暂时出问题时会自动核对和重试，不会重复付款。
            </p>
            <p>
              LDC 到账时，Credit 站会扣分发费（4%–15%，按红包作者在 Credit
              站的等级），所以你的 Credit 账户里收到的，会比红包页上写的少一点。
            </p>
            <p>
              🐟额：当场存进你在红包站里的余额，写多少到多少，不用有 Credit
              账户，可以随时转出到 Credit 站，见
              <HelpLink to="/help/fish#q-what">🐟额是什么</HelpLink>
              。三方积分：存进你在那个网站的账户。
            </p>
            <p>
              小游戏红包里写着“待结算”的，还没有发给你。等到结算，也就是算清楚最后给你多少，才开始付款，见
              <HelpLink to="/help/claim#q-pending">
                待结算什么时候发给我
              </HelpLink>
              。
            </p>
            <p>
              每一笔的状态在
              <HelpLink to="/history?tab=joined">红包记录</HelpLink>
              的“我参与的”里能看到。
            </p>
          </>
        ),
      },
      {
        id: "q-payout-states",
        q: "“待结算”“待发放”“发放暂停”……各是什么意思？",
        a: (
          <>
            <p>
              小游戏红包是先算清楚给你多少，再付款。写着这两种的，还没有开始付款：
            </p>
            <ul className="grid gap-1.5">
              {beforePayout.map(([state, meaning]) => (
                <li key={state}>
                  <Label>{state}</Label>：{meaning}
                </li>
              ))}
            </ul>
            <p>下面这些是付款的状态：</p>
            <ul className="grid gap-1.5">
              {payoutStates.map(([state, meaning]) => (
                <li key={state}>
                  <Label>{stateLabels[state] ?? state}</Label>：{meaning}
                </li>
              ))}
            </ul>
            <p>
              红包上写“暂停领取”的，停的是参加和提交。写着红包作者的商户余额不足的，补足以后会自动恢复，没发的接着发；
              {PAYOUT_FUNDS_WAIT_DAYS}{" "}
              天内没补足，还没发出的奖励就终止发放，红包也会结束。写着判定器出错的，领到的和待结算的都还在，见
              <HelpLink to="/help/claim#q-judge-error">
                判定器出错了怎么办
              </HelpLink>
              。
            </p>
          </>
        ),
      },
      {
        id: "q-no-credit",
        q: "提示没有 Credit 账户怎么办？",
        a: (
          <>
            <p>
              领 LDC 要有 LINUX DO Credit 账户。Credit
              站找不到你的账户时，这一笔先不发，红包页上开始倒计时{" "}
              {PAYMENT_RESEND_MINUTES} 分钟。在这段时间里去{" "}
              <a
                href="https://credit.linux.do"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-accent-ink hover:underline"
              >
                Credit 站 ↗
              </a>{" "}
              开好账户，回到红包页点“重新发送”（只能一次），就会到账；过了时间，这一份就不再发放。
            </p>
            <p>
              倒计时开始时不会私信告诉你。有的小游戏红包要到结束才付款，那时你可能不在，所以最好参加以前就开好账户。
            </p>
            <p>
              {`如果红包作者开启了“对方没有 Credit 账户时，改发到对方的🐟额”，结果卡上还有“转入🐟额”：奖励扣除分发费后记入你在红包站的🐟额，点之前会写明到账多少。${PAYMENT_RESEND_MINUTES} 分钟内没有选择，或者重新发送后仍未找到账户，系统会自动转入。转成了不发私信，在结果卡和🐟额明细里能看到；没转成的，会私信告诉你。`}
            </p>
            <CreditVerify variant="help" />
          </>
        ),
      },
      {
        id: "q-points-reward",
        q: "标着“三方”的红包领到的在哪？",
        a: `用别的网站的积分发的红包，领到的直接存进你在那个网站的账户，要先在那个网站开户。没开户的，红包页会提示你怎么开，并开始倒计时 ${PAYMENT_RESEND_MINUTES} 分钟：在这段时间里开好户并重新发送，只能一次，过了时间，这一份就不再发放。积分能做什么、值多少由那个网站决定，红包站不核对，也不兑换。`,
      },
    ],
  },
  {
    id: "modes",
    title: "各种玩法",
    questions: [
      {
        id: "q-modes",
        q: "拼手气、固定均分、自定义金额、限时开奖、代码判定有什么不同？",
        a: (
          <ul className="grid gap-1.5">
            <li>
              <Label>固定均分</Label>：每人一样多。
            </li>
            <li>
              <Label>拼手气</Label>：每人随机。
            </li>
            <li>
              <Label>自定义金额</Label>：红包作者定好每一份的金额。
            </li>
            <li>
              <Label>限时开奖</Label>：先报名，到时间后统一开奖。
            </li>
            <li>
              <Label>代码判定</Label>
              ：由判定器决定谁领多少，判定器是一小段代码。这种红包常常是个小游戏，要玩赢了才有钱，见
              <HelpLink to="/help/claim#play">玩小游戏红包</HelpLink>。
            </li>
          </ul>
        ),
      },
      {
        id: "q-draw-proof",
        q: "限时开奖和拼手气，怎么知道没有作弊？",
        a: (
          <>
            <p>
              限时开奖在截止以后，才用一个新产生的公开随机数，加上截止时的报名名单来抽。这个随机数来自
              drand，它由多家机构一起运行，谁都没法提前算出或改动，红包站也不行。
            </p>
            <p>
              拼手气每一份多少钱、按什么顺序发，开放的时候就定好了，是用一个随机数（叫“种子”）算出来的。开放时先公布它的“封存值”，就像种子的指纹；结束后再公开种子。两个对得上，就说明中途没改过。有人加注时，加的金额按公开的算法加到没领的份上，加的名额排在最后，也能一起核对。
            </p>
            <p>
              名单弹窗里有开奖证明（拼手气的叫“发放证明”），点里面的“数据和算法”能看到全部数据。
            </p>
          </>
        ),
      },
    ],
  },
  {
    id: "account",
    title: "通知、排行榜和账号",
    questions: [
      // source: packages/contracts/src/notices.ts (NOTICE_SWITCHES), apps/web/src/components/views/notifications-view.tsx
      {
        id: "q-notices",
        q: "私信通知是什么，为什么有的从站长的账号发来？",
        a: (
          <>
            <p>
              和你有关的事，红包站会通过社区私信告诉你。私信有两种，都不能回复：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>标题以【邮件】开头</Label>
                ：也是社区私信，不在你的电子邮箱里。领到的奖励发放失败这类用它。社区不让网站自己发私信，所以从站长的账号发出。
              </li>
              <li>
                <Label>标题以【微应用】开头</Label>
                ：用微通知发的，由社区直接发给你，每次用 1
                条。红包开放、红包广场有新红包、小游戏红包的新消息和提醒，只用这一种；限时开奖中了，先用微通知，没有微通知时，改发标题以【邮件】开头的私信。
              </li>
            </ul>
            <p>
              不想收，都在
              <HelpLink to="/notifications">私信通知</HelpLink>
              里关。限时开奖中了、发放失败这些，每一类有一个开关。用微通知发的红包开放、红包广场和小游戏红包没有开关，点“取消预留”就不再发；提醒可以在“打开的提醒”里逐条关。
            </p>
          </>
        ),
      },
      // source: docs/notification-design.md §3.1, docs/mini-app-design.md §11
      {
        id: "q-mini-notices",
        q: "微通知是什么，怎么增加？",
        a: (
          <>
            <p>
              一条微通知能让社区私信你一次，30
              天内有效。增加微通知不要钱，可以多加几条放着，最多放{" "}
              {MINI_PERMIT_MAX} 条。
            </p>
            <p>
              在<HelpLink to="/notifications">私信通知</HelpLink>
              里点“增加”，会打开社区（LINUX
              DO）的“红包”小程序。在里面点“启动应用”，再点“增加 1
              条”，社区弹窗问你时点同意，就加好了 1 条。想多加几条，就多点几次。
            </p>
            <p>
              定时红包的“开放时通知我”用 1
              条，红包广场的“有新红包时通知我”每个新红包用 1
              条。点了就先预留，到时候用掉。不想等了就取消预留，还能用在别处。小游戏红包也可能要你预留，见
              <HelpLink to="/help/claim#q-reserve">
                参加要先预留微通知，是什么意思
              </HelpLink>
              。
            </p>
            <p>
              还有几条、预留在哪里，都在
              <HelpLink to="/notifications">私信通知</HelpLink>
              里看。
            </p>
          </>
        ),
      },
      // source: apps/api/src/activities/claim-queries.ts (recipients), apps/api/src/judge/challengers.ts, apps/web/src/components/hongbao/roster-panel.tsx, docs/redesign/05-hongbao.md §3
      {
        id: "q-public",
        q: "别人能看到我领了多少吗？",
        a: (
          <>
            <p>
              能。每个红包的名单都是公开的，写着昵称、领取时间和金额；限时开奖报了名的，没中也在名单里。
            </p>
            <p>
              小游戏红包的参与名单分两栏。“领到”里是已经领到的人和金额。“挑战”里是所有参加过或提交过的人，没领到的也在，写着判定了几次、最近一次是什么时候、领到了没有，不写待结算多少。玩法还可能把你的昵称和结果写进“红包状态”和“动态”，谁都看得到。
            </p>
            <p>
              你用了哪个口令、输入了什么和付款状态，名单里不写，红包作者看得到。有的小游戏红包，结束前红包站不给红包作者看大家提交了什么，红包页上会写明。
            </p>
            <p>
              判定器要联网的，可能把你输入的内容，连同数字
              ID、用户名、昵称、头像和等级，发给它访问的网站。点红包页的“判定器”一行，能看到是哪些网站。
            </p>
          </>
        ),
      },
      {
        id: "q-rank",
        q: "排行榜怎么算，能不能不显示我？",
        a: (
          <p>
            分数按金额和人数一起算：发出榜看有几个人领，领到榜看领过几位作者的红包。只发给一个人，金额再大分数也不高。有“近
            7 天”和“全部”两种。发出榜默认显示你，领到榜默认匿名，都能在
            <HelpLink to="/rank">排行榜</HelpLink>
            上自己改。
          </p>
        ),
      },
      {
        id: "q-dark",
        q: "深色怎么打开？",
        a: "点右上角的头像（没登录时是“登录”），最下面的“外观”里选深色。默认跟随系统。",
      },
      {
        id: "q-token",
        q: "能用脚本领吗？",
        a: (
          <p>
            能，用个人令牌，红包作者要允许用令牌领。见
            <HelpLink to="/help/token">个人令牌 · 接口说明</HelpLink>。
          </p>
        ),
      },
    ],
  },
];

export function ClaimHelpView() {
  return (
    <HelpDoc
      title="领红包"
      description="口令、小游戏红包怎么玩、领不到、什么时候到账。"
      chapters={claimChapters}
    />
  );
}
