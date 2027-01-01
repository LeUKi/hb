import { JUDGE_LIMITS } from "@hb/contracts";
import type { ReactNode } from "react";
// The sizes come from the runtime itself: this page once said 64 KB while
// the runtime refused past 16 KB (sweep 2026-11-21).
import { HOOK_LIMITS } from "../../../../../kit/runtime/hooks.mjs";
import { LIMITS } from "../../../../../kit/runtime/verdict.mjs";
import { KIT_AGENTS_PAGE_URL, KIT_URL } from "../../lib/judge";
import {
  END_EXAMPLE,
  manualExamples,
  PARAMS_EXAMPLE,
  ROUNDS_EXAMPLE,
} from "../help/code-examples";
import { codePrompt, MODULES } from "../help/code-prompt";
import { HelpFrame } from "../help/help-doc";
import { PageHeader, PageSection, Panel } from "../page/page";
import { Code } from "../ui/code";
import { Block, Fields } from "./help-api-view";
import { StartLink } from "./help-start-view";

// /help/code: how judge.js is written (docs/judge-hooks-design.md), the
// manual (kit/AGENTS.md) in short and in its order: the functions, what they
// get and give, the 红包's life, what reaches outside, then tests. judge() is
// kept to one section at the end, for those with one to look after. Where a
// game starts is /help/start.

const KB = 1024;

/** A section of AGENTS.md, by GitHub's anchor for its heading. */
const manual = (anchor: string) => `${KIT_AGENTS_PAGE_URL}#${anchor}`;

/** Words with their `code` and their [links](#there) in place. */
function Rich({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`|\[[^\]]+\]\([^)\s]+\))/).map((piece, index) => {
    // Pieces only ever come in this order.
    const key = `${index}`;
    if (piece.startsWith("`"))
      return <Code key={key}>{piece.slice(1, -1)}</Code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(piece);
    if (!link) return piece;
    const [, label, href = ""] = link;
    const out = href.startsWith("https://");
    return (
      <a
        key={key}
        href={href}
        {...(out && { target: "_blank", rel: "noreferrer" })}
        className="text-accent-ink hover:underline"
      >
        {label}
        {out && " ↗"}
      </a>
    );
  });
}

const fields = (items: [name: string, note: string][]) => (
  <Fields
    items={items.map(([name, note]) => ({ name, note: <Rich text={note} /> }))}
  />
);

const lines = (items: string[]) => (
  <Panel className="grid gap-1.5 px-4 py-3 text-sm text-ink-2 [&_code]:whitespace-normal [&_code]:[overflow-wrap:anywhere]">
    {items.map((item) => (
      <p key={item}>
        <Rich text={item} />
      </p>
    ))}
  </Panel>
);

export function HelpCodeView() {
  return (
    <HelpFrame>
      <PageHeader
        back={{ label: "帮助", href: "/help" }}
        title="代码判定红包 · 开发文档"
        actions={<StartLink />}
        description="写一段代码，决定谁领多少。登录就能发；代码在红包站的沙箱里执行，开放时公布指纹，结束后公开代码。"
      />
      <PageSection
        id="ai"
        title="给 AI 的说明"
        description="整段复制给聊天 AI，把最后一行换成你的玩法。它写出的 judge.js 和 tests.json，先在本地开发包里跑测试，再贴到“自己写一个”里部署。"
      >
        <Block label="提示词" code={codePrompt(window.location.origin)} wrap />
      </PageSection>
      <PageSection id="start" title="怎么开始">
        {lines([
          "1. 先把玩法想清楚：人来了先做什么、钱什么时候给、结束时剩下的给谁。照[“做一个玩法”](/help/start)走一遍，就知道要写下面哪几个函数。",
          `2. 取[本地开发包](${KIT_URL})：运行 \`npx degit LeUKi/hb/kit 我的红包\`，或者下载仓库的压缩包、取出 \`kit\` 目录；进去运行 \`npm install\`（要 Node.js 22 或更新）。`,
          `3. 在里面改 \`judge.js\`、\`tests.json\` 和 \`simulate.json\`（模板就是一个能跑通的玩法，更多的在 [examples](${KIT_URL}/examples)）。运行 \`npm test\` 跑测试，看每条的结果和 \`console\` 输出；\`npm run simulate\` 照 \`simulate.json\` 让几个人从开放玩到结束，看钱怎么发出去。`,
          "4. 运行 `npm run check`：照网站的规则查一遍，最后写“可以去网站部署了”再往下。",
          "5. 在判定器广场点[“自己写一个”](/judges/new)，起个名字，贴上 judge.js 和 tests.json，点“部署并跑测试”：把这一版代码做成判定器，在线上跑你的测试。部署新版本才算次数，每人每天有限；只改测试再跑、换回部署过的版本都不算。也能用个人令牌从命令行部署，见[个人令牌的“写判定器”](/help/token#judges)。",
          "6. 测试全过就能用它发红包：在它的判定器页点“用它发红包”，或者发红包时在第 2 步从判定器广场的“我的”里挑它。开放用的就是那一版；开放后代码、测试和提示都不能改；结束后所有人都能看到代码。先开一个小红包，和朋友从参加到发钱走完一遍。",
          "7. 判定器在广场里时，部署了新版本，别人照样用原来那一版，你用新版本开放一个红包后自动换过去（站长固定在某一版的精选不换）；不想要的新版本可以在判定器页点“编辑”撤回（只能撤回最新的一版）。",
        ])}
      </PageSection>
      <PageSection
        id="events"
        title="九个函数"
        description={
          <>
            发生一件事，红包站就执行 judge.js
            里对应的那个函数。写了哪个，就收哪种事；没写的不执行。onUserJoin 和
            onUserSubmit 至少写一个。每个都是 <Code>(input, tools)</Code>
            ，可以是 async，返回同一种格式。
          </>
        }
      >
        <Block label="judge.js" code={manualExamples.最短的一份} />
        {fields([
          [
            "onHongbaoOpen",
            "红包开放，只有一次：准备题目、藏答案、定下第一次的时间。还没有人，不能写 `players` 和 `end`；不能联网；出错红包就开放不了，草稿留着",
          ],
          [
            "onUserJoin",
            "有人参加：点「开」就是，不用输入，每人一次。见[参加](#join)。一句口令就领完的玩法不用写它",
          ],
          [
            "onUserSubmit",
            "有人提交：手动输入的和附带网页代为提交的都是。没写 `onUserJoin` 时，第一次提交就算参加",
          ],
          [
            "onHongbaoTimer",
            "给整个红包定的时间到了：揭晓、开下一回合。见[定时](#wake)",
          ],
          ["onUserTimer", "给某个人定的时间到了：倒数到了就扣、发补给。同上"],
          ["onHongbaoRaise", "有人往奖池里加注。见[有人加注](#raise)"],
          [
            "onBackendUserEvent",
            "你的后端替参加过的人提交一条。见[后端推送](#push)",
          ],
          ["onBackendEvent", "你的后端推送一件关于整个红包的事。同上"],
          [
            "onHongbaoEnd",
            "到截止时间，或者红包作者提前结束，结算以前执行一次：把剩下的分掉。见[红包结束时](#end)",
          ],
        ])}
      </PageSection>
      <PageSection
        id="submission"
        title="收到什么"
        description="金额都是整数，单位是分（0.01）；时间都是毫秒。前五样每个函数都有。"
      >
        {fields([
          [
            "now",
            "执行的时间；代码里 `Date.now()`、`new Date()` 都是它。定时执行的，是开始执行的那个整分钟，网站停过机时会比定的时间晚",
          ],
          [
            "params",
            "发红包的人填的参数，没声明参数时是 `{}`。见[参数](#params)",
          ],
          [
            "hongbao",
            "`title`、`total`（总奖池，含加注的）、`raised`（其中加注来的，没有是 0）、`unclaimed`（奖池里还没被占的：总奖池减去已经结算的，再减去大家的待结算）、`openedAt`、`endsAt`，还有 `unit`、`step`、`points`（是什么积分、最小单位多大，给三方积分红包用）",
          ],
          [
            "state",
            "代码上次存的 JSON，整个红包共用一份，最开始是 `null`。每次执行可能在不同的沙箱里，要记的放这里，别用全局变量",
          ],
          [
            "claims",
            "已经结算、领到钱的人，按结算的先后：`{ user, amount, input, at }`。结算 0 的不在里面",
          ],
          [
            "player",
            "参加、提交的这个人：`id`（LINUX DO 数字 ID，认人都用它）、`username`、`name`（昵称，能重名）、`avatar`（没有时 null）、`level`（信任等级 0–4，没有时 null）、`attempts`（这一次以前提交过几次，出错不算；写了 `onUserJoin` 的，参加算第 1 次）、`pending`（待结算）、`state`（代码给这个人存的，最开始 null）",
          ],
          [
            "players",
            "参加过、还没结算的所有人，按参加的先后，每一项和 `player` 一样。定时、加注、后端事件和红包结束时有；处理提交时只有 `player`，读不到别人的",
          ],
          [
            "input",
            `提交的内容，一行：已去掉首尾空白，1–${JUDGE_LIMITS.inputCharacters} 个字，区分大小写，符号都算。粘贴的多行文字，每处换行（连同两边的空格）换成了一个空格`,
          ],
          [
            "param",
            "从哪个链接来的：链接后面 `?p=` 的值，没有时 null。谁都能改链接，只当线索",
          ],
          [
            "source",
            '从哪里提交的：`"viewer"` 是浏览器，`"token"` 是个人令牌，`"backend"` 是你的后端',
          ],
        ])}
      </PageSection>
      <PageSection
        id="return"
        title="返回什么"
        description="都可以不写，没写的不变；什么都不改就返回 {}。"
      >
        {fields([
          [
            "players",
            "要改的人，每人最多一项，提交的人自己也写在这里：`{ id, add, settle, state, view, param, message, notify, last, timers, reminders, announce }`，只有 `id` 必须写。只能写参加过、还没结算的人，写别人算出错",
          ],
          [
            "add",
            "给这个人加多少，整数分，可以是负数；实际加上多少见[待结算和结算](#settle)",
          ],
          [
            "settle",
            "`true` 就现在给这个人结算（可以和 `add` 一起写），之后不能再提交",
          ],
          [
            "message",
            `给这个人的一句话，纯文字：参加和提交时最多 ${HOOK_LIMITS.messageCharacters} 个字，别的函数最多 ${HOOK_LIMITS.longMessageCharacters} 个字。换行和连续空白会合成一个空格`,
          ],
          [
            "state、view",
            "写在某个人那一项里，是[这个人自己的](#player)；写在最外层，是[整个红包的](#public-view)。写了就整个换掉",
          ],
          [
            "announce",
            `一条动态，写在某个人那一项里，最多 100 个字。处理参加和提交时只有本人那一项能写，别的函数一次最多写进 ${HOOK_LIMITS.announces} 条，后面的丢掉`,
          ],
          [
            "timer、timers",
            "下一次什么时候执行，见[定时、微通知和提醒](#wake)；`notify`、`last`、`notices`、`reminders` 也在那一节",
          ],
          ["reveal", "先公开表格的前几行，见[先公开前几行](#reveal)"],
          [
            "end",
            "`true` 就在这次执行完结束红包，还没结算的人一起结算。红包页写“判定器结束了这个红包”",
          ],
          [
            "refuse",
            '只有 `onUserJoin` 能写：`{ refuse: "人满了" }`，不让进，不算出错',
          ],
          [
            "retryAfter",
            "只有 `onHongbaoEnd` 能写，见[红包结束时](#end)。写了这两样就不写别的",
          ],
        ])}
      </PageSection>
      <PageSection
        id="settle"
        title="待结算和结算"
        description="每个人在一个红包里最后只结算一次。每次执行，代码说给谁加或减多少；代码说“结算”或者红包结束时，把这个人那时的待结算一次发出去。没有份数，只有总奖池。"
      >
        <Block label="judge.js" code={manualExamples.每人三次} />
        {fields([
          [
            "待结算",
            "每个人从 0 开始，在 `player.pending`。扣到 0 为止，结算前什么都不发，所以不会把发出去的扣回来；加的合起来不超过 `hongbao.unclaimed`，超出的部分加不上。扣掉的部分回到奖池，别人还能赢",
          ],
          [
            "先扣后加",
            "同一次返回里，先算扣的，再算加的，不管写在前面还是后面。从小明那里扣下的，同一次就能加给小红",
          ],
          [
            "每人上限",
            "用 LDC 商户直发的红包，每人的待结算最多 800 LDC（发红包时打开“单份可以超过 800 LDC”是 2,000），超出的部分加不上。🐟额和三方积分红包没有这个上限",
          ],
          [
            "结算",
            "每人只有一次，金额是那时的待结算；是 0 就不发。结算过的人和领取范围以外的人走不到代码。你自己也能玩，结算时不付款，这部分留在奖池。规则里该结束的时候（机会用完、牌打完）写 `settle: true`，不然玩的人一直只看到待结算",
          ],
          [
            "红包结束",
            "这几种时候红包结束：奖池占满（`hongbao.unclaimed` 变成 0）的那一刻、到截止时间、代码写 `end`、发红包的人提前结束。还没结算的人由红包站一起结算，都结算完，未发放的部分照提前结束的规则退回",
          ],
          [
            "谁看得到",
            "玩的人只看得到自己的待结算；名单只写领到多少。想要比分榜，用[公开数据](#public-view)自己做",
          ],
          [
            "频率",
            "平台自带的尝试间隔先生效，代码不能取消或放宽，只能定得更严，比如在这个人的 `state` 里记上次提交的时间",
          ],
        ])}
      </PageSection>
      <PageSection
        id="player"
        title="每个人自己的数据"
        description="写在 players 里这个人那一项。写了哪样就整个换掉哪样，不写不变；view、param 写 null 是清空。"
      >
        {fields([
          [
            "state",
            "代码给这个人存的，最大 4 KB、最多嵌套 100 层，只有代码看得到，下次在 `player.state` 里收到。适合记还剩几次机会、这回合选了什么",
          ],
          [
            "view",
            "只给这个人看的 `{ summary, data }`：`summary` 最多 200 个字，显示在红包页“我的结果”上面，红包结束以后也还在；`data` 是任意 JSON，最大 4 KB，给附带网页用，放手牌、题目。只写不读：以后要用的也放进 `state`",
          ],
          [
            "param",
            "这个人分享红包时链接后面带的 ?p=，1–64 个字母、数字、- 或 _。别人从这个链接打开再参加、提交，收到的 `param` 就是它，拉人来玩的玩法（帮砍、拼车）用它。红包站不记谁带来了谁，要记就记在代码的状态里",
          ],
          [
            "谁看得到",
            "`state` 和 `view` 别人看不到；`param` 在分享出去的链接里，拿到链接的人都看得到。发红包的人在下载的完整记录里三样都看得到",
          ],
        ])}
      </PageSection>
      <PageSection
        id="others"
        title="一次改到好几个人"
        description={`拼桌、转给别人、淘汰对手，就在 players 里多写几项。处理参加和提交时，除了本人最多再写 ${HOOK_LIMITS.others} 个人；别的函数一次最多 ${HOOK_LIMITS.people} 人，红包结束时 ${HOOK_LIMITS.endPeople} 人。`}
      >
        <Block label="judge.js" code={manualExamples.两人一桌} />
        {fields([
          [
            "别人的数据",
            "处理提交时读不到别人的 `state`：要互相看的东西（比如几家的手牌、谁在等人）放在共用的 `state` 里",
          ],
          [
            "让人选人",
            "投票、送礼、指定对手：附带网页用 `hb.people()` 拿参加过的人的 id、昵称和头像，点了谁就提交谁的 id",
          ],
        ])}
      </PageSection>
      <PageSection
        id="public-view"
        title="公开数据和动态"
        description="让所有人看到红包现在是什么样，比如安全区间、刮开了哪些格子、谁猜了什么。秘密放在 state 里，只有代码看得到。"
      >
        <Block label="judge.js" code={manualExamples.藏一颗炸弹} />
        {fields([
          [
            "view",
            `\`{ summary, data }\`：\`summary\` 是一句话，最多 200 个字，显示在红包页的“红包状态”里；\`data\` 是任意 JSON，最大 ${LIMITS.viewBytes / KB} KB、最多嵌套 100 层，给附带网页用。写了就整个换掉，不写不变，\`null\` 是清空。没登录的人也看得到：放进 view 的就是公开的`,
          ],
          [
            "state",
            `整个红包共用的数据，最大 ${JUDGE_LIMITS.stateBytes / KB} KB、最多嵌套 100 层，只有代码看得到`,
          ],
          [
            "announce",
            `红包页的“动态”里最新的在上面，红包站在前面写上这个人的头像和昵称，代码冒充不了别人，也不用再写是谁。参加和提交时只有本人那一项能写；别的函数一次最多写进 ${HOOK_LIMITS.announces} 条，按 \`players\` 里写的先后，后面的丢掉，不算出错，加的钱和发的话照样记。几十个人可能同一分钟到期的，把值得大家看的排在前面`,
          ],
          [
            "最开始的",
            "由 `onHongbaoOpen` 写；不写它，就是没有公开数据，`state` 是 null。它里面的随机数来自开放时封存的种子，结束后能核对",
          ],
        ])}
      </PageSection>
      <PageSection id="join" title="参加：onUserJoin">
        {fields([
          [
            "写了它",
            "没参加过的人点「开」就参加，不用输入，参加过才能提交。没参加就提交的，红包站请对方先参加，不执行代码。预留微通知、人机验证、领取范围都在参加这一步查",
          ],
          [
            "不让进",
            '返回 `{ refuse: "人满了" }`，原因最多 100 个字，对方看得到，不进名单，不算出错',
          ],
          [
            "几个人",
            `靠一次定时给所有人发钱的玩法，一次最多写 ${HOOK_LIMITS.people} 人，在这里用 \`state\` 数着人数，满了就拒绝。几个人同时点也是一次接一次算的，后一次一定拿得到前一次写完的 \`state\`，不会数错。写了 \`onHongbaoEnd\` 的红包，参加满 ${HOOK_LIMITS.endPeople} 人就不再收新人`,
          ],
          [
            "锁住输入框",
            "只在网页里玩的，`meta` 里写 `pageOnly: true`（要同时有 `page`）：点「开」直接打开附带网页，红包页上没有输入框，参加由网页调 `hb.join()`。见[附带网页 · 接入说明](/help/page)",
          ],
        ])}
      </PageSection>
      <PageSection
        id="wake"
        title="定时、微通知和提醒"
        description="到了定好的时间，红包站自己执行代码，没有人提交也执行：揭晓、扣分、用私信叫大家回来。"
      >
        <Block label="judge.js" code={ROUNDS_EXAMPLE} />
        {fields([
          [
            "timer",
            "整个红包的定时，写在最外层：到时间执行 `onHongbaoTimer`，同时只有一个。再写一次就是改时间，`null` 是取消。除了 `onHongbaoEnd`，哪个函数都能写",
          ],
          [
            "timers",
            `某个人的定时，写在这个人那一项：\`timers: { hold: now + 600_000 }\`，到时间执行 \`onUserTimer\`，收到 \`timers: [{ player, due }]\`，同一分钟到期的合成一次。每人最多 ${HOOK_LIMITS.timers} 个在等，名字自己起，只能用字母、数字、- 和 _；结算了，定时一起取消。例子：[烫手山芋](${KIT_URL}/examples/hot-potato)`,
          ],
          [
            "时间",
            "都往后取到整分钟，最快 1 分钟以后：12:03:20 写“10 分钟后”，12:14 执行。到截止时间或更晚的不执行，也不报错，收尾的事写在 `onHongbaoEnd` 里。写了定时就要导出对应的函数。到点以前收下的提交先判，正好到点或更晚的排在定时后面",
          ],
          [
            "快到点先提醒",
            "同时定两个：`timers: { warn: dieAt - 600_000, die: dieAt }`。`onUserTimer` 里看 `due` 的 `key`，是 `warn` 就写 `notify: true`，是 `die` 才扣钱；对方按时来了，两个一起改成新的时间",
          ],
          [
            "晚了",
            "网站停过机，定时会执行得比定的晚，那段时间大家也交不了。`now` 比 `due` 的 `at` 晚了好几分钟的，先补几分钟，别直接扣",
          ],
          [
            "notify、last",
            "微通知：某个人那一项写 `notify: true`，`message` 就同时用社区私信发给这个人，用掉对方给这个红包预留的 1 条。`last: true` 是以后不再通知了（比如出局了），没用上的会恢复可用",
          ],
          [
            "notices",
            `以后新来的人参加时要先预留几条（0–${LIMITS.notices}），写在最外层，从 \`onHongbaoOpen\` 起哪个函数都能改。还会通知几次就写几条，不能再加入了写 0。条数不够的人参加不了，所以能少就少；次数说不准的写 2–3，用完了就不发，不算出错，玩家能在红包页上再加`,
          ],
          [
            "reminders",
            `提醒：某个人那一项写 \`reminders: [{ key, at, title, message }]\`，到时间只发一条私信，不执行代码。要玩家自己在附带网页上打开才会发，每打开一条用掉 1 条微通知；每人最多 ${HOOK_LIMITS.reminders} 条，每次写都整个换掉。网页用 \`hb.reminders()\` 列出来，\`hb.remind(key, on)\` 开关`,
          ],
          [
            "私信怎么写",
            "先写这个人怎么样了（“你选对了，加 0.50。”），再写几点以前要做什么，最后写结果。私信前面有“@红包作者 的红包：”，整条最多 200 个字，多的从后面截掉，自己写的留在 170 个字左右。红包的网址由红包站写在下面",
          ],
          [
            "出错",
            "定时执行时抛错、返回不对，红包马上暂停领取，恢复不了，所以每种情况都写测试",
          ],
        ])}
      </PageSection>
      <PageSection id="reveal" title="先公开前几行、结束前保密">
        {fields([
          [
            "reveal",
            "`{ rounds: 2 }`：结束后公开的表格或列表 `rounds`，现在就公开前 2 行，只能越来越多。每回合的题目、时间写在一张表里，一回合一行，到那回合才公开。红包页的参数里看得到，附带网页从 `hb.ready()` 的 `hongbao.params.rounds` 读",
          ],
          [
            "meta.sealed",
            "`meta` 里写 `sealed: true`：红包结束以前，红包站不给红包作者看大家提交了什么，红包作者自己也能参加。这时不能联网、不能有后端，`meta.page` 要写死网址；谁选了什么，代码也别写进 `view` 和 `announce`",
          ],
        ])}
      </PageSection>
      <PageSection
        id="end"
        title="红包结束时：onHongbaoEnd"
        description="到了截止时间，或者红包作者提前结束，红包站先不收新的提交，执行一次它，再给所有人结算。没回来的人也能在这里分到钱。"
      >
        <Block label="judge.js" code={END_EXAMPLE} />
        {fields([
          [
            "不执行的时候",
            "代码自己写 `end: true`、奖池正好分完、因为出错暂停以后结束、被站长停用的，不执行它",
          ],
          [
            "报错",
            "不会再来一次，红包站按已经记好的待结算发钱。所以任何时候的待结算，都要能直接发出去，别平时多记、等结束时再扣",
          ],
          [
            "联网失败",
            "接住它，返回 `{ retryAfter: 30 }`，30 秒后再执行一次（能写 5–60 秒，从第一次起 3 分钟以内有效）。过了以后 `canRetry` 是 false，这时给每个人写清楚为什么没有加钱",
          ],
          [
            "提前结束",
            '没有人领到钱、也没有人有待结算时，红包作者才能提前结束（出错暂停的除外）。这时也执行它，`reason` 是 `"sender"`：照“剩下的平分”写的，会把整个奖池分给参加过的人，不退给红包作者。不想这样就返回 `{}`',
          ],
          [
            "另外收到",
            '`reason`：`"deadline"` 到了截止时间，`"sender"` 红包作者提前结束；`events`：后端推送来、没来得及执行的 `onBackendEvent` 事件',
          ],
          [
            "测试",
            "要有一条正常结束的；它联网的，还要有一条超时、一条返回 500 的，不然不能部署",
          ],
        ])}
      </PageSection>
      <PageSection
        id="raise"
        title="有人加注"
        description="🐟额红包开放以后，还能往奖池里加🐟。判定器要在 meta 里写 raise: true 才行；写了 onHongbaoRaise 的，不写也能加注。"
      >
        {fields([
          [
            "多数不用写",
            "`hongbao.total` 和 `hongbao.unclaimed` 会中途变大，其中加注来的是 `hongbao.raised`。每次都按这次拿到的数算，写 `raise: true` 就够了；别把总奖池记进 `state` 以后一直用它",
          ],
          [
            "onHongbaoRaise",
            "要做点什么（每人多 1 分钟、公布一下）才写：下一个整分钟执行，这一分钟里的几次合成一次，在 `raises: [{ id, username, amount, at }]` 里",
          ],
          ["公平", "加没加过注，不能影响一个人能不能领、领多少"],
        ])}
      </PageSection>
      <PageSection
        id="network"
        title="联网"
        description="可选：把提交交给你自己的接口判定，到时间去取结果，或者让你的服务器做运算。不导出 network 就不联网，fetch 会失败。"
      >
        <Block label="judge.js" code={manualExamples.提交时问后端} />
        {fields([
          [
            "network",
            '能请求的地址前缀，最多 3 个：https:// 加完整域名和路径，不带端口、? 和 #；不能是 IP、linux.do 和红包站。前缀 `https://a.com/api` 放行 /api、/api/x，不放行 /apix。你自己的后端写成 `{ url, token: true }`（见下面的“令牌”）；写 `{ param: "server" }` 是发红包的人在地址参数 server 里填的地址，比如自己部署的服务，开放时定下。写在代码里：开放后不能改，结束后跟代码一起公开',
          ],
          [
            "only",
            '只让哪几个函数联网：`{ url, token: true, only: ["onHongbaoEnd"] }`。提交时也联网的，要一个一个执行，同一个红包同时最多 3 个在判或在排，人多就慢。只有定时、结束才联网的，一定写上它',
          ],
          [
            "fetch()",
            "一次执行最多 3 个请求，只许 GET 和 POST，请求体最大 16 KB；单个请求 10 秒，返回最大 256 KB，不跟随跳转；一共最多 15 秒，不算进 CPU 时间。`onHongbaoOpen` 里不能联网",
          ],
          [
            "失败",
            "`fetch()` 抛 TypeError，信息以“联网失败：”开头，写明原因（不在白名单里、超时、返回太大……）。可以接住，自己回复；没接住就算出错。对方返回 4xx、5xx 不算失败，要看 `response.ok`",
          ],
          [
            "到时间去取",
            "写在 `onHongbaoTimer` 里：失败就返回一个新的 `timer`，过几分钟再来；没接住的只再试 5 次，还不行红包就暂停。重试会把请求再发一遍，你的服务要能重复收。离截止留 3 小时以上",
          ],
          [
            "令牌",
            `领的人可以绕过红包站直接请求你的接口，那样没有尝试间隔和人机验证。写了 \`token: true\`，红包站转发时加上请求头 X-Hb-Token，是红包站签的 JWT（ES256，1 分钟），内容是 iss（https://hb.lafi.sh/judge）、aud（对方的来源）、hongbao（红包编号）、sender（发红包的人的 LINUX DO 数字 ID）、judge 和 judgeVersion（判定器编号和第几版：别人写一个判定器也能请求你的接口，核对 judge 是你的才认）；公钥同附带网页的身份令牌（/api/page-identity/keys），接口只认验得过的请求。令牌里没有玩家，请求里的人是你的代码写进去的。发给 { param } 的请求也带它，写成字符串的地址（第三方服务）不带。怎么验见 AGENTS.md 的[“后端认人和读红包”](${manual("后端认人和读红包")})`,
          ],
          [
            "旧版",
            "开放过的红包一直跑开放时的那一版代码，也一直请求你的接口。改接口的返回，或者另做一个判定器共用这个接口时，旧代码发来的请求要照旧回答，不然那些红包会领不到：按 X-Hb-Token 里的 judge 和 judgeVersion 分出是哪一版",
          ],
          [
            "谁看得到",
            "红包皮上标“联网”，列出这些地址；领的人第一次提交前会看到提交可能发送到这些地址。你看得到每次的请求和返回（下载完整记录，能重放）；红包结束后，领的人能看到自己那几次提交时的返回内容，别在返回里放不想公开的东西",
          ],
        ])}
      </PageSection>
      <PageSection
        id="push"
        title="后端推送"
        description="可选：你的后端主动告诉红包站一件事，比如比赛有了结果、玩家关了网页要把分数交上来。红包站验过签名，执行对应的函数，钱照样由判定器发。"
      >
        {fields([
          [
            "backend",
            '`export const backend = "https://game.example.com"`，只写到域名；后端由发红包的人自己部署的，写 `{ param: "server" }`。红包页上会列出这个网址',
          ],
          [
            "onBackendUserEvent",
            "替参加过的人提交一条，收到的和 `onUserSubmit` 一样。规则也一样的，加一行 `export const onBackendUserEvent = onUserSubmit` 就行",
          ],
          [
            "onBackendEvent",
            `一件关于整个红包的事，收到 \`event: { id, type, at, data }\`，一次能改 ${HOOK_LIMITS.people} 人`,
          ],
          [
            "签名",
            `后端用自己的私钥给每个事件签名，公钥放在 \`/.well-known/hb-keys.json\`。签名、发送、等结果、重试的代码能直接拿去用：[examples/forum-guess](${KIT_URL}/examples/forum-guess)`,
          ],
          [
            "代码要查的",
            "红包站只查是谁发的，不查算得对不对。分数是不是整数、一个人最多能得多少，代码自己查；最好写每个人一共该得多少，代码只补差额，推送两次也不会多发",
          ],
          [
            "完整的规则",
            `推送的格式、每种返回该怎么办、换钥匙，见 AGENTS.md 的[“后端推送”](${manual("后端推送backend")})；一整套游戏的样例：[examples/game-service](${KIT_URL}/examples/game-service)`,
          ],
        ])}
      </PageSection>
      <PageSection
        id="params"
        title="参数"
        description="同一份代码发出不同的红包。代码声明要填什么，发红包的人在网站上填，每个函数都在 params 里收到。会变的东西（答案、范围、次数、几个人能领、题目）写成参数，别写死在代码里。"
      >
        <Block label="judge.js" code={PARAMS_EXAMPLE} />
        {fields([
          [
            "params",
            "最多 20 项，每项 `{ key, label, hint, guide, type, default, required, revealAtEnd }` 加上类型自己的限制。`key` 只用字母、数字和下划线；`label` 是表单上的名字，最多 20 个字；`hint` 是一句说明，最多 60 个字；`guide` 是一个 https 链接，显示“怎么填 ↗”；`required` 默认 true，`revealAtEnd` 默认 false",
          ],
          [
            "type",
            "`text` 单行文字（最多 200）；`textarea` 多行文字（最多 2000）；`integer` 整数（min、max、step）；`money` 金额，整数分（min 至少 1、max）；`time` 日期和时间，毫秒，精确到分钟；`switch` 开关；`choice` 选一个（options：2–20 个 `{ value, label, hint, set }`，选了某一项，set 把别的参数改成这些值）；`list` 一行一个（最多 100 行）；`table` 每行几格（columns：1–8 列，每列 text、textarea、integer、money 或 time，time 最多一列，最多 100 行）；`key` 密钥；`url` 地址",
          ],
          [
            "收到的",
            "网站按声明校验过：文字去掉了首尾空白；没填的选填项，开关是 false，列表和表格是 []，其他是 null。整份最大 16 KB",
          ],
          [
            "结束后公开",
            "`revealAtEnd: true`：红包进行中不公开，开放时只公布参数封存值，结束后和代码、种子一起公开，谁都能核对没换过。代码读得到它，回复里会不会透露它，要看代码怎么写。放答案、谜底",
          ],
          [
            "密钥",
            '`{ key, label, hint, type: "key", to, header, prefix, required }`：发红包的人自己填（比如 AI 服务的密钥），代码读不到，永远不公开，红包结束后删除。代码请求 to 开头的地址时，红包站把它加进请求头 header（默认 Authorization），值是 prefix（默认 "Bearer "）加密钥；to 要在 network 里。最多 3 项。领的人每提交一次就可能调一次服务，费用从发红包的人的密钥扣：限制每人能试几次',
          ],
          [
            "地址",
            `\`type: "url"\`：发红包的人填一个 https 地址，比如照你的部署说明在自己的 Cloudflare 账号部署的服务（费用归那个账号）。代码收到的以 / 结尾，用 \`new URL("api/x", params.server)\` 拼。公开，开放后不能改；最多 3 项。怎么搭见 AGENTS.md 的[“发红包的人自己部署的服务”](${manual("发红包的人自己部署的服务")})`,
          ],
          [
            "看情况显示",
            '`when: { param: "mode", is: ["fixed"] }`：前面一项选的是 is 里的值时才显示（跟着开关写 `is: true` 或 `false`）。藏起来的不用填，代码收到 null，红包页也不列',
          ],
          [
            "check(params, hongbao)",
            "可选：查几项合起来对不对，比如最小不能大于最大、奖池够不够每人 0.01。返回 `[{ key, message }]`（message 最多 100 个字），没问题返回 []。发红包的人填参数时边填边查，不能联网",
          ],
          [
            "explain(params, hongbao)",
            "可选：发红包的人边填边看的说明，把要自己算的写成算好的数。返回 `{ hints, warnings, summary }`：hints 是参数的 key 对一句话；warnings 是黄字提醒，不拦；summary 最多 3 行。每句最多 60 个字",
          ],
          [
            "form",
            `可选：参数在你自己的网页上填，写 \`{ page: "https://…/form" }\`。要排好多回合、想边填边看效果的才值得写，三五项参数用不着。写法见 AGENTS.md 的[“用网页填参数”](${manual("用网页填参数form")})`,
          ],
          [
            "hongbao",
            `可选：用它发的红包在“发多少”的默认值和范围，只能收窄网站的规则。\`total\` 是 \`{ min, max, default }\`；\`deadline\` 是默认截止时长 \`{ value, unit }\`，最长 90 天；\`prompt\` 是领取提示，最多 ${JUDGE_LIMITS.promptCharacters} 个字；\`pageAutoOpen\` 建议打开红包页时自动打开附带网页，带网页的都写上；\`title\`、\`note\` 是红包标题和说明的默认值，说明里 [文字](#附带网页) 是打开附带网页的按钮；\`humanCheck\` 建议打开领取前人机验证，默认别写`.replace(
              "[文字](#附带网页)",
              "`[文字](#附带网页)`",
            ),
          ],
          [
            "meta",
            "可选：`name`（最多 20 个字）和 `description`（最多 60 个字）；`page` 是带的[附带网页](/help/page)，用它发红包时替发红包的人填好；`pageOnly` 见[参加](#join)；`raise` 见[有人加注](#raise)；`sealed` 见[结束前保密](#reveal)。`points: true` 才能用在三方积分红包上（别的网站的积分）：这时所有金额都是多少个最小单位，给人看的金额用 `tools.money.format()`",
          ],
        ])}
      </PageSection>
      <PageSection
        id="tools"
        title="tools"
        description="全是同步的，本地和线上同一份实现。"
      >
        {fields([
          [
            "money",
            '按“奖池里还没被占的分成 n 份”算，已经领到钱的人算用掉的份，剩下最后一份时给全部：`even(n)` 平均（向下取整）；`lucky("double", n)` 拼手气，微信同款（二倍均值），`lucky("bounded", n)` 支付宝同款（均值上下 50%）；`format(2000)` 得 "20.00"。n 一定要写，最好做成参数',
          ],
          [
            "code",
            "`personal(key, parts, length?)` 个人口令（HMAC-SHA256 转 Crockford Base32，默认 10 位）；`totp(secret, options?)` 动态口令，兼容验证器 App；`window(seconds)` now 落在第几个时间段；`same(input, code)` 宽松比较（不分大小写，O=0、I/L=1，忽略空格和横线）",
          ],
          ["text", "`normalize(text)`：NFKC、去零宽字符、合并空白、转小写"],
          [
            "time",
            "`parts(timeZone?)`：now 的年月日时分秒和 weekday（1 是周一），默认 Asia/Shanghai",
          ],
        ])}
      </PageSection>
      <PageSection
        id="random"
        title="随机数"
        description="红包站开放时生成一个秘密种子，只公布它的封存值，结束后公开种子。同一个种子、同一个人、同一个第几次，本地和线上取出来的数一模一样。"
      >
        {fields([
          [
            "tools.random",
            "这一次执行的：同一个人每次提交拿到的都不同。`Math.random()` 也是它。领的人能靠反复提交来重新抽：如果回复能看出抽到了什么，就限制次数，或者改用 userRandom",
          ],
          [
            "tools.userRandom",
            "这个人固定的：提交几次都拿到同一组，适合“每人抽一次签”。只有 `onUserJoin`、`onUserSubmit`、`onBackendUserEvent` 里有",
          ],
          [
            "用法",
            "`next()`（[0, 1)）、`int(min, max)`（含两端）、`pick(items)`、`shuffle(items)`",
          ],
          [
            "真随机",
            "`crypto.getRandomValues` 能用，但重放对不上，部署时会提醒",
          ],
        ])}
      </PageSection>
      <PageSection id="allowed" title="能用和不能用的">
        {fields([
          [
            "Web 标准",
            "完整的 `crypto`、`Intl`、`TextEncoder`、`URL`、`atob`、`btoa` 等",
          ],
          [
            "Node 模块",
            `文件开头静态 import，带 \`node:\` 前缀：${MODULES.map((name) => `\`${name}\``).join("、")}`,
          ],
          [
            "不能用",
            "别的 Node 模块、npm 包、import 别的文件、动态 import()、require、caches。想用第三方库，把要用的部分放进 judge.js。联网要先导出 network",
          ],
          ["console", "线上丢弃，只在本地开发包里看得到"],
        ])}
      </PageSection>
      <PageSection id="errors" title="出错和限制">
        {fields([
          [
            "CPU",
            "参加和提交每次最多 50 毫秒，定时、加注、后端事件和红包结束时每次最多 200 毫秒，等联网的时间不算",
          ],
          [
            "大小",
            `代码最大 ${JUDGE_LIMITS.codeBytes / KB} KB；共用的 state ${JUDGE_LIMITS.stateBytes / KB} KB，公开数据的 data ${LIMITS.viewBytes / KB} KB，每个人的 state 和 view.data 各 4 KB；整个返回 1 MB`,
          ],
          [
            "什么算出错",
            "抛错、超时、返回不对：`add` 不是整数、写了没参加或已经结算的人、`message` 太长、`state` 转不成 JSON 或者超过大小。这一次什么都不改，你在出错记录里看得到原因",
          ],
          [
            "提交时出错",
            "领的人看到“判定器出错了，这次没有判定，可以再提交一次。”，不算提交过。连续出错 5 次，红包暂停领取；后端推送的也一起数，替玩家提交的一次推送里错几条都只算 1 次",
          ],
          [
            "定时出错",
            "马上暂停领取，因为没有人会再触发一次。超时，或者这一次发过联网请求的，先再试 5 次",
          ],
          ["结束时出错", "不暂停，按已经记好的待结算发钱"],
          [
            "暂停以后",
            "不会自己恢复，代码也改不了；红包作者可以提前结束，待结算照常发",
          ],
          [
            "提交次数",
            "平台不限，也不替代码拦人：要限次数就在 `player.state` 里自己数着，并在 `message` 里说清楚。做一次就加一次钱的（签到、喂养），记下上次的时间，没到时间不给，不然一个人反复提交就能把奖池刷空",
          ],
        ])}
      </PageSection>
      <PageSection
        id="rounds"
        title="回合制、能跨天的玩法"
        description={
          <Rich
            text={`几十到几百人，每回合每人交一次，到时间一起揭晓，隔一会儿或者隔天再来：投票、竞猜、淘汰赛。判定器自己就能做完，不用服务器。照着开发包的[限时竞猜](${KIT_URL}/examples/timed-guess)改，一步步的说明在 AGENTS.md 的[“回合制、能跨天的玩法”](${manual("回合制能跨天的玩法")})。`}
          />
        }
      >
        {fields([
          [
            "一局怎么走",
            "`onHongbaoOpen` 开始第 1 回合。`onUserSubmit` 记下每个人选了什么。到了时间，`onHongbaoTimer` 算输赢、加钱、告诉每个人结果，同时公开下一回合的题目。揭晓就是下一回合的开始，大家只用记一个时间",
          ],
          [
            "没揭晓的选择",
            "放在这个人自己的 `state` 里，连同是第几回合，揭晓时从 `players` 读。公开数据只写选了没有。上一回合的不用清：比一比回合数，不是这一回合的就当没来",
          ],
          [
            "时间",
            "两次揭晓至少隔 10 分钟，几百条私信要发好几分钟。最后一次揭晓到截止留 1 小时。一局最好在 7 天以内，再久，预留的微通知可能已经过期。这些用 `check` 拦住",
          ],
          [
            "晚了",
            "网站停过机，定时会执行得比定的晚，那段时间大家也交不了。晚得多，就先给大家补几分钟，再揭晓，并在 `view` 里写一句。没打完就到了截止时间的，在 `onHongbaoEnd` 里收尾",
          ],
          [
            "微通知要几条",
            "开始写一共几回合，揭晓以后写还剩几回合，不能再加入了写 0。一回合发一条，结果和下一题写在一起。回合很多的，只要最后一条，别的用 `reminders` 让玩家自己挑",
          ],
          [
            "奖金",
            "平分时向下取整，零头留给最终奖。一样多、没人来、剩下的人一起出局，都要想好钱归谁",
          ],
          [
            "几百人",
            `\`view.data\` 最大 ${LIMITS.viewBytes / KB} KB：一个人写成一小段文字，题目用 \`reveal\` 公开，名字和头像让网页用 \`hb.people()\` 拿。公开的东西没变，就别写 \`view\`。揭晓一次最多改 ${HOOK_LIMITS.people} 人，数着人数，满了不收`,
          ],
          [
            "附带网页",
            '用 `view.data` 里的时间和 `hb.now()` 倒数，数到 0 写“正在揭晓”，等 `hb.on("view")` 收到新的再换。玩家不想预留微通知，`hb.join()`、`hb.submit()` 的 reason 是 notices：没有参加，不是出错',
          ],
          [
            "更热闹",
            "网页可以连自己的后端，大家看得到谁在线、能扔表情。没揭晓的选择绝不发给它；输赢和钱只认判定器，后端连不上也照样能玩。它怎么知道是谁，见[认出看的人](/help/page#identity)",
          ],
        ])}
      </PageSection>
      <PageSection
        id="tests"
        title="测试"
        description={`tests.json 是一个对象，测试写在它的 tests 里。一条测试是一步，或者一串 steps，每一步写执行哪个函数。所有测试加起来最多执行 ${JUDGE_LIMITS.tests} 次（一步算一次）。测试只在部署时用来检查代码，不会公开。`}
      >
        <Block label="tests.json" code={manualExamples.最短的一份的测试} />
        {fields([
          [
            "一步",
            '`hook` 是执行哪个函数，不写就是 `onUserSubmit`；`who` 是名字，同一个名字是同一个人；提交的写 `input`。到了时间写 `{ "hook": "onHongbaoTimer" }` 或 `onUserTimer`，执行正在等的那一次，中间有到期的没写出来，这条就不通过；结束写 `{ "hook": "onHongbaoEnd" }`；后端的写 `event` 或 `who`、`input`。可选 `at`（默认上一步往后 1 分钟）、`level`、`param`、`fetch`',
          ],
          [
            "往下传",
            "共用的状态、每个人的待结算和数据、定时、奖池都像线上一样一步步往下传。已经结算的人、或者红包结束了还提交，这一步不通过",
          ],
          [
            "第一步以前",
            '写 `"open": true` 从刚开放开始，先执行 `onHongbaoOpen`；或者自己摆好 `state`、`timer`、`reveal`、`players`（参加过的人，名字对应 `{ pending, state, timers }`）、`claims`、`hongbao`、`now`。玩了很久以后的样子，就从那时摆起，不用一步步走过去。`onHongbaoOpen` 返回的写在 `expectOpen` 里比',
          ],
          [
            "默认",
            "2026-10-24 12:00（北京时间）；总奖池 10000（100.00），1 小时前开放、1 天后截止；还没人参加、状态 null、固定的种子",
          ],
          [
            "expect",
            "每一步都要有，里面写了才比，没有要比的写 `{}`。`player` 是参加或提交的这个人，`people` 按名字写别人；到了时间、加注、结束、`onBackendEvent` 这几步没有提交的人，只写 `people`。里面写哪个比哪个：`add`、`pending`（这次以后的待结算，结算以后是 0）、`settled`（结算的金额，还没结算写 null）、`message`、`state`、`view`、`notify`、`announce`、`timers`。最外层写 `state`、`view`、`timer`、`notices`、`reveal`（一共公开了几行）、`end`、`refuse`、`retryAfter`；`onHongbaoEnd` 那一步不写 `timer`、`notices`、`end`。`messageIncludes`、`stateIncludes`、`viewIncludes` 只比写了的部分",
          ],
          [
            "fetch",
            '联网的代码，写这一步的请求拿到的返回，最多 3 个：`{ url, method, status, json 或 text }`，或 `{ url, error: "timeout" }`（还有 "unreachable"、"too-big"）。有请求没写返回、写了没用上，都不通过。测试从不真的联网，`npm run simulate -- --live` 才从你自己的电脑真的发出去',
          ],
          [
            "参数",
            "顶层写 `params`，是每条测试默认用的一份；测试自己也能写，没写的项用 default。要覆盖几组不同的参数",
          ],
          [
            "加注和三方积分",
            '某一步写 `"raise": 500`，就是这一步以前有人加注了 500 分；写了 `onHongbaoRaise` 的，写成一步 `{ "hook": "onHongbaoRaise", "raises": [{ "who": "小李", "amount": 500 }] }`。三方积分红包在 `hongbao` 里写 `"points": { "name": "星星", "unit": "星星", "step": "1" }`，金额都是多少个最小单位',
          ],
          [
            "simulate.json",
            "给 `npm run simulate` 用：`hongbao`、`params`、`steps` 的写法和测试一样，没有 `expect`。到时间的定时自己执行，最后自己走到截止时间。模板里的那一份是模板玩法的，要换成你的，不然每一步都对不上",
          ],
          [
            "只能写",
            "线上可能出现的情况：时间在开放和截止之间；已领的加上大家的待结算要少于总奖池（占满了红包就结束了）；大小不超过上限。不然这条测试本身不通过",
          ],
        ])}
      </PageSection>
      <PageSection
        id="old"
        title="以前的写法（judge()）"
        description={
          <Rich
            text={`以前判定器只导出 \`judge()\`，要定时再加 \`wake()\`，开放时要做事再加 \`setup()\`。这种写法长期能用，已经部署的不用改；新的判定器别这样写。两种写法不能混在一份代码里。要改一个老判定器，看 AGENTS.md 的[“以前的写法”](${manual("以前的写法judge")})，例子是[少数决](${KIT_URL}/examples/minority)。`}
          />
        }
      >
        {fields([
          [
            "judge()",
            "换成 `onUserSubmit`：`submission.user` 和 `submission.player` 合成一个 `player`，返回里的 `add`、`settle`、`message`、`announce` 和 `player` 里的几样，写进 `players` 里本人那一项",
          ],
          ["others", "写进 `players` 里那几个人的项"],
          [
            "wake()",
            "换成 `onHongbaoTimer`，返回的 `wakeAt` 换成 `timer`。`wake()` 改不了每个人的 `state`，也不能只给一个人结算，`onHongbaoTimer` 都能",
          ],
          [
            "setup()",
            "换成 `onHongbaoOpen`，`params` 和 `hongbao` 都在 `input` 里",
          ],
          [
            "加减的先后",
            "`judge()` 是先本人、再按顺序加减别人；事件处理函数是所有人一起，先算扣的，再算加的",
          ],
          [
            "联网",
            "`judge()`、`wake()` 里返回最大 64 KB，不能写 `only`；事件处理函数是 256 KB",
          ],
          [
            "测试",
            '单次测试的 `user`、`setup: true`、`{ "wake": true }` 和 expect 里直接写的 `add`、`settled`，换成上面“测试”的写法',
          ],
        ])}
      </PageSection>
      <PageSection
        id="v4"
        title="从第四版改过来"
        description="更早按旧规则（有份数）写的判定器，网站上标“旧判定器”，要按现在的规则重新跑一遍测试才能发新红包；重新跑不算部署，不扣次数。已经开放的红包照开放时的规则跑完。测试不过，就照下面改，再部署新版本。"
      >
        {fields([
          [
            "代码",
            "`{ ok: true, amount }`、`{ ok: false }` 照旧能用。`even()`、`lucky()` 传上 n（以前的份数），最好做成参数；用 `hongbao.count`、`hongbao.remainingCount`、`share` 数份数的地方，换成自己的参数和 `hongbao.unclaimed`",
          ],
          ["导出的 hongbao", "删掉 count 和 minEach，`npm run check` 会提醒"],
          [
            "测试",
            "hongbao 里删掉 count 和 minEach；expect 里的 asked 换成 add，note 删掉；“最后一份发完剩下的”这类断言按新规则改：没有最后一份了，even(n) 分到第 n 个人时给全部",
          ],
        ])}
      </PageSection>
    </HelpFrame>
  );
}
