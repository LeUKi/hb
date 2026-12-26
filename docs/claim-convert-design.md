# 发放失败转入🐟额

第 13 节各步已经写好并上了生产（2026-12-20）；小程序的文案跟下一个送审版本。

2026-12-19 起草，12-20 按两轮检查改定。规则和理由在 [加注、开放转入、发放失败转入🐟额](raise-research.md) 第 3 节，用户已定，这里不重复；本文只写怎么落地：数据、付款怎么记、接口、每个页面的文案、测试和先后。我自己定的都列在第 14 节。

迁移号 0081：0079 是开放转入（已写好），0080 是加注。本文引用的行号以 `968659ca` 加上工作区里的 0079 为准。

## 0 一句话

Credit 站回“找不到收款人”的那一笔（下称**原付款**）留着不动，标成“已被替换”；同一笔领取再建一笔付款（**转入付款**），由作者的商户发给站长的 Credit 账户，面额不变；Credit 站确认以后，给领取者记🐟。一笔领取任何时候只有一笔**当前付款**：没转入时是原付款，转入后是转入付款。

## 1 落地时补的规则

研究稿 3.4 没说到、实现必须有答案的几条：

| 情形 | 怎么办 |
| --- | --- |
| 🐟算出来是 0（费率 50% 时的 0.01 LDC） | 不提供转入，照旧走重新发送，到期发放失败 |
| 15 分钟到了、或重新发送再次被拒 | 由每 5 分钟的付款任务自动转入（最多晚 5 分钟）；这几分钟结果卡写“正在转入🐟额”，不给按钮 |
| 站长的开关中途关掉 | 不再新建转入：按钮消失，到期的照旧发放失败。已经建了的转入照常发完、照常记🐟 |
| 费率中途改了 | 已建的转入按建的时候的费率；没建的按新的。按下按钮时到账数量和看到的不一样，拒绝并让领取者重新确认 |
| 领取者的账号已停用 | 不转，到期发放失败 |
| 作者换了商户的 Client ID | 转入付款用商户当前的 Client ID（它是一笔新付款，不受“原单只能用原应用发”的限制） |
| 转入付款被 Credit 站明确拒绝 | 见下表 |
| 发送超时过一次、后来才被明确拒绝 | 再查一次单，没有订单就停下来，和第一次发送就被拒一样：给领取者的照样可以选，转入付款照样由付款任务结束，都不再占着作者的商户。以前这种付款一直停在“结果核对中”，后面的奖励都发不出去；没开这一项的红包也一起修好 |
| 没有平台应用 | 开关可以存，但不转；开关下面写明 |
| 定时开放、还没到点的红包 | 和开放后一样：能打开，不能关；要关先取消定时 |
| 用个人令牌领的 | 按钮和“重新发送”一样只在红包站；不来按的，到期自动转入 |

转入付款被拒的原因一共四种，Credit 站都没有建单，钱没有动：

| Credit 站的回答 | 怎么办 |
| --- | --- |
| 找不到收款人（站长的 Credit 账户有问题） | 下一次付款任务结束为发放失败，不等 15 分钟 |
| 不能转账给自己（作者的商户其实开在站长的 Credit 账户里） | 同上 |
| 金额不对 | 同上 |
| 支付配置不存在 | 不结束。和别的奖励一样停在“发放异常”，作者把商户换成另一个 Client ID 后自动继续（`identity.ts` 现有的修复；只换密钥不会继续） |

## 2 状态

标签由一个函数给：`payoutLabel(payment)`（`apps/web/src/lib/payment-display.ts`），领取者、作者、站长的页面都用它，按顺序取第一条成立的：

| 条件 | 标签 | 颜色 |
| --- | --- | --- |
| 这一行是被转入付款替换的原付款 | 已改为转入🐟额 | 灰 |
| 转入记录 `done` | 已转入🐟额 | 绿 |
| 等着自动转入；或转入记录 `sending`，并且付款不是“发放异常”或“发放失败” | 正在转入🐟额 | 琥珀 |
| `attention`，原因是找不到收款人，还在能重新发送的时间里（有 `resendUntil`） | 待重新发送 | 琥珀 |
| 其余 | `PAYMENT_LABELS` | 照旧 |

“待重新发送”是 [奖励发放](payout-stop-design.md) 第 2、3 节 2026-11-16 就定了的，代码里一直没有，这几分钟写的是红色的“发放异常”；这次一起落地，红包没开这一项也是这样写。

### 2.1 领取者（结果卡、我参与的、社区小程序）

| 情形 | 状态标签 | 说明和按钮 |
| --- | --- | --- |
| 被拒 15 分钟内，可以转入 | 待重新发送 | 提示块，三个按钮，见 8.2 |
| 被拒 15 分钟内，不能转入（作者没开、站长关了、🐟为 0） | 待重新发送 | 现有的提示块，只有重新发送 |
| 已重新发送，还没结果 | 结果核对中 / 发放中 | 现有的一句 |
| 期限到了或再次被拒，等付款任务自动转入 | 正在转入🐟额 | LINUX DO Credit 站未找到你的账户，系统将在几分钟内把这份奖励转入你的🐟额。 |
| 转入付款在排队、发送、核对，或刚被拒、等付款任务结束它 | 正在转入🐟额 | 18.80 LDC 正在转入你的🐟额，LINUX DO Credit 站确认后到账 15.98 🐟。 |
| 转入付款因每日额度、余额不足停着 | 正在转入🐟额 | 现有的两句（`quotaNote`、`fundsWaitNote`） |
| 转入付款等作者更新密钥 | 正在转入🐟额 | 现有的一句（`paymentReason("credentials")`） |
| 转入付款停住，要作者处理（支付配置、订单冲突） | 发放异常 | 现有的一句：发放已暂停，等待红包作者处理。 |
| 🐟已记 | 已转入🐟额 | 18.80 LDC，转入🐟额 15.98 🐟　查看🐟额 › |
| 转入付款按余额不足 3 天、超额度两天的规则终止 | 发放失败 | 现有的两句（`failedPaymentNote`） |
| 转入付款被 Credit 站拒绝，已结束 | 发放失败 | 系统未能把这份奖励转入🐟额，本次奖励发放已终止。 |

大字金额始终是面额（+18.80 LDC）；发放失败时照现在用灰色。

### 2.2 作者和站长（付款记录、一个红包的付款、付款详情、后台付款）

| 情形 | 在付款记录里 | 标签 | 详情标题 | “经过”（前面的步骤照旧） |
| --- | --- | --- | --- | --- |
| 原付款停着，红包开了这一项 | 一行，原因见 8.4 | 待重新发送 | 付给 某某 | 等领取者选择：14:32 前可以重新发送一次或转入🐟额，逾期自动转入 |
| 原付款已被转入付款替换 | 不列，从转入付款的详情点得开 | 已改为转入🐟额 | 付给 某某 | 最后一步“改为转入对方的🐟额”（完成），说明是怎么开始的：领取者选择 / 15 分钟内没有选择 / 重新发送后仍未找到账户 |
| 转入付款在路上 | 一行，“转入 @某某 的🐟额” | 正在转入🐟额 | 转入 某某 的🐟额 | 第一步“改为转入🐟额，创建付款”：18.80 LDC 由你的商户发给站长的 Credit 账户；之后是现有的“发给 LDC”“发放暂停”“结果核对中” |
| 转入付款停住，要作者处理 | 同上，后面接原因 | 发放异常 | 同上 | 现有的“发放已暂停” |
| 🐟已记 | 一行，算已发放 | 已转入🐟额 | 同上 | 最后一步“已转入🐟额”：查单确认到账，系统已给对方记 15.98 🐟 |
| 转入付款终止 | 一行 | 发放失败 | 同上 | 最后一步“发放失败”，原因见 8.4 |
| 作者就是站长 | 原付款留在列表里，“转入 @某某 的🐟额”，算已发放 | 已转入🐟额 | 转入 某某 的🐟额 | 最后一步“已转入🐟额”：你是站长，不经过 Credit 站，系统已直接给对方记 15.98 🐟 |

头像和名字始终是领取者（取自 `claims.user_id`），不是站长。后台看同一张表，“你的商户”写成“红包作者的商户”，“你是站长”写成“红包作者是站长”。

### 2.3 数据上的状态

| 对象 | 状态 | 含义 |
| --- | --- | --- |
| 原付款 `payment_tasks` | `attention` + `send_block_reason='recipient'` | 找不到收款人，停着 |
| 原付款 | `failed` + `reason='converted'` + `superseded_at` 有值 | 已被替换。钱没付出去 |
| 转入记录 `claim_conversions` | `sending` | 转入付款还没有结果 |
| 转入记录 | `done` | Credit 站已确认，🐟已记（作者是站长时一建就是 `done`） |
| 转入记录 | `failed` | 转入付款终止了，没有记🐟 |
| 转入付款 `payment_tasks`（`conversion_id` 有值） | 和任何一笔奖励的付款一样 | 排队、暂停、核对、已确认、终止 |

## 3 钱和🐟

- **算法**：`quoteConversion(percent, amountMinor)`，放在 `packages/contracts/src/balance.ts`，直接用现有的 `quoteTopup(percent, { debitMinor: amountMinor })`：`feeMinor = floor((amountMinor × percent + 50) / 100)`，`creditMinor = amountMinor − feeMinor`。和转入、Credit 站是同一个公式。
- **“确认”是什么**：转入付款这一行 `status='confirmed'`。这个状态只在付款周期拿到 Credit 站的分发回复或查单结果、并且和这笔付款对得上时才写（真实付款在 `recovery.ts` 的 `finishAttempt`，模拟在 `scheduler.ts`）。🐟只在它已经写下以后记，由触发器保证（5.1）。
- **记到哪**：`balance_entries` 一行，`kind='hongbao'`，`claim_id` 是这笔领取，`lock_id` 放转入记录的 id，`available_delta_minor = credit_minor`，`created_at = credited_at`。`balance_entries_claim_hongbao_unique` 保证一笔领取只记一次；账户行由 `balance_entries_apply` 自动建，🐟额入口随之出现（`balanceAccessFor` 看 `balance_accounts`）。
- **作者就是站长**（`activities.author_id` 等于平台应用的 `author_id`）：不建付款，同一批里建转入记录（`via='direct'`、`done`）、替换原付款、记🐟。
- **平台这边**：到账的 LDC 在站长的 Credit 账户，🐟计入代存合计；费率填得比 Credit 站实际收的低，差额由平台垫。

## 4 付款怎么记（选型）

三条路都对着现在的代码看过：

| 方案 | 要动什么 | 结论 |
| --- | --- | --- |
| A 借用 `acceptance` | 不用迁移 | 不行。验收付款只在本地开（`appEnv==='local'`、`LDC_NETWORK_MODE==='acceptance'`、只认一个 `LDC_ACCEPTANCE_ID`），不算普通付款：没有同单恢复、不能结束为 `failed`、重发要人工授权，也没有模拟模式。借用 `withdrawal` 同样不行：它必须由平台应用付、必须有一把🐟额的锁 |
| B 同一笔领取第二行 `source='claim'`，加可空的列 | `ALTER TABLE ADD COLUMN` 两列、换一个索引、重建 5 个触发器；`claimPaymentIdentitySql` 加一个分支；每个连 `payment_tasks` 的查询加“算哪一行”的条件 | **选这个** |
| C 重建 `payment_tasks`，加新的 `source` | 整表复制（约 2.4 万行）、13 个索引、全部触发器；凡是写着 `source='claim'` 的地方都要认新来源：`ordinaryPaymentSql`、`isOrdinaryPayment`、`claimMatchesTask`、余额不足终止、每日额度、Client ID 订正的触发器、`tellPaymentWatchers`、`liveWaiting`、三封发放私信 | 不选。漏一处，转入付款就会卡在作者商户的队头，后面的奖励都发不出去 |

选 B 的理由：转入付款就是一笔普通的奖励付款，只是收款人不同。留在 `source='claim'` 下面，排队、每日额度、余额不足 3 天终止、密钥失效等待、Client ID 订正、实况推送都**不用改就对**。和钱有关的地方失败时都是拒绝（触发器、发送前的身份核对）；会出错的只剩显示用的查询，错了是多显示一行，不是多付一笔。

还考虑过把原付款的收款人直接改成站长：不行，付款的身份列不可变（`payment_tasks_immutable_identity`），“同一业务号同一组参数”是不重复付款的根基。

**四个判断**，各只在 `apps/api/src/payments/current.ts` 定义一次：

| 函数 | 意思 | 谁用 |
| --- | --- | --- |
| `currentPaymentSql(p)`：`p.superseded_at IS NULL` | 这笔领取现在算数的那一行 | 按领取合计的：排行榜、“我的” |
| `originalPaymentSql(p)`：`p.conversion_id IS NULL` | 最初发给领取者本人的那一行 | 重新发送、能不能转入、按收款人找人 |
| `listedPaymentSql(p)`：`(p.superseded_at IS NULL OR EXISTS(SELECT 1 FROM claim_conversions v WHERE v.task_id=p.id AND v.via='direct'))` | 付款记录里要列的那一行。作者是站长时没有转入付款，原付款留着代表这一笔 | 付款记录、商户用量、分享图片、红包广场 |
| `listedStateSql(p)`：`CASE WHEN p.superseded_at IS NULL THEN p.status ELSE 'confirmed' END` | 要列的那一行算什么状态：被替换又要列的只有“作者是站长”，算已发放 | 同上，合计和筛选都按它 |

## 5 数据（迁移 0081 `0081_claim_convert.sql`）

`schema.ts` 改完用 `bun run db:generate`（在 `apps/api`）生成表、列和索引，触发器和带 CHECK 的那一列手写接在后面，和以前的迁移一样。

**和 0080 的先后**：0080 重建 `balance_entries` 和它的全部触发器，0081 又改其中一个（`balance_entries_hongbao_guard`）。后写的那一份必须以先写的为底、两边的条件都带上；**没有 0080 的文件以前，0081 不能上 Stage**。wrangler 按“没记过的文件”补跑，先跑了 0081、以后再补 0080，会把这个触发器改回不认转入的版本，每一笔转入都记不上🐟。CI 按文件名顺序跑，看不出来。5.2 里的触发器同理：以后的迁移再重建它们，要以 0081 的为底。

### 5.1 新表 `claim_conversions`

| 列 | 说明 |
| --- | --- |
| `id` | 主键 |
| `claim_id`、`activity_id`、`user_id` | 哪笔领取、哪个红包、领取者 |
| `task_id` | 被拒的原付款 |
| `via` | `payment`（作者的商户付给站长）/ `direct`（作者是站长，直接记） |
| `triggered_by` | `claimant`（领取者按的）/ `lapse`（15 分钟到了）/ `refused`（重新发送再次被拒） |
| `merchant_id`、`client_id`、`business_no` | 作者的商户、当时的 Client ID、转入付款的业务号（`direct` 也照填，只是没有付款用它） |
| `recipient_user_id`、`recipient_id`、`recipient_username` | 站长，和建的时候站长的 Credit 身份（模拟模式是 `simulation:` 加社区 id） |
| `amount_minor`、`fee_percent`、`fee_minor`、`credit_minor`、`settings_version` | 面额、费率、扣掉的、记入的🐟、当时的设置版本 |
| `status`、`failure_reason` | `sending` / `done` / `failed`；失败时抄转入付款的 `send_block_reason`（`funds`、`quota`、`recipient`、`self_payment`、`validation`） |
| `created_at`、`credited_at`、`failed_at`、`updated_at` | `updated_at` 在结束时就是结束的时间 |

约束：`via`、`triggered_by`、`status` 的取值；`amount_minor > 0 AND credit_minor > 0 AND fee_minor >= 0 AND amount_minor = credit_minor + fee_minor AND fee_percent BETWEEN 0 AND 50`；`(status='done') = (credited_at IS NOT NULL)`；`(status='failed') = (failed_at IS NOT NULL)`。

索引：`claim_conversions_claim_unique (claim_id)` 唯一；`claim_conversions_task_unique (task_id)` 唯一；`claim_conversions_user_credited_idx (user_id, credited_at, id) WHERE status='done'`（明细）；`claim_conversions_status_time_idx (status, updated_at)`（兜底结算、补发私信、后台计数三处都用它）。

触发器：

- `claim_conversions_insert_valid`（BEFORE INSERT）。不满足就 `RAISE(ABORT, 'claim conversion is invalid')`：
  - `task_id` 是这笔领取的原付款，而且此刻还停着：`source='claim'`、`conversion_id IS NULL`、`superseded_at IS NULL`、`status='attention'`、`send_block_reason='recipient'`、`unknown_outcome=0`、`external_order_id`、`order_observed_at`、`send_acknowledged_at` 都是空，没有未结束的 `payment_attempts`，`amount_minor`、`merchant_id` 和本行相同；
  - 领取的 `user_id`、`activity_id` 和本行相同；红包 `convert_to_balance=1`、`reward_type='ldc'`、`funding='merchant'`、`merchant_id` 相同、`author_id != claims.user_id`；
  - `recipient_user_id` 是当前平台应用的作者（`merchants.kind='platform' AND usage_status='current'`），`recipient_username` 是他现在的用户名，`recipient_id` 是他的社区 id 或 `'simulation:' ||` 社区 id；
  - `via='payment'` 时红包作者不是站长、`status='sending'`；`via='direct'` 时红包作者就是站长、`status='done'`。
- `claim_conversions_status_final`（BEFORE UPDATE）。除 `status`、`failure_reason`、`credited_at`、`failed_at`、`updated_at` 外都不可变；已经 `done` 或 `failed` 的不能再改；改成 `done` 要求它的转入付款（`payment_tasks.conversion_id = id`）已经 `confirmed`；改成 `failed` 要求那笔付款已经 `failed`。
- `claim_conversions_permanent`（BEFORE DELETE）：不许删。

### 5.2 `payment_tasks`

```sql
ALTER TABLE payment_tasks ADD conversion_id text REFERENCES claim_conversions(id);
ALTER TABLE payment_tasks ADD superseded_at integer;
CREATE UNIQUE INDEX payment_tasks_claim_current_unique ON payment_tasks (claim_id) WHERE superseded_at IS NULL;
CREATE INDEX payment_tasks_claim_idx ON payment_tasks (claim_id);
CREATE UNIQUE INDEX payment_tasks_conversion_unique ON payment_tasks (conversion_id) WHERE conversion_id IS NOT NULL;
DROP INDEX payment_tasks_claim_unique;
```

- 两列都可空、没有默认值：`ADD COLUMN` 只改表定义，不动数据行。
- **为什么是三个索引**。SQLite 只在查询条件能推出索引的 `WHERE` 时才用部分索引。只留部分唯一索引，`claim_id = ?` 这样的查询会变成全表扫描，所以要有普通的 `payment_tasks_claim_idx`。带 `superseded_at IS NULL` 的（`claimJoins`）走部分唯一索引，估算和今天一样是 1 行；带 `listedPaymentSql` 的推不出那个条件，走普通索引。普通索引没有统计信息时估成 10 行，连接顺序可能翻过来，所以“一个红包的付款”那几条照 `scopeSql` 的写法在 `merchant_id` 前加 `+`，固定从领取找付款。
- 先建后删，中间没有无索引的时刻。新建两个全量索引各读写约 2.4 万行，一秒以内。
- `schema.ts` 里两张表互相引用，`references` 的回调要标 `(): AnySQLiteColumn`。

重建的触发器（现行定义的位置 → 改什么）：

| 触发器 | 现行定义 | 改动 |
| --- | --- | --- |
| `payment_tasks_no_replace` | 0030 第 229 行 | `OR claim_id=NEW.claim_id` 换成 `OR (NEW.conversion_id IS NULL AND claim_id=NEW.claim_id) OR conversion_id=NEW.conversion_id`：原付款一笔领取只能有一行，转入付款一条转入记录只能有一行 |
| `payment_tasks_immutable_identity` | 0030 第 208 行 | 加 `OR OLD.conversion_id IS NOT NEW.conversion_id` |
| `payment_tasks_insert_consistency` | 0042 第 82 行 | 加两条，见下 |
| `payment_claim_policy_insert` | 0078 第 26 行 | `source='claim'` 那一支里“收款人是领取者本人”的 `NOT EXISTS` 只对 `NEW.conversion_id IS NULL` 的行要求；`conversion_id` 有值的行改为对着转入记录核对，见下。`withdrawal` 一支原样 |
| `payment_tasks_real_evidence_sticky` | 0076 第 22 行 | 允许结束为 `failed` 的几支后面加一支，见下：现在只放行 `recipient`、`funds`、`quota`，转入付款被回“不能转账给自己”“金额不对”就永远结束不了 |

`payment_tasks_insert_consistency` 加的两条（`source='claim'` 原有的那条照旧对两种行都生效：红包、商户、模式、库存金额）：

```sql
OR NEW.superseded_at IS NOT NULL
OR (NEW.conversion_id IS NOT NULL AND (NEW.source!='claim' OR NEW.status!='pending' OR NOT EXISTS (
  SELECT 1 FROM claim_conversions v JOIN payment_tasks o ON o.id=v.task_id
  WHERE v.id=NEW.conversion_id AND v.claim_id=NEW.claim_id AND v.via='payment' AND v.status='sending'
    AND o.superseded_at IS NOT NULL
    AND v.merchant_id=NEW.merchant_id AND v.client_id=NEW.client_id AND v.business_no=NEW.business_no
    AND v.recipient_id=NEW.recipient_id AND v.recipient_username=NEW.recipient_username
    AND v.amount_minor=NEW.amount_minor)))
```

`payment_claim_policy_insert` 的 `source='claim' AND mode='real'` 一支，策略、摘要、`first_send_at` 的检查原样，后面换成：

```sql
OR (NEW.conversion_id IS NULL AND NOT EXISTS( /* 0078 里原来的那段，一字不改 */ ))
OR (NEW.conversion_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM claim_conversions v JOIN claims c ON c.id=v.claim_id JOIN activities a ON a.id=c.activity_id
  WHERE v.id=NEW.conversion_id AND v.claim_id=NEW.claim_id AND v.via='payment' AND v.status='sending'
    AND a.opened_at IS NOT NULL AND a.payment_mode='real' AND a.merchant_id=NEW.merchant_id
    AND a.author_id!=c.user_id AND a.author_id!=v.recipient_user_id
    AND v.recipient_id=NEW.recipient_id AND v.recipient_username=NEW.recipient_username
    AND v.amount_minor=NEW.amount_minor))
```

`payment_tasks_real_evidence_sticky` 加的一支（转入付款被回“找不到收款人”走它原有的那一支）：

```sql
OR (NEW.source='claim' AND NEW.conversion_id IS NOT NULL AND OLD.status='attention'
  AND NEW.recovery_policy IS 'claim_same_order_v1'
  AND COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation')
  AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
    AND a.outcome='rejected' AND a.reason=NEW.send_block_reason AND a.no_order_evidence='protocol_rejection_v1')
  AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))
```

同一个触发器里，`unknown_outcome` 从 1 回到 0 原来只许在“已确认”时发生，加一种：奖励付款停到 `attention`、没有任何订单痕迹，并且最后一次发送有带证据的拒绝（`recipient`；转入付款还有 `self_payment`、`validation`）。`recovery.ts` 在查单回“没有这个订单”时才写它（`refusedWithNoOrder`）。

新触发器 `payment_tasks_superseded_guard`（`BEFORE UPDATE OF superseded_at`，别的更新不触发它）：`OLD.superseded_at` 已有值、`NEW.superseded_at` 为空、`NEW.conversion_id` 有值、`NEW.source!='claim'`、`NEW.status!='failed'`、或者没有 `claim_conversions.task_id = NEW.id` 的行，任一成立就 `RAISE(ABORT, 'payment task supersession is invalid')`。

**原付款也能这样结束**（用户 2026-12-27，迁移 0096 `0096_refused_ends.sql`）：给领取者本人的付款被回“不能转账给自己”“金额不对”，原来一直停在“发放异常”，谁也处理不了，一直算在红包作者的“未完成”里。0096 重建 `payment_tasks_real_evidence_sticky`，只去掉上面两处 `NEW.conversion_id IS NOT NULL` 的限制（结束为 `failed` 的那一支、`unknown_outcome` 回到 0 的那一种），其余一字不改，以 0089 的为底（0089 给站长结束的转出也放宽了两处，都带着）；不改任何一行已有的付款。`refused-ends-migration.test.ts` 把新旧两个条件放在同一批造出来的状态上逐一比对，多放行的只有这两种。“支付配置不存在”和“订单冲突”仍然不能结束。

### 5.3 其他

```sql
ALTER TABLE activities ADD convert_to_balance integer DEFAULT false NOT NULL;
ALTER TABLE balance_settings ADD claim_convert_enabled integer DEFAULT false NOT NULL;
ALTER TABLE balance_settings ADD claim_convert_fee_percent integer DEFAULT 15 NOT NULL
  CHECK(claim_convert_fee_percent BETWEEN 0 AND 50);
```

- 费率那一列的 CHECK 手写：值超出范围时，每一笔转入都会被 `claim_conversions` 的 CHECK 挡住，既转不了也结束不了。
- 红包的开关是一列，到期任务在 SQL 里直接读得到。
- `balance_entries_hongbao_guard` 以 0080 里的版本为底重建：原条件之外，再接受一种，`lock_id` 是一条 `status='done'` 的转入记录，`claim_id`、`user_id` 相同，`credit_minor = NEW.available_delta_minor`，`credited_at = NEW.created_at`。`balance_entries` 不加新的 `kind`。
- 模拟场景 `no_recipient`、私信的新种类在库里都是普通文本，不用迁移。

### 5.4 发版

- 不复制表，停的时间和平常的迁移一样短：停发放、停领取、停开放三个开关打开（`release.ts` 的 `migrations` 没有它们不给跑）→ 检查点 → 迁移 → 核对 → 部署 → 关掉三个开关。
- 核对：迁移前 `SELECT COUNT(*), COUNT(claim_id), COUNT(DISTINCT claim_id) FROM payment_tasks`，后两个数相等；迁移后行数不变、`PRAGMA foreign_key_check` 为空、`PRAGMA index_list(payment_tasks)` 有三个新索引没有旧的、`sqlite_master` 里 5.2 的六个触发器和 `balance_entries_hongbao_guard` 都是新的文本。
- 旧代码在新表结构上照常能跑：它插入的付款两列都是空，新触发器对它们的要求和原来一样；没有任何一行是“已被替换”，旧查询的结果不变。
- **打开过 `claim_convert_enabled` 以后不退回旧版本**，要停就关开关：旧代码不认识转入的付款，会停在那一笔上，同一个商户后面的付款都发不出去；还在 15 分钟里的，到期按发放失败终止，不转入。非退不可就先关开关，等 `SELECT COUNT(*) FROM claim_conversions WHERE status='sending'` 为 0 再部署旧版本。
- 生产的 `claim_convert_enabled` 在第 13 节第 6 步上线以前保持关。

## 6 流程

代码都在新文件 `apps/api/src/payments/convert.ts`。

### 6.1 能不能转入：`conversionOffer`

一处判断，按钮、到期任务、结果卡的显示都用它。全部成立才能转：

1. 原付款停在“找不到收款人”：`heldForRecipient(task)`（`resend-rules.ts`）。它加一条 `conversionId === null`：转入付款自己被拒不算，所以转入付款不会带 `resendUntil`；
2. 红包 `convertToBalance`，`funding='merchant'`，不是三方积分；
3. `balance_settings.claim_convert_enabled`，费率在 0–50；有当前的平台应用（`readPlatformAppRow`），它的作者账号有效；
4. 领取者账号有效；
5. `quoteConversion(claim_convert_fee_percent, task.amountMinor).creditMinor > 0`。

第 3 条的设置、平台应用和站长由调用的人读好传进来（`readConversionTerms(env)`），每一批只读一次：`claimSummariesBatch` 只在这一批里有“停在找不到收款人、红包又开了这一项”的原付款时才读，别的红包的领取和名单一条查询都不多。

`heldForRecipient`、`recipientRejections`、`endLapsedResends` 里的同一组条件改成认模拟模式（第 10 节）：SQL 的一份放在 `resend-rules.ts` 的 `heldForRecipientSql(alias)`，三处共用。

### 6.2 建转入：`convertHeldPayment(env, { taskId, triggeredBy, terms, expectCredit? })`

先读：原付款、领取、红包、领取者、作者商户的 `client_id` 和 `version`。算出报价和转入付款的摘要（`claimPaymentParameterDigest`，参数是新付款的 id、业务号、站长的身份、面额）。然后一批写入，每条都带条件，读到的东西变了就什么都不写：

| 序 | 语句 | 条件 |
| --- | --- | --- |
| S1 | `INSERT INTO claim_conversions … SELECT` | 原付款的 `updated_at` 没变且仍满足 `heldForRecipientSql`；红包 `convert_to_balance=1`；`claim_convert_enabled=1` 且 `claim_convert_fee_percent` 是读到的值（不比设置的版本号，别的设置改了不该影响这里）；平台应用和站长的 `external_id`、`username` 没变；作者商户的 `version`、`client_id` 没变 |
| S2 | `UPDATE payment_tasks SET status='failed', reason='converted', next_action='none', superseded_at=?, updated_at=?`（原付款） | `status='attention'`，且 S1 的记录存在 |
| S3 | `INSERT INTO payment_tasks … SELECT … FROM claim_conversions v WHERE v.id=? AND v.status='sending'`（转入付款：`source='claim'`、同一个 `claim_id`、`conversion_id`、`status='pending'`、`created_at` 是现在；真实模式带 `claim_same_order_v1` 和摘要，模拟模式两者为空） | S1 的记录存在 |
| S4 | `INSERT INTO payment_outbox` | S3 的付款存在 |

作者是站长时（`via='direct'`）：S1 直接写 `status='done'`、`credited_at`；S2 相同；S3 换成第 3 节“记到哪”的那一行 `balance_entries`；没有 S4。

写完：`flushPaymentOutbox(env, 新付款 id)`、`tellPaymentWatchers(env, 原付款 id)`。转入付款的 `created_at` 是现在，所以排在作者商户队列的最后，和刚领的奖励一样。

业务号：`conversionBusinessNo(claimId)` = `hb.lafi.sh_cv_` + 领取 id 去掉连字符（46 个字符），加在 `business-no.ts`，同文件加 `conversionBusinessNoSql(alias)`。备注：`conversionPaymentRemark(领取者用户名)` = `hb.lafi.sh 奖励转入🐟额 @用户名`，`paymentRemark` 多收一个 `conversionId`。

发送前的身份核对 `claimPaymentIdentitySql`（`policy.ts`）分两支：`conversion_id IS NULL` 的原样；有值的核对业务号是 `conversionBusinessNoSql`，并且转入记录还是 `sending`、`via='payment'`，商户、Client ID（在 `merchant_client_ids` 里）、收款人、金额和记录一致，红包已开放、是真实付款、商户仍属于作者。**对着记录里存的站长身份核对，不对着现在的平台应用**：平台应用后来换了人，排着的转入付款也不会卡住队头。

### 6.3 领取者按按钮：`convertClaimPayment(env, userId, claimId, { credit })`

找这笔领取的原付款（`originalPaymentSql`，领取属于这个人）。按顺序：

1. 这笔领取已经有转入记录 → 什么都不做，返回当前领取（连按两次、和到期任务撞上都落在这里）；
2. 原付款根本不是“找不到收款人” → 409 `PAYMENT_CONVERT_NOT_NEEDED`；`resendDeadline` 为空（过了期限或已重新发送过）或 `conversionOffer` 不成立 → 409 `PAYMENT_CONVERT_CLOSED`；
3. `credit` 和现在的报价不一样 → 409 `PAYMENT_CONVERT_CHANGED`；
4. `convertHeldPayment(…, triggeredBy: 'claimant')`。S1 没插进去就从第 1 步重看一遍：有记录了返回当前领取；报价变了回 `PAYMENT_CONVERT_CHANGED`；其余回 `PAYMENT_CONVERT_CLOSED`。

反过来，`resendClaimPayment` 先看这笔领取有没有转入记录：有就回 409 `PAYMENT_RESEND_NOT_NEEDED`“这份奖励已改为转入🐟额，不能重新发送。”。没有这一步，另一个标签页或旧网页上还留着的按钮会读到“重新发送期限已过，本次发放已终止”。到期以后、付款任务转入以前的几分钟还没有转入记录，`conversionOffer` 成立时 409 `PAYMENT_RESEND_CLOSED` 的后半句写“系统将在几分钟内把这份奖励转入你的🐟额。”，不写“本次发放已终止。”。

### 6.4 到期：`endLapsedResends`（`resend.ts`，每 5 分钟）

现在是一条 `UPDATE … WHERE id IN (SELECT … LIMIT 50)`。改成三段（2026-12-27 起四段），互不拖累；都从 `status='attention'` 的行开始找，这样的行一向只有几条：

1. **没开这一项的红包**：现在这条 `UPDATE` 原样，多两个条件：`p.conversion_id IS NULL`，并且领取的红包 `convert_to_balance=0`。它们不受后两段影响。
2. **被拒的转入付款**（`conversion_id` 有值，原因是 `recipient`、`self_payment`、`validation`，没有未结束的请求，有带证据的拒绝）：不等 15 分钟，结束为 `failed`；接着跑 6.5 的结算，给领取者发“领到的奖励发放失败”（6.7）。
3. **开了这一项的原付款**，到期或再次被拒的，最多 20 条，按 `updated_at` 先后。设置和平台应用这一轮只读一次，逐条：
   - `conversionOffer` 成立 → `convertHeldPayment`，`triggeredBy` 按拒绝次数：超过 `PAYMENT_RESEND_LIMIT` 是 `refused`，否则 `lapse`；
   - 读到的就是不成立（站长关了、没有平台应用、🐟为 0、领取者停用） → 结束为 `failed`，和第 1 段一样；
   - 出错，或者 S1 什么都没插进去（读和写之间有东西变了） → **不结束**，把这一行的 `updated_at` 改成现在，排到队尾，下一轮再看。几行一直不成也不会挡住后面的。过期 30 分钟还停着的记一条日志 `claim_conversion_stuck`；它本来就数在“发放异常待处理”里。

4. **给领取者本人、被明确拒绝的付款**（用户 2026-12-27）：原因是 `self_payment`、`validation`（contracts 的 `CLAIM_REFUSALS`），下一轮就结束为 `failed`，不等 15 分钟，不能重新发送，也不转入🐟额，红包开没开这一项都一样；每轮最多 50 条，发私信见 6.7。钱是真的，所以条件写全（`resend-rules.ts` 的 `endsRefusedSql`，比触发器只严不松）：**最后一次**发送就是这个拒绝，并且留有证据；没有见过任何订单（订单号、受理时间、见到订单的时间都为空）；结果不是未知；没有未结束的请求。缺一条就留在“发放异常”，照旧数给站长看。发送超时过、后来才被这样拒绝的，先照 5.2 再查一次单：查不到订单才停到“发放异常”、放开商户，再由这一段结束；查到了就是已发放。

每条之后照旧 `tellPaymentWatchers`。自动转入只在这里发生。等第 4 段来结束的几分钟里，红包作者看到的仍是“发放异常”，说明写“系统将在几分钟内终止本次发放”；站长的“要处理的”不数它；红包结束后，领取者和红包作者开着的页面仍留在实时推送上，结束时当场更新。

### 6.5 结算：`settleConversion(env, taskId, now)`

付款写成最终状态的那一批**提交以后**，马上另起一批跑下面三条（`recovery.ts` 的 `finishAttempt` 和 `scheduler.ts` 的模拟周期各一处，条件是 `task.conversionId`），包在 `try/catch` 里，失败记日志 `claim_conversion_settle_failed`：

1. `UPDATE claim_conversions SET status='done', credited_at=?, updated_at=? WHERE id=(SELECT conversion_id FROM payment_tasks WHERE id=? AND status='confirmed') AND status='sending'`
2. `INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at) SELECT ?,v.user_id,'hongbao',v.credit_minor,0,v.id,v.claim_id,v.credited_at FROM claim_conversions v WHERE v.id=(SELECT conversion_id FROM payment_tasks WHERE id=?) AND v.status='done' AND NOT EXISTS(SELECT 1 FROM balance_entries e WHERE e.claim_id=v.claim_id AND e.kind='hongbao')`
3. `UPDATE claim_conversions SET status='failed', failure_reason=(SELECT COALESCE(send_block_reason,reason) FROM payment_tasks WHERE id=?), failed_at=?, updated_at=? WHERE id=(SELECT conversion_id FROM payment_tasks WHERE id=? AND status='failed') AND status='sending'`

**为什么不接在写付款结果的那一批里**：D1 的一批是一个事务。记🐟那条万一被触发器拒绝，“已确认”、请求记录、放开商户也一起退回，这笔付款会反复查单、反复退回，作者后面的奖励全排在它后面，而 LDC 已经到了站长那里。分开以后，最坏是🐟晚几分钟到。

兜底：`settleEndedConversions(env)`，新的定时任务 `payment_conversions`（每 5 分钟），做两件事：

- 从 `claim_conversions_status_time_idx` 找 `status='sending'` 而付款已是 `confirmed` 或 `failed` 的，最多 20 条，逐条结算。付款在别处结束的（余额不足 3 天 `funds-stop.ts`、超额度 `quota.ts`）也由它补上。一条失败不影响别的，它的 `updated_at` 改成现在排到队尾；有失败的这次任务算失败，“维护任务”里看得到。补到 `confirmed` 的记一条日志 `claim_conversion_settled_late`。
- 补发私信，见 6.7。

### 6.6 撞在一起时

| 情形 | 结果 |
| --- | --- |
| 按钮连按两次 | 第二次 S1 的条件不成立；查到已有转入记录，返回当前领取 |
| 按钮和到期任务同时 | D1 的一批是一个事务、彼此串行：先提交的生效，另一批什么都不写 |
| 重新发送和转入同时 | 两边的第一条语句都要求原付款还是 `attention` / `recipient`，先到的生效，另一个得到 409 |
| 到期任务跑两遍 | 第二遍选不到（原付款已是 `failed`） |
| 结算跑两遍（周期和兜底） | 转入记录只能离开 `sending` 一次；流水有唯一索引和 `NOT EXISTS` |
| 转入付款超时、重发、查单 | 付款管线的同单规则，业务号固定，和任何奖励一样 |

### 6.7 私信

- **已转入**：不发。2026-12-20 起自动转入会发一封“奖励已转入🐟额”，用户 2026-12-26 定不需要：结果卡和🐟额明细都写着，钱也没少。种类 `claim_converted` 连同开关、文案和补发一起去掉；部署时还排着队的，发信队列标成 `retired`，不发。
- **转入没成**：转入付款终止的，领取者收到现有的“领到的奖励发放失败”。余额不足、超额度的已经会发；6.4 第 2 段结束的补发一封，`payoutFailed` 的 `reason` 多一种 `convert`；进程在结束付款和发私信之间停掉的，`payment_conversions` 每次再看一遍，补上（最近 1 小时内 `failed`、原因是被拒的，去重键 `payout_failed:<红包 id>:<领取者 id>`）。
- **原付款被明确拒绝的**（6.4 第 4 段，2026-12-27）：领取者收到同一封“领到的奖励发放失败”，写明原因；红包作者不另外收信，和没有 Credit 账户的一样，付款记录里写着。拒绝发生在 7 天以前的不发：上线前停了很久的付款会在头几轮一起结束。
- **写给作者的“有一份奖励发放已终止”**：`noticePayoutOverLimit` 现在把付款的收款人写成领到的人，转入付款的收款人是站长，所以 `conversion_id` 有值时用 `u.username`。

## 7 接口

| 接口 | 变化 |
| --- | --- |
| `POST /api/me/claims/:id/convert` | 新。`requireProtectedMutation`；请求 `{ credit: "15.98" }`（结果卡上看到的到账数量）；成功返回 `{ claim }`（`getClaimDetail`），和重新发送一样。错误见下 |
| `POST /api/me/claims/:id/resend` | 已有转入记录时 409（6.3） |
| `GET /api/me/balance/hongbao` | 多 `convert?: { feePercent: number }`：站长的开关开着且有平台应用时才有。发红包表单靠它决定显示不显示那一项 |
| `GET /api/me/balance`、`GET` 和 `PATCH /api/admin/balance/settings` | 设置多 `claimConvertEnabled`、`claimConvertFeePercent`（提交时都可省略，省略保持原值；记入 `balance_setting_changes`） |
| 建红包、改红包 | 多 `convertToBalance?: boolean`。建的时候省略算 `false`；**改的时候省略保持库里的值**（`allowTokens` 省略算默认值，这里不能照抄：还开着旧网页的人改个标题，会把它悄悄关掉或者被拒）。不是商户直发 LDC 的一律存 `false`；开放或定时以后，库里是开、提交明确的 `false` 才拒绝（400 `INVALID_ACTIVITY`） |
| `GET /api/admin/claim-conversions` | 新，仿 `GET /api/admin/credit-verification`。`{ stats: ClaimConvertStats }`，开关下面的一行数字用 |
| `GET /api/admin/overview` | `reminders.conversionsRefused`（`balanceAttentionCounts` 里数）：近 7 天被 Credit 站拒绝而终止的转入付款 |
| `GET /api/admin/payments` | `anomaly` 多两种：`conversion`（全部转入，作者是站长的那种列原付款）、`conversion_refused`（和上面那个数是同一批） |

错误（`ActivityError`）：

| 状态 | 代码 | 文案 |
| --- | --- | --- |
| 409 | `PAYMENT_CONVERT_NOT_NEEDED` | 这份奖励不需要转入🐟额。 |
| 409 | `PAYMENT_CONVERT_CLOSED` | 这份奖励现在不能转入🐟额。 |
| 409 | `PAYMENT_CONVERT_CHANGED` | 到账的🐟数量变了，请核对新的数量后再确认。 |
| 409 | `PAYMENT_RESEND_NOT_NEEDED`（已有的代码，新的一句） | 这份奖励已改为转入🐟额，不能重新发送。 |

类型（`packages/contracts`）：

- `PaymentView`（领取者和作者名单）多两项，都可省略：
  - `convert?: { credit: string; fee: string; feePercent: number }`：现在按“转入🐟额”会到账多少。只在领取者还能选的时候有。
  - `conversion?: { status: "waiting" | "sending" | "done" | "failed"; credit: string; feePercent: number; creditedAt: string | null }`。
- `PaymentView.id`、`mode` 是 `listedPaymentSql` 的那一行：转入付款；作者是站长时是原付款，名单上的状态点进去就是它。`status`、`reason`、`confirmedAt` 按第 9 节的表给，旧版本靠它们显示。
- `MerchantPayment`（付款记录的一行，详情也带）多三项：
  - `resendUntil?: string`：停着的原付款，领取者能重新发送到什么时候；
  - `convertsAfter?: true`：到期会自动转入；
  - `conversion?: PaymentConversion`，`{ role: "original" | "payment"; via: "payment" | "direct"; status: "sending" | "done" | "failed"; credit: string; feePercent: number; triggeredBy: "claimant" | "lapse" | "refused"; creditedAt: string | null; otherId: string | null }`。`role` 是这一行，`otherId` 是另一行付款。
  - 作者是站长的原付款，`status` 给 `confirmed`、`confirmedAt` 给记🐟的时间（`listedStateSql`）。
- `AccountPaymentSummary` 多 `heldCount`：停着等领取者或等付款任务的笔数。它们算在 `openCount` 里，不算在 `attentionCount`（发放异常）里；`/payments` 也不为它们加快重读。
- `AdminPaymentListItem` 多 `conversion?: PaymentConversion`、`resendUntil?`、`convertsAfter?`；`adminPaymentAnomalySchema` 多上面两种。
- `ClaimConvertStats`：`{ paid: { count; amount; credit }; direct: { count; credit }; sending: number }`。两种分开：`paid` 的 LDC 到了平台账户，`direct` 的没有。
- `BalanceHongbaoView.kind` 多 `"converted"`；`simulationScenarioSchema` 多 `"no_recipient"`；`balanceSettingsSchema`、`ldcActivitySchema` 各多上面的字段；`quoteConversion`。

实况推送没有新消息：转入的每一步都调 `tellPaymentWatchers`，页面照旧重读自己的领取。`liveWaiting` 多数一种人：原付款停着、红包开了转入的领取者（他们在等系统，不是只等自己）；红包结束以后，他们的页面（红包站和小程序）也为这一笔连着实况，转入后就地更新。没有新的轮询。

## 8 页面和文案

### 8.1 发红包“发多少”

开关一行，放在“分法”那一行下面，和从哪发在同一步（2026-12-20 用户定：在“更多设置”里不容易发现）；只在“从哪发”是商户、发的是 LDC、`useBalanceFunding` 返回了 `convert` 时显示。“接着玩”从上一个红包的 `convertToBalance` 带过来（`form-state.ts` 里和 `allowTokens` 同一处）。

这一行不显示时，还没开放的红包（新建、草稿、接着玩）提交 `false`：开放后就关不掉了，不能让人带着一个看不见的“开”去开放。已经开放或定时的不提交这个字段，库里的值不变，站长重新打开后继续生效。

| 位置 | 文案 |
| --- | --- |
| 开关名 | 对方没有 Credit 账户时，改发到对方的🐟额 |
| 说明（没开放，或开放后还没开启） | 不打开的话，这样的一份会发放失败。打开后由站长的 Credit 账户代收，再记入对方的🐟额，你付的 LDC 不变。开放后还能打开，不能关闭。 |
| 说明（开放后已开启，开关置灰） | 已开启，开放后不能关闭。 |
| 说明（定时中已开启，开关置灰） | 已开启，要关闭请先取消定时。 |
| “发多少”收起来的答案后面 | 没有 Credit 账户时改发到🐟额 |
| 服务端拒绝关闭 | 开启“对方没有 Credit 账户时，改发到对方的🐟额”后不能关闭 |

### 8.2 结果卡（`my-result.tsx`）

可以转入时，`NoCreditAccount` 的提示块改成这样（标题不变：未找到你的 LINUX DO Credit 账户）：

| 位置 | 文案 |
| --- | --- |
| 正文 | LINUX DO Credit 站未找到你的账户，18.80 LDC 奖励暂未发放。你可以注册 Credit 账户后重新发送，也可以把这份奖励转入你在红包站的🐟额。两种方式只能选一种，选定后不能更改。 |
| 按钮 | 注册 Credit 账户 ↗　重新发送　转入🐟额 |
| 按钮下一行 | 转入🐟额：扣除 15% 的分发费后到账 15.98 🐟。 |
| 最后一行 | 请在 14:32 内选择；逾期系统将自动转入🐟额。 |
| 重新发送的确认（代替现在那句的后半） | 重新发送仅限一次。请先确认你已注册 LINUX DO Credit 账户；若仍未找到你的账户，系统将把这份 18.80 LDC 奖励自动转入你的🐟额。 |

“转入🐟额”先确认（`ConfirmDialog`，和重新发送同一个做法，`useConvert` 仿 `useResend`）：

| 位置 | 文案 |
| --- | --- |
| 标题 | 确定转入🐟额？ |
| 正文 | 这份 18.80 LDC 奖励将转入你在红包站的🐟额，扣除 15% 的分发费（2.82 LDC）后到账 15.98 🐟。转入后不能改为发到 Credit 账户。以后想换成 LDC，可以注册 Credit 账户后从🐟额转出，Credit 站会再收一次分发费。 |
| 按钮 | 取消　转入🐟额（按下后“正在转入…”，出错后“再试一次”；409 只剩“关闭”） |
| 出错（没有服务端文案时） | 转入没有完成，请稍后再试。 |

- 倒计时到 0 时，卡片就地换成“正在转入🐟额”那一行（2.1），并重读一次领取。
- 状态之间用现有的 `Swap`；它的 `id` 现在按 `payment.status` 算，改成按 `payoutLabel` 的标签算，不然“待发放”变“正在转入🐟额”时不会过渡。
- “查看🐟额 ›”用 `MoreLink` 去 `/balance`，小程序里不显示（和“已存入🐟额”旁边的“转出”一样）。
- 我参与的（`JoinedRecord.payment` 从只有状态改成整个 `PaymentView`）和作者名单的标签都改用 `payoutLabel`。

### 8.3 社区小程序

小程序里没有“转入🐟额”按钮（重新发送也只在红包站）：不选的人到期会自动转入，不需要新接口。下面的文案随下一个送审的版本带上：

| 位置 | 文案 |
| --- | --- |
| `NoCreditAccountHere` 正文（可以转入时） | LINUX DO Credit 站未找到你的账户，18.80 LDC 奖励暂未发放。请先在 credit.linux.do 注册账户，再到红包站打开这个红包，登录后点击“重新发送”；也可以在红包站点击“转入🐟额”。 |
| 同一块的倒计时 | 剩余 14:32，逾期系统将自动转入你在红包站的🐟额 |

其余状态和红包站用同一个组件。已发布的 0.2.5 看到什么见第 9 节。

### 8.4 作者

标签、标题、“经过”见 2.2，由 `payoutLabel`、`payment-view.tsx`、`paymentSteps`（`lib/payments.ts`）三处给，这一节只列别的文案：

| 位置 | 文案 |
| --- | --- |
| 付款记录列表，转入的那一行的第二行 | 转入 @someone 的🐟额（有原因时接“ · ”和现有的原因） |
| 付款记录列表，停着的原付款（`convertsAfter`） | 收款人还没有 LINUX DO Credit 账户，发放已暂停；领取者可在 15 分钟内重新发送一次或转入🐟额，逾期系统将自动转入对方的🐟额。 |
| 付款详情，转入付款，提示块标题 | 改发到对方的🐟额 |
| 同上，正文（在现有的按状态的提示之上） | LINUX DO Credit 站未找到 @someone 的账户。按这个红包的设置，这份奖励由你的商户发给站长的 Credit 账户，Credit 站确认后系统给对方的🐟额记 15.98 🐟。　原来的付款 › |
| 转入付款被 Credit 站拒绝而终止（列表和详情） | Credit 站拒绝了这笔付款，未能转入对方的🐟额，本次发放已终止。 |
| 付款详情，被替换的原付款，提示块标题 | 已改为转入🐟额 |
| 同上，正文 | LINUX DO Credit 站未找到 @someone 的账户，这一笔没有发出，已改为转入对方的🐟额。　转入的付款 › |
| 作者是站长时，提示块标题 | 已转入对方的🐟额 |
| 同上，正文 | LINUX DO Credit 站未找到 @someone 的账户。你是站长，这份奖励不经过 Credit 站，系统已直接给对方的🐟额记 15.98 🐟。 |

合计和筛选：转入付款确认后计入“已发放”，面额照算；终止的在“发放失败”里。

### 8.5 🐟额明细

`hongbaoWords` 多一项 `converted: "奖励转入"`：一行“奖励转入「红包标题」”，+15.98 🐟，点开去红包页。归在“红包”筛选下。服务器这边 `ledger.ts` 的红包几支都要求 `balance_locks.purpose='activity'`，查不到它，所以加第四支，从 `claim_conversions` 按 `(user_id, credited_at, id)` 读。

### 8.6 网站管理

| 位置 | 文案 |
| --- | --- |
| “收款账户”组的开关（2026-12-26 前在“🐟额”组） | 发放失败转入🐟额 |
| 说明 | 开着时，作者用自己的商户发 LDC 红包，可以打开“对方没有 Credit 账户时，改发到对方的🐟额”：这一份改付给平台应用，确认后给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。 |
| 组下面的数字“转入🐟额到现在” | 作者的商户付来 10 笔（82.00 LDC，记入 69.70 🐟）；你自己发的红包 2 笔（记入 3.74 🐟）；正在转入 3 笔 |
| 开着而没有平台应用时 | 还没有平台应用，现在不起作用。 |
| 费率一栏 | 奖励转入的费率（“转入”在这一组里指从 Credit 站转入，所以不叫“转入🐟额的费率”） |
| 费率的提示 | 填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。 |
| 操作记录里的两项 | 发放失败转入🐟额、奖励转入的费率 |
| 付款列表，转入付款那一行 | 名字后面多一个标记“转入🐟额”（标签是“发放失败”时也看得出是哪一种） |
| 付款页的筛选多两个 | 转入🐟额、转入🐟额被拒 |
| 付款详情多一组“转入记录” | 面额、费率、记入的🐟、怎么开始的（领取者选择 / 到期自动 / 重新发送后仍未找到账户）、状态（正在转入 / 已转入 / 转入失败），和另一行付款的链接 |
| 概览“不用马上处理”多一行 | 最近 7 天没能转入🐟额的奖励。点开是“转入🐟额被拒”的筛选 |
| 概览的维护多两项 | 奖励转入🐟额（`payment_conversions`）、超过每天额度的付款（`payment_quota`，原来漏列）；名字都在 `ADMIN_JOBS` |

- 后台的付款列表按付款看，两行都列；状态筛选按付款自己的状态（被替换的原付款在“发放失败”里，标签写“已改为转入🐟额”）。
- 站长是所有转入付款的收款人，所以用户详情的“收到的付款”和它点开的 `?recipient=` 列表都只数原付款（`originalPaymentSql`）；领取者的页面上看到的是“已改为转入🐟额”那一行，从它的详情点到转入付款。
- 🐟额对账 `MISMATCHES`（`balance/admin.ts`）加三条：`done` 的转入记录必须有一行金额相同的流水；`lock_id` 指向转入记录的流水必须对着一条 `done`；付款结束 10 分钟以上而转入记录还是 `sending`。

### 8.7 私信

| 位置 | 文案 |
| --- | --- |
| “领到的奖励发放失败”，转入没成的正文 | LINUX DO Credit 站未找到你的账户，系统也未能把你在「红包标题」领到的 18.80 LDC 转入🐟额，发放已终止。 |
| 通知设置里“领到的奖励发放失败”的说明，末尾加 | ；或者系统未能把这份奖励转入你的🐟额 |

### 8.8 帮助

| 位置 | 改成什么 |
| --- | --- |
| `/help/claim` “提示没有 Credit 账户怎么办？” | 加一段：如果红包作者开启了“对方没有 Credit 账户时，改发到对方的🐟额”，结果卡上还有“转入🐟额”：奖励扣除分发费后记入你在红包站的🐟额，按下前会写明到账多少。15 分钟内没有选择，或者重新发送后仍未找到账户，系统会自动转入，并发一封私信。 |
| `/help/claim` 的发放状态表 | 加三行：待重新发送、正在转入🐟额、已转入🐟额；“发放异常”那一行去掉“比如没有 Credit 账户时自己重新发送” |
| 发红包的帮助，新的一问 `q-no-credit-claimant`“领取者没有 Credit 账户怎么办？” | 答 8.1 那句说明，加“这一份照样算已发放，付款记录里的状态写‘已转入🐟额’。”。登记到 `lib/help-questions.ts` |
| 发红包的帮助 `q-payment-failed` | 题目改成“某一笔显示‘待重新发送’‘发放异常’或‘发放失败’”（`help-questions.ts` 同改）；没有 Credit 账户的那句移到新的“待重新发送”一条，末尾加“红包开启了‘改发到对方的🐟额’的，逾期会自动转入对方的🐟额” |
| 发红包的帮助 `q-edit`，编辑页标签上的说明（`edit-view.tsx` 第 229 行） | 开放后还能改的，加上“对方没有 Credit 账户时改发到🐟额（只能打开）” |
| 🐟额的帮助 `q-what`，没有🐟额时 `/balance` 的一句 | 🐟从哪来，加上“领到的奖励转入🐟额” |

### 8.9 其他地方怎么算

| 地方 | 怎么算 |
| --- | --- |
| 排行榜、“我的”里的发出和领到 | 照当前付款：按面额；转入付款发放失败的不计。作者是站长的没有当前付款，按库存金额计 |
| 商户页的用量、一个红包的付款、后台红包详情的付款数 | `listedPaymentSql` + `listedStateSql` |
| 分享图片、红包广场列表上“我的状态” | 同上，不加新状态名：已转入的写已发放 |
| 附带网页 SDK 的 `payment` | 不变：`paying` → `paid` / `failed`，跟着 `PaymentView.status` |

## 9 旧网页和已发布的小程序看到什么

它们只认 `status`、`reason`、`confirmedAt`、`resendUntil`、`quotaResumeAt`、`fundsStopAt`。`claimSummariesBatch`（`claim-queries.ts`）按下表给这几项，新字段另给；除了第一行都不带 `resendUntil`：

| 情形 | `status` / `reason` | 旧版本显示 |
| --- | --- | --- |
| 15 分钟内 | `attention` / `recipient`，带 `resendUntil` | 和现在一样（只有重新发送，说“逾期终止”） |
| 等自动转入（`conversion.status='waiting'`） | `pending` / 空 | 待发放 |
| 转入付款排队、发送、核对、暂停 | 它自己的状态和原因（含额度、余额不足的时间，密钥失效） | 待发放、发放暂停等，说明照旧 |
| 转入付款刚被拒（`recipient`、`self_payment`、`validation`），等付款任务结束它；或已确认、🐟还没记 | `pending` / 空 | 待发放。照实给 `attention` / `recipient` 的话，旧版本会说“未找到你的账户”并给一个按不了的重新发送 |
| 转入付款停住，要作者处理 | `attention` / 它的原因 | 发放异常，等待红包作者处理 |
| 已转入 | `confirmed`，`confirmedAt` 是记🐟的时间 | 已发放 |
| 转入付款终止 | `failed` / `funds`、`quota` | 发放失败和现有的说明 |
| 转入付款被拒，已结束 | `failed` / `convert` | 发放失败，“本次发放已终止，奖励没有发出。” |
| 原付款被明确拒绝，已结束（2026-12-27） | `failed` / `self_payment`、`validation` | 同上 |

`MerchantPayment` 的 `status`、`reason` 用同一个换算（`current.ts`）。网页一发版就换成新包；还开着旧网页的人，🐟额明细里这一行没有“奖励转入”四个字，只有标题和数量。小程序 0.2.5 在下一个版本过审前，会把已转入的显示成“已发放”。

## 10 模拟和 Stage

- 新场景 `no_recipient`（`POST /me/merchants/:id/simulation`）：`simulateSend` 对**没有 `conversionId`** 的付款回 `{ kind: "rejected", reason: "recipient", httpStatus: 400, noOrderEvidence: "protocol_rejection_v1" }`，对转入付款照常成功；`createSimulationPaymentAdapter` 现在把所有拒绝都变成 `waiting`，这一种要原样传出来。要试转入付款的余额不足、额度，先让原付款被拒，再把场景换成 `insufficient_funds`、`daily_limit`。
- 模拟周期（`scheduler.ts` 的 `applyResult`）加一支：`rejected` + `recipient` → `status='attention'`、`reason='recipient'`、`send_block_reason='recipient'`、不占着商户、商户不暂停；最后一批的 `UPDATE payment_tasks` 多写 `send_block_reason`。2026-12-27 起 `self_payment`、`validation` 也走这一支（同一个 `endsPayment`），由 6.4 第 4 段结束。
- “停在找不到收款人”的条件对模拟付款放宽两点：不要求 `first_send_at`、`recovery_policy`（模拟付款没有），拒绝记录不要求 `no_order_evidence`（写法同 `quota.ts` 第 164 行的 `payment_tasks.mode='simulation' OR …`）。仅在 `simulatesPayments(env)` 的环境里有模拟付款，生产没有。
- 模拟里的重新发送：`resendClaimPayment` 对模拟付款把它改回 `pending`、清掉 `send_block_reason`、叫醒 Outbox（真实付款的那一段不变）。这样“重新发送再次被拒 → 自动转入”也试得了。
- 模拟的转入付款：`mode='simulation'`，`recipient_id = 'simulation:' ||` 站长的社区 id，没有策略和摘要。
- **本地**：单元测试里和 `payment-resend.test.ts` 一样，真实模式加注入的 `adapterFactory`，把触发器和摘要都走到；模拟模式另有一组。
- **Stage**：`STAGE_SIMULATED_PAYMENTS` 开着，只有压测账号能建模拟商户。走查用 `/__stage/load-test/accounts` 建两个账号（作者、领取者），作者建模拟商户、设 `no_recipient`、发一个开了这一项的红包；站长在 Stage 后台存一次平台应用、打开开关。然后领取 → 结果卡两个按钮 → 按“转入🐟额”，或等 15 分钟加一轮定时任务 → 🐟额明细里有“奖励转入”。“作者是站长”的直接记在 Stage 试不了（站长不是压测账号，建不了模拟商户），靠单元测试和本地。

## 11 每个连 `payment_tasks` 的地方

转入之后一笔领取有两行。下面是全部按领取或收款人读它的地方（`grep` 过 `apps/api/src` 和 `scripts`；`scripts` 里没有按领取找付款的）。

| 位置 | 改成 |
| --- | --- |
| `activities/claim-queries.ts` 232 `claimSummariesBatch` | 仍读全部行（走 `payment_tasks_claim_idx`）；每笔领取分出当前付款和原付款；有 `conversion_id` 或 `superseded_at` 的才再读 `claim_conversions`（按 `claim_id`）；`readConversionTerms` 见 6.1；按第 9 节组装 |
| `activities/registration-queries.ts` 478 `claimJoins` | 加 `currentPaymentSql`。排行榜（`rank/service.ts`）、`accountHistorySummary`、后台用户页的两个合计跟着对 |
| `activity-images/routes.ts` 411、`discovery/service.ts` 154 | `LEFT JOIN` 加 `listedPaymentSql`，状态取 `listedStateSql` |
| `activities/live.ts` 237 `liveWaiting` | 再并上“原付款停着且红包开了转入”的领取者；2026-12-27 再并上原付款被明确拒绝、等 6.4 第 4 段来结束的 |
| `payments/resend.ts` 46 `resendClaimPayment` | 加 `isNull(paymentTasks.conversionId)`，只取原付款；先看有没有转入记录（6.3） |
| `payments/resend.ts` 149 `endLapsedResends` | 6.4 |
| `payments/resend-rules.ts` `heldForRecipient`、`unsentForRecipient` | 各加 `conversionId === null`；后者再加 `supersededAt === null` |
| `payments/account-queries.ts` 49 `scopeSql` | 列表和合计加 `listedPaymentSql`，状态一律换成 `listedStateSql`（109–117、125、174–179、188–194 行）；276 行按 id 的详情用不带这个条件的范围 |
| `payments/account-queries.ts` 214–218 | 每个红包已发放合计，同上。现在这条从 `status='confirmed'` 找起，读全站所有已发放的付款；换成 `listedStateSql` 以后从领取找起，顺带好了 |
| `payments/activity-queries.ts` 151 `base` | 加 `listedPaymentSql`，`merchant_id` 前加 `+`（5.2），状态换成 `listedStateSql` |
| `payments/queries.ts` 128 `listMerchantPayments` | 加 `listedPaymentSql`；153 行按 id 的详情不加，多返回 `conversion` |
| `payments/configuration.ts` 77–80 `readMerchantUsage` | 四个数同上 |
| `notices/events.ts` 182 `noticePayoutStopped` | 加 `AND t.superseded_at IS NULL`（被替换的不该进来，防一手） |
| `notices/events.ts` 611 `noticePayoutOverLimit` | `conversion_id` 有值时 `recipient` 用 `u.username`（6.7） |
| `admin/routes.ts` 646 | 一个红包的付款计数，加 `listedPaymentSql`，状态换成 `listedStateSql` |
| `admin/routes.ts` 912、1052 | 用户详情的付款数、`recipientUserId` 筛选，加 `originalPaymentSql`（8.6） |
| `admin/routes.ts` 1066–1135 | 列表和详情多选 `p.conversion_id`、`p.superseded_at`，一页里有才再读转入记录；两个新筛选从 `claim_conversions` 找起（`p.id IN (…)`、`p.conversion_id IN (…)`），不能写成 `p.conversion_id IS NOT NULL`，那样会按时间索引走完全表 |
| `payments/policy.ts` 125 `claimPaymentIdentitySql`、`payments/remark.ts` `paymentRemark` | 6.2 |

不改的：`live.ts` 255 `tellPaymentWatchers`、`notices/events.ts` 105 `noticePayoutStuck`（按付款 id 或进行中的状态找，两种行都对）；`balance/credit-verify.ts` 的 `paidHere`（转入付款的收款人是站长，不会让领取者被当成“有 Credit 账户”）；`activities/deletion.ts` 64、`claim-service.ts` 和 `draw-service.ts` 的插入、`funds-stop.ts`、`quota.ts`、`identity.ts`、`admin/diagnostics.ts`；链接预览和🐟额开放接口不读付款。

## 12 测试

API（`apps/api/test`）：

- `claim-convert-migration.test.ts`，升到**全部**迁移以后（不只是 0081，以后的迁移改坏了触发器也在这里失败）：
  - 付款行数不变、新列全空；旧索引没了、三个新索引在；`claim_convert_fee_percent` 写 60 被拒；
  - 同一笔领取插第二行原付款被拒；没有转入记录的转入付款被拒；原付款没被替换时插转入付款被拒；条件都对的插得进；`superseded_at` 只能设一次且必须有转入记录；
  - `hongbao` 流水两种都收：有自己的 `deduct` 的，和对着 `done` 转入记录的；对着 `sending` 的被拒；
  - 转入记录：原付款不是 `attention` + `recipient` 的（余额不足、额度、已经 `failed`）插不进；
  - 转入付款因 `self_payment`、`validation` 能结束为 `failed`；原付款 2026-12-27 起也能（`refused-ends-migration.test.ts`）；
  - `EXPLAIN QUERY PLAN`：第 11 节每条查询和 `payment_tasks_no_replace` 里都没有 `SCAN payment_tasks`；`claimJoins` 走 `payment_tasks_claim_current_unique`；`scopeSql`、一个红包的付款、每个红包已发放合计都从领取找付款。
  - `migration.test.ts` 的 `tableOrder` 加 `claim_conversions`。
- `claim-convert.test.ts`（真实模式加注入的 adapter）：
  1. 期限内按按钮：转入记录 `sending`，原付款 `failed` 且被替换，新付款发给站长、业务号 `hb.lafi.sh_cv_…`、摘要对得上；周期确认后记录 `done`、流水一行、金额等于报价、领取者有了🐟额账户；确认之前（排队、发送中、核对中）没有流水。
  2. 连按两次只有一条记录；转入后重新发送 409，文案是“这份奖励已改为转入🐟额，不能重新发送。”；重新发送后转入 409；到期任务和按钮各跑一次只有一条。
  3. 请求里的数量和报价不同、读和写之间改了费率：409 `PAYMENT_CONVERT_CHANGED`，什么都没写；读和写之间改了别的🐟额设置：照常转入。
  4. 到期：开了的自动转入（`lapse`）；没开、站长关了、🐟为 0、领取者停用的照旧发放失败；重新发送再次被拒的自动转入（`refused`）。S1 没插进去的不结束、排到队尾；20 条一直不成的不挡第 21 条，也不挡没开这一项的红包。
  5. 只管“找不到收款人”：余额不足、额度、别的异常停着的付款，按按钮 409 `PAYMENT_CONVERT_NOT_NEEDED`，到期任务不碰。已经发放失败的，作者后来打开这一项也不转。
  6. 转入付款遇到余额不足：暂停、3 天后终止，记录 `failed`、没有流水、领取显示发放失败；遇到每日额度：等到第二天；密钥失效：等着，修好后继续并记🐟。
  7. 结算那一批失败（让触发器拒绝一次）：付款仍是 `confirmed`、商户已放开、下一笔照常发；`settleEndedConversions` 补记一行。周期结算后再跑它，流水仍是一行；付款在周期外结束的由它补上。
  8. 作者是站长：没有新付款，流水当场记，原付款被替换；作者的付款记录里仍有这一行、算已发放，合计、筛选、一个红包的付款、商户用量一致，`PaymentView.id` 是它。
  9. 站长中途关开关：`sending` 的照常记🐟；新的不给按钮、到期发放失败。
  10. 转入付款被回 `recipient`、`self_payment`、`validation`：下一轮结束为发放失败，记录 `failed`，领取者收到一封“发放失败”，后台的数加一、筛选里有它；被回 `configuration`：停在发放异常，换 Client ID 后继续。
  11. 各处只看到一行：付款记录的列表和合计、一个红包的付款、商户用量、排行榜和“我的”合计、分享图片的状态、红包广场；后台两行都在；站长的用户页不数转入付款。
  12. 私信：转入到账的都不发；超额度终止写给作者的私信里是领取者的名字。
  13. 身份核对：平台应用换了作者以后，排着的转入付款照样发得出去。
  14. 第 9 节的表逐行断言 `status`、`reason`、`confirmedAt`、有没有 `resendUntil`。
  15. 一批里没有“停着又开了这一项”的原付款时，`claimSummariesBatch` 的语句数和今天一样。
- `refused-ends.test.ts`（2026-12-27）：6.4 第 4 段。可能已经付出去的每一种都不结束；结束以后在每个页面、合计、筛选里和“没有 Credit 账户”结束的一样；私信只发一次，7 天以前的不发。`payment-resend.test.ts` 用真实周期走一遍，包括任务和发送、查单撞在一起。
- `balance-hongbao.test.ts`：明细里转入的一行有标题、数量、去红包页的 id，翻页不重不漏。
- `nonlocal-simulation.test.ts` 加一组：Stage 的设置下 `no_recipient` → 停住 → 转入 → 确认 → 记🐟；模拟里重新发送再被拒 → 自动转入。
- `ldc-activities.test.ts`：`convertToBalance` 只有商户直发 LDC 存得上；建的时候省略是 `false`；改的时候省略保持原值（开着的进行中红包改标题不报错、值不变）；开放和定时以后能开不能关。`balance.test.ts`：两项设置默认关和 15、读写和变更记录，站长关着时 `GET /me/balance/hongbao` 不带 `convert`。`balance-consistency.test.ts`：对账的三条新规则。`notice-templates.test.ts`：两封私信。`live.test.ts`：`liveWaiting` 的新一种人。

contracts（`packages/contracts/test`）：`quoteConversion` 的几个数（18.80 @ 15% → 15.98；0.01 @ 50% → 0；0.01 @ 15% → 0.01）；新字段的 schema。

web（`apps/web` 的单元测试）：`payoutLabel` 按第 2 节的表逐行；`paymentSteps` 按 2.2 的表逐行。

e2e（用现有的假数据，各加一条）：`hongbao.spec.ts` 结果卡的五个样子（没开这一项时标签是“待重新发送”、三个按钮、确认弹窗、正在转入、已转入）；`form.spec.ts` 开关只在商户直发 LDC 且站长开着时出现、“接着玩”带上上次的选择、站长关着时草稿提交 `false`、开放后置灰；`balance.spec.ts` 明细的“奖励转入”；`payments.spec.ts` “转入 @… 的🐟额”那一行和详情；`admin.spec.ts` 开关和费率、概览卡片点开筛选；`help.spec.ts` 不用改，`help-questions.ts` 登记了就过。完整流程 `e2e/full-app/hongbao.flow.ts` 加一条：没有 Credit 账户的人领取 → 按“转入🐟额” → 已转入 → 🐟额明细（`upstream.mjs` 要接受发给站长的分发）。

## 13 先后

每一步单独能测、能上 Stage。站长的开关关着时，每一步线上的行为都和今天一样；**生产的开关到第 6 步上线以后才打开**。状态表的文档跟着改页面的那一步走，不攒到最后。

1. **迁移和“算哪一行”**。0081、`schema.ts`、`payments/current.ts`、第 11 节每一处的条件、迁移测试。这时没有任何一行被替换。
2. **开关**。设置两项（接口、后台开关和费率、操作记录）；红包一项（contracts、`activities/service.ts`、表单、“接着玩”）。存得上，还不起作用。
3. **转入本身**。`convert.ts`、`policy.ts`、`business-no.ts`、`remark.ts`、`resend.ts`、定时任务、新接口、`claim-queries.ts` 的组装、明细的第四支、两封私信、模拟场景。接口测试全过；旧网页此时按第 9 节显示。
4. **领取者的页面**。`payoutLabel`（“待重新发送”在这一步上线）、结果卡、我参与的、🐟额明细。同一个改动更新 [05 红包页](redesign/05-hongbao.md) 第 3 节“没有 Credit 账户”和第 13 节的发放状态、[奖励发放](payout-stop-design.md) 第 2、3 节的表。
5. **作者和站长的页面**。名单、付款记录、付款详情、后台付款和筛选、开关下的数字、概览卡片、维护任务、对账。同一个改动更新 [07 页面](redesign/07-pages.md)：第 5 节更多设置、第 8 节付款记录、第 10 节（需要留意九张卡片、维护任务 16 个、🐟额设置、操作记录的写法）、第 14 节明细的写法。
6. **通知设置、帮助、其余文档**。通知设置里的新一类；8.8 的每一处；[🐟额设计](balance-design.md) 的明细种类和设置、[私信通知](notification-design.md) 3.1 的表和 3.4 的例外、[帮助中心](help-center-design.md) 4.2 的清单、[业务规则](business-spec-v1.md) 第 8 节“开放后的修改权限”、[社区小程序](mini-app-design.md) 的待送审清单；研究稿 3.6 第一条改成指向本文。
7. **Stage 走查和 e2e**（第 10 节的步骤）。小程序的文案不单独送审，跟下一个版本。

## 14 待你确认

都是我自己定的，按建议做了；要改的告诉我。

1. **红包页要不要写出这个红包开了这一项**，两种做法：
   - 甲（现在按这个做）：不写，领取者被拒以后才在结果卡上看到。红包页不多一行。
   - 乙：红包页上写一句“没有 LINUX DO Credit 账户也能领，奖励会转入你的🐟额”。你定“打开了就不能关”的理由是领的人会指望它，那他们得先知道；没有 Credit 账户的人也会更愿意领。
2. **不重建付款表**：同一笔领取两行付款，加两列（第 4 节）。研究稿 3.6 原来写的是重建。
3. 被替换的原付款标成发放失败并打上“已被替换”，付款记录的列表和合计里不再出现，从转入付款的详情还能打开。
4. 作者是站长时不产生新的付款，原来那笔留在付款记录里，写“已转入🐟额”、算已发放（LDC 实际没有付出）。
5. 🐟的流水沿用“领到红包”那一种（`hongbao`），不给流水表加新种类；明细里显示成“奖励转入”。
6. 业务号 `hb.lafi.sh_cv_…`；站长在 Credit 站看到的备注是“hb.lafi.sh 奖励转入🐟额 @领取者”。
7. 自动转入只由每 5 分钟的任务做，到期后最多晚 5 分钟；这几分钟写“正在转入🐟额”，不给按钮。
8. 转入成功不发私信（用户 2026-12-26）。转入没成的，领取者收到“领到的奖励发放失败”，作者不另外收信。
9. 🐟算出来是 0 的不转。领取者账号已停用的不转。
10. 站长的开关没有平台应用也能存，只是不转。
11. 站长关掉开关后，15 分钟内的按钮消失，到期照旧发放失败；已经在转入的做完。
12. 站长的开关关着时，作者的表单不显示这一项，没开放的红包一律按关提交；已经开放的留着原来的值，重新打开后继续生效。
13. 转入付款被 Credit 站明确拒绝（找不到收款人、转给自己、金额不对）：直接发放失败，不留着等人处理。支付配置不存在的留着，作者换 Client ID 后继续。
14. 概览“转入🐟额被拒”只数近 7 天的：发放失败是最终状态，没有“处理完”这一步，不限时间的话出过一次就永远亮着。
15. 小程序里没有“转入🐟额”按钮；新文案跟下一个送审版本。这之前 0.2.5 把已转入的显示成“已发放”。
16. 费率默认 15；这一栏叫“奖励转入的费率”。
17. 分享图片和红包广场不加“已转入🐟额”，按已发放写。
18. “待重新发送”在所有红包上都改成这样写，琥珀色；以前这 15 分钟写的是红色的“发放异常”。
19. 转入付款因额度、余额、密钥停着时，标签仍写“正在转入🐟额”，不写“发放暂停”，原因写在下面一行。
20. 模拟付款加了“找不到收款人”的场景，模拟里也能重新发送，只为了测试。
21. 后台没有单独的转入列表页：开关下面一行数字，付款页多两个筛选。
