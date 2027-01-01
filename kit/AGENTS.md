# 代码判定红包 · 写玩法的说明

这个目录是“代码判定红包”（lafish的红包站）的本地开发包。做一个玩法，就是写一个 `judge.js`：有人参加、有人提交、到了时间、红包结束，红包站就执行里面对应的那个函数，按它的返回给大家加钱、减钱，决定什么时候结算。你要帮红包作者写的是 `judge.js` 和它的测试 `tests.json`，需要时再写网页 `page/` 和 `simulate.json`。

次序是：先想玩法，再想红包的一生里每个时候做什么，按需要挑能力，选一种做法，然后写、测、开一个小红包试。前面几章照这个次序，写法的细节在“写判定器”。

## 要点（先读）

<!-- 要点：AGENTS.md 开头、Cursor 规则和网站 /help/code 的“给 AI 的说明”都照这一段，测试核对一字不差 -->
1. 从玩法想起，动手前先问清楚：人来了先做什么（点一下就参加、说一句话，还是打开网页玩）、一个人多久动一次、分不分回合、怎么算赢、钱什么时候给、结束时剩下的给谁、没再回来的人怎么办；再问奖池多大、谁能玩、要不要附带网页和自己的后端。要后端的问清归谁、谁付钱（判定器作者一份，还是每个发红包的人部署自己的一份），照 `AGENTS.md` 的“选做法”定。没说的按下面的默认做。
2. 再照“红包的一生”想每个时候要做什么，写对应的事件处理函数：开放 `onHongbaoOpen`，参加 `onUserJoin`，提交 `onUserSubmit`，到了定好的时间 `onHongbaoTimer`（整个红包）和 `onUserTimer`（某一个人），结束 `onHongbaoEnd`，后端推送 `onBackendUserEvent` 和 `onBackendEvent`，有人加注 `onHongbaoRaise`。用得到哪个写哪个：说一句口令、猜一个数这样的小玩法只写 `onUserSubmit`，别写 `onUserJoin`（要多点一次）。加减钱、结算、回复都写在返回的 `players` 里这个人那一项。以前的写法 `judge()`、`wake()`、`setup()` 只用来维护已经有的判定器，一份代码不能混着用。
3. 定时都取整到分钟，最快 1 分钟以后，到截止时间或更晚的不执行，也不报错：收尾写在 `onHongbaoEnd` 里。待结算任何时候都要能直接发出去，别先多记、打算最后再扣。
4. 人机验证默认不开：不写 `hongbao.humanCheck`。只有红包作者要求，或者玩法很容易被脚本刷（比如按等级白送），才写，并说清代价：有些网络和浏览器加载不出验证，这些人领不了。
5. 格子、卡牌、棋盘、动画这类玩法做成带附带网页的。带网页的三件事一起做：`meta.page` 写网页地址；`hongbao.pageAutoOpen: true`，进红包页就打开网页；`hongbao.note` 第一行就是打开网页的按钮，比如 `[打开矿洞夺宝，点格子开始挖宝](#附带网页)`，规则写在下面（说明长了会折叠，按钮放在后面要点“展开”才看得到）。网页先按手机竖屏、手指操作做，再照顾宽屏和鼠标：大小跟着屏幕缩放，按钮够大，操作就在手指所在的地方，不靠鼠标悬停；第一屏写清这个红包的玩法参数。
6. 做游戏先看多久动一次。要动画、实时操作、一局好几步的，首选“游戏放在自己的服务上”：由服务判定、记账、管预算，结束时签一张凭证，网页 `hb.submit(凭证)`，判定器验凭证、发钱；没来领的由服务推送，红包结束时判定器再问一次服务。判定器每次提交都要过尝试间隔、排队、写数据库，CPU 只有 50 毫秒，这类玩法做不出来。两边的奖池不实时同步，照 `AGENTS.md` 的“中大型游戏”和“做游戏的经验”做，能跑的例子在 `examples/game-service`。只用判定器的有两类：提交一次、判一次的（口令、猜数、抽签、刮刮乐）；每回合交一次、到时间一起揭晓的（投票、竞猜、淘汰赛，隔几天玩完也行），照 `AGENTS.md` 的“回合制、能跨天的玩法”做，能跑的例子在 `examples/timed-guess`。
7. 每个输入都当成手打的来校验：网页可以被绕过，玩家能直接提交任何内容。
8. 每个人都要有结算的出口：机会用完、牌打完时写 `settle: true`；要到最后才知道结果的，在 `onHongbaoEnd` 里把该给的加上，没回来的人也有份。平台不限提交次数，要限就按 `player.attempts` 自己拒绝（写了 `onUserJoin` 的，参加算第 1 次）。同一件事做一次就给一次钱的（签到、喂养、打卡），在 `player.state` 里记上次的时间，没到时间不给，不然一个人反复提交就能把奖池刷空。
9. 钱只由判定器发：网页只照着公开数据和判定器给这个人的数据画，算不了输赢。自己的后端算出的结果，要经判定器核对才算数，办法有三种：判定器联网去问它，验它签的凭证，或者它签名推送过来，由 `onBackendUserEvent`（某个人的）或 `onBackendEvent`（整个红包的）核对。
10. 联网失败要在代码里接住：有人提交时回一句话、不加钱；定时的返回一个新的 `timer`，过一会儿再来；`onHongbaoEnd` 返回 `retryAfter`。没接住算出错：提交连续出错 5 次，或者定时出错，红包都会暂停领取，不会自己恢复。只在结束或定时才联网的，给地址写上 `only`，不然每次提交都要排队。
11. 后端要认人：网页发来的请求验 `hb.identity()` 的令牌，判定器发来的请求验红包站加的 `X-Hb-Token`，作者大家共用的后端还要核对令牌里的 `judge` 是自己的判定器；后端要玩法参数和红包状态，读红包信息接口；`hb.ready()` 里的昵称和参数、请求头 `X-Hb-Hongbao`、网页交来的分数都可能是伪造的。
12. 会变的东西（答案、范围、次数、几个人能领）做成参数，别写死。参数是给发红包的人填的，要少、要好懂：用难度预设加几个关键开关，细的数值留在代码里跟着预设走；`explain` 把要自己算的算好（每份多少、大约够几人）。要排好多回合、填的东西很多的，可以在你自己的网页上填（`form`，见 `AGENTS.md` 的“用网页填参数”），别的不用。
13. 金额都按奖池和参数算、代码里没写死金额的，`meta` 写上 `points: true`，三方积分红包也能用。这时所有金额都是多少个最小单位：显示用 `tools.money.format()`，网页和服务按红包信息的 `step`、`unit` 写，不要写死“LDC”；测试里加一条三方积分红包的。每次都按这次拿到的 `hongbao.total`、`hongbao.unclaimed` 算的，再写上 `raise: true`，🐟额红包开放以后就能加注（见 `AGENTS.md` 的“有人加注”）。
14. 几个人一起玩、比谁得得多的游戏，推荐做排行榜：这个红包里谁得了多少，“已领”和“还没领”分开写，放在开始页和结束页上。
15. `judge.js`、`tests.json`、`simulate.json` 三个文件一起改。写完跑 `npm test` 和 `npm run check`，再跑 `npm run simulate` 看钱的流向；带网页的跑 `npm run page -- --shot` 看宽屏和手机的截图。照输出改，“提醒”也要看，不删测试凑数。上线先开一个小红包，走完一遍再发大的。
<!-- 要点到这里 -->

## 先想玩法

先别写代码，和要做玩法的人把这几件事定下来。没说的，按上面的要点取默认，写进回答里让对方确认。

<!-- 先想玩法：AGENTS.md 和 Skill 都照这一段，网站 /help/start 由它生成，测试核对一字不差 -->
| 先想清楚 | 它决定什么 |
| --- | --- |
| 人来了先做什么：点一下就参加、说一句话，还是打开网页玩 | 要不要“参加”这一步，要不要附带网页 |
| 一个人多久动一次：一次就完、每回合一次，还是一直在动 | 玩法放在判定器里，还是放在自己的服务上 |
| 没有人动的时候，要不要自己发生什么：到时间揭晓、倒数完了就扣 | 要不要定时，是整个红包一个，还是每个人一个 |
| 怎么算赢，钱怎么分：每份固定、平分，还是按分数 | 加多少钱，奖池会不会不够分 |
| 同一件事反复做，会不会反复给钱 | 要不要限次数、限多久一次，不然一个人就能把奖池刷空 |
| 钱什么时候给：赢了马上给，还是最后一起给 | 什么时候结算 |
| 结束时剩下的给谁：没再回来的人分不分，最后一分钟才来的人分不分 | 要不要写红包结束时再算一次的函数 |
| 要不要叫人回来 | 要不要微通知或提醒，每人几条 |
<!-- 先想玩法到这里 -->

想清楚以后，用一两句话把整局说一遍：“点一下参加，抽一个数，10 分钟后揭晓，中的人平分，没人中就结束时平分。”说得顺，后面的表就填得出来；说不顺的地方，就是规则还没定。

## 红包的一生

每个代码判定红包都走同样几步。每到一个时候，红包站就执行 `judge.js` 里对应的那个函数；没写的，就什么都不做。

<!-- 红包的一生：AGENTS.md 和 Skill 都照这一段，网站 /help/start 由它生成，测试核对一字不差 -->
| 时候 | 发生了什么 | 执行的函数 | 常用来做 |
| --- | --- | --- | --- |
| 开放 | 红包作者开放红包，奖池定下来，还没有人来 | `onHongbaoOpen` | 抽好答案，写红包页上那句话，定第一次时间，定参加要预留几条微通知 |
| 参加 | 有人点「开」，或者在附带网页里点开始，每人一次 | `onUserJoin` | 记下这个人，发手牌，给这个人单独定时间；人满了就拒绝。不写它，第一次提交就算参加 |
| 有人提交 | 在红包页上输入，或者网页替这个人提交 | `onUserSubmit` | 对答案，加减这个人的待结算，赢了就结算 |
| 到了时间 | 定好的时间到了，没有人提交也执行 | `onHongbaoTimer`（整个红包）、`onUserTimer`（某一个人） | 揭晓，进下一回合；这个人超时了，扣一点 |
| 有人加注，或后端送来结果 | 有人往奖池里加了钱，或者你的后端有了结果，推送给红包站 | `onHongbaoRaise`、`onBackendUserEvent`（替某个玩家提交）、`onBackendEvent`（关于整个红包） | 多给大家一点时间；关了网页的人也到账；比赛有了结果就发 |
| 结束 | 到了截止时间，或者红包作者提前结束 | `onHongbaoEnd` | 最后算一次：把剩下的分掉，没回来的人也有份 |
| 发钱 | 红包站给每个人结算，没发完的退回 | 不用写代码 | 待结算是多少就发多少 |
<!-- 红包的一生到这里 -->

代码自己结束红包（`end: true`）、奖池正好分完、判定器出错暂停以后才结束、被站长停用，这几种不执行 `onHongbaoEnd`，直接按那时的待结算发钱。

写代码以前，照这张表给自己的玩法也填一遍：每个时候要做什么，不做的写“不用写”。填完，要写哪几个函数就定了。

### 两个真的玩法

<!-- 两个真的玩法：AGENTS.md 和 Skill 都照这一段，网站 /help/start 由它生成，测试核对一字不差 -->
| 时候 | 矿洞夺宝 | 得寸进尺 |
| --- | --- | --- |
| 怎么玩 | 大家一起挖一座矿，挖到宝贝先记着，踩雷扣掉一部分，随时能见好就收 | 四个队抢地盘，每回合选一格，去的人多的队占下来，打几天，打完分奖池 |
| 在哪里算 | 每挖一下都在游戏自己的服务上算，判定器只管参加和发钱 | 每回合在游戏自己的后台揭晓，判定器只管参加、提醒和发钱 |
| 开放 | 不用写 | `onHongbaoOpen`：在红包页上写什么时候开打，定好第一次时间 |
| 参加 | `onUserJoin`：玩家在网页里点“开始挖” | `onUserJoin`：玩家在网页里选一队。满 500 人就不让进，再给这个人写好能打开的提醒 |
| 有人提交 | `onUserSubmit`：网页交来服务签的凭证，核对过就结算 | `onUserSubmit`：只用来补上后面的提醒。选了哪一格只发给后台，不交给红包站 |
| 到了时间 | 不用写 | `onHongbaoTimer`：换掉红包页上那句话，定下一次。打完以后去后台取总账，一次加给所有人，同时结束红包；取不到，过几分钟再来 |
| 有人加注，或后端送来结果 | `onBackendUserEvent`：挖完就关了网页的人，由服务替这个人交凭证。`onBackendEvent`：奖池分完、大家都到账了，服务来说可以结束 | 不用写，到了时间自己去取 |
| 结束 | `onHongbaoEnd`：问服务每个人挖到多少，还没领的一起加上 | `onHongbaoEnd`：没打完就结束了，让后台停下来，照现在的地图算一次 |
| 一直连不上 | 30 秒后再问，3 分钟都不行，就给每个人写一句原因 | 一样，再把红包页上那句话也改掉 |
<!-- 两个真的玩法到这里 -->

两个玩法的重活都不在判定器里。判定器做的是同样三件事：记下谁参加了，核对交来的结果，在结束时把钱分清楚。

## 按需要挑能力

先看想要什么效果，再看用什么。用不到的不用写。

<!-- 按需要挑能力：AGENTS.md 和 Skill 都照这一段，网站 /help/start 由它生成，测试核对一字不差 -->
| 想要的效果 | 用什么 | 先知道 | 例子 |
| --- | --- | --- | --- |
| 点一下就参加，人满了不让进 | `onUserJoin`，不让进就返回 `{ refuse: "人满了" }` | 比直接提交多点一次 | `hot-potato` |
| 到了时间自动揭晓、进下一回合、发奖 | 返回 `timer`，写 `onHongbaoTimer` | 取整到分钟，最快 1 分钟以后；要早于截止时间 | `timed-guess` |
| 每个人有自己的倒数 | 这个人那一项写 `timers`，写 `onUserTimer` | 每人最多 5 个在等；要按秒算的放在自己的后端 | `hot-potato` |
| 倒数快到时，先私信这个人 | `timers` 里多定一个早几分钟的，到时候写 `notify: true` | 每次用掉对方预留的 1 条微通知，用完就不发 | 没有单独的例子 |
| 结束时把剩下的分掉，没回来的人也能拿到 | `onHongbaoEnd` | 代码自己结束红包、奖池正好分完的不会执行 | `hot-potato` |
| 有了结果私信大家，叫人回来 | `notices` 和 `notify: true` | 每条用掉对方 1 条微通知，参加时要先预留；要得越多，来的人越少，次数说不准的要 2–3 条就好 | `timed-guess` |
| 到时间提醒一声，玩家自己挑要哪几次 | `reminders`，网页上用 `hb.remind()` 打开 | 只发私信，不执行代码；要有附带网页；每人最多 120 条 | `hot-potato` |
| 格子、卡牌、按钮这样的画面 | 附带网页 `meta.page`，用红包站的 SDK | 只能在网页里玩的，再写 `meta.pageOnly` | `number-bomb` |
| 大家都看得到进展和动态 | `view`、`announce` | 写进去就是公开的，答案别写；定时、结束时一次最多写进 10 条动态，后面的丢掉 | `number-bomb` |
| 题目到那回合才公开 | 题目放在结束后公开的表格，返回 `reveal` | 只能越公开越多；例子用的是以前的写法，只看玩法，别照它的代码写 | `minority` |
| 结束以前，红包作者也看不到大家提交了什么 | `meta.sealed: true` | 不能联网，也不能有后端 | `timed-guess` |
| 有人提交时去外面问一句（AI、题库、你的后端） | `network` 和 `fetch()` | 提交要一个一个判，人多要排队 | 没有单独的例子 |
| 外面有了结果就发钱（比赛、帖子、你的游戏） | `backend`，后端签名推送：某个人的结果执行 `onBackendUserEvent`，整个红包的执行 `onBackendEvent` | 推送没赶上的，在 `onHongbaoEnd` 里再问一次 | `forum-guess` |
| 关了网页的人也到账 | `onBackendUserEvent`，后端替这个人提交 | 只能替参加过的人 | `game-service` |
| 中途有人加注，玩法跟着变 | `meta.raise: true`，要做点什么再写 `onHongbaoRaise` | 只有🐟额红包能加注 | `hot-potato` |
| 拉人来玩，知道是谁请来的 | `param` 和 `hb.share()` | 链接谁都能改，只当线索 | 没有单独的例子 |
| 别的网站的积分也能用 | `meta.points: true` | 代码里不能写死金额 | `timed-guess` |
<!-- 按需要挑能力到这里 -->

### 做不到的

想到这些，就换个玩法，或者放到自己的后端去做：

- 按秒发生的事：定时都取整到分钟，最快 1 分钟以后。
- 一秒动好几下的实时操作：同一个人两次提交至少隔 2 秒（全站设置），每次都要排队、写数据库。
- 把发出去的钱收回来，或者让人倒欠：待结算最少扣到 0，结算以后就不动了。
- 一个人在一个红包里领好几次：每人只结算一次。赢了好几次的，先记在待结算里，最后一起发。
- 一次给几千人发钱：定时、后端推送一次最多改 500 人，只有 `onHongbaoEnd` 能一次改 5000 人。
- 不限条数地发私信：每条都用掉对方 1 条微通知，要对方先同意预留。
- 替玩家参加、替玩家打开提醒：都要本人点。

## 选做法

先按需求选一种。能简单就简单：越往下，要部署、要维护、会出错的东西越多。一个人几秒就要动一次的游戏，直接选“游戏放在自己的服务上”。

<!-- 选做法：AGENTS.md 和 Skill 都照这一段，网站 /help/start 由它生成，测试核对一字不差 -->
| 需求 | 做法 | 要写的 | 谁付钱、数据在哪 | 接着读 |
| --- | --- | --- | --- | --- |
| 不用代码判定，普通红包配一个网页（规则、排行榜） | 只做附带网页 | 网页放静态托管，发红包时填地址 | 不用花钱 | [附带网页 · 接入说明](https://hb.lafi.sh/help/page) |
| 提交一次、判一次，规则写得成代码（口令、猜数、答题、抽签） | 只用判定器 | `judge.js` 和测试，多半只要一个 `onUserSubmit` | 不用花钱 | “最短的一份”“返回什么” |
| 到了时间自己往下走：分回合揭晓、每个人自己的倒数、结束时把剩下的分掉 | 判定器加定时 | 整个红包的时间在 `onHongbaoOpen` 里定，每个人自己的在 `onUserJoin` 里定；到时间执行 `onHongbaoTimer`、`onUserTimer`，`onHongbaoEnd` 收尾；要叫人回来的用微通知 | 不用花钱 | “定时：`timer` 和 `timers`”“回合制、能跨天的玩法” |
| 提交不频繁，但要格子、卡牌、按钮 | 判定器加附带网页 | 网页放静态托管，地址写进 `meta.page` | 不用花钱 | “带网页的玩法” |
| 判定要用发红包的人的第三方账号（比如自己的 AI 密钥） | 联网加密钥参数 | `network` 写服务商的地址，`type: "key"` 的 `to` 指向它 | 发红包的人 | “联网：`network`”“参数：`params`” |
| 要存档、题库、AI、排行榜，或者外面有了结果要发钱，作者自己管 | 作者自己的后端 | 判定器去问它，写 `network`；它来推送，写 `backend`；后端验两种令牌、核对 `judge` | 判定器作者 | “后端的结果怎么交给判定器”“后端认人和读红包”“自有后端” |
| 要动画、实时操作、一局好几步，或者几个人一起玩的游戏 | 游戏放在自己的服务上 | 服务跑游戏、管预算、签凭证，网页 `hb.submit(凭证)`，判定器用公钥验；没领的由服务推送，结束时再问一次 | 判定器作者 | “中大型游戏：游戏放在自己的服务上”“做游戏的经验” |
| 每个发红包的人要自己的数据、AI 账号或存储，大家共用一个判定器 | 发红包的人自己部署的服务 | 地址参数和 `{ param }`，网页放在服务上，给部署说明 | 发红包的人 | “发红包的人自己部署的服务”“后端认人和读红包” |
<!-- 选做法到这里 -->

### 后端的结果怎么交给判定器

钱只由判定器发，自己的后端算出的结果要经它核对。三种办法，能一起用：

| 办法 | 怎么走 | 适合 | 要注意 |
| --- | --- | --- | --- |
| 判定器去问后端 | 写 `network`，在函数里 `fetch()` | 提交不多的玩法：兑换码、AI 打分；定时或结束时取一次总账 | `onUserSubmit` 里联网，大家要一个一个排队。只在定时、结束时问的，写上 `only` |
| 验后端签的凭证 | 后端签一张“这个人得了多少”，网页 `hb.submit(凭证)`，判定器用公钥验 | 游戏放在自己的服务上，人多 | 不联网，能一批一批判。凭证要绑红包的开放时间和玩家。网页关了就没人交，要配下面一种 |
| 后端推送 | 写 `backend`，后端签名推送，执行 `onBackendUserEvent` 或 `onBackendEvent` | 比赛出了结果、帖子里有人回复、关了网页的人也要到账 | 收下不等于发了钱，要问到结果。快截止时赶不上的，在 `onHongbaoEnd` 里再问一次 |

做得最全的是三种一起：平时网页交凭证，关了网页的由后端推送同一张凭证，红包结束时判定器再问一次后端，把剩下的结清。`examples/game-service` 就是这样。

### 谁信谁

| 请求 | 怎么认 | 见 |
| --- | --- | --- |
| 网页 → 后端或服务 | `hb.identity()` 的令牌：`iss` 是 `https://hb.lafi.sh`，`aud` 是网页的来源，`sub` 是看的人，还有 `hongbao`、`sender`、`judge` | “后端认人和读红包” |
| 判定器 → 发红包的人填的地址、`{ url, token: true }` 的地址 | 红包站加的请求头 `X-Hb-Token`：`iss` 是 `https://hb.lafi.sh/judge`，`aud` 是对方的来源，还有 `hongbao`、`sender`、`judge` | “后端认人和读红包” |
| 判定器 → 第三方服务 | 密钥参数，红包站转发时加进请求头 | “参数”的密钥 |
| 后端 → 红包站（推送） | 后端用私钥签的 `Authorization` 令牌：`iss` 是 `judge.js` 里写的 `backend`，公钥放在后端的 `/.well-known/hb-keys.json` | “后端推送” |
| 服务 → 判定器（网页转交，或者由服务推送） | 服务用私钥签的凭证，判定器用写在代码里的公钥验 | “中大型游戏” |
| 后端要玩法参数、红包状态 | 红包信息接口 `https://hb.lafi.sh/api/hongbao/<红包编号>`，不信网页交来的 | “后端认人和读红包” |

- 两种令牌用同一把公钥（`https://hb.lafi.sh/api/page-identity/keys`），靠 `iss` 分开：验的时候写明 `issuer`，网页的令牌就冒充不了判定器。
- 可能是伪造的：`hb.ready()` 里的昵称和参数、网页交来的分数和结果、没有令牌时的 `X-Hb-Hongbao`。
- 网页交给判定器的只是一个编号或一张凭证，别让它交分数。

### 最佳做法

- 慢的事（调 AI、处理图片）放在网页传给后端时做，判定器只查一下结果：一次执行最多等 15 秒，人多时排队。
- 后端存的结果带红包编号和玩家（令牌的 `sub`），判定器核对得上才发；用过的结果编号记在这个人的 `state`，同一个结果不能领两次。
- 后端用到的玩法参数（题目、次数上限）从红包信息接口读，不让网页交：一个红包的参数开放后不变，按红包编号缓存就行（用 `reveal` 先公开几行的，那张表会越来越长）。
- 作者大家共用的后端核对令牌的 `judge` 是自己的判定器：不核对，别人写一个判定器指向你的网页和后端，花的是你的钱。
- 后端挂了，判定器要接住：有人提交时回一句话、不加钱，定时的过一会儿再来，结束时写清楚为什么没结算。
- 发红包的人要做的越少越好：作者的后端够用就别让对方部署；要部署时，只要设一项（`OWNER_ID`），步骤写进地址参数的 `guide`。
- 网页放在静态托管、大家共用时，作者改了网页，进行中的红包马上用上，`view.data` 里要放版本号；放在发红包的人的服务上时，网页是对方部署的那一份，不会跟着变。

## 怎么干活

1. 先和要做玩法的人定下来：玩法（要点第 1 条的几个问题）、每个时候做什么、用哪几样能力、选哪种做法。定了再写代码。
2. 只改 `judge.js`、`tests.json`、`simulate.json`，带网页的玩法再改 `page/` 里的网页。`runtime/`、`cli/`、`*.d.ts`、`*.schema.json`、`package.json` 都不要动。
3. 不装 npm 包；`judge.js` 只能是一个文件。
4. 改了玩法就同时改测试：每条规则至少一条测试，靠状态、时间或先后顺序的玩法写多步（`steps`）。写了 `onHongbaoEnd` 的，一定要有一条正常结束的测试。
5. `npm test` 最后一行是“测试 N / N 通过”、`npm run check` 最后一行是“可以去网站部署了”，才算写完。再跑 `npm run simulate`，看钱是怎么发出去的。
6. 带网页的：每改一次网页跑 `npm run page -- --shot`，看 `shots/` 里宽屏和手机的五张图，照报告把报错改掉（`--play` 先按 `simulate.json` 提交完再截）。
7. 部署以后，先请发红包的人开一个奖池小、时间短的红包，从参加到发钱走完一遍，再发大的。

## 写判定器

`judge.js` 是一个 ES 模块。发生一件事，红包站就执行里面对应的那个函数：有人提交执行 `onUserSubmit`，到了定好的时间执行 `onHongbaoTimer`，红包结束执行 `onHongbaoEnd`。这些叫事件处理函数，一共九个。写了哪个，就等于说要收哪种事；没写的，红包站不执行。`onUserJoin` 和 `onUserSubmit` 至少写一个。

金额都是整数，单位是分（0.01），不带币种：`2000` 就是 20.00。时间都是毫秒。

一句话规则：**每个人在一个红包里最后只结算一次。每次执行，代码说给谁加或减多少；代码说“结算”，或者红包结束，这个人那时的钱一次发出去。** 没有份数，只有总奖池。

以前的写法是 `judge()`、`wake()`、`setup()`，长期能用，和这一章的写法不能混在一份代码里。要改一个那样写的判定器，看最后一章“以前的写法（`judge()`）”。

### 最短的一份

一句口令，说对了领奖池的十分之一。只写 `onUserSubmit`，不用先参加，第一次提交就是它：

<!-- 例子：最短的一份 -->
```js
/** @type {import("./judge").OnUserSubmit} */
export function onUserSubmit({ input, player }, tools) {
  // 写给提交的这个人：加多少（分）、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  if (input !== "芝麻开门") return me({ message: "口令不对，再试试" });
  return me({ add: tools.money.even(10), settle: true, message: "对了！" });
}
```

它的 `tests.json`：

<!-- 例子：最短的一份的测试 -->
```json
{
  "$schema": "./tests.hooks.schema.json",
  "tests": [
    {
      "name": "说对了，领十分之一",
      "who": "小明",
      "input": "芝麻开门",
      "expect": { "player": { "settled": 1000, "message": "对了！" } }
    },
    {
      "name": "说错了不结算，再说一次就领到",
      "steps": [
        { "who": "小明", "input": "开门", "expect": { "player": { "settled": null } } },
        { "who": "小明", "input": "芝麻开门", "expect": { "player": { "settled": 1000 } } }
      ]
    }
  ]
}
```

- `me` 是自己写的小帮手：给谁加钱、跟谁说话，都写在返回的 `players` 里那个人那一项，提交的人自己也一样。
- 简单玩法到这里就够了。要到时间自动执行、先参加、结束时再算一次，再往下加别的函数。

### 九个函数

都收到同样两个参数 `(input, tools)`，返回同一种格式，可以是 `async`。类型在 `judge.d.ts`，用 `/** @type {import("./judge").OnUserSubmit} */` 标在函数前面，编辑器就能检查。

| 函数 | 什么时候执行 | `input` 里另外有 | 一次最多改几个人 | 一句话最长 |
| --- | --- | --- | --- | --- |
| `onHongbaoOpen` | 红包开放，只有一次 | 没有 | 还没有人 | 没有 |
| `onUserJoin` | 有人点「开」参加，或者网页调 `hb.join()`；每人一次 | `player`、`param`、`source` | 本人和另外 10 人 | 100 字 |
| `onUserSubmit` | 有人提交；没写 `onUserJoin` 时，第一次提交也是它 | `player`、`input`、`param`、`source` | 本人和另外 10 人 | 100 字 |
| `onHongbaoTimer` | 给整个红包定的时间到了 | `players` | 500 人 | 200 字 |
| `onUserTimer` | 给某个人定的时间到了；同一分钟的合成一次 | `players`、`timers` | 500 人 | 200 字 |
| `onHongbaoRaise` | 有人加注，下一个整分钟执行，一分钟里的几次合成一次 | `players`、`raises` | 500 人 | 200 字 |
| `onBackendUserEvent` | 你的后端替参加过的人提交一条 | 同 `onUserSubmit` | 本人和另外 10 人 | 100 字 |
| `onBackendEvent` | 你的后端推送一件关于整个红包的事 | `players`、`event` | 500 人 | 200 字 |
| `onHongbaoEnd` | 到截止时间，或者红包作者提前结束，结算以前 | `players`、`reason`、`events`、`canRetry` | 5000 人 | 200 字 |

几件事同一时刻到期，先执行加注，再执行每个人的定时，最后执行整个红包的定时。后端推送的事件，排在它到达以前已经到期的那些后面。

同一条规则会从几个地方用到时（玩家自己提交、后端替玩家提交、结束时补算），写成一个普通函数，几个事件处理函数都调用它，就不会写出两个样子。

### 收到什么

每个函数都收到这几样：

- `now`：执行的时间；代码里 `Date.now()`、`new Date()` 都是它。在 `onHongbaoTimer`、`onUserTimer`、`onHongbaoRaise` 里是开始执行的那个整分钟，不带零头（网站停过机时，会比定的时间晚），所以接着定 `now + 2 * 60_000` 正好是 2 分钟以后；刚处理完几秒前的提交就轮到定时的话，这个 `now` 会比那次提交的早几秒。
- `params`：发红包的人填的参数，没声明参数时是 `{}`，见“参数：`params`”。
- `hongbao`：`{ title, total, raised, unclaimed, openedAt, endsAt, unit, step, points }`。`total` 是总奖池，有人加注以后含加注的；`raised` 是其中加注来的；`unclaimed` 是奖池里还没被占的，就是总奖池减去已经结算的，再减去大家的待结算；`openedAt`、`endsAt` 是开放和截止时间；`unit`、`step`、`points` 见“三方积分红包”。
- `state`：代码上次存的 JSON，整个红包共用一份，最开始是 `null`。同一个红包的执行是一次接一次算的，几个人同时点也一样：后一次一定拿得到前一次写完的 `state`，所以在里面数人数、发编号都不会乱。
- `claims`：已经结算、领到钱的人，按结算的先后，每条 `{ user: { id, username }, amount, input, at }`；结算 0 的不在里面。

另外几样，看是哪个函数：

- `player` 是这次参加或提交的人，`players` 是参加过、还没结算的所有人，按参加的先后，每一项都一样：`{ id, username, name, avatar, level, attempts, pending, state }`。`id` 是 LINUX DO 数字 ID，认人、存数据都用它；`name` 是昵称（没设时是用户名，最多 30 个字），`avatar` 是头像地址（没有时 `null`），只用来显示，能改、能重名；`level` 是信任等级 0–4，没有时 `null`；`attempts` 是这一次以前提交过几次，出错、超时的不算，写了 `onUserJoin` 的，参加算第 1 次；`pending` 是待结算；`state` 是代码给这个人存的数据，最开始 `null`。
- `input`：提交的内容，一行，已去掉首尾空白，1–200 个字，区分大小写，空格和符号都算。粘贴多行文字时，每处换行（连同两边的空格）换成了一个空格。
- `param`：从哪个链接来的，就是链接后面 `?p=` 的值，没有时 `null`，见“链接参数：`param`”。它和发红包的人填的 `params` 是两回事。
- `source`：从哪里来的。`"viewer"` 是玩家的浏览器，`"token"` 是个人令牌，`"backend"` 是你的后端。玩家手动输入和网页代为提交分不开，都是 `"viewer"`。
- `timers`：`[{ player, due: [{ key, at }] }]`，这一次到期的，一人一项。超过 500 人的，剩下的紧接着再执行一次。
- `raises`：`[{ id, username, amount, at }]`，按先后。钱在加注的那一刻就进了奖池，`hongbao.total` 已经算上。
- `event`：`{ id, type, at, data }`，见“后端推送：`backend`”。

结算过的人、领取范围以外的人都走不到代码。已经参加的人，中途被红包作者加进黑名单，还能接着玩。红包作者自己也能玩：结算时不付款，钱留在奖池。

### 返回什么

```js
return {
  // 每人最多一项，提交的人自己也写在这里
  players: [
    {
      id: player.id,
      add: 50, // 加减待结算，整数分，可以是负数
      settle: true, // 现在就结算，之后不能再提交
      state: { tries: 1 }, // 这个人自己的数据，最大 4 KB
      view: { summary: "还能猜 2 次" }, // 只给这个人看的
      param: "abc", // 分享链接带的 ?p=
      message: "猜大了", // 给这个人的一句话
      notify: true, // 这句话同时发微通知
      last: true, // 以后不再通知这个人，没用上的预留还回去
      timers: { hold: now + 10 * 60_000 }, // 定时执行 onUserTimer，null 是取消
      reminders: [], // 只发私信的提醒
      announce: "猜了一次", // 一条动态
    },
  ],
  state, // 整个红包的数据，最大 64 KB
  view: { summary: "还有 3 份", data: { v: 1 } }, // 公开数据
  timer: now + 60 * 60_000, // 定时执行 onHongbaoTimer，null 是取消
  notices: 3, // 以后新参加的人要预留几条微通知
  reveal: { rounds: 1 }, // 结束后公开的表格，现在先公开前几行
  end: true, // 结束红包，没结算的人一起结算
};
```

- 都可以不写，没写的不变；写了 `state`、`view` 就是整个换掉。什么都不改也要返回 `{}`。
- 只能写参加过、还没结算的人，写别人算出错。没写 `onUserJoin` 的，提交过就算参加。
- `message` 是纯文字，换行和连续空白会合成一个空格。
- `announce` 是一条动态，最多 100 个字，网站在前面写上这个人的名字。处理提交时只有本人那一项能写；别的函数一次最多写进 10 条，按 `players` 里写的先后，后面的丢掉，不算出错，加钱、`message` 和数据照样记。几十个人可能同一分钟到期的，把值得大家看的排在前面，或者改写公开的 `view`。
- 整个返回最大 1 MB。给 500 人各写 3 KB 就超过了，超过一半测试会提醒。
- `onHongbaoOpen` 不能写 `players` 和 `end`，写了会报错。
- `onHongbaoEnd` 写了 `timer`、`timers`、`reminders` 会报错；`settle`、`notices`、`end` 写了不起作用，它执行完，所有人一起结算。
- 只有 `onUserJoin` 能返回 `{ refuse: "人满了" }`，只有 `onHongbaoEnd` 能返回 `{ retryAfter: 30 }`，别的都不写。
- 写错、多写的字段算返回不对：这一次什么都不改，写在定时里红包马上暂停领取。测试里也不通过。

### 钱怎么算

- **待结算**：每个人有一笔还没结算的钱，从 0 开始。每次按 `add` 加减：扣到 0 为止（结算前一分钱都不发，所以不会把发出去的钱扣回来）；加的合起来不超过 `hongbao.unclaimed`，超出的部分加不上，排在后面的少给或者不给。扣掉的钱回到奖池，别人还能赢。
- **先扣后加**：同一次返回里，先算扣的，再算加的，不管写在前面还是后面。从小明那里扣下 5 分，同一次里就能加给小红。
- **每人上限**：用 LDC 商户直发的红包，每人的待结算有上限，默认 800 LDC（发红包时打开“单份可以超过 800 LDC”是 2,000），超出的部分加不上，和超出奖池一样。🐟额和三方积分红包没有这个上限。开发包不算这个上限：测试和模拟里一个人能超过它。
- **结算**：每人只有一次，金额是那时的待结算，一次发出去；是 0 就不发，也不能再提交。代码写 `settle: true` 的时候结算；红包结束时，还没结算的人由红包站一起结算。
- **奖池占满就结束**：`hongbao.unclaimed` 变成 0 的那一刻，红包马上结束，所有还没结算的人一起结算。
- 没发出去的钱照提前结束的规则退回。
- **红包作者什么时候能提前结束**：没有人领到钱，也没有人有待结算的时候。判定器出错暂停以后不受这条限制。提前结束时照样执行 `onHongbaoEnd`，见“红包结束时”。
- 玩的人只看得到自己的待结算；名单只写已经领到多少。想要比分榜，代码用公开数据和动态自己做。
- 平台的尝试间隔在前面，代码更松不了；代码可以更严，比如在这个人的 `state` 里记上次的时间。**做一次就加一次钱的（签到、喂养、打卡）一定要这样记**：两次提交只隔 2 秒，每次加 0.05，100.00 的奖池一个人一个多小时就能刷空。

### 每个人自己的数据

写在 `players` 里这个人那一项：

- `state`：代码给这个人存的，最大 4 KB、最多嵌套 100 层，只有代码看得到。记还剩几次机会、这回合选了什么。下次在 `player.state` 里收到。
- `view`：只给这个人看的 `{ summary, data }`。`summary` 最多 200 个字，显示在红包页“我的结果”上面，红包结束以后也还在，所以写现在怎么样（“已砍 0.06 / 1.00”），别写“随时能领走”这种只在进行中才对的话；`data` 任意 JSON，最大 4 KB，给附带网页用，放手牌、题目。**`view` 只写不读**，代码收不到上次写的，以后要用的也放进 `state`。
- `state`、`view` 别人看不到；红包作者在下载的完整记录里看得到。
- 处理提交时，代码只收到提交的这个人，读不到别人的 `state`。要互相看的东西（比如三家的手牌）放在共用的 `state` 里。

一次改到好几个人（拼桌、转给别人）就多写几项。两人一桌，第二个人坐下就开桌，两人各加 30，一起结算：

<!-- 例子：两人一桌 -->
```js
/** @type {import("./judge").OnUserSubmit} */
export function onUserSubmit({ player, state }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const waiting = state?.waiting;
  if (!waiting) return { ...me({ message: "等另一个人" }), state: { waiting: player.id } };
  if (waiting === player.id) return me({ message: "还在等另一个人" });
  const both = { add: 30, settle: true, message: "开桌了" };
  return {
    players: [{ id: player.id, ...both }, { id: waiting, ...both }],
    state: { waiting: null },
  };
}
```

### 公开数据和动态

让所有人看到红包现在是什么样，比如安全区间、刮开了哪些格子、谁猜了什么。秘密放在 `state` 里，只有代码看得到。

- `view`：公开数据 `{ summary, data }`，所有人都看得到，没登录的也是。`summary` 是一句话，最多 200 个字，显示在红包页的“红包状态”里；`data` 是任意 JSON，最大 16 KB、最多嵌套 100 层，给附带网页用。写了就整个换掉，不写不变，`null` 是清空。结束后才公开的参数出现在里面，`npm run check` 会提醒（已经用 `reveal` 公开的行不算）。
- `announce`：一条动态，写在某个人那一项里，最新的在上面。网站在前面写上这个人的头像和昵称，不用再写是谁；要写到别人时写昵称。
- `end: true`：执行完就结束红包。红包页写“判定器结束了这个红包”。
- 最开始的公开数据和共用数据由 `onHongbaoOpen` 写；不写它，就是没有公开数据，`state` 是 `null`。它里面的 `Math.random()` 来自开放时封存的种子，结束后能核对；它不能联网，出错红包就开放不了。

<!-- 例子：藏一颗炸弹 -->
```js
// 1–100 里藏一颗炸弹，大家轮流猜，踩中的拿走整个奖池，红包结束。
/** @type {import("./judge").OnHongbaoOpen} */
export function onHongbaoOpen(input, tools) {
  return {
    state: { bomb: tools.random.int(1, 100), low: 1, high: 100 },
    view: { summary: "安全区间 1–100", data: { low: 1, high: 100 } },
  };
}

/** @type {import("./judge").OnUserSubmit} */
export function onUserSubmit({ input, player, state, hongbao }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const guess = Number(input);
  if (!Number.isInteger(guess) || guess < state.low || guess > state.high)
    return me({ message: `要猜 ${state.low}–${state.high} 的整数` });
  if (guess === state.bomb)
    return { ...me({ add: hongbao.unclaimed, announce: "踩中了炸弹" }), end: true };
  const low = guess < state.bomb ? guess + 1 : state.low;
  const high = guess > state.bomb ? guess - 1 : state.high;
  return {
    ...me({ message: "安全", announce: `猜了 ${guess}，安全` }),
    state: { ...state, low, high },
    view: { summary: `安全区间 ${low}–${high}`, data: { low, high } },
  };
}
```

### 参加：`onUserJoin`

- 写了它，红包就要先参加才能提交。没参加过的人点「开」就参加，不用输入；锁住输入框的玩法（`meta.pageOnly`）点「开」只打开网页，由网页调 `hb.join()` 参加。预留微通知、人机验证、领取范围都在这一步查。
- **一句口令就领完的玩法别写它**：要多点一次，还要多等两秒。
- 不让进就返回 `{ refuse: "人满了" }`，原因最多 100 个字，对方看得到，不进名单，不算出错。
- 没参加过的人提交别的话，红包站请对方先参加，不执行代码。所以 `onUserSubmit` 里不用判断参加过没有；也可以不写 `onUserSubmit`，只参加、不提交。
- **参加算第 1 次提交。** 限制每人猜 3 次，用 `player.attempts` 数的话，第一次猜时它已经是 1。自己在 `player.state` 里数更清楚。
- 打开网页看看、同意让网页知道是谁，都不算参加。后端给没参加的人记分，这个人领不到：网页先调 `hb.join()`，后端再核对身份令牌里的 `joined`。
- 写了 `onHongbaoEnd` 的红包，参加满 5000 人就不再收新人。靠一次定时给所有人发钱的玩法，一次最多写 500 人，自己在 `onUserJoin` 里数着，满 500 就拒绝。
- 几千人的红包，每个人的 `state` 尽量写在 1 KB 以内。`players` 要把所有人的数据一次读进来，几千人都写到 2–4 KB，内存可能不够：定时会换个地方再试，`onHongbaoEnd` 试过 10 分钟还不行，就按待结算发钱。

### 定时：`timer` 和 `timers`

- **整个红包的定时**写最外层的 `timer: 毫秒时间`，到时间执行 `onHongbaoTimer`，同时只有一个。除了 `onHongbaoEnd`，哪个函数都能定、能改：再写一次就是改时间，写 `null` 是取消，不写就还是原来那次。
- **某个人的定时**写这个人那一项的 `timers: { 名字: 毫秒时间 }`，到时间执行 `onUserTimer`。每人最多 5 个在等，名字是 1–32 个字母、数字、`-` 或 `_`。同一个名字再写一次就是改时间，写 `null` 是取消，没写的不动。这个人结算了，定时一起取消。
- 写了哪种定时，就要导出对应的函数，不然报错。
- **都往后取到整分钟，最快 1 分钟以后**：12:03:20 写“10 分钟后”，12:14 执行。公布给大家看的时间自己先取到整分钟（`Math.ceil(at / 60_000) * 60_000`），才和真正执行的时间一样。网页画每个人的倒数，照 `hb.me().timers` 里的时间画。要按秒算的，由你的后端计时。
- **到截止时间或更晚的不执行，也不报错。** 时间从参数里来的，在 `check()` 里拦住太晚的；收尾的事写在 `onHongbaoEnd` 里，或者定在 `hongbao.endsAt` 前几分钟。
- 时间到以前收下的提交先执行完，所以 12:13:59 扔出去的山芋算扔出去了。正好到点或更晚才收下的，先执行定时，再判这次提交。
- 定时执行时抛错、返回不对，马上暂停领取，恢复不了，所以每种情况都要有测试。超时、内存不够，或者这一次已经发过联网请求的，先再试 5 次。
- 一直定下去没有次数上限，只看“能执行多少次”。
- **快到点先提醒这个人**：同时定两个，`timers: { warn: dieAt - 10 * 60_000, die: dieAt }`。`onUserTimer` 里看 `due` 的 `key`：是 `warn` 就写 `message` 和 `notify: true`，是 `die` 才扣钱。对方按时来了，两个名字一起改成新的时间。
- 网站停过机，定时会执行得比定的晚，那段时间大家也交不了：`now` 比 `due` 的 `at` 晚了好几分钟的，先补几分钟再算超时，别直接扣。

### 微通知：`notices` 和 `notify`

- 在某个人那一项写 `notify: true`（要有 `message`），这句话就同时用社区私信发给这个人，用掉对方给这个红包预留的 1 条。没有预留的不发，也不发邮件；发没发，红包页上都看得到这句话。九个函数里，能写 `players` 的都能写它。
- `notices`（0–20）是新来的人参加时要先预留几条：开放时 `onHongbaoOpen` 定，后面哪个函数都能改以后新来的人的，不写不变。**还会通知几次，就要几条**；不能再加入了写 0。次数说不准的（每个人自己的倒数，一天能提醒几十次），要 2–3 条就好：用完了就不发，不算出错，那句话红包页上照样看得到，玩家也能在红包页上再加。
- **条数不够就参加不了**：参加（没写 `onUserJoin` 的是第一次提交）时网站弹窗请对方预留，不够的要先去小程序增加。真要叫人回来才用，能少就少。
- 以后不会再通知这个人了（比如出局了，红包还没结束），写 `last: true`：没用上的预留一刻钟内恢复可用，不用等到红包结束。可以和 `notify: true` 一起写，这一条照样发。
- 私信是“@红包作者 的红包：”加上这句话，整条最多 200 个字，多的从后面截掉，所以先写这个人怎么样了，再写几点以前要做什么。红包的网址由网站另起一行写，不算在这 200 个字里。
- 参加以后还能再加：红包页上写着“已预留 2 条”，旁边是“再加 1 条”，最多 120 条；网页也能调 `hb.reserve(count)` 请对方留到几条，见“SDK”。
- 网站可能关着微通知，这时不问也不发：要紧的话也写进 `view`。

### 提醒：`reminders`

提醒只到时间发一条私信，不执行代码，适合“开打前 10 分钟叫我”这种。由玩家自己挑，不用每一次都叫所有人。

- 写在这个人那一项：`reminders: [{ key, at, title, message }]`。每次写都整个换掉，最多留 120 条，多了只留时间最近的；一次写超过 500 条算返回不对。`title` 是开关上的名字（最多 20 字），`message` 是私信里的话（最多 200 字）。
- **要玩家自己在附带网页上打开才会发**，代码不能替人打开。所以用提醒的玩法要有附带网页：用 `hb.reminders()` 读，用 `hb.remind(key, on)` 开关，几条一起写成 `hb.remind([key, key])`，见“SDK”。每打开一条用掉预留的 1 条微通知，不够时红包站会请对方补，几条一起也只问一次。
- 已经打开的提醒，下一次写 `reminders` 时照样带上（`key` 不变）就还是打开的，时间和字可以改。已经发过的 `key` 再写一次，是一条新的提醒，要重新打开。
- 30 天以后的提醒现在还打不开，因为微通知只有 30 天有效。

### 先公开前几行：`reveal`

- 返回 `reveal: { rounds: 2 }`：结束后公开（`revealAtEnd: true`）的表格或列表 `rounds`，现在就公开前 2 行。后面的行照旧保密，结束后公开全部。一回合一行，到那回合才让大家看到题目，就用它。
- 只能越来越多：不写不变，比上次少的不算，超过行数就是全部。只能写结束后公开的表格和列表，写别的参数算返回不对。哪个函数都能写。
- 公开的行列在红包页的参数里，网页从 `hb.ready()` 的 `hongbao.params.rounds` 读；这时它只有前几行，`hongbao.partialParams` 里有 `"rounds"`，红包结束、整份公开以后才没有。多公开了几行，`hb.on("hongbao")` 会收到。

### 结束前保密：`meta.sealed`

- `meta` 写 `sealed: true`：红包结束以前，红包站不给红包作者看大家提交了什么，只看得到谁、什么时候、动了多少钱，所以红包作者自己也能参加。红包页上所有人都看得到这一句。
- 这时 `meta.page` 只能是写死的网址（不能写 `{ param }`），不能写 `network` 和 `backend`；有别人玩过以后，红包作者不能提前结束红包，除非判定器出错暂停了。
- 它只管红包站这一边：代码写进 `view`、`announce` 的，网页发给自己后端的，它都拦不住。

### 红包结束时：`onHongbaoEnd`

到了截止时间，或者红包作者提前结束，红包站先不收新的提交、加注和推送，执行一次 `onHongbaoEnd`，再给所有人结算。没有人要回来领，最后没动静的人也能在这里分到钱。

`reason` 是 `"deadline"` 或 `"sender"`（有人有待结算时红包作者不能提前结束，所以 `"sender"` 时大家的待结算都是 0，出错暂停过的除外，那种不执行它）；`events` 是结束以前收下、没来得及执行的 `onBackendEvent` 事件，要自己处理。

- 代码自己返回 `end: true`、奖池正好分完、因为出错暂停以后结束、站长停用，这几种不会执行它。
- **任何时候的待结算，都要能直接发出去。** 它报错时不会再执行一次，红包站按已经记好的待结算发钱。所以不能平时先多记一些，打算结束时再扣回来。超时、内存不够的会再试，从第一次起 10 分钟还不行，也按待结算发。
- 联网失败自己接住：`fetch` 连不上、超时会抛错；后端返回 500 不会抛错，要看 `answer.ok`；还没算完的，让后端回答里写 `done: true`，没有它就当还没好。返回 `{ retryAfter: 30 }`，30 秒后再执行一次，这一次什么都不写入。能写 5–60 秒，从第一次执行起 3 分钟以内有效，过了以后 `canRetry` 是 `false`，要返回能用的结果。
- **最后还是问不到，也要说一句**：给每个人写“连不上游戏，没能结算”这样的原因，再改掉公开的那句话。不声不响就结束，大家不知道为什么没拿到钱。
- 后端回答里没有某个参加过的人，不算出错：参加了却没打开过网页的人，后端不认识。不给这个人加钱就行。
- **红包作者提前结束时也执行它**（`reason` 是 `"sender"`）：这时还没有人有待结算，但照“剩下的平分”写的，会把整个奖池分给参加过的人，不退给红包作者。不想这样，就在 `reason` 是 `"sender"` 时返回 `{}`，并在说明里写清楚。
- 提前结束的，后端要跟着停下，按那时的样子算；再问一次，要给同一份答案。
- **`events` 里没有 `users` 的推送。** 到截止时间还没做完的，剩下的那些人不再执行：推送了 480 条，做完 40 条就截止，后面 440 条都不算。500 条要半分钟左右。靠 `users` 给钱的玩法，先停下游戏、留够几分钟再截止，`onHongbaoEnd` 里再问一次后端：要么问还有哪些没推送过来，照同一份规则接着判（`examples/forum-guess`），要么问每个人一共该得多少，只补差额（下面模板里的 `pay`）。
- 用了 `onHongbaoEnd`，测试里要有一次正常结束；它联网的，还要有一次超时和一次返回 500，不然不能部署。

### 有人加注：`meta.raise` 和 `onHongbaoRaise`

🐟额红包开放以后还能往奖池里加🐟：发红包的人自己随时能加，打开“允许加注”以后，登录的人都能加。代码判定的红包要判定器在 `meta` 里写 `raise: true` 才行；写了 `onHongbaoRaise` 的，不写它也算能加注。

- 有人加注，`hongbao.total`、`unclaimed` 从下一次执行起都变大，`hongbao.raised` 是其中加注来的。别的都不变：参数、题目、状态、开放和截止时间。一笔加注和一次执行不会同时发生。
- **每次都按这次拿到的 `hongbao.total`、`hongbao.unclaimed` 算的玩法，写 `raise: true` 就够了**，加注的钱本来就在奖池里。别在开放时把总奖池记进 `state`、以后一直用它。
- 要做点什么（每人多 1 分钟、多一轮、公布一下）才写 `onHongbaoRaise`：加注以后下一个整分钟执行一次，这一分钟里的几次放在 `raises` 里一起给你。已经过了截止时间的不再执行，`onHongbaoEnd` 里的 `hongbao.total` 是算上它的。
- **加没加过注，不能影响一个人能不能领、领多少**：不要给加过注的人多发。加注是送，不是买。
- 奖池一占满红包就结束，结束以后不能加注：想让大家先把奖池加大再玩的，把规则写在说明里。
- 参数是开放时定的，加注不会改。`explain()` 里按开放时的奖池算出来的数（大约够几人）以后会偏少，不用管。
- 有自己后端的：后端按红包信息的 `units.pool` 做预算，它含加注的，所以预算每次都按现在的数算，别只在开局时读一次。网页里 `hb.on("hongbao")` 会马上收到新的 `pool` 和 `raised`；网页看到它变大了，可以告诉后端重新读一次红包信息，加了多少只信后端自己读到的。开着网页的人会同时收到，让每个网页随机等几秒再去说，等的时候后端已经把新奖池推过来了就不用说了。
- 后端记的预算用完、一局提前停了的：红包还没结束就可能有人加注，停的时候别公开底牌、种子这类结束后才公开的东西，等红包信息的 `status` 是 `ended` 再公开；奖池变大了就接着开。
- 说谁加注了多少，读红包信息的 `raises`。本地试：`npm run page` 打开的模拟器，判定器能加注时工具栏上有“加注”，红包信息跟着变。
- 测试：`tests.json` 的 `hongbao` 里写 `"raised": 200`（`total` 里有多少是加注来的），或者在某一步写 `"raise": 500`（这一步以前有人加注了多少分）；写了 `onHongbaoRaise` 的，写一步 `{ "hook": "onHongbaoRaise", "raises": [{ "who": "小李", "amount": 500 }] }`。不能加注的判定器这样写会报错。

### 联网：`network`

导出 `network`，列出能请求的地址前缀，最多 3 个；函数里直接用 `fetch()`：

<!-- 例子：提交时问后端 -->
```js
// 你自己的后端：token: true，红包站转发时加上 X-Hb-Token
export const network = [{ url: "https://api.example.com/hongbao/", token: true }];

/** @type {import("./judge").OnUserSubmit} */
export async function onUserSubmit({ input, player }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  let answer;
  try {
    const response = await fetch("https://api.example.com/hongbao/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: player.id, input }),
    });
    if (!response.ok) return me({ message: "服务器忙，稍后再试" });
    answer = await response.json();
  } catch {
    // 超时、连不上、返回的不是 JSON：接住，不加钱；没接住就算出错
    return me({ message: "服务器忙，稍后再试" });
  }
  return answer.right
    ? me({ add: answer.amount, settle: true, message: answer.say })
    : me({ message: answer.say });
}
```

- **只让真要联网的函数联网**：给地址写 `only: ["onHongbaoEnd"]`，就只有列出的函数能请求它。`onUserSubmit` 能联网的判定器，提交要一个一个执行，连正在判的最多 3 个，后端一次推送 500 条也要十几分钟。只有结束、定时才联网的，一定写上 `only`。
- 地址写法：`https://` 加完整域名和路径前缀，不带端口、`?` 和 `#`，主机名小写；不能是 IP、`localhost`、`linux.do` 和它的子域名、`hb.lafi.sh` 和它的子域名。前缀 `https://a.com/api` 放行 `/api`、`/api/x`、`/api?x`，不放行 `/apix`；路径里编码过的斜杠（`%2F`、`%5C`）一律拒绝。
- 一次执行最多 3 个请求（可以并发），只许 GET 和 POST，请求体最大 16 KB；返回最大 256 KB，跳转不跟随（3xx 原样给代码）。单个请求最多等 10 秒；整次执行只有 15 秒，后面的请求只能等剩下的时间减 2 秒，留给代码收尾。等请求的时间不算进 CPU 时间。`onHongbaoOpen` 不能联网，写了 `meta.sealed` 的整个不能联网。
- 不行时 `fetch()` 抛 `TypeError`，信息以“联网失败：”开头，写明原因。可以接住，自己在 `message` 里回复；没接住就算出错。对方返回 4xx、5xx 不算失败，不会抛错，要看 `response.ok`。
- 红包站给每个请求加 `X-Hb-Hongbao`（红包编号，是公开的，谁都能伪造）和自己的 `User-Agent`；代码不能设 `Host` 和 `X-Hb-` 开头的请求头。
- 玩家可以绕过红包站直接请求你的接口（那样没有尝试间隔和人机验证）。要防，就把地址写成 `{ url: "https://api.example.com/hongbao/", token: true }`：红包站转发时加上请求头 `X-Hb-Token`，是红包站签的令牌，证明请求出自哪个红包的哪个判定器；用别人的判定器发的红包也认得出来，不用谁去填密钥。后端从它就知道是哪个红包，不用写在地址里。令牌里没有玩家：请求里的人是判定器代码写进请求体的。内容和怎么验见“后端认人和读红包”。
- 发给 `{ param }`（发红包的人填的地址）的请求也带 `X-Hb-Token`；写成字符串的地址（OpenAI 这类第三方服务）不带，红包和人的编号不会带给它们。要用发红包的人的第三方账号，用密钥参数。
- 地址也能由发红包的人填：`network` 里写 `{ param: "server" }`，就是地址参数 `server`（`type: "url"`）里填的那个，开放时定下，算在 3 个里；没填的选填地址不算，`network` 里一个都没有就是不联网。要写 `only` 的，写成 `{ param: "server", only: [...] }`。见“发红包的人自己部署的服务”。
- 红包结束后，玩家能看到自己那几次提交时后端返回了什么：别在返回里放不想公开的东西。
- 测试里写 `fetch`（见“`tests.json`”），测试从不真的联网；`npm run simulate -- --live` 才从这台电脑真的发出去。

到了时间自己去取结果（一局打完的总账、别处开出的号码），不用等谁来提交，写在 `onHongbaoTimer` 里：

<!-- 例子：到时间取总账 -->
```js
const LEDGER = "https://game.example.com/ledger";
const MINUTE = 60_000;

export const network = [
  { url: LEDGER, token: true, only: ["onHongbaoTimer", "onHongbaoEnd"] },
];

/** 总账：{ "数字 ID": 一共该得多少 }；连不上、还没算好是 null */
async function ledgerOf() {
  try {
    const response = await fetch(LEDGER);
    const answer = response.ok ? await response.json() : null;
    return answer?.done === true ? answer.scores : null;
  } catch {
    return null;
  }
}

const paid = (players, scores) =>
  players.map(({ id }) => ({
    id,
    add: scores[id] ?? 0,
    message: scores[id] ? "打完了，奖金给你了" : "打完了，这次没有得分",
  }));

/** @type {import("./judge").OnHongbaoOpen} */
export function onHongbaoOpen({ hongbao }) {
  // 离截止留 3 小时：服务一时连不上，还来得及多试几次
  return { timer: hongbao.endsAt - 180 * MINUTE };
}

/** @type {import("./judge").OnUserJoin} */
export function onUserJoin({ player, state }) {
  // 到时间一次最多写给 500 人，满了就不收
  const joined = (state?.joined ?? 0) + 1;
  if (joined > 500) return { refuse: "人满了" };
  return { state: { joined }, players: [{ id: player.id, message: "参加了" }] };
}

/** @type {import("./judge").OnHongbaoTimer} */
export async function onHongbaoTimer({ players, now }) {
  const scores = await ledgerOf();
  if (!scores) return { view: { summary: "正在等最后的结果" }, timer: now + 5 * MINUTE };
  return { players: paid(players, scores), end: true };
}

/** @type {import("./judge").OnHongbaoEnd} */
export async function onHongbaoEnd({ players, canRetry }) {
  const scores = await ledgerOf();
  if (scores) return { players: paid(players, scores) };
  if (canRetry) return { retryAfter: 30 };
  return {
    players: players.map(({ id }) => ({ id, message: "连不上游戏，没能结算" })),
    view: { summary: "连不上游戏，没能结算" },
  };
}
```

- **失败要接住**：返回一个新的 `timer`，过几分钟再来，想等多久都行。没接住的话只会再试 5 次，前后两三分钟，还不行红包就暂停，而且恢复不了。
- 每次重试都从头执行，请求会再发一遍：同一个请求发几次，你的服务要回一样的结果。会记账、扣次数的 `POST` 带上红包编号和第几回合，发过的不再算。
- 等返回的时候，这个红包的提交都排在后面，最多 15 秒。别每回合都联网，只在真的要取结果时才发。
- `players` 的顺序和条数由红包站定，你的服务按数字 ID 对人；总账里没有的人当作 0。
- 一次最多写给 500 人：在 `onUserJoin` 里数着人数，满了不收；更多的用下面的推送分几次结清，或者全部放到 `onHongbaoEnd`（一次 5000 人）。
- 请求和返回跟着这次执行存下来，下载的完整记录里有，`npm run replay` 用它们重放。

### 后端推送：`backend`

你的后端主动告诉红包站一件事，红包站验过签名，执行 `onBackendEvent` 或 `onBackendUserEvent`。能直接用的代码在 `examples/forum-guess/service/push.mjs`：生成钥匙、签名、发送、等结果、该重试的重试，Node 20 以上、Bun、Cloudflare Workers 都能跑，不用装包。

**在 `judge.js` 里声明**：`export const backend = "https://game.example.com"`，只写到域名，不带路径。后端由发红包的人自己部署的，写 `{ param: "server" }`，`server` 是一个地址参数。红包页的判定器一栏和发红包的确认窗会列出这个网址。写了 `meta.sealed` 的不能有后端。

- `onBackendUserEvent` 是替某个参加过的人提交，同 `onUserSubmit`：在帖子里回复、在别的地方操作、关了网页的人要领钱。规则一样的，加一行 `export const onBackendUserEvent = onUserSubmit;` 就行；要分开处理的（后端交来的只认凭证）写成另一个函数。不写就不收。
- `onBackendEvent` 是一件关于整个红包的事：比赛有了结果、一局打完了。一次能改 500 人。

**钥匙**：后端自己生成一对 P-256 的钥匙。私钥只留在后端，放在密钥设置里，不写进代码和仓库；公钥放在 `https://你的后端/.well-known/hb-keys.json`，返回 `{ "keys": [{ "kty": "EC", "crv": "P-256", "x": "…", "y": "…", "kid": "2026-12" }] }`。换钥匙时两把公钥一起放着，改用新的签；用旧的签过的推送都问到结果了，再拿掉旧的。

**推送**：`POST https://hb.lafi.sh/api/hongbao/<红包编号>/events`，两种内容选一种：

```json
{ "id": "replies-17", "users": [{ "id": 10002, "input": "50" }] }
```

```json
{ "id": "closed", "type": "game.finished", "data": { "scores": { "10002": 320 } } }
```

- 第一种一条一条执行 `onBackendUserEvent`，和这些人自己提交一样，算进 `player.attempts`，不受提交间隔限制。`id` 是 LINUX DO 的数字编号，不是用户名。一次最多 500 条、合计 512 KB，`input` 每条 1–200 字；同一个人能有好几条，按先后执行。没参加的、已经结算的跳过。
- 第二种执行一次 `onBackendEvent`，`type` 最多 64 字，内容最大 64 KB。
- 事件的 `id` 是 1–64 个字母、数字、`.`、`_` 或 `-`。同一个红包里同一个编号只执行一次，再发一遍返回上次的结果；编号一样、内容不一样的不收。
- 有加有减、几个人要一起变的，用第二种一次写完。拆成很多条，先加后扣，加到一半奖池空了，红包当场就结束了。
- 参加的超过 500 人，要用 `onBackendEvent` 一次结清：分几次推送，每次最多 500 人，`data` 里写每个人**一共**该得多少，代码只补差额（下面模板里的 `pay`），最后一次才返回 `end: true`。中途断了重来也不会多发。

**签名**：请求头 `Authorization: Bearer <JWT>`，只认 ES256，`kid` 写在头里。要写的：`iss` 你的后端（和 `backend` 一样），`aud` 是 `https://hb.lafi.sh`，`hongbao` 红包编号，`jti` 事件编号，`iat` 现在，`exp` 最多晚 60 秒，`body` 是请求内容的 SHA-256（base64url）。

**结果**：红包站收下就回，不等执行完。用 `GET …/events/<事件编号>` 问（同样签名，不写 `body`），结束以后 7 天内都问得到。回答里的 `hongbao` 还写着连续出错几次了（`failuresInRow`）、到几次就暂停（`failuresToPause`）、执行记录还能存多少（`runBytesLeft`）。

| 返回 | 意思 | 后端怎么做 |
| --- | --- | --- |
| 202 | 收下了，在排队或者正在执行；`status` 是 `waiting` 的，在等红包恢复发放 | 过几秒再问，不用重发 |
| 200，`status: "done"` | 执行了，`results` 里写着每个人加减了多少、代码留的话，跳过了谁和原因 | 一般不用再做什么。`users` 的看一眼 `results`：有 `result` 是 `failed` 或 `unable` 的，这几条没有执行，改好数据，换一个编号只推送这几条 |
| 200，`status: "failed"`，推送的是 `type` | 判定器报错，已经回滚，`error` 是原因 | **别自动重发**，连续出错 5 次红包会暂停领取。改好数据，换一个编号再推送 |
| 200，`status: "failed"`，推送的是 `users` | 连着 5 条报错，后面的没有执行。**前面做完的已经算数** | **别整批重发**，前面的人会再得一份。改好数据，换一个编号，只推送 `results` 里 `failed`、`unable` 和 `skipped` 的。`skipped` 的没有 `id`，照 `index`（在你推送的 `users` 里是第几个，从 0 数）找 |
| 200，`status: "stopped"` | 没做完，`reason` 写着是哪一种：`ended` 红包先结束了，`paused` 暂停了，`stopped` 后端停用了，`key` 签它的那把公钥撤下了，`full` 这个红包的执行记录存满了；`users` 的，已经做完的算数 | 停下。只有 `key` 的可以接着推：换一把还在用的钥匙签，换一个编号，`users` 的只推送 `results` 里 `failed`、`unable` 和 `skipped` 的（`skipped` 的照 `index` 找） |
| 429 | 上一个事件还没做完，或者推送、查询得太勤（推送一分钟最多 10 次） | 等 `Retry-After` 写的秒数，编号不变 |
| 401 | 签名没通过，`message` 写着哪里不对 | 重新签一张，编号不变 |
| 503，或者没有回答 | 红包站在维护，或者读不到你的公钥 | 编号不变，隔 1、2、4 分钟再试，最长隔 1 小时 |
| 400、413 | 判定器没声明后端，或者内容不对 | 改代码 |
| 404 | 没有这个红包，或者还没开放；用 `GET` 问结果时，是没收到过这个事件，或者红包结束超过 7 天 | 先核对红包编号。推送了没收到回答、问结果是 404 的，用同一个编号、同样的内容再推送一次 |
| 409 | 红包已结束、因为出错暂停了、后端被停用了、执行记录满了，或者编号用过了 | 停下，看 `code` |

- **回答 202 不等于发了钱。** 推送以前先把事件存下来，记下编号，问到结果再划掉。后端中途重启，用同一个编号、同样的内容再发一遍就行。
- 一次推送后面的先后不保证：数据里写上第几回合、现在的总数，代码对不上就不改。
- 事件的内容会留在完整记录里，红包作者能下载。别带密钥，也别带玩家不愿意让人看到的东西。
- 红包站只查是谁发的，不查算得对不对。代码要自己查：分数是不是整数、一个人最多能得多少。
- 私钥泄露了：先从 `hb-keys.json` 里拿掉那把公钥，5 分钟内失效；等不及就在判定器页的“编辑”里停用这个后端，马上生效，判定器也连不上它了，玩家照常能玩。
- 想让大家事后能核对的，后端开局先公布随机种子的 SHA-256，结束后公布种子。

### 锁住输入框：`meta.pageOnly`

`meta` 里写 `pageOnly: true`（要同时有 `page`）：点「开」直接打开网页，红包页上不再有输入窗口，`hb.fill()` 回 `no_input`。参加由网页调 `hb.join()`，提交照旧用 `hb.submit()`。网页必须加载红包站的 SDK，10 秒没连上，红包页会写“这个网页没有反应”，给一个刷新按钮。这只是界面：会写脚本的人照样能直接提交，代码该查的还要查。

### 两份能直接改的模板

没有后端，到时间开奖：

<!-- 模板：没有后端 -->
```js
export const meta = { name: "押大小", points: true };

const MINUTE = 60_000;

/** @type {import("./judge").OnHongbaoOpen} */
export function onHongbaoOpen({ hongbao }) {
  // 截止前 10 分钟开奖
  return {
    timer: hongbao.endsAt - 10 * MINUTE,
    view: { summary: "截止前 10 分钟开奖" },
  };
}

/** @type {import("./judge").OnUserJoin} */
export function onUserJoin({ player, state }) {
  // 到时间一次最多写给 500 人，满了就不收
  const joined = (state?.joined ?? 0) + 1;
  if (joined > 500) return { refuse: "人满了" };
  return {
    state: { joined },
    players: [{ id: player.id, message: "参加了，写“大”或“小”" }],
  };
}

/** @type {import("./judge").OnUserSubmit} */
export function onUserSubmit({ player, input }) {
  if (input !== "大" && input !== "小")
    return { players: [{ id: player.id, message: "只能写“大”或“小”" }] };
  return {
    players: [
      {
        id: player.id,
        state: { side: input },
        message: `押了${input}，开奖以前能改`,
      },
    ],
  };
}

/** @type {import("./judge").OnHongbaoTimer} */
export function onHongbaoTimer({ players, hongbao }, { random }) {
  const side = random.pick(["大", "小"]);
  const right = players.filter(({ state }) => state?.side === side);
  const each = Math.floor(hongbao.unclaimed / Math.max(right.length, 1));
  return {
    view: { summary: `开了${side}，${right.length} 个人押中` },
    players: right.map(({ id }) => ({
      id,
      add: each,
      message: `押中了，${right.length} 个人平分`,
    })),
    end: true,
  };
}
```

有后端，游戏在网页和后端里玩，后端算分：

<!-- 模板：有后端 -->
```js
const BACKEND = "https://game.example.com";

/** 认哪个后端：只写到域名 */
export const backend = BACKEND;
/** 只有结束那次联网，玩家参加时不联网，不用一个一个排队 */
export const network = [
  { url: `${BACKEND}/api/`, token: true, only: ["onHongbaoEnd"] },
];
export const meta = {
  name: "我的游戏",
  points: true,
  page: `${BACKEND}/`,
  pageOnly: true,
};

/**
 * 规则：scores 是后端算好的 { 编号: 一共该得多少 }，只补还没记上的那一段。
 * 同一份分数来两次，第二次什么都不加。
 */
function pay(players, scores) {
  return players.flatMap(({ id, pending }) => {
    const score = scores[id] ?? 0;
    if (!Number.isInteger(score) || score < 0) throw new Error("分数不对");
    if (score <= pending) return [];
    return [{ id, add: score - pending, message: "按这局的分数入账" }];
  });
}

/** @type {import("./judge").OnUserJoin} */
export function onUserJoin({ player }) {
  return { players: [{ id: player.id, message: "参加了" }] };
}

/** @type {import("./judge").OnBackendEvent} */
export function onBackendEvent({ event, players }) {
  if (event.type !== "game.finished") return {};
  return { players: pay(players, event.data.scores), end: true };
}

/** @type {import("./judge").OnHongbaoEnd} */
export async function onHongbaoEnd({ players, canRetry }) {
  // 后端一直没推送来，到截止时间自己去问一次
  try {
    const answer = await fetch(`${BACKEND}/api/result`);
    const result = answer.ok ? await answer.json() : null;
    if (result?.done === true) return { players: pay(players, result.scores) };
  } catch {
    // 连不上、超时，或者分数不对
  }
  if (canRetry) return { retryAfter: 30 };
  // 3 分钟都问不到：说清楚为什么没有加钱
  const message = "连不上游戏，这局没能结算";
  return {
    players: players.map(({ id }) => ({ id, message })),
    view: { summary: message },
  };
}
```

玩到一半关了网页的人也要算的，再写 `onBackendUserEvent`，由后端替这个人提交。完整的例子（服务、网页、判定器和测试）在 `examples/game-service`。

### 参数：`params`

同一份代码能发出不同的红包：代码声明要填什么，发红包的人在网站上填，函数收到的 `params` 就是它。会变的东西（答案、范围、次数、题目）写成参数，别写死在代码里。

- `export const params = [ … ]`：最多 20 项，每项 `{ key, label, hint, guide, type, default, required, revealAtEnd }` 加上这种类型自己的限制。`key` 只用字母、数字和下划线；`label` 是表单上的名字，最多 20 个字；`hint` 是一句说明，最多 60 个字；`guide` 是一个 https 链接，表单和判定器页在这一项旁边显示“怎么填 ↗”（部署说明、去哪拿密钥）；`required` 默认 `true`；`revealAtEnd` 默认 `false`。
- 十一种 `type`：
  - `text`：单行文字，`minLength`、`maxLength`（最多 200）
  - `textarea`：多行文字，`maxLength`（最多 2000）
  - `integer`：整数，`min`、`max`、`step`（要是 `step` 的倍数，从 `min` 算起）
  - `money`：金额，整数分，`min`（至少 1）、`max`
  - `time`：日期和时间，毫秒整数，精确到分钟（秒和毫秒是 0），2000–2100 年；表单上按发红包的人设备的时区选，给人看时按看的人的时区写。不能写 `default`、`min`、`max`、`step`，先后、早晚写在 `check` 里，和 `hongbao.openedAt`、`hongbao.endsAt` 比
  - `switch`：开关，`true` 或 `false`
  - `choice`：选一个，`options` 是 2–20 个 `{ value, label, hint, set }`，值是 `value`。选项联动：`set` 是选了这一项时把别的参数改成的值（写法同 `default`，金额是整数分），比如难度选“简单”就 `set: { bombs: 3, max: 50 }`，发红包的人之后还能改；`hint` 是选了这一项时下面显示的说明（最多 60 个字），代替这个参数自己的 `hint`。默认选中的那一项改的值，要和那个参数自己的 `default` 一样（或者那个参数不写 `default`）
  - `list`：一行一个的文字，`minItems`、`maxItems`（最多 100）、`maxLength`（每项最多几个字，最多 200）
  - `table`：每行几格，`columns` 是 1–8 列 `{ key, label, type, required }`，`type` 是 `text`、`textarea`（能换行的长文字，不写 `maxLength` 最多 200 个字，最多能写到 1000）、`integer`、`money`（带各自的限制）或 `time`（一张表最多一列），`minRows`、`maxRows`（最多 100）。三列以上或者有时间列的，表单上一行画成一张卡片，标题是这个参数的 `label` 加序号（“回合 1”），`label` 按这个写。`default` 里的格子可以是 `null`（必填的列也行），填写和开放时才要求填满：`default: Array(4).fill({ at: null, question: null, a: null, b: null })` 就是默认给 4 张空卡片
  - `key`：密钥（比如 AI 服务的），见下面“密钥”
  - `url`：地址，发红包的人填一个 https 地址（比如自己部署的服务）。规则同 `network` 的地址；代码收到的以 `/` 结尾（填 `https://a.workers.dev` 收到 `https://a.workers.dev/`），用 `new URL("api/x", params.server)` 拼。公开，开放后不能改。最多 3 项，不能写 `default` 和 `revealAtEnd`。写进 `network`（`{ param: key }`）判定器才能请求它；密钥的 `to`、`meta.page` 也能指向它。
- 网站按声明校验，代码收到的都是对的：文字去掉了首尾空白；没填的选填项，开关是 `false`，列表和表格是 `[]`，其他是 `null`。整份最大 16 KB。
- 参数分三种，按什么时候公开选：

  | | 代码读得到 | 红包进行中 | 结束后 | 用来放 |
  | --- | --- | --- | --- | --- |
  | 普通参数 | 能 | 公开 | 公开 | 范围、次数 |
  | `revealAtEnd: true` | 能 | 不公开，只公布参数封存值；表格和列表能先公开前几行（`reveal`） | 公开，能核对没换过 | 答案、谜底、每一轮的题目 |
  | `type: "key"` | 不能 | 不公开 | 不公开，结束后删除 | AI 等服务的密钥 |

  公开的参数：附带网页从 `hb.ready()` 的 `hongbao.params` 读（只用来显示），后端从红包信息接口读（见“后端认人和读红包”）。

- 结束后公开（`revealAtEnd: true`；旧写法 `secret: true` 同样认）：开放时只公布参数封存值，结束后和代码、种子一起公开。回复里会不会透露它，要看代码怎么写。表格和列表能提前公开前几行，见“先公开前几行：`reveal`”。
- 密钥（`type: "key"`）：`{ key, label, hint, type: "key", to, header, prefix, required }`。发红包的人自己填，代码读不到（`params` 里没有它），代码请求 `to` 开头的地址时，网站把它加进请求头 `header`（默认 `Authorization`），值是 `prefix`（默认 `"Bearer "`）加密钥；Anthropic 这类写 `header: "x-api-key", prefix: ""`。`to` 要在 `network` 里；`to` 写 `{ param: "server" }` 就只发给发红包的人在地址参数 `server` 填的地址（`network` 里也要有 `{ param: "server" }`）。最多 3 项，不能写 `default` 和 `revealAtEnd`。领的人每提交一次就可能调一次服务，费用从发红包的人的密钥扣：限制每人能试几次，提醒对方在服务商那边设消费上限。本地 `--live` 时密钥从 judge.js 旁边的 `keys.local.json`（`{ "ai": "sk-…" }`，不提交）读；`npm test` 用不到密钥。会联网的判定器里有文字参数像密钥（名字里有 key、token、密钥这类字样），`npm run check` 会提醒改用 `type: "key"`。
- 看情况显示：参数可以写 `when: { param: "mode", is: ["fixed"] }`，前面一项“选一个”选的是 `is` 里的值时才显示这一项（跟着开关写 `is: true` 或 `false`）。藏起来的项不用填，代码收到 `null`，红包页也不列。用在两种做法二选一时：一个“选一个”当切换器，下面各放各的项，比如“奖励怎么定：按奖池分 / 自己定价”，按奖池分时显示“预计人数”，自己定价时显示“每份多少”。`param` 要写在这一项前面；密钥和地址不能写 `when`。
- `export function explain(params, hongbao)`（可选）：发红包的人边填边看的说明，把要自己算的写成算好的数。改了参数网站就问一次（打字停一下再问），返回 `{ hints, warnings, summary }`，都可以不写：`hints` 是参数的 key 对一句话，代替那一项写死的 `hint`（“每份约 0.35 LDC，大约够 17 人”）；`warnings` 是那一项下面的黄字提醒，不拦，能照样发（“价定得高，一局会很快结束”）；`summary` 是参数下面最多 3 行总结。每句最多 60 个字。`hongbao` 同 `check`，金额按 `hongbao.step` 写（三方积分红包按积分的单位）。不能联网，`Math.random()` 每次都一样；要拦住的写在 `check` 里。`npm run check` 用默认参数跑一次，把它算的写在参数表单预览下面。
- `export function check(params, hongbao)`（可选）：查几项合起来对不对，比如“最小不能大于最大”“奖池够不够每份 0.01”。`hongbao` 是 `{ title, total, unit, step, points, openedAt, endsAt }`（`unit`、`step`、`points` 见“三方积分红包”；`openedAt`、`endsAt` 是开放和截止的时间，毫秒：还没开放时，`openedAt` 是选好的定时开放时间，没选就是现在）。时间参数的先后、早晚就在这里查，比如第一回合要晚于 `openedAt`、最后一回合要早于 `endsAt`；开放前网站会再查一次。返回问题的数组 `[{ key, message }]`（`key` 是参数的 `key`，`message` 最多 100 个字），没问题返回 `[]`。发红包的人填参数时执行（边填边查，问题马上标出来），不能联网，`Math.random()` 每次都一样。
- `export const hongbao = { … }`（可选）：用它发的红包在“发多少”的默认值和范围，只能收窄网站的规则：`total: { min, max, default }`（金额是整数分；`meta.points` 的判定器用在三方积分红包上时，三个数都是多少个最小单位）、`deadline: { value, unit }`（默认截止时长，最长 90 天，`unit` 是 `"minutes"`、`"hours"` 或 `"days"`）、`prompt`（领取提示的默认值，最多 40 个字）、`humanCheck`（建议打开领取前人机验证；默认别写，见要点第 4 条）、`pageAutoOpen`（建议打开红包页时自动打开附带网页；带网页的玩法都写上，有附带网页才起作用）、`title`（红包标题的默认值，最多 100 个字）、`note`（说明的默认值，最多 2000 个字，写法同发红包时的说明：一个回车就换行，`[文字](#附带网页)` 是打开附带网页的按钮，没有网页时只剩文字；带网页的第一行就放这个按钮）。标题和说明是挑了这个判定器时替发红包的人填好的，没改过的才跟着判定器换。这里没有份数，要几个人能领，做成参数。
- `export const meta = { name, description, page, pageOnly, points, raise, sealed }`（可选）：判定器的名字（最多 20 个字）和一句说明（最多 60 个字），贴代码时自动填好，之后以网站上的为准。`page` 是判定器带的附带网页（https，规则同附带网页），用它发红包时替发红包的人填好；怎么做见“带网页的玩法”。网页放在发红包的人自己的服务上时写 `page: { param: "server", path: "play/" }`：跟着对方填的地址填好，`path` 选填，接在地址后面（不以 `/` 开头）。`pageOnly` 见“锁住输入框”，`points` 见“三方积分红包”，`raise` 见“有人加注”，`sealed` 见“结束前保密”。
- 这几个导出（还有下面的 `form`）写得不对，`npm test` 不跑，`npm run check` 写“参数声明写得不对”和哪里不对。

### 用网页填参数：`form`

参数平时由网站照 `params` 画成表单。也能换成你自己的网页：发红包的人在填参数的那一步点“打开网页”，它在一个大弹窗里打开：

```js
export const form = { page: "https://game.example.com/form" };
```

- `page` 是一个写死的 https 网址，规则同附带网页（最多 500 个字，不能写 `{ param, path }`）。
- **写了 `form`，发红包的人就只在你的网页里填**，网站不再另外给一份表单（密钥和地址除外）。所以每一项都要在网页里填得了：网页没反应时，没有别的地方填，只能先存草稿。`params` 的 `label`、`hint` 照样要写好：判定器页的“参数和试一试”、定时和开放以后锁着看的参数，还有站长关着附带网页时，都是网站照它画的。以前的 `plain: true` 不起作用了，写着也不报错，可以删掉。
- 值得做：参数多、分回合（一次排好十回合的时间），或者想让对方边填边看玩家会看到什么。三五项参数不值得：`params` 加 `explain` 就够了，也不用一直管着一个网页。
- **网页打不开，就不能开放，也不能定时**。网站的服务器会请求一次 `page`，要回 2xx，还要允许红包站嵌入（见“网页这边”）；要登录才能看、会拦服务器请求的网页都不行。草稿照样能存；已经定时的，到点照常开放。
- **`page` 写最后停下的那个网址**：红包站只认 `page` 里的域名。写 `https://example.com/form`、打开却跳到 `https://www.example.com/form` 的接不上，也算打不开。同一个域名里跳转没关系。
- **`check()` 照样拦**。网页只是替人填表，谁都能绕过它：规则都写在 `params` 和 `check()` 里，网页只显示 `problems`，别只在网页里查。
- 密钥和地址不给网页，网页也不能写，网站把它们画在表单上；`params` 里只有这两种时不能写 `form`。写了 `revealAtEnd` 的照样给网页，网站会告诉对方：这一项结束后才公开，但这个网页看得到。
- **每改一下就交**：文字框用 `input` 事件，不要等 `change`（离开那一格才有），也不要攒着一起交。对方点“存草稿”“保存并开放”时，网站只等网页把正在填的那一格交过来；还在网页里攒着的，存的、开放的都是没改之前的。
- 网页里分几屏的，不要用 `history.pushState`，也不要改 `#`：每多一条历史，就要多按一次没有反应的返回；手机上点“完成”，网页还会跟着一条条退回第一屏。要记在地址里用 `history.replaceState`。
- **大小**：电脑上 1024 宽，窗口窄就跟着变窄，高是浏览器里看得到的高减去大约 170，最高 833（13 寸笔记本上大约 600）；手机上和屏幕一样宽，差不多一样高。上面那一条（域名、“刷新”、“完成”）是网站的，网页里不用再写大标题，也不要放“完成”“保存”，改了就已经交了。网页自己上下滚动，旁边没有别的滚动条；左右拖动、按住拖动也能用，手指往下拉不会关掉弹窗。
- 点了“完成”以后网页还在，只是看不见，再打开还是刚才的样子；换了步骤再回来，会重新加载。看不见的时候 `hb.on("form")` 照样会来。
- 第一次打开，网站会先问一次，同附带网页。网页不知道填的人是谁：`hb.ready()`、`hb.submit()`、`hb.identity()` 这些在这里都用不了。不要让人在里面登录、付款。
- 网页是活的，判定器的版本是冻结的：旧草稿可能还用着旧版，改网页时看 `version`（判定器的第几版），旧版的参数也要能填。

网页用这三个方法，类型在 `page/hb.d.ts`：

- `await hb.form()`：现在填的，`{ values, problems, hongbao, version, theme }`；不是在填参数时是 `null`，所以同一个网页也能兼作附带网页。**一打开就要调用它**：调用以后网站才显示网页，约 12 秒没有就写“这个网页没有反应”。
  - `values` 是每个参数的 `key` 对值，写法同函数收到的 `params`：金额是多少个最小单位的整数（0.50 LDC 是 `50`），时间是毫秒。没填的是 `null`，表格里没填的格子也是；没有行的表格是 `[]`。
  - `problems` 是还要改的，`[{ key, message }]`，`check()` 说的也在里面。
  - `hongbao` 是 `{ title, total, unit, step, opensAt, endsAt }`，发红包的表单上别处填的：`total` 是总奖池，多少个最小单位，还没填是 `null`；`opensAt` 是 `null` 就是马上开放。截止时间在挑判定器那一步就定了，排时间要排在 `endsAt` 之前；标题和定时开放到最后一步才填：标题没填时，`title` 是你的 `hongbao.title`，没写就是“代码判定”，别拿它当网页的大标题。这些后面都还会变（写“开放后 24 小时截止”的，`endsAt` 跟着开放时间走）。
- `await hb.setParams({ key: 值 })`：只写要改的，草稿由网站存。回 `{ problems }`；`check()` 要跑一下，它说的晚一点从 `hb.on("form")` 来。没有这个参数、写法不对、超过 16 KB 的，整次不收并抛错，`error.message` 是原因：这是网页写错了，写给你看的，给人看的话自己写。选项带 `set` 的，跟着改的参数也一起改。
  - **金额写数字，不写文字**。`<input>` 的 `value` 是文字，写的又是 LDC：`"50"` 不收，要先换算成多少个最小单位，`Math.round(Number(input.value) / Number(hongbao.step))`。
- `hb.on("form", fn)`：在网页外面改了（金额、时间），或者 `check()` 有了结果，`fn` 收到的同 `hb.form()`。

本地试：网页放在 `page/form.html`，运行 `npm run page -- --form`（见“五个命令”）。

一个完整的网页，填一张 `rounds` 表（`at` 是时间列，`question` 是文字列），一次排好每回合的揭晓时间：

```html
<!doctype html>
<html lang="zh-CN">
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>排回合</title>
  <script src="https://hb.lafi.sh/sdk/v1.js"></script>
  <p id="said">正在连接红包站…</p>
  <main id="fill" hidden>
    <form id="plan">
      <label>几回合 <input id="count" type="number" min="2" max="10" /></label>
      <label>每隔几小时揭晓一次 <input id="gap" type="number" min="1" /></label>
      <button>排好时间</button>
    </form>
    <!-- 放在表单外面：在题目里按回车，不会把时间重排一遍。 -->
    <ol id="rounds"></ol>
    <ul id="problems"></ul>
  </main>
  <script>
    const $ = (id) => document.getElementById(id);
    /** hb.form() 给的，改了就跟着改。 */
    let form = null;
    let drawn = "";

    function draw() {
      const { rounds } = form.values;
      // 回合没变就不重画：重画会打断正在打字的人。
      if (JSON.stringify(rounds) !== drawn) {
        drawn = JSON.stringify(rounds);
        $("rounds").replaceChildren(...rounds.map(rowOf));
      }
      $("problems").replaceChildren(...form.problems.map(({ message }) => {
        const line = document.createElement("li");
        line.textContent = message; // 文字用 textContent、value 放，不拼 innerHTML
        return line;
      }));
    }

    function rowOf({ at, question }, index) {
      const input = document.createElement("input");
      input.placeholder = "题目";
      input.value = question ?? "";
      // 打一个字就交一次，不用 onchange：打完就点“存草稿”，也不会少最后一句。
      input.oninput = () => {
        form.values.rounds[index].question = input.value;
        drawn = JSON.stringify(form.values.rounds);
        save();
      };
      const line = document.createElement("li");
      line.append(input, at ? ` ${new Date(at).toLocaleString()} 揭晓` : " 没定时间");
      return line;
    }

    // 每改一处就交给红包站，还有哪些要改由它说。
    async function save() {
      try {
        form.problems = (await hb.setParams({ rounds: form.values.rounds })).problems;
      } catch (error) {
        console.error(error); // 哪里写得不对，看 error.message
        form.problems = [{ message: "刚才改的没有交给红包站，请再改一次。" }];
      }
      draw();
    }

    $("plan").onsubmit = (event) => {
      event.preventDefault();
      // 时间精确到分钟；没选定时开放，就从现在算。
      const start = Math.ceil((form.hongbao.opensAt ?? Date.now()) / 60_000) * 60_000;
      form.values.rounds = Array.from({ length: Number($("count").value) }, (_, index) => ({
        at: start + (index + 1) * Number($("gap").value) * 3_600_000,
        question: form.values.rounds[index]?.question ?? null,
      }));
      save();
    };

    hb.on("form", (now) => {
      form = now;
      draw();
    });
    hb.form().then((now) => {
      if (!now) {
        $("said").textContent = "这个网页是发红包时填参数用的，请在红包站发红包时打开。";
        return;
      }
      form = now;
      // 草稿里排过的，照它写；没有就先写 4 回合、隔 24 小时。
      const [first, second] = now.values.rounds;
      const hours = first?.at && second?.at ? (second.at - first.at) / 3_600_000 : 0;
      $("count").value = now.values.rounds.length || 4;
      $("gap").value = Math.round(hours) > 0 ? Math.round(hours) : 24;
      $("said").textContent = "每回合问什么？";
      $("fill").hidden = false;
      draw();
    });
  </script>
</html>
```

### 三方积分红包：`meta.points`

红包也能用别的网站的积分发（三方积分）。这种红包只能用 `meta` 里写了 `points: true` 的判定器；不写的只能用在 LDC 和🐟红包上。

- 写了 `points: true`，所有金额都是**多少个最小单位**：`hongbao` 的数、`add`、`pending`、`claims[].amount`、金额参数，全是整数个最小单位。LDC 和🐟的最小单位是 0.01，就是分，和不写一样。
- `hongbao.step` 是最小单位（`"0.01"`、`"1"`、`"100"`），`hongbao.unit` 是单位（`"LDC"`、`"🐟"` 或积分的单位），`hongbao.points` 是积分的名称、单位和发行方的域名（别的红包是 `null`）。
- 写给玩家看的金额用 `tools.money.format()`，它按最小单位定小数位，再接上 `hongbao.unit`；不要自己除以 100。
- 代码里直接写的数（比如答对一题 `add: 100`）在三方积分红包上是 100 个最小单位，可能比你想的大很多：按奖池算（`even(n)`、`lucky()`），或者做成金额参数让发红包的人填。
- 自己的服务签的凭证，金额也是多少个最小单位；红包信息的 `units` 给的就是这个数。
- 测试和模拟：`tests.json` 的测试、`simulate.json` 的 `hongbao` 里写 `"points": { "name": "星星", "unit": "星星", "step": "1" }`（可选 `host`），就按三方积分红包跑：`total` 和所有金额都是多少个最小单位，`npm run simulate`、`npm run page` 按最小单位写金额。没写 `meta.points` 的判定器这样写会报错。

### 链接参数：`param`

拉人来玩（帮砍、拼车）用它；红包站不记谁带来了谁，记在代码的 `state` 里。

- 代码给一个人写 `param`（在这个人那一项里）：1–64 个字母、数字、`-` 或 `_`。之后这个人用红包页的“分享”或附带网页的 `hb.share()` 分享，链接后面都带上 `?p=<param>`。
- 别人从这个链接打开红包页再参加、再提交，函数收到的 `param` 就是它；登录、换到正式地址都不会丢。没带、带的不合规则是 `null`。
- `param` 写能找回“谁请的、请去哪”的编号，比如请人的那个人的 LINUX DO 数字 ID、车号。不合规则的算出错。
- 链接谁都能改、能转发，只当线索：收到时核对它指的人在这个红包里参加过、还没结算，自己请自己要拦住。处理提交时读不到别人的数据，请过人的名单记在共用的 `state` 里。
- 附带网页从 `hb.ready()` 的 `param` 读到打开时的 `?p=`，只用来显示（“你是来帮谁砍的”），提交时红包站自己交给代码。

### `tools`（全是同步的）

- `tools.random`、`tools.userRandom`：`next()`（[0, 1)）、`int(min, max)`（含两端）、`pick(items)`、`shuffle(items)`（返回打乱后的新数组）。`userRandom` 只有 `onUserJoin`、`onUserSubmit`、`onBackendUserEvent` 里有。
- `tools.money`：按“奖池里还没被占的分成 n 份”算，已经领到钱的人算用掉的份，剩下最后一份时给全部：`even(n)`（平均，向下取整）、`lucky("double", n)`（拼手气，微信同款，二倍均值）或 `lucky("bounded", n)`（支付宝同款，均值上下 50%）；`format(2000)` 得 `"20.00"`。要分成几份一定要写 `n`，最好做成参数。
- `tools.code`：`personal(key, parts, length?)`（HMAC-SHA256 转 Crockford Base32，默认 10 位，比如按用户名生成个人口令）、`totp(secret, { step, digits, offset })`（RFC 6238，兼容验证器 App；`offset: -1` 是上一步）、`window(seconds)`（`now` 落在第几个时间段）、`same(input, code)`（按 Crockford 比：不分大小写，O=0、I/L=1，忽略空格和横线）
- `tools.text.normalize(text)`：NFKC、去零宽字符、合并空白、转小写
- `tools.time.parts(timeZone?)`：`now` 在某个时区的 `year`、`month`、`day`、`hour`、`minute`、`second`、`weekday`（1 是周一，7 是周日），默认 Asia/Shanghai

### 随机数

- `tools.random` 是这一次执行的：同一个人每次提交拿到的都不同，`Math.random()` 也是它。`tools.userRandom` 是这个人固定的：提交几次都一样，适合“每人抽一次签”。
- 两个都能复现：红包开放时公布种子的封存值，结束后公开种子，谁都能核对。测试和模拟用固定的种子，所以每次结果一样。
- 用 `tools.random` 时，玩家能靠反复提交重新抽：代码要是在回复里露了随机结果，就限次数，或者改用 `userRandom`。
- `crypto.getRandomValues`、`crypto.randomUUID`、`node:crypto` 的随机是真随机，能用，但没法重放核对，`npm run check` 会提醒。

### 能用的

- Web 标准：完整的 `crypto`、`Intl`（能按时区算时间）、`TextEncoder`、`URL`、`atob`、`btoa` 等。
- Node 模块，只能在文件开头静态 import，必须带 `node:` 前缀：`node:crypto`、`node:buffer`、`node:util`、`node:zlib`、`node:path`、`node:querystring`、`node:string_decoder`、`node:assert`、`node:url`、`node:events`。比如 `import { createHmac } from "node:crypto";`。
- `console`：线上丢弃，只在本地的 `npm test` 和 `npm run simulate` 里看得到。

### 不能用的

- 没导出 `network` 就不能联网：`fetch` 会报错。
- 别的 Node 模块（`node:fs`、`node:net`、`node:http`、`node:os`、`node:child_process` 等）、npm 包、import 别的文件或网址。要用第三方库，就把要用的部分放进 `judge.js`。
- 动态 `import()`、`require`、`caches`。
- 全局变量记东西：每次执行可能在不同的沙箱里，要记的放进 `state`。

### 限制

- CPU：处理参加和提交的（`onUserJoin`、`onUserSubmit`、`onBackendUserEvent`）每次最多 50 毫秒，别的每次最多 200 毫秒。本地不限 CPU，前一种超过 1 秒、后一种超过 3 秒算超时，超过 50 毫秒的标“慢”（线上可能超时）。
- 函数外面、文件顶层的代码，线上算在每个沙箱的第一次执行里，别在那里做大量计算；跑了超过 50 毫秒，`npm test` 和 `npm run check` 会提醒。
- `judge.js` 最大 256 KB，`tests.json` 最大 256 KB；共用的 `state` 最大 64 KB，每个人的 `state` 最大 4 KB，都最多嵌套 100 层；公开的 `view.data` 最大 16 KB，每个人的 `view.data` 最大 4 KB；整个返回最大 1 MB；输入最多 200 个字；所有测试加起来最多执行 200 次。

### 能执行多少次

不是玩家提交引起的执行（定时、加注、后端推送），一个红包的执行记录合计最多 32 MB，其中后端推送最多用 24 MB。每次至少按 1 KB 算，后端替玩家提交的一条至少按 3 KB。算下来：

- 定时和加注，`state` 小的能执行约 3 万次；`state` 有 30 KB、每次都改的，约 800 次。前 500 次不管多大都能执行（一次不超过 64 KB）。`state` 没变时不重复算。
- 后端替玩家提交，一个红包约 8000 条。
- 满了以后：定时不再执行，推送返回 409，玩家照常提交，红包到截止时间照常结束，`onHongbaoEnd` 不受影响。

### 出错

代码抛错、超时、返回不对（`add` 不是整数、写了没参加或已经结算的人、`message` 太长、`param` 不合规则、`state` 转不成 JSON 或者超过大小），这一次什么都不改。接下来怎么样，看是哪个函数：

| 哪里出错 | 会怎么样 |
| --- | --- |
| `onHongbaoOpen` | 红包开放不了 |
| `onUserJoin`、`onUserSubmit` | 玩家看到“判定器出错了，这次没有判定，可以再提交一次。”，不算提交过。连续出错 5 次，红包暂停领取；中间成功一次就重新数。写了 `onHongbaoEnd` 或 `meta.sealed` 的，红包作者自己提交出错不算在这 5 次里 |
| `onBackendUserEvent`、`onBackendEvent` | 和提交一起数，连续出错 5 次暂停领取。`users` 的一次推送里错几条都只算 1 次，连着错 5 条就停下，后面的不执行 |
| `onUserTimer`、`onHongbaoTimer`、`onHongbaoRaise` | 马上暂停领取，因为没有人会再触发一次。超时、内存不够，或者这一次发过联网请求的，先再试 5 次 |
| `onHongbaoEnd` | 不暂停，按已经记好的待结算发钱。超时、内存不够的先再试，最多 10 分钟 |

暂停以后不会自己恢复，代码也改不了；红包作者可以提前结束，待结算照常发，不执行 `onHongbaoEnd`。

平台不限提交次数，也不替代码拦人：要限次数，就自己数着拒绝，并在 `message` 里说清楚。

## 带网页的玩法

代码判定红包可以带一个自己的网页，显示在红包页旁边（手机上在底部抽屉里），做格子、卡牌、棋盘、按钮、动画这些输入框做不了的玩法。现在大多数玩法都带网页。判定照旧只认 `judge.js`，网页最坏只是显示得不对。

### 判定器这边

- `export const meta = { name, description, page }`：`page` 写网页地址（https，不带端口），用它发红包时网页一起带上；网页放在发红包的人自己的服务上时写 `{ param: "server" }`（见“发红包的人自己部署的服务”）。
- `export const hongbao = { pageAutoOpen: true, note: "[打开数字炸弹，点格子开始猜](#附带网页)\n规则……", … }`：`pageAutoOpen` 让人一进红包页就打开网页；`note` 第一行就是打开网页的按钮，规则写在下面（说明长了会折叠，按钮放在后面要点“展开”才看得到）。
- 公开的 `view.data` 写网页要画的、大家都看得到的东西；这个人那一项的 `view.data` 写只给这个人看的（手牌、剩几次）。
- 只能在网页里玩的，再写 `pageOnly: true`，见“锁住输入框”。

### 发布顺序

1. 写 `judge.js` 和测试，`npm test` 过。
2. 改 `page/index.html`（模板接好了 SDK），每改一次跑 `npm run page -- --shot`：它在后台打开模拟器，截宽屏、1280×720 的屏幕、手机、手机抽屉拉起、手机横过来五张图存到 `shots/`，列出网页报错、加载失败的请求、连没连上 SDK。看图、照报告改，宽屏和手机都要对；`--play` 先按 `simulate.json` 提交完再截，看玩到一半的样子。人要自己点着试，就运行 `npm run page` 打开模拟器：宽屏、手机、多人（并排几个手机，一人提交其他人同步）三种布局，换几个人、`--cooldown 3` 试冷却、选“没登录”试登录、“快进到截止”看结束。
3. 网页放到静态托管上：Cloudflare Workers、GitHub Pages、Netlify、Vercel 的正式部署都能嵌进红包页；Cloudflare Drop 拖上去的要先认领，没认领会先弹安全验证，嵌不进来。地址写进 `meta.page`。
4. `npm run check` 过，去网站部署判定器。

### 网页和判定器怎么配合

- 输赢只由判定器算：判定器在 `view` 里写清楚格子、区间、谁猜过什么，网页照着画，不在网页里自己算谁赢了。
- **网页是活的，判定器代码是冻结的**：改了网页，进行中的红包马上用上新网页，但它们还跑开放时的那一版判定器。所以 `view.data` 里放一个版本号（比如 `{ v: 2, … }`），网页读到旧版本照旧版本画，改网页就不会弄坏还没结束的红包。提交也一样：网页新加了一种提交（比如每局结束交一次 `ROUND`），旧版判定器不认，只会回一句不认识；网页先看版本号，旧版就只交旧版认的。几个判定器共用一个网页时，每一个都要照顾到。
- 每个人自己的东西放这个人那一项的 `view`，别塞进公开的 `view`：只有本人看得到，又不用每次推给所有人。
- 网页里不存游戏状态，刷新、换设备都以判定器为准（`hb.view()`、`hb.myView()`、`hb.mine()`）。

### 网页这边

- 判定器写了 `onUserJoin` 的，开始按钮先调 `hb.join()`：`hb.me()` 的 `joined` 是 `false` 就是还没参加。
- 提交时按钮写“判定中”、不能再点，用 `hb.submit()` 的回答更新界面。没判定的每种原因都给一句提示：冷却（同一个人两次提交至少隔 2 秒，在别的红包里提交也算）用 `hb.me()` 的 `cooldownUntil` 和 `hb.now()` 倒数，或者照回答里的 `seconds` 等完自己再交一次，按钮上一直写“判定中”；没登录放一个按钮，点击时调 `hb.login()`。
- 用 `hb.on(...)` 订阅变化，不要自己轮询。
- 先按手机设计：手机上网页在底部抽屉里（拉起后上面只留约 32 像素），宽屏上网页窗口最窄约 360 像素。
- 单独打开网页（不在红包页里）时 `hb.ready()` 会报错，显示一段说明，请人去红包页玩。
- 网页里换画面不要用 `history.pushState`，也不要改 `#`：每多一条历史，按返回就要多按一次。要记在地址里用 `history.replaceState`。
- 网页的规则同附带网页：https、不带端口，不能放收钱、交易或让人输账号密码的东西。
- 网页要允许红包站嵌入：返回头加 `Content-Security-Policy: frame-ancestors 'self' https://hb.lafi.sh`（已经有 CSP 的，把这一项加进去），不要发 `X-Frame-Options`。静态托管一般不用改；自己的服务和它前面的代理常常默认加上 `X-Frame-Options`，要去掉。
- 网页能用脚本、表单、自己的 Cookie 和存储、新窗口、提示框、下载、全屏、写剪贴板、自动播放、系统分享、屏幕常亮、手柄、动作和方向传感器；不能用摄像头、麦克风、定位、支付、读剪贴板，也不能把整个红包页跳走。要拍照用 `<input type="file" accept="image/*" capture>`，不要用 `getUserMedia()`。

### SDK

网页里加 `<script src="https://hb.lafi.sh/sdk/v1.js"></script>`，就有全局的 `hb`。每个方法的返回和每种原因写在 `page/hb.d.ts`。

- `await hb.ready()`：`{ hongbao, viewer, theme }`。`hongbao` 有 `id`、`title`、`status`（`draft`、`active`、`ended`）、`unclaimed`（奖池还剩多少，比如 `"12.50"`）、`pool`（总奖池，含加注的）、`raised`（其中加注来的）、`unit`、`step`、`points`（同红包信息的）、`joins`（要不要先参加）、`judged`、`params`（现在公开的参数，同红包页代码一节列出的；结束后公开的结束后才有，代码用 `reveal` 先公开的有那几行，这几项的 `key` 另外列在 `partialParams` 里；密钥永远没有；只用来显示，后端要用的从红包信息接口读）、`sender`（发红包的人，`{ name, avatar }`：昵称和头像地址，没有头像时 `avatar` 是 `null`）等；`viewer` 是 `{ signedIn: true, name, avatar }` 或 `{ signedIn: false }`，只有昵称和头像；`param` 是红包页链接后面 `?p=` 的值，没有时 `null`，只用来显示（提交时红包站把它交给代码，见“链接参数”）。单独打开网页时它会报错。
- `await hb.view()`：公开数据 `{ summary, data, at }`，没有时 `null`。`hb.on("view" | "hongbao" | "announce" | "me" | "myView", fn)` 订阅变化，返回取消订阅的函数；`announce` 每次一条 `{ n, at, user: { name, avatar }, text }`。
- `await hb.submit(input)`：替看的人提交一次，同一个红包第一次会先问一次（和 `hb.identity()` 一起问）。判定了是 `{ judged: true, claimed, amount, unit, reply, added, pending, settled }`，这时 `hb.me()` 和 `hb.myView()` 已经是这次判定之后的，接着读就行；没判定是 `{ judged: false, reason, seconds, message }`，给玩的人看的话由网页自己写。
- `await hb.join()`：替看的人参加，不用输入，判定器写了 `onUserJoin` 的红包（`hongbao.joins` 是 `true`）用它：没参加过（`hb.me()` 的 `joined` 是 `false`）先调它，再 `hb.submit()`。返回和 `hb.submit()` 一样，多两种原因：`refused` 是判定器不让参加，先显示 `message`；`already_joined` 是已经参加过了。
- `await hb.fill(text)`：把内容填进指令框（换掉里面原来打的字），不提交，按提交的是看的人自己；所有红包都能用，直接领的红包没有指令框，回 `no_input`。
- `await hb.me()`：看的人自己的情况：昵称和头像（`name`、`avatar`）、在这个浏览器里允许过这个网页没有（`allowed`，见“后端认人和读红包”的“网页这边”）、能不能参加、冷却到什么时候（`cooldownUntil`）、领到多少、待结算（`pending`）、结算了没有（`settled`）。红包结束时还没结算的人会一起结算，网页几秒内收到 `hb.on("me")`：在那以前写“正在发给你”，`settled` 是 `true` 了再写领到多少（`claim`，结算时是 0 则是 `null`）。还有 `joined`（参加过没有）和 `timers`（判定器给这个人定的时间，`[{ key, at }]`，倒数照它画）。用以前的写法写的判定器，`joined` 是提交过没有，`timers` 总是 `[]`。`await hb.myView()`：判定器写给看的人自己的数据。`await hb.mine(next)`：看的人自己的记录，一次 20 条。
- `await hb.people()`：所有参加过的人，`[{ id, name, avatar }]`，按参加的先后；`id` 同判定器里的 `player.id`，没有头像时 `avatar` 是 `null`。发红包的人自己也参加了时，那一项多一个 `sender: true`；没参加就不在里面，昵称和头像看 `hongbao.sender`，一直都有（模拟器里是“红包作者”）。没登录也有，不是代码判定红包时是 `[]`。选人（投票、送礼、指定对手）、画座位用它，不用让代码把名单写进公开数据；第几个人就是第几位，顺序不会变。有人提交时 `hb.on("hongbao")` 会收到新的 `judged`，那时再调一次，红包页只补新来的人。
- `hb.now()`：按服务器校准过的当前时间（毫秒），倒计时用它。`await hb.login()`：在看的人点了按钮时请红包页弹出登录卡片。
- `await hb.identity({ nonce })`：红包站签名的身份令牌，交给网页自己的后端验证，见“后端认人和读红包”。
- `await hb.share({ text })`：在看的人点了按钮时请红包页弹出它的分享窗口，所有带附带网页的红包都能用；分不分享、分享到哪由看的人自己定。`text`（可选，一行字，最多 60 个字）放在分享内容的第一行。链接后面的 `?p=` 是代码给这个人写的 `param`，没写就不带，网页定不了它（见“链接参数”）。弹出了是 `{ shared: true }`，没弹出是 `{ shared: false, reason }`，`reason` 是 `away`（没在看这个红包页）或 `busy`（红包页上开着别的窗口）。写错了报 `TypeError`，不在点击里调用报错（`error.code` 是 `no_gesture`）。
- `await hb.form()`、`await hb.setParams({ … })`、`hb.on("form", fn)`：发红包的人用你的网页填参数时用，见“用网页填参数”。在红包页旁边 `hb.form()` 是 `null`。
- `await hb.reserve(count)`：在看的人点了按钮时，请对方给这个红包预留微通知，一共留到 `count` 条（1–120，已经预留的算在内，只会变多）；要比参加时多留几条时用；提醒不用先调它，`hb.remind()` 不够时自己会请对方补。已经够了马上回；不够就弹窗，对方点一次才预留，可用的不够时弹窗带对方去小程序增加，加够了自己留好，网页一直等着就行。留好了是 `{ reserved: true, notices }`，没留是 `{ reserved: false, reason, message }`：`notices` 是对方关掉了（一条都没多留），`not_joined` 是还没参加过（第一次提交时红包站自己会问），`unavailable` 是之后不会再通知这个人了，`busy` 是这次没有弹窗（正开着别的弹窗，或者刚关掉一个），请对方再点一次，还有 `login`、`away`、`error`。不在点击里调用报错（`error.code` 是 `no_gesture`）。`hb.me()` 的 `notices` 是现在预留了几条；`null` 是之后不会再通知这个人，这时别放预留的按钮。
- `await hb.reminders()`：判定器给看的人写的提醒，还没到时间的，`[{ key, at, title, message, on }]`，没有是 `[]`；`on` 是打开了没有。`hb.on("me")` 收到变化以后再调一次。`await hb.remind(key, on)`：在看的人点了按钮时打开（默认）或关掉一条，返回 `{ saved: true, on }` 或 `{ saved: false, reason, missing, message }`：`notices` 是预留的微通知不够、对方又关掉了弹窗（`missing` 是还差几条），`gone` 是这条提醒已经没有了，别的同 `hb.reserve()`。“全部打开”这种几条一起的，把 `key` 写成数组（最多 120 条）：不够时只弹一次。对方可以加够了都打开，也可以先打开最近的几条：这时也是 `{ saved: true, on: true }`，多一个 `missing`，是剩下的还差几条微通知。已经没有了的和 30 天以后的跳过，所以打开以后都再调一次 `hb.reminders()` 看哪几条开着。社区每点一次同意只给 1 条微通知，开 50 条提醒就要点 50 次：让人自己挑，别替人全选上。见“提醒：`reminders`”。
- 做不到：读红包站的 Cookie 和登录信息、看别人的输入、转账、发红包、改红包、绕过冷却和人机验证。
- 例子：`examples/number-bomb`（数字炸弹）、`examples/scratch-card`（刮刮乐）和 `examples/hot-potato`（烫手山芋，先参加、画每个人的倒数、开关提醒），判定器和网页都有。

### 从你的网站去发红包

网站有自己的设置页（比如选难度、定口令）时，把人送到发红包页，内容先填好：

```js
const query = new URLSearchParams({
  mode: "random", // 拼手气；fixed 固定均分，custom 自定义金额，timed_draw 限时开奖
  participation: "password", // 口令；direct 无需口令
  page: "https://你的网站/r/abc", // 附带网页，打开红包页时自动打开
  title: "标题",
});
const rest = new URLSearchParams({
  password: "口令",
  beforeInfo: "红包说明",
  afterClaimInfo: "领取后附言",
  afterEndInfo: "结束说明",
});
location.href = `https://hb.lafi.sh/new?${query}#${rest}`;
```

- 口令和说明一定写在 `#` 后面：浏览器不会把这一段发给服务器。红包站读完就把它从地址里去掉，没登录的人登录回来，填好的内容还在。
- `mode` 一定要写，别的可以不写。不合规则的当没写：标题最多 100 个字；说明最多 10,000 个字，写法同判定器的 `note`；口令 6–32 个汉字、字母或数字。
- 填好的内容，发红包的人都能改，所以后端要核对的东西别只靠链接带。金额、份数、截止时间和领取范围不能带，由发红包的人自己填。
- 代码判定红包用 `https://hb.lafi.sh/new?judge=<判定器编号>`，标题、说明和参数的默认值写在判定器里，上面这些不起作用。判定器要先加入判定器广场，别人打开这个链接才选得上；没加入的只有你自己能用。

## 后端认人和读红包

先分清要不要后端：

1. **不需要后端**：每个人自己的数据（进度、手牌、剩几次）放判定器里这个人的 `state`（只有代码看得到）和 `view`（只给本人看，网页用 `hb.myView()` 读）。红包站已经按登录的人分开，什么都不用做。
2. **后端要认人**（存档、排行榜、防冒充）：网页用 `hb.identity()` 拿令牌，后端验证后才信。`hb.ready()` 里的昵称和参数只能用来显示，谁都能伪造。
3. **后端要用玩法参数、红包状态**（题目、次数上限、红包结束了没有）：读红包信息接口，不信网页交来的。
4. **后端算出的结果要发钱**：后端不直接发钱，见“后端的结果怎么交给判定器”。

### 编号

| 编号 | 是什么 |
| --- | --- |
| `sub` | 看网页的人的 LINUX DO 数字 ID，和判定器的 `player.id` 是同一个数 |
| `sender` | 发红包的人的 LINUX DO 数字 ID |
| `hongbao` | 红包编号，同 `hb.ready()` 的 `hongbao.id` 和请求头 `X-Hb-Hongbao` |
| `judge` | 判定器编号（判定器页地址里的那串），`judgeVersion` 是第几版 |

后端只用令牌和红包信息接口。红包站别的接口（`/api/activities/…` 这些）是给本站的页面用的，结构会改，里面的 `author.id` 是站内编号，不是 LINUX DO ID。

### 两种令牌

都是红包站签的 JWT（ES256），公钥同一套：`https://hb.lafi.sh/api/page-identity/keys`（JWKS），靠 `iss` 分开。

| | 网页的令牌 | 判定器的令牌 |
| --- | --- | --- |
| 怎么来 | 网页调 `await hb.identity({ nonce })`，用 `Authorization: Bearer` 发给后端 | 红包站转发判定器的请求时加上请求头 `X-Hb-Token`（发给 `{ param }` 和 `{ url, token: true }` 的地址） |
| 有效 | 10 分钟，过期了再调一次，不会再问 | 1 分钟，管一个请求 |
| `iss` | `https://hb.lafi.sh` | `https://hb.lafi.sh/judge` |
| `aud` | 网页的来源 | 被请求的地址的来源 |
| 人 | `sub`、`username`、`name`、`level`、`avatar`（头像地址，没有时 `null`） | 没有：请求里的人是判定器代码写进请求体的 |
| 红包 | `hongbao`、`sender`、`judge`、`judgeVersion` | 同左 |
| 别的 | `iat`、`exp`、`jti`，你带的 `nonce` | `iat`、`exp`、`jti` |

- 不是代码判定的红包（比如带网页的口令红包）没有 `judge` 和 `judgeVersion`。
- 要先参加的红包（判定器写了 `onUserJoin`），网页的令牌里还有 `joined`：看的人参加了没有，`true` 或 `false`。后端只让参加过的人玩：没参加的人赢了，判定器也发不到。`hb.join()` 以后再拿的令牌就是 `true`。
- `hb.identity()` 拿到是 `{ identified: true, token, expiresAt, user: { id, username, name, level, avatar } }`；没拿到是 `{ identified: false, reason, message }`，`reason` 有 `login`（没登录）、`denied`（对方不允许）、`away`、`busy`、`unavailable`、`error`。`user` 只用来先显示。

### 后端验令牌

- 用公钥验签，按 `kid` 找钥匙（JWT 库读远程公钥时会缓存）。
- 写明 `issuer`（网页的令牌就冒充不了判定器）、`audience`（网页的令牌是你网页的来源，判定器的令牌是你后端的来源），没过期（留 30 秒误差）。
- 再核对是不是你的红包：作者大家共用的后端核对 `judge` 是自己的判定器（只认某几版就再看 `judgeVersion`）；发红包的人自己部署的服务核对 `sender` 是它的主人。
- 网页的令牌防重放：后端先发一个一次性的 `nonce`（8–128 个字母、数字或 `-_.~`），网页带着它要令牌，后端核对后作废。
- 用 `sub` 认人，不用用户名（用户名会改）；数据按“红包编号 + 用户 ID”存。

```js
// Cloudflare Workers 或 Node 18+，npm install jose
import { createRemoteJWKSet, jwtVerify } from "jose";

const SITE = "https://hb.lafi.sh"; // 本地开发时是 http://127.0.0.1:8730
const PAGE = "https://game.example.com"; // 你网页的来源
const JUDGE_ID = "…"; // 你的判定器编号；本地开发时是 test
const keys = createRemoteJWKSet(new URL(`${SITE}/api/page-identity/keys`));

/**
 * kind 是 "page"（网页的令牌，从 Authorization 读）或 "judge"
 * （判定器的令牌，从 X-Hb-Token 读）。验不过、不是你的判定器就是 null。
 */
export async function claimsOf(request, kind) {
  const token =
    kind === "page"
      ? request.headers.get("Authorization")?.replace(/^Bearer /, "")
      : request.headers.get("X-Hb-Token");
  try {
    const { payload } = await jwtVerify(token ?? "", keys, {
      issuer: kind === "page" ? SITE : `${SITE}/judge`,
      audience: kind === "page" ? PAGE : new URL(request.url).origin,
      algorithms: ["ES256"],
      clockTolerance: 30,
    });
    return payload.judge === JUDGE_ID ? payload : null;
  } catch {
    return null;
  }
}
```

### 红包信息

`GET https://hb.lafi.sh/api/hongbao/<红包编号>`：后端要玩法参数、红包状态时读它。谁都能读（不用登录，跨域放开）；结构固定，以后只加字段，不改、不删。

```json
{
  "id": "…",
  "status": "active",
  "paused": false,
  "sender": "12345",
  "judge": { "id": "…", "version": 4 },
  "fingerprint": "…",
  "params": { "challenge": "拍一只猫", "tries": 3 },
  "unit": "LDC",
  "step": "0.01",
  "points": null,
  "pool": "100.00",
  "raised": "0.00",
  "raises": null,
  "unclaimed": "87.50",
  "units": { "pool": 10000, "raised": 0, "unclaimed": 8750 },
  "openedAt": "2026-11-02T02:30:00.123Z",
  "deadlineAt": "2026-11-03T02:30:00.123Z",
  "page": "https://game.example.com/",
  "pageAt": "2026-11-02T02:28:41.507Z",
  "scope": { "levels": [2, 3, 4], "users": [{ "username": "someone" }] }
}
```

- `status`：`active` 或 `ended`（到截止、奖池占满、提前结束、站长停用都是 `ended`）。草稿只有 `id`、`status`（`draft`）、`sender`、`page`、`pageAt`（后三样 2026-12-24 起有）：参数还会改，不给。没有这个红包是 404。
- `paused`：判定器出错，领取暂停了（见“出错”），这时判定器不执行。红包作者的 LDC 商户余额不足时领取也会暂停，这里仍是 `false`：开局前网页先看 `hb.me()`，`why` 是 `paused` 就不要开局。
- `judge`：判定器和第几版，没有判定器时是 `null`；`fingerprint`：代码指纹（同红包页上的），不是代码判定时是 `null`。
- `params`：现在公开的参数，同 `hongbao.params`：结束后公开的结束以后才有（代码用 `reveal` 先公开的有那几行），密钥永远没有。
- `unit`（`LDC`，🐟额红包是 `🐟`，三方积分红包是积分的单位）、`step`（最小单位，LDC 和🐟是 `"0.01"`）、`points`（三方积分的名称、单位和发行方的域名，别的红包是 `null`）、`pool`（总奖池，含加注的）、`raised`（其中加注来的；2026-12-20 起有，红包没公开数量时是 `null`）、`unclaimed`（奖池还剩，第五版以前的红包是 `null`），金额按最小单位的小数位写（`"100.00"`，整数积分是 `"100"`）；`units` 是这几个数有多少个最小单位，判定器和凭证用的就是它。后端要按奖池做预算时读这里，不信网页交来的。
- `raises`：最近 20 笔加注，早的在前：`{ "n": 1, "username": "someone", "amount": "5.00", "units": 500, "at": "…" }`，`n` 是第几笔，从 1 起，不会重复。红包没公开数量时 `amount`、`units` 是 `null`。`null` 是这个红包不能加注（不是🐟额红包，或者判定器没声明 `meta.raise`），开放后不会变；能加注、还没人加过是 `[]`。它给后端用来说“谁加注了多少”，加了多少以 `units.pool` 为准。
- `openedAt`、`deadlineAt`：开放和截止时间，ISO 8601，精确到毫秒（没有截止时间是 `null`）。`openedAt` 解析成毫秒，就是判定器拿到的 `hongbao.openedAt`：后端签名、交给判定器核对的东西带上它，就绑在了这个红包上，拿到别的红包用不了。
- `page`：红包带的附带网页的地址（2026-12-24 起有），没有或被停用时是 `null`。每个红包一个地址的网页（比如 `/r/<编号>`），后端用它核对是哪一个：打开网页的人报来的地址能改，不能信。别人的红包也能填同一个地址，只凭地址认不出是谁的红包：不能凭它把只该让发红包的人看到的东西（比如口令）给出去。红包没开放时，拿到链接的人就看得到地址，能抄进自己的红包抢先开放。一个地址只给一个红包用的话，几个红包都带着它时，`pageAt` 最早的是原来那个。
- `pageAt`：填上这个网页地址的时间（2026-12-24 起有），没有网页或以前存的是 `null`。
- `scope`：领取范围（2026-11-07 起有），没有范围（谁都能领）是 `null`：`levels` 是能领的信任等级，`users` 是指定的人（现在的用户名）；两样有一样对得上就能领。范围以外的人提交了也不判、领不到；后端要在认人时就拦下这些人：令牌里的 `level` 在 `levels` 里，或者 `username`（不分大小写）在 `users` 里才行，不然积分、名额、奖池预算都被白白占掉。网页那边先看 `hb.me()`：`open` 是 `false`、`why` 是 `not_in_scope` 时直接说清楚，不让开始玩。发红包的人还可以设黑名单，它不公开，不在红包信息里。名单里的人拿不到新的 `hb.identity()` 令牌（在这个红包里参加过的除外），提交也不判。玩到一半才被加进名单的人，手里的令牌到期以前还能用，已经连上的服务也不会知道：每开一局让网页重新要一次令牌。
- 参数和 `page` 开放后到结束前就不变了，按红包编号缓存（只有 `reveal` 的那张表会多出几行，几十秒读一次）；`status`、`paused` 和能加注的红包的 `pool` 几十秒读一次就够。读不到时先用上次的；从没读到过就拒绝这一次，回一句“稍后再试”。
- `status` 不是 `active` 或者 `paused` 时，别再做花钱的事（比如调 AI）：判定器这时不判，做了也白做。已经存下的结果照样能查。

```js
const infos = new Map(); // 红包编号 → { info, at }

/** 红包信息：30 秒内用上次读到的；读不到时也用上次的，从没读到过是 null。 */
export async function hongbaoOf(id) {
  const kept = infos.get(id);
  if (kept && Date.now() - kept.at < 30_000) return kept.info;
  try {
    const response = await fetch(`${SITE}/api/hongbao/${encodeURIComponent(id)}`);
    if (!response.ok) return kept?.info ?? null;
    const info = await response.json();
    infos.set(id, { info, at: Date.now() });
    return info;
  } catch {
    return kept?.info ?? null;
  }
}
```

### 网页这边

- 令牌放在内存里，用 `Authorization: Bearer` 请求头发给后端；不放进本地存储、网址和日志。这样也不依赖第三方 Cookie，各浏览器都能用。
- 后端的跨域只放行自己网页的来源。
- 在玩家点“开始”这类按钮时再要，不要一打开网页就要（第一次会弹许可）。要一回来就接着玩、一打开就认出是谁的，先看 `(await hb.me()).allowed`：`true` 直接要，不会弹许可；`false` 等对方点按钮。许可记在浏览器里，换了手机或浏览器会重新问，所以别拿“参加过”（`pending` 不是 `null`）当成允许过。
- 对方不允许：降级成只读或游客模式，给一个按钮让对方改主意；没登录就在点击里调 `hb.login()`。

### 本地开发

`npm run page` 的模拟器和 `npm run simulate -- --live` 也签这两种令牌、也答红包信息，地址是 `http://127.0.0.1:8730`（被占用时开头写出换成了哪个）：

- 两种令牌的 `iss` 是它和它加 `/judge`，公钥在它的 `/api/page-identity/keys`，红包信息在它的 `/api/hongbao/test`；
- `hongbao` 是 `test`，`sender` 是 `10000`，`judge` 是 `test`、`judgeVersion` 是 0；参数取 `simulate.json` 的。

后端开发时把 `SITE` 设成它、`JUDGE_ID` 设成 `test`（发红包的人的服务把 `OWNER_ID` 设成 `10000`），上线后只认 `https://hb.lafi.sh` 和自己的判定器。

判定器联网问自己的后端（`{ url, token: true }`）时，本机试加 `--local http://127.0.0.1:8796`（`npm run page` 和 `npm run simulate` 都行，写你的服务在本机的地址）：这些请求改发到本机的服务，路径不变，`X-Hb-Token` 的 `aud` 是本机的地址；`meta.page` 写的网页也从本机的服务打开（经模拟器转一道）。`judge.js` 里线上的地址不用改，别的联网地址照 `--live` 真的发出去。

模拟器里红包的时间是 `simulate.json` 的 `now`（不写是 2026-10-24 12:00 北京时间），打开以后跟着往后走；红包信息里的 `openedAt`、`deadlineAt` 也按它算。服务拿自己电脑的时间比截止时间，会以为红包早就截止了：本机联调时在 `simulate.json` 里把 `now` 写成现在，或者让服务在本地开发时按红包信息的时间加一个偏移。

## 自有后端

网页有自己的服务器时（存档、排行榜、算复杂的结果），记住两条：钱和输赢以判定器为准；后端出问题不能拖垮红包。

### 和判定器的分工

- 后端算出的结果要发钱，有三种办法，见“后端的结果怎么交给判定器”。提交少的玩法，后端给一个“核对接口”：网页提交一个编号（比如通关码），判定器用 `fetch` 问后端这个编号算不算，再决定加多少。中大型游戏别在提交时联网，用服务签的凭证，见“中大型游戏”。
- **联网失败要接住**：后端挂了、超时，`fetch()` 会抛错；没接住就算出错，提交连续 5 次、定时 1 次，红包就暂停领取。提交时回一句“服务器忙，稍后再试”，不加钱；定时的返回新的 `timer`；`onHongbaoEnd` 返回 `retryAfter`。
- **核对接口要幂等**：同一个凭证问几次答案都一样，“标记已领”不能在第一次被问时就不可逆地扣掉（写库失败时会重新执行、再问一次）。
- **后端也要照顾旧版判定器**：开放过的红包一直跑开放时的那一版判定器，它照样来问你的后端。改了后端的返回（比如把单局的奖励改成累计），或者另做一个判定器共用这个后端，旧代码就可能看不懂新返回，领的人一直领不到。`X-Hb-Token` 里有 `judge` 和 `judgeVersion`，按它分出是哪个判定器的哪一版，旧版照旧回答。判定器在广场里时，你用新版本开放红包之前，别人新发的红包用的也还是旧版；等大家换过去、用旧版的红包都结束了，再去掉旧版的回答。
- 判定器发来的请求认 `X-Hb-Token`：`network` 里把后端写成 `{ url, token: true }`，后端验它、核对 `judge` 是你的判定器（见“后端认人和读红包”），不用密钥，也不用玩家的身份令牌。
- 后端的返回在红包结束后会公开给本人（能看到自己那几次提交时拿到的返回），别放别人的数据。
- 要快要小：单个请求最多等 10 秒，整次执行最多 15 秒，返回最大 256 KB（以前的写法是 64 KB），只许 GET 和 POST，不跟随跳转。
- 会推送的后端：先存下事件再推送，问到结果再划掉；重启以后用同一个编号接着发。见“后端推送”。

### 扛住开场

- 开放时所有人几乎同时来（`pageAutoOpen` 让网页一起加载）：网页的静态文件放静态托管，后端只处理必要的请求。
- 按用户（令牌的 `sub`）限流，防一个人狂刷。
- 后端挂了网页要能降级：显示“服务器暂时连不上”，公开数据照样从红包站来（`hb.view()`）。
- 红包信息按“后端认人和读红包”里的写法缓存着读，别每个请求都去问红包站；能等判定器来问就别主动轮询。

### 放在哪

- 放在亚太：玩家大多在国内；联网时判定器在亚太调你的后端，每次判定都要等它。
- https、默认端口；后端的跨域只放行自己网页的来源。

### 数据和测试

- 按“红包编号 + LINUX DO 数字 ID”存；对不上时以判定记录为准（红包作者能下载完整记录）；至少保留到核对完。
- `tests.json` 给后端的每种返回都写一条：通过、不通过、500、超时、连不上，确认失败时不算出错、不加钱。写了 `onHongbaoEnd` 去问后端的，超时和 500 各要有一条，不然不能部署。
- `npm run simulate -- --live` 或 `npm run page -- --live` 真连一次自己的后端；开场前自己压一下。

## 发红包的人自己部署的服务

大家共用一个判定器，每个发红包的人把你给的服务模板部署到自己的 Cloudflare 账号，用自己的 Workers AI、存储和数据，费用也归自己。你写判定器和服务模板；发红包的人照部署说明部署，把得到的地址填进红包。“自有后端”的几条照样都要做。

### 分工

| 部分 | 在哪运行 | 做什么 |
| --- | --- | --- |
| 判定器 | 红包站，大家共用 | 读玩法参数，向服务核对结果，决定发多少 |
| 服务（附带网页也放在里面） | 发红包的人的账号 | 放网页；认出玩家，读红包信息，限次数，调 AI，存结果 |

一次提交这样走：

1. 网页（在发红包的人的服务上）用 `hb.identity()` 要令牌，带着它把照片传给同一个网站的 `/api/`。
2. 服务认人，读红包信息（挑战、每人几次），调 AI，存下结果，回一个结果编号。
3. 网页 `hb.submit(结果编号)`，判定器问服务这个编号（红包站转发时附上 `X-Hb-Token`），决定发多少。

调 AI 这种慢的事在上传时由服务做，判定器只查一下结果，很快。

- 网页和服务放在一起：网页是对方部署的那一份，进行中的红包不会因为你改了模板而变；网页和接口是同一个网站，不用配跨域，两种令牌的 `aud` 都是这个网站的来源。你改了模板，对方要重新部署才用得上。
- 也可以大家共用一个网页：`meta.page` 写固定地址，网页从 `hongbao.params.server` 读服务地址，服务的跨域只放行这个网页的来源，网页令牌的 `aud` 是这个网页的来源。
- 部署说明写进地址参数的 `guide`，从 Cloudflare 的“Deploy to Cloudflare”按钮开始。要设的只有 `OWNER_ID`（发红包的人自己的 LINUX DO 数字 ID，表单上地址参数下面写着），不用设、也不用在红包里再填什么密钥。
- 地址开放后不能改：建议用固定的地址（比如自己的域名），服务更新时地址不变。

### 判定器这边

<!-- 例子：发红包的人部署的服务 -->
```js
export const params = [
  { key: "server", label: "服务地址", type: "url", hint: "按部署说明部署一份，把地址填在这里", guide: "https://github.com/you/photo-judge#readme" },
  { key: "challenge", label: "挑战", type: "text", default: "拍一只猫" },
  { key: "tries", label: "每人能传几次", type: "integer", min: 1, max: 10, default: 3 },
  { key: "pass", label: "多少分算过", type: "integer", min: 1, max: 100, default: 60 },
];
export const network = [{ param: "server" }];
export const meta = { name: "拍照挑战", page: { param: "server" } };
export const hongbao = { pageAutoOpen: true, note: "[打开网页开始拍照](#附带网页)" };

/** @type {import("./judge").OnUserSubmit} */
export async function onUserSubmit({ input, player, params }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const used = player.state?.used ?? [];
  if (used.includes(input)) return me({ message: "这个结果已经交过了" });
  const address = new URL(`api/results/${encodeURIComponent(input)}`, params.server);
  address.searchParams.set("user", String(player.id));
  let result;
  try {
    // 红包站转发时加上 X-Hb-Token，服务靠它认出这个红包
    const response = await fetch(address);
    result = await response.json();
  } catch {
    return me({ message: "服务连不上，稍后再试" });
  }
  if (!result.found) return me({ message: "没找到这次的结果" });
  const state = { used: [...used, input] };
  return result.score >= params.pass
    ? me({ add: 100, settle: true, state, message: `${result.score} 分，过了` })
    : me({ state, message: `${result.score} 分，再试一次` });
}
```

- 判定器不信网页交来的分数，只信服务核对的结果：服务存下的结果带红包编号和玩家（令牌的 `sub`），核对时两样都要对上；判定器在这个人的 `state` 里记下用过的结果编号，同一个结果不能领两次。
- 判定器发给服务的请求带 `X-Hb-Token`：服务验它、核对 `sender`，就知道请求来自主人的哪个红包。

### 服务这边

一个 Cloudflare Worker：根路径放附带网页（静态文件），`/api/` 下是接口。

```js
// npm install jose；wrangler.jsonc 里绑 AI、一个 KV（RESULTS）和静态文件（ASSETS），
// 设 OWNER_ID（发红包的人的 LINUX DO 数字 ID）
import { createRemoteJWKSet, jwtVerify } from "jose";

const SITE = "https://hb.lafi.sh"; // 本地对着模拟器开发时是 http://127.0.0.1:8730
const keys = createRemoteJWKSet(new URL(`${SITE}/api/page-identity/keys`));
const DAY = 86400;

/**
 * 红包站签的令牌：kind 是 "page"（网页的，从 Authorization 读）或 "judge"
 * （判定器的，从 X-Hb-Token 读），只认主人的红包；不对就是 null。
 */
async function claimsOf(request, kind, env) {
  const token =
    kind === "page"
      ? request.headers.get("Authorization")?.replace(/^Bearer /, "")
      : request.headers.get("X-Hb-Token");
  try {
    const { payload } = await jwtVerify(token ?? "", keys, {
      issuer: kind === "page" ? SITE : `${SITE}/judge`,
      audience: new URL(request.url).origin,
      algorithms: ["ES256"],
      clockTolerance: 30,
    });
    return payload.sender === env.OWNER_ID ? payload : null;
  } catch {
    return null;
  }
}

const infos = new Map();

/** 红包信息：30 秒内、读不到时用上次的，从没读到过是 null。 */
async function hongbaoOf(id) {
  const kept = infos.get(id);
  if (kept && Date.now() - kept.at < 30_000) return kept.info;
  try {
    const response = await fetch(`${SITE}/api/hongbao/${encodeURIComponent(id)}`);
    if (!response.ok) return kept?.info ?? null;
    const info = await response.json();
    infos.set(id, { info, at: Date.now() });
    return info;
  } catch {
    return kept?.info ?? null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/upload" && request.method === "POST")
      return upload(request, env);
    if (url.pathname.startsWith("/api/results/")) return result(request, env, url);
    return env.ASSETS.fetch(request);
  },
};

// 网页传照片：认人、认红包的主人，读红包信息，限次数，再调 AI。
async function upload(request, env) {
  const claims = await claimsOf(request, "page", env);
  if (!claims)
    return Response.json({ error: "身份过期了，或者这个服务不给这个红包用" }, { status: 401 });
  const info = await hongbaoOf(claims.hongbao);
  if (!info) return Response.json({ error: "红包站暂时连不上，稍后再试" }, { status: 503 });
  if (info.status !== "active" || info.paused)
    return Response.json({ error: "这个红包现在不能玩" }, { status: 409 });
  const { challenge, tries } = info.params;
  // 按人计次数。KV 不保证马上一致，同一个人同时传几张可能多算一两次；要严格就用 Durable Object。
  const counter = `tries:${claims.hongbao}:${claims.sub}`;
  const used = Number((await env.RESULTS.get(counter)) ?? 0);
  if (used >= tries) return Response.json({ error: `每人只能传 ${tries} 次` }, { status: 429 });
  await env.RESULTS.put(counter, String(used + 1), { expirationTtl: 7 * DAY });
  const photo = (await request.formData()).get("photo");
  const score = await rate(env, photo, challenge);
  const id = crypto.randomUUID();
  await env.RESULTS.put(id, JSON.stringify({ hongbao: claims.hongbao, user: claims.sub, score }), {
    expirationTtl: 7 * DAY,
  });
  return Response.json({ id, score });
}

// 判定器来核对：只认红包站签的 X-Hb-Token，结果要是这个红包、这个人的。
async function result(request, env, url) {
  const judge = await claimsOf(request, "judge", env);
  if (!judge) return new Response(null, { status: 401 });
  const saved = JSON.parse((await env.RESULTS.get(url.pathname.slice("/api/results/".length))) ?? "null");
  if (!saved || saved.hongbao !== judge.hongbao || saved.user !== url.searchParams.get("user"))
    return Response.json({ found: false });
  return Response.json({ found: true, score: saved.score });
}

// 调 env.AI 给照片打分，返回 0–100：模型和提示词按你的玩法写。
async function rate(env, photo, challenge) {
  // …
}
```

- 网页从 `hongbao.params.challenge` 读挑战显示出来；上传时只传照片，挑战和次数由服务从红包信息读，玩家改不了。
- 存照片要不要、存多久，由服务自己定（比如一个开关写在服务的设置里，开着就放进自己的 R2）。
- 本地开发：服务用 `npx wrangler dev` 跑起来，`simulate.json` 的参数里写 `"server": "http://localhost:8787/"`（只有开发包认这种本地地址，网站上要填 https 地址），`SITE` 设成 `http://127.0.0.1:8730`、`OWNER_ID` 设成 `10000`；`npm run page` 打开的就是这个服务上的网页（经模拟器转一道，换上模拟器的 SDK），令牌、公钥和红包信息都从模拟器来（见“后端认人和读红包”的本地开发）。`--live` 时判定器真的去问它，请求上带模拟器签的 `X-Hb-Token`。

## 热闹的玩法

几十上百人同时玩时：

- **提交时别联网**：联网的要一个一个执行，每次最多等 15 秒，同一个红包同时最多 3 个提交，再多的要稍后再试；不联网的一批能判 10 个。只在定时、结束时联网的，给地址写上 `only`。
- **公开的 `view` 只在内容真的变了时写**：写一次就推给所有在看的人、网页重画一次。
- **`announce` 只写值得看的事**（踩雷、大奖、结束），不要每次都写。
- **等自己的结果时，别人的变化照常显示**：从提交到结果回来、再到放完自己的动画，只压住自己点的那一处，别的照常按推送更新；换一整块（换卡、换一轮）才等自己的动画放完。整块画面停住的话，人多时这几秒攒下的变化会一下子跳出来，看起来就像卡住了。红包站这边一次判定从收到到写完一般不到半秒，推送最快每 0.3 秒一次；玩的人觉得慢，多半是网页自己在等。
- `state` 只存要用的，别把每次的输入都存进去。
- 抽奖类防反复刷：`tools.random` 每次提交都不一样，玩家可以一直提交直到抽到好的。要么限次数，要么用 `tools.userRandom`（同一个人固定一个结果）。
- 提交很频繁、一次要算很多、要实时互动的，判定器扛不住，看“中大型游戏”。
- 几十上百人、隔几小时来一次的，看下一节。

## 回合制、能跨天的玩法

几十到几百人一起玩，每回合每人交一次，到时间一起揭晓，隔十分钟、半天或者一天再来下一回合：投票、竞猜、淘汰赛都是这一类。判定器自己就能做完，不用服务器；钱每回合都记上，结束后全程能核对。

先看 `examples/timed-guess`（限时竞猜）：每轮押大小，到时间掷骰子，押中的平分这一轮的奖金，用的就是这一节的写法。更完整的一局看 `examples/minority`（少数决）：每回合二选一，选到人少的一边才安全；选到人多的一边、或者没来，掉一条命，命掉光就出局；活到最后的人平分大奖。它是用以前的写法写的，代码里的 `setup()`、`judge()`、`wake()` 就是这里的 `onHongbaoOpen`、`onUserSubmit`、`onHongbaoTimer`，怎么想的一样。每样能力的写法和限制在“写判定器”，这里只说怎么拼。

### 一局怎么走

| 什么时候 | 执行什么 | 做什么 |
| --- | --- | --- |
| 发红包的人填参数 | `check()`、`explain()` | 一张表，一回合一行：揭晓时间、题目、背景故事、两个选项。`check()` 查时间排得对不对，`explain()` 说清要预留几条微通知、最终奖大约多少 |
| 开放 | `onHongbaoOpen` | 第 1 回合开始：`timer` 是第 1 行的时间，`reveal` 公开第 1 行，`notices` 是一共几回合 |
| 有人提交 | `onUserSubmit` | 选了哪边记进这个人自己的 `state`，公开数据只写选了没有；揭晓前能改 |
| 到了定好的时间 | `onHongbaoTimer` | 从 `players` 读每个人的选择，算输赢，给赢的人加钱，告诉每个人结果；公开下一行，定下一次的时间 |
| 最后一次揭晓 | `onHongbaoTimer` | 发最终奖，写 `end: true`，所有人一起结算 |
| 到截止时间还没打完 | `onHongbaoEnd` | 网站停过机、时间排不下时才会到这里：照现在的样子把最终奖分掉 |

**揭晓就是下一回合的开始。** 整个红包同时只有一个定时在等，别排成“21:00 揭晓，21:30 开始下一回合”。合成一个时间，结果和下一题写在同一条私信里，大家也只用记一个时间。

### 选了什么放在哪

| 东西 | 放在 | 为什么 |
| --- | --- | --- |
| 这回合选了哪边 | 这个人自己的 `state`，连同是第几回合 | 别人看不到，`onHongbaoTimer` 从 `players` 读得到。共用的 `state` 常常整份拿去写公开数据，放进去容易漏出去，改选一次还要整份重存 |
| 给这个人看的“你选了猫” | 这个人自己的 `view` | 只有本人看得到，换了手机也在 |
| 谁选了、谁还没选，各剩几条命，以前回合的选择 | 共用的 `state`，再写进公开的 `view.data` | 都能公开，大家看得到还差谁 |
| 题目、选项、背景故事 | 结束后公开的表格，一回合公开一行 | 抄进 `view.data` 放不下，每次提交还要整份重推一遍；用 `reveal`，晚来的人也能往回翻 |
| 昵称、头像 | 不放，网页用 `hb.people()` | 公开数据里记数字 ID 就够，网页拿 ID 去对 |

- **没揭晓的选择，哪里都别露**：公开的 `view`、`announce`、写给别人的 `message` 都不行。少数决里的“放话”（说自己选哪边，真假随意）是另一回事，是这个人自己要告诉大家的。
- 揭晓时不用把每个人上一回合的选择清掉：`state` 里记上是第几回合，比一比不是这一回合，就当没来。
- 每个人自己的 `view` 揭晓时也能一起换成结果。不换的话还是上一回合那句，网页比较里面的回合数，旧的不画。
- `players` 里也有只交过一次看不懂的输入的人（写了 `onUserJoin` 的，是只参加、没选过的人）。这些人的 `state` 是 `null`，算输赢前先分出来。

### 时间怎么定

- **揭晓的动画放在 7 秒以内**：网页开着时，红包页会等 7 秒再写结果，不抢在动画前面；动画更长，旁边的红包页就先说出来了。
- **两次揭晓至少隔 10 分钟**：几百条私信要发好几分钟，隔得太近，有的人收到时这一回合已经过了。`check()` 拦住排得太近的，`onHongbaoTimer` 定下一次时再兜一层：`Math.max(next.at, now + GAP)`。
- **晚了怎么办**：网站停过机，`now` 会比定的时间晚，那段时间大家也交不了。少数决里晚了 1 分钟以上就先不揭晓，再给大家 5 分钟，在 `view` 里写“站点停过机，推迟了”。离截止太近、给不了时间的，这回合不算，谁都不掉命，直接发最终奖。
- **最后一次揭晓到截止留 1 小时**，中间推迟过也来得及。到截止时间或更晚的定时不执行，所以再写一个 `onHongbaoEnd` 兜底。
- **一局最好在 7 天以内**：参加时预留的微通知至少还能用 7 天，再久的，有些到时已经过期，发不出去。
- 时间带上日期写：私信和回复里按北京时间（“10月25日 21:00”），网页里按看的人的时区。公布的时间先取到整分钟。

### 微通知要几条

- **还会通知几次，就要几条**：`onHongbaoOpen` 写一共几回合，揭晓以后写还剩几回合，不能再加入了写 0（不然只来看看的人也会被要求预留）。
- 一回合只发一条，按这个先后写全：
  1. **这个人怎么样了**：“你选对了，得小奖 0.50。”“你没来，掉了一条命，还剩 1 条。”最后一次先写分到多少。
  2. **几点以前要做什么**：“第 2 回合 10月25日 21:00 前选：先吃甜的还是咸的？”
  3. **这回合的结果**：“上回合‘猫’ 6 人，‘狗’ 12 人。”太长被截掉的是最后这一句，不是截止时间。
- 怎么交不用写进私信，比如“发 2A 选‘猫’”：有附带网页的，回来点一下就行；没有网页的写进 `view.summary`，回到红包页就看得到。
- 出局的人告诉对方出局了，写上 `last: true`，以后不再发，没用上的预留马上还回去。
- 条数就是门槛，回合多了，来的人就少：在 `explain()` 里告诉发红包的人要几条。回合很多的，只要最要紧的几条，别的让玩家自己挑，见下一节。
- 整条 200 个字里，前面的“@红包作者 的红包：”也算，自己写的留在 170 个字左右。少数决把题目限在 40 个字、选项限在 14 个字，就是为了这个；背景故事只放网页。

### 让玩家自己挑提醒

一天好几回合、连着打几天的玩法，不用每一回合都叫所有人。`notices` 只要 1 条（最后的结果），别的用 `reminders` 让玩家自己挑：

1. 玩家先参加：红包站照 `notices` 请对方预留。
2. 判定器在这个人那一项写 `reminders`，一回合一条，`at` 是开始前几分钟，`title` 是“第 3 回合 21:00”，`message` 是“第 3 回合 21:00 揭晓，还没选的快来选”。`onUserJoin`、`onUserSubmit` 和 `onHongbaoTimer` 都能写，时间改了就重写一遍，`key` 不变，打开过的还是打开的。
3. 网页用 `hb.reminders()` 列出来，玩家点哪条就 `hb.remind(key, on)`；“全部打开”把 `key` 写成数组。预留的不够时红包站自己请对方补，网页不用管。

照着 `examples/hot-potato` 的网页改。提醒到时间只发那句写好的话，不执行代码，也不看这个人选了没有。要看情况才发的（只叫还没选的人），用 `onHongbaoTimer` 加 `notify: true`，条数照旧要先预留。

### 奖金和零头

- 平分时向下取整，除不尽的留在奖池里，归到最终奖；最终奖再除不尽的几分，红包结束时退回。算最终奖要先减掉这一次刚发的：`hongbao.unclaimed` 是这次加钱以前的数。
- 出局的人以前得的小奖，可以那时就结算（写 `settle: true`，以后不能再玩），也可以等红包结束一起结算，规则里说清楚。
- 没有输赢的情况都要想好：一样多、只有一边有人选、没人来、剩下的人一起出局。少数决里，前几种来了的都安全，没来的照样掉命；一起出局的（那时还能加入也一样），由这回合开始时还活着的人平分最终奖，马上结束，钱总有人拿。
- `check()` 查小奖加起来比总金额少：奖池一占满，红包马上结束，后面的回合就没有了。

### 几百人的公开数据

- `view.data` 最大 16 KB。少数决把每个人写成一小段文字（`编号:每回合一个数字,这回合放的话,几条命,选了没有`），500 人 10 回合是 13.4 KB；一人写成一个带键名的对象，两百人左右就满了。
- 写一次 `view` 就推给所有在看的人，公开的东西没变就别写：改选不写，因为“选了没有”没变。
- `onHongbaoTimer` 一次最多写给 500 个人：在 `onUserJoin` 或 `onUserSubmit` 里数着人数，满了不收新人。

### 附带网页

- 倒数用 `view.data` 里的时间和 `hb.now()`。数到 0 写“正在揭晓”，等 `hb.on("view")` 收到新的再换，别自己当作已经揭晓；这时提交会收到 `try_later`，过一两秒再交。
- 题目从 `hongbao.params.rounds` 读，只有公开了的那几行；一共几回合，由判定器写在 `view.data` 里。揭晓时 `view` 和 `hongbao` 哪个先到不一定：新回合的题目还没到，就等 `hb.on("hongbao")`。
- 预留微通知的弹窗是红包站的，网页的 `hb.join()`、`hb.submit()` 一直等着就行。玩家关掉了，回答是 `notices`：没有提交，写“还没参加，想好了再点”，不要当成出错。
- 出题的人就是红包作者，昵称和头像在 `hongbao.sender`，一直都有。红包作者自己也参加时，`hb.people()` 里那一项有 `sender: true`，给头像加个记号。
- `judged: true` 只说明执行过了，也可能是“你已经出局”“现在是第 3 回合”：画面照 `hb.view()` 和 `hb.myView()` 画。
- 大家隔几小时才回来：网页重新显示出来时再读一次 `hb.view()`，每次都照整份画，别靠一条条推送拼。

### 让它热闹起来

公开数据加上 `hb.people()`，已经画得出一整群人：谁来了、谁还没选、谁说了什么、揭晓时谁掉了命。还想要“现在有谁在看”、扔表情、小人跟着跑，就给网页配一个自己的后端。一个 Cloudflare Worker 够了：

- 网页的静态文件和房间放在同一个 Worker 里：每个红包一个 Durable Object，按红包编号取，网页用 WebSocket 连上。用休眠的写法（`ctx.acceptWebSocket()`），几天里没人说话时不算运行时间。
- 房间只转发热闹的东西：谁在、站在哪、扔了哪个表情。表情用固定的几个，每人限速。
- 是谁，看 `hb.identity()` 的令牌：连上以后第一条消息交，验过了、`hongbao` 和房间的编号一样才算。怎么验见“后端认人和读红包”。没登录、没允许的只看不发。
- **没揭晓的选择绝不发给它**。网页知道看的人选了哪边，不要顺手发出去；房间不收、不存、不转发。发了，`meta.sealed` 就白写了。
- **输赢和钱只认判定器**：揭晓照 `hb.view()` 画，房间里的只是气氛。房间连不上，这一局照样能玩完。
- 写了 `meta.sealed` 的，`meta.page` 写死成这个 Worker 的地址；返回头要允许红包站嵌入，见“带网页的玩法”。本机试用 `npm run page -- --local http://127.0.0.1:8787`。

### 怎么测

- `tests.json` 里写 `open: true`，从开放玩起，到了时间写 `{ "hook": "onHongbaoTimer" }`。至少这几条：走完整局、没人来、一起出局、不能再加入、写了 `at` 的晚到、没打完就到了截止时间。
- `simulate.json` 每次提交写上 `at`，几天的局几秒就跑完；`npm run page` 里点“跳到下一次”看揭晓。
- 上线前发一个小红包，两次揭晓隔 10 分钟，和朋友真的走完一局，看私信什么时候到。

## 中大型游戏：游戏放在自己的服务上

提交很频繁、一次要算很多、别人的操作要马上看到的游戏，判定器的调用频率和队列都扛不住，统一用这一节的做法：游戏整个放在自己的服务上，判定器只在领取时验一次服务签的领取凭证，红包结束时再问一次服务。矿洞夺宝（大家一起挖一张不断长大的地图）就是这样做的，它每个时候做什么见前面“两个真的玩法”。

### 什么时候用

判定器的每次提交都要走完这一遍：

| 环节 | 限制 |
| --- | --- |
| 尝试间隔 | 同一个人两次提交至少隔这么久（全站设置，默认 2 秒），代码只能更严 |
| 排队 | 同一个红包的提交排队判，一批最多 10 个，最多排 500 个，再多的要稍后再试，同一个人同时只能有一次在排；联网的一个一个判，同时最多 3 个（含正在判的） |
| 计算 | 每次提交 CPU 50 毫秒 |
| 状态 | 共用的 `state` 64 KB，每人自己的 `state` 4 KB，公开数据 `view.data` 16 KB |
| 写入和推送 | 结果要写进数据库，从收到到写完一般要几百毫秒；推送最快每 0.3 秒一次 |

有下面任何一条，就别放进判定器：

- 一个人几秒内要操作好几次（连续点、连续挖、实时对战）。
- 一次操作要算很多东西，或者一局的状态放不进 64 KB（大地图、寻路、物理）。
- 一个人的操作要马上显示给所有人，同时玩的人还不少。

每人只提交几次的玩法（猜数字、数字炸弹、刮刮乐），和每回合交一次、到时间揭晓的（限时竞猜、少数决），留在判定器：不用服务器，全程能核对。

### 一局怎么走

1. 玩的人打开附带网页，网页放在你的服务上，地址写进 `meta.page`。点“开始”时网页先 `hb.join()` 参加，再用 `hb.identity()` 拿令牌，连你的服务。
2. 服务验令牌，核对 `judge` 是自己的判定器、`joined` 是 `true`，读红包信息（`pool`、`params`、`openedAt`、`deadlineAt`、`scope`、`status`）。不在领取范围的人挡在门口：这些人领不了，却会用掉游戏里的奖励。
3. 游戏过程全在服务上：每次操作由服务判定、记账、推送给大家，不经过红包站。服务记的只是游戏里的数，不是钱。
4. 要领取时，网页向服务要凭证。服务把这个人标成已领（之后不能再玩），签一张“这个人在这个红包里一共得了多少”的凭证。
5. 网页 `hb.submit(凭证)`。判定器验签，通过就 `add` 这么多、`settle: true`，红包站当场结算。
6. 网页关了的，由服务推送同一张凭证；红包结束时，判定器问服务还有谁没领，一起结清。见下面“有人不领”。

一个人在一个红包里只判定一次，一千个人也只有一千次判定；不联网，判定能成批处理。

### 凭证

一行字（交给判定器的输入最多 200 个字），金额是整数个最小单位（LDC 和🐟是分，三方积分红包见“三方积分红包”）：

```
v1.<开放时间毫秒>.<LINUX DO ID>.<金额>.<钥匙编号>.<签名>
```

- **签名**：ES256（P-256），对前面几段签，base64url 编码后 86 个字，整张一百多个字。
- **绑红包**：开放时间取红包信息的 `openedAt`，解析成毫秒，就是判定器拿到的 `hongbao.openedAt`。判定器拿不到红包编号，靠它绑定。
- **绑人**：LINUX DO ID 取令牌的 `sub`，就是 `player.id`。绑了红包和人，凭证给别人看到也没关系。
- **一人一次**：标成已领以后再来要，回同一张。网页可能刚要到就断了，或者提交时撞上冷却，要能再要、再交；结算以后这个人的提交不会再交给判定器，不会发两次。手里没有奖励的不签。
- **钥匙**：私钥只放在服务的 secret 里；公钥写在 `judge.js` 里，按钥匙编号查。换钥匙要发判定器新版本，进行中的红包还跑开放时的那一版，旧钥匙要留到它们结束。

生成一对钥匙（打印的整段是私钥，放进 secret；里面的 `x`、`y` 是公钥，写进 `judge.js`）：

```sh
node -e 'crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]).then(k=>crypto.subtle.exportKey("jwk",k.privateKey)).then(j=>console.log(JSON.stringify(j)))'
```

服务这边签：

```js
export async function signVoucher({ openedAt, id, amount, kid }, privateJwk) {
  const body = `v1.${openedAt}.${id}.${amount}.${kid}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(body)),
  );
  const text = btoa(String.fromCharCode(...signature))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return `${body}.${text}`;
}
```

判定器这边：网页交来的、服务替人推送的都是同一张凭证，用写在代码里的公钥验，平时不联网；结束时问一次服务，把没领的一起结清。玩法参数照样用 `params` 声明，发红包的表单靠它，服务从红包信息读：

<!-- 例子：验凭证 -->
```js
const GAME = "https://game.example.com";

/** 服务能替玩家交凭证 */
export const backend = GAME;
/** 只有结束那次联网，领取不用一个一个排队 */
export const network = [
  { url: `${GAME}/api/settle`, token: true, only: ["onHongbaoEnd"] },
];
export const meta = { name: "我的游戏", page: `${GAME}/`, pageOnly: true };
export const hongbao = {
  pageAutoOpen: true,
  note: "[打开游戏开始玩](#附带网页)\n玩完点“领取”就到账。没点的，玩完一会儿自动到账，最晚红包结束时一起到账。",
};

const PUBLIC_KEYS = {
  k1: { kty: "EC", crv: "P-256", x: "…", y: "…" },
};
const VOUCHER = /^v1\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;

const bytes = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));

/** 凭证上的金额；不认的是一句原因 */
async function readVoucher(input, hongbao, player) {
  const parts = VOUCHER.exec(input);
  if (!parts) return { problem: "请在游戏里领取：打开网页，点“领取”" };
  const [, openedAt, id, amount, kid, signature] = parts;
  if (!Object.hasOwn(PUBLIC_KEYS, kid)) return { problem: "这张凭证的钥匙已经停用，请回游戏重新领取" };
  if (Number(openedAt) !== hongbao.openedAt) return { problem: "这张凭证不是这个红包的" };
  if (Number(id) !== player.id) return { problem: "这张凭证不是你的" };
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const key = await crypto.subtle.importKey("jwk", PUBLIC_KEYS[kid], algorithm, false, ["verify"]);
  const signed = new TextEncoder().encode(input.slice(0, -signature.length - 1));
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(signature), signed);
  return valid ? { amount: Number(amount) } : { problem: "凭证核对不上，请回游戏重新领取" };
}

/** @type {import("./judge").OnUserJoin} */
export function onUserJoin({ player }) {
  return { players: [{ id: player.id, message: "开始玩了，得到的先记在游戏里" }] };
}

/** @type {import("./judge").OnUserSubmit} */
export async function onUserSubmit({ input, player, hongbao }, tools) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const { amount, problem } = await readVoucher(input, hongbao, player);
  if (problem) return me({ message: problem });
  const add = Math.min(amount, hongbao.unclaimed);
  const sum = tools.money.format(add);
  return me({
    add,
    settle: true,
    message: add < amount ? `领取 ${sum}（奖池只剩这么多）` : `领取 ${sum}`,
    announce: `领走了 ${sum}`,
  });
}

/** 玩完就关了网页的人，由服务交同一张凭证 */
export const onBackendUserEvent = onUserSubmit;

/** @type {import("./judge").OnHongbaoEnd} */
export async function onHongbaoEnd({ players, hongbao, canRetry }, tools) {
  // 服务收到就停下这个红包的游戏，回答 { done: true, scores: { 编号: 还没领的 } }
  let scores = null;
  try {
    const response = await fetch(`${GAME}/api/settle`);
    const answer = response.ok ? await response.json() : null;
    if (answer?.done === true) scores = answer.scores;
  } catch {
    // 连不上、超时
  }
  if (!scores && canRetry) return { retryAfter: 30 };
  if (!scores)
    return { players: players.map(({ id }) => ({ id, message: "一直连不上游戏，没领的没能结算" })) };
  let left = hongbao.unclaimed;
  return {
    players: players.map(({ id }) => {
      const add = Math.min(Number.isSafeInteger(scores[id]) ? Math.max(scores[id], 0) : 0, left);
      left -= add;
      return { id, add, message: add > 0 ? `没领的 ${tools.money.format(add)} 结算给你` : "没有要结算的" };
    }),
  };
}
```

### 两边的奖池不实时同步

钱要到领取时才从红包站发出，所以玩的过程中，游戏里的奖池和红包站的奖池对不上。这是这种做法本来的样子，要照下面处理：

- **预算由服务管**：从红包信息读 `units.pool`（奖池有多少个最小单位），分出去的加起来不超过它。`unit` 是 `LDC` 的红包，服务给每个人最多记 800 LDC（见“钱怎么算”），超出的部分领不到。判定器写了 `meta.raise` 的，它会变大，见下面的“加注”。奖励按剩下的预算封顶，扣掉的回到预算；预算分完游戏结束，让大家领取。
- **判定器再兜一层**：按 `hongbao.unclaimed` 封顶，上面的代码已经写了。预算管对了不会走到这里。
- **两个数分开说**：红包页的“奖池还剩”要有人领了才减少，网页里写清楚自己显示的是“游戏里还剩”。
- **预算分完不等于红包结束**：有人没领，`unclaimed` 到不了 0，红包要等到截止。服务读到 `status` 是 `ended` 就停止游戏（红包信息按 30 秒缓存时，最多晚 30 秒）。
- **发红包的人自己玩**：领的时候不付款，钱留在奖池里，最后退回。
- **别在游戏过程中把奖励同步给红包站**（比如隔一会儿提交一次）：同步靠玩家的网页，踩了雷马上关掉页面，红包站记的还是踩雷前的，到截止照发。只在领取和结束时记一次，就没有这个问题。

### 有人不领

玩完就关了页面、忘了、掉线的人，手上还有没领的。三道都做上，钱就不会白白退回去：

1. **网页开着就自动领**：机会用完、预算分完时，网页直接替这个人 `hb.submit(凭证)`。截止前留几分钟收尾（矿洞夺宝是 2 分钟）：停止游戏，网页开着的人自动领。开始玩时 `hb.identity()` 已经问过一次，领取时不会再弹出来问。
2. **关了网页的由服务推送**：玩完半分钟还没到账的，服务用 `users` 推送同一张凭证，判定器的 `onBackendUserEvent` 核对后结算。推送前先存下来，问到结果再划掉；参加过的人才推送得到，所以网页开局前先调 `hb.join()`。
3. **红包结束时再问一次**：`onHongbaoEnd` 问服务每个人还有多少没领，一起结清。服务收到就停下这个红包的游戏，再问一次回同一份。红包作者提前结束时也会来问，按那时的数回答。

- 一直连不上服务时，剩下的没法结算，退回给发红包的人：给每个人写一句原因，也在规则里写清楚。
- **手里有奖励才提示领取、才自动领**：没有的不提示，免得一堆人被记成“领取 0.00”。
- **回来还能领**：截止前凭证一直能要。打开网页时先查这个人有没有没领的，有就提示。
- **榜单分开写**：排行榜、收益把“已领”和“还没领”分开。

### 这样做要放弃什么

- **只有领取这一步能核对**：红包结束后公开的代码和种子，只能证明每张凭证验过了。游戏过程和奖励由你的服务决定，发红包的人和玩的人要信你，规则和概率要写清楚。
- **红包页上看不到游戏过程**：“红包状态”和“动态”只在判定时变，也就是有人领取时；游戏里的事在网页里显示。
- **服务归你管，费用归你**：服务挂了就玩不了，已经签出的凭证不受影响，还能领；结束时还挂着，没领的就结算不了。

### 服务怎么搭

“自有后端”的几条照样都要做（令牌、限流、放亚太、跨域、按红包编号和 ID 存数据）。实时性要求高的再加上这些：

- 每个红包一个 Durable Object（按红包编号取），规则和状态都在里面，网页只显示。
- 用 WebSocket 推变化，只推变了的那一点，带序号，漏了按序号补；攒 100 毫秒发一批，别一条一发。
- 开局读不到红包信息就不开局，回一句“稍后再试”；`status` 不是 `active` 或者 `paused` 时不能玩。

### 测试

- `tests.json` 每种情况一条：凭证对得上、服务推送的、结束时结清的、结束时连不上的、不是凭证、别人的、别的红包的、改过金额的、钥匙编号不认识、超过奖池余下的（用 `hongbao.total` 和 `claims` 造出来）；写了 `meta.points` 的再加一条三方积分红包的，写了 `meta.raise` 的再加一条中途加注的。
- 测试用的凭证拿正式私钥对测试里的开放时间（一个过去的时间）签好，写进 `tests.json`，真红包的开放时间不会是它。不要往 `PUBLIC_KEYS` 里加测试钥匙：哪把钥匙的私钥漏了，谁都能用它签出真钱。
- 本机联调：服务在本机跑起来（`wrangler dev`、`bun run` 都行），红包站地址设成模拟器（见“后端认人和读红包”的“本地开发”），再开 `npm run page`。判定器里是正式公钥，要在模拟器里走通领取，服务本地也要用正式私钥（放在 `.dev.vars`，不进仓库）。

## 做游戏的经验

矿洞夺宝、混乱揭棋、涂黄油这几个跑在自己服务上的游戏攒下来的做法。`examples/game-service` 是照这些写的最小例子（服务、网页、判定器和测试都有），新游戏照着它改。

### 第一屏

- 从上到下：标题、一句怎么玩、规则卡、“游戏里还剩”、排行榜、开始按钮。规则卡写这个红包的玩法参数，用发红包的人和玩的人都看得懂的话（每局奖励、几次机会、每人最多、难度），不写参数的英文名。开始以前没有别的设置。
- 单独打开网页（不在红包页里）只说一句“这是红包里的玩法，请到红包页里打开玩”。试玩、调参只留在本机开发时用，不做公开试玩：公开试玩的规则和红包里不一样，玩的人会弄混。
- 每种情况都有一句话，有下一步的给一个按钮：没登录（登录）、不在领取范围、还没开放、已经领过（领了多少）、玩到一半回来（还剩几次、已得多少，接着玩）、游戏里的奖励分完了、快截止了、暂停了。

### 参数

- 3 到 6 项：一个难度预设，一两个关键开关，金额两项（每局或每份多少、每人最多）。难度背后的十几个数值写在服务里跟着预设走，不让发红包的人一项项填；要给几种玩法时用 `choice` 的 `set` 当模板。
- 金额参数默认值按奖池想（默认奖池够几十局），`check` 挡住不合理的组合（每份超过奖池、每人最多少于每份），`explain` 算出发红包的人要自己算的（“每局拿 0.15 到 1.00 LDC”“奖池只够大约 8 局”），只在某个选项下才有用的参数写 `when` 藏起来。
- 服务从红包信息读参数，读到不认识的值按默认，不信网页交来的。

### 屏幕和操作

- 先做手机竖屏：手机上网页在底部抽屉里（拉起后上面只留约 32 像素）；宽屏上网页窗口最窄约 360 像素，也可能又宽又高。
- 大小用 `rem`，根字号跟着屏幕变（比如 `font-size: clamp(16px, min(2.8vh, 2.05vw), 36px)`），大屏上不会小得看不清；宽屏分两栏，1280×720 一屏放得下，手机竖屏可以滚。
- 触屏优先：操作就在手指所在的地方，确认也在同一处，别在下面点、到上面确认；常用的控件固定在拇指够得到的地方，别跟着手指出现、挡住要看的东西；按钮至少 44 像素；玩的区域写 `touch-action: none`，拖动时页面不滚、不缩放；不靠鼠标悬停。
- 不要猜设备：鼠标滚轮就是缩放，不去分鼠标还是触控板。陀螺仪这类要权限的，在玩的人点开始时请求，拿不到照样能玩。
- 闲着不画：画面不动时停掉每帧的循环，网页藏到后面时也停。地图、棋盘大的画在一张和窗口一样大的画布上，别堆很多铺满窗口的图层和大面积模糊：附带网页和红包站可能共用一个渲染进程，网页太重，红包站会跟着闪。
- `npm run page -- --shot` 看几种尺寸的截图，再用真手机点一遍。

### 公平和网络

- 服务说了算，但和时间有关的要按玩的人当时看到的算：网页报“我在第几刻完成”，服务只认它算的那一刻前后一小段里的，别按服务收到的时间算。跨境网络慢几百毫秒、偶尔一两秒很常见，按收到的时间算会冤枉人。
- WebSocket 只认自己网页的来源（`Origin`），按连接限流；同一个人同一时间只认最后连上的那个网页，原来那个写“换到别的网页了”。
- 断线、关网页算这一局超时，重新连上接着玩；服务重启也接得上，进度存数据库，不只放内存。超时、断线、核对不通过都用掉一次机会的话，规则卡里写清楚。

### 领取

- 一局结束、预算分完、快截止时，网页开着就马上替玩家领；碰上冷却、红包站忙、网页藏在后面，过一会儿再领，别让人自己点。网页关了的，由服务推送；还没领的，红包结束时一起结清，见“有人不领”。
- 截止前几分钟（矿洞夺宝、涂黄油是 2 分钟）不开新局、收尾；红包暂停时不开新局；领取范围外的人在门口挡住。
- 没奖励的不签凭证、不提示领取；回来还能领。

### 排行榜

- 按红包，前 10 名，名字用令牌里的 LINUX DO 昵称；写已得多少、玩了几局，状态分“在玩”“还没领”“已领”（网页领到以后告诉服务），自己那行标出来，按已得从多到少，一样多的先完成的在前。
- 开始页还没认人就要看得到：服务给一个公开的只读接口（红包页的动态里本来就看得到谁领了多少）；有变化时推给连着的人。

### 三方积分

- 判定器写 `meta.points: true`，三方积分红包才能选它。服务按红包信息的 `units` 记账、签凭证；网页按 `step` 定小数位、按 `unit` 写单位，不写死“LDC”；参数的默认值也是最小单位（`50` 在 LDC 红包是 0.50 LDC，在整数积分的红包是 50 个积分）。服务里给金额设上下限时，别按 LDC 的大小定死。

### 加注

- 判定器写 `meta.raise: true`，用它发的🐟额红包才能加注。写之前，服务要先认得奖池会变大：预算每次按最新的 `units.pool` 减去已经分出去的算；读到的比上次大，就把差额记一笔（回放、排行榜要用），告诉连着的人。
- 预算分完、游戏已经停了，红包还没结束时有人加注：接着开。已经领过的人不能再玩（判定器只给每人结算一次），要在网页上说清楚。
- 宣布“奖池分完了”以前，先重新读一次红包信息，免得刚好有人加注。
- 按奖池定的价格、概率在开局时定下就不变；要跟着变的，先想好对已经玩到一半的人公不公平。
- 加了多少、谁加的，在网页上提一句就够；名字用红包页动态里的昵称，没有就写“有人”。

### 分享

- 要大家拉人来玩的（帮砍、拼车、组队），判定器在玩家参加或第一次提交时写 `param`（这个人的 LINUX DO 数字 ID、车号），网页在按钮里调 `hb.share({ text })`，`text` 写一句请人来的话。
- 新来的人从这个链接打开、参加，判定器从收到的 `param` 知道是谁请来的，核对后在 `players` 里给请人的那个也写一项。网页读 `hb.ready()` 的 `param` 只做显示；只做展示的（谁请来了谁、一棵分享树）交给服务，服务用新来的人的身份令牌认人。
- 链接参数谁都能改、能转发：只当线索，不当凭证。自己请自己、请到结算过的人都要拦住。
- 头像要给别人看的（排行榜、分享树），用身份令牌里的 `avatar`，或者判定器报来的 `player.avatar`，不信网页交来的地址。

### 文案

- 系统的口吻，完整的句子，站在玩的人这边：数字已经显示的不再用字说一遍；按玩的人看到的东西起名，不用代码里的叫法。网页里的“游戏里还剩”和红包页的“奖池还剩”是两个数，分开说。

### 部署

- 测试环境和正式各跑一份服务，各自设红包站地址、网页地址和判定器编号，各用各的数据和私钥；私钥第一次启动时生成，只放在服务器上。
- 服务在 `<网页>/judge/judge.js` 和 `tests.json` 给出换好自己公钥、用自己私钥重签过测试凭证的判定器。发布时从这里取，在开发包里 `npm test`、`npm run check` 过了再贴到网站。顺序：先起服务（这时还没有判定器编号，不接红包），发布判定器，把编号写进服务的设置，重启。
- 换版本前备份服务的数据。

## `tests.json`

一个对象，测试写在它的 `tests` 里。第一行写 `"$schema": "./tests.hooks.schema.json"`，编辑器就能补全、标错。它只是数据，平台不当代码跑，不算进指纹，不公开。

一条测试是一串步骤，每一步写执行哪个函数：

<!-- 例子：测试 examples/hot-potato -->
```json
{
  "$schema": "./tests.hooks.schema.json",
  "params": { "seats": 4 },
  "tests": [
    {
      "name": "小红没扔出去：扣一半",
      "open": true,
      "steps": [
        { "hook": "onUserJoin", "who": "小明", "expect": { "player": { "pending": 1250 } } },
        { "hook": "onUserJoin", "who": "小红", "expect": { "player": { "notify": true } } },
        { "hook": "onUserTimer", "expect": { "people": { "小红": { "add": -625, "pending": 625 } } } }
      ]
    },
    {
      "name": "到截止时间：没被炸过的分剩下的",
      "players": {
        "小明": { "pending": 1250, "state": { "burnt": 0 } },
        "小红": { "pending": 625, "state": { "burnt": 1 } }
      },
      "hook": "onHongbaoEnd",
      "expect": { "people": { "小明": { "add": 8125 }, "小红": { "settled": 625 } } }
    }
  ]
}
```

声明了参数的代码，顶层写 `"params": { … }`，是每条测试默认用的一份；一条测试也能写自己的 `params`。没写的项用 `default`。每条测试的参数都要过声明的校验和 `check`，不然这条不通过。要覆盖几组不同的参数：部署时就证明“这些参数下代码是对的”。

### 第一步之前的样子

只写跟这条测试有关的，没写的用默认值：

| 字段 | 写什么 | 默认 |
| --- | --- | --- |
| `name` | 测试的名字，最多 100 个字，不能重名 | 必填 |
| `open` | 写 `true` 就从刚开放开始，先执行 `onHongbaoOpen`，它返回的写在 `expectOpen` 里比；这时不写 `state`、`timer`、`reveal`、`claims`、`players` | 不执行 |
| `now` | 第一步的时间，毫秒或带时区的 ISO 时间（`"2026-10-24T12:00:00+08:00"`，不带时区的不认） | 2026-10-24 12:00（北京时间） |
| `hongbao` | `title`、`total`、`openedAt`、`endsAt`（时间同 `now` 的写法）、`raised`（加注来的）、`points`（见“三方积分红包”） | 测试红包、10000、`now` 前 1 小时（写了 `open: true` 的就是 `now`）、`now` 后 1 天 |
| `players` | 已经参加、还没结算的人，按名字：`{ "小明": { "pending": 50, "state": {}, "view": null, "param": null, "level": 2, "attempts": 1, "timers": { "hold": "…" } } }`，都可以不写 | 没有 |
| `claims` | 已经结算、领到钱的人：数字（补上这么多条占位记录）或完整列表（每条 `{ "user": { "id", "username" }, "amount", "input", "at" }`） | 没有 |
| `state`、`timer`、`reveal` | 代码之前存的共用数据、在等的红包定时、已经公开到第几行 | `null`、没有、没公开 |
| `seed` | 种子（64 位小写十六进制） | 固定的测试种子 |

`unclaimed` 由 `claims` 和 `players` 推出来，不能直接写。

### 一步一步

只有一步的，可以不写 `steps`，直接写在测试上。

- `hook` 是执行哪个函数，不写就是 `onUserSubmit`。`who` 是名字，同一个名字是同一个人，编号按第一次出现从 10001 排（`players` 里的人先排）。
- 提交的写 `who`、`input`，可选 `level`（默认 2）、`param`、`source`。写了 `onUserJoin` 的，每个人先要有一步 `{ "hook": "onUserJoin", "who": "小明" }`，或者在 `players` 里。
- 每一步比上一步晚 1 分钟，或者写 `at`，要按先后写。大家的待结算、数据、定时、奖池像线上一样一步步往下传。
- 中间有定时到期，就要写出那一步 `{ "hook": "onUserTimer" }` 或 `{ "hook": "onHongbaoTimer" }`，时间就是到期的时间。**不写，这条测试不通过**：线上会先执行它。到期一次写一步，所以想测“玩了一天以后”的，用 `now`、`players`（能写 `timers`）、`state` 从快截止时开始，不用写几十步。
- 后端推送：`{ "hook": "onBackendUserEvent", "who": "小红", "input": "50" }`，`{ "hook": "onBackendEvent", "event": { "type": "game.finished", "data": {} } }`。
- 加注：`{ "hook": "onHongbaoRaise", "raises": [{ "who": "小李", "amount": 500 }] }`；没写 `onHongbaoRaise` 的，在某一步写 `"raise": 500`，是这一步以前有人加注了多少分。
- 结束：`{ "hook": "onHongbaoEnd" }`，`reason` 默认 `"deadline"`，没来得及执行的事件写在 `events`；返回 `retryAfter` 的后面再写一步 `onHongbaoEnd`。
- 已经结算的人、或者红包已经结束了还要提交，这一步算不通过（线上根本不会交给代码）。一步不通过，后面的步就不跑了。

### `expect`

每一步都要有 `expect`，里面写了什么才比什么，不一样的地方一起列出来。只想看能不能跑通，写 `"expect": {}`：

- `player` 是参加或提交的这个人（`onBackendUserEvent` 也算），`people` 是按名字写的别人。到了时间、加注、结束、`onBackendEvent` 这几步没有提交的人，只写 `people`，不写 `player`。里面写哪个比哪个：`add`（代码写的）、`pending`（这一步以后的待结算，结算以后是 0）、`settled`（结算的金额，可以是 0，还没结算写 `null`）、`message` 或 `messageIncludes`（含这几个字；没说话写 `""`）、`notify`、`last`、`announce`（没有写 `""`，一次超过 10 条被丢掉的也是 `""`）、`state` 或 `stateIncludes`（只比写了的键）、`view` 或 `viewIncludes`、`param`、`timers`（名字对应时间，没有在等的写 `null`）、`reminders`（能打开的提醒的 `key`，按时间先后）。
- 最外层是整个红包的：`state` 或 `stateIncludes`、`view` 或 `viewIncludes`、`timer`（真正会执行的时间，没有写 `null`）、`notices`、`reveal`（一共公开了几行）、`end`（这一步以后红包结束了没有，奖池占满了也算）。`onHongbaoEnd` 那一步不写 `timer`、`notices`、`end`。
- `onUserJoin` 不让进的写 `refuse`，`onHongbaoEnd` 要再来一次的写 `retryAfter`，写了它就不写别的。
- 代码返回协议以外的字段也算不通过。

测试不通过时，`npm test` 会写出 `实际：{ … }`，字段和 `expect` 一一对应，照着改。

### 只能写线上可能出现的情况

不然这条测试本身不通过，输出会说哪里不对：

- `now` 在开放和截止之间（不早于 `openedAt`，早于 `endsAt`），截止晚于开放；
- 已领的按先后写，不早于开放，不晚于 `now`；已领的加上 `players` 的待结算要少于总奖池（占满了红包就结束了）；
- 已领的人不重复，也不在 `players` 里；
- `state` 不超过 64 KB、嵌套不超过 100 层；每人的 `state`、`view.data` 不超过 4 KB。

### `fetch`（联网的代码）

这一步的请求拿到的返回，最多 3 个：

```json
{
  "name": "后端说对",
  "who": "小明",
  "input": "flag",
  "fetch": [
    { "url": "https://api.example.com/hongbao/check", "method": "POST", "json": { "right": true, "amount": 100, "say": "对" } }
  ],
  "expect": { "player": { "settled": 100, "message": "对" } }
}
```

失败也写一条，看代码接住了（`fetch` 抛错、对方返回 5xx 时回复一句，不加钱）：

```json
{
  "name": "后端超时",
  "who": "小明",
  "input": "flag",
  "fetch": [{ "url": "https://api.example.com/hongbao/check", "method": "POST", "error": "timeout" }],
  "expect": { "player": { "add": 0, "message": "服务器忙，稍后再试" } }
}
```

- 每个 `{ "url", "method", "status", "headers", "json" 或 "text" }`：`method` 默认 `GET`，`status` 默认 200，`json` 的 `content-type` 默认 `application/json`。写 `{ "url", "method", "error": "timeout" | "unreachable" | "too-big" }` 就是这个请求失败（超时、连不上、返回太大）。
- 代码发出的请求按方法和完整地址，对上一个还没用过的返回。有请求没写返回（`fetch()` 会抛“测试里没写这个请求的返回”）、写了的返回没用上，这条测试都不通过。
- 能请求的地址、次数和大小的限制照线上查。
- 有地址参数的，参数里给它写一个地址（比如 `"params": { "server": "https://example.com/" }`），`fetch` 的 `url` 按这个地址写；每条测试按自己的参数算出能请求的地址。

### 数量

所有测试加起来最多执行 200 次，一步算一次，`open: true` 也算一次。

## `simulate.json`

`npm run simulate` 让一批虚拟的人来玩，看钱怎么发出去：

```json
{
  "$schema": "./simulate.hooks.schema.json",
  "hongbao": { "title": "猜暗号", "total": 10000 },
  "steps": [
    { "who": "小明", "input": "flag{guess}" },
    { "who": "小明", "input": "flag{n0t_s0_s1mpl3}" }
  ]
}
```

- 从开放开始。`now` 是开放的时间，`hongbao`、`seed`、`params` 的写法同 `tests.json`；地址参数在这里还能写本地地址，比如 `http://localhost:8787/`，对着本地跑的服务开发。
- `steps` 的写法同测试的一步，没有 `expect`。到时间的定时自己执行，不用写；定时要联网的，写一步 `{ "hook": "onHongbaoTimer", "fetch": [...] }` 给它返回。
- 和测试不同，已经结算的人、红包结束以后的提交不算错，照实写出来。最后到截止时间，执行 `onHongbaoEnd`，还没结算的人一起结算。

## 五个命令

- `npm test`：先按网站部署的规则查 import，不过就列出第几行什么问题、不跑测试；然后每条一行 `✓ 名字（3 毫秒）` 或 `✗ 名字：哪里不对`，`console` 的输出缩进跟在那一条下面；最后 `测试 N / M 通过`。`npm test -- 名字` 只跑名字里含这几个字的。
- `npm run check`：网站部署时同样的几行（import 都在清单里、代码能加载、导出了事件处理函数、联网的写出白名单、测试 N / M 通过），每条测试跑两遍，结果不一样的提醒用了真随机，公开数据里出现保密参数的值也提醒；写了 `meta.sealed` 的、用网页填参数的各写一行；再写最慢的一次执行、文件大小和代码指纹（和网站上展开代码时显示的一致）；最后 `可以去网站部署了` 或 `还不能开放`。
- `npm run simulate`：一行一次执行：第几次、谁、输入、加减了多少和之后的待结算（比如“+0.50 · 待结算 1.20”，结算了写“结算 1.20”，什么都没加写“金额没变”），下面跟着这一次改了什么：给谁说了什么，私信了谁（微通知还剩几条），谁的定时、谁能打开的提醒，动态，公开的那句话和数据，多公开了哪几行，下一次红包定时是什么时候；到时间的定时自己执行，写“红包定时（2026-10-24 12:10）”或“玩家定时 小刚 potato（…）”；参加时写预留几条，模拟里人人都够；结束了写“判定器结束了这个红包”或“奖池占满了，红包结束”和一起结算的人；最后到截止时间还没结算的人一起结算，写发出多少、几个人领到钱。`npm run simulate -- --seed 别的` 换一个种子，`npm run simulate -- 别的.json` 换一个文件，`npm run simulate -- --live` 让请求真的从这台电脑发出去（`--local http://127.0.0.1:8796` 是同样，只是带 `X-Hb-Token` 的请求改发到本机的服务，见“后端认人和读红包”的本地开发；照样只许白名单里的地址；发给发红包的人填的地址和 `{ url, token: true }` 的请求带模拟的 `X-Hb-Token`；跑的时候在 `http://127.0.0.1:8730` 放公钥和红包信息，端口被占用就换一个，开头写出来；见“后端认人和读红包”的本地开发）。
- `npm run page`：模拟器。浏览器打开它写的地址（`http://127.0.0.1:8730`），布局和提示大致照网站：宽屏是左边红包窗口、右边网页窗口；手机是底部抽屉；多人是并排几个手机，每个是不同的人，一人提交其他人同步更新。红包窗口里有红包皮（说明里的按钮、奖池还剩、已判定次数）、“开”和指令框、红包状态、我的记录、待结算；判定器写了 `pageAutoOpen` 就一进来打开网页，第一次打开网页先确认，网页第一次提交或要身份时先问许可，都用网站上的原话。工具栏能换布局、换人、“快进到截止”（还没结算的人一起结算）、重新开始；有定时更新在等时多一个“跳到下一次”，时间跳到那时并且跑完，不点它到了时间也会跑。微通知不真的发，写在日志里：给谁、写了什么；`hb.submit()` 在这里不问预留，待结算下面写还剩几条；`hb.reserve()` 照网站弹窗，点了就加上，这里人人都够。网页从另一个地址打开，能用什么、不能用什么也和线上一样；网页里的 `https://hb.lafi.sh/sdk/v1.js` 在本地自动换成模拟器的那一份。提交交给本地的 `judge.js` 跑，同 `npm run simulate`（先执行 `onHongbaoOpen`，共用的 `state`、每个人的待结算、奖池接着往下算；红包和参数取 `simulate.json`）。时间也照 `simulate.json`：从它的 `now` 开始走（默认 2026-10-24 12:00），判定的 `at`、公开数据和动态的时间、截止、`cooldownUntil` 和网页里的 `hb.now()` 都在这条时间上，倒计时照常用 `hb.now()` 算。每个人第一次提交会问允不允许，选“没登录”能测 `login`。`npm run page -- examples/number-bomb` 打开一个例子；每人提交后要等 2 秒才能再交，同网站，`--cooldown 0` 关掉；`--param abc` 让红包页带着 `?p=abc` 打开，网页从 `hb.ready()` 的 `param` 读到，提交时交给代码当 `param`（网页调 `hb.share()` 时模拟器写出要分享的链接，带的是代码给这个人写的 `param`；点“换一个人用这个链接打开”就换一个人带着它打开，多人布局里是下一个手机）；`--port` 换端口；`--live` 让联网的请求真的发出去（`X-Hb-Token` 用模拟器的钥匙签，`iss` 是模拟器的地址加 `/judge`）；`--local http://127.0.0.1:8796` 让判定器自己后端的请求和 `meta.page` 的网页都走本机的服务；模拟器也答红包信息（`/api/hongbao/test`，快进到截止以后是 `ended`）。判定器写了 `backend` 的收后端推送，见“后端推送”，这种没有 `page/` 也能打开：真的后端在本机跑，用 `--local` 连上，后端把 `POST` 发到模拟器的 `/api/hongbao/test/events`，`aud` 写模拟器的地址，签名规则和线上一样，马上返回结果。`meta.page` 放在地址参数下时，打开的是 `simulate.json` 里填的那个地址上的网页（经模拟器转一道，换上模拟器的 SDK），不用 `page/`。改了网页刷新就行，改了 `judge.js` 要 Ctrl+C 再运行一次。
  - `npm run page -- --form`：发红包时填参数的网页，打开的是 `judge.js` 的 `form` 写的那个，大小照网站的弹窗：本地放在 `page/form.html`（或 `page/form/index.html`），`--local` 换成本机服务上同一个路径。`hb.form()`、`hb.setParams()`、`hb.on("form")` 都照网站答，问题由 `params` 的声明和 `check()` 说。参数从 `simulate.json` 的 `params` 开始（没有就用 `tests.json` 顶层的，再没有就是默认值），里面的时间挪到今天；右边能改标题、总奖池、开放和截止时间，也能直接改参数，试网页听不听得到 `hb.on("form")`（网站上参数只在网页里填）。加 `--shot` 截两张图：`form.png` 宽屏、`form-phone.png` 手机。
  - `npm run page -- --shot`：给 AI 用的。不开浏览器窗口，在后台打开模拟器，截五张图存到 `shots/`（`wide.png` 宽屏网页打开、`wide-720.png` 1280×720 的屏幕网页打开、`phone.png` 手机抽屉露一条、`phone-open.png` 手机抽屉拉起、`phone-turned.png` 手机横过来抽屉拉起），再列出网页里的报错、加载失败的请求、连没连上 SDK；有问题时退出码不是 0。`--play` 先按 `simulate.json` 提交完再截。要一个浏览器：先找这台电脑的 Chrome，再找 Edge，再找 Playwright 下载过的 Chromium；都没有就照提示在开发包目录里运行 `npx playwright-core install chromium`（Linux 上加 `--with-deps`）；别用 `npx playwright`，它会另装一个版本，开发包的驱动找不到它的浏览器。
- `npm run replay -- judge-records-xxx.json`：用网站上下载的完整记录逐条重放：先核对指纹和种子，再按记录里的先后把每次执行重来一遍，比返回的每一样；联网的用记录里的返回，先比请求再比结果。记录里的金额和 `hongbao.unit`、`step`、`points` 都是代码当时看到的（三方积分红包是多少个最小单位）。早先几版开放的红包用那一版的运行时重放。

失败时退出码都不是 0。

## 例子

开发包里的模板就是一个能跑通的玩法：猜暗号，每人最多猜 3 次，3 次都没中就结算（没领到）；前三个猜中的各 20.00，之后的拼手气，猜中就结算。照着改成自己的玩法。

`examples/` 里的每一个都能跑通测试，说明在 `examples/README.md`：

| 想做的 | 照着改 |
| --- | --- |
| 提交一次、判一次 | `guess-number`（猜数字）、`quiz`（答题）、`daily-question`（每日一题）、`by-level`（按等级发）、`first-correct`（前 N 个答对的）、`timed-password`（限时口令）：参数、`check` 和 `hongbao` 怎么写都在里面 |
| 先参加，每个人自己的倒数，提醒，加注，结束时分剩下的 | `hot-potato`（烫手山芋），带网页 |
| 分回合，到时间一起揭晓，用微通知叫人回来 | `timed-guess`（限时竞猜） |
| 格子、按钮，公开数据和网页怎么配合 | `number-bomb`（数字炸弹）、`scratch-card`（刮刮乐） |
| 自己的后端推送结果，结束时再问一次 | `forum-guess`（帖子里猜数字），后端在 `service/` |
| 游戏放在自己的服务上，领取时验凭证 | `game-service`（翻牌配对），服务、网页、判定器和测试都有 |
| 维护用 `judge()` 写的判定器 | `minority`（少数决） |

`forum-guess` 和 `game-service` 有后端：先照它们的 `README.md` 在另一个终端把 `service/` 跑起来，再运行 `npm run page -- examples/game-service --local http://127.0.0.1:8800`，判定器问后端、后端推送过来，在本机都走得通。

要记东西就用 `state`，比如数一数大家一共猜错了几次（写明 `state` 的样子，编辑器才知道里面有什么）：

```js
const all = /** @type {{ wrong?: number } | null} */ (state);
const wrong = (all?.wrong ?? 0) + 1;
return { ...me({ message: `不对，大家一共猜错了 ${wrong} 次` }), state: { wrong } };
```

能赢好几次的玩法，钱先记在待结算里，最后一起发。比如每人 3 次机会，刮到的钱累加，机会用完就结算：

<!-- 例子：每人三次 -->
```js
/** @type {import("./judge").OnUserSubmit} */
export function onUserSubmit({ player }, tools) {
  const tries = player.state?.tries ?? 3;
  const prize = tools.random.pick([0, 0, 20, 50, -10]);
  const left = tries - 1;
  const said = prize > 0 ? `刮到 ${tools.money.format(prize)}` : prize < 0 ? "踩雷，扣 0.10" : "谢谢参与";
  return {
    players: [
      {
        id: player.id,
        add: prize,
        settle: left === 0,
        state: { tries: left },
        view: { summary: `还剩 ${left} 次机会` },
        message: said,
      },
    ],
  };
}
```

## 常见错误

写法上的：

- **`add`、`message` 写在最外层**：写进 `players` 里这个人那一项，提交的人自己也一样。
- **拼错返回的字段**：写成 `mesage`、`ad` 算返回不对，这一次什么都不改，写在定时里红包马上暂停领取。测试里也不通过，所以每种返回都要有测试。
- **返回小数金额**：金额是整数分，0.30 要写 `30`，不是 `0.3`；算出来的数用 `Math.floor` 取整。
- **给没参加的人、已经结算的人加钱**：从 `players` 里取人，不要从自己存的名单里取。处理提交时要改到别人，先把对方的 `id` 记进 `state`，结算了的就拿掉。
- **把 `view` 当数据存**：它只写不读，以后要用的也放进 `state`。
- **写了 `judge()` 又写了 `onUserSubmit`**：一份代码只能用一种写法。
- **在文件顶层用 `Date.now()`、`new Date()`、`Math.random()`**：它们只在函数里能用，顶层用了代码就加载不了。
- **靠全局变量记东西**：下一次执行可能在新的沙箱里，变量没了。要记的放进 `state`。
- **import 不在清单里的模块、别的文件或 npm 包**，用动态 `import()`、`require`；没导出 `network` 就用 `fetch`。

钱和时间：

- **到结束才扣回来**：待结算任何时候都可能直接发出去，平时记多少就要能发多少。
- **收尾定在截止时间那一刻**：到截止时间或更晚的定时不执行，也不报错。写在 `onHongbaoEnd` 里。
- **倒数按秒算**：都取到整分钟，网页照 `hb.me().timers` 画。
- **加了钱却一直不结算**：没问题，红包结束时会一起结算；但玩家一直只看到待结算。规则里该结束的时候（机会用完、牌打完）写 `settle: true`。
- **一句口令的玩法也写了 `onUserJoin`**：要多点一次，还要多等两秒。
- **用真随机决定结果**：`crypto.getRandomValues`、`crypto.randomUUID`、`node:crypto` 的 `randomBytes` 没法重放核对。用 `tools.random` 或 `tools.userRandom`。
- **忘了限次数**：平台不限提交次数，靠猜的玩法要自己数着拒绝；做一次就加一次钱的，要记上次的时间，没到时间不给。
- **给到期的每个人都写一条 `announce`**：一次只写进前 10 条，后面的丢掉，大家看到的就不全。要紧的排在前面，人多时改写公开的 `view`。
- **数据写太大**：共用的 `state` 最大 64 KB，别把每次的输入原样全存进去。
- **分回合的玩法**，把大家的选择堆在共用的 `state`、把题目抄进 `view`、倒数到 0 就当揭晓了、微通知要得比会发的多、私信把截止时间写在最后：都见“回合制、能跨天的玩法”。

联网和后端：

- **`onUserSubmit` 也在联网**：大家要一个一个排队。给地址写 `only`。
- **联网失败没接住**：提交连续出错 5 次、定时出错，红包都会暂停领取。接住它，也要看 `response.ok`。
- **后端收到 `failed` 就重发**：同一份数据会一直错，5 次以后红包就暂停了。
- **后端读红包站别的接口、信网页交来的参数**：别的接口的结构会改，网页交来的能被伪造。后端只用令牌和红包信息接口（见“后端认人和读红包”）。
- **把令牌写进代码以后忘了作废**：红包结束后代码公开，令牌也跟着公开。
- **把实时游戏的每一步都提交给判定器**：每一步都要过尝试间隔、排队和写数据库，玩起来会卡。游戏放在自己的服务上，见“中大型游戏”。
- **领取凭证不绑开放时间和玩家**：凭证拿到别的红包、给别人都能领。

网页和表单：

- **写了 `hongbao.humanCheck: true`**：用它发的红包默认打开人机验证，红包作者常不明白为什么有，有些人还领不了。红包作者没要求就别写。
- **打开网页的按钮放在说明最后**：说明长了会折叠，要点“展开”才看得到。放第一行。
- **带网页却没写 `pageAutoOpen: true`**：玩家进了红包页还要自己找网页。
- **填参数的网页没调用 `hb.form()`，或者规则只写在网页里**：没调用，网站不显示这个网页；规则不写进 `check()`，绕过网页就能填错。
- **填参数的网页等离开那一格才交**（`change`）：看着填好了，`check()` 却没跟上。用 `input` 事件，每改一下就交。

测试：

- **联网的代码测试里不写 `fetch`**：测试从不真的联网，没写返回的请求会让测试不通过。
- **中间到期的定时没写成一步**：线上会先执行它，测试会提醒你。
- **测试写了线上不可能的情况**：比如 `claims` 的时间晚于 `now`、已领的加上 `players` 的待结算达到总奖池。
- **把 `add` 当成实际加上的**：`add` 是代码写的数，实际加上的看 `pending`（扣到 0 为止、加不过奖池里还没被占的）。

## 上线前

- 先发一个小红包试一轮：奖池小、截止时间短，自己和朋友从参加到发钱走完一遍，看红包页的判定记录和出错记录，再发大的。要看结束时怎么分钱的，等它真的到截止时间。
- `npm run simulate` 让几十个人走一遍，看钱的流向对不对、奖池会不会提前被占满。
- 写了 `onHongbaoEnd` 的：把后端停掉再等它结束一次，看 3 分钟后每个人看到的那句话对不对。
- 游戏放在自己服务上的：预算分完、截止前收尾、关了网页没领各走一遍，再核对红包站实际发出的和服务记的已领总数对得上。
- 判定器在广场里时，部署了新版本，别人照样用原来那一版发新红包，作者用新版本开放一个红包后自动换过去（站长固定在某一版的精选不换）；不想要的新版本可以在判定器页点“编辑”撤回（只能撤回最新的一版）。
- 写了 `form` 的，填参数的网页要一直开着：它打不开，用这个判定器的红包都不能开放。
- 红包结束后用下载的完整记录 `npm run replay` 核对；联网用过的密钥换掉。

## 以前的写法（`judge()`）

2027 年以前，判定器只导出 `judge()`，要定时再加 `wake()`，开放时要做事再加 `setup()`。这种写法长期能用，已经发出去的红包、部署好的判定器都不受影响。**新的判定器别这样写**，这一章给要改老判定器的人看。例子是 `examples/minority`（少数决）。

- 一份代码只能用一种写法，混着写会报错。
- 换不换都行。小改接着用原来的写法；要每个人自己的定时、要先参加、要在结束时再算一次、要后端推送，才换。换好以后发布成新的一版，之后开的红包才用它，已经开放的接着跑原来那版。
- 参数（`params`、`check`、`explain`、`form`）、`meta`、随机数、能用和不能用的、三方积分红包，两种写法都一样，看“写判定器”。

### 对照着换

| `judge()` 的写法 | 事件处理函数的写法 |
| --- | --- |
| `judge(submission, tools)` | `onUserSubmit(input, tools)`，参加要单独一步的再写 `onUserJoin` |
| `wake(input, tools)` | `onHongbaoTimer(input, tools)` |
| `setup(params, hongbao, tools)` | `onHongbaoOpen(input, tools)`，`params`、`hongbao` 在 `input` 里 |
| `submission.user` 和 `submission.player` | 合成一个 `player` |
| 返回最外层的 `add`、`settle`、`message`、`announce`，`player` 里的 `state`、`view`、`param` | 写进 `players` 里本人那一项 |
| 返回 `others` | 写进 `players` 里那几个人的项 |
| 返回 `wakeAt`，只有 `setup()`、`wake()` 能写，晚于截止前 1 分钟的改在截止前 1 分钟执行 | 返回 `timer`，除了 `onHongbaoEnd` 都能写，到截止时间或更晚的不执行，收尾写 `onHongbaoEnd` |
| 先加减本人，再按顺序加减 `others` | 所有人一起，先算扣的，再算加的 |
| `ok`、`amount`、`share`、`link`、`hongbao.count` 这些更早的写法 | 没有 |

只有一个 `judge()`、没有定时的，换起来就是改个名字，把返回挪进 `players`。

### 收到的 `submission`

`judge(submission, tools)`，可以是 `async`：

- `input`、`now`、`params`、`param`、`claims`、`state`：同“收到什么”。
- `user`：`{ id, username, name, avatar, level, attempts }`，提交的人。
- `player`：这个人自己的 `{ pending, state, view }`，最开始是 `0`、`null`、`null`。
- `hongbao`：同“收到什么”的，多几样只为兼容更早代码的：`remaining`（总奖池减去已经结算的）、`count`（总奖池按 LDC 取整，最少 1）、`minEach`（一律 1）、`remainingCount`（`count` 减去已经领到钱的人数，最少 1）。`share` 是 `{ min: 1, max: hongbao.unclaimed, last: false }`，也是兼容用的。

### 返回的判定

```js
{ add, settle, player, others, message, state, view, announce, end }
```

- `add`、`settle`、`message`、`announce`：给提交的这个人的。`message` 最多 100 个字。
- `player`：`{ state, view, param }`，这个人自己的，写了哪样换掉哪样，`view`、`param` 写 `null` 是清空。
- `others`：别的人，最多 10 个，每一项 `{ id, add, settle, state, view, param, message }`。只能写在这个红包里判定过、还没结算的人，不能写自己。
- `state`、`view`、`end`：整个红包的。
- 旧写法是简写：`{ ok: true, amount }` 等于 `{ add: amount, settle: true }`，`{ ok: false }` 等于什么都不加、不结算。`ok` 不能和 `add`、`settle` 一起写，`amount` 只和 `ok: true` 一起写。
- `param` 以前叫 `link`。`submission.link`、`player.link`、`others` 里的 `link` 和测试文件里的 `link` 照样能用；两个都写又不一样的算出错。下载的完整记录里，这一项仍然叫 `link`。
- `even()`、`lucky()` 不传 `n` 时按 `hongbao.count` 算，每份约 1 LDC，`npm run check` 会提醒：传上 `n`。

### 定时更新：`setup()` 和 `wake()`

- `setup(params, hongbao, tools)` 在开放时执行一次，返回 `{ state, view, wakeAt, notices, reveal }`，都可以不写。不能联网，出错红包就开放不了。
- `wake(input, tools)` 到了定好的时间执行。时间由 `setup()` 或上一次 `wake()` 返回的 `wakeAt`（毫秒）定，`judge()` 里不能定；同时只有一次等着，不写就没有下一次，一个红包最多执行 500 次。离现在不到 1 分钟的，1 分钟后执行；晚于截止前 1 分钟的，截止前 1 分钟执行；离截止已经不到 2 分钟的不执行了。
- 收到 `{ state, params, now, hongbao, players }`，`players` 每人 `{ id, username, pending, state }`。`now` 是真正开始执行的时间，网站停过机时比定的晚。
- 返回 `{ state, view, others, wakeAt, notices, reveal, end }`；`others` 每项 `{ id, add, message, notify, last }`，一次最多 500 项，`message` 最多 200 个字。它改不了每个人的 `state` 和 `view`，也不能只给一个人结算。
- `notify` 只有在 `wake()` 的 `others` 里能写，`reveal` 只有 `setup()` 和 `wake()` 能写。
- `setup()` 和 `wake()` 的 `tools` 没有 `userRandom`。`wake()` 能联网，限制同 `judge()`：一次 3 个请求，返回最大 64 KB，整次 15 秒；不能给地址写 `only`。
- 抛错、返回不对，红包马上暂停领取；超时的、这次发过请求的，先再试 5 次。

### 以前的测试格式

第一行写 `"$schema": "./tests.schema.json"`（`simulate.json` 是 `"./simulate.schema.json"`）。顶层的 `params`、只能写线上可能出现的情况、`fetch` 怎么写，都同“`tests.json`”。不同的是这些：

- 单次测试写 `input`、`user`（`id`、`username`、`name`、`avatar`、`level`、`attempts`）和 `expect`；多步的写 `steps`，每一步 `{ "who", "input", "expect" }`，可选 `level`、`at`、`param`、`fetch`。
- `setup: true` 从刚开放开始，先执行 `setup()`。定时更新也是一步：`{ "wake": true, "expect": { … } }`，执行正在等的那一次；写 `at` 是真正执行的时间，写晚一些试网站停机以后。没有在等的，或者一次提交的时间已经到了定的时间却没先写这一步，都算不通过。
- 摆好之前的样子用 `state`、`players`、`claims`、`wakeAt`、`reveal`。
- `expect` 里给提交的人的直接写：`add`、`settle`、`pending`、`settled`、`message` 或 `messageIncludes`、`announce`；`player` 是这个人的 `{ state, view, param }`（`playerIncludes` 只比写了的键）；`people` 是按名字写的别人；还有 `ok`、`amount` 两个简写。最外层的 `state`、`view`、`end` 和各自的 `Includes` 同新格式；定时更新的一步多 `wakeAt`、`notices`、`reveal`，`people` 里多 `notify`、`last`。
- `simulate.json` 里定时更新要联网的，返回写在顶层的 `wakes`，第几项就是第几次：`"wakes": [{}, { "fetch": [{ "url": "…", "json": {} }] }]`。

```json
{
  "name": "到时间揭晓，再开一轮",
  "setup": true,
  "steps": [
    { "who": "小明", "input": "大", "expect": { "message": "第 1 轮押了大" } },
    { "wake": true, "expect": { "stateIncludes": { "round": 2 }, "people": { "小明": { "pending": 5000, "notify": true } } } }
  ]
}
```

### 从第四版改过来

更早的判定器（网站上标“旧判定器”），要按现在的规则重新跑一遍测试，通过了才能发新红包。要改的通常是这几处：

- 代码：`{ ok: true, amount }`、`{ ok: false }` 照旧能用。`even()`、`lucky()` 传上 n（以前的份数），最好做成参数；用了 `hongbao.count`、`hongbao.remainingCount`、`share` 来数份数的地方，换成自己的参数和 `hongbao.unclaimed`。
- 导出的 `hongbao` 里删掉 `count` 和 `minEach`，它们不起作用了。
- 测试：`hongbao` 里删掉 `count` 和 `minEach`；`expect` 里的 `asked` 换成 `add`，`note` 删掉；“最后一份发完剩下的”这类断言按新规则改（没有最后一份了，`even(n)` 分到第 n 个人时给全部）。
