# 定时更新、微通知和结束前保密（2026-12-28 用户定）

2026-12-29 用户说看不懂“封票”，给人看的叫法都换了：“到点执行”改叫“定时更新”，“封票”改说“大家的提交在结束前保密”，“逐回合公开”改说“先公开前几行”，见[文案排查](copy-sweep-2026-12-29.md)。代码里的名字（`wake`、`sealed`、`reveal`）不变，源码注释里还有旧叫法。

回合制的玩法（第一个是少数决）要做到三件事：到了时间自己揭晓、用私信叫大家回来、揭晓前连红包作者也看不到别人选了什么。再加上参数表单里能填时间、网页能画出所有参与者的头像。**第五版协议不变，都是只加不改**，已经写好的判定器照旧。

2026-12-31 起判定器多一种写法，每个人能有自己的定时，见[事件处理函数](judge-hooks-design.md)。这份写的是 `judge`、`wake` 那种写法，它们一直能用。

相关文档：[判定器协议的补充](judge-protocol-additions.md)第 4 节（这份取代它）、[多人和待结算](multi-prize-design.md)、[公开数据和 SDK](judge-page-design.md)、[通知](notification-design.md)第 3.1 节、[判定记录](judge-records-design.md)、[加注](raise-design.md)。

用户已经定的：微通知条数不够就**不能参加**（没有“直接参加”）；判定器的通知**绝不走邮件**；先不做轮流行动（`judge()` 里还不能写 `wakeAt`、`notify`）。

## 1 判定器怎么写

```js
export const meta = { name: "少数决", page: "https://…", sealed: true };

// check、explain、setup 的 hongbao 都多了 openedAt、endsAt（毫秒）
export function setup(params, hongbao, tools) {
  return { state, view, wakeAt: params.rounds[0].at, notices: 4 };
}

// 到了定好的时间跑一次；没有提交的人
export function wake({ state, params, now, hongbao, players }, tools) {
  return {
    state, view,                        // 写了就整个换掉，同 judge()
    others: [{ id, add, message, notify: true, last: true }], // 每人最多一项，最多 500 项
    wakeAt: next,                       // 下一次；不写或 null 就没有下一次
    notices: 3,                         // 以后新来的人要预留几条；不写不变
    reveal: { rounds: 2 },              // 结束后公开的表格，现在公开前几行（7.1）
    end: false,
  };
}
```

- 类型以 `kit/judge.d.ts` 为准（`Setup`、`Wake`、`WakeInput`、`WakeAnswer`、`WakeOther`）。
- `now` 是真正开始跑的时间，不是定的时间。
- `players`：判定过、还没结算的人，按第一次被判定的先后。已经结算的不在里面（写给他们算出错）。
- `others` 里一项只有 `id`、`add`、`message`（最多 200 个字）、`notify`、`last`（以后不再通知他，见第 4 节）。第一版不能写 `settle`、`state`、`view`、`param`：每个人自己的状态由他下一次提交或 `judge()` 改。`notify: true` 必须有 `message`。
- `tools` 和 `judge()` 的一样，没有 `userRandom`；`Math.random()`、`tools.random` 来自这个红包的种子和第几次（`seeds.mjs` 的 `wakeSeed`），能重放。`setup()` 现在也拿得到 `tools`（同样没有 `userRandom`）。
- **`wake()` 能联网**（2026-12-29 加，第一版不能）：同时导出 `wake` 和 `network` 的代码，`wake()` 里也能 `fetch`，规则和 `judge()` 一样（一次最多 3 个请求，每个 10 秒，返回最大 64 KB，只能去 `network` 里的地址，`token: true` 的带 `X-Hb-Token`）。为的是结果在作者自己的服务上、到点又没有人在线的玩法。`meta.sealed` 和 `network` 照旧不能一起写。
- 沙箱：一次最多 200 ms CPU、等 3 秒；联网的最多 15 秒，等请求的时间不算进那 3 秒。算一次沙箱使用。返回值最大 1 MB，`state`、`view` 的上限不变。
- 代码写了 `wakeAt` 却没导出 `wake`，部署时的测试不通过。**只有部署时记下“导出了 `wake`”（`declarations.wake`）的版本，`wakeAt` 才算数**；以前部署的版本重新部署一次才行。

## 2 定时更新

### 2.1 时间

一个红包同时只有一次等着。`setup()` 和 `wake()` 给的时间一样处理，都不算错：

| 给的时间 | 实际 |
|---|---|
| 已经过了，或离现在不到 1 分钟 | 现在起 1 分钟后 |
| 晚于截止前 1 分钟 | 截止前 1 分钟 |
| 离截止已经不到 2 分钟 | 不排了，红包到截止照常结束 |
| 这个红包已经跑过 500 次 | 不排了（每次都存一份 `state`，不能没有上限） |

这几条是 `kit/runtime` 里的一个函数（`wakeTime`），网站、测试和模拟器共用。

### 2.2 先后

- 时间到之前已经排上队的提交先判定，它们的 `submission.now` 不晚于 `due_at - 1`；还在检查的（`admitCodeClaim` 里）最多等 3 秒。
- 时间到了以后才来的，先试着跑 `wake()`，跑成了再判定它；没跑成就回暂停的原因，或 `JUDGE_WAKING`（503，“时间到了，红包正在更新，请稍后再提交。”），不挂着等。
- 之后的判定 `submission.now` 不早于最近一次 `ran_at`；`wake()` 的 `now` 不早于最近一次加注和判定。
- 每人每个红包最多排 1 次提交，多的回 429“太快了，请稍后再试”。`CODE_QUEUE` 从 200 改成 500。

### 2.3 什么时候能跑

能收提交时才跑：把 `admitClaim` 里和个人无关的检查抽成一个函数（已开放、没结束、没到截止、领取没有暂停……），再加上维护模式、判定器暂停和停用。不能跑就 1 分钟后再看，不算失败。站点不替玩法延时，晚了多少由 `wake()` 自己比较 `now` 和它定的时间。

### 2.4 失败

- 沙箱不可用、数据库写失败：不算，按 `drawRetryDelay` 重试到截止。数据库的约束不收（每次都会不收）按超时算：重试 5 次，第 6 次暂停，原因写明。
- 超时、内存不够：最多重试 5 次，第 6 次暂停红包。每次换一个沙箱（超时同 `recordFailure`）。内存是同一份代码的红包在一个沙箱里合用的，一次不够不一定是它自己用的。
- **这次发过请求的**，抛错、返回值不合格也按超时算：重试 5 次，第 6 次暂停。没接住的“连不上”、对方回了一半的数据，过一会儿可能就好了，不该一次就让整局停住。间隔是 5、10、20、40、80 秒，前后不到 3 分钟，所以开发文档还是要作者自己接住，回 `{ wakeAt: now + 60_000 }`。
- 红包站自己的网关出错（`session.broken`）不算次数，和沙箱不可用一样重试到截止；代码接住了、返回了东西也不算数。
- 每次重试从头跑，请求再发一遍：对方要能重复收。没跑成的请求不留记录，只有写成功的那一次存着。
- 其余的抛错、返回值不合格：马上暂停红包，写进 `last_error`，通知红包作者（“判定器出错，暂停领取”，和连续 5 次判定出错同一种通知，一个红包一次；不写原因）。
- 跑之前先 `warmJudge`。
- 是哪一种暂停：定时更新出错不算进 `failures_in_row`，所以暂停了而连续出错不到 5 次的就是它（`judge/pause.ts`）。接口在 `paused` 旁边多给 `pausedByWake: true`（红包页、发出的红包、编辑页、站长页），给领的人写“判定器出错，暂停领取”，给红包作者和站长写“判定器更新红包时出错，已暂停领取”，不写“判定器连续出错”。红包作者从红包页的“看原因”到判定记录的“出错”看原因；写了 `sealed` 的红包结束以前看不到原因（第 5 节）。
- 这两种暂停都不会恢复，只能提前结束或由站长停用，还在等的那一次就不跑了。会恢复的是别的原因：商户余额不足、积分系统关着、站长关了领取、维护模式。恢复以后最多 1 分钟就跑还在等的那一次，有人先提交就在判定他之前跑，晚了多少看 `now`。

### 2.5 闹钟

和现有的共用 `ActivityDO` 的一个闹钟（`syncAlarm`），5 分钟一次的定时任务兜底：找出 `due_at` 已过、还在等的，叫醒它的 DO。

### 2.6 写入

一次 `wake()` 的写入在一个 batch 里：`judge_wakes` 的这一行写上结果，`judge_wake_moves` 从一份 JSON 列表一次插完，`code_judge_people` 用一条语句改完（**先减后加**：先更新扣钱的，再更新加钱的，否则触发器会以为超过奖池），`activity_code` 的 state、view、`notices`，然后插入下一行。加减的算法和 `judge()` 一样（`moveMoney`：先后顺序、扣到 0 为止、不超过没被占的）。金额单位和 `judge()` 一样换算（`points/judge.ts`）。

`end` 或者奖池被占满：和判定结束一样走 `refreshActivityLifecycle`，所有人结算。**四处只查 `code_judgments.ends` 的地方要多看 `judge_wakes.ends`**：`activities/lifecycle.ts` 两处、`judge/claims.ts`、`judge/batch.ts`；`PublicJudge.endedByCode` 也是。

### 2.7 数据表（0099）

- `judge_wakes`：一个红包的第 `n` 次（从 1）。`ran_at` 为空就是在等，同时最多一行（唯一索引）。`judged_before` 是跑之前有过几次判定，重放靠它排先后。`wake_at`、`notices` 是代码写的原样，下一行的 `due_at` 是处理过的。
- `judge_wake_moves`：这一次里的一个人。`add_minor` 是代码写的（换算成分），`before_minor`、`after_minor` 是实际的。
- `activity_code.sealed`、`activity_code.notices`。
- `judge_wakes.fetches_ciphertext`（0101）：这一次的请求和返回，和 `code_judgments` 的一样加密，还在等的那一行必须是空的，写完不能改。只加列，旧版 API 不认识它也照常读写。
- 触发器和 `code_judgments`、`code_judgment_moves` 的一样严：开放着、没结束、没暂停、没停用、第五版、早于截止；写完不能改、不能删。加注不能早于最近一次 `ran_at`。

## 3 记录

- **判定记录**（红包作者）：时间线里“定时更新”是一行（`JudgeRecordRow` 的 `kind: "wake"`），写动了谁的金额、给几个人发通知、有没有结束红包；出错暂停的那次写原因。只发了通知的那次写“给 5 人发了微通知”，不写“金额没变”：用户看到它排在判定里，问“为什么会有一次判定”（2026-12-29）。一个人的完整记录里，动了他或对他说了话的那几次也在。
- **我的记录**：`MyJudgment` 的 `wake: true`，`attempt` 是第几次定时更新，页面上不写。动了他的金额写“定时更新”，只对他说了话写“新消息”，右边不写“金额没变”。
- **红包页上“判定器的回复”**：判定器最后对他说的那一句，定时更新说的也算。结算的金额、`hb.me()` 跟着变，`hooks.moved` 照旧推送。实现是 `standing.said`：定时更新最后对他说的，只在它比他最近一次提交新的时候才有；他再提交过（放话、写错回合也算），就回到判定器给他存的 `player.view`，所以判定器在这类回答里也要把 `player.view` 写成现在的情况。
- **附带网页先演**：附带网页开着（宽屏在旁边，手机上拉起来）时，到了定好的时间，红包页先停在更新前的样子，写“时间到了，正在更新…”；网站拿到结果 7 秒后才一起更新，把悬念留给网页的动画。推给网页的数据不等，网页收着或没打开时红包页马上更新。实现是 `page-tells-first.ts`。
- **定时更新跑过几次**：红包作者看的判定概况多一个 `wakes`。
- **下载和重放**：`JudgeRecords.wakes`，`setup` 里多 `wakeAt`、`notices`。`npm run replay` 按 `after` 插在判定之间。联网的那几次多 `fetches`，写法同判定的，重放时先比请求再比返回值。网站上的“我的记录”和判定记录里不显示定时更新的请求，只在下载里有。
- **沙箱使用**：算一次，记在红包作者名下。

## 4 微通知

- 用途标签 `judge:<红包 id>`，开关 `judge`。上线时开关是关的（0099 写进 `kinds_off`），发布后再打开。
- **问条数在第一次提交时**：这个人在这个红包里还没被判定过，`activity_code.notices > 0`，而且微通知和 `judge` 开关都开着。提交里没带 `notices`（他同意预留几条），或者带的比要的少：回 409 `JUDGE_NOTICES`，带 `{ need, usable, missing }`。带够了就预留（`reservePermits`，全有或全无，只数至少还剩 7 天的；红包 7 天以内就结束的，能用到结束后 2 小时就算，2026-12-29），不够照样回 409。已经替这个红包预留过的算在内。`notices` 不算进提交的指纹，同一个 `submissionId` 补上它再发不算冲突。
- 提交前页面先数一次：`GET /api/activities/:id/judge-notices` 回 `{ judgeNotices: { need, usable, missing, free, fit } | null }`，`free` 是他全部可用的（不够久的也算），`fit` 是其中够久的，`null` 是不用预留。409 里的在 `error` 旁边，叫 `judgeNotices`，没有 `free`。
- **网站上**：`PublicJudge.notices` 有值时，“开”下面和指令框里先写“参加要先预留 N 条微通知，有新消息时私信你，每次用 1 条”，判定过就不写了。收到 409，够的弹窗点一次“预留 N 条并提交”；不够的只能“去小程序增加”，页面每 5 秒读一次条数，够了自己预留并提交。关掉弹窗就是没提交，输入还在，`hb.submit()` 的 `reason` 是 `notices`。已经替这个红包预留过的不再问。
- 开关关着：不问，直接收，之后也不发通知。
- 红包暂停或停用着、没有下一次更新了、或者下一次在 30 天以后（今天给的条数等不到）：不说要预留几条，新来的不问，参加过的也不给 `next`。
- 第一次提交预留时，先留能用到下一次更新的，再留快到期的。
- `next.reserved` 只数能留到下次更新的，再减去已经在排队、马上要用掉的那一条。
- 演练用的（`practice`，正式站不能有）和真的一样，一次通知用掉 1 条、记成已发，但什么都不发给社区。
- **已经参加的**：还有下次更新、他没结算、而且这个判定器会通知他（`notices > 0`，或者通知过他），同一个接口多回 `next: { reserved, free, fit, more }`。红包页在他的待结算下面写“已预留 2 条，有新消息时私信你，每次用 1 条”和“再加 1 条”；一条都没有的（自己取消了、过期了、用完了，或者参加时开关关着）写“没有预留微通知，有新消息时不会私信你”和“预留 1 条”。没有能用的就去小程序增加。小程序那一页也一样。
  - `PUT` 同一个地址，`{ reserved: n }`（1–120，2027-01-01 以前到 20；要新来的人先预留的 `notices` 还是最多 20）：**一共留到 n 条，不是再加 n 条**（2026-12-29 加，以前只能写 1）。连点两次、断了重发都不会多留。全有或全无，不够的回 `short`，还差几条。只加不减，要退用“取消预留”，全部退回。
  - 只要 1 条时，能用到下次更新的就行（`fit` 数的是这种）；要 2 条以上时不知道后面几次在什么时候，每条都要至少还剩 7 天，7 天以内就结束的红包能用到结束后 2 小时就算（`more`）。两个数哪个管用由 `judgeNoticesFit` 定，网站、小程序和接口共用。
  - 先留能用到下次更新的，再留快到期的。
- **附带网页请他预留**：`hb.reserve(n)`（2026-12-29 加），n 也是一共几条。弹同一个弹窗，人点了才留，不够的在弹窗里去小程序增加，够了自己留好。回 `{ reserved: true, notices }` 或 `{ reserved: false, reason }`。和 `hb.share()` 一样要在点击里调用；关掉以后马上再请不弹，回 `busy`（先 0.7 秒，再 3 秒、10 秒，和别的弹窗一样）：没问过他，不能说是他关掉的。弹窗跟着那一下点击就出来，条数一边读；点弹窗外面（多半是网页那一半）不关，弹窗动一下，要他自己点“先不要”或者“预留”，Esc 和手机的返回算“先不要”（2026-12-29：读条数的半秒里没动静，又点一下就把弹窗关了，玩家只看到“没有多留”）。第一次提交时的弹窗也这样。没参加过的回 `not_joined`：第一次提交时网站自己会问。
- **`hb.me().notices`**：他给**这个红包**预留了几条，`null` 是之后不会再通知他。他一共有几条不给网页。
- `wake()` 的 `players` 里不给每人还剩几条：私信是后来一条条发的，那时的数可能变了；条数还得另外存，不然重放对不上。让玩家自己挑哪几次提醒的，照 `kit/AGENTS.md` 的“让玩家自己挑提醒”，判定器不用知道条数。
- **发**：`wake()` 写完以后，给 `notify` 的人里手上还有这个红包预留的条数的，各写一行；没有的不写，不走邮件，不动用别的条数（`takePermit` 换用整个池子里最快到期的那条照旧，只是不退到 `any`）。键是 `judge:<红包>:<用户>:<n>`。同一个人还没发过的旧行标成 `skipped`，已经在问的不动。名单打乱顺序。写完记 `judge_wakes.notified_at`；没记上的由定时任务补。
- 文字：“@红包作者 的红包：”加 `message`，超过 200 个字截断加“…”。下面单独一行是红包的网址，不算在 200 个字里，也不截断：社区里点不了，给人复制用。**半角的 `( ) [ ]` 换成全角，所有通知都这样**：社区会把它们当成公式。
- 速度：`SENDING_MS` 从 10 分钟改成 30 秒，从开始发邮件算起（微通知在前面，先发完），没轮到的邮件按间隔一封排一封地放回队列；`max_concurrency` 还是 1。
- 放回：红包结束、暂停、停用，或者再没有下一次到点，或者他结算了、判定器说了不再通知他（`last: true`，记在 `judge_wake_moves.last`，之后又写 `notify` 就不算），而且没有还在排队的通知，15 分钟一次的扫描放回；“取消预留”照旧能用。
- 小程序“增加微通知”页多一种用途：`?page=notice&for=judge&hb=<红包 id>&n=<他全部可用的 + 还差的>`。还差几条由红包站按 `activity_code.notices` 重新算，不看 `n`。
- “打开应用”只能打开小程序首页（社区会丢掉 `?hb=`）：`/mini/extras?place=home` 最上面给他加“刚通知你的红包”，按钮去红包页。最近一天通知过、还没结束的，最多 3 个。

## 5 结束前保密（`meta.sealed: true`）

- 开放时记进 `activity_code.sealed`，之后不变；`PublicJudge.sealed` 告诉所有人“结束以前，红包站不给红包作者看大家提交了什么”。只能这样说，不能说“谁都看不到”：网页和代码是判定器作者写的，他有办法把提交传出去。
- `meta.page` 必须是写死的 https 地址，不能是 `{ param, path }`；附带网页固定用它，红包作者不能换。不满足、或同时导出 `network`，部署不通过。
- **没结束时，红包作者看不到别人的提交**：判定记录（时间线、按人、一个人的完整记录、按内容搜）、出错记录、下载、参与名单里“输入”。只给谁、什么时候、动了多少金额。结束后照旧全都看得到。网站的说明文字跟着改。
- 只要有红包作者以外的人被判定过，红包作者就不能提前结束，除非判定器出错暂停或被停用。
- 红包作者自己的提交出错，不算进“连续 5 次出错”：不然他能自己让红包暂停，再提前结束来看牌。
- 中途加进黑名单的，不影响已经被判定过的人；人机验证不能中途打开，也不能换一种，只能关掉。
- 实现（`apps/api/src/judge/sealed.ts`）：结束以前，别人的输入和判定器对他说的话都不给；出错记录的原因一律换成一句固定的话（抛错的文字常常带着输入）；按内容只给总数；整份下载等结束。开放和定时时再查一遍附带网页是不是判定器自带的，不是就不能开放。有别人提交过以后，发三方积分的红包作者也不能移除密钥、下架自己的积分，那样等于提前结束。暂停自己的积分仍然可以：发行方真出了故障时要停得下来，所以发自己积分、又写了 `sealed` 的红包，作者能让大家一时交不了。

## 6 参与名单

`hb.people()`：所有判定过的人，按第一次被判定的先后，`{ id, name, avatar }[]`，`id` 同 `submission.user.id`；红包作者自己参加了时，他那一项有 `sender: true`（他没参加时，昵称和头像在 `hongbao.sender` 里，一直都有）。接口 `GET /activities/:id/people?after=<cursor>`，一页 500 个，`cursor` 是他第一次判定的序号，顺序不会变，所以网页桥只补后面新来的。本来就是公开的（红包页的“参与”）。

## 7 参数表单：时间和卡片

- 参数类型 `time`，也能当表格的列（一张表最多一列）。值是毫秒整数，2000 年到 2100 年之间，精确到分钟（秒和毫秒必须是 0）。选填的没填是 `null`。表单上是 `datetime-local`，按设备时区。不能写 `min`、`max`；先后、早晚由 `check()` 查。
- 表格三列以上，或者有时间列、多行文字列：一行一张卡片，标题是参数的 `label` 加序号，一个字段一行，短文字、整数、金额两个并一行。错误列在第一张卡片上面。
- 时间列接着往下排：填好前两个，后面空着的按同样的间隔补上；加一行也接着排（按最后两个填了的）。补上的照样能改，改了前面的不动已经填好的。比上一行还早的（或者一样），那一格下面写黄字提醒，不拦。
  - 离开那一格才补：打字打到一半也是一个时间（20:03 是 20:30 的前半截）。
  - 只在前两个从“还排不出来”变成“排得出来”时补一次，所以后来清空的一直空着，要重新排就把第二个清空再填。
  - 间隔按真正过了多久算，不按钟面，换夏令时也一样；补出来的超出 2000–2100 年就空着。
- 表格的 `default` 里格子可以是 `null`（必填的列也行），填写和开放时才要求填满。所以能默认给 4 张空卡片。
- `check()`、`explain()` 拿到 `openedAt`、`endsAt`：

| 什么时候 | `openedAt` |
|---|---|
| 填写时 | 选好的开放时间，没选就是现在 |
| 点定时、改时间 | 定的时间 |
| 定时红包到点开放 | 原定时间（`setup()` 用真正开放的时间） |

- 请求里是 `opensAt`（没选开放时间就不写）和 `deadline`（`{ at }` 或 `{ after }`），服务端算出 `openedAt`、`endsAt`。缓存的键也用这两样，不能用当前毫秒数，否则每次都对不上。上次结果超过 1 分钟，开放前再问一次。
- 已定时、已开放、已结束的红包，表单里不再问 `check()`。保存草稿不被它拦。
- 开放时间在发红包的最后一步才选，所以有时间参数的判定器，填参数那一步 `check()` 说不行也能按下一步：那一步折起来写“N 处要改”，选好开放时间再问一次，开放、定时时才拦。没有时间参数的照旧，下一步就拦。
- 再发一个：不带结束后公开的表格（题目已经公开过），时间清空。

### 7.1 先公开几行：`reveal`（12-28 加）

少数决每回合的题目、背景故事、选项都在一张 `revealAtEnd` 的表里。以前要给大家看，只能抄进公开数据，10 回合的背景故事写满就超过 16 KB，而且每判定一次就要再存、再推一遍。

- `setup()`、`wake()` 可以返回 `reveal: { rounds: 2 }`：这张表现在公开前 2 行。**只有结束后公开的表格和列表能写**，写别的参数算出错；只能越来越多，比上次少的不算，超过行数就是全部。
- 公开的那几行记进 `activity_code.params_shown`（明文 JSON），以后读红包不用解密。`PublicJudge.params` 里这一项的 `value` 就是这几行，带 `partial: true`；没公开过的照旧不出现。附带网页在 `hb.ready()` 的 `hongbao.params` 里拿得到，`hongbao.partialParams` 是其中只公开了一部分的那几项的 key（没有就不带）；又公开几行时 `hb.on("hongbao")` 会收到。晚来的人能往回翻。
- 红包页的参数列表照样画这几行，写“整份在红包结束后公开”（全部几行都公开了也这样写，见下面的 `partial`）；有多行文字的表一行一段，标题同表单的卡片，长的折起来能展开。“另有 N 项参数结束后公开”不再算它。
- 封存值照旧按整份参数算，结束后公布全部，谁都能核对。
- 写了不能写的参数，和别的返回值不合格一样：`setup()` 里红包不开放，说是哪个参数；`wake()` 里暂停红包（2.4）。
- `partial` 在全部公开了以后也带着，结束后公布整份时才没有。读红包（`/api/hongbao/<编号>`）的 `params` 里也有这几行，所以这一项会变多，不能一直缓存。`wake()` 跑完推送整个红包，新的几行跟着到；判定不重写 `params_shown`，它的推送只有次数、公开数据和动态，领到的份数变了才推送整个红包（和以前一样）。
- 记录、下载、重放都有它；没公开的行不能出现在任何给别人看的地方（红包页、接口、实时推送、判定器页）。

表格的列多一种 `textarea`（能换行的长文字，默认最多 200 字，最多 1000），卡片里占整行；列数上限从 6 放宽到 8。整份参数还是最多 16 KB。

### 7.2 用网页填参数：`form`（12-29 加）

```js
export const form = { page: "https://…/form" };
```

- `page` 是一个写死的 https 网址，规则和长度同附带网页（最多 500 个字），不能写 `{ param, path }`。没写 `form` 的照旧用红包站照 `params` 画的表单。
- **有网页就只用网页填**（用户定，2026-12-29）：原来写了 `plain: true` 的还能“改用普通表单”，两种填法是多余的，去掉了。`plain` 照样能写、照样存着，部署不报错，网站不再看它（开发包的 `check` 会提醒可以删掉）：部署过的不用重新部署。发红包的表单里，红包站照 `params` 画的字段只在不打开网页时出现：定时以后和开放以后（锁着看）、站长关着附带网页、判定器被站长撤下。判定器自己那一页的“参数和试一试”照旧是红包站画的，所以 `params` 的 `label`、`hint` 这些还要写好。
- 要有网页能填的参数：没有 `params`，或者只有密钥和地址（它们不给网页），部署不通过。`form` 里多写了别的、`page` 不对、`plain` 不是 `true`/`false`，也不通过。
- 和别的声明一起存在这个版本上（`declarations.form`，`{ page, plain }` 或 `null`），红包用哪一版就是哪一版的。以前部署的版本里没有这一项，就是没有。
- **网页挂了就不能开放**：开放、定时、改时间的时候，服务端自己请求一次这个网址，要回 2xx，而且允许嵌在红包站里；没等到 2xx 就再试一次，每次最多等 3 秒。跳转最多跟 5 次，每一处都要合附带网页的规则（不能跳到 http、IP 地址和本站），最后要停在 `page` 写的那个域名上。不行就回 409 `JUDGE_FORM_PAGE`，写明是哪个网站；这时还没动钱。保存草稿不查。没开放成可以马上再点，所以一个人一分钟最多查 20 次（`outbound-checks.ts`，和表单里提前问的分开算），再多回 429。
- **已经定时的，到点不再查**：定时的时候查过，之后参数就锁住了；到点那一刻网页挂着，红包照样开放。
- 定时以后和开放以后，编辑页的参数那一步只显示红包站自己的表单，锁着，不打开网页。
- 网页要一直在 `page` 写的那个域名上：顶上写的、第一次问他的都是这个域名，跳到别的域名以后，网页发来的消息不认，等于没有连上。所以检查时也算不行，写“跳到了别的网站 …”。
- 网页自己往浏览器历史里加了几条，点前面的步骤照样回得去，最多等 1 秒。
- 提前知道：`GET /api/me/attached-page/check?url=…&for=form` 用同一套检查，多回 `problem`（和开放时说的一样，没问题是 `null`）。说过不行的，打开判定器、参数那两步，或者网页自己接上了，都再问一次。普通附带网页不带 `for`，照旧只看能不能嵌：有的网站不理服务器的请求，浏览器里却打得开。
- 站长关着附带网页时，填参数的网页也不显示，开放、定时时不查，上面的接口回 409 `PAGE_PAUSED`。判定器被站长撤下以后也不显示：用过它的草稿看红包站自己的表单。
- **在表单里**：填参数那一步是一张卡片（域名、“打开网页”），网页在占满红包站窗口的弹窗里打开（`WindowDialog` 的 `page`，见 [07](redesign/07-pages.md) 第 1 节；最宽 64rem，手机上从底部拉起）。网页改的就是表单里的值；密钥和地址由红包站画在卡片下面。第一次打开先问他，和附带网页分开记，点一次“打开”就同意并打开。`check()` 说的问题网页拿得到，卡片下面也写第一处。网页拿得到结束后才公开的参数（不然没法填），问的时候和卡片下面都写明是哪几项。
- 原来网页直接嵌在那一步里（640 宽、最高 736）。排回合这类网页有三千多像素长，表单和它各有一个滚动条，滚到头就换成另一个在动，手机上尤其难用。只加一个“放大”治不了：没点之前还是两个滚动条，所以那一步里不再嵌（2026-12-29）。
- 弹窗只有网页自己一个滚动条。头上是域名、“刷新”和“完成”，没有底栏：网页常有自己的底栏，叠两层手机上剩不下多少。“完成”、点外面、Esc、手机的返回都只是关掉，改过的早就交了（焦点在网页里时，Esc 归网页，红包站听不到）；不能往下拉关掉，会和网页里的拖动打架。关掉以后网页留着（`inert`、不画），再打开还是原处；iframe 一从页面上拿走就会重新加载。换步骤时才拿走。
- **他刚打的字不能丢**：手指点红包站的按钮时，点击先到，网页里那一格离开焦点才交的改动后到。所以存草稿、保存并开放、下一步、换步骤、刷新之前，先发 `settle` 给网页：SDK 让正在填的那一格失去焦点，等它交完再回 `settled`；最多等 2 秒，超过 0.3 秒按钮上写“正在读取参数…”。网页自己攒着没交的等不到，`kit/AGENTS.md` 让作者每改一下就交。
- 正在保存时网页点不动（`inert`），这时才到的改动排着，存完再收。平时也是攒到下一帧一起收，表单画得慢就多攒一会儿，至少留一半时间给别的点击；一下子排到 200 个以上的回 `busy`。
- **SDK**：同一个 `/sdk/v1.js`，多了 `hb.form()`、`hb.setParams()` 和 `hb.on("form")`，返回什么写在 `kit/page/hb.d.ts`。消息是 `form`、`setParams` 两种请求，`form` 一种推送，还有上面的 `settle`、`settled`，由表单自己的桥回答；这时不答 `hello`，所以 `hb.ready()` 和别的方法都用不了。红包页的桥对 `form` 回 `null`。
- 网页调用过 `hb.form()` 才算连上，才显示：只加载出来的可能是旧网页或者报错页。12 秒没有就写“这个网页没有反应，可能打不开，也可能还没做好。”，给“刷新”。
- **打不开时不能让人卡住**：参数没有别的地方填，所以卡片上说清楚，能重试，也能先放下。
  - 服务端查出来不行的，写是哪个网站、为什么，先不能开放，给“再查一次”；没查成也写。没开放成的，表单会再查一次，卡片跟着更新。
  - 打开过、没反应的，关掉弹窗后卡片上也写着，再点“打开网页”会重新加载。
  - 网站现在让不让打开附带网页没读到时，不换成红包站自己的字段，写“没查到现在能不能打开这个网页”，“再查一次”问的是这个。
  - 这三种时候网页该填的参数空着也能点“下一步”、存草稿，密钥和地址照旧要填；开放和定时照样拦。都写明可以先存草稿，或者换一个判定器。
- `setParams` 收下的值整理成红包站自己的表单会存的样子（时间去掉秒，选项带着 `set` 的一起改），写法不对的整次不收。它只等声明的规则；`check()` 的结果由推送给。红包站自己的表单画不出来的也不收：2000–2100 年以外的时间，大到不准的金额。金额写成文字的不收：红包站的格子里 `50` 是 50 LDC，网页说的 `50` 是 0.50，照收会差一百倍。
- **开发包**：`npm run check` 说的和部署时一样；`npm run page -- --form` 打开这一步，网页是 `page/form.html` 或 `--local` 的服务。整理值的写法和网站各有一份（`kit/cli/lib/form-params.mjs`、`apps/web/src/components/hongbao-form/page-params.ts`），改一处要改两处，`scripts/test/judge-form-kit.test.ts` 核对。

## 8 测试和模拟器

- `tests.json` 的步骤多一种：`{ "wake": true, "at"?, "raise"?, "expect" }`，跑正在等的那一次。`at` 不写就是定的时间；写了是真正跑的时间，不能早于定的时间（试停机恢复以后）。没有在等的、或者一次提交的 `at` 已经到了定的时间却没先跑，这一步不通过。
- 从哪里开始等：测试上写 `setup: true`，先跑一次 `setup()`，`state`、公开数据、`wakeAt`、`notices` 都是它返回的（`openedAt` 不写就是 `now`，算一次判定）；或者和 `state` 一起写 `wakeAt`，就是之前定下的时间。没写这两样的测试照旧不跑 `setup()`，除非代码里写了 `wakeAt` 又没导出 `wake`：跑一次看它是不是真的要，要就不通过。
- `reveal`：`setup: true` 的从 `setup()` 写的开始，不然测试上写 `reveal: { rounds: 1 }`（之前已经公开到第几行）；定时更新的 `expect.reveal` 比这次以后一共公开了几行。写了不能写的参数，这一步算返回不对，同线上。
- 联网的定时更新在那一步上写 `fetch`，同判定的一步；`simulate.json` 写在顶层的 `wakes`，第几项就是第几次。模拟器的 `hb.reserve()` 照网站弹窗，人人都够。
- 模拟器到了时间自己跑，面板上有“跳到下一次”；通知和多公开了哪几行写在日志里，网页的 `params` 和红包信息跟着变。
- `npm run replay` 见第 3 节。
- 样例是开发包的 `examples/timed-guess`（限时竞猜）和 `examples/minority`（少数决）；怎么拼成一局、容易错在哪，写在 `kit/AGENTS.md` 的“回合制、能跨天的玩法”，不在这里重复。

## 9 没做的

- `judge()` 里写 `wakeAt`、`notify`（轮流行动）。

## 10 发布和退回

SQL 都在那个环境的 D1 上跑，时间是毫秒。

### 10.1 发布

1. **换 API 以前，看 10 分钟内有没有红包要定时更新**。有就等它跑完再换：换版本会打断正在跑的，几百条私信也要发几分钟，那一次揭晓就晚了。0099 还没跑过的库没有这张表，跳过这一步。

   ```sql
   SELECT a.id, a.title, datetime(w.due_at/1000,'unixepoch','+8 hours') AS due_beijing
   FROM judge_wakes w JOIN activities a ON a.id=w.activity_id
   WHERE w.ran_at IS NULL AND w.failure IS NULL AND a.ended_at IS NULL
     AND w.due_at<(unixepoch()+600)*1000;
   ```

2. **0099 跑完到新 API 换上之间，不要保存网站管理 › 网站设置里的“社区小程序”**。旧版保存时会丢掉它不认识的 `judge`，新版读起来就是“判定器的通知”开着。
3. **换完 API 马上看 `kinds_off`**，里面应该有 `judge`（站长已经打开过“判定器的通知”的除外）：

   ```sql
   SELECT kinds_off FROM mini_settings WHERE id='global';
   ```

   没有就补上：

   ```sql
   UPDATE mini_settings SET kinds_off=json_insert(kinds_off,'$[#]','judge')
   WHERE NOT EXISTS(SELECT 1 FROM json_each(kinds_off) WHERE value='judge');
   ```

4. 要发微通知时，站长在“社区小程序”里打开“判定器的通知”。
5. `/sdk/v1.js` 在浏览器里缓存一小时：发布后的一小时里，有人拿到的还是没有 `hb.form()` 的旧文件，填参数的网页（7.2）会接不上。过了一小时再部署写了 `form` 的判定器。

### 10.2 退回到没有定时更新的版本

旧版不认识定时更新、`sealed` 和为判定器预留的微通知。能改好再往前发一版，就不要退。

1. **看哪些进行中的红包会受影响**：

   ```sql
   SELECT a.id, a.title, c.sealed,
     (SELECT COUNT(*) FROM code_judge_people p WHERE p.activity_id=a.id) AS people,
     datetime(w.due_at/1000,'unixepoch','+8 hours') AS due_beijing,
     datetime(a.deadline/1000,'unixepoch','+8 hours') AS deadline_beijing
   FROM activity_code c JOIN activities a ON a.id=c.activity_id
   LEFT JOIN judge_wakes w ON w.activity_id=a.id AND w.ran_at IS NULL AND w.failure IS NULL
   WHERE a.opened_at IS NOT NULL AND a.ended_at IS NULL AND (c.sealed=1 OR w.due_at IS NOT NULL)
   ORDER BY a.deadline;
   ```

   - `sealed` 是 1 的：退回以后，红包作者看得到每个人提交了什么，还可能提前结束。等它们结束再退；等不了，就先在网站管理 › 红包里把它们一个个停用（有待结算的照样结算，剩下的退回），再退。
   - 其余的：退回期间不揭晓，换回新版才补跑，会晚。告诉红包作者；拖到截止还没换回来，就按那时的待结算结束。
2. **不让新的开放**：旧版也能开放这类判定器，但不会定时更新、也不保密，换回新版也补不回来。先看定了时间、还没开放的：

   ```sql
   SELECT a.id, a.title, datetime(a.scheduled_open_at/1000,'unixepoch','+8 hours') AS opens_beijing
   FROM activity_code c JOIN activities a ON a.id=c.activity_id
   JOIN judge_versions v ON v.judge_id=c.judge_id AND v.n=c.judge_version
   WHERE a.opened_at IS NULL AND a.scheduled_open_at IS NOT NULL
     AND (json_extract(v.declarations,'$.wake')=1 OR json_extract(v.declarations,'$.meta.sealed')=1);
   ```

   再到网站管理 › 判定器 › 设置关掉“代码判定红包”，换回新版以前一直关着。已经开放的照常领；定时的到点开不了，变回草稿，红包作者会收到通知。
3. **等排着的判定器私信发完**，旧版发它们时会动用别的条数。下面是 0 再往下走：

   ```sql
   SELECT COUNT(*) FROM notifications WHERE kind='judge_wake' AND status='queued';
   ```

4. **换回旧版**，再看一次 `kinds_off`（10.1 第 3 步）。退回期间每保存一次“社区小程序”，`judge` 都会被去掉。
5. **要退回一两天以上的，放回大家为判定器预留的微通知**：旧版的“取消预留”认不出它们，会一直占到过期。放回以后，玩家在新版上要重新预留。

   ```sql
   UPDATE mini_permits SET reserved_for='any', notice_id=NULL, updated_at=unixepoch()*1000
   WHERE state='ready' AND reserved_for LIKE 'judge:%';
   ```

6. **换回新版以后**，马上再做一遍 10.1 第 3 步，然后打开“代码判定红包”。如果退回期间没有关它，找出那时开放的：

   ```sql
   SELECT a.id, a.title, datetime(a.opened_at/1000,'unixepoch','+8 hours') AS opened_beijing
   FROM activity_code c JOIN activities a ON a.id=c.activity_id
   JOIN judge_versions v ON v.judge_id=c.judge_id AND v.n=c.judge_version
   WHERE a.opened_at IS NOT NULL AND a.ended_at IS NULL
     AND ((json_extract(v.declarations,'$.meta.sealed')=1 AND c.sealed=0)
       OR (json_extract(v.declarations,'$.wake')=1
         AND NOT EXISTS(SELECT 1 FROM judge_wakes w WHERE w.activity_id=a.id)));
   ```

   它们不会定时更新，提交也没有保密，救不回来：告诉红包作者，停用以后重新发一个。
7. **退回期间部署的判定器版本**没有记下它导出了 `wake`（第 1 节），请作者重新部署一次。

### 10.3 退回到不认识 `last` 的版本（0100 以前）

旧版把 `others` 里的 `last` 当成写错，那个红包下次定时更新就会暂停，换回新版也不恢复。表不用动。退回以前，先看新版上线以后部署、正在用的判定器（代码是加密的，查不出写没写 `last`；`used` 是 1 的已经写过）：

```sql
SELECT a.id, a.title, v.judge_id, v.n,
  EXISTS(SELECT 1 FROM judge_wake_moves m WHERE m.activity_id=a.id AND m.last=1) AS used,
  datetime(w.due_at/1000,'unixepoch','+8 hours') AS due_beijing
FROM judge_wakes w JOIN activities a ON a.id=w.activity_id
JOIN activity_code c ON c.activity_id=a.id
JOIN judge_versions v ON v.judge_id=c.judge_id AND v.n=c.judge_version
WHERE w.ran_at IS NULL AND w.failure IS NULL AND a.ended_at IS NULL
  AND v.deployed_at >= :新版上线的时间
ORDER BY w.due_at;
```

有的话，等它们结束再退；等不了，就在旧版的 `kit/runtime/verdict.mjs` 里让 `WAKE_OTHER_KEYS` 多收一个 `last`（收下不用），重新生成 `runtime.generated.json`，退回到这一版。

### 10.4 退回到定时更新不能联网的版本（0101 以前）

表不用动。旧版里 `wake()` 的 `fetch` 会抛错：代码接住了的，会一直说“还没取到”，换回新版就好；没接住的，红包马上暂停，换回新版也不恢复。网页里旧的 `/sdk/v1.js` 没有 `hb.reserve`，调用会报错。退回以前先看哪些进行中的红包两样都有：

```sql
SELECT a.id, a.title, v.judge_id, v.n,
  EXISTS(SELECT 1 FROM judge_wakes r WHERE r.activity_id=a.id AND r.fetches_ciphertext IS NOT NULL) AS used,
  datetime(w.due_at/1000,'unixepoch','+8 hours') AS due_beijing,
  datetime(a.deadline/1000,'unixepoch','+8 hours') AS deadline_beijing
FROM judge_wakes w JOIN activities a ON a.id=w.activity_id
JOIN activity_code c ON c.activity_id=a.id
JOIN judge_versions v ON v.judge_id=c.judge_id AND v.n=c.judge_version
WHERE w.ran_at IS NULL AND w.failure IS NULL AND a.ended_at IS NULL
  AND json_extract(v.declarations,'$.wake')=1 AND c.network IS NOT NULL
ORDER BY w.due_at;
```

有的话，等它们结束再退。
