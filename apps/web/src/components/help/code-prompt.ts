import { JUDGE_LIMITS } from "@hb/contracts";
// The sizes come from the runtime itself: this page once said 64 KB while
// the runtime refused past 16 KB (sweep 2026-11-21).
import { HOOK_LIMITS } from "../../../../../kit/runtime/hooks.mjs";
import { LIMITS } from "../../../../../kit/runtime/verdict.mjs";
import { KIT_AGENTS_URL, KIT_URL } from "../../lib/judge";
import { approachLead, guideLines, keyPoints } from "../../lib/kit-guide";

export const MODULES = [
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

const KB = 1024;

/**
 * For a chat AI, whole: where everything is, the key points and the tables
 * of /help/start, how judge.js is written in one go, then the sender's own
 * game. /help/code is drawn in the browser, so an agent that fetches it
 * reads nothing: AGENTS.md is its text.
 */
export const codePrompt = (
  origin: string,
) => `你要帮我写一个“代码判定红包”的判定器：judge.js、它的测试 tests.json，和模拟一局用的 simulate.json（lafish的红包站）。按这个次序来：先把玩法问清楚，再照“红包的一生”说一遍每个时候做什么，按需要挑能力，选一种做法，跟我确认以后再写代码和测试。

资料（下面的规则是摘要，细节以这些为准）：
- 本地开发包：${KIT_URL} ，用 npx degit LeUKi/hb/kit 我的红包 取到本地，里面有能跑通的模板、例子、npm test、npm run check 和 npm run simulate。
- 开发包里写给 AI 的完整说明 AGENTS.md（纯文本，能直接读）：${KIT_AGENTS_URL}
- 开发文档：${origin}/help/code ，附带网页的接入说明：${origin}/help/page （都要用浏览器打开，直接抓取读不到内容）

要点（先读）：
${keyPoints}

先想玩法，这几件事没说的就问我：
${guideLines.questions}

红包的一生，到了哪一步，红包站就执行 judge.js 里对应的函数：
${guideLines.moments}

按需要挑能力：
${guideLines.abilities}

选做法。${approachLead}
${guideLines.approaches}

judge.js 怎么写：
- 它是一个 ES 模块，导出上面那几个函数里用得到的，onUserJoin 和 onUserSubmit 至少写一个。每个都是 (input, tools)，可以是 async，返回同一种格式。没写的函数，红包站不执行。不要写 judge()、wake()、setup()，那是以前的写法。
- 每个人在一个红包里最后只结算一次。每次执行，代码说给谁加或减多少；代码说“结算”，或者红包结束，这个人那时的钱一次发出去。没有份数，只有总奖池。
- 金额都是整数，单位是分（0.01），不带币种；时间都是毫秒。
- 每个函数都收到：now（执行的时间，Date.now() 也是它）；params（发红包的人填的参数，没声明是 {}）；hongbao：{ title, total（总奖池，含加注的）, raised（其中加注来的）, unclaimed（奖池里还没被占的：总奖池减去已经结算的，再减去大家的待结算）, openedAt, endsAt, unit, step, points }；state（代码上次存的 JSON，整个红包共用一份，最开始是 null；几个人同时点也是一次接一次算的，后一次一定拿得到前一次写完的）；claims（已经结算、领到钱的人，按先后，每条 { user: { id, username }, amount, input, at }）。
- 有人参加、提交的（onUserJoin、onUserSubmit、onBackendUserEvent）另外收到：player，就是这个人 { id（LINUX DO 数字 ID）, username, name（昵称）, avatar（没有时 null）, level（信任等级 0–4，没有时 null）, attempts（这一次以前提交过几次，出错不算；写了 onUserJoin 的，参加算第 1 次）, pending（待结算）, state（代码给这个人存的，最开始 null）}；param（从哪个链接来的，链接后面 ?p= 的值，没有时 null，谁都能改，只当线索）；source（"viewer" 是浏览器，"token" 是个人令牌，"backend" 是你的后端）。提交的还有 input：一行，已去掉首尾空白，1–${JUDGE_LIMITS.inputCharacters} 个字，区分大小写。
- 别的函数（onHongbaoOpen 除外）收到 players：参加过、还没结算的所有人，每人和 player 一样。onUserTimer 还有 timers：[{ player, due: [{ key, at }] }]；onHongbaoRaise 还有 raises：[{ id, username, amount, at }]；onBackendEvent 还有 event：{ id, type, at, data }；onHongbaoEnd 还有 reason（"deadline" 或 "sender"）、events（收下了没来得及执行的 onBackendEvent 事件）、canRetry。
- 返回 { players, state, view, timer, notices, reveal, end }，都可以不写，没写的不变，什么都不改返回 {}：
  - players：每人最多一项，提交的人自己也写在这里。每项 { id, add, settle, state, view, param, message, notify, last, timers, reminders, announce }，只有 id 必须写。只能写参加过、还没结算的人（没写 onUserJoin 的，提交过就算参加），写别人算出错。参加和提交时一次最多改本人和另外 ${HOOK_LIMITS.others} 人，onHongbaoEnd ${HOOK_LIMITS.endPeople} 人，别的 ${HOOK_LIMITS.people} 人。
  - add：给这个人加多少，整数分，可以是负数。settle: true：现在就结算，之后不能再提交。
  - 每人的 state：代码给这个人存的，最大 4 KB，只有代码看得到，下次在 player.state 里收到；处理提交时读不到别人的。每人的 view：只给这个人看的 { summary（最多 200 个字，显示在红包页“我的结果”上面）, data（最大 4 KB，给附带网页用）}，只写不读，以后要用的也放进 state。
  - message：给这个人的一句话，纯文字，参加和提交时最多 ${HOOK_LIMITS.messageCharacters} 个字，别的函数最多 ${HOOK_LIMITS.longMessageCharacters} 个字。announce：一条动态，最多 100 个字，红包站在前面写上这个人的名字；参加和提交时只有本人那一项能写，别的函数一次最多写进 ${HOOK_LIMITS.announces} 条，按 players 里写的先后，后面的丢掉，不算出错：几十个人可能同一分钟到期的，把值得大家看的排在前面。
  - param：这个人分享红包时链接后面带的 ?p=，1–64 个字母、数字、- 或 _；拉人来玩的玩法（帮砍、拼车）用它。
  - 最外层的 state：共用的，写了就整个换掉，最大 ${JUDGE_LIMITS.stateBytes / KB} KB，只有代码看得到。最外层的 view：公开数据 { summary, data }，没登录的人也看得到，summary 最多 200 个字，显示在红包页的“红包状态”里，data 最大 ${LIMITS.viewBytes / KB} KB；秘密别放进去。
  - end: true：执行完就结束红包，还没结算的人一起结算，没发完的照提前结束的规则退回。
- 钱怎么算：同一次返回里先算扣的，再算加的。待结算扣到 0 为止；加的合起来不超过 hongbao.unclaimed，超出的加不上；扣掉的钱回到奖池。结算每人只有一次，是 0 就不发。unclaimed 变成 0 的那一刻红包马上结束。红包结束时，还没结算的人由红包站一起结算。红包作者自己也能玩，结算时不付款，钱留在奖池。规则里该结束的时候（机会用完、牌打完）写 settle: true。有人有待结算以后，红包作者就不能提前结束红包。
- 参加（onUserJoin）：写了它，点「开」就是参加，不用输入，参加过才能提交；不让进返回 { refuse: "人满了" }。一句口令就领完的玩法别写它，第一次提交就算参加。写了 onHongbaoEnd 的红包最多 ${HOOK_LIMITS.endPeople} 人参加；靠一次定时给所有人发钱的，自己数着，满 ${HOOK_LIMITS.people} 人就拒绝。
- 定时：最外层写 timer: 毫秒时间，到时间执行 onHongbaoTimer，同时只有一个。某个人的写在这个人那一项，比如 timers: { die: now + 30 * 60_000 }，名字自己起，只能用字母、数字、- 和 _；到时间执行 onUserTimer，每人最多 ${HOOK_LIMITS.timers} 个在等。快到点先提醒这个人的，同时定两个：早几分钟的到了写 notify: true，晚的到了才扣钱。再写一次是改时间，写 null 是取消。都往后取到整分钟，最快 1 分钟以后；到截止时间或更晚的不执行，也不报错，收尾的事写在 onHongbaoEnd 里。到点以前收下的提交先判，正好到点或更晚的排在定时后面。网站停过机时会晚执行，那段时间大家也交不了：晚了好几分钟的，先补几分钟，别直接扣。写了哪种定时，就要导出对应的函数。定时执行时抛错、返回不对，红包马上暂停领取，恢复不了，所以每种情况都要有测试。
- 微通知：某个人那一项写 notify: true（要有 message），这句话同时用社区私信发给这个人，用掉对方预留的 1 条；以后不再通知了写 last: true。最外层的 notices（0–${LIMITS.notices}）是以后新来的人参加时要先预留几条，条数不够的人参加不了，所以还会通知几次就写几条，能少就少，不能再加入了写 0；次数说不准的写 2–3，用完了就不发，不算出错，玩家能在红包页上再加。私信整条最多 200 个字，message 留在 170 个字左右：先写这个人怎么样了，再写几点以前要做什么，最后写结果；网址由红包站另起一行写。
- 提醒：某个人那一项写 reminders: [{ key, at, title（最多 ${HOOK_LIMITS.reminderTitleCharacters} 个字）, message（最多 200 个字）}]，每次写都整个换掉，最多 ${HOOK_LIMITS.reminders} 条。到时间只发私信，不执行代码。要玩家自己在附带网页上打开才会发（hb.reminders()、hb.remind(key, on)），每打开一条用掉 1 条微通知。
- 先公开前几行：返回 reveal: { rounds: 2 }，revealAtEnd 的表格或列表 rounds 现在就公开前 2 行，只能越来越多。每回合的题目、时间写在一张表里，一回合一行，别抄进 view。
- 结束前保密：meta 里写 sealed: true，红包结束以前，红包站不给红包作者看大家提交了什么；这时不能联网，不能有后端，meta.page 要写死网址，谁选了什么也别写进 view 和 announce。
- 红包结束时（onHongbaoEnd）：到截止时间或红包作者提前结束时，结算以前执行一次，没回来的人也能在这里分到钱。代码自己 end: true、奖池正好分完、出错暂停以后结束、被站长停用的，不执行它。它报错时不会再来一次，红包站按已经记好的待结算发钱，所以任何时候的待结算都要能直接发出去。红包作者提前结束时也执行它（reason 是 "sender"，这时还没有人有待结算）：“剩下的平分”会把整个奖池分给参加过的人，不想这样就返回 {}。联网失败接住，canRetry 是 true 就返回 { retryAfter: 30 }（5–60 秒，从第一次起 3 分钟以内有效），是 false 就给每个人写清楚原因。
- 加注：meta 里写 raise: true，🐟额红包开放以后能加注，hongbao.total、unclaimed 中途变大，所以每次都按这次拿到的数算；要做点什么才写 onHongbaoRaise。加没加过注，不能影响一个人领多少。
- 联网：导出 network，列出能请求的地址前缀，最多 3 个，比如 export const network = [{ url: "https://api.example.com/hongbao/", token: true, only: ["onHongbaoEnd"] }]。https:// 加完整域名和路径，不带端口、? 和 #，不能是 IP、linux.do 和红包站。token: true 是带上红包站签的 X-Hb-Token，自己的后端都写；第三方服务写成字符串。only 是只让哪几个函数联网：提交时联网的要一个一个执行，连正在判的同时最多 3 个，不需要就一定写上。写 { param: "server" } 是发红包的人在地址参数 server 填的地址。一次执行最多 3 个请求，只许 GET 和 POST，请求体最大 16 KB，返回最大 256 KB，单个请求 10 秒，一共 15 秒，不跟随跳转。连不上、超时 fetch() 抛错，要接住；返回 4xx、5xx 不抛错，要看 response.ok。不导出 network 就不能联网，onHongbaoOpen 里不能联网。
- 后端推送：export const backend = "https://game.example.com"（只到域名；也能写 { param: "server" }）。后端替参加过的人提交，写 export const onBackendUserEvent = onUserSubmit;；推送一件关于整个红包的事，写 onBackendEvent。后端那边的签名、发送、重试直接用开发包 examples/forum-guess/service/push.mjs。
- 谁信谁：网页发来的请求验 hb.identity() 的令牌（iss ${origin}），判定器发来的请求验 X-Hb-Token（iss ${origin}/judge），两种同一把公钥 ${origin}/api/page-identity/keys，都带 hongbao、sender（发红包的人的数字 ID）和 judge（判定器编号，核对是自己的判定器）；后端要参数和红包状态，读红包信息 ${origin}/api/hongbao/<红包编号>。昵称、hb.ready() 里的参数、X-Hb-Hongbao 和网页交来的分数都可能是伪造的；钱只由判定器发，后端的结果要判定器核对。
- 每次执行可能在不同的沙箱里，不要靠全局变量记东西，要记的放进 state。
- 能用：Web 标准（完整的 crypto、Intl、TextEncoder、URL、atob、btoa 等）。Node 模块只能在文件开头静态 import，必须带 node: 前缀：${MODULES.join("、")}。
- 不能用：别的 Node 模块、npm 包、import 别的文件、动态 import()、require、caches。console 的输出线上丢弃。
- 时间：参加和提交每次 CPU 最多 50 毫秒，别的最多 200 毫秒，等联网的时间不算。抛错、超时、返回不对，这一次什么都不改；提交连续出错 5 次，红包暂停领取。

参数（会变的东西都写成参数，发红包的人在网站上填，在 params 里收到）：
- export const params = [ … ]，最多 20 项，每项 { key（字母、数字、下划线）, label（最多 20 个字）, hint（最多 60 个字）, guide（https 链接，显示“怎么填 ↗”）, type, default, required（默认 true）, revealAtEnd（默认 false） } 加上类型自己的限制。
- type：text（minLength、maxLength ≤ 200）、textarea（maxLength ≤ 2000）、integer（min、max、step）、money（整数分，min ≥ 1、max）、time（毫秒，精确到分钟；不能写 default、min、max，先后、早晚写在 check 里）、switch、choice（options：2–20 个 { value, label, hint, set }，set 是选了这一项时把别的参数改成的值）、list（一行一个，minItems、maxItems ≤ 100、maxLength）、table（columns：1–8 列 { key, label, type: text | textarea | integer | money | time, required }，time 最多一列，minRows、maxRows ≤ 100）、url（发红包的人填一个 https 地址，收到的以 / 结尾，最多 3 项，不能写 default 和 revealAtEnd）、key（密钥）。没填的选填项，开关是 false，列表和表格是 []，其他是 null。
- revealAtEnd: true 的参数红包进行中不公开，结束后公开，代码读得到：放答案、谜底。
- 密钥：{ key, label, hint, type: "key", to, header, prefix }，发红包的人自己填，代码读不到，永远不公开；代码请求 to 开头的地址时，红包站把它加进请求头 header（默认 Authorization），值是 prefix（默认 "Bearer "）加密钥。to 要在 network 里，也能写 { param: "server" }。最多 3 项。别人的密钥只用它，别放进普通参数。
- when: { param, is }：前面一项选的是 is 里的值时才显示这一项（开关写 is: true 或 false），藏起来的收到 null。
- export function check(params, hongbao)：查几项合起来对不对，返回 [{ key, message }]，没问题返回 []。export function explain(params, hongbao)：发红包的人边填边看的说明，返回 { hints: { key: 一句话 }, warnings: { key: 黄字提醒，不拦 }, summary: [最多 3 行] }，每句最多 60 个字。hongbao 是 { title, total, unit, step, points, openedAt, endsAt }。
- export const hongbao = { total: { min, max, default }, deadline: { value, unit }, prompt, pageAutoOpen, title, note } 是“发多少”的默认值和范围：prompt 是领取提示（最多 ${JUDGE_LIMITS.promptCharacters} 个字），带网页的写 pageAutoOpen: true，title 最多 100 个字，note 最多 2000 个字，[文字](#附带网页) 是打开附带网页的按钮。
- export const meta = { name（最多 20 个字）, description（最多 60 个字）, page（附带网页，https）, pageOnly（true 是锁住输入框，点「开」直接打开网页，参加由网页调 hb.join()）, points（true 是也能用在三方积分红包上，这时金额都是多少个最小单位，给人看的金额用 tools.money.format()）, raise, sealed }。

tools 全是同步的：
- tools.random（这一次执行的，Math.random() 也是它）和 tools.userRandom（这个人固定的，提交几次都一样，只有 onUserJoin、onUserSubmit、onBackendUserEvent 里有）：next()（[0, 1)）、int(min, max)（含两端）、pick(items)、shuffle(items)。都能复现：红包结束后公开种子，谁都能核对。crypto.getRandomValues 是真随机，能用但没法核对。
- tools.money：按“奖池里还没被占的分成 n 份”算，已经领到钱的人算用掉的份，剩下最后一份时给全部：even(n)（平均，向下取整）、lucky("double", n)（拼手气，二倍均值）、lucky("bounded", n)（均值上下 50%）；n 一定要写，最好做成参数。format(2000) 得 "20.00"。
- tools.code：personal(key, parts, length?)（按人生成口令）、totp(secret, { step, digits, offset })（动态口令，兼容验证器 App）、window(seconds)（now 落在第几个时间段）、same(input, code)（宽松比较）。
- tools.text.normalize(text)：NFKC、去零宽字符、合并空白、转小写。
- tools.time.parts(timeZone?)：now 的 year、month、day、hour、minute、second、weekday（1 是周一），默认 Asia/Shanghai。

tests.json 是一个对象 { "$schema": "./tests.hooks.schema.json", "params": {…}, "tests": [ … ] }，只是数据：
- 一条测试是一步或者一串 steps。一步写执行哪个函数：{ "hook": "onUserJoin", "who": "小明", "expect": {…} }；提交直接写 { "who": "小明", "input": "大", "expect": {…} }；到了时间写 { "hook": "onHongbaoTimer" } 或 { "hook": "onUserTimer" }，执行正在等的那一次；结束写 { "hook": "onHongbaoEnd" }。中间有定时到期，就要写出那一步，不写就不通过；要测快结束时的，用 now、players、state 从那时开始，不用写几十步。每一步都要有 expect，没有要比的写 {}。另外能写 at（什么时候，默认上一步 1 分钟后）、level、param、fetch。同一个 who 是同一个人，状态、待结算、奖池一步步往下传。
- 第一步之前的样子：open: true 从刚开放开始，先执行 onHongbaoOpen；或者自己摆好 state、timer、players（参加过的人，按名字：{ "小明": { "pending": 50, "state": {}, "timers": { "die": "2026-10-24T12:30:00+08:00" } } }）、claims、hongbao（title、total、openedAt、endsAt）、now（毫秒或带时区的 ISO 时间）。没写的用默认：2026-10-24 12:00（北京时间），总奖池 10000，1 小时前开放，1 天后截止。写了 open: true 的，onHongbaoOpen 返回的写在 expectOpen 里比。
- 加注：某一步写 "raise": 500，就是这一步以前有人加注了 500 分；写了 onHongbaoRaise 的，写成一步 { "hook": "onHongbaoRaise", "raises": [{ "who": "小李", "amount": 500 }] }。三方积分红包：hongbao 里写 "points": { "name": "星星", "unit": "星星", "step": "1" }，total 和金额都是多少个最小单位。
- expect 写了才比：player（参加或提交的这个人：add、pending（这一步以后的待结算，结算以后是 0）、settled（结算了多少，还没结算写 null；没有 settle 这一项）、message、state、view、param、notify、last、announce、timers、reminders）、people（别的人，按名字，写法一样）、state、view、timer、notices、reveal、end、retryAfter、refuse；messageIncludes、stateIncludes、viewIncludes 只比写了的部分。到了时间、加注、结束、onBackendEvent 这几步没有提交的人，只写 people，不写 player；onHongbaoEnd 那一步也不写 timer、notices、end。没写的不比；代码返回了不认识的字段，也不通过。
- 联网的代码写 fetch：这一步的请求拿到的返回，每个 { url, method, status, json 或 text }，或者 { url, error: "timeout" | "unreachable" | "too-big" }。有请求没写返回、写了没用上，都不通过。测试从不真的联网。
- 用了 onHongbaoEnd 就要有一条正常结束的测试；它联网的，还要有一条超时、一条返回 500 的，不然不能部署。
- 一共最多执行 ${JUDGE_LIMITS.tests} 次。

simulate.json 给 npm run simulate 用，让几个人从开放玩到结束，看钱怎么发出去：{ "$schema": "./simulate.hooks.schema.json", "hongbao": { "title": "…", "total": 10000 }, "params": {…}, "steps": [ { "hook": "onUserJoin", "who": "小明" }, { "who": "小明", "input": "大" } ] }。steps 的写法和测试一样，没有 expect；到时间的定时自己执行，不用写，最后自己走到截止时间。模板里的那一份是模板玩法的，要换成你的。

网站上每部署一份新代码算一次，每人每天有限，所以给我的代码要先能在开发包里跑过 npm test 和 npm run check。

我的玩法是：（在这里写清楚：人来了先做什么、多久动一次、怎么算赢、钱什么时候给、结束时剩下的给谁、每人能试几次、要不要网页……）`;
