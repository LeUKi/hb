# 到点执行、微通知和封票（2026-12-28 用户定）

回合制的玩法（第一个是少数决）要做到三件事：到了时间自己揭晓、用私信叫大家回来、揭晓前连红包作者也看不到别人选了什么。再加上参数表单里能填时间、网页能画出所有参与者的头像。**第五版协议不变，都是只加不改**，已经写好的判定器照旧。

相关文档：[判定器协议的补充](judge-protocol-additions.md)第 4 节（这份取代它）、[多人和待结算](multi-prize-design.md)、[公开数据和 SDK](judge-page-design.md)、[通知](notification-design.md)第 3.1 节、[判定记录](judge-records-design.md)、[加注](raise-design.md)。

用户已经定的：微通知条数不够就**不能参加**（没有“直接参加”）；判定器的通知**绝不走邮件**；先不做轮流行动（`judge()` 里还不能写 `wakeAt`、`notify`）。

## 1 判定器怎么写

```js
export const meta = { name: "少数决", page: "https://…", sealed: true };

// check、explain、setup 的 hongbao 都多了 openedAt、endsAt（毫秒）
export function setup(params, hongbao, tools) {
  return { state, view, wakeAt: params.rounds[0].at, notices: 4 };
}

// 到点跑一次；没有提交的人
export function wake({ state, params, now, hongbao, players }, tools) {
  return {
    state, view,                        // 写了就整个换掉，同 judge()
    others: [{ id, add, message, notify: true }], // 每人最多一项，最多 500 项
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
- `others` 里一项只有 `id`、`add`、`message`（最多 200 个字）、`notify`。第一版不能写 `settle`、`state`、`view`、`param`：每个人自己的状态由他下一次提交或 `judge()` 改。`notify: true` 必须有 `message`。
- `tools` 和 `judge()` 的一样，没有 `userRandom`；`Math.random()`、`tools.random` 来自这个红包的种子和第几次（`seeds.mjs` 的 `wakeSeed`），能重放。`setup()` 现在也拿得到 `tools`（同样没有 `userRandom`）。
- `wake()` 不能联网：同时导出 `wake` 和 `network` 的代码，`judge()` 照样能联网，`wake()` 里 `fetch` 用不了。`meta.sealed` 和 `network` 不能一起写。
- 沙箱：一次最多 200 ms CPU、等 3 秒；算一次沙箱使用。返回值最大 1 MB，`state`、`view` 的上限不变。
- 代码写了 `wakeAt` 却没导出 `wake`，部署时的测试不通过。**只有部署时记下“导出了 `wake`”（`declarations.wake`）的版本，`wakeAt` 才算数**；以前部署的版本重新部署一次才行。

## 2 到点执行

### 2.1 时间

一个红包同时只有一次等着。`setup()` 和 `wake()` 给的时间一样处理，都不算错：

| 给的时间 | 实际 |
|---|---|
| 已经过了，或离现在不到 1 分钟 | 现在起 1 分钟后 |
| 晚于截止前 1 分钟 | 截止前 1 分钟 |
| 离截止已经不到 2 分钟 | 不排了，红包到截止照常结束 |

这几条是 `kit/runtime` 里的一个函数（`wakeTime`），网站、测试和模拟器共用。

### 2.2 先后

- 到点前已经排上队的提交先判定，它们的 `submission.now` 不晚于 `due_at - 1`；还在检查的（`admitCodeClaim` 里）最多等 3 秒。
- 到点后才到的，先试着跑 `wake()`，跑成了再判定它；没跑成就回暂停的原因，或 `JUDGE_WAKING`（503，“正在揭晓，请稍后再试”），不挂着等。
- 之后的判定 `submission.now` 不早于最近一次 `ran_at`；`wake()` 的 `now` 不早于最近一次加注和判定。
- 每人每个红包最多排 1 次提交，多的回 429“太快了，请稍后再试”。`CODE_QUEUE` 从 200 改成 500。

### 2.3 什么时候能跑

能收提交时才跑：把 `admitClaim` 里和个人无关的检查抽成一个函数（已开放、没结束、没到截止、领取没有暂停……），再加上维护模式、判定器暂停和停用。不能跑就 1 分钟后再看，不算失败。站点不替玩法延时，晚了多少由 `wake()` 自己比较 `now` 和它定的时间。

### 2.4 失败

- 沙箱不可用、数据库写失败：不算，按 `drawRetryDelay` 重试到截止。
- 超时：最多重试 5 次，第 6 次暂停红包。每次换一个沙箱（同 `recordFailure`）。
- 抛错、返回值不合格：马上暂停红包，写进 `last_error`，通知红包作者（和连续 5 次判定出错一样的通知）。
- 跑之前先 `warmJudge`。
- 是哪一种暂停：到点执行出错不算进 `failures_in_row`，所以暂停了而连续出错不到 5 次的就是它（`judge/pause.ts`）。接口在 `paused` 旁边多给 `pausedByWake: true`（红包页、发出的红包、编辑页、站长页），文字写“判定器到点执行时出错，暂停领取”，不写“判定器连续出错”。红包作者从红包页的“看原因”到判定记录的“出错”看原因；封票的红包结束以前看不到原因（第 5 节）。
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
- 触发器和 `code_judgments`、`code_judgment_moves` 的一样严：开放着、没结束、没暂停、没停用、第五版、早于截止；写完不能改、不能删。加注不能早于最近一次 `ran_at`。

## 3 记录

- **判定记录**（红包作者）：时间线里“到点执行”是一行（`JudgeRecordRow` 的 `kind: "wake"`），写第几次、动了谁的金额、给几个人发通知、有没有结束红包；出错暂停的那次写原因。一个人的完整记录里，动了他或对他说了话的那几次也在。
- **我的记录**：`MyJudgment` 的 `wake: true`，`attempt` 是第几次到点。
- **红包页上“判定器的回复”**：判定器最后对他说的那一句，到点执行说的也算。结算的金额、`hb.me()` 跟着变，`hooks.moved` 照旧推送。
- **下载和重放**：`JudgeRecords.wakes`，`setup` 里多 `wakeAt`、`notices`。`npm run replay` 按 `after` 插在判定之间。
- **沙箱使用**：算一次，记在红包作者名下。

## 4 微通知

- 用途标签 `judge:<红包 id>`，开关 `judge`。上线时开关是关的（0099 写进 `kinds_off`），发布后再打开。
- **问条数在第一次提交时**：这个人在这个红包里还没被判定过，`activity_code.notices > 0`，而且微通知和 `judge` 开关都开着。提交里没带 `notices`（他同意预留几条），或者带的比要的少：回 409 `JUDGE_NOTICES`，带 `{ need, usable, missing }`。带够了就预留（`reservePermits`，全有或全无，只数至少还剩 7 天的），不够照样回 409。已经替这个红包预留过的算在内。`notices` 不算进提交的指纹，同一个 `submissionId` 补上它再发不算冲突。
- 提交前页面先数一次：`GET /api/activities/:id/judge-notices` 回 `{ judgeNotices: { need, usable, missing, free } | null }`，`free` 是他全部可用的（不到 7 天的也算），`null` 是不用预留。409 里的在 `error` 旁边，叫 `judgeNotices`，没有 `free`。
- **网站上**：`PublicJudge.notices` 有值时，“开”下面和指令框里先写“第一次提交要预留 N 条微通知，到点会用私信叫你回来”，判定过就不写了。收到 409，够的弹窗点一次“预留 N 条并提交”；不够的只能“去小程序增加”，页面每 5 秒读一次条数，够了自己预留并提交。关掉弹窗就是没提交，输入还在，`hb.submit()` 的 `reason` 是 `notices`。已经替这个红包预留过的不再问。
- 开关关着：不问，直接收，之后也不发通知。
- **发**：`wake()` 写完以后，给 `notify` 的人里手上还有这个红包预留的条数的，各写一行；没有的不写，不走邮件，不动用别的条数（`takePermit` 换用整个池子里最快到期的那条照旧，只是不退到 `any`）。键是 `judge:<红包>:<用户>:<n>`。同一个人还没发过的旧行标成 `skipped`，已经在问的不动。名单打乱顺序。写完记 `judge_wakes.notified_at`；没记上的由定时任务补。
- 文字：“@红包作者 的红包：”加 `message`，超过 200 个字截断加“…”。**半角的 `( ) [ ]` 换成全角，所有通知都这样**：社区会把它们当成公式。
- 速度：`SENDING_MS` 从 10 分钟改成 30 秒，从开始发邮件算起（微通知在前面，先发完），没轮到的邮件按间隔一封排一封地放回队列；`max_concurrency` 还是 1。
- 放回：红包结束，或者他结算了，而且没有还在排队的通知，15 分钟一次的扫描放回；“取消预留”照旧能用。
- 小程序“增加微通知”页多一种用途：`?page=notice&for=judge&hb=<红包 id>&n=<他全部可用的 + 还差的>`。还差几条由红包站按 `activity_code.notices` 重新算，不看 `n`。
- “打开应用”只能打开小程序首页（社区会丢掉 `?hb=`）：`/mini/extras?place=home` 最上面给他加“刚通知你的红包”，按钮去红包页。最近一天通知过、还没结束的，最多 3 个。

## 5 封票（`meta.sealed: true`）

- 开放时记进 `activity_code.sealed`，之后不变；`PublicJudge.sealed` 告诉所有人“结束以前，红包站不给红包作者看大家提交了什么”。只能这样说，不能说“谁都看不到”：网页和代码是判定器作者写的，他有办法把提交传出去。
- `meta.page` 必须是写死的 https 地址，不能是 `{ param, path }`；附带网页固定用它，红包作者不能换。不满足、或同时导出 `network`，部署不通过。
- **没结束时，红包作者看不到别人的提交**：判定记录（时间线、按人、一个人的完整记录、按内容搜）、出错记录、下载、参与名单里“输入”。只给谁、什么时候、动了多少金额。结束后照旧全都看得到。网站的说明文字跟着改。
- 只要有红包作者以外的人被判定过，红包作者就不能提前结束，除非判定器出错暂停或被停用。
- 中途加进黑名单的，不影响已经被判定过的人；人机验证不能中途打开，也不能换一种，只能关掉。
- 实现（`apps/api/src/judge/sealed.ts`）：结束以前，别人的输入和判定器对他说的话都不给；出错记录的原因一律换成一句固定的话（抛错的文字常常带着输入）；按内容只给总数；整份下载等结束。开放和定时时再查一遍附带网页是不是判定器自带的，不是就不能开放。有别人提交过以后，发三方积分的红包作者也不能移除密钥、下架自己的积分，那样等于提前结束。

## 6 参与名单

`hb.people()`：所有判定过的人，按第一次被判定的先后，`{ id, name, avatar }[]`，`id` 同 `submission.user.id`。接口 `GET /activities/:id/people?after=<cursor>`，一页 500 个，`cursor` 是他第一次判定的序号，顺序不会变，所以网页桥只补后面新来的。本来就是公开的（红包页的“参与”）。

## 7 参数表单：时间和卡片

- 参数类型 `time`，也能当表格的列（一张表最多一列）。值是毫秒整数，2000 年到 2100 年之间，精确到分钟（秒和毫秒必须是 0）。选填的没填是 `null`。表单上是 `datetime-local`，按设备时区。不能写 `min`、`max`；先后、早晚由 `check()` 查。
- 表格三列以上，或者有时间列：一行一张卡片，标题是参数的 `label` 加序号，一个字段一行。错误列在第一张卡片上面。
- 时间列接着往下排：填好前两个，后面空着的按同样的间隔补上；加一行也接着排。补上的照样能改，改了前面的不动已经填好的。比上一行还早的，那一格下面写黄字提醒，不拦。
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
- 公开的那几行记进 `activity_code.params_shown`（明文 JSON），以后读红包不用解密。`PublicJudge.params` 里这一项的 `value` 就是这几行，带 `partial: true`；没公开过的照旧不出现。附带网页在 `hb.hongbao().params` 里拿得到，晚来的人能往回翻。
- 红包页的参数列表照样画这几行，写“其余的到时候公开”。
- 封存值照旧按整份参数算，结束后公布全部，谁都能核对。
- 写了不能写的参数，和别的返回值不合格一样：`setup()` 里红包不开放，说是哪个参数；`wake()` 里暂停红包（2.4）。
- `partial` 在全部公开了以后也带着，结束后公布整份时才没有。读红包（`/api/hongbao/<编号>`）的 `params` 里也有这几行，所以这一项会变多，不能一直缓存。`wake()` 跑完推送整个红包，新的几行跟着到；判定不重写 `params_shown`，它的推送只有次数、公开数据和动态，领到的份数变了才推送整个红包（和以前一样）。
- 记录、下载、重放都有它；没公开的行不能出现在任何给别人看的地方（红包页、接口、实时推送、判定器页）。

表格的列多一种 `textarea`（能换行的长文字，默认最多 200 字，最多 1000），卡片里占整行；列数上限从 6 放宽到 8。整份参数还是最多 16 KB。

## 8 测试和模拟器

- `tests.json` 的步骤多一种：`{ "wake": true, "at"?, "raise"?, "expect" }`，跑正在等的那一次。`at` 不写就是定的时间；写了是真正跑的时间，不能早于定的时间（试停机恢复以后）。没有在等的、或者一次提交的 `at` 已经到了定的时间却没先跑，这一步不通过。
- 从哪里开始等：测试上写 `setup: true`，先跑一次 `setup()`，`state`、公开数据、`wakeAt`、`notices` 都是它返回的（`openedAt` 不写就是 `now`，算一次判定）；或者和 `state` 一起写 `wakeAt`，就是之前定下的时间。没写这两样的测试照旧不跑 `setup()`，除非代码里写了 `wakeAt` 又没导出 `wake`：跑一次看它是不是真的要，要就不通过。
- 模拟器到了时间自己跑，面板上有“跳到下一次”；通知写在日志里。
- `npm run replay` 见第 3 节。

## 9 没做的

- `judge()` 里写 `wakeAt`、`notify`（轮流行动）。
- 用作者自己的网页填参数（`export const form`、`hb.form()`、`hb.setParams()`）：第二批。
