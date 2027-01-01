import { JUDGE_LIMITS } from "@hb/contracts";
import type { ReactNode } from "react";
import { HOOK_LIMITS } from "../../../../../kit/runtime/hooks.mjs";
import { NETWORK_LIMITS } from "../../../../../kit/runtime/network.mjs";
import { PARAM_LIMITS } from "../../../../../kit/runtime/params.mjs";
import { KIT_AGENTS_PAGE_URL, KIT_URL } from "../../lib/judge";
import { Code } from "../ui/code";
import { type HelpChapter, HelpLink } from "./help-doc";

// 做玩法's 常见问题 (docs/help-center-design.md §4.5): short answers for
// someone making a game 红包, each sending on to /help/code, /help/page or
// the kit for the whole of it.

/** A link out of the site (the kit on GitHub), in a new tab. */
function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-accent-ink hover:underline"
    >
      {children} ↗
    </a>
  );
}

const label = "font-medium text-ink";

export const startFaq: HelpChapter[] = [
  {
    id: "faq",
    title: "常见问题",
    questions: [
      // source: help-start-view.tsx (先想玩法 … 写、测、开一个小红包试); kit/README.md 写完以后
      {
        id: "q-first-game",
        q: "想做一个新玩法，从哪里开始？",
        a: (
          <>
            <p>
              从玩法开始，先别写代码。照
              <HelpLink to="/help/start#game">“先想玩法”</HelpLink>
              把几件事想清楚：人来了先做什么、多久动一次、怎么算赢、钱什么时候给、结束时剩下的给谁。
            </p>
            <p>
              再照<HelpLink to="/help/start#life">“红包的一生”</HelpLink>
              想一遍，从开放到发钱的每一步做什么；要到时间揭晓、叫人回来、接自己的服务的，在
              <HelpLink to="/help/start#abilities">“按需要挑能力”</HelpLink>
              里挑。
            </p>
            <p>
              想好以后，把
              <HelpLink to="/help/start#ai">给 AI 的说明</HelpLink>
              整段复制给 AI，最后一行换成你的玩法，让它写代码和测试；自己写的看
              <HelpLink to="/help/code">开发文档</HelpLink>
              。测试全过就能部署，先开一个小红包走完一遍，再发大的。
            </p>
          </>
        ),
      },
      // source: help-start-view.tsx ways; kit/AGENTS.md 选做法, 后端的结果怎么交给判定器
      {
        id: "q-three-parts",
        q: "判定器、附带网页、自己的服务各是什么，都要做吗？",
        a: (
          <>
            <ul className="grid gap-1.5">
              <li>
                <b className={label}>判定器</b>
                ：一份代码（judge.js），在红包站上运行，谁领多少只由它决定。每个代码判定红包都要有一个判定器，只用它就能做的玩法很多：口令、猜数、答题、分回合的竞猜。
              </li>
              <li>
                <b className={label}>附带网页</b>
                ：你自己的网页，显示在红包页旁边，手机上在底部抽屉里。要格子、卡牌、动画这样的画面时才要。普通红包也能带一个。
              </li>
              <li>
                <b className={label}>自己的服务</b>
                ：要存档、调
                AI，或者一个人几秒就要动一次的游戏才要。它算出的结果要经判定器核对才发钱。
              </li>
            </ul>
            <p>
              能简单就简单：越往后，要部署、要维护、会出错的东西越多。选哪种见
              <HelpLink to="/help/start#ways">“选一种做法”</HelpLink>。
            </p>
          </>
        ),
      },
      // source: kit/AGENTS.md 回合制、能跨天的玩法, 微通知, 先公开前几行, 结束前保密
      {
        id: "q-rounds",
        q: "能做分几回合、玩好几天的吗？",
        a: (
          <>
            <p>
              能，投票、竞猜、淘汰赛都行，不用自己的服务器。判定器定一个时间，到了红包站自己执行它：揭晓这一回合，给赢的人加钱，再用微通知把结果私信给大家，叫大家回来玩下一回合。
            </p>
            <p>
              每回合的题目和揭晓时间由红包作者填，到那回合才公开。还能让大家的提交在结束前保密：红包站不给红包作者看大家选了什么，所以红包作者自己也能参加。
            </p>
            <p>
              怎么安排见
              <HelpLink to="/help/code#rounds">回合制、能跨天的玩法</HelpLink>
              ，能照着改的例子是开发包里的
              <OutLink href={`${KIT_URL}/examples/timed-guess`}>
                限时竞猜
              </OutLink>
              。
            </p>
          </>
        ),
      },
      // source: kit/AGENTS.md 定时, 提醒; kit/examples/hot-potato; kit/runtime/hooks.mjs HOOK_LIMITS
      {
        id: "q-own-timer",
        q: "能给每个人单独倒数吗？",
        a: (
          <>
            <p>
              能。每个人最多有 {HOOK_LIMITS.timers} 个自己的倒数在等：小明 10
              分钟后、小红 7
              分钟后，各走各的，到了时间判定器就处理这个人。网页上能画出每个人还剩多久。
            </p>
            <p>
              时间都取整到分钟，最快 1
              分钟以后，不能按秒算。要按秒算的，由自己的服务计时。写法见
              <HelpLink to="/help/code#wake">定时</HelpLink>，例子是
              <OutLink href={`${KIT_URL}/examples/hot-potato`}>
                烫手山芋
              </OutLink>
              。
            </p>
          </>
        ),
      },
      // source: kit/AGENTS.md 红包结束时：onHongbaoEnd; apps/api/src/judge/hook-end.ts
      {
        id: "q-leftover",
        q: "结束时没发完的钱，能分给大家吗？",
        a: (
          <>
            <p>
              能。红包到了截止时间，或者红包作者提前结束，发钱以前会再执行一次判定器，可以把剩下的分掉，没回来的人也有份。不写这一步，没发完的就退给发红包的人。
            </p>
            <p>
              代码自己结束红包、奖池正好分完的，不会再执行这一次。写法见
              <HelpLink to="/help/code#end">红包结束时</HelpLink>。
            </p>
          </>
        ),
      },
      // source: kit/AGENTS.md 微通知, 提醒; kit/runtime/hooks.mjs HOOK_LIMITS.reminders
      {
        id: "q-call-back",
        q: "怎么叫玩家回来？",
        a: (
          <>
            <p>有两种，都是社区私信，每条用掉玩家自己的 1 条微通知：</p>
            <ul className="grid gap-1.5">
              <li>
                <b className={label}>微通知</b>
                ：判定器算出结果时发给这个人，比如“你选对了，下一回合 21:00
                前选”。要发几条，玩家参加时就要先预留几条，所以越少越好。
              </li>
              <li>
                <b className={label}>提醒</b>
                ：到时间发一句写好的话，比如“开打前 10
                分钟”。玩家在你的网页上自己挑要哪几条，每人最多{" "}
                {HOOK_LIMITS.reminders} 条。
              </li>
            </ul>
            <p>
              写法见<HelpLink to="/help/code#wake">定时、微通知和提醒</HelpLink>
              。
            </p>
          </>
        ),
      },
      // source: help-start-view.tsx (判定器广场 选一个现成的); judge-public-view.tsx (用它发红包); kit/README.md (Node.js 22, 用 AI 写也一样)
      {
        id: "q-no-code",
        q: "不会写代码能做吗？",
        a: (
          <>
            <p>
              能。去<HelpLink to="/judges">判定器广场</HelpLink>
              挑一个现成的判定器，点“用它发红包”，填好参数就能发。
            </p>
            <p>
              想要全新的玩法，就把
              <HelpLink to="/help/start#ai">给 AI 的说明</HelpLink>
              交给 AI，让它写。部署前先在开发包里跑通测试（要装 Node.js 22
              或更新的版本），能自己运行命令的 AI 编程工具可以替你跑。
            </p>
          </>
        ),
      },
      // source: kit/README.md (怎么开始, 五个命令); help-page-view.tsx #sdk (npm run page)
      {
        id: "q-local",
        q: "怎么在自己电脑上试？",
        a: (
          <>
            <p>
              用<OutLink href={KIT_URL}>开发包</OutLink>：装好 Node.js 22
              或更新的版本，运行 <Code>npx degit LeUKi/hb/kit 我的红包</Code>
              ，进到目录里运行 <Code>npm install</Code>。
            </p>
            <p>
              <Code>npm test</Code> 跑测试，<Code>npm run check</Code>{" "}
              照网站的规则查一遍，<Code>npm run simulate</Code>{" "}
              让几个人依次来玩，几天的局几秒就走完，看每个人的钱怎么变。有附带网页的运行{" "}
              <Code>npm run page</Code>
              ，在本地的模拟器里看宽屏、手机和多人三种布局。
            </p>
            <p>
              本地不限 CPU，超过 50
              毫秒会标“慢”，线上可能超时。测试从不真的联网。微通知和提醒在这里不会真的发，只写出来给你看。
            </p>
          </>
        ),
      },
      // source: help-code-view.tsx 怎么开始 4–5; hongbao-form/code-step.tsx quotaText, 部署并跑测试; packages/contracts/src/judge.ts judgeSettingsSchema (limits are 站长 settings, PLUS has its own); apps/api/src/balance/plus-features.ts
      {
        id: "q-deploy",
        q: "怎么部署和开放，有次数限制吗？",
        a: (
          <>
            <p>
              在判定器广场点<HelpLink to="/judges/new">“自己写一个”</HelpLink>
              ，起个名字，贴上 judge.js 和
              tests.json，点“部署并跑测试”。测试全过以后，在它的判定器页点“用它发红包”，或者发红包时在第
              2 步从判定器广场的“我的”里挑它。
            </p>
            <p>
              每人每天能部署几次新版本、开放几个代码判定红包，都有上限；部署时页面上写着今天还能部署几次。只改测试再跑、换回部署过的版本，都不算次数。
            </p>
            <p>开放以后，这个红包一直用开放时的那一版判定器。</p>
          </>
        ),
      },
      // source: views/judge-view.tsx codePublicOptions (结束后公开 default, 一直公开 one-way); help-code-view.tsx 测试 (不公开), #params (revealAtEnd, 密钥); hongbao/code-section.tsx
      {
        id: "q-code-public",
        q: "别人能看到我的代码吗？",
        a: (
          <>
            <p>
              开放时默认只公布代码的指纹，红包结束后公开代码，谁都能核对没有换过。在判定器页点“编辑”，“代码公开”可以改成“一直公开”，改了就改不回来。tests.json
              不公开。
            </p>
            <p>
              参数分三种：普通参数开放时就列在红包页上；标了“结束后公开”的（revealAtEnd），开放时只公布它们的封存值，结束后再公开；密钥参数连判定器的代码也读不到，永远不公开。见
              <HelpLink to="/help/code#params">参数</HelpLink>。
            </p>
          </>
        ),
      },
      // source: views/judge-view.tsx SquareSettings, standingOf, 撤回; views/judges-view.tsx (开放过红包以后就在这里); help-code-view.tsx 怎么开始 6
      {
        id: "q-square",
        q: "怎么上判定器广场？",
        a: (
          <>
            <p>
              在自己的判定器页点“编辑”，打开“加入判定器广场”。加入后代码一直公开，改不回来，别人能看代码、用它发红包；“允许站长选入精选”默认打开，署名保留。
            </p>
            <p>
              用它开放过一个红包以后，它才出现在广场的“大家做的”里。之后再部署新版本，别人照样用原来那一版，你用新版本开放一个红包后自动换过去（站长固定在某一版的精选不换）；不想要的新版本可以在判定器页点“编辑”撤回。
            </p>
          </>
        ),
      },
      // source: help-page-view.tsx #embed; packages/contracts/src/page-url.ts pageUrlProblem
      {
        id: "q-embed-blocked",
        q: "网页嵌不进红包页怎么办？",
        a: (
          <>
            <p>
              多半是你的网站不许别的网站嵌入。在网页的返回头里用{" "}
              <Code>frame-ancestors</Code> 允许红包站，并且不要发{" "}
              <Code>X-Frame-Options</Code>，写法见
              <HelpLink to="/help/page#embed">允许红包站嵌入</HelpLink>
              。发红包时填好地址、离开输入框，表单会替你检查一次。
            </p>
            <p>
              地址要是 https 开头、不带端口的完整域名，不能是 IP、linux.do
              和红包站自己的地址。Vercel 的预览部署要登录才能看，Cloudflare Drop
              拖上去的页面要先认领，不然都嵌不进来。
            </p>
          </>
        ),
      },
      // source: help-page-view.tsx #identity (hb.ready 昵称, hb.identity 令牌, 第一次会问), #login; help-code-view.tsx #network (X-Hb-Token)
      {
        id: "q-who",
        q: "网页怎么知道是谁在玩？",
        a: (
          <>
            <p>
              只在网页里显示名字，用 <Code>hb.ready()</Code>{" "}
              给的昵称就够了，不过它能被伪造。后端要确认是谁时，网页调{" "}
              <Code>hb.identity()</Code>{" "}
              向红包站要一个签名的身份令牌，交给后端验证，里面有领取者的 LINUX
              DO 数字 ID
              和红包编号。同一个红包里第一次要令牌时，红包页会先问领取者一次。
            </p>
            <p>
              详见<HelpLink to="/help/page#identity">认出看的人</HelpLink>
              ；网站本来就有登录的，也可以
              <HelpLink to="/help/page#login">沿用网站自己的登录</HelpLink>
              。判定器联网发出的请求带的是另一种令牌 X-Hb-Token，见
              <HelpLink to="/help/code#network">联网</HelpLink>。
            </p>
          </>
        ),
      },
      // source: kit/AGENTS.md 选做法, 后端的结果怎么交给判定器, 自有后端; SKILL.md 要点 6、9
      {
        id: "q-backend",
        q: "要不要自己的后端，它怎么发钱？",
        a: (
          <>
            <p>
              多数玩法不用。每个人的进度、手牌、剩几次，红包站都替你存着，按人分开，见
              <HelpLink to="/help/code#player">每个人自己的数据</HelpLink>
              ；大家都看的放在
              <HelpLink to="/help/code#public-view">公开数据</HelpLink>里。
            </p>
            <p>
              要调
              AI、题库、存档，或者做要动画、实时操作、一局好几步的游戏，才要自己的服务。钱只由判定器发，服务算出的结果有三种办法交给它：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <b className={label}>判定器去问</b>
                ：有人提交、到了时间或者红包结束时，判定器联网问你的服务。见
                <HelpLink to="/help/code#network">联网</HelpLink>。
              </li>
              <li>
                <b className={label}>网页交凭证</b>
                ：服务签一张“这个人得了多少”，网页替玩家交上去，判定器核对签名。人多的游戏用这种。
              </li>
              <li>
                <b className={label}>服务推送</b>
                ：比赛有了结果、玩家关了网页，服务直接告诉红包站，判定器核对后发钱。见
                <HelpLink to="/help/code#push">后端推送</HelpLink>。
              </li>
            </ul>
            <p>
              三种能一起用，例子是
              <OutLink href={`${KIT_URL}/examples/game-service`}>
                翻牌配对
              </OutLink>
              。更多做法见开发包 AGENTS.md 的
              <OutLink href={`${KIT_AGENTS_PAGE_URL}#自有后端`}>
                “自有后端”
              </OutLink>
              和
              <OutLink href={`${KIT_AGENTS_PAGE_URL}#做游戏的经验`}>
                “做游戏的经验”
              </OutLink>
              。
            </p>
          </>
        ),
      },
      // source: help-code-view.tsx 出错和限制, #network, #params; kit/runtime/network.mjs NETWORK_LIMITS; kit/runtime/params.mjs PARAM_LIMITS; @hb/contracts JUDGE_LIMITS; apps/api/src/judge/sandbox.ts CPU_MS
      {
        id: "q-limits",
        q: "判定器有哪些限制？",
        a: (
          <ul className="grid gap-1.5">
            <li>
              <b className={label}>计算</b>：每次参加、提交 CPU 最多 50
              毫秒，到时间执行的、结束时执行的最多 200
              毫秒，等联网的时间不算在内。
            </li>
            <li>
              <b className={label}>代码</b>：只有一个 judge.js 文件，最大{" "}
              {JUDGE_LIMITS.codeBytes / 1024} KB；不能用 npm 包，Node
              模块只能用文档里列出的几个。
            </li>
            <li>
              <b className={label}>联网</b>：要在代码里先列出能请求的地址，最多{" "}
              {NETWORK_LIMITS.entries} 个；每次执行最多{" "}
              {NETWORK_LIMITS.requests} 个请求，一共最多等{" "}
              {NETWORK_LIMITS.judgmentMs / 1000} 秒。见
              <HelpLink to="/help/code#network">联网</HelpLink>。
            </li>
            <li>
              <b className={label}>参数</b>：最多 {PARAM_LIMITS.params}{" "}
              项，红包作者发红包时填。见
              <HelpLink to="/help/code#params">参数</HelpLink>。
            </li>
            <li>
              <b className={label}>时间</b>：定时都取整到分钟，最快 1
              分钟以后，到截止时间或更晚的不执行。
            </li>
            <li>
              <b className={label}>人数</b>：到时间执行一次最多改{" "}
              {HOOK_LIMITS.people} 人，红包结束时最多改 {HOOK_LIMITS.endPeople}{" "}
              人。
            </li>
            <li>
              <b className={label}>出错</b>
              ：抛错、超时、返回不对都算出错，这一次什么都不改。提交连续出错 5
              次，或者到时间执行时出错，红包暂停领取，不会自己恢复。见
              <HelpLink to="/help/code#errors">出错和限制</HelpLink>。
            </li>
          </ul>
        ),
      },
    ],
  },
];
