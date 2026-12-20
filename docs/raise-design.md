# 加注（设计，2026-12-19）

规则是用户定的，在 [raise-research.md](raise-research.md) 第 1 节，这里不重复，只写怎么做。第 1 步已经写好并上了生产（2026-12-20），开关还关着。第 2 步（代码判定，第 10 节）写好了（2026-12-20）。第 11 节是我自己拿的主意，等你看。

读代码时发现三处和之前说的不一样：

- **🐟额明细加新的种类要重建 `balance_entries`**。种类写在表的 CHECK 里，SQLite 改不了 CHECK；0033、0034 两次加种类都是重建，0059（打赏）没有加种类。所以 0080 里有一次重建（4.3）。
- **验证脚本在 `apps/web/src/lib/verify-draw.mjs`**，不在 `scripts/` 下；`scripts/test/verify-draw.test.ts` 是它的测试。
- **名单没有开关了**（redesign 06 §2：名单一律公开）。研究文档 1.10 第 7 条说的“页签跟名单的开关走”没有对象，有人加过注就有“加注”名单。

## 0 范围

- 第 1 步：固定均分、拼手气、自定义金额、限时开奖。第 2 步：代码判定（`meta.raise: true`）。第 1 步自己完整，能单独上线。
- 只有网站。社区小程序、开放接口、个人令牌没有入口，只读到加注以后的总额和份数。
- 开奖证明上线（2026-10-22）以前开放、到现在还没结束的随机红包（`random_version` 是空的）没有封存的队列，不能加注。

## 1 一笔加注

### 1.1 填什么、扣多少

| 玩法 | 加金额：填 | 扣 | 加名额：填 | 扣 |
| --- | --- | --- | --- | --- |
| 固定均分 | 每份加多少 | 每份加的 × 到达时没领的份数 | 加几份 | 份数 × 现在没领的每份 |
| 拼手气 | 加多少 | 填的数 | 加几份、一共多少 | 填的数 |
| 自定义金额 | 加多少 | 填的数 | 每份金额，一行一份 | 各份之和 |
| 限时开奖 | 加多少 | 填的数 | 加几个中奖名额、一共多少 | 填的数 |

- 下限：每笔扣的数至少 1 🐟，哪种玩法、哪种加法都一样。固定均分每份很小时，要多加几份才够。新加的每份至少 0.01。
- 加名额带的钱：`带的钱 × 现在的总份数 ≥ 加的份数 × 现在的总额`（总额、总份数都算上已经加的）。固定均分的新份和没领的一样大，天然满足，不用填钱。
- 加完总份数不超过 1000（`ACTIVITY_LIMITS.rewards`）。
- 每人在一个红包里最多 10 笔，一个红包最多 100 笔。

### 1.2 钱加到哪

| 玩法 | 加金额 | 加名额 |
| --- | --- | --- |
| 固定均分 | 没领的每份各加一样多 | 新份排在最后，每份等于现在没领的一份 |
| 拼手气 | 按比例加到没领的各份上（6.1） | 新的一批用这个红包的算法随机分，自己的种子和封存值，排在最后 |
| 自定义金额（按顺序） | 同拼手气 | 按填的顺序排在最后 |
| 自定义金额（随机顺序） | 同拼手气 | 填的金额打乱后排在最后，自己的种子和封存值 |
| 限时开奖 | 奖池变大 | 中奖名额变多、奖池变大；报名上限不变 |

加注不看每份上限（`maxEach`）：那是 Credit 站对商户红包的限制，🐟额红包没有。

### 1.3 按到达服务器那一刻算

| 到达时 | 结果 |
| --- | --- |
| 红包已经领完、已经结束、限时开奖已经截止 | 不扣 |
| 过了截止时间，定时任务还没把它记成结束 | 不扣。按数据库的时间比截止时间，和领取、开放后添加口令一样 |
| 固定均分加金额，没领的比弹窗里少 | 按到达时的份数少扣；不到 1 🐟 就不扣 |
| 固定均分加金额，没领的比弹窗里多（中间有人加了名额），超过“最多扣” | 不扣，请对方再确认 |
| 固定均分加名额，每份的数变了（中间有人加了金额） | 不扣，请对方再确认 |
| 加名额，平均每份涨了，带的钱不够 | 不扣，提示新的下限 |
| 🐟额可用不够、开关刚关、次数到了 | 不扣 |

**同一次确认只算一笔**：请求带一个编号。编号相同、内容相同，回的是第一次的结果；内容不同回 `RAISE_REQUEST_REUSED`。认编号排在所有别的检查前面（第 5 节）：第一次成功、回答丢了以后再发，这时可用已经少了、红包可能已经领完，先查这些就会说“没有扣款”，而钱其实扣了。

## 2 什么时候能加

| 条件 | 说明 |
| --- | --- |
| 网站设置“加注”开着 | 🐟额红包的开关也要开着 |
| 🐟额红包；代码判定的，它用的那一版判定器写了 `meta.raise: true` | 判定器因为出错暂停、被站长停用时不能加 |
| 已经开放，没结束，没到截止时间，还有没领的份；限时开奖在报名中 | 定时开放的草稿不能加 |
| 红包的“允许加注”开着，或者加注的人就是红包作者 | |
| 红包现在能领 | 领取被暂停时（站长关了真实发放）不能加 |
| 加注的人和红包作者的账号都正常 | 没领完的退回红包作者；不看领取范围，不要求开通 PLUS |

**数量展示选了“模糊”的红包**：“允许加注”打不开，只有红包作者能加。红包中途改成模糊的，以前的加注还在。模糊藏起来的是份数，而每份的数是公开的：固定均分“每份加 1.00，共 6.00”一除就知道还剩 6 份。所以这时对外只说谁、加金额还是加名额、什么时候，不说数：

| | 精确 | 模糊 | 模糊，红包作者自己看 |
| --- | --- | --- | --- |
| 红包页那一行 | 含加注 30.00（3 人） | 含加注（3 人） | 含加注 30.00（3 人） |
| 加注名单、小消息 | 全部 | 没有金额、份数、每份、加之前领走几份 | 全部 |
| 🎲 页进行中 | 全部 | 同上，只多这一批的封存值 | 同左 |
| 🎲 页结束后 | 全部 | 全部（结束后本来就公开整个队列） | 同左 |

## 3 界面和文案

金额的单位：红包里的数（奖池、每份、加了多少）写 LDC，和红包皮一样；从🐟额扣的数（共扣、最多扣、可用）和“我加注的”、明细写 🐟。对人的叫法：加注的人。两种加法只叫“加金额”“加名额”。

### 3.1 红包页：名单入口下面一行

一行小字，左右两端各一个按钮，各占各的位置，另一个出现时不挪动。

| 情况 | 左 | 右 |
| --- | --- | --- |
| 没人加过，这个人不能加 | 整行不出现 | |
| 没人加过，这个人能加 | 空 | `加注` |
| 有人加过，这个人不能加（含结束以后） | `含加注 30.00（3 人）` | 空 |
| 有人加过，这个人能加 | `含加注 30.00（3 人）` | `加注` |

- 点左边：打开名单弹窗的“加注”那一边。点右边：打开加注弹窗。游客点“加注”去登录，登录完回到这个红包页。
- 有一笔没收到结果（3.3）时，“加注”一直在，红包领完了也在，直到拿到确定的回答：不然就没有地方再按一次。
- 能不能加：`raise.on`（网站两个开关都开着、红包正在领）而且（`raise.everyone`（“允许加注”开着）或者这个人是红包作者）。这两个数都在红包读取里，和谁在看无关，所以推送来了也不用另外读（第 7 节）。网站开关关着时没有“加注”，不会点开才说不行。
- 大红包皮上在名单入口下面，居中，和红包皮的内容一样宽。小红包皮上在三格（宽窗口含名单入口）下面单独占一行。没加过注的红包第一次有人加注，这一行用 Reveal 撑开，红包皮跟着平滑变高。
- 红包皮上的总额、份数、平均、每份跟着读取里的数走，不用另写。
- 帖子里的卡片、分享图片只显示加注以后的数，没有这一行。

### 3.2 加注弹窗

WindowDialog，标题“加注”。打开时读一次🐟额可用（`GET /api/me/balance/hongbao`，现成的）。读到之前“加注”是灰的，可用那一行扫过光泽，写“正在读取🐟额…”；没读到写“读取失败”和“重试”。

从上到下：

1. 两行说明，都是现成的数：
   - `领取范围：<红包页上那句>`；口令红包再加一句“要填对口令才能领”。
   - 非限时开奖：`还没领的：6 份`。限时开奖：`已报名 12 人，抽 3 人，奖池 100.00 LDC`。
2. ChoiceCards 两张：
   - `加金额`：名额不变，钱加到还没领的份上。
   - `加名额`：多出几份，排在现在的后面。（限时开奖写：多几个中奖名额。）
   代码判定没有份数，只能加金额：没有这两张卡，上面第二行写 `奖池还剩 72.50 LDC`，框“加多少”，提示 `加进奖池，玩法和参数都不变。`，确认弹窗里是“没发完的，退回红包作者”。
3. 输入框和下面的提示：

| 玩法 | 加金额 | 加名额 |
| --- | --- | --- |
| 固定均分 | 框“每份加多少”。提示：`现在没领的 6 份，共扣 6.00 🐟。提交时没领的份数变少了，就按那时的份数少扣。` | 框“加几份”。提示：`每份 10.00 LDC，和现在没领的一样，共扣 20.00 🐟。` |
| 拼手气 | 框“加多少”。提示：`按比例加到没领的 6 份上，原来金额大的份加得多。` | 框“加几份”“一共多少”。提示：`这几份用这个红包的算法随机分。现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。` |
| 自定义金额 | 同拼手气 | 多行框“每份金额”，一行一份。提示：`2 份，共 25.00 🐟。现在平均每份 10.00 LDC，新加的平均不能比它低。` |
| 限时开奖 | 框“加多少”。提示：`加进奖池，开奖时一起分。` | 框“加几个中奖名额”“一共多少”。提示：`现在平均每个名额 33.33 LDC，加 2 个至少要 66.67 🐟。报名上限不变。` |

   限时开奖加完的名额比报名上限多时，提示后面再加一句，说清多出来的钱去哪：开了“人数不足时发完奖池”写 `报名上限 50 人，名额比它多时，奖池由中奖的人分完。`，没开写 `报名上限 50 人，多出来的名额没有人能中，那部分退回红包作者。`。

4. 一行 `🐟额可用 52.30 🐟`。不够时换成 `🐟额可用 5.00 🐟，不够这笔加注`，后面一个“去🐟额”（有🐟额入口的人才有，同发红包“从哪发”）。
5. 按钮：`取消`、`加注`。填的不合规则时“加注”是灰的，原因写在对应的框下面（3.9 的句子）。

模糊的红包，红包作者的弹窗用自己那份读取里的份数和平均，打开弹窗时再读一次（别人领取不会推送这一份）。弹窗开着时网站开关关了：下一次提交回 `RAISE_DISABLED`。

**去转入再回来**：按“去🐟额”时在这个标签页里记下这个红包（编号、标题、谁）。到了转入详情（`/balance/<编号>`）、状态是已到账时，说明下面多一个按钮“回到刚才的红包 ›”。Credit 站的收银台在同一个标签页里打开再跳回来，记下的还在。打开过那个红包、退出登录或者换了账号就清掉。没开通 PLUS、“转入对所有人开放”又关着的人，🐟额页本来就没有“转入”。

### 3.3 确认

点“加注”叠出一个 ConfirmDialog（同转账）。

| 情况 | 标题 |
| --- | --- |
| 加金额 | `加金额 13.00 🐟？` |
| 固定均分加金额 | `每份加 1.00 LDC，最多扣 6.00 🐟？` |
| 加名额 | `加名额 2 份，共扣 20.00 🐟？` |
| 限时开奖加名额 | `加中奖名额 2 个，共扣 70.00 🐟？` |

正文：`加注不能撤回。红包结束时没领完的，退回红包作者。`

按钮：`返回`、`确认加注`，按下后写“正在加注…”。结果有三种：

| 结果 | 怎么样 |
| --- | --- |
| 成功 | 两个弹窗一起关，红包页已经是新的数 |
| 服务器明确没收 | 写原因和“没有扣款”。原因是数变了的（`RAISE_CHANGED`、`RAISE_SHARES_TOO_SMALL`、`RAISE_TOO_SMALL`），这个弹窗关掉，原因写在加注弹窗对应的框下面，框下面已经是新的数 |
| 没拿到确定的回答（回答丢了、网络断了、服务出错） | 写 `没有收到结果，这笔加注可能已经加上了。再按一次确认加注会告诉你结果，不会重复扣。` 再按发的还是原来那一笔 |

第三种照🐟额别的写操作做（07 §1“提交没成功”）：用现成的 `useKeptOnceRequest`（`transfer.tsx`），编号一直留到拿到确定的回答或者改了填的内容，关掉弹窗再打开也还是那一笔。按“内容”比的只有填的数；“最多扣”和算出来的总数跟着第一次发的走，没领的份数后来变了也不会变成新的一笔。再按时不看现在的数：红包已经领完、按现在的份数不到 1 🐟、没领的份数不够了，都照原来那一笔发，框下面也不写原因。

### 3.4 小消息

每笔加注，开着这个红包页的人在 3.1 那一行的位置看到一句，4 秒后换回原来的内容（Swap，高度不变，读屏念一次）：

- `<昵称> 加金额 13.00 LDC`
- `<昵称> 加名额 2 份，共 20.00 LDC`
- `<昵称> 加中奖名额 2 个，共 70.00 LDC`
- 一次推送里有几笔：`刚刚有 3 笔加注，共 43.00 LDC`
- 模糊的红包：`<昵称> 给这个红包加注了`。红包作者按下“确认加注”的那个页面照样写数（推送里没有，数是从那次加注的回答里来的）；他另外开着的页面只有这一句，数在那一行和加注名单里看

4 秒里又来新的，换成新的一句，重新算 4 秒。

### 3.5 名单弹窗的“加注”

- 有人加过才有。只有领取名单的红包，列表上面多一条拉满宽度的小号分段选择“领取名单 / 加注”；限时开奖在原来的“中奖名单 / 报名名单”（开奖前只有报名名单）后面多一段“加注”。后面带笔数。
- 选中时弹窗标题写 `加注名单 · 3 人`，说明行写 `加注 5 笔，共 43.00 LDC`（模糊时只写 `加注 5 笔`）。开奖证明那一行不变。
- 每行：第几笔、头像、昵称、“你”、时间，右边一句：`加金额 13.00`｜`每份加 1.00，共 6.00`｜`加名额 2 份，共 20.00`｜`加中奖名额 2 个，共 70.00`；模糊时只有 `加金额` 或 `加名额`。
- 先加的在上，第几笔固定，新的出现在底部，和领取名单一个顺序。一次 20 条，到底写“共 5 笔”。已经加载到底时，新的一笔从推送里接上；没到底时只改笔数，滚到那里再读。

### 3.6 红包记录

- **我发的**：加过注的红包，奖励规则后面写 `含加注 30.00（3 人）`。红包作者没有私信，在这里和红包页看得到。
- **我加注的**：加过注的人才有第三个页签：`我发的`、`我参与的`、`我加注的`，后面带笔数。地址 `?tab=raised`。一行一笔：红包标题、状态、`加金额 13.00 🐟` 或 `加名额 2 份，共 20.00 🐟`、时间。点开是那个红包。新的在上，一次 20 条。

### 3.7 🐟额明细

- 加注的人多一行：`加注「<红包标题>」`，`−13.00`，归在“红包”筛选下。
- 红包作者不为其他人的加注多一行（可用没变），“发出未领”跟着变大。给自己加注，同样是上面那一行。
- 结束时退回红包作者的那一行不变（“红包结束退回”），数里含其他人加的。

### 3.8 开关

**发红包 · 发多少**，放在“分法”那一行下面，和从哪发在同一步（2026-12-20 用户定：在“更多设置”里不容易发现）：

- Switch `允许加注`。说明：`登录的人都能用自己的🐟额给这个红包加金额或者加名额，结束时没领完的都退给你。你自己随时能加注，不用打开这个。开放后也能改。`
- 只有从🐟额发、网站开关开着时才有这一项；代码判定还要选的那一版判定器声明了 `meta.raise`。代码判定的说明换成：`登录的人都能用自己的🐟额给奖池加金额，结束时没发完的都退给你。你自己随时能加注，不用打开这个。开放后也能改。`
- 数量展示选了“模糊”时它是灰的、关着，说明换成：`数量展示选了“模糊”，不能允许加注。`，下面一个 `改数量展示`，点了打开更多设置的那一项。
- 它开着时，“模糊”那张卡是灰的，下面写：`“发多少”里的允许加注开着，不能选模糊。`
- “发多少”收起来的答案后面多一段 `允许加注`。
- 开放以后这一步的金额锁着，写 `开放后金额不能修改。`，开关还能改，所以这一步不画锁。
- **保存时送什么**：从哪发、玩法或者模糊让它用不了时，送关。只是网站开关关着、这一项没显示时，已经保存过的红包照原来的值送（服务器只拦从关变开），新建的（含“接着玩”带过来的）送关。表单里不会出现一条看不见的字段报的错。

**📝 编辑页**：锁住的“发多少”里显示的是开放时的数。加过注的红包下面多一行：`含加注 30.00，现在共 130.00 LDC · 12 份`。代码判定没有“· 12 份”。

**网站管理 · 🐟额设置**：

- Switch `加注`，放在“🐟额红包”下面。说明：`开着时，红包作者能在🐟额红包上打开“允许加注”，也能给自己的🐟额红包加注。关掉后不能再加注，已经加的不变，红包照常领、照常退回。`
- “🐟额红包”的说明改成：`开着时，🐟额里有可用的人能用🐟额发红包。关掉后不能新建、开放，也不能加注，已经开放的照常能领、照常退回。`
- 操作记录里多一项“加注”。
- 用户的🐟额明细（后台）：两种新记录写 `加注`、`收到加注（锁定）`。

### 3.9 提示

服务器明确没收时回的句子，都在下面这句后面加“没有扣款。”；弹窗自己先查出来、写在框下面的，不加。

| 代码 | 句子 |
| --- | --- |
| `RAISE_DISABLED` | 加注暂时关闭。 |
| `RAISE_NOT_ALLOWED` | 红包作者没有打开“允许加注”。 |
| `RAISE_NOT_OPEN` | 红包还没开放，不能加注。 |
| `RAISE_ENDED` | 红包已经结束。 |
| `RAISE_EXHAUSTED` | 红包已经领完。 |
| `RAISE_DRAW_CLOSED` | 报名已经截止。 |
| `RAISE_PAUSED` | 红包暂时不能领取，现在不能加注。 |
| `RAISE_TOO_SMALL` | 每笔加注至少 1 🐟。（固定均分加名额：每笔加注至少 1 🐟，这个红包至少加 N 份。到达时份数少了：没领的份数变少了，这笔加注不到 1 🐟。） |
| `RAISE_SHARES_TOO_SMALL` | 现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。 |
| `RAISE_TOO_MANY_SHARES` | 一个红包最多 1000 份，现在最多还能加 N 份。（已经满了：这个红包已经有 1000 份，不能再加名额。） |
| `RAISE_LIMIT_PERSON` | 你在这个红包里已经加注 10 笔，不能再加。 |
| `RAISE_LIMIT_ACTIVITY` | 这个红包已经加注 100 笔，不能再加。 |
| `BALANCE_INSUFFICIENT` | 🐟额可用只有 5.00 🐟，不够这笔加注。 |
| `RAISE_CHANGED` | 红包刚刚变了。请看一下新的数再确认。 |
| `RAISE_REQUEST_REUSED` | 这次加注的内容变了，请重新填写。 |
| `RAISE_UNAVAILABLE` | 这个红包现在不能加注。 |

保存红包时：`允许加注和模糊数量不能同时开。`｜`只有🐟额红包能允许加注。`｜`这个判定器没有声明支持加注，不能打开“允许加注”。`（代码判定，`JUDGE_NOT_FOR_RAISES`）｜`加注暂时关闭，现在不能打开“允许加注”。`

### 3.10 开奖证明里的说法

| 位置 | 没加注（不变） | 加过注 |
| --- | --- | --- |
| 名单弹窗里的一句，进行中 | 金额和顺序已在开放时封存 | 原来的金额和顺序在开放时已经封存，加注按公开的算法加上去 |
| 同一句，结束后 | 金额和顺序在开放时封存 | 同上 |
| 点开的说明，进行中 | 金额和顺序在开放时定好并封存，…… | 原来的金额和顺序在开放时定好并封存，按领取先后依次发出。加的金额按公开的算法加到没领的份上，加的名额排在最后。结束后公开种子，到时可以连同每笔加注一起核对。 |
| 同一段，结束后 | 同上 | 原来的金额和顺序在开放时定好并封存，按领取先后依次发出。加的金额按公开的算法加到没领的份上，加的名额排在最后。结束后公开了种子，可以连同每笔加注一起核对。 |
| 🎲 页“算法” | 拼手气 v2 / 随机顺序 v2 | 后面加“，加注 v1” |
| 🎲 页限时开奖 | 限时开奖 v2 | 限时开奖 v3，多一行“加注指纹” |
| 🎲 页 | — | 多一节“加注”：第几笔、谁、加金额还是加名额、多少、这时已经领走几份、时间、这一批的封存值（加名额才有） |
| 验证步骤 | 核对封存值、重算金额和顺序 | 再加“核对每批加注的封存值”“按加注重算队列”；限时开奖加“核对加注指纹” |
| 验证的程序不认识数据的版本 | — | 这份数据要用新版的验证脚本。（不说“对不上”） |

### 3.11 帮助

🐟额帮助（`fish-help.tsx`）加两问：

- **加注是什么？** 往一个还没结束的🐟额红包里加🐟，可以加金额，也可以加名额。红包作者打开“允许加注”以后，登录的人都能加。加注不换任何东西，你领取和中奖的机会不变。
- **加注能撤回吗？** 不能。红包结束时没领完的，全部退回红包作者，加注的人加的也在里面。

“发出未领”那一问加一句：有人给你的红包加注，这个数也会变大。

### 3.12 状态一览（并进 redesign 05 §13）

| 位置 | 状态 |
| --- | --- |
| 红包页那一行 | 不出现；只有“加注”；只有“含加注…”；两个都有；小消息（4 秒）；模糊时没有数；游客点“加注”去登录 |
| 加注弹窗 | 正在读取🐟额；🐟额读取失败（重试）；可填；填的不合规则（按钮灰、框下有原因）；可用不够（去🐟额）；服务器回来的原因（数变了） |
| 确认弹窗 | 待确认；正在加注…；没有收到结果（再按还是这一笔）；没成（原因 + 没有扣款） |
| 名单弹窗的“加注” | 没有这一段；第一批到之前是灰色的行；有内容；模糊时没有数；正在读更多；读更多失败（重试加载）；读取失败（重试）；到底“共 N 笔” |
| 红包记录“我发的”一行 | 没有“含加注…”；有 |
| 红包记录“我加注的” | 没有页签；第一批到之前是灰色的行；有内容；正在读更多；读取失败（重试）；到底“共 N 笔” |
| 发多少“允许加注” | 没有这一项；关；开；灰（选了模糊） |
| 转入详情（已到账） | 没有“回到刚才的红包”；有 |

## 4 数据

### 4.1 迁移 0080（`0080_raise.sql`）

| 顺序 | 动作 | 对象 |
| --- | --- | --- |
| 1 | 重建 | `balance_entries`：多一列 `raise_id`，CHECK 多两种（4.3），连同 10 个索引（`balance_entries_hongbao_idx` 取 0075，其余取 0034） |
| 2 | 加列 | `activities`：`allow_raise`、`raise_count`、`raise_people`、`raised_minor`、`raised_shares`、`raise_unit_minor`（都是 `integer NOT NULL DEFAULT 0`） |
| 2 | 加列 | `balance_settings.raise_enabled`（`integer DEFAULT false NOT NULL`） |
| 2 | 加列 | `activity_random_proofs.raise_hash`（text）、`raise_count`（integer），都可空 |
| 3 | 新表 | `activity_raises` 和 4 个索引（4.2） |
| 3 | 新索引 | `balance_entries_raise_unique`（`raise_id` WHERE kind='raise'）、`balance_entries_raise_lock_unique`（`raise_id` WHERE kind='raise_lock'）、`balance_entries_raise_idx`（`user_id, created_at, id` WHERE kind='raise'） |
| 4 | 重建触发器 | `balance_entries` 原来的 9 个（`balance_entries_lock_guard` 取 0054，其余取 0034） |
| 4 | 新触发器 | `activity_raises` 的 3 个、`balance_entries_raise_guard`、`balance_entries_raise_apply`、`balance_locks_raise_guard`、`activities_raise_guard` |
| 4 | 重写触发器 | `balance_locks_immutable`、`reward_inventory_queue_update_guard`、`reward_inventory_queue_insert_guard`、`activities_draw_config_immutable`、`activity_draw_plans_insert_guard`、`activity_random_proofs_insert_guard`、`activity_random_proofs_immutable` |

**这个先后不能变**：重建的最后一步改表名，SQLite 会把库里所有触发器重新解析一遍。哪个触发器提到还没加的列，或者别的表的触发器提到了 `balance_entries`，整个迁移就失败。在由 0000–0079 建成的库上试过：先建触发器再重建，报 `no such column: raise_enabled` 和 `no such table: main.balance_entries`；只做重建能过（现在没有别的表的触发器、外键、视图提到 `balance_entries`）。照上面的先后、用 4.2–4.6 的主要触发器走过一遍：9 个触发器、10 个索引都在；正常的加注能写进去；过了截止时间、不到 1 🐟、漏写 `raise_lock`、锁定单加两次、没有加注记录，都整批作废。

不改任何一行已有的数据。`activity_random_proofs` 里把 `version` 定成 2 的 CHECK 不动（不重建那张表，见 4.7）。

### 4.2 加注记录 `activity_raises`（只追加）

| 列 | 意思 |
| --- | --- |
| `id`，`activity_id`，`user_id` | |
| `seq` | 这个红包的第几笔，1–100 |
| `kind` | `amount` 加金额，`shares` 加名额 |
| `amount_minor` | 这一笔扣了多少（分） |
| `share_count` | 加了几份；加金额是 0 |
| `unit_minor` | 固定均分加金额：每份加多少 |
| `claimed_before`，`total_before` | 这时已经领走几份、这时的总份数（限时开奖的 `claimed_before` 是 0） |
| `amounts` | 自定义金额加名额：填的每份金额（分，JSON 数组，按填的顺序） |
| `commitment`，`secret_ciphertext`，`secret`，`revealed_at` | 有封存队列的红包加名额：这一批的封存值和种子，存法、公开的时机同红包本身的队列 |
| `request_id`，`request_digest` | 同一次确认只算一笔 |
| `created_at` | 比这个红包之前每一份的领取时间都晚（写入时取“现在”和“最后一份的领取时间 + 1”里大的那个） |

- 索引：`(activity_id, seq)` 唯一；`(user_id, request_id)` 唯一；`(activity_id, user_id)`；`(user_id, created_at, id)`。
- CHECK：`seq` 1–100；`amount_minor ≥ 100`（两种都是）；加金额时 `share_count = 0`、没有 `amounts` 和封存值；加名额时 `share_count` 1–1000、没有 `unit_minor`。
- `activity_raises_insert_guard`：红包是已开放、没结束、没删除的🐟额红包，不是代码判定，`deadline > 数据库现在`（和公开种子的触发器用同一个时钟）；随机的玩法（拼手气、自定义随机顺序、限时开奖）`random_version = 2`；`seq = raise_count + 1`；`claimed_before`、`total_before` 等于红包当时的数；非限时开奖要 `draw_state IS NULL` 且还有没领的，限时开奖要 `draw_state = 'waiting'`；`allow_raise = 1` 或者是红包作者；`balance_settings.raise_enabled = 1`；加完不超过 1000 份；这个人在这个红包里不到 10 笔；时间晚于最后一份的领取时间。
- `activity_raises_immutable`：只有 `secret`、`revealed_at` 能写一次，而且要等红包结束。`activity_raises_no_delete`：不能删。

“还没生效的那一笔”在下面多次用到，意思是：`activity_raises.seq = activities.raise_count + 1` 的那一行。它只存在于一笔加注的那个批次里面，批次最后一句把 `raise_count` 加一，它就生效了。

### 4.3 记账

每笔加注写两条明细，红包作者给自己加也一样：

| 种类 | 记在谁账上 | 可用 | 锁定 | 带着 |
| --- | --- | --- | --- | --- |
| `raise` | 加注的人 | −X | 0 | `raise_id`、`lock_id` |
| `raise_lock` | 红包作者 | 0 | +X | `raise_id`、`lock_id` |

- CHECK：两种新的都要有 `raise_id`、`lock_id`，没有 `claim_id`；原来的八种都加上 `raise_id IS NULL`，和 `transfer_id` 只许转账带着一个道理。
- 账户的数照旧只由 `balance_entries_apply` 改，可用不够照旧由 `balance_entries_available_guard` 挡下（两个触发器都不用改，新种类自然走到）。“账户 = 明细之和”不变，全站的可用加锁定之和不变。
- `balance_entries_raise_guard`（BEFORE INSERT，只管这两种）：`raise_id` 是还没生效的那一笔；`lock_id` 是这个红包那张在用的锁定单；`raise` 的人和数等于加注记录；`raise_lock` 记在锁定单的主人账上、数相等，而且那一笔的 `raise` 已经写了。
- `balance_entries_raise_apply`（AFTER INSERT，只管 `raise_lock`）：锁定单的 `amount_minor`、`remaining_minor` 各加 X。
- 没选的做法：第二张锁定单（一个红包只能有一张在用的，领取按“这一张”扣，退回也只退一张）；借用转账的种类（不能转给自己，还会混进转账记录）；借用调整（调整不查余额）；另开一张表记（“账户 = 明细之和”就不成立了）。

### 4.4 锁定单能变多

`balance_locks_immutable` 现在不许 `amount_minor` 变。改成：

```sql
CREATE TRIGGER balance_locks_immutable BEFORE UPDATE ON balance_locks
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.purpose IS NOT OLD.purpose
  OR NEW.withdrawal_id IS NOT OLD.withdrawal_id OR NEW.activity_id IS NOT OLD.activity_id
  OR NEW.created_at IS NOT OLD.created_at OR OLD.status != 'active'
  OR NEW.amount_minor < OLD.amount_minor
  OR (NEW.amount_minor = OLD.amount_minor AND NEW.remaining_minor > OLD.remaining_minor)
  OR (NEW.amount_minor > OLD.amount_minor AND (OLD.purpose != 'activity' OR NEW.status != 'active'
    OR NEW.remaining_minor - OLD.remaining_minor != NEW.amount_minor - OLD.amount_minor))
BEGIN SELECT RAISE(ABORT, 'balance_lock_immutable'); END;
```

再加 `balance_locks_raise_guard BEFORE UPDATE OF amount_minor`：变多的数要等于还没生效的那一笔的 `amount_minor`。变多的总数由 4.6 的 `activities_raise_guard` 在那一笔生效时再对一次，所以没写明细直接改锁定单、或者同一笔加了两次，整批都作废。领取时改锁定单的那句（`balance_entries_lock_apply`）不写 `amount_minor`，所以这个触发器在领取时不会被触发；`balance_locks_immutable` 在领取时和现在一样只做比较，不读表。

结束时的退回（`refundStatement`）、领取时的扣款都按 `remaining_minor` 和“这张在用的锁定单”来，不用改：其他人加的钱就这样退回红包作者。

### 4.5 份（`reward_inventory`）：加注时当场改好

领取照旧读每份的 `amount_minor`，所以加注时就把份改好，领取那边一句不改。

- **加金额**（拼手气、自定义）：先读没领的各份，用 contracts 里的 `raiseSplit` 算出每份加多少（6.1），再一句写回：

  ```sql
  WITH j(id, plus) AS MATERIALIZED (
    SELECT json_extract(value,'$.id'), json_extract(value,'$.plus') FROM json_each(?1)
  )
  UPDATE reward_inventory AS i SET amount_minor = i.amount_minor + j.plus
  FROM j
  WHERE i.activity_id = ?2 AND i.id = j.id
    AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.activity_id = i.activity_id AND c.inventory_id = i.id);
  ```

  `MATERIALIZED` 不能省：没有它，SQLite 先按红包走每一份，再对每一份把清单从头扫一遍，1000 份要 148 毫秒；有它就是扫一遍清单、按主键 `(activity_id, id)` 找份，不到 2 毫秒（都是本机 SQLite 3.50.4 上不带触发器测的，D1 在 Stage 上看一次）。
- **加金额**（固定均分）：不用带清单，`SET amount_minor = amount_minor + ?` 加到这个红包没领的各份上。
- **加名额**：照 `insertInventoryRows` 的写法插入，位置从原来的总份数接着排。
- **限时开奖**：开奖前没有份，不写这张表。

0037 的两个队列触发器原来只管有封存队列的红包。范围扩成：已开放、不是限时开奖、不是代码判定的红包里，有封存队列的或者🐟额的（开放以后没有代码会改🐟额红包的份，`updateActivity` 只在开放前写）。固定均分和按顺序的自定义金额这样也受管。各多一个例外：

| 触发器 | 放行的条件 |
| --- | --- |
| `reward_inventory_queue_update_guard` | 有还没生效的一笔加金额；这一份没被领；只有 `amount_minor` 变了，而且变大 |
| `reward_inventory_queue_insert_guard` | 有还没生效的一笔加名额；新份的位置在 `total_before` 到 `total_before + share_count − 1` 之间 |

批次里写完份以后有一句核对，不对就整批作废、一分不扣：非限时开奖要“锁定单还剩 = 没领的各份之和”，而且“份的行数 = 新的总份数”；限时开奖要“锁定单还剩 = 锁定单总数”。

读没领的各份时在代码里再核对一次：没领的正好是位置 `claimed_count` 到最后那几份。不是就回 `RAISE_UNAVAILABLE`（重算队列靠这一条）。

### 4.6 红包上的合计

| 列 | 意思 | 谁在用 |
| --- | --- | --- |
| `allow_raise` | 允许加注 | 同 `allow_tokens` 的读写 |
| `raise_count`，`raise_people` | 几笔、几个人 | 红包页那一行、加注名单、“我发的” |
| `raised_minor` | 加注一共多少 | `rewardSummary`：总额 = 配置里的总额 + 它；红包信息的奖池也是 |
| `raised_shares` | 加名额一共几份 | 限时开奖的中奖名额 = 配置里的 + 它 |
| `raise_unit_minor` | 固定均分：每份一共加了多少 | 每份 = 配置里的每份 + 它 |
| `total_count`（原有） | 总份数，加名额时变多 | 领取、结束都照它 |

- 配置（`config`）不变，一直是开放时的样子。“接着玩”复制的是配置，不带加注。红包标题也不变：默认标题里的“N 份”“N 个名额”是开放时的数，红包作者可以自己改标题。
- `activities_raise_guard BEFORE UPDATE OF total_count, raise_count, raise_people, raised_minor, raised_shares, raise_unit_minor`：
  - 开放以前，加注的几列都得是 0；开放以后，加注的几列只能跟着还没生效的那一笔一起变，变的数和那一笔对得上（人数加 1 当且仅当这个人在这个红包里是第一笔）。
  - `total_count` 只在有加注时管：`raise_count > 0` 或者有还没生效的一笔时，只能变成“原来的 + 那一笔的份数”。没加过注的红包照旧，不多拦一种（0054 以前开放的代码判定红包，保存时写的就不是原来的数，见 4.9）。
  - 一笔生效时（`raise_count + 1`）再对两件事：这一笔的 `raise`、`raise_lock` 两条明细都在；锁定单的总数 = 开放时那条 `lock` 明细的数 + 这个红包各笔加注之和。读最多 100 行加注记录和 3 行明细。
  - 领取时改红包的那句不写这几列，所以不会触发它。
- `activities_draw_config_immutable` 里 `total_count` 那一条加上“没有还没生效的加注”，其余不变。
- **`updateActivity` 现在每次保存都把 `total_count` 写成配置里的份数**（`service.ts`），加过名额的红包一保存就会被改回去。改成：开放以后写回原来的 `total_count`。

### 4.7 限时开奖

- 开奖用的钱和名额 = 配置里的 + `raised_minor`、`raised_shares`。在 `draw-storage.ts` 加一个 `drawMoney(row)` 给出这个数，`drawSummary`、`saveDrawPlan`、`validatePlan`（“金额之和等于总奖池”）和证明都用它；`timedDrawMoney` 照旧只回答“是不是限时开奖”和配置。读的都是红包这一行里的列，没有多的读取。
- `publishDrawPlan` 要求“锁定单还剩 = 锁定单总数”，两边一起变多，不用改。
- 报名满了、到时间了都会把 `draw_state` 改成 `settling`，之后数据库就不收加注（4.2）。加注和截止在同一条线上排队（第 5 节），没有夹在中间的。
- **加过注的开奖用 v3 的种子**（6.3）。截止时写证明那一行（`ensureDrawProof`）多写 `raise_count` 和 `raise_hash`（加注指纹）；`activity_random_proofs_insert_guard` 要求它们和红包对得上（没加注就都是空），`activity_random_proofs_immutable` 不许再改。没加过注的开奖一个字节都不变，还是 v2。
- 证明那一行的 `version` 列还是 2（CHECK 定死的，改它要重建表，开放时写的 `activities.random_version` 也是 2）。对外的版本号这样定：这一行带加注指纹就是 3，否则是 2。开奖计划的 `policy` 写 `timed_draw_v3`。
- `activity_draw_plans_insert_guard` 多一条：红包 `raise_count > 0` 时，计划的 `policy` 必须是 `timed_draw_v3`。不认识加注的旧代码会照开放时的奖池开奖，把加注的钱全部退给红包作者，哪里都不报错；有这一条，它的计划写不进去，开奖停在等待，换回新代码后接着开。

### 4.8 读写多少行

**领取**：语句和现在一模一样，加过注的红包也一样。数据库里多出来的只有：写 `deduct`、`hongbao` 两条明细时多比较两次种类（两个新触发器的 WHEN，不读表），多判断三个部分索引的条件（不满足，不写）。新的 `UPDATE OF` 触发器在领取时不触发。

**红包读取**：正在领的、玩法在第 1 步里的🐟额红包多读一行设置（按主键），算出 `raise.on`；带附带网页的本来就在读同一行，合成一次。别的红包、结束了的、草稿都不多读。登录的人靠推送，一次推送大家共用一次读取；游客 5 秒一读，500 个游客看同一个红包时多 100 行/秒。其余的 `raise` 都来自红包这一行。

**一笔加注**（N 是总份数，U 是没领的份数）：

| 批次 | 读 | 写 |
| --- | --- | --- |
| 路由：先按编号找上次的加注 | 1 行 | 0 |
| 读：红包、设置、平台开关、锁定单、这个人在这个红包的笔数、可用、最后一份的领取时间 | 约 20 行 | 0 |
| 读：没领的各份（只有拼手气、自定义的加金额；固定均分只读 1 行） | N 行 + N 次查领取 | 0 |
| 写：加注记录、两条明细、两个账户、锁定单、红包 | 约 20 行 + 这个红包的加注笔数（4.6 的对账） | 约 12 行（含索引） |
| 写：改份（加金额） | 每份约 5 行（找到它、查领取、触发器读红包和加注记录） | 每份 1 行 |
| 写：插份（加名额） | 每份约 4 行（三个触发器） | 每份 1 行 + 2 条索引 |
| 写：核对 | U 行 + U 次查领取 + N 条索引 | 0 |

最坏的情况（1000 份都没领，加金额）：约读 1 万行、写 1 千行，这段时间这个红包的领取在后面等。Stage 上实测（2026-12-20，从本机发请求，含网络和回读约 0.6 秒）：10 份的红包一笔加金额约 1.2 秒，1000 份的约 1.3 秒。一个红包最多 100 笔。

**列表**：加注名单按 `(activity_id, seq)` 读 21 行；“我加注的”按 `(user_id, created_at, id)` 读 21 行，再按主键读 20 个红包；明细按 `balance_entries_raise_idx` 读一页。没有会随数据变多的扫描，没有新的定时读取，没有轮询。

### 4.9 发布

- 先跑迁移、再部署。没加过注的红包，旧代码在新表结构上照常能跑：它写明细时写明了列名；它保存红包时写的 `total_count` 触发器照旧放行，包括 0054 以前开放的代码判定红包（保存时写的是奖池的分数，原来存的是份数）。
- `balance_entries` 的重建要停一下写入，做法同 0076、0077：先做检查点，暂停，跑迁移，核对，再放开。
- 上线后两个开关都是关的：网站的“加注”关着时，谁也打不开“允许加注”，页面上什么都不多。
- **生产打开“加注”以前**：第 10 节第 1 步全部上线；站长读过社区抽奖规则的原文（研究文档 1.10 第 5 条，页面有人机验证，我打不开）。
- **打开过“加注”以后不退回旧版本**。旧代码保存加过名额的红包会被数据库拒掉，加过注的限时开奖会停在等待（4.7），页面上的总额也退回开放时的数，换回新代码才接着走。要停就关开关。

## 5 顺序和并发

- 加注是 ActivityDO 的一个新操作 `raise`，和领取的每一轮排在同一条线上（`serialize`）。一笔加注要么排在某一轮领取前面，要么后面。
- 路由先按 `(user_id, request_id)` 找加注记录：有就直接回那一笔的结果（内容不同回 `RAISE_REQUEST_REUSED`），后面的检查都不做。没有，再看一次红包和笔数：以后也不会变成“行”的（这种红包不能加、已经结束、领完、截止、笔数满了）直接回掉，不占领取的队。会变回来的（开关、“允许加注”、可用、份数和每份变了、领取被暂停）进了线里才说：同一次确认的第一次可能还在线里等着，这时说“没有扣款”，等它轮到时可能又扣了。
- 线上的一笔：
  1. 一个读的批次（4.8）。编号再查一次（两次请求一起到的时候，第二个在这里拿到第一个的结果）。
  2. 按第 1、2 节检查，算出扣多少、每份加多少或者新的一批。
  3. 一个写的批次，顺序是：核对红包还是读到的样子（`claimed_count`、`total_count`、`raise_count`、状态、`deadline > 数据库现在`、开关）→ 加注记录 → `raise` 明细（可用不够在这里作废）→ `raise_lock` 明细（锁定单变多）→ 改份或者插份 → 核对（4.5）→ 红包的合计和 `raise_count + 1`（4.6 的对账）。任何一句不过，整批作废，一分不扣。
  4. 成功后 `announce`（给开着页面的人推一次），加注的人不是红包作者时再 `tellMine` 告诉红包作者那边刷新。
- 同一个人的几笔一笔一笔排，前一笔有结果了下一笔才进线（和领取一样）：连发多少次，领取的每一轮（最多 20 份）最多等他一笔。
- **不动 `activities.version`**：正在领的人、红包作者开着的编辑页都不受影响。
- 领取能不能进行的那道闸（`allowsRealClaim`、`stageBalanceHongbao`、本地模拟）加注同样要过。
- 入口用 `requireProtectedMutation`（要登录的网页会话和 CSRF），个人令牌进不来。

## 6 开奖证明

算法放在 `packages/contracts/src/raise.ts`，服务器、🎲 页、浏览器里的核对、验证脚本用同一套；验证脚本是独立文件，要抄一份，由测试保证两边一致。

加过注的数据版本号是 3（队列和限时开奖都是），没加过的还是 2，算法不变。网页里的核对和验证脚本先看版本号，不认识就说“这份数据要用新版的验证脚本。”，不说“对不上”。现在两个程序都不看版本号，所以以前复制走的脚本验加过注的红包会说对不上，这个补不了；从 🎲 页上复制的一直是新的。

### 6.1 按比例（`raiseSplit`）

没领的各份是 a₁…aₙ（分，按队列位置），合计 S，这一笔加 X 分。

1. 每份先加 `⌊X × aᵢ ÷ S⌋`（用 BigInt 算）。
2. 还剩 `X − 上面之和` 分，一分一分给余数 `X × aᵢ mod S` 最大的那几份；余数一样时位置靠前的先得。

### 6.2 有封存队列的红包（拼手气、自定义随机顺序）

- 每笔加注当场公开：第几笔、谁、加金额还是加名额、多少、几份、`claimed_before`、时间；加名额再公开这一批的封存值。模糊的红包照第 2 节那张表。
- 一批的封存值 = SHA-256(`hb.lafi.sh/raise/v1` ⏎ 红包编号 ⏎ 第几笔 ⏎ 这一批的秘密)；自定义金额再接一行：填的各份金额（分，逗号隔开）。
- 一批的种子 = SHA-256(`hb.lafi.sh/raise/v1/seed` ⏎ 红包编号 ⏎ 第几笔 ⏎ 这一批的秘密)。一批的金额 = `queueAmountsV2`（现成的）：拼手气用 `{ 算法同红包, 总额: 带的钱, 份数 }`，自定义用填的金额打乱。
- 结束后公开：红包的秘密（现在就有），每一批的秘密，自定义的各份金额。
- 重算（`replayQueue`）：先用红包的秘密算出原来的队列；再按第几笔的顺序，加金额就对“位置 ≥ `claimed_before`”的那些份做 6.1，加名额就把那一批接在后面。结果要和公布的队列一份不差，第 k 个领的人拿的是第 k 份。
- 再核对一条：每笔加注的时间晚于它前面最后一份（第 `claimed_before` 份）的领取时间。4.2 的写法保证真实的记录一定满足；把之后才领的份说成“之前已经领走”的记录过不了这一条。

固定均分和按顺序的自定义金额没有随机，没有证明页；加注记录照样在加注名单里。

### 6.3 限时开奖 v3

- 加注指纹 = SHA-256(每笔一行 `第几笔:kind:amount_minor:share_count:加注编号`，换行连接)。截止时和名单哈希一起写进证明那一行。
- 种子 = SHA-256(`hb.lafi.sh/draw/v3` ⏎ 红包编号 ⏎ 名单哈希 ⏎ 加注指纹 ⏎ 轮次 ⏎ 随机数)。
- 金额和中奖者 = `drawPlanV2`（现成的），钱和名额用 4.7 的数。
- 核对的人拿到的：配置里的钱和名额、加注记录、名单、轮次。先核对加注记录算出的指纹，再照 v2 的步骤走。

## 7 接口

错误都是现在的格式 `{ error: { code, message } }`，句子见 3.9。

**`POST /api/activities/:id/raises`**（`requireProtectedMutation`）

```ts
// 请求
{ requestId: string;            // UUID，一次确认一个，没拿到确定的回答时重发同一个
  kind: "amount" | "shares";
  amount?: string;              // 加金额（非固定均分）；加名额带的钱（拼手气、限时开奖）；固定均分加名额时是弹窗里算出的总数
  perShare?: string;            // 固定均分加金额：每份加多少
  maxAmount?: string;           // 固定均分加金额：弹窗里写的“最多扣”
  count?: number;               // 加名额：几份
  amounts?: string[] }          // 自定义金额加名额：每份多少
// 200
{ raise: RaiseEntry; activity: PublicActivity }
```

| 状态码 | 代码 |
| --- | --- |
| 400 | `RAISE_TOO_SMALL`、`RAISE_SHARES_TOO_SMALL`、`RAISE_TOO_MANY_SHARES`、填的格式不对 |
| 403 | `RAISE_DISABLED`、`RAISE_NOT_ALLOWED`、`RAISE_PAUSED` |
| 404 | 没有这个红包 |
| 409 | `RAISE_NOT_OPEN`、`RAISE_ENDED`、`RAISE_EXHAUSTED`、`RAISE_DRAW_CLOSED`、`RAISE_LIMIT_PERSON`、`RAISE_LIMIT_ACTIVITY`、`BALANCE_INSUFFICIENT`、`RAISE_CHANGED`、`RAISE_REQUEST_REUSED`、`RAISE_UNAVAILABLE` |

这些代码都意味着没有扣款；500 以上和没有回答的，网页当成“没有收到结果”（3.3）。

**`GET /api/activities/:id/raises?cursor=`**（谁能看同 `/recipients`；红包作者自己登录时，模糊的红包也给全部）→ `{ items: RaiseEntry[]; nextCursor: string | null }`，第几笔小的在前，一次 20。

**`GET /api/me/raises?cursor=`**（`requireAuth`，只给网页，个人令牌读不到）→ `{ items: MyRaise[]; nextCursor: string | null }`，新的在前，一次 20。

```ts
type RaiseEntry = {
  id: string; seq: number; kind: "amount" | "shares"; at: number;
  user: { id: string; username: string; name: string; avatar: string | null };
  // 下面四项，模糊的红包对外不给
  amount?: string;              // 扣了多少
  shares?: number;              // 加名额的份数，加金额是 0
  unit?: string;                // 固定均分加金额：每份加多少
  claimedBefore?: number;
  commitment?: string };
type MyRaise = { id: string; seq: number; kind: "amount" | "shares"; at: number;
  amount: string; shares: number;
  activity: { id: string; title: string; status: ActivityStatus; author: ActivityAuthor } };
```

**原有接口多出来的**

| 接口 | 多了什么 |
| --- | --- |
| 红包读取 `PublicActivity` | `raise?: { on: boolean; everyone: boolean; count: number; people: number; amount?: string; shares?: number }`，意思见 3.1；`on` 是真或者有人加过时才有；模糊的红包没有 `amount`、`shares`。和谁在看无关，推送里的也一样。总额、份数、每份、平均都已经是加注以后的数（小程序、开放接口、个人令牌读到的同样） |
| 自己的红包 `ActivitySummary` | `raise?: { amount: string; people: number; count: number }`，有人加过时才有；“我发的”和 📝 用 |
| `GET /api/hongbao/:id`（红包信息） | `pool`、`units.pool` 加上 `raised_minor`；模糊的固定均分不加，还是开放时的数（奖池除以公开的每份就是份数，同第 2 节）。另有 `raised`、`units.raised`（其中加注来的，模糊时 `null`）和 `raises`（最近 20 笔：第几笔、谁、多少、什么时候；不能加注的红包是 `null`），给附带网页自己的后端用 |
| 红包的配置（新建、保存、读） | `allowRaise?: boolean`，读写同 `allowTokens`，开放后也能改 |
| 推送 `ActivityLiveMessage` 的 `activity` 那一种 | `raises?: RaiseEntry[]`：上一次推送以后新写的，模糊时同样不带数。不加新的消息种类（小程序把不认识的种类当成红包更新）。小程序的推送（`liveMiniMessage`）里是加注以后的数和 `raise`，不带 `raises` |
| `GET /api/activities/:id/proof` | 加过注时 `version: 3`。队列：`raises: ProofRaise[]`（`RaiseEntry` 的数字版，另有 `totalBefore`；结束后带 `secret`、`amounts`；模糊的红包进行中不带数）。限时开奖：`raiseHash`、`raises`、配置里的钱和名额 |
| `GET /api/me/balance/hongbao` | `raise: boolean`（网站开关），更多设置用 |
| `GET` / `PATCH /api/admin/balance/settings` | `raiseEnabled`（`PATCH` 里不带就不变） |
| `GET /api/me/history-summary` | `raisedCount: number` |
| `GET /api/me/balance`（明细） | 红包那一类多一种 `kind: "raised"` |
| 后台核对（`MISMATCHES`） | 三条：锁定单总数 = 开放时锁的 + 各笔 `raise_lock`；每笔加注正好有一条 `raise`、一条 `raise_lock`，数相等；红包上的 `raise_count`、`raised_minor`、`raised_shares` 等于加注记录之和 |

contracts 新增（`raise.ts`）：`RAISE_LIMITS = { minMinor: 100, perPerson: 10, perActivity: 100 }`、`raiseInputSchema`、上面几个类型、`raiseMinimum`（加名额至少带多少、固定均分至少加几份）、`raiseSplit`、`raiseCommitment`、`raiseSeed`、`raiseBatch`、`replayQueue`、`raiseHash`；`draw-proof.ts` 加 `drawSeedV3`。`validateActivity` 加 3.9 末尾前三句。

## 8 要动的文件

| 文件 | 改什么 |
| --- | --- |
| `apps/api/migrations/0080_raise.sql`，`meta/` | 4.1 |
| `apps/api/src/db/schema.ts` | 新表、新列、新索引、CHECK |
| `apps/api/src/activities/raise-service.ts`（新） | 第 5 节的一笔加注，含进线前按编号找 |
| `apps/api/src/activities/raise-queries.ts`（新） | 两个列表（模糊时去掉数）、证明里的加注、笔数 |
| `apps/api/src/balance/hongbao.ts` | `raiseStatements`（两条明细） |
| `apps/api/src/durable-objects.ts` | 路由多一个 `raise`；推送时带上新的加注 |
| `apps/api/src/activities/routes.ts` | 三条路由 |
| `apps/api/src/activities/service.ts` | `configuration`、`rewardSummary`、两个投影里的 `raise`、`raise.on` 的一行设置（和 `withPageSwitch` 合成一次读）、新建和保存 `allow_raise`、保存时不动 `total_count` |
| `apps/api/src/activities/hongbao-info.ts` | 奖池加上 `raised_minor` |
| `apps/api/src/activities/draw-storage.ts`，`draw-service.ts`，`random-proof.ts` | `drawMoney`、v3 的种子、证明数据、结束后公开各批的秘密 |
| `apps/api/src/activities/registration-queries.ts` | `raisedCount` |
| `apps/api/src/balance/settings.ts`，`routes.ts`，`ledger.ts`，`admin.ts`；`admin/routes.ts` | 开关、明细的新种类、核对 |
| `packages/contracts/src/raise.ts`（新），`index.ts`，`balance.ts`，`draw-proof.ts` | 第 7 节 |
| `apps/web/src/lib/raise.ts`（新） | 读写、文字、去转入前记下的红包 |
| `apps/web/src/components/hongbao/raise-line.tsx`，`raise-dialog.tsx`，`raise-list.tsx`（新） | 3.1–3.5 |
| `apps/web/src/components/views/hongbao-view.tsx`，`hongbao/hero.tsx`，`cover-data.tsx` | 把 3.1 那一行从 `hongbao-view` 传进红包皮（`raiseLine?: ReactNode`） |
| `apps/web/src/components/hongbao/roster-dialog.tsx`，`roster-panel.tsx` | `roster-dialog` 把“加注”那一段传进 `RosterPanel`（`raises?`，和 `challengers`、`proof` 一样是可选的） |
| `apps/web/src/components/hongbao/draw-proof.tsx`，`apps/web/src/components/views/draw-data-view.tsx` | 3.10 |
| `apps/web/src/lib/live.ts`，`hongbao.ts`，`draw-check.ts`，`verify-draw.mjs` | 推送里的加注、读取的新字段、按版本号核对 |
| `apps/web/src/components/views/history-view.tsx`，`balance-view.tsx`，`balance-topup-view.tsx` | 3.6、3.7、3.2 的“回到刚才的红包” |
| `apps/web/src/components/hongbao-form/settings-sheet.tsx`，`form-state.ts`，`hongbao-form.tsx`，`step-stack.tsx` | 3.8，含 📝 的一行 |
| `apps/web/src/components/views/admin/admin-balance-settings.tsx`，`admin-audit.tsx`，`admin-balance.tsx` | 3.8 |
| `apps/web/src/components/help/fish-help.tsx` | 3.11 |
| `docs/redesign/05-hongbao.md`（§2、§3、§4、§7、§13），`07-pages.md`（§1 用词加“加注的人”、§3、§5、§10、§14），`draw-proof-design.md`，`balance-design.md` §14 | 和对应的代码同一次改 |

**小程序不跟着变**：小程序打包了 `hero.tsx`、`cover-data.tsx` 和 `roster-panel.tsx`，而它的接口表里没有加注，所以 3.1 那一行和“加注”那一段都只能由网站的页面传进去，小程序不传就没有。下一次打包小程序时不会多出点不开的按钮，也不用改接口表。

## 9 测试

| 文件 | 看什么 |
| --- | --- |
| `packages/contracts/test/raise.test.ts` | `raiseSplit`：之和等于 X、研究文档里的例子（65 加 13 变 78）、余数一样时靠前的先得、大数不丢精度；`raiseMinimum`；`replayQueue`；`raiseHash`、`drawSeedV3` 对固定的样例；`validateActivity` 的三句 |
| `apps/api/test/migration.test.ts` | 从 0079 的库升上来能过；`balance_entries` 的行、索引、触发器一个不少；旧的写法照常能写；旧代码保存 0054 以前开放的代码判定红包不被拦 |
| `apps/api/test/raise.test.ts` | 每种玩法的加金额、加名额：扣款、两条明细、锁定单、各份、合计 |
| | 不扣的：领完；提前结束；过了截止时间、`ended_at` 还空着；固定均分超过“最多扣”、少扣后不到 1 🐟、每份的数变了；平均每份的下限；固定均分 0.01 一份时加 99 份不行、100 份行；1000 份；10 笔和 100 笔；可用不够；两个开关各关一次；领取被暂停；定时开放的草稿；旧的没有队列的随机红包；红包作者给自己的代码判定、商户直发、三方积分红包加注 |
| | 谁能加：领取范围以外的人能加；“允许加注”开放后打开、再关上，关上后其他人不能、红包作者还能；模糊的红包只有红包作者能 |
| | 加注的人照常领一次；已经领过的不能再领新加的份；已经领走的份数额不变；加注以后领到新的数，领完照常结束 |
| | 同编号重发：成功以后分别把可用花光、让红包领完、凑满 10 笔、关开关，再发都回第一次的结果，只扣一次；内容不同被拒 |
| | 到期和提前结束，退回红包作者的数含其他人加的；保存红包不改 `total_count`；个人令牌不能加注、读不到 `/me/raises` |
| `apps/api/test/raise.test.ts`（直接写库） | 绕过服务写库，四种玩法都试：没有加注记录时锁定单不能变多、份不能改不能加、红包的合计不能动；只有加注记录没有明细时锁定单不能变多；同一笔加两次锁定单被拦；别的种类的明细不能带 `raise_id`；加注记录不能改不能删 |
| `apps/api/test/raise-draw.test.ts` | 加进奖池、加名额；截止、报满后不收；开奖金额之和等于新的奖池；名额超过报名上限时两种“发完奖池”的结果；没人报名、报名比名额少（开着和关着“发完奖池”）时剩下的连同其他人加的退回红包作者；证明是 v3，指纹对得上；没加注的开奖还是 v2，结果和现在的样例一字不差；加过注时写 v2 的计划被拦 |
| `apps/api/test/raise-proof.test.ts` | 拼手气、自定义随机：结束后 `/proof` 的数据用 `replayQueue` 重算，和各份、名单一致；进行中不公开秘密和填的各份金额 |
| `apps/api/test/raise-projection.test.ts`（新） | 加注以后 `/api/activities/:id`、`/api/hongbao/:id`、`/api/mini/hongbao`、个人令牌能读的几处、“我发的”，总额和份数都是新的；模糊时对外的 `raise`、`/raises`、推送、进行中的 `/proof` 里都没有数，红包作者自己读到全部；`raise.on` 跟着两个开关和红包状态变 |
| `apps/api/test/rank.test.ts` | 加注的钱被领走，全算红包作者的“发出”；加注的人的“发出”不变 |
| `apps/api/test/balance-consistency.test.ts` | 加注以后核对没有不一致；手工弄坏一条能查出来 |
| `apps/api/test/presentation-queries.test.ts` | 三个新读取走索引；4.5 那句改份的执行计划从清单出发、按主键找份；没人加注的红包，领取一轮的语句数和读行数与改之前相同；读一个正在领的🐟额红包只多一行 |
| `apps/api/test/live.test.ts` | 加注以后推送带 `raises`；小程序的连接收到加注以后的总额、份数，没有 `raises` |
| `scripts/test/verify-draw.test.ts`，样例 `draw-proof-raise.json`、`draw-proof-v3.json` | 验证脚本对加过注的队列和 v3 的开奖给出通过；改一个数给出不通过；不认识的版本给出“要用新版的验证脚本” |
| `scripts/test/mini-imports.test.ts`（新） | 从 `apps/mini/src` 顺着 import 走一遍，没有走到 `raise-*.tsx` 和 `lib/raise.ts`；`manifest.json` 里没有加注的接口 |
| `e2e/raise.spec.ts`（`e2e/support/app.ts` 加模拟） | 那一行的几种情况，含小红包皮、游客和网站开关关着；弹窗按玩法的框和提示；可用不够、去🐟额、转入到账后回到刚才的红包；确认、正在加注、成功后数变了；回答丢了写“没有收到结果”，再按发的是同一个编号；领完时的提示；加注名单的顺序和推送接上；“我发的”里的含加注；“我加注的”；更多设置里和模糊互相变灰、换了来源后保存不报错；📝 的一行；后台开关 |

## 10 先后

**第 1 步（四种玩法）**，里面按这个顺序做，每一段做完都能单独测。**第 7 段做完以前，哪里都不打开网站的“加注”开关，Stage 也一样**：核对的程序不认识加注时，加过注的红包会显示对不上。

1. contracts：`raise.ts` 的算法、类型和测试。
2. 迁移 0080、`schema.ts`、迁移测试、直接写库的测试。
3. 网站开关：设置的读写、后台、操作记录、`/me/balance/hongbao`；🐟额红包开关的说明。
4. “允许加注”：contracts 的检查、新建和保存、更多设置；顺手修保存时的 `total_count`。
5. 一笔加注（固定均分、拼手气、自定义金额）：服务、DO、路由、读取里的数（含红包信息、模糊）。
6. 限时开奖和 v3。
7. 证明：`/proof`、结束后公开各批的秘密、🎲 页、浏览器里的核对、验证脚本，都按版本号。
8. 列表、明细、“我发的”的数、后台核对、排行榜的测试。
9. 网页 · 红包页：那一行、弹窗、小消息、加注名单、小程序的检查；同一次改 05。
10. 网页 · 别的页：红包记录、🐟额明细、📝、回到刚才的红包；同一次改 07。
11. 帮助、其余文档；Stage 上跑迁移、部署、开开关走一遍。

**第 2 步（代码判定）**（2026-12-20）：

- **判定器声明**：`judge.js` 的 `meta` 写 `raise: true`，不写就不能加注。服务器按红包开放时的那一版判定（`raise-rules.ts` 的 `judgeRaiseStatement`）：声明了、协议第五版起、没暂停也没停用才收；红包页的 `raise.on` 也按它算。保存时“允许加注”开着而那一版没声明，回 `JUDGE_NOT_FOR_RAISES`。
- **只有加金额**，加名额按填错处理。锁定单、`raised_minor` 变多，`total_count`（第五版起是奖池的分数）跟着加同样的分；`reward_inventory` 不动，有人结算时才有份。
- **对得上的那一步**：锁定单剩下的要等于锁定的总数减去已经结算出去的份，不是没领的份之和。
- **判定器读到的**：`hongbao.total`、`unclaimed`、`remaining` 都含加注，`hongbao.raised` 是其中加注来的。参数不变。
- **先后**：一笔加注和一批判定在同一个红包的对象里排队，不会同时发生。加注的时间晚于上一次判定，判定的时间不早于上一笔加注，完整记录和重放按时间就能分出哪次判定时有哪几笔：记录里的 `hongbao.total` 是开放时的，`raises` 是每一笔 `{ at, amount }`。
- **给别的地方**：红包信息接口多 `raised`、`units.raised`，SDK 的 `hongbao` 多 `raised`；模糊的红包两处都是 `null`（它的 `pool` 也还是开放时的）。
- **开发包**：`tests.json` 的 `hongbao.raised`、步骤的 `raise`，写了要声明 `meta.raise`；`AGENTS.md` 的“加注”两节写明：每次都按这次拿到的数算；加没加过注，不能影响一个人能不能领、领多少。加注名单是公开的，联网的判定器和游戏服务器读得到，研究文档 1.1 这条线靠这里守住。
- **迁移 0082**：只重写两个触发器，`activity_raises_insert_guard` 放行声明过的代码判定红包的加金额，`activities_raise_guard` 让它的 `total_count` 按钱加。没有新表、新列，旧代码照常能跑。
- 矿洞夺宝先声明；揭棋、涂黄油要不要，一个个定。

## 11 待你确认

我自己定的，你不同意的告诉我：

1. **重建 `balance_entries`**，生产发布时要暂停几分钟（4.3、4.9）。不重建就加不了明细种类。
2. **打开过“加注”以后不退回旧版本**，要停就关开关（4.9）。
3. **每笔加注两条明细**，红包作者那一条只动锁定；红包作者的明细里不为其他人的加注加一行（3.7、4.3）。
4. **加注时当场把份改好**，不在领取时现算（4.5）。领取一句不改，代价是一笔加注最多改 1000 行。
5. **不动红包的版本号**（第 5 节）。
6. **入口是名单入口下面的一行**，左边“含加注…”，右边“加注”，不是分享那一列的第三个按钮，也不在红包皮上加标签（3.1）。
7. **先填再确认，两个弹窗**，那句“不能撤回…”写在确认弹窗里，只写一次（3.2、3.3）。
8. **小消息显示在那一行的位置**，4 秒，不另做浮层（3.4）。
9. **加注名单先加的在上**，照你给领取名单定的顺序，带“第几笔”（3.5）。
10. **“我加注的”一行一笔**，不按红包合并；加过注的人才有这个页签（3.6）。
11. **模糊的红包只有红包作者能加，对外不说加了多少**：只有谁、哪一种、什么时候（第 2 节）。另一种做法是模糊的红包谁都不能加，你自己也不行；我没选，因为你定了作者自己加注不看“允许加注”。
12. **“允许加注”和“模糊”互相变灰**（3.8）。
13. **网站的“加注”关着时，“允许加注”打不开**，红包页上也没有“加注”；🐟额红包的开关关着时也不能加注（第 2 节、3.1）。为了这个，读一个正在领的🐟额红包多读一行设置（4.8）。
14. **领取被暂停时不能加注**（第 2 节）。这时“加注”还在，提交时才说。
15. **固定均分**：加金额请求里带“最多扣”，到时份数多了就不扣、请对方再确认；加名额时每份变了也是（1.3）。每份很小时，1 🐟 的下限会要求一次加很多份（每份 0.01 要加 100 份）。
16. **限时开奖加名额不看报名上限**，和建红包时一样；超过的部分怎么处理写在弹窗里（3.2）。
17. **加注不看每份上限**（1.2）。
18. **旧的没有封存队列的随机红包不能加注**（第 0 节）。
19. **“回到刚才的红包”放在加注里做**（研究文档 1.10 第 9 条；开放转入的设计里没有这一条）：记在标签页里，只在转入已到账时出现（3.2）。
20. **红包里的数写 LDC，从🐟额扣的写 🐟**（第 3 节），因为红包皮上🐟额红包的数是 LDC。
21. **红包标题不跟着变**：默认标题里的“10 份”，加名额以后还是“10 份”（4.6）。
22. **限时开奖 v3 不改证明表的 `version` 列**，带加注指纹的就算 v3（4.7）。
23. **自定义金额加名额**：填的各份金额结束后才公开，封存值里带着它们（6.2）。
24. **核对时间的那一条只查一边**（6.2 最后一条）。
25. **以前复制走的验证脚本**验加过注的红包会说对不上，补不了（第 6 节）。
26. **个人令牌读不到“我加注的”**（第 7 节），第一版只给它们加注以后的数。
27. **提示的句子**（3.9）、弹窗和开关的句子（3.2–3.8）、帮助的两问（3.11），叫法“加注的人”。
28. **社区抽奖规则的原文我没读到**（4.9），生产打开“加注”以前要你读一遍。文案里没有用“下注”“押”“赢回”这类词。
