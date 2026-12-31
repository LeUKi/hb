import { JUDGE_LIMITS } from "@hb/contracts";
import type { ReactNode } from "react";
// view.data's size comes from the runtime itself: this page once said 64 KB
// while the runtime refused past 16 KB (sweep 2026-11-21).
import { LIMITS } from "../../../../../kit/runtime/verdict.mjs";
import { KIT_AGENTS_PAGE_URL, KIT_AGENTS_URL, KIT_URL } from "../../lib/judge";
import { approachLead, approachLines, keyPoints } from "../../lib/kit-guide";
import { HelpFrame } from "../help/help-doc";
import { PageHeader, PageSection, Panel } from "../page/page";
import { Code } from "../ui/code";
import { Block, Fields } from "./help-api-view";
import { StartLink } from "./help-start-view";

// /help/code: 代码判定红包's code protocol, fifth version, in words
// (docs/programmable-hongbao-design.md §4–5, docs/judge-page-design.md §2,
// docs/multi-prize-design.md §3; kit/AGENTS.md and kit/judge.d.ts say the
// same, the first in text, the second in types). Keep them together when any
// of them changes.

const MODULES = [
  "node:crypto",
  "node:buffer",
  "node:util",
  "node:zlib",
  "node:path",
  "node:querystring",
  "node:string_decoder",
  "node:assert",
  "node:url",
  "node:events",
];

/**
 * For a chat AI, whole: where everything is, the key points, the protocol
 * in one go, then the sender's own game. This page is drawn in the browser, so an agent
 * that fetches it reads nothing: AGENTS.md is its text.
 */
const aiPrompt = (
  origin: string,
) => `你要帮我写一个“代码判定红包”的判定代码 judge.js 和它的测试 tests.json（lafish的红包站，代码协议第五版）。

资料（下面的规则是摘要，细节以这些为准）：
- 本地开发包：${KIT_URL} ，用 npx degit LeUKi/hb/kit 我的红包 取到本地，里面有能跑通的模板、npm test 和 npm run check。
- 开发包里写给 AI 的完整说明 AGENTS.md（纯文本，能直接读）：${KIT_AGENTS_URL}
- 开发文档：${origin}/help/code （网页要用浏览器打开，直接抓取读不到内容）
- 附带网页、认人和自有后端的做法：AGENTS.md 的“选做法”“带网页的玩法”“后端认人和读红包”“自有后端”“发红包的人自己部署的服务”“热闹的玩法”“回合制、能跨天的玩法”“事件处理函数”“中大型游戏”“做游戏的经验”，接入说明 ${origin}/help/page

要点（先读）：
${keyPoints}

选做法。${approachLead}
${approachLines}

谁信谁：网页发来的请求验 hb.identity() 的令牌（iss ${origin}），判定器发来的请求验 X-Hb-Token（iss ${origin}/judge），两种同一把公钥 ${origin}/api/page-identity/keys，都带 hongbao、sender（发红包的人的数字 ID）和 judge（判定器编号，作者大家共用的后端要核对是自己的判定器）；后端要玩法参数和红包状态，读红包信息 ${origin}/api/hongbao/<红包编号>（参数开放后不变，可以缓存，只有 reveal 的那张表会多出几行），别用本站别的接口；昵称、hb.ready() 里的参数、X-Hb-Hongbao 和网页交来的分数都可能是伪造的；钱只由判定器发，后端的结果要判定器核对（联网问它，或者验它签的凭证）。

规则：
- judge.js 是一个 ES 模块，导出函数 judge(submission, tools)，可以是 async。每次有人在红包页提交一行输入，平台调用它一次，按它的返回给这个人加钱、减钱，决定什么时候结算。
- 一句话规则：每个人在一个红包里最后只结算一次。每次判定，代码说给他加或减多少；代码说“结算”，或者红包结束，他那时的钱一次发给他。没有份数，只有总奖池。
- 金额都是整数，单位是分（0.01），不带币种；时间都是毫秒。
- submission：
  - input：提交的输入，一行，已去掉首尾空白，1–200 个字，区分大小写，符号都算；领的人粘贴多行文字时，每处换行（连同两边的空格）换成了一个空格
  - now：判定时间；代码里 Date.now()、new Date() 都是它
  - user：{ id（LINUX DO 数字 ID）, username, name（昵称，没设时是用户名）, avatar（头像地址，没有时 null）, level（信任等级 0–4，没有时 null）, attempts（他在这个红包里之前被判定过几次，出错不算） }
  - hongbao：{ title, total（总奖池，含加注的）, raised（其中加注来的，没有是 0）, unclaimed（奖池里还没被占的：总奖池减去已经结算的，再减去大家的待结算）, remaining（总奖池减去已经结算的）, count, minEach, remainingCount, openedAt, endsAt }。count、minEach、remainingCount 只为兼容旧代码：count 是总奖池按 LDC 取整（最少 1），minEach 一律 1，remainingCount 是 count 减去已经领到钱的人数（最少 1）
  - share：兼容旧代码，{ min: 1, max: hongbao.unclaimed, last: false }
  - claims：已经结算、领到钱的人，按结算的先后，每条 { user: { id, username }, amount, input, at }；结算 0 的不在里面；input 是他最后一次提交的，at 是结算的时间
  - state：代码上次存的 JSON，整个红包共用一份，最开始是 null
  - player：这次提交的人自己的 { pending, state, view }：待结算（从 0 开始）、代码给他存的状态和只给他看的数据（最开始都是 null）
  - params：发红包的人填的参数，没声明参数时是 {}
  - param：链接参数，他从哪个链接打开的红包页：链接后面 ?p= 的值，没有时 null。谁都能改链接，只当线索：核对它指的人在这个红包里玩过、还没结算
- 返回 { add, settle, player, others, message, state, view, announce, end }，都不写（{}）就是什么都不变，他接着能玩：
  - add：给这次提交的人加多少，整数分，可以是负数；不写就是 0
  - settle：true 就现在给他结算（可以和这次的 add 一起写），之后他不能再提交
  - player：{ state, view, param }，他自己的状态、只给他看的数据和他分享时链接带的参数。state 最大 4 KB、最多嵌套 100 层，只有代码看得到，适合记他还剩几次机会；view 是只给他看的 { summary, data }：summary 最多 200 个字，红包页上他自己在“我的结果”上面看得到，data 是任意 JSON，最大 4 KB，给附带网页用。写了哪样就整个换掉哪样，不写不变，view 写 null 是清空。param 是他分享红包时链接后面带的 ?p=（1–64 个字母、数字、- 或 _），别人从这个链接打开再提交，那次的 submission.param 就是它，拉人来玩的玩法（帮砍、拼车）用它；写 null 是清空。state 和 view 别人看不到；param 在他分享出去的链接里，拿到链接的人都看得到，别放秘密。发红包的人在下载的完整记录里三样都看得到
  - others：同桌的人，最多 10 个，每项 { id, add, settle, state, view, param, message }：id 是 LINUX DO 数字 ID（要记的时候存进 state），add、settle 同上，state、view、param 是他的 player.state、player.view、player.param（整个换掉），message 是给他看的一句话，最多 100 个字。只能写给在这个红包里被判定过、还没结算、在领取范围以内的人，不能写给自己，同一个人不能写两次，不然这次判定算出错。代码读不到别人的 player.state 和 player.view，要互相看的东西（比如几家的手牌）放在共用的 state 里
  - message：给提交的人的一句话；纯文字，最多 100 个字，换行和连续空白会合成一个空格
  - state：共用的状态，写了就整个换掉，不写就不变；能转成 JSON，最大 64 KB，最多嵌套 100 层；只有代码看得到
  - view：公开数据，所有人都看得到（游客也是）。{ summary, data }：summary 是一句话，最多 200 个字，本站显示在红包页的“红包状态”里；data 是任意 JSON，最大 ${LIMITS.viewBytes / 1024} KB，给附带网页用。写了就整个换掉，不写不变，null 是清空。秘密放 state，别放 view
  - announce：一条动态，纯文字，最多 100 个字，显示在红包页的“动态”里，本站在前面写上判定的人
  - end：true 就在这次判定后结束红包：这次照常加减、结算，然后还没结算的人一起结算，未发放的部分照提前结束的规则退回
  - 旧写法是简写：{ ok: true, amount } 等于 { add: amount, settle: true }，{ ok: false } 等于什么都不加、不结算。ok 不能和 add、settle 一起写，amount 只和 ok: true 一起写
- 钱怎么算：先加减这次提交的人，再按顺序加减 others 里的人，然后结算说了要结算的人。待结算扣到 0 为止（结算前一分钱都不发）；加的不超过 hongbao.unclaimed，超出的部分加不上；扣掉的钱回到奖池。结算每人只有一次，金额是他那时的待结算，是 0 就不发，他也不能再提交。hongbao.unclaimed 变成 0 的那一刻红包马上结束；红包结束时（奖池占满、到截止时间、代码 end、发红包的人提前结束），还没结算的人由红包站一起结算，然后未发放的部分照提前结束的规则退回。玩的人只看得到自己的待结算，名单只列已经结算的人；想要比分榜，用公开数据和动态自己做。
- 结算过的人和领取范围以外的人走不到代码（红包作者自己也能玩，结算时不付款，钱留在奖池）。平台不限提交次数，要限次数就按 user.attempts 自己拒绝，并在 message 里说清楚；规则里该结束的时候（机会用完、牌打完）写 settle: true。平台的尝试间隔代码改不了，代码可以更严（在 player.state 里记上次的时间）。轮到某人却不动，等下一个人提交时，代码按 now 判断超时、替他处理；要到了时间自己跑，用下面的 wake。
- 开放时的样子（可选）：导出 setup(params, hongbao, tools)，开放时跑一次，返回 { state, view }，是最开始的共用 state 和公开数据；hongbao 是 { title, total, count, minEach, openedAt, endsAt }（count、minEach 是上面的兼容值）。里面的 Math.random() 来自开放时封存的种子，结束后能核对；出错红包就开放不了。
- 定时更新（wake，可选，分回合、到时间一起揭晓的玩法）：导出 wake({ state, params, now, hongbao, players }, tools)，到了定好的时间网站跑一次，没有人提交也跑。时间由 setup 或上一次 wake 返回的 wakeAt（毫秒）定，不写就没有下一次；最早 1 分钟后，最晚截止前 1 分钟。players 是判定过、还没结算的人，每人 { id, username, pending, state }，state 是他的 player.state。返回 { state, view, others, wakeAt, notices, reveal, end }，都可以不写；others 每项 { id, add, message, notify, last }，只能写 players 里的人，最多 ${LIMITS.wakeOthers} 项，message 最多 ${LIMITS.wakeMessageCharacters} 个字。CPU 最多 200 毫秒；改不了各人的 player.state、player.view，也不能只给一个人结算，要结束就写 end。抛错、返回不对，红包马上暂停领取，恢复不了，所以每种情况都写测试。导出了 network 的，wake 里也能 fetch（比如到点去自己的后端取总账），限制同 judge；失败要接住，回 { wakeAt: now + 60_000 } 过一会儿再来，没接住的只再试 5 次就暂停；重试会把请求再发一遍，对方要能重复收；取结果的那一次离截止留 3 小时以上。
- 微通知：wake 的 others 里写 notify: true，就把 message 用社区私信发给他，用掉他给这个红包预留的 1 条；以后不再通知他了（比如他出局了）就写 last: true，他没用上的会恢复可用。setup、wake 返回的 notices（0–${LIMITS.notices}）是新来的人要先预留几条，条数不够的人参加不了：还会通知他几次就写几条，不能再加入了写 0。回合很多的只要最要紧的几条，别的让他自己挑：网页列出场次让他勾，先 await hb.reserve(一共几条)，回了 reserved: true 再 hb.submit 交给判定器记进 player.state，wake 只给勾了的人写 notify。私信前面有“@红包作者 的红包：”，整条最多 200 个字，多的从后面截掉，message 留在 170 个字左右；下面网站会另起一行写上红包的网址，不用自己写。先写他怎么样了（“你选对了，得小奖 0.50。”），再写几点以前要做什么（“第 2 回合 10月25日 21:00 前选：……”），最后写这回合的结果。
- 先公开前几行（reveal）：setup、wake 返回 reveal: { rounds: 2 }，revealAtEnd 的表格或列表 rounds 现在就公开前 2 行，只能越来越多。每回合的题目（text 列）、背景故事（textarea 列）、揭晓时间（time 列）写在一张表里，一回合一行，别抄进 view；附带网页从 hb.ready() 的 hongbao.params.rounds 读，只有前几行时 hongbao.partialParams 里有它的 key。
- 结束前保密（meta.sealed）：meta 里写 sealed: true，红包结束以前，红包站不给红包作者看大家提交了什么；这时不能联网，meta.page 要写死网址，谁选了什么也别写进 view 和 announce。
- 怎么拼成一局分回合、能跨天的玩法（照开发包的 examples/minority 改，细节在 AGENTS.md 的“回合制、能跨天的玩法”）：揭晓就是下一回合的开始，只有一个时间；没揭晓的选择只放他的 player.state，连同是第几回合，view 里只写他选了没有；两次揭晓至少隔 10 分钟（几百条私信要发好几分钟），最后一次到截止留 1 小时，一局最好 7 天以内，用 check 拦住；now 比定的晚很多就先给大家补几分钟再揭晓，下一次不早于 now 加 10 分钟；平分向下取整，零头归最终奖；一样多、没人来、一起出局都要想好；view.data 最大 16 KB，一个人写成一小段文字，名字和头像让网页用 hb.people() 拿，最多收 500 人。网页想更热闹，可以连自己的后端（一个 Cloudflare Worker，每个红包一个 Durable Object），但没揭晓的选择绝不发给它，输赢和钱只认判定器。
- 每次判定可能在不同的沙箱里，不要靠全局变量记东西；要记的放进 state。
- 能用：Web 标准（完整的 crypto、Intl、TextEncoder、URL、atob、btoa 等）。Node 模块只能在文件开头静态 import，必须带 node: 前缀：${MODULES.join("、")}。
- 不能用：别的 Node 模块、npm 包、import 别的文件、动态 import()、require、caches。console 的输出线上丢弃。
- 联网（可选）：judge.js 导出 network，列出能请求的地址前缀，最多 3 个，比如 export const network = ["https://api.example.com/hongbao/"]；写法是 https:// 加完整域名和路径，不带端口、? 和 #，不能是 IP、linux.do 和本站；也能写 { param: "server" }，是发红包的人在地址参数 server 填的地址，开放时定下；自己的后端写成 { url: "https://…", token: true }。发给 { param } 和 token: true 的地址的请求带红包站签的 X-Hb-Token（JWT，ES256，1 分钟：iss ${origin}/judge、aud 对方的来源、hongbao、sender、judge、judgeVersion），对方验它就知道请求来自哪个红包；写成字符串的地址不带。不导出就不联网，fetch 会失败。judge 和 wake 里直接用 fetch()：每次最多 3 个请求，只许 GET 和 POST，请求体最大 16 KB，单个请求 10 秒，返回最大 64 KB，不跟随跳转；等请求的时间不算进 50 毫秒，整次判定最多 15 秒；不行时 fetch() 抛 TypeError（“联网失败：…”），可以接住。领的人可以绕过本站直接请求你的接口，要防就让接口只认 X-Hb-Token（别把令牌写在代码里：红包结束后代码公开）。红包结束后，领的人能看到自己那几次判定的返回内容。
- 参数（可选）：会变的东西（答案、范围、次数、几个人能领、题目）写成参数，发红包的人在网站上填，判定时在 submission.params 里。export const params = [ … ]，最多 20 项，每项 { key（字母、数字、下划线）, label（最多 20 个字）, hint（最多 60 个字）, guide（https 链接，表单上显示“怎么填 ↗”）, type, default, required（默认 true）, revealAtEnd（默认 false） } 加上类型自己的限制。type：text（单行，minLength、maxLength ≤ 200）、textarea（多行，maxLength ≤ 2000）、integer（min、max、step）、money（整数分，min ≥ 1、max）、time（日期和时间，毫秒整数，精确到分钟，2000–2100 年，表单上按设备的时区选；不能写 default、min、max，先后、早晚写在 check 里）、switch、choice（options：2–20 个 { value, label, hint, set }；选项联动：set 是选了这一项时把别的参数改成的值，比如 { bombs: 3, max: 50 }，hint 是选了这一项时的说明）、list（一行一个，minItems、maxItems ≤ 100、maxLength）、table（columns：1–8 列 { key, label, type: text | textarea | integer | money | time, required }，textarea 默认最多 200 个字、最多写到 1000，time 最多一列，minRows、maxRows ≤ 100；三列以上，或者有 time、textarea 列的，表单上一行画成一张卡片，标题是 label 加序号；default 里的格子可以是 null，留给发红包的人填）、url（地址：发红包的人填一个 https 地址，比如他自己部署的服务，规则同 network 的地址，代码收到的以 / 结尾，公开，最多 3 项，不能写 default 和 revealAtEnd；network、密钥的 to 和 meta.page 写 { param: key } 指向它）。网站按声明校验；没填的选填项，开关是 false，列表和表格是 []，其他是 null。revealAtEnd 的参数（旧写法 secret）开放时只公布封存值，结束后公开，代码读得到，放答案、谜底。密钥：{ key, label, hint, type: "key", to, header, prefix }，发红包的人自己填（比如 AI 服务的），代码读不到（submission.params 里没有），永远不公开；代码请求 to 开头的地址（要在 network 里；to 写 { param: "server" } 就只发给发红包的人在地址参数 server 填的地址）时，本站把它加进请求头 header（默认 Authorization），值是 prefix（默认 "Bearer "）加密钥；最多 3 项。要发红包的人的密钥就用它，别放进普通参数。任何一项（密钥和地址除外）可以写 when: { param, is }：前面一项选项选的是 is 里的值时才显示（开关写 is: true 或 false），藏起来的不用填，代码收到 null。几项合起来的检查写 export function check(params, hongbao)，返回 [{ key, message }]，没问题返回 []；hongbao 同 setup 的（还没开放时 openedAt 是选好的定时开放时间，没选就是现在）。边填边看的说明写 export function explain(params, hongbao)，返回 { hints: { key: 一句话 }, warnings: { key: 黄字提醒，不拦 }, summary: [最多 3 行] }，每句最多 60 个字，金额按 hongbao.step 写。要排好多回合、填的东西很多时，可以让他在你自己的网页上填：export const form = { page: "https://…/form" }，page 是写死的 https 网址；写了它，参数就只在这个网页里填。网页用 SDK 的 await hb.form() 读现在填的（{ values, problems, hongbao }，一打开就要调用），await hb.setParams({ key: 值 }) 改，hb.on("form", fn) 听别处的改动；金额是多少个最小单位的整数，时间是毫秒，没填的是 null。规则照旧写在 check 里，网页只显示 problems。网页打不开时红包不能开放、不能定时；密钥和地址不给网页。完整的一页照开发包 AGENTS.md 的“用网页填参数”写，npm run page -- --form 在本地试。export const hongbao = { total: { min, max, default }, deadline: { value, unit }, prompt, humanCheck, pageAutoOpen, title, note } 给“发多少”设默认值和范围（金额是整数分；meta.points 的判定器用在三方积分红包上时是多少个最小单位），prompt 是领取提示（最多 ${JUDGE_LIMITS.promptCharacters} 个字），humanCheck 建议打开领取前人机验证（默认别写，见要点第 2 条），pageAutoOpen 建议打开红包页时自动打开附带网页（带网页的都写上），title、note 是红包标题（最多 100 个字）和说明（最多 2000 个字，一个回车就换行，[文字](#附带网页) 是打开附带网页的按钮，带网页的第一行就放它）的默认值；没有份数，要几个人能领就做成参数。export const meta = { name, description, page, points, raise, sealed } 是判定器的名字（最多 20 个字）、说明（最多 60 个字）、能不能用在三方积分红包上（points: true；这时所有金额都是多少个最小单位，hongbao.unit、step、points 说是什么积分，给人看的金额用 tools.money.format()，测试和模拟在 hongbao 里写 points 按三方积分红包跑；不写的只能用在 LDC 和🐟红包上）、开放以后能不能加注（raise: true；🐟额红包里有人加注时 hongbao.total、unclaimed 中途变大，所以每次都要按这次拿到的数算；加没加过注，不能影响一个人能不能领、领多少）和带的附带网页（page，https，规则同附带网页，用它发红包时替发红包的人填好；放在发红包的人自己的服务上时写 { param: "server", path: "play/" }，跟着他填的地址填好；怎么接见 ${origin}/help/page；网页要让人选人，用 hb.people() 拿判定过的人的 id、昵称和头像；开发包里有网页模板 page/index.html、本地的模拟器 npm run page（npm run page -- --shot 截图给 AI 看）和数字炸弹、刮刮乐两个带网页的样例）。
- 随机数用 tools.random（这一次提交的，Math.random() 也是它）或 tools.userRandom（这个人固定的，提交几次都一样）。都能复现：红包结束后公开种子，谁都能核对。crypto.getRandomValues 是真随机，能用但没法核对。
- tools 全是同步的：
  - tools.random、tools.userRandom：next()（[0, 1)）、int(min, max)（含两端）、pick(items)、shuffle(items)
  - tools.money：按“奖池里还没被占的分成 n 份”算，已经领到钱的人算用掉的份，剩下最后一份时给全部：even(n)（平均，向下取整）、lucky("double", n)（拼手气，微信同款，二倍均值）或 lucky("bounded", n)（支付宝同款，均值上下 50%）；format(2000) 得 "20.00"。n 不传就是 hongbao.count（每份约 1 LDC），大奖池会分得很碎：要分成几份就传 n，最好做成参数
  - tools.code：personal(key, parts, length?)（HMAC-SHA256 转 Crockford Base32，默认 10 位，比如按用户名生成个人口令）、totp(secret, { step, digits, offset })（RFC 6238，兼容验证器 App）、window(seconds)（now 落在第几个时间段）、same(input, code)（按 Crockford 比：不分大小写，O=0、I/L=1，忽略空格和横线）
  - tools.text.normalize(text)：NFKC、去零宽字符、合并空白、转小写
  - tools.time.parts(timeZone?)：now 在某个时区的 year、month、day、hour、minute、second、weekday（1 是周一），默认 Asia/Shanghai
- 每次判定 CPU 最多 50 毫秒。超时、抛错、返回不对（add 不是整数、ok 和 add 一起写、others 写了不能写的人……）都算出错：这次没有判定，什么都不加减，领的人可以再提交；连续出错 5 次红包会暂停领取。
- 网站上每部署一份新代码算一次，每人每天有限，所以给我的代码要先能在本地开发包里跑过 npm test 和 npm run check。
- 以前按第四版写的判定器（网站上标“旧判定器”），要按第五版重新跑一遍测试才能发新红包：even()、lucky() 传上 n；导出的 hongbao 和测试的 hongbao 里删掉 count、minEach；expect 的 asked 换成 add，note 删掉。

tests.json 是一个对象 { "tests": [ … ] }，只是数据：
- 一条测试就是一次提交 { name, input, expect }，字段和 submission 同名，可选 now（毫秒或带时区的 ISO 时间，比如 2026-10-24T12:00:00+08:00）、user（id、username、name、avatar、level、attempts）、hongbao（title、total、openedAt、endsAt；不能写 count、minEach）、claims（前面已经结算、领到钱的人：写数字补上这么多条占位记录，每人约 1 LDC，或者完整列表，每条 { user: { id, username }, amount, input, at }）、players（前面已经玩过、还没结算的人：名字对应 { pending, state, view }，比如 { "小明": { "pending": 50, "state": { "tries": 2 } } }；这次提交的人也可以在里面，单次测试按 user.username）、state、seed（64 位十六进制）。没写的用默认：2026-10-24 12:00（北京时间）提交、测试用户 tester（ID 10000、Lv2、之前没被判定过）、总奖池 10000、提交前 1 小时开放、后 1 天截止、还没人领、没有玩过的人、状态 null、固定的种子。remaining、unclaimed 和兼容旧代码的几项由 claims 和 players 推出来，不能写。
- 只能写线上可能出现的情况：now 在开放和截止之间；已领的按先后、不早于开放、不晚于 now；已领的加上 players 的待结算要少于总奖池；已领的人不重复，提交的人和 players 里的人都不在已领的里面；state 不超过 64 KB、嵌套不超过 100 层，players 每人的 state、view.data 不超过 4 KB。不然这条测试不通过。
- 联网的代码，测试里写 fetch：这次判定的请求拿到的返回，最多 3 个，每个 { url, method（默认 GET）, status（默认 200）, headers, json 或 text }，或者 { url, method, error: "timeout" | "unreachable" | "too-big" }。请求按方法和完整地址对上；有请求没写返回、写了没用上，这条测试都不通过。测试从不真的联网。
- 要测靠状态往下传的玩法，不写 input，写 steps，几个人依次提交：每一步 { who, input, expect }，可选 level（默认 2）、at（默认上一步往后 1 分钟，第一步是 now）、fetch、param（这次的 submission.param，单条测试也能写）、raise（这一步以前有人加注了多少分，要 meta.raise: true）。同一个 who 是同一个人；共用的状态、每个人的待结算和状态、已经结算的、每人被判定过几次、奖池都像线上一样一步步往下传。已经结算的人、或者红包已经结束了还提交，这一步不通过。
- 定时更新：测试上写 setup: true 从刚开放开始，先跑 setup（这时不写 state、claims、players），或者和 state 一起写之前定下的 wakeAt、reveal；{ wake: true, expect } 是一步，跑正在等的那一次，要联网的也写 fetch。它的 expect 写 state、view、end、people（多一个 notify），还有这次以后的 wakeAt（没有下一次写 null）、notices 和 reveal（一共公开了几行）。
- expect 写了才比（什么都不写就只看能不能跑通）：add（代码给提交的人的）、settle（代码有没有说给他结算）、pending（他这次以后的待结算，结算以后是 0）、settled（他结算的金额，可以是 0，还没结算写 null）、player（他这次以后的 state、view，写了哪项那项整份比）或 playerIncludes（只比写了的键）、people（按名字，这些人这次以后的 pending、settled、state 或 stateIncludes、view 或 viewIncludes，和 others 这次写给他的 message，没写给他写 ""）、message（逐字）或 messageIncludes（含这几个字）、state（共用的状态，整份，键的顺序不算）或 stateIncludes（只比写了的键，数组整个比）、view（这次以后的公开数据，整份，没有写 null）或 viewIncludes（只比写了的键）、announce（这次的动态，逐字，没有写 ""）、end（这次以后红包结束了没有：end 结束的，或者奖池占满了）。ok、amount 是简写：这次有没有给他结算并且领到钱（结算 0 不算）、领到多少。add 是代码给的数，实际加上的看 pending。代码返回协议以外的字段也算不通过。
- 声明了参数的代码：tests.json 顶层写 params，是每条测试默认用的一份，测试自己也能写 params，没写的项用 default；每条测试的参数都要过声明的校验和 check。要覆盖几组不同的参数。地址参数写一个地址（比如 https://example.com/），fetch 按它写。
- 所有测试加起来最多判定 ${JUDGE_LIMITS.tests} 次（多步的一步算一次）。

我的玩法是：（在这里写清楚：什么输入算对、每次加多少减多少、什么时候结算、每人能试几次、有没有时间限制……）`;

const EXAMPLE = `// 前三个答对的各 20.00，之后答对的平均分（奖池按 10 个人算）；每人最多试 3 次。
// 答对就加钱并且马上结算；3 次都不对也结算（没领到），他不用再来。
export function judge(submission, tools) {
  const { input, user, claims } = submission;
  if (input !== "flag{n0t_s0_s1mpl3}") {
    const left = 2 - user.attempts;
    return left > 0
      ? { message: \`不对，还能试 \${left} 次\` }
      : { settle: true, message: "不对，次数用完了" };
  }
  if (claims.length < 3) return { add: 2000, settle: true, message: "前三名！" };
  return { add: tools.money.even(10), settle: true, message: "答对了" };
}`;

const SCRATCH_EXAMPLE = `// 刮刮乐：每人 3 次机会，刮到的钱先记在待结算里，机会用完就结算。
export function judge({ player }, tools) {
  const tries = player.state?.tries ?? 3;
  const prize = tools.random.pick([0, 0, 20, 50, -10]);
  const left = tries - 1;
  return {
    add: prize,
    settle: left === 0,
    player: { state: { tries: left }, view: { summary: \`还剩 \${left} 次机会\` } },
    message: prize > 0 ? \`刮到 \${tools.money.format(prize)}\` : prize < 0 ? "踩雷，扣 0.10" : "谢谢参与",
  };
}`;

const SCRATCH_TESTS = `{
  "tests": [
    { "name": "刮三次", "steps": [
      { "who": "小明", "input": "刮",
        "expect": { "add": -10, "pending": 0, "message": "踩雷，扣 0.10" } },
      { "who": "小明", "input": "刮",
        "expect": { "add": 20, "pending": 20, "playerIncludes": { "view": { "summary": "还剩 1 次机会" } } } },
      { "who": "小明", "input": "刮",
        "expect": { "settle": true, "settled": 20 } }
    ] },
    { "name": "前面刮到 0.70，最后一次机会", "input": "刮",
      "players": { "tester": { "pending": 70, "state": { "tries": 1 } } },
      "expect": { "settled": 70 } }
  ]
}`;

const OTHERS_EXAMPLE = `// 两人一桌：第二个人坐下就开桌，两人各加 0.30，一起结算。
export function judge({ user, state }) {
  if (!state) return { state: { waiting: user.id }, message: "等另一个人" };
  if (state.waiting === user.id) return { message: "还在等另一个人" };
  return {
    add: 30,
    settle: true,
    others: [{ id: state.waiting, add: 30, settle: true, message: "开桌了" }],
    state: null,
  };
}`;

const OTHERS_TESTS = `{
  "tests": [
    { "name": "两人开桌", "steps": [
      { "who": "小明", "input": "坐下", "expect": { "message": "等另一个人" } },
      { "who": "小明", "input": "坐下", "expect": { "message": "还在等另一个人" } },
      { "who": "小红", "input": "坐下",
        "expect": { "settled": 30, "people": { "小明": { "settled": 30, "message": "开桌了" } } } }
    ] }
  ]
}`;

const VIEW_EXAMPLE = `// 数字炸弹：1–100 里藏一个炸弹，大家轮流猜，踩中的拿走整个奖池，红包结束。
export function setup() {
  const bomb = 1 + Math.floor(Math.random() * 100);
  return {
    state: { bomb, low: 1, high: 100 },
    view: { summary: "安全区间 1–100", data: { low: 1, high: 100 } },
  };
}

export function judge({ input, state, hongbao }) {
  const guess = Number(input);
  if (!Number.isInteger(guess) || guess < state.low || guess > state.high)
    return { message: \`要猜 \${state.low}–\${state.high} 的整数\` };
  if (guess === state.bomb)
    return { add: hongbao.unclaimed, settle: true, announce: "踩中了炸弹", end: true };
  const low = guess < state.bomb ? guess + 1 : state.low;
  const high = guess > state.bomb ? guess - 1 : state.high;
  return {
    message: "安全",
    state: { ...state, low, high },
    view: { summary: \`安全区间 \${low}–\${high}\`, data: { low, high } },
    announce: \`猜了 \${guess}，安全\`,
  };
}`;

const WAKE_EXAMPLE = `// 猜多数：每回合 10 分钟，选 A 或 B，人多的一边每人加 0.50。题目到那回合才公开。
export const params = [
  {
    key: "rounds", label: "回合", type: "table", maxRows: 10, revealAtEnd: true,
    columns: [
      { key: "question", label: "题目", type: "text", maxLength: 40 },
      { key: "story", label: "背景故事", type: "textarea", required: false },
    ],
  },
];

// 私信里的时间，按北京时间
const clock = (at) => new Date(at + 8 * 3_600_000).toISOString().slice(11, 16);

const start = (round, from, { rounds }) => ({
  state: { round },
  view: { summary: \`第 \${round} 回合\`, data: { round, at: from + 600_000 } },
  reveal: { rounds: round },
  wakeAt: from + 600_000,
  notices: rounds.length - round + 1,
});
export const setup = (params, { openedAt }) => start(1, openedAt, params);

export function judge({ input, state: { round } }) {
  if (input !== "A" && input !== "B") return { message: "请输入 A 或 B" };
  return {
    player: { state: { round, pick: input } },
    message: \`第 \${round} 回合选了 \${input}\`,
  };
}

export function wake({ state: { round }, params, now, hongbao, players }) {
  const side = (pick) =>
    players.filter(({ state }) => state?.round === round && state.pick === pick);
  const [a, b] = [side("A"), side("B")];
  const won = a.length > b.length ? a : b.length > a.length ? b : [];
  // 奖池快没了：不够每人 0.50 就平分剩下的，也不再开下一回合
  const add = Math.min(50, Math.floor(hongbao.unclaimed / (won.length || 1)));
  const left = hongbao.unclaimed - add * won.length;
  const last = round === params.rounds.length || left < 50;
  const then = last
    ? "红包结束了"
    : \`第 \${round + 1} 回合 \${clock(now + 600_000)} 前选“\${params.rounds[round].question}”\`;
  const others = players.map((one) => ({
    id: one.id,
    add: won.includes(one) ? add : 0,
    // 先写他怎么样了，再写几点以前要做什么，最后写结果
    message: \`\${won.includes(one) ? \`你选对了，加 \${(add / 100).toFixed(2)}\` : "你没选对"}。\${then}。第 \${round} 回合 A \${a.length} 人，B \${b.length} 人\`,
    notify: true,
  }));
  if (last) return { others, end: true };
  return { others, ...start(round + 1, now, params) };
}`;

const HOOKS_EXAMPLE = `export const meta = { name: "押大小" };

export function onHongbaoOpen({ hongbao }) {
  // 截止前 10 分钟执行 onHongbaoTimer
  return { timer: hongbao.endsAt - 600_000 };
}

export function onUserJoin({ player }) {
  return { players: [{ id: player.id, message: "参加了，写“大”或“小”" }] };
}

export function onUserSubmit({ player, input }) {
  if (input !== "大" && input !== "小")
    return { players: [{ id: player.id, message: "只能写“大”或“小”" }] };
  const mine = { state: { side: input }, message: \`押了\${input}\` };
  return { players: [{ id: player.id, ...mine }] };
}

export function onHongbaoTimer({ players, hongbao }, { random }) {
  const side = random.pick(["大", "小"]);
  const right = players.filter(({ state }) => state?.side === side);
  const add = Math.floor(hongbao.unclaimed / Math.max(right.length, 1));
  return {
    view: { summary: \`开了\${side}\` },
    players: right.map(({ id }) => ({ id, add, message: "押中了" })),
    end: true,
  };
}`;

const TESTS = `{
  "tests": [
    { "name": "第 4 个答对", "input": "flag{n0t_s0_s1mpl3}", "claims": 3,
      "expect": { "settled": 1385, "message": "答对了" } },
    { "name": "第三次也不对，结算了，没领到", "input": "flag{guess}", "user": { "attempts": 2 },
      "expect": { "settled": 0, "message": "不对，次数用完了" } },
    { "name": "答错一次再答对", "steps": [
      { "who": "小明", "input": "flag{guess}",
        "expect": { "settled": null, "message": "不对，还能试 2 次" } },
      { "who": "小明", "input": "flag{n0t_s0_s1mpl3}",
        "expect": { "settled": 2000, "message": "前三名！" } },
      { "who": "小红", "input": "flag{n0t_s0_s1mpl3}",
        "expect": { "settled": 2000, "messageIncludes": "前三名" } }
    ] }
  ]
}`;

/** A link to the kit on GitHub, in a new tab. */
function KitLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent-ink hover:underline"
    >
      {children} ↗
    </a>
  );
}

/** A link to another section of this page. */
function See({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a href={`#${to}`} className="text-accent-ink hover:underline">
      {children}
    </a>
  );
}

export function HelpCodeView() {
  return (
    <HelpFrame>
      <PageHeader
        back={{ label: "帮助", href: "/help" }}
        title="代码判定红包 · 开发文档"
        actions={<StartLink />}
        description="写一段代码，决定谁领多少。登录就能发；代码在本站的沙箱里跑，开放时公布指纹，结束后公开代码。"
      />
      <PageSection
        id="ai"
        title="给 AI 的说明"
        description="整段复制给聊天 AI，把最后一行换成你的玩法。它写出的 judge.js 和 tests.json，先在本地开发包里跑测试，再贴到“自己写一个”里部署。"
      >
        <Block label="提示词" code={aiPrompt(window.location.origin)} wrap />
      </PageSection>
      <PageSection id="start" title="怎么开始">
        <Panel className="grid gap-1.5 px-4 py-3 text-sm text-ink-2">
          <p>
            1. 取
            <a
              href={KIT_URL}
              target="_blank"
              rel="noreferrer"
              className="text-accent-ink hover:underline"
            >
              本地开发包 ↗
            </a>
            ：运行 <Code>npx degit LeUKi/hb/kit 我的红包</Code>
            ，或者下载仓库的压缩包、取出 <Code>kit</Code> 目录；进去运行{" "}
            <Code>npm install</Code>（要 Node.js 22 或更新）。
          </p>
          <p>
            2. 在里面写 <Code>judge.js</Code> 和 <Code>tests.json</Code>
            （模板就是一个能跑通的示例玩法），运行 <Code>npm test</Code>{" "}
            跑测试，看每条的结果和 <Code>console</Code> 输出。
          </p>
          <p>
            3. 运行 <Code>npm run check</Code>
            ：照网站的规则查一遍，最后写“可以去网站部署了”再往下。
          </p>
          <p>
            4. 在判定器广场点“自己写一个”（
            <a
              href="/judges/new"
              className="text-accent-ink underline underline-offset-2"
            >
              /judges/new
            </a>
            ），起个名字，贴上 judge.js 和
            tests.json，点“部署并跑测试”：把这一版代码做成判定器，在线上跑你的测试。部署新版本才算次数，每人每天有限；只改测试再跑、换回部署过的版本都不算。也能用个人令牌从命令行部署，见
            <a
              href="/help/token#judges"
              className="text-accent-ink underline underline-offset-2"
            >
              个人令牌的“写判定器”
            </a>
            。
          </p>
          <p>
            5.
            测试全过就能用它发红包：在它的判定器页点“用它发红包”，或者发红包时在第
            2
            步从判定器广场的“我的”里挑它。开放用的就是那一版；开放后代码、测试和提示都不能改；结束后所有人都能看到代码。
          </p>
          <p>
            6.
            判定器在广场里时，部署了新版本，别人照样用原来那一版，你用新版本开放一个红包后自动换过去（站长固定在某一版的精选不换）；不想要的新版本可以在判定器页点“编辑”撤回（只能撤回最新的一版）。
          </p>
        </Panel>
      </PageSection>
      <PageSection
        id="submission"
        title="judge(submission, tools)"
        description="judge.js 是一个 ES 模块，导出 judge，可以是 async。金额都是整数，单位是分（0.01）；时间都是毫秒。"
      >
        <Fields
          items={[
            {
              name: "input",
              note: `提交的输入，一行：已去掉首尾空白，1–${JUDGE_LIMITS.inputCharacters} 个字，区分大小写，符号都算。粘贴的多行文字，每处换行（连同两边的空格）换成了一个空格`,
            },
            {
              name: "now",
              note: (
                <>
                  判定时间；代码里 <Code>Date.now()</Code>、
                  <Code>new Date()</Code> 都是它
                </>
              ),
            },
            {
              name: "user",
              note: (
                <>
                  <Code>id</Code>（LINUX DO 数字 ID）、<Code>username</Code>、
                  <Code>name</Code>（昵称）、<Code>avatar</Code>
                  （头像地址，没有时 null）、
                  <Code>level</Code>（信任等级 0–4，没有时 null）、
                  <Code>attempts</Code>（之前被判定过几次，出错不算）
                </>
              ),
            },
            {
              name: "hongbao",
              note: (
                <>
                  <Code>title</Code>、<Code>total</Code>（总奖池，含加注的）、
                  <Code>raised</Code>（其中加注来的，没有是 0）、
                  <Code>unclaimed</Code>
                  （奖池里还没被占的：总奖池减去已经结算的，再减去大家的待结算）、
                  <Code>remaining</Code>（总奖池减去已经结算的）、
                  <Code>openedAt</Code>、<Code>endsAt</Code>。<Code>count</Code>
                  、<Code>minEach</Code>、<Code>remainingCount</Code>{" "}
                  只为兼容旧代码：count 是总奖池按 LDC 取整（最少 1），minEach
                  一律 1，remainingCount 是 count 减去已经领到钱的人数（最少 1）
                </>
              ),
            },
            {
              name: "share",
              note: (
                <>
                  兼容旧代码：
                  <Code>
                    {"{ min: 1, max: hongbao.unclaimed, last: false }"}
                  </Code>
                </>
              ),
            },
            {
              name: "claims",
              note: (
                <>
                  已经结算、领到钱的人，按结算的先后：
                  <Code>{"{ user, amount, input, at }"}</Code>
                  。结算 0 的不在里面；input 是他最后一次提交的，at 是结算的时间
                </>
              ),
            },
            {
              name: "state",
              note: "代码上次存的 JSON，整个红包共用一份，最开始是 null。每次判定可能在不同的沙箱里，要记的放这里，别用全局变量。",
            },
            {
              name: "player",
              note: (
                <>
                  这次提交的人自己的 <Code>{"{ pending, state, view }"}</Code>
                  ：待结算（从 0
                  开始）、代码给他存的状态和只给他看的数据（最开始都是
                  null）；见<See to="player">每个人自己的</See>
                </>
              ),
            },
            {
              name: "param",
              note: "他从哪个链接打开的红包页：链接后面 ?p= 的值，没有时 null。谁都能改链接，只当线索",
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="return"
        title="返回"
        description="都不写（{}）就是什么都不变，他接着能玩。"
      >
        <Fields
          items={[
            {
              name: "add",
              note: (
                <>
                  给这次提交的人加多少，整数分，可以是负数；不写就是
                  0。实际加上多少见<See to="settle">待结算和结算</See>
                </>
              ),
            },
            {
              name: "settle",
              note: "true 就现在给他结算（可以和这次的 add 一起写），之后他不能再提交",
            },
            {
              name: "player",
              note: (
                <>
                  他自己的 <Code>{"{ state, view, param }"}</Code>；见
                  <See to="player">每个人自己的</See>
                </>
              ),
            },
            {
              name: "others",
              note: (
                <>
                  同桌的人，最多 10 个；见<See to="others">同桌的人</See>
                </>
              ),
            },
            {
              name: "message",
              note: `给提交的人的一句话；纯文字，最多 ${JUDGE_LIMITS.messageCharacters} 个字，换行和连续空白会合成一个空格`,
            },
            {
              name: "state",
              note: `写了就整个换掉，不写就不变；最大 ${JUDGE_LIMITS.stateBytes / 1024} KB，只有代码看得到`,
            },
            {
              name: "view",
              note: (
                <>
                  公开数据，所有人都看得到；见
                  <See to="public-view">公开数据和动态</See>
                </>
              ),
            },
            { name: "announce", note: "一条动态，同上" },
            { name: "end", note: "true 就在这次判定后结束红包，同上" },
            {
              name: "ok、amount",
              note: (
                <>
                  旧写法，是简写：<Code>{"{ ok: true, amount }"}</Code> 等于{" "}
                  <Code>{"{ add: amount, settle: true }"}</Code>，
                  <Code>{"{ ok: false }"}</Code> 等于什么都不加、不结算。ok
                  不能和 add、settle 一起写，amount 只和 ok: true 一起写
                </>
              ),
            },
          ]}
        />
        <Block label="judge.js" code={EXAMPLE} />
      </PageSection>
      <PageSection
        id="settle"
        title="待结算和结算"
        description="每个人在一个红包里最后只结算一次。每次判定，代码说给他加或减多少；代码说“结算”或者红包结束时，把他那时的待结算一次发给他。没有份数，只有总奖池。"
      >
        <Block label="judge.js" code={SCRATCH_EXAMPLE} />
        <Fields
          items={[
            {
              name: "待结算",
              note: (
                <>
                  每个人从 0 开始，在 <Code>player.pending</Code>。每次判定按
                  add 加减：扣到 0
                  为止，结算前什么都不发，所以不会把发出去的扣回来；加的不超过{" "}
                  <Code>hongbao.unclaimed</Code>
                  ，超出的部分加不上。扣掉的部分回到奖池，别人还能赢
                </>
              ),
            },
            {
              name: "每人上限",
              note: "用 LDC 商户直发的红包，每人的待结算最多 800 LDC（发红包时打开“单份可以超过 800 LDC”是 2,000），超出的部分加不上，和超出奖池一样。🐟额和三方积分红包没有这个上限",
            },
            {
              name: "先后",
              note: "先加减这次提交的人，再按顺序加减 others 里的人，然后结算说了要结算的人",
            },
            {
              name: "结算",
              note: "每人只有一次，金额是他那时的待结算，一次发给他；是 0 就不发。结算过的人不能再提交，和领取范围以外的人一样走不到代码。你自己也能玩，结算时不付款，这部分留在奖池。规则里该结束的时候（机会用完、牌打完）写 settle: true，不然玩的人一直只看到待结算",
            },
            {
              name: "红包结束",
              note: "这几种时候红包结束：奖池占满（hongbao.unclaimed 变成 0，也就是已经结算的加上大家的待结算等于总奖池）的那一刻、到截止时间、代码 end、发红包的人提前结束。还没结算的人由红包站一起结算，这期间红包显示“结算中”；都结算完，未发放的部分照提前结束的规则退回",
            },
            {
              name: "谁看得到",
              note: "玩的人只看得到自己的待结算；名单只列已经结算的人。想要比分榜，用公开数据和动态自己做",
            },
            {
              name: "频率",
              note: "平台自带的尝试间隔先生效，代码不能取消或放宽，只能定得更严，比如在 player.state 里记上次提交的时间。轮到某人却不动，等下一个人提交时，代码按 now 判断超时、替他处理；要到了时间自己跑，见“定时更新”",
            },
          ]}
        />
        <Block label="tests.json" code={SCRATCH_TESTS} />
      </PageSection>
      <PageSection
        id="player"
        title="每个人自己的"
        description="代码给每个人单独写的：只有代码看得到的状态，只给他自己看的数据，和他分享时链接带的参数。前两样从 submission.player 读，三样都在返回的 player: { state, view, param } 里写。"
      >
        <Fields
          items={[
            {
              name: "player.state",
              note: "他的状态，最开始是 null；最大 4 KB、最多嵌套 100 层，只有代码看得到。适合记他还剩几次机会、上次什么时候来",
            },
            {
              name: "player.view",
              note: (
                <>
                  只给他看的数据 <Code>{"{ summary, data }"}</Code>
                  ，最开始是 null：summary 最多 200
                  个字，红包页上他自己在“我的结果”上面看得到；data 是任意
                  JSON，最大 4 KB，给附带网页用。适合他的手牌、他的题目
                </>
              ),
            },
            {
              name: "player.param",
              note: "他分享红包时链接后面带的 ?p=，1–64 个字母、数字、- 或 _。别人从这个链接打开再提交，那次的 submission.param 就是它。红包站不记谁带来了谁，要记就记在代码的状态里",
            },
            {
              name: "写法",
              note: "写了哪样就整个换掉哪样，不写不变；view、param 写 null 是清空",
            },
            {
              name: "谁看得到",
              note: "state 和 view 别人看不到；param 在他分享出去的链接里，拿到链接的人都看得到。发红包的人在下载的完整记录里三样都看得到",
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="others"
        title="同桌的人"
        description="多人一起玩（斗地主、拼桌）时，一次判定要影响好几个人，就在返回里写 others，最多 10 个人。"
      >
        <Block label="judge.js" code={OTHERS_EXAMPLE} />
        <Fields
          items={[
            {
              name: "每一项",
              note: (
                <>
                  <Code>
                    {"{ id, add, settle, state, view, param, message }"}
                  </Code>
                  ：id 是 LINUX DO 数字 ID（同
                  submission.user.id，要记的时候存进 state）；add、settle
                  同给提交的人的；state、view、param 是他的
                  player.state、player.view、player.param，整个换掉；message
                  是给他看的一句话，最多 100 个字
                </>
              ),
            },
            {
              name: "能写给谁",
              note: "在这个红包里被判定过、还没结算、在领取范围以内的人。不能写给自己（自己的用 add、settle、player），同一个人不能写两次。写了不能写的人，这次判定算出错",
            },
            {
              name: "别人的状态",
              note: "代码读不到别人的 player.state 和 player.view：要互相看的东西（比如几家的手牌）放在共用的 state 里",
            },
            {
              name: "让人选人",
              note: "投票、送礼、指定对手：附带网页用 hb.people() 拿判定过的人的 id、昵称和头像，点了谁就提交谁的 id",
            },
          ]}
        />
        <Block label="tests.json" code={OTHERS_TESTS} />
      </PageSection>
      <PageSection id="allowed" title="能用的">
        <Fields
          items={[
            {
              name: "Web 标准",
              note: (
                <>
                  完整的 <Code>crypto</Code>、<Code>Intl</Code>、
                  <Code>TextEncoder</Code>、<Code>URL</Code>、<Code>atob</Code>
                  、<Code>btoa</Code> 等
                </>
              ),
            },
            {
              name: "Node 模块",
              note: (
                <>
                  文件开头静态 import，带 <Code>node:</Code> 前缀：
                  {MODULES.map((name, index) => (
                    <span key={name}>
                      {index > 0 && "、"}
                      <Code>{name}</Code>
                    </span>
                  ))}
                </>
              ),
            },
            {
              name: "不能用",
              note: "别的 Node 模块、npm 包、import 别的文件、动态 import()、require、caches。想用第三方库，把要用的部分放进 judge.js。联网要先导出 network（见下一节）。",
            },
            {
              name: "console",
              note: "线上丢弃，只在本地开发包里看得到",
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="network"
        title="联网"
        description="可选：把提交交给你自己的接口判定，或者让你的服务器做运算。不导出 network 就不联网，fetch 会失败。"
      >
        <Block
          label="judge.js"
          code={`// 你自己的后端：token: true，本站转发时加上 X-Hb-Token
export const network = [{ url: "https://api.example.com/hongbao/", token: true }];

export async function judge(submission) {
  let answer;
  try {
    const response = await fetch("https://api.example.com/hongbao/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: submission.user.id, input: submission.input }),
    });
    if (!response.ok) return { message: "服务器忙，稍后再试" };
    answer = await response.json();
  } catch {
    // 超时、连不上、返回的不是 JSON：接住，不加钱；没接住就算代码出错
    return { message: "服务器忙，稍后再试" };
  }
  return answer.right
    ? { add: answer.amount, settle: true, message: answer.say }
    : { message: answer.say };
}`}
        />
        <Fields
          items={[
            {
              name: "network",
              note: '能请求的地址前缀，最多 3 个：https:// 加完整域名和路径，不带端口、? 和 #；不能是 IP、linux.do 和本站。前缀 https://a.com/api 放行 /api、/api/x，不放行 /apix。写在代码里：改它就是改代码，开放后不能改，结束后跟代码一起公开。也能写 { param: "server" }：发红包的人在地址参数 server 里填的地址（比如他自己部署的服务），开放时定下，红包页上写着“发红包的人填的”；你自己的后端写成 { url, token: true }（见下面的“令牌”）。',
            },
            {
              name: "fetch()",
              note: "judge 和 wake 里直接用。每次判定最多 3 个请求，只许 GET 和 POST，请求体最大 16 KB；单个请求 10 秒，返回最大 64 KB，不跟随跳转。等请求的时间不算进 50 毫秒的计算时间，整次判定最多 15 秒。同一个红包同时最多 3 个提交在判或在排，再多的要稍后再试。",
            },
            {
              name: "失败",
              note: "fetch() 抛 TypeError，信息以“联网失败：”开头，写明原因（不在白名单里、超时、返回超过 64 KB、发了 3 个请求……）。可以接住，自己回复领的人；没接住就算代码出错。对方返回 4xx、5xx 不算失败。",
            },
            {
              name: "令牌",
              note: '领的人可以绕过本站直接请求你的接口，那样没有尝试间隔和人机验证。要防，就把地址写成 { url: "https://api.example.com/hongbao/", token: true }：本站转发时加上请求头 X-Hb-Token，是本站签的 JWT（ES256，1 分钟），内容是 iss（https://hb.lafi.sh/judge）、aud（对方的来源）、hongbao（红包编号）、sender（发红包的人的 LINUX DO 数字 ID）、judge 和 judgeVersion（判定器编号和第几版：别人写一个判定器也能请求你的接口，核对 judge 是你的才认）；公钥同附带网页的身份令牌（/api/page-identity/keys），接口只认验得过的请求。要玩法参数和红包状态，读红包信息 /api/hongbao/<红包编号>，见附带网页接入说明的“知道是哪个红包”。发给 { param } 的请求也带它，写成字符串的地址（第三方服务）不带。本站还给每个请求加 X-Hb-Hongbao（红包 ID，公开的，谁都能伪造）和自己的 User-Agent。',
            },
            {
              name: "旧版",
              note: "开放过的红包一直跑开放时的那一版代码，也一直请求你的接口。改接口的返回，或者另做一个判定器共用这个接口时，旧代码发来的请求要照旧回答，不然那些红包会领不到：按 X-Hb-Token 里的 judge 和 judgeVersion 分出是哪一版。判定器在广场里时，你用新版本开放红包之前，别人新发的红包用的也还是旧版。附带网页也一样，见附带网页接入说明的“能做和不能做的”。",
            },
            {
              name: "谁看得到",
              note: "红包皮上标“联网”，列出这些地址；领的人第一次提交前会看到提交可能发送到这些地址。你看得到每次的请求和返回（下载完整记录，能重放）；红包结束后，领的人能看到自己那几次判定的返回内容，别在返回里放不想公开的东西。",
            },
            {
              name: "测试",
              note: (
                <>
                  测试从不真的联网：每条测试（多步的每一步）写{" "}
                  <Code>fetch</Code>
                  ，这次判定的请求拿到的返回；有请求没写返回、写了没用上，都不通过。
                  <Code>npm run simulate -- --live</Code>{" "}
                  从你自己的电脑真的发出去。
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="params"
        title="参数"
        description="可选：同一份代码发出不同的红包。代码声明要填什么，发红包的人在网站上填，判定时在 submission.params 里。会变的东西（答案、范围、次数、几个人能领、题目）写成参数，别写死在代码里。"
      >
        <Block
          label="judge.js"
          code={`export const meta = { name: "猜数字", description: "猜 1 到最大之间的数，猜中的领一份" };

export const params = [
  { key: "max", label: "最大", type: "integer", min: 2, max: 1000, default: 100 },
  { key: "answer", label: "答案", type: "integer", revealAtEnd: true },
  { key: "tries", label: "每人最多猜几次", type: "integer", min: 1, max: 10, default: 5 },
  { key: "winners", label: "几个人能领", hint: "奖池按这么多份平均分", type: "integer", min: 1, max: 100, default: 5 },
];

export const hongbao = { total: { default: 2000 }, prompt: "猜一个整数" };

export function check(params) {
  return params.answer < 1 || params.answer > params.max
    ? [{ key: "answer", message: "答案要在 1 到最大之间" }]
    : [];
}

export function judge(submission, tools) {
  const { input, user, params } = submission;
  const guess = Number(input);
  if (guess === params.answer)
    return { add: tools.money.even(params.winners), settle: true, message: "猜中了" };
  const hint = guess < params.answer ? "小了" : "大了";
  if (user.attempts + 1 < params.tries) return { message: hint };
  return { settle: true, message: \`\${hint}，次数用完了\` };
}`}
        />
        <Fields
          items={[
            {
              name: "params",
              note: "最多 20 项，每项 { key, label, hint, guide, type, default, required, revealAtEnd } 加上类型自己的限制。key 只用字母、数字和下划线；label 是表单上的名字，最多 20 个字；hint 是一句说明，最多 60 个字；guide 是一个 https 链接，表单和判定器页在这一项旁边显示“怎么填 ↗”（部署说明、去哪拿密钥）；required 默认 true，revealAtEnd 默认 false。",
            },
            {
              name: "type",
              note: "text 单行文字（minLength、maxLength，最多 200）；textarea 多行文字（maxLength，最多 2000）；integer 整数（min、max、step）；money 金额，整数分（min 至少 1、max）；time 日期和时间，毫秒，精确到分钟（先后、早晚写在 check 里）；switch 开关；choice 选一个（options：2–20 个 { value, label, hint, set }：选了某一项，set 把别的参数改成这些值，hint 换成这一项的说明）；list 一行一个（minItems、maxItems 最多 100、maxLength）；table 每行几格（columns：1–8 列，每列 text、textarea、integer、money 或 time；textarea 默认最多 200 个字，最多写到 1000；time 最多一列；minRows、maxRows 最多 100）；key 密钥（见下面）；url 地址（见下面）。",
            },
            {
              name: "submission.params",
              note: "网站按声明校验过：文字去掉了首尾空白；没填的选填项，开关是 false，列表和表格是 []，其他是 null。整份最大 16 KB。",
            },
            {
              name: "结束后公开",
              note: "revealAtEnd: true（旧写法 secret: true 同样认）：红包进行中不公开，开放时只公布参数封存值，结束后和代码、种子一起公开，谁都能核对没换过。代码读得到它，回复里会不会透露它，要看代码怎么写。放答案、谜底。表格和列表能先公开前几行，见“定时更新”的 reveal。",
            },
            {
              name: "密钥",
              note: '{ key, label, hint, type: "key", to, header, prefix, required }：发红包的人自己填（比如 AI 服务的密钥），代码读不到（submission.params 里没有它），永远不公开，红包结束后删除。代码请求 to 开头的地址时，本站把它加进请求头 header（默认 Authorization），值是 prefix（默认 "Bearer "）加密钥；to 要在 network 里。to 写 { param: "server" } 就只发给发红包的人在地址参数 server 填的地址。最多 3 项，不能写 default 和 revealAtEnd。领的人每提交一次就可能调一次服务，费用从发红包的人的密钥扣：限制每人能试几次。',
            },
            {
              name: "地址",
              note: '{ key, label, hint, type: "url", guide, required }：发红包的人填一个 https 地址，比如他照你的部署说明在自己的 Cloudflare 账号部署的服务（他自己的 AI、存储和数据，费用归他）。规则同 network 的地址；代码收到的以 / 结尾，比如 https://a.workers.dev/，用 new URL("api/x", params.server) 拼。公开，开放后不能改；最多 3 项，不能写 default 和 revealAtEnd。network 里写 { param: "server" } 判定器才能请求它；密钥的 to 写 { param: "server" } 只发给它；meta.page 写 { param: "server" } 附带网页就放在它下面。怎么搭见开发包 AGENTS.md 的“发红包的人自己部署的服务”。',
            },
            {
              name: "看情况显示",
              note: '任何一项（密钥和地址除外）可以写 when: { param: "mode", is: ["fixed"] }：前面一项选项选的是 is 里的值时才显示（跟着开关写 is: true 或 false）。藏起来的不用填，代码收到 null，红包页也不列。两种做法二选一时用：一个选项当切换器，下面各放各的项。',
            },
            {
              name: "check(params, hongbao)",
              note: "可选：查几项合起来对不对，比如最小不能大于最大、奖池够不够每人 0.01。hongbao 是 { title, total, count, minEach, unit, step, points, openedAt, endsAt }，count、minEach 是兼容旧代码的值，同 submission.hongbao 的；openedAt、endsAt 是开放和截止的时间（毫秒），还没开放时 openedAt 是选好的定时开放时间，没选就是现在。返回 [{ key, message }]（message 最多 100 个字），没问题返回 []。发红包的人填参数时在判定器里跑（边填边查），不能联网，Math.random() 每次都一样。",
            },
            {
              name: "explain(params, hongbao)",
              note: "可选：发红包的人边填边看的说明，把要他自己算的写成算好的数。返回 { hints, warnings, summary }，都可以不写：hints 是参数的 key 对一句话，代替那一项写死的 hint；warnings 是那一项下面的黄字提醒，不拦；summary 是参数下面最多 3 行总结。每句最多 60 个字。hongbao 同 check 的，金额按 hongbao.step 写。改了参数网站就问一次，不能联网，Math.random() 每次都一样。",
            },
            {
              name: "form",
              note: (
                <>
                  可选：参数在你自己的网页上填，写{" "}
                  <Code>{'{ page: "https://…/form" }'}</Code>
                  。发红包的人填参数时点“打开网页”，在弹窗里用这个网页填，本站不再另外画表单。要排好多回合、想边填边看效果的才值得写，三五项参数用不着。网页打不开，或者跳到了别的域名，用这个判定器的红包不能开放，也不能定时；密钥和地址还是在本站填；
                  <Code>check</Code> 照样拦。写法和一个完整的网页，见开发包
                  AGENTS.md 的“用网页填参数”；
                  <Code>npm run page -- --form</Code> 在本地试。
                </>
              ),
            },
            {
              name: "hongbao",
              note: `可选：用它发的红包在“发多少”的默认值和范围，只能收窄本站的规则。total 是 { min, max, default }（金额是整数分；meta.points 的判定器用在三方积分红包上时，三个数都是多少个最小单位）；deadline 是默认截止时长 { value, unit }，最长 90 天，unit 是 minutes、hours 或 days；prompt 是领取提示的默认值，最多 ${JUDGE_LIMITS.promptCharacters} 个字；humanCheck 建议打开领取前人机验证（默认别写，红包作者要求才写）；pageAutoOpen 建议打开红包页时自动打开附带网页（有附带网页才起作用，带网页的都写上）；title、note 是红包标题（最多 100 个字）和说明（最多 2000 个字，一个回车就换行，[文字](#附带网页) 是打开附带网页的按钮）的默认值，挑了这个判定器时替发红包的人填好。没有份数：要几个人能领，做成参数，比如上面的 winners。`,
            },
            {
              name: "meta",
              note: (
                <>
                  可选：判定器的名字（最多 20 个字）和一句说明（最多 60
                  个字），贴代码时自动填好，之后以网站上的为准。page
                  是判定器带的附带网页（https，规则同附带网页），用它发红包时替发红包的人填好；怎么接见{" "}
                  <a
                    href="/help/page"
                    className="text-accent-ink underline underline-offset-2"
                  >
                    附带网页 · 接入说明
                  </a>
                  。points 写 <Code>true</Code>
                  ，判定器才能用在三方积分红包上（别的网站的积分）：这时所有金额都是多少个最小单位，
                  <Code>hongbao.unit</Code>、<Code>hongbao.step</Code>、
                  <Code>hongbao.points</Code>{" "}
                  说是什么积分、最小单位多大，给人看的金额用{" "}
                  <Code>tools.money.format()</Code>；测试和模拟在{" "}
                  <Code>hongbao</Code> 里写 <Code>points</Code>{" "}
                  按三方积分红包跑。不写的只能用在 LDC 和🐟红包上。raise 写{" "}
                  <Code>true</Code>
                  ，用它发的🐟额红包开放以后能加注：
                  <Code>hongbao.total</Code> 和 <Code>hongbao.unclaimed</Code>{" "}
                  会中途变大，其中加注来的是 <Code>hongbao.raised</Code>
                  ；加没加过注，不能影响一个人能不能领、领多少。不写就不能加注。sealed
                  让大家的提交在结束前保密，见
                  <See to="wake">定时更新、微通知和结束前保密</See>。
                </>
              ),
            },
            {
              name: "测试",
              note: (
                <>
                  tests.json 顶层写 <Code>params</Code>
                  ，是每条测试默认用的一份；测试自己也能写 <Code>params</Code>
                  ，没写的项用 default。每条测试的参数都要过声明的校验和
                  check，不然这条不通过。要覆盖几组不同的参数。simulate.json
                  写在顶层。
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="public-view"
        title="公开数据和动态"
        description="可选：让所有人看到红包现在是什么样，比如安全区间、刮开了哪些格子、谁猜了什么。秘密照旧放在 state 里，只有代码看得到。"
      >
        <Block label="judge.js" code={VIEW_EXAMPLE} />
        <Fields
          items={[
            {
              name: "view",
              note: (
                <>
                  <Code>{"{ summary, data }"}</Code>：summary 是一句话，最多 200
                  个字，本站显示在红包页红包皮下面的“红包状态”里；data 是任意
                  JSON，最大 {LIMITS.viewBytes / 1024} KB、最多嵌套 100
                  层，给附带网页用。写了就整个换掉，不写不变，
                  <Code>null</Code> 是清空。所有人都看得到，游客也是：放进 view
                  的就是公开的
                </>
              ),
            },
            {
              name: "announce",
              note: "一条动态，纯文字，最多 100 个字，每次判定最多一条。红包页的“动态”里最新的在上面，本站在前面写上判定的人的头像和昵称，代码冒充不了别人，也不用再写他是谁",
            },
            {
              name: "end",
              note: (
                <>
                  true 就在这次判定后结束红包：这次照常加减、结算，然后照上面的
                  <See to="settle">红包结束</See>
                  一起结算、退回。红包页写“判定器结束了这个红包”。出错、超时的判定不算
                </>
              ),
            },
            {
              name: "setup(params, hongbao, tools)",
              note: (
                <>
                  可选：开放时跑一次，返回 <Code>{"{ state, view }"}</Code>
                  ，是最开始的共用 state 和公开数据；不写就是 state 为
                  null、没有公开数据；还能返回 wakeAt、notices、reveal，见
                  <See to="wake">定时更新</See>。hongbao 同 check 的。里面的{" "}
                  <Code>Math.random()</Code>{" "}
                  来自开放时封存的种子，结束后能核对；不能联网。出错红包就开放不了，草稿留着
                </>
              ),
            },
            {
              name: "测试",
              note: (
                <>
                  expect 里写 <Code>view</Code> 或 <Code>viewIncludes</Code>、
                  <Code>announce</Code>、<Code>end</Code>。
                  <Code>npm run simulate</Code> 先跑
                  setup，每一步打出公开数据和动态；
                  <Code>npm run check</Code>{" "}
                  在公开数据里出现结束后才公开的参数的值时提醒
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="wake"
        title="定时更新、微通知和结束前保密"
        description="可选：分回合的玩法用它。到了定好的时间，网站自动跑一次 wake()，没有人提交也跑：揭晓、用私信叫大家回来、公开下一回合的题目。这里是写法，怎么拼成一局看下一节。"
      >
        <Block label="judge.js" code={WAKE_EXAMPLE} />
        <Fields
          items={[
            {
              name: "wake(input, tools)",
              note: (
                <>
                  到了定好的时间本站跑一次，没有人提交也跑。收到{" "}
                  <Code>{"{ state, params, now, hongbao, players }"}</Code>
                  ：players 是判定过、还没结算的人，每人{" "}
                  <Code>{"{ id, username, pending, state }"}</Code>
                  ，state 是他的 player.state；now
                  是真正开始跑的时间，可能比定的晚。返回{" "}
                  <Code>
                    {"{ state, view, others, wakeAt, notices, reveal, end }"}
                  </Code>
                  ，都可以不写。改不了各人的
                  player.state，也不能只给一个人结算，要结束就写 end。CPU 最多
                  200
                  毫秒，随机数能重放。抛错、返回不对，红包马上暂停领取，恢复不了，所以每种情况都写测试
                </>
              ),
            },
            {
              name: "wake 里联网",
              note: (
                <>
                  导出了 <Code>network</Code> 的，wake 里也能{" "}
                  <Code>fetch()</Code>
                  ，限制同<See to="network">联网</See>
                  ：结果在你自己的服务上，到了时间自己去取，不用等谁来提交。失败要接住，返回{" "}
                  <Code>{"{ wakeAt: now + 60_000 }"}</Code>
                  ，1 分钟后再来；没接住的只再试 5
                  次，还不行红包就暂停。重试会把请求再发一遍，你的服务要能重复收。取结果的那一次离截止留
                  3 小时以上
                </>
              ),
            },
            {
              name: "wakeAt",
              note: "下一次什么时候跑（毫秒），由 setup 或上一次 wake 返回，不写就没有下一次；judge 里不能写。最早 1 分钟后，最晚截止前 1 分钟。写了就要导出 wake，不然测试不通过",
            },
            {
              name: "others",
              note: `这里每项是 { id, add, message, notify, last }，只能写 players 里的人，最多 ${LIMITS.wakeOthers} 项，message 最多 ${LIMITS.wakeMessageCharacters} 个字。人可能更多的，在 judge 里数着人数，满了不收新人`,
            },
            {
              name: "notify、last、notices",
              note: `微通知：notify: true 把 message 用社区私信发给他，用掉他给这个红包预留的 1 条。last: true 是以后不再通知他了（比如他出局了），他没用上的会恢复可用。notices（0–${LIMITS.notices}）是新来的人要先预留几条，setup 和 wake 都能写。第一次提交时网站弹窗问他，条数不够就参加不了，能少就少。参加以后他能在红包页上再加，附带网页也能用 hb.reserve() 请他留到几条`,
            },
            {
              name: "reveal",
              note: "{ rounds: 2 }：结束后公开的表格或列表 rounds，现在就公开前 2 行，setup 和 wake 都能写，只能越来越多。每回合的揭晓时间、题目、背景故事写在一张表里，一回合一行，到那回合才公开。红包页的参数里看得到，附带网页从 hb.ready() 的 hongbao.params.rounds 读",
            },
            {
              name: "meta.sealed",
              note: "结束前保密：meta 里写 sealed: true，红包结束以前，红包站不给红包作者看大家提交了什么，红包作者自己也能参加。这时不能联网，meta.page 要写死网址；谁选了什么，代码也别写进 view 和 announce",
            },
            {
              name: "测试",
              note: (
                <>
                  测试上写 <Code>setup: true</Code> 从刚开放开始，或者和 state
                  一起写之前定下的 <Code>wakeAt</Code>、<Code>reveal</Code>
                  。定时更新是一步 <Code>{"{ wake: true, expect }"}</Code>
                  ，要联网的也写 <Code>fetch</Code>：expect 能写
                  state、view、end、people（多 notify 和 last），还有这次以后的
                  wakeAt、notices 和 reveal（一共公开了几行）
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="rounds"
        title="回合制、能跨天的玩法"
        description={
          <>
            几十到几百人，每回合每人交一次，到时间一起揭晓，隔一会儿或者隔天再来：投票、竞猜、淘汰赛。判定器自己就能做完，不用服务器。照着开发包的
            <KitLink href={`${KIT_URL}/examples/minority`}>
              examples/minority
            </KitLink>
            （少数决：每回合二选一，选到人少的一边才安全，活到最后的分大奖）改，一步步的说明在
            <KitLink href={`${KIT_AGENTS_PAGE_URL}#回合制能跨天的玩法`}>
              AGENTS.md 的“回合制、能跨天的玩法”
            </KitLink>
            。
          </>
        }
      >
        <Fields
          items={[
            {
              name: "一局怎么走",
              note: "setup 开始第 1 回合。judge 记下每个人选了什么。到了时间，wake 算输赢、加钱、告诉每个人结果，同时公开下一回合的题目。揭晓就是下一回合的开始，大家只用记一个时间",
            },
            {
              name: "没揭晓的选择",
              note: "放在他自己的 player.state 里，连同是第几回合，wake 从 players 读。公开数据只写他选了没有。上一回合的清不掉，也不用清：比一比回合数，不是这一回合的就当没来",
            },
            {
              name: "时间",
              note: "两次揭晓至少隔 10 分钟，几百条私信要发好几分钟。最后一次揭晓到截止留 1 小时。一局最好在 7 天以内，再久，预留的微通知可能已经过期。这些用 check 拦住",
            },
            {
              name: "晚了",
              note: "网站停过机，wake 会跑得比定的晚，那段时间大家也交不了。晚得多，就先给大家补几分钟，再揭晓，并在 view 里写一句",
            },
            {
              name: "微通知要几条",
              note: "还会通知他几次就写几条：开始写一共几回合，揭晓以后写还剩几回合，不能再加入了写 0。一回合发一条，结果和下一题写在一起",
            },
            {
              name: "私信怎么写",
              note: "先写他怎么样了（“你选对了，得小奖 0.50。”），再写几点以前要做什么（“第 2 回合 10月25日 21:00 前选：……”），最后写这回合的结果。私信前面有“@红包作者 的红包：”，整条最多 200 个字，多的从后面截掉，自己写的留在 170 个字左右。红包的网址由网站写在下面，怎么交写在 view.summary 里",
            },
            {
              name: "奖金",
              note: "平分时向下取整，零头留给最终奖。出局的人以前得的，也等红包结束一起结算。一样多、没人来、剩下的人一起出局，都要想好钱归谁",
            },
            {
              name: "几百人",
              note: `view.data 最大 ${LIMITS.viewBytes / 1024} KB：一个人写成一小段文字，题目用 reveal 公开，名字和头像让网页用 hb.people() 拿，都不写进去。公开的东西没变，就别写 view。wake 一次最多 ${LIMITS.wakeOthers} 人，在 judge 里数着，满了不收新人`,
            },
            {
              name: "附带网页",
              note: '用 view.data 里的时间和 hb.now() 倒数，数到 0 写“正在揭晓”，等 hb.on("view") 收到新的再换。他不想预留微通知，hb.submit() 的 reason 是 notices：没有提交，不是出错。出题的就是红包作者，昵称和头像在 hongbao.sender',
            },
            {
              name: "更热闹",
              note: (
                <>
                  网页可以连自己的后端：一个 Cloudflare Worker，每个红包一个
                  Durable
                  Object，大家看得到谁在线、能扔表情。没揭晓的选择绝不发给它；输赢和钱只认判定器，后端连不上也照样能玩。它怎么知道是谁，见
                  <a
                    href="/help/page#identity"
                    className="text-accent-ink underline underline-offset-2"
                  >
                    认出看的人
                  </a>
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="events"
        title="事件处理函数"
        description={
          <>
            judge.js
            的另一种写法，在分步开放：发生一件事，本站就执行对应的那个函数。每个人要有自己的倒数、点「开」先参加、结束时把剩下的分掉，或者自己的后端要主动推送结果，才需要它；别的玩法照旧写
            judge()，两种写法会一直都能用。还没开放给你时，部署会直接说。完整的规则和两份能直接改的模板在
            <KitLink href={`${KIT_AGENTS_PAGE_URL}#事件处理函数`}>
              AGENTS.md 的“事件处理函数”
            </KitLink>
            。
          </>
        }
      >
        <Block label="judge.js" code={HOOKS_EXAMPLE} />
        <Fields
          items={[
            {
              name: "玩家的事",
              note: (
                <>
                  <Code>onUserJoin</Code>{" "}
                  有人参加：点「开」就是，不用输入，能返回{" "}
                  <Code>{'{ refuse: "人满了" }'}</Code> 拒绝；
                  <Code>onUserSubmit</Code> 参加过的人提交；
                  <Code>onUserTimer</Code> 给某个人定的时间到了
                </>
              ),
            },
            {
              name: "红包的事",
              note: (
                <>
                  <Code>onHongbaoOpen</Code> 开放；<Code>onHongbaoTimer</Code>{" "}
                  给整个红包定的时间到了；<Code>onHongbaoRaise</Code> 有人加注；
                  <Code>onHongbaoEnd</Code>{" "}
                  到截止时间或者红包作者提前结束，结算以前执行一次
                </>
              ),
            },
            {
              name: "后端的事",
              note: (
                <>
                  <Code>onBackendUserEvent</Code> 你的后端替参加过的人提交，要写{" "}
                  <Code>export const onBackendUserEvent = onUserSubmit</Code>；
                  <Code>onBackendEvent</Code> 你的后端推送一件关于整个红包的事
                </>
              ),
            },
            {
              name: "收到什么",
              note: (
                <>
                  都是 <Code>(input, tools)</Code>。每个都有
                  now、params、hongbao、state、claims；有人提交的多 player 和
                  input，别的多 players（参加过、还没结算的人）
                </>
              ),
            },
            {
              name: "返回什么",
              note: (
                <>
                  <Code>
                    {"{ players, state, view, timer, notices, reveal, end }"}
                  </Code>
                  ，都可以不写。players
                  每人一项，提交的人自己也写在里面：add、settle、state、view、message、notify、timers、reminders、announce。先算扣的，再算加的
                </>
              ),
            },
            {
              name: "timer 和 timers",
              note: "定时往后取到整分钟，最快 1 分钟以后，每人最多 5 个；比截止时间还晚的不执行。reminders 只发私信、不执行代码，要玩家自己在附带网页上打开",
            },
            {
              name: "onHongbaoEnd",
              note: "任何时候的待结算都要能直接发出去：它报错时不会再来一次，本站按已经记好的待结算发钱。联网失败要接住，返回 { retryAfter: 30 }，30 秒后再执行，从第一次起 3 分钟以内有效",
            },
            {
              name: "后端推送",
              note: (
                <>
                  <Code>export const backend</Code>{" "}
                  写后端的域名；后端用自己的私钥给每个事件签名，公钥放在{" "}
                  <Code>/.well-known/hb-keys.json</Code>
                  。签名、发送、等结果、重试的代码能直接拿去用：
                  <KitLink href={`${KIT_URL}/examples/forum-guess`}>
                    examples/forum-guess
                  </KitLink>
                </>
              ),
            },
            {
              name: "meta.pageOnly",
              note: "锁住输入框：点「开」直接打开附带网页，参加由网页调 hb.join()",
            },
            {
              name: "联网的 only",
              note: (
                <>
                  <Code>{'{ url, token: true, only: ["onHongbaoEnd"] }'}</Code>
                  ：只让列出的函数联网。提交时也联网的，要一个一个判定，人多了就排队
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="random"
        title="随机数"
        description="本站开放时生成一个秘密种子，只公布它的封存值，结束后公开种子。同一个种子、同一个人、同一个第几次，本地和线上取出来的数一模一样。"
      >
        <Fields
          items={[
            {
              name: "tools.random",
              note: (
                <>
                  这一次提交的：同一个人每次提交拿到的都不同。
                  <Code>Math.random()</Code>{" "}
                  也是它。领的人能靠反复提交来重新抽：如果拒绝时的回复能看出抽到了什么，就按
                  attempts 限制次数，或者改用 userRandom
                </>
              ),
            },
            {
              name: "tools.userRandom",
              note: "这个人固定的：提交几次都拿到同一组，适合“每人抽一次签”",
            },
            {
              name: "用法",
              note: (
                <>
                  <Code>next()</Code>（[0, 1)）、<Code>int(min, max)</Code>
                  （含两端）、<Code>pick(items)</Code>、
                  <Code>shuffle(items)</Code>
                </>
              ),
            },
            {
              name: "真随机",
              note: (
                <>
                  <Code>crypto.getRandomValues</Code>{" "}
                  能用，但重放对不上，部署时会提醒
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="tools"
        title="tools"
        description="全是同步的，本地和线上同一份实现。"
      >
        <Fields
          items={[
            {
              name: "money",
              note: (
                <>
                  按“奖池里还没被占的分成 n
                  份”算，已经领到钱的人算用掉的份，剩下最后一份时给全部：
                  <Code>even(n)</Code> 平均（向下取整）；
                  <Code>lucky("double", n)</Code> 拼手气，微信同款（二倍均值），
                  <Code>lucky("bounded", n)</Code> 支付宝同款（均值上下 50%）；
                  <Code>format(2000)</Code> 得 "20.00"。n 不传就是{" "}
                  <Code>hongbao.count</Code>（每份约 1 LDC），大奖池会分得很碎，
                  <Code>npm run check</Code> 会提醒：要分成几份就传
                  n，最好做成参数
                </>
              ),
            },
            {
              name: "code",
              note: (
                <>
                  <Code>personal(key, parts, length?)</Code>{" "}
                  个人口令（HMAC-SHA256 转 Crockford Base32，默认 10 位）；
                  <Code>totp(secret, options?)</Code> 动态口令，兼容验证器 App；
                  <Code>window(seconds)</Code> now 落在第几个时间段；
                  <Code>same(input, code)</Code>{" "}
                  宽松比较（不分大小写，O=0、I/L=1，忽略空格和横线）
                </>
              ),
            },
            {
              name: "text",
              note: (
                <>
                  <Code>normalize(text)</Code>
                  ：NFKC、去零宽字符、合并空白、转小写
                </>
              ),
            },
            {
              name: "time",
              note: (
                <>
                  <Code>parts(timeZone?)</Code>：now 的年月日时分秒和 weekday（1
                  是周一），默认 Asia/Shanghai
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="tests"
        title="测试"
        description={`tests.json 是一个对象，测试写在它的 tests 里。一条测试就是一次提交，只写跟它有关的；也可以写 steps，让几个人依次提交。所有测试加起来最多判定 ${JUDGE_LIMITS.tests} 次（一步算一次）。测试只在部署时用来检查代码，不会公开。`}
      >
        <Block label="tests.json" code={TESTS} />
        <Fields
          items={[
            {
              name: "默认",
              note: "2026-10-24 12:00（北京时间）提交；测试用户 tester（ID 10000、Lv2、之前没被判定过）；总奖池 10000（100.00），提交前 1 小时开放、后 1 天截止；还没人领、没有玩过的人、状态 null、固定的种子",
            },
            {
              name: "可以写",
              note: (
                <>
                  和代码收到的 submission 同名：<Code>now</Code>（毫秒或带时区的
                  ISO 时间）、<Code>user</Code>、<Code>hongbao</Code>（
                  <Code>title</Code>、<Code>total</Code>、<Code>openedAt</Code>
                  、<Code>endsAt</Code>，不能写 count、minEach）、
                  <Code>claims</Code>
                  （前面已经结算、领到钱的人：写数字补上这么多条占位记录，每人约
                  1 LDC，或者写完整列表）、<Code>state</Code>、<Code>seed</Code>
                  （64 位十六进制）；还有 <Code>players</Code>
                  ：前面已经玩过、还没结算的人，名字对应{" "}
                  <Code>{"{ pending, state, view }"}</Code>
                  ，这次提交的人也可以在里面（单次测试按 user.username）。
                  remaining、unclaimed 和兼容旧代码的几项由 claims 和 players
                  推出来，不能写
                </>
              ),
            },
            {
              name: "只能写",
              note: "线上可能出现的情况：now 在开放和截止之间；已领的按先后、不早于开放、不晚于 now；已领的加上 players 的待结算要少于总奖池（占满了红包就结束了）；已领的人不重复，提交的人和 players 里的人都不在已领的里面；state 不超过 64 KB、嵌套不超过 100 层，players 每人的 state、view.data 不超过 4 KB。不然这条测试本身不通过",
            },
            {
              name: "steps",
              note: (
                <>
                  不写 input，写 steps：每一步{" "}
                  <Code>{"{ who, input, expect }"}</Code>，可选{" "}
                  <Code>level</Code>（默认 2）、<Code>at</Code>
                  （默认上一步往后 1 分钟，第一步是 now）。同一个 who
                  是同一个人；共用的状态、每个人的待结算和状态、已经结算的、被判定过几次、奖池都像线上一样往下传。已经结算的人、或者红包结束了还提交，这一步不通过
                </>
              ),
            },
            {
              name: "fetch",
              note: (
                <>
                  联网的代码：这次判定的请求拿到的返回（多步的写在每一步上），最多
                  3 个，每个{" "}
                  <Code>
                    {"{ url, method, status, headers, json 或 text }"}
                  </Code>
                  ，或 <Code>{"{ url, method, error }"}</Code>
                  （"timeout"、"unreachable"、"too-big"）。请求按方法和完整地址对上；有请求没写返回、写了没用上，都不通过
                </>
              ),
            },
            {
              name: "expect",
              note: (
                <>
                  写了才比，什么都不写就只看能不能跑通：<Code>add</Code>
                  （代码给提交的人的）、<Code>settle</Code>
                  （代码有没有说给他结算）、<Code>pending</Code>
                  （他这次以后的待结算，结算以后是 0）、<Code>settled</Code>
                  （他结算的金额，可以是 0；还没结算写 null）；
                  <Code>player</Code>（他这次以后的
                  state、view，写了哪项那项整份比）或{" "}
                  <Code>playerIncludes</Code>（只比写了的键）；
                  <Code>people</Code>（按名字，这些人这次以后的
                  pending、settled、state 或 stateIncludes、view 或
                  viewIncludes，和 others 这次写给他的 message，没写给他写
                  ""）；<Code>message</Code>（逐字）或{" "}
                  <Code>messageIncludes</Code>（含这几个字）；
                  <Code>state</Code>（共用的状态，整份，键的顺序不算）或{" "}
                  <Code>stateIncludes</Code>（只比写了的键，数组整个比）；
                  <Code>view</Code>（这次以后的公开数据，没有写 null）或{" "}
                  <Code>viewIncludes</Code>；<Code>announce</Code>
                  （这次的动态，没有写 ""）；<Code>end</Code>
                  （这次以后红包结束了没有：end 结束的，或者奖池占满了）。
                  <Code>ok</Code>、<Code>amount</Code>{" "}
                  是简写：这次有没有给他结算并且领到钱（结算 0
                  不算）、领到多少。add 是代码给的数，实际加上的看
                  pending。代码返回协议以外的字段也算不通过；不一样的地方一起列出来
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection id="errors" title="出错和限制">
        <Panel className="grid gap-1.5 px-4 py-3 text-sm text-ink-2">
          <p>
            每次判定 CPU 最多 50
            毫秒。抛错、超时、返回不对都算出错：这次没有判定，什么都不加减，也不算被判定过一次；领的人看到“判定器出错了，这次没有判定，可以再提交一次。”，你在出错记录里看到原因（那里写成“代码报错”“超时”“结果不合规定”）。返回不对是指：add
            不是整数，settle 不是 true 或 false，ok 和 add 一起写，ok: true 不写
            amount，others 写了不能写的人，message 超过{" "}
            {JUDGE_LIMITS.messageCharacters} 个字，state 转不成
            JSON、超过大小或嵌套太深，param 不合规则，view.data 超过{" "}
            {LIMITS.viewBytes / 1024} KB。连续出错 5
            次自动暂停领取，暂停后可以提前结束。
          </p>
          <p>
            代码最大 {JUDGE_LIMITS.codeBytes / 1024} KB；共用的状态{" "}
            {JUDGE_LIMITS.stateBytes / 1024} KB，公开数据的 data{" "}
            {LIMITS.viewBytes / 1024} KB，每个人的状态和只给他看的数据各 4
            KB；others 最多 10 个人；回复 {JUDGE_LIMITS.messageCharacters}{" "}
            个字，输入 {JUDGE_LIMITS.inputCharacters} 个字。
          </p>
          <p>
            平台不限提交次数，也不替代码拦人：要限次数就按{" "}
            <Code>user.attempts</Code> 自己拒绝，并在 message 里说清楚。
          </p>
        </Panel>
      </PageSection>
      <PageSection
        id="v4"
        title="从第四版改过来"
        description="按旧规则（有份数）写的判定器，网站上标“旧判定器”，要按新规则重新跑一遍测试才能发新红包；重新跑不算部署，不扣次数。已经开放的红包照开放时的规则跑完。测试不过，就照下面改，再部署新版本。"
      >
        <Fields
          items={[
            {
              name: "代码",
              note: (
                <>
                  <Code>{"{ ok: true, amount }"}</Code>、
                  <Code>{"{ ok: false }"}</Code> 照旧能用。<Code>even()</Code>、
                  <Code>lucky()</Code> 传上 n（以前的份数），最好做成参数；用{" "}
                  <Code>hongbao.count</Code>、
                  <Code>hongbao.remainingCount</Code>、<Code>share</Code>{" "}
                  数份数的地方，换成自己的参数和 <Code>hongbao.unclaimed</Code>
                </>
              ),
            },
            {
              name: "导出的 hongbao",
              note: "删掉 count 和 minEach，npm run check 会提醒",
            },
            {
              name: "测试",
              note: "hongbao 里删掉 count 和 minEach；expect 里的 asked 换成 add，note 删掉；“最后一份发完剩下的”这类断言按新规则改：没有最后一份了，even(n) 分到第 n 个人时给全部",
            },
          ]}
        />
      </PageSection>
    </HelpFrame>
  );
}
