import {
  PAYMENT_LABELS,
  PAYMENT_RESEND_MINUTES,
  PAYOUT_FUNDS_WAIT_DAYS,
  type PaymentState,
} from "@hb/contracts";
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
 * What each payout state means to the one who claimed, in the words of its
 * tag (PAYMENT_LABELS; payoutLabel in lib/payment-display.ts).
 */
const payoutStates: [
  PaymentState | "待重新发送" | "正在转入🐟额" | "已转入🐟额",
  string,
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
    `LINUX DO Credit 站找不到你的账户，奖励暂未发放。${PAYMENT_RESEND_MINUTES} 分钟内可以在红包页上重新发送一次；有“转入🐟额”按钮的，也可以选它。`,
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
                <span className="w-24 shrink-0 font-mono text-ink">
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
              有口令的，在首页的输入框里输入口令，匹配到红包后按回车或右边的“领取”。拿到的是链接的，粘贴到输入框或直接打开，进到红包页后点红包上的“开”领取（限时开奖是点“报”报名）。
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
        a: "把帖子的地址粘贴到输入框，会列出这个帖子关联的红包。帖子里嵌着的红包卡片，可以直接在帖子里领；代码判定红包和要人机验证的红包，要到红包站领。",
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
        a: "红包作者可以给自己的红包设一份黑名单，名单里的人就算在领取范围里，也不能领这个红包（限时开奖是不能报名）。这份名单只管这一个红包，只有红包作者能把你去掉。已经领到的不受影响。",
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
            <p>人机验证只能在网页上完成，用个人令牌领取时过不了。</p>
            <p>可以先在这里分别测一下，不会领取任何红包。</p>
            <HumanCheckTest />
          </>
        ),
      },
      {
        id: "q-too-often",
        q: "提示“尝试过于频繁”",
        a: "每试一次口令，要隔几秒才能再试下一次。按钮上会显示还要等几秒，到了再按就行。",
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
              LDC：领取后本站马上发起付款，通常几秒内确认。同一个红包很多人一起领的时候，奖励按领取先后一笔一笔发，排在后面的要等几分钟，红包页上写着你前面还有几笔。Credit
              站暂时出问题时会自动核对和重试，不会重复付款。
            </p>
            <p>
              🐟额：当场存进你的🐟额，可以随时转出到
              Credit。三方积分：存进你在那个网站的账户。
            </p>
            <p>
              每一笔的状态在
              <HelpLink to="/history?tab=joined">红包记录 → 我参与的</HelpLink>
              里能看到。
            </p>
          </>
        ),
      },
      {
        id: "q-payout-states",
        q: "“待发放”“发放中”“发放暂停”……各是什么意思？",
        a: (
          <ul className="grid gap-1.5">
            {payoutStates.map(([state, meaning]) => (
              <li key={state}>
                <b className="font-medium text-ink">
                  {stateLabels[state] ?? state}
                </b>
                ：{meaning}
              </li>
            ))}
          </ul>
        ),
      },
      {
        id: "q-no-credit",
        q: "提示没有 Credit 账户怎么办？",
        a: (
          <>
            <p>
              {`领 LDC 要有 LINUX DO Credit 账户，没有时这一笔先不发。去 Credit 站开好账户，在被拒后 ${PAYMENT_RESEND_MINUTES} 分钟内回到红包站的红包页点“重新发送”（只能一次），就会到账；过了时间，这一份就不再发放。`}
            </p>
            <p>
              {`如果红包作者开启了“对方没有 Credit 账户时，改发到对方的🐟额”，结果卡上还有“转入🐟额”：奖励扣除分发费后记入你在红包站的🐟额，按下前会写明到账多少。${PAYMENT_RESEND_MINUTES} 分钟内没有选择，或者重新发送后仍未找到账户，系统会自动转入，并发一封私信。`}
            </p>
            <CreditVerify variant="help" />
          </>
        ),
      },
      {
        id: "q-points-reward",
        q: "标着“三方”的红包领到的在哪？",
        a: `用别的网站的积分发的红包，领到的直接存进你在那个网站的账户，要先在那个网站开户；没开户会提示你怎么开；要在被拒后 ${PAYMENT_RESEND_MINUTES} 分钟内开好户并重新发送，只能一次，过了时间，这一份就不再发放。积分能做什么、值多少由那个网站决定，红包站不核对，也不兑换。`,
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
              <b className="font-medium text-ink">固定均分</b>：每人一样多。
            </li>
            <li>
              <b className="font-medium text-ink">拼手气</b>：每人随机。
            </li>
            <li>
              <b className="font-medium text-ink">自定义金额</b>
              ：红包作者定好每一份的金额。
            </li>
            <li>
              <b className="font-medium text-ink">限时开奖</b>
              ：先报名，到时间后统一开奖。
            </li>
            <li>
              <b className="font-medium text-ink">代码判定</b>
              ：由判定器决定谁领多少，常常是个小游戏。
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
              限时开奖用截止以后才产生的 drand
              公开随机数，加上截止时的报名名单来抽，连本站也没法事先知道或挑选。
            </p>
            <p>
              拼手气的金额和顺序在开放时就用一个随机种子定好。开放时公布种子的封存值，结束后公开种子，两者对得上就说明没改过。有人加注时，加的金额按公开的算法加到没领的份上，加的名额排在最后，也能一起核对。
            </p>
            <p>
              名单弹窗里有开奖证明（拼手气的叫“发放证明”），点里面的“数据和算法”能看到全部数据。
            </p>
          </>
        ),
      },
      {
        id: "q-judge-error",
        q: "判定器出错了怎么办？",
        a: "这是判定器的问题：这次没有判定，金额不变，也不算你提交过一次，可以再提交。一直出错的话告诉红包作者。红包因为判定器出错暂停领取以后，不能再提交，也不会自己恢复；你待结算的，红包结束时照常发放。",
      },
      // source: apps/web/src/components/shell/page-bridge.ts, apps/web/src/components/hongbao/page-permission-dialog.tsx, docs/page-identity-design.md
      {
        id: "q-page-login",
        q: "附带网页要我“允许”，允许了会怎样？",
        a: (
          <>
            <p>
              附带网页是红包作者附带的，不是红包站的网页。不用允许，它就能看到你的昵称、头像，和你在这个红包里提交过什么、领到多少、到账了没有。
            </p>
            <p>
              允许以后，它还会知道你的用户名、LINUX DO 数字 ID
              和信任等级；代码判定红包里，它还能替你提交。只对这个红包有效。它拿不到你在红包站的登录，也动不了你的🐟额。
            </p>
          </>
        ),
      },
      {
        id: "q-code-stuck",
        q: "代码判定红包一直领不到，是谁的问题？",
        a: (
          <>
            <p>
              领多少由判定器决定。判定器是它的作者写的，有的还连着作者自己的服务器和附带网页；红包站只负责运行它，按它的结果发放。
            </p>
            <p>
              一直收到同一句回复、却没有领到的，多半是判定器或它的服务器出了问题，找红包作者；红包页的“判定器”一行写着它是谁写的。领到了却没到账的，看
              <HelpLink to="/help/claim#q-payout-states">发放状态</HelpLink>。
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
      {
        id: "q-notices",
        q: "私信通知是什么，为什么从站长的账号发来？",
        a: (
          <>
            <p>
              和你有关的事（限时开奖中了、领到的奖励发放失败……），红包站会通过社区私信告诉你。社区不让网站自己发私信，所以从站长的账号发出，标题以【邮件】开头，不能回复。
            </p>
            <p>
              每一类都能在
              <HelpLink to="/notifications">私信通知</HelpLink>
              里关掉。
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
              每条微通知能让社区私信你一次，30
              天内有效，标题以【微应用】开头。在社区的“红包”小程序里点“增加 1
              条”，社区会弹窗问一次，同意了就加 1 条。
            </p>
            <p>
              定时红包的“开放时通知我”和红包广场的“有新红包时通知我”只用微通知：点了就预留，到时候用掉。每个红包开放用
              1 条，红包广场每个新红包用 1
              条。不想等了就取消预留，还能用在别处。
            </p>
            <p>
              有的代码判定红包有新消息时会私信你，比如这一回合的结果，每次用 1
              条。第一次提交要先预留几条，不够就先去增加，不然参加不了；没用上的，你结算以后或红包结束后恢复可用。
            </p>
            <p>
              还有几条、预留在哪里，都在
              <HelpLink to="/notifications">私信通知</HelpLink>
              里看。
            </p>
          </>
        ),
      },
      // source: apps/api/src/activities/claim-queries.ts (recipients), docs/redesign/05-hongbao.md §3
      {
        id: "q-public",
        q: "别人能看到我领了多少吗？",
        a: "能。每个红包的名单都是公开的，写着昵称、领取时间和金额；限时开奖报了名的、代码判定红包提交过的，没领到也在名单里。你用了哪个口令、输入了什么和付款状态，名单里不写，红包作者看得到。有的代码判定红包，结束前红包站不给红包作者看你输入了什么，红包页上会写明。",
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
      description="口令、领不到、什么时候到账。"
      chapters={claimChapters}
    />
  );
}
