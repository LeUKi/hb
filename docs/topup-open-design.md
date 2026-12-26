# 开放转入（设计，2026-12-19）

状态：规则用户 2026-12-19 定了，见[调研](raise-research.md)第 2 节（原因、站长要知道的争议风险都在那里）。本文只写做法和文案。2026-12-20 已实现并上了生产。第 9 节是我自己定的几处，等你看。

## 0 说法

| 说法 | 意思 |
|---|---|
| 转入对所有人开放 | 网站设置“🐟额”组里的新开关，默认关。下面说它“开着”“关着” |
| 转入开关 | 原来那个“转入”总开关 |
| 开通的人 | 开通了🐟额 PLUS 的人 |
| 没开通的人 | 登录了、没开通🐟额 PLUS、也不是站长的人 |

## 1 谁能做什么

| | 关着（现在） | 开着 |
|---|---|---|
| 🐟额入口：头像菜单、指令框、`/me` 的🐟额一节、`/balance` | 开通的人、🐟额里有过记录的人、管理员 | 所有登录的人 |
| 新建转入 | 开通的人 | 所有登录的人（站长除外） |
| “转入”按钮和“转入🐟额”弹窗标题上的 PLUS 标记 | 有 | 没有 |
| PLUS 多出的几项（气泡、邀请接受页、帮助） | 有转入 | 没有转入 |
| 发红包“从哪发”出不出卡片 | 看有没有🐟额入口 | 人人都出（🐟额红包开关开着时） |

转入开关、每笔 1–2000 LDC、每人每小时 30 笔、站长不能转入这四条检查的代码不动，对没开通的人一样生效。

## 2 再关上

对没开通的人：

| | 再关上以后 |
|---|---|
| 新建转入 | 不能。回答还是原来那句“开通🐟额 PLUS 才能转入。” |
| 已经建的转入 | 照常。首次下单后 10 分钟内还能“去 Credit 站确认”；查单和到账从来不看资格 |
| 同一次转入重发（请求编号相同，回答丢了以后重试） | 回的还是那一笔，不因为关上而被拒（第 5 节第 4 条） |
| 🐟额入口 | 建过转入（没付的也算）、有 🐟 或有别的记录的人还在；什么记录都没有的人没有了 |
| 手里的 🐟、转出、用🐟额发红包 | 不受影响 |

正开着“转入🐟额”弹窗的人按下确认，会看到上面那句话；页面下一次读取后，“转入”按钮消失。

## 3 各处的样子和文案

### 3.1 网站设置

“🐟额”组里，紧接在“转入”开关下面加一项：

| | |
|---|---|
| 名称 | 转入对所有人开放 |
| 说明 | 关着时只有开通🐟额 PLUS 的人能转入。打开后，登录的人都能转入。 |

- 和这一组别的开关一样：改了要点“保存🐟额设置”，有版本号，别处先存了会提示。打开时不另外弹确认。
- 操作记录里写“转入对所有人开放 关 → 开”。

### 3.2 🐟额页 `/balance`

标题行的转入按钮：

| 这个人 | 转入开关 | 关着（现在） | 开着 |
|---|---|---|---|
| 开通的人 | 开 | “转入”，带 PLUS 标记 | “转入”，不带标记 |
| 开通的人 | 关 | “转入暂停”（不可按），带标记 | “转入暂停”，不带标记 |
| 没开通的人 | 开 | 没有这个按钮 | “转入”，不带标记 |
| 没开通的人 | 关 | 没有这个按钮 | “转入暂停”，不带标记 |
| 站长 | — | “补加”“扣回” | 不变 |

- 弹窗标题“转入🐟额”：关着时后面有 PLUS 标记，开着时没有。弹窗里别的都不变。
- “转账”按钮、“转账”弹窗、“开放接口密钥”上的 PLUS 标记不变。
- 没开通、也没有记录的人直接打开 `/balance`：关着时还是“还没有🐟额。受邀开通🐟额 PLUS，或者领到🐟额红包、收到转账后就有了。”；开着时是正常的🐟额页，可用 0.00，明细写“还没有明细”。

### 3.3 PLUS 气泡（🐟额页和“我的打赏”页标题旁）

| | 关着（现在） | 开着 |
|---|---|---|
| 第一组（开通的人看到“人人都有”，没开通的人看到“你现在能”） | 收、发红包、转出、打赏卡 | 收、发红包、**转入**、转出、打赏卡 |
| 第二组，开通的人（“PLUS 多出”） | 转入、转账、开放接口、三方积分、代码判定红包、打赏卡、🐟额打赏、邀请 | 去掉转入，剩 7 项 |
| 第二组，没开通的人（“开通后多出”） | 8 行乱码 | 7 行乱码 |
| 站长 | 第二组第一项是“补加和扣回” | 两组都不变 |

挪过去的那一行一字不改：“转入　把 Credit 的 LDC 转进🐟额”，放在“发红包”和“转出”之间。

### 3.4 邀请接受页 `/invite/<编号>`

- “开通后多出：”下面的几项和气泡第二组一样，开着时没有转入。
- 别的不变，包括“转入在 Credit 站收银台确认，流转费（x%）全部由 Credit 站收取，本站没有任何收益；转出会自动发回你的 Credit 账户。”这一句。
- 邀请弹窗（“邀请开通🐟额 PLUS”）不列这几项，不用改。

### 3.5 发红包“从哪发”

代码不用改。出不出卡片看的是这个人有没有🐟额入口（[07](redesign/07-pages.md) 第 5 节“发多少”），开着时人人都有。可用不够时，🐟额那一行照旧写“🐟额里没有可用的🐟”或“可用只有 x 🐟，不够发这个红包”，按钮“去🐟额”；到了🐟额页就有“转入”。

### 3.6 帮助 `/help/fish`

关着时一字不改。开着时（按登录的人读到的开关；游客读不到，2026-12-24 起看到的是开着时的样子，以前是关着时的）：

| 位置 | 关着（现在） | 开着 |
|---|---|---|
| “🐟额是什么？”第一段 | 存在红包站、由本站托管的 LDC，单位是 🐟，1 🐟 = 1 LDC。受邀开通🐟额 PLUS，或者领到🐟额红包、收到转账或打赏后，就有了🐟额。 | 存在红包站、由本站托管的 LDC，单位是 🐟，1 🐟 = 1 LDC。登录后就有🐟额：可以从自己的 Credit 账户转入，领到的🐟额红包、收到的转账和打赏也存在这里。 |
| “怎么转入？”（`q-topup`）在哪 | 在“转入和转账”一章，只有开通的人看得到 | 挪到“🐟额”一章，排在“可用、转出中、发出未领各是什么？”后面，人人看得到。答案不变 |
| “转入和转账”一章 | 章名“转入和转账”，说明“开通🐟额 PLUS 才能用。” | 章名“转账”，说明不变，剩下转账、对方的收银台、开放接口三问；还是只有开通的人看得到 |
| “🐟额 PLUS 能做什么？”（开通的人看到的） | 人人都能领🐟额红包、收转账、用🐟额发红包和转出。开通🐟额 PLUS 后多出这些：（第一项是转入） | 人人都能转入、领🐟额红包、收转账、用🐟额发红包和转出。开通🐟额 PLUS 后多出这些：（没有转入那一项） |
| 页面标题下的说明，开通的人 | 转出、邀请、转入和转账。 | 转入、转出、邀请和转账。 |
| 页面标题下的说明，没开通的人 | 转出、受邀开通。 | 转入、转出、受邀开通。 |

问题的编号（`q-what`、`q-topup`、`q-plus`）和章的编号（`transfer`）不变，原来的链接都还能用；`help-questions.ts` 不用改。

### 3.7 网站管理 · 🐟额

- 转入详情的“邀请人”一行：这笔转入的人没开通 PLUS 时写“没有开通🐟额 PLUS”（现在写“—”）。站长看一笔转入时，分得清它是不是靠这个开关进来的。
- “开通的人”列表、用户详情、概览都不变。

## 4 数据

- **迁移 0079**（`apps/api/migrations/0079_topup_open.sql`）：`balance_settings` 加一列，别的都不动。

  ```sql
  ALTER TABLE `balance_settings` ADD `topup_open_enabled` integer DEFAULT false NOT NULL;
  ```

- 不重建表，不动任何触发器，不改任何一行：原来那一行设置的新列是 0（关着）。`balance_settings` 上没有触发器；`balance_topups` 的三个触发器（`balance_topups_identity_immutable`、`balance_topups_credited_final`、`balance_topups_permanent`）都不看资格，数据库里没有“只有开通的人能转入”这条约束，资格只在 `createTopup` 里查。
- `balance_members`（开通的人）不动：开着时没开通的人转入，不往里面写。
- 设置的改动记录（`balance_setting_changes`）里的快照多一项 `topupOpenEnabled`；以前的记录没有这一项，操作记录照旧只比两边都有的项。
- **读行数**：新加的读取只有一处，并在原来那条语句里：`EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND topup_open_enabled=1)`，按主键读一行。没有新的索引，没有新的定时读取。
- **发布**：先跑迁移、再部署，不用暂停业务。旧代码读写设置时都写明了列名，多一列不影响它；新代码在迁移之前会读不到这一列。

## 5 接口

没有新接口，没有新的错误码，没有新的实时推送。

1. **设置**（`GET` / `PATCH /api/admin/balance/settings`）：多一项 `topupOpenEnabled`（布尔，`PATCH` 里不带就保持原样，同 `creditVerifyEnabled`）。
2. **资格**（`balanceAccessFor`，`apps/api/src/balance/settings.ts`）：在原来那条语句里多读一项开关，返回值多一项 `topupOpen`：

   | 返回 | 现在 | 改成 |
   |---|---|---|
   | `entry` | 账号有效，而且（开通了，或有记录，或是管理员） | 再加一种：开关开着 |
   | `topup` | 开通了 | 开通了，或开关开着（账号有效） |
   | `topupOpen` | — | 开关开着 |
   | `invite` | 不变 | 不变 |

   用它的地方都不用改写法：`requireBalanceEntry`（`GET /api/me/balance`、`POST /api/me/balance/topups/check-open`、新建转出）、`createTopup`、会话。
3. **会话**（`GET /api/session`）：`user.balance` 跟着 `entry` 变；`user` 里多一项 `balanceTopupOpen`（布尔，开关开着）。帮助页按它换文案。开着的页面在窗口重新得到焦点时会重读会话（原来就有），不加轮询。
4. **新建转入**（`POST /api/me/balance/topups`，`createTopup`）：资格那一句不改（没资格还是 403 `BALANCE_NOT_INVITED`“开通🐟额 PLUS 才能转入。”）。只调一下先后：先按请求编号找有没有建过，找到就照原来的回答；没找到再查资格。这样第 2 节“同一次转入重发”才成立。开通的人不受影响；PLUS 被站长取消以后（2026-12-27 起可以），取消前下的那一次重发也照原来的回答。
5. **🐟额页**（`GET /api/me/balance`）：`access.topup` 跟着变；`plus` 里多一项 `topupOpen`，`plus.features` 和 `plus.featureCount` 开着时不算转入。“我的打赏”（`GET /api/me/tips`）的 `plus` 同样。
6. **邀请接受页**（`GET /api/invites/:token`）：`features` 开着时不含转入。
7. **操作记录**（`GET /api/admin/audit`）：🐟额设置的前后两边多一项 `topupOpenEnabled`。顺手补上 `creditVerifyEnabled`：0078 加开关时漏了这里，现在开关“验证 LINUX DO Credit 账户”在操作记录里显示成“没有改动”。

### 5.1 哪些地方在看“开没开通”

决定转入或🐟额入口的，全部在这里：

| 在哪 | 看什么 | 改不改 |
|---|---|---|
| `api/balance/settings.ts` `balanceAccessFor` | 开通、记录、管理员 | 改（上面第 2 条） |
| `api/balance/settings.ts` `requireBalanceEntry` | `entry` | 不改写法，跟着变 |
| `api/balance/topups.ts` `createTopup` | `topup` | 判断不改，调先后（第 4 条） |
| `api/auth/oauth.ts` `/session` | `entry` → `user.balance` | 跟着变，多一项 `balanceTopupOpen` |
| `api/balance/routes.ts` `GET /me/balance` | `access.topup` | 跟着变 |
| `api/balance/plus-features.ts` `plusFeatures` | PLUS 多出里的转入 | 改：多一个参数 `topupOpen` |
| `api/balance/plus.ts` `plusOf` | 气泡的两组 | 改：多返回 `topupOpen` |
| `api/balance/invites.ts` `readInvite` | 接受页的几项 | 改：把开关传给 `plusFeatures` |
| `web/lib/commands.ts` `featuresOf`（头像菜单 `account-card.tsx`、指令框 `omnibox.tsx`） | `user.balance` | 不改 |
| `web/components/views/me-view.tsx` | `user.balance` | 不改 |
| `web/components/hongbao-form/fields.tsx` `FundingChoice` | `user.balance` | 不改 |
| `web/components/views/balance-view.tsx` | `access.topup`（有没有按钮）、PLUS 标记 | 标记改，按钮不改 |
| `web/components/balance/plus.tsx` `PlusPanel` | 第一组的几项 | 改 |
| `web/components/views/invite-view.tsx` | 接口给的 `features` | 不改 |
| `web/components/help/fish-help.tsx` | `user.balancePlus` | 改：再看 `user.balanceTopupOpen` |

不动的：

- `transferAccess`（`api/balance/transfers.ts`）和用它的地方：转账、对方的收银台、开放接口密钥和 `/api/open`、三方积分、🐟额打赏和打赏卡张数、判定器额度、会话里的 `balancePlus`（入口那一行的金色 🐟 和 PLUS 标签）。这些还是 PLUS 的。
- 邀请（`requireInviter`）：还是开通的人和管理员。
- 社区小程序（`apps/mini`）和 `/api/mini`：没有转入，也不看 PLUS，不用出新版本。
- 开放接口（`/api/open`）：没有转入。
- 个人令牌：能读 `GET /api/me/balance`，开着时没开通的人的令牌也读得到自己的🐟额；令牌不能新建转入（原来就不能）。

## 6 网页

| 文件 | 改什么 |
|---|---|
| `components/views/admin/admin-balance-settings.tsx` | 新开关（3.1） |
| `components/views/admin/admin-audit.tsx` | `balanceLabels` 加“转入对所有人开放” |
| `components/views/admin/admin-balance.tsx` | 转入详情的“邀请人”（3.7） |
| `components/balance/plus.tsx` | `PlusInfo` 加 `topupOpen`；第一组在开着、不是站长时多一行转入（3.3） |
| `components/views/balance-view.tsx` | 转入按钮和 `TopupDialog` 标题上的 `PlusBadge` 只在关着时出现（3.2） |
| `components/help/fish-help.tsx` | 3.6 |

别的页面（头像菜单、指令框、`/me`、发红包表单、邀请接受页）靠接口给的值，不改代码。网页还是一个包。

## 7 测试

**接口**（`apps/api/test/balance.test.ts` 里新加一组“转入对所有人开放”，用那里现成的假 Credit）：

- 默认关：设置读出来是 `false`；没开通的人会话里 `balance`、`balanceTopupOpen` 都是 `false`，`/me/balance` 是 404，新建转入是 403 `BALANCE_NOT_INVITED`。
- 管理员打开：版本加一，操作记录前后是 `false` → `true`；不是管理员改不了。
- 开着：
  - 没开通、没记录的人：会话 `balance: true`、`balancePlus: false`、`balanceTopupOpen: true`；`/me/balance` 是 200，`access` 是 `topup: true`、`invite: false`、`transfer: false`，`plus.topupOpen: true`、`plus.features: null`、`plus.featureCount: 7`。
  - 这个人新建转入拿到收银台地址，假 Credit 付款后查单到账，可用增加；`balance_members` 里没有他；管理员看这笔转入的详情，`member` 是 `null`。
  - 限制照旧：0.99 和 2000.01 是 400，一小时第 31 笔是 429，转入开关关着是“转入暂停”，站长是 403 `BALANCE_SELF`。
  - 开通的人：`plus.features` 里没有“转入”，`featureCount` 是 7；站长的 `features` 第一项还是“补加和扣回”。
  - 邀请接受页的 `features` 没有“转入”；关着时有。
- 再关上：这个人新建转入是 403；关之前建的那一笔还能 `pay`、付款后 `check` 到账；同一个请求编号重发，回的是原来那一笔；会话 `balance` 还是 `true`，`/me/balance` 是 200、`access.topup: false`；转出照常。
- 读行数：`/session` 里资格那条语句的执行计划没有整表扫描。

关着时的旧测试一条不改：`balance.test.ts` 的“is for invited people”“refuses what it should”、`balance-withdrawals.test.ts` 的 `BALANCE_NOT_OPEN`、`balance-transfers.test.ts` 的 `featureCount: 8`。

**e2e**（接口是模拟的，一共加三条）：

- `e2e/balance.spec.ts`：开着、没开通的人——头像菜单里有🐟额；🐟额页有“转入”，按钮和弹窗标题上没有 PLUS；气泡“你现在能”里有转入。关着的那条旧测试补一句：开通的人的“转入”按钮上有 PLUS。
- `e2e/help.spec.ts`：开着、没开通的人打开 `/help/fish`——“怎么转入？”在“🐟额”一章里，“🐟额是什么？”写“登录后就有🐟额”，没有“转账”一章。
- `e2e/admin-settings.spec.ts`：网站设置里有“转入对所有人开放”和它的说明，打开后保存，发出去的内容带 `topupOpenEnabled: true`。
- `e2e/full-app/balance.flow.ts` 第 38 行按名字“转入”找开关，新开关的名字里也有“转入”，会找到两个：改成精确匹配（`exact: true`）。
- `e2e/support/app.ts` 的 `MockUser` 加 `balanceTopupOpen`。

**Stage**：Stage 不连 Credit，下单一律回“这个环境不能转入。”（503），这一步在资格后面。所以 Stage 上能看的是：没开通的人从没有入口变成有入口和“转入”按钮，按下确认从 403 变成 503；真的转入到账只在接口测试里测。

## 8 先后

每一步单独能测，前一步不依赖后一步。

1. **设置项**：迁移 0079、`schema.ts`、contracts、设置的读写和快照、网站设置的开关、操作记录。做完开关能存、能在操作记录里看到，但还不起作用。
2. **资格**：`balanceAccessFor`、会话、`createTopup` 的先后、`plusFeatures`、`plusOf`、`readInvite`，和接口测试。做完没开通的人就能转入、有入口；🐟额页上按钮已经出现，只是还带着 PLUS 标记。
3. **🐟额页和气泡**：`plus.tsx`、`balance-view.tsx`。
4. **帮助**：`fish-help.tsx`。
5. **网站管理的转入详情、e2e、文档**：[07](redesign/07-pages.md) 第 10 节的网站设置和转入详情、第 14 节的入口和按钮，[🐟额设计](balance-design.md)第 13 节开头加一句指到本文，[帮助中心](help-center-design.md)第 4.4 节。
6. **Stage**：跑迁移、部署、打开开关看一遍（第 7 节）。生产上线后开关是关的，由你打开。

## 9 待你确认

规则之外，我自己定的：

1. **名字**：数据库列 `topup_open_enabled`，设置项 `topupOpenEnabled`，会话 `user.balanceTopupOpen`，🐟额页 `plus.topupOpen`。
2. **会话里多一项 `balanceTopupOpen`**。帮助页要知道开关的状态才能换文案，帮助页只读会话。它和已有的 `balance`、`balancePlus` 是同一类（这个人的🐟额能做什么），和资格在同一条语句里读出来，不多一次读取。另一种做法是加一个公开的站点设置接口，帮助页多读一次。
3. **游客看到的帮助是关着时的样子**。游客的会话不读数据库，我没有为这个给它加一次读取。登录后就换成对的。
4. **帮助页的改法**（3.6）：“怎么转入？”挪到“🐟额”一章，原来那一章改名“转账”；几句文案是我起草的。
5. **帮助中心首页卡片和链接预览上的“转出、受邀开通”不改**：这两处是写死的，读不到开关，这句在两种状态下都没错。发红包帮助里“🐟额里有可用的，可以直接从🐟额发”也不改。（2026-12-24 都改了：开关已经打开，两处写“转入、转出、受邀开通”，发红包帮助写可用不够时先转入。）
6. **气泡第一组里转入放在“发红包”和“转出”之间**；站长的气泡不变（他不能转入，他那一项本来就是“补加和扣回”）。
7. **邀请接受页那句“转入在 Credit 站收银台确认……”留着**：开着时转入不在“开通后多出”里了，但这句讲的是 🐟 怎么进出，仍然对。
8. **同一次转入重发先认原来那一笔**（第 5 节第 4 条）：只调了两段代码的先后。不调的话，回答丢了、这时开关刚好关上，重试会被拒，要去明细里找那一笔。
9. **转入详情的“邀请人”写“没有开通🐟额 PLUS”**（3.7）：调研里没提，一行文案。
10. **顺手补上操作记录里漏掉的“验证 LINUX DO Credit 账户”**（第 5 节第 7 条）：改的是同一个函数。
11. **打开开关不另外弹确认**，说明也只写定下的那两句，不加争议风险的提醒。
12. **`/me/balance` 的 `access.topup` 对站长在开着时也是 `true`**：页面先看是不是站长（显示补加、扣回），新建转入照旧回“Credit 站不能给自己的应用付款，站长的账号不能转入。”，所以没有为他单独排除。
13. **迁移不用暂停业务**，先迁移再部署（第 4 节）。
