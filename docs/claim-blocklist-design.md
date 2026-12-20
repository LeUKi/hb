# 黑名单

2026-12-19 设计，2026-12-20 实现，没有迁移，已上生产。红包作者给一个红包列出不能领的人：按人，不按等级。输入组件、查人的接口、批量导入都和[领取范围](claim-scope-design.md)里“指定的人”是同一套。

## 0 说法

| 说法 | 意思 |
|---|---|
| 黑名单 | 一个红包里不能领（限时开奖是不能报名）的人。界面、帮助、文档都这么叫 |
| `blocked` | 它在代码和数据里的名字 |
| 参加过 | 在这个红包里领到过、报过名，或者被判定过 |

## 1 规则

1. 每个红包自己一份，最多 100 人。没有名单就没有人被拦。
2. 黑名单优先于领取范围：名单里的人不能领，不管范围是所有人还是限定，也不管对方是不是指定的人、等级够不够。红包作者把自己写进去，自己也领不了。
3. 同一个人不能既是指定的人又在黑名单里：草稿这样填存不了。定时以后领取范围已经固定，那时可以把指定的人加进黑名单，按黑名单算。
4. 和领取范围在同一处检查，排在这个红包的口令、尝试次数、冷却、人机验证、判定器之前。所有入口都经过它：红包页、首页输口令、限时开奖报名、代码判定提交（包括附带网页替你提交）、社区小程序、个人令牌。首页输口令要先按口令找到红包，首页自己的那次尝试和间隔照算，和领取范围一样。
5. 草稿、定时开放、进行中都能加人、去掉人；已结束、已归档不能改。
6. 改动从保存起算：
   - 保存以后的领取、报名、提交按新名单，代码判定里排着队还没判的也是。口令对了、正在排队领的那一次已经受理，照常发放。
   - 已经领到的、已经报名的（照常参加开奖）、待结算的（照常结算）不受影响。同桌的人的判定照样能通过 `others` 改他的待结算、替他结算，开着的牌局能打完。
   - 去掉的人马上能领。
7. 名单只有红包作者看得到，结束后也不公开。被拦的人只知道自己在名单里。
8. “再发一个同样的”带上黑名单，连同每个人的 LINUX DO ID。
9. 红包广场的“下一个红包开放时提醒我”跳过名单里的人，他接着等下一个。自己在某个红包上点的“开放时提醒我”照常发，和领取范围以外的人一样。
10. 附带网页认人（`hb.identity()`）：名单里没参加过的人拿不到令牌，游戏服务读不到名单，靠这一条把人挡在门口。参加过的照常拿到，看得到自己的结果。

## 2 怎么认人

按 LINUX DO 用户名填，来过本站的记下 LINUX DO ID，没来过的只有名字。记下 ID 的只按 ID 认，只有名字的按名字认。和指定的人（[领取范围](claim-scope-design.md)第 3 节）不同的几处，都是因为认不出来时指定的人是领不了，黑名单是放行：

| | 指定的人 | 黑名单 |
|---|---|---|
| 记下 ID 以后再保存、再发一个 | 按名字重新查 | 按 ID 查，名字换成现在的：对方改了名、名字被别人用了，拦的还是原来那个人 |
| 表单里的名字 | 存下的 | 作者每次读自己的红包时换成现在的 |
| 社区小程序建的、还没用 LINUX DO 登录过本站的账号 | 不按名字认 | 按它存下的名字也认 |

只有名字的，每次保存和开放时再按名字查一次，查到就记下 ID。三种情况拦不住，表单里对没查到的人写明“可能拦不住”：

- 对方改过名，在本站存的还是旧名字（本站只在对方登录时更新名字）。
- 对方从没来过，第一次从社区小程序来，又伪造了请求里的名字（小程序报的名字没有签名）。
- 对方在作者最后一次保存或开放以后才第一次来本站，后来改了名又重新登录：名单里还只有原来的名字。领取被拒时不会记下 ID，只有作者保存和开放时才记。

## 3 被拦的人看到什么

服务端的拒绝是 `403 CLAIM_BLOCKED`，`message` 是“你在这个红包的黑名单里，不能领取。”，限时开奖是“你在这个红包的黑名单里，不能报名。”。

| 在哪 | 看到什么 |
|---|---|
| 红包页按封口 | 弹窗（下表）。先看黑名单再看领取范围，两样都不符合的人看到的是这个弹窗。页面已经知道对方在名单里时不发请求，同时重读一次自己的参与情况，被去掉以后再按一次就能领 |
| 红包页输口令、代码判定提交 | 服务端拒绝后弹同一个弹窗 |
| 首页输口令 | 匹配到这个红包就进红包页，在那里领取时弹同一个弹窗 |
| 附带网页 | `hb.me()`、`hb.fill()`、`hb.submit()` 的原因是 `not_in_scope`，`hb.submit()` 多带 `message`；`hb.identity()` 是 `{ identified: false, reason: "error", message }`。被去掉以后要按一次封口或者刷新红包页，`hb.me()` 才会变 |
| 社区小程序 | 提示写 `message`，不用发新版 |
| 个人令牌（领取和口令兑换） | `403 CLAIM_BLOCKED` |
| 已经领到、已经报名 | 和别人一样看到自己的结果 |

弹窗是 `ScopeDialog` 的另一种内容，没有领取范围的列表，也没有“重新登录”：

| 位置 | 文案 |
|---|---|
| 标题 | 你不能领这个红包（限时开奖：你不能报名这个红包） |
| 正文 | 你（@用户名）在这个红包的黑名单里。黑名单由红包作者设置。 |
| 按钮 | 知道了 |

## 4 发红包表单

“更多设置”里多一项“黑名单”，紧跟在“领取范围”后面。标题那行右边是“批量导入”：粘贴用户名或者从网址读取，规则同[指定的人](claim-scope-design.md)第 5 节。

| 红包 | “黑名单”这一项 | “怎么领”一步的范围那一行 |
|---|---|---|
| 草稿 | 能加能删。有人同时是指定的人时标红，存不了 | 有名单时接在后面：“领取范围：所有人 · 黑名单 3 人” |
| 定时开放 | 能加能删 | 不写黑名单：这一步锁着，写着“不能修改”，黑名单却能改 |
| 进行中 | 能加能删，下面多一句“保存后马上生效……” | 同上 |
| 已结束、已归档，有名单 | 只列出人，不能改，下面写“红包已经结束，黑名单不能再修改。” | 同上 |
| 已结束、已归档，没有名单 | 不显示 | 同上 |

定时和进行中的红包从“编辑 → 更多设置”进来，改完按“保存修改”。

| 位置 | 文案 |
|---|---|
| 这一项的名字 | 黑名单 |
| 输入框下的说明 | 填 LINUX DO 用户名，最多 100 人。这些人不能领这个红包，来领的时候会知道自己在黑名单里。名单只有你看得到。 |
| 输入框下的说明，限时开奖 | 填 LINUX DO 用户名，最多 100 人。这些人不能报名这个红包，来报名的时候会知道自己在黑名单里。名单只有你看得到。 |
| 没查到这个人 | 本站没有这个用户名的记录，先按用户名拦。对方改过用户名的话，可能拦不住。 |
| 没查到的人，人名签的悬停说明 | 本站没有这个用户名的记录，按用户名拦 |
| 已经 100 人 | 黑名单最多 100 人。 |
| 草稿，有人同时是指定的人 | @a 也在“指定的人”里，从其中一边去掉才能保存。（两三人：@a、@b 也在……；更多：@a、@b、@c 等 5 人也在……） |
| 定时、进行中，有人同时是指定的人 | “指定的人”里有 N 人也在黑名单里，这些人不能领。红包页上的领取范围仍然写着他们。（限时开奖：……这些人不能报名。红包页上的报名范围仍然写着他们。） |
| 进行中 | 保存后马上生效。已经领到的人不受影响。 |
| 进行中，限时开奖 | 保存后马上生效。已经报名的人照常参加开奖。 |
| 进行中，代码判定 | 保存后马上生效。已经领到的和待结算的照常发放。 |
| 已结束、已归档 | 红包已经结束，黑名单不能再修改。 |
| 批量导入窗口的标题 | 批量导入到黑名单 |
| 批量导入，有人没查到 | 灰色的 N 人在本站没有记录，先按用户名拦。改过用户名的人可能拦不住。 |
| 批量导入，超出一部分 | 黑名单最多 100 人，只能再加 N 人，后面 M 人加不进去。 |
| 批量导入，已经满了 | 黑名单已经有 100 人，加不了更多。 |
| “更多设置”的摘要 | 有名单时多一段“黑名单 3 人” |
| 保存被服务端退回 | 黑名单最多 100 人 / 黑名单里有重复的人 / 红包已经结束，不能再修改黑名单 |

别的文案（输入框的 @ 和占位、添加、查到的人、已经加过了、不是用户名、批量导入窗口的说明和按钮）和指定的人相同。

编辑页状态标签的说明、帮助里写“只能改……”的地方都加上黑名单：

| 位置 | 文案 |
|---|---|
| 状态标签，定时 | 和开放后一样，只能改标题、说明这些文字和黑名单；要改别的，先取消定时。（口令红包在“黑名单”后面加“，口令只能添加”） |
| 状态标签，开放后 | 开放后还能改标题、关联帖子、加入红包广场、说明、数量展示和领取前人机验证。（没结束时加“，还能改黑名单”；口令红包没结束时加“，还能改黑名单、添加口令”） |

## 5 数据

没有迁移。名单在 `activities.config` 里，和 `scope` 并排的一个键，不放进 `scope`：`scope` 存在就表示“限定”，公开读取、标签、红包信息都照它输出；并排放，哪个公开的输出都带不到它。

```json
{ "scope": { "levels": [2, 3, 4] }, "blocked": [{ "username": "someone", "linuxDoId": "12345" }, { "username": "not_here_yet", "linuxDoId": null }] }
```

没有人时不存这个键。

## 6 契约和 API

`packages/contracts/src/claim-scope.ts`：

- `export const CLAIM_BLOCK_LIMITS = { users: 100 } as const;`
- 把 `claimScopeSchema` 里 `users` 的那一项提成模块内的 `namedPersonSchema`（`z.strictObject({ username: inviteUsernameSchema, linuxDoId: z.string().regex(/^\d{1,20}$/).nullable() })`），两边共用。
- `export const claimBlockedSchema = z.array(namedPersonSchema).max(CLAIM_BLOCK_LIMITS.users, "黑名单最多 100 人").refine(每一项的 linuxDoId ?? "@" + 小写名字 各不相同, "黑名单里有重复的人");`。按人去重，不按名字：改了名还没回来登录的人和现在用这个名字的人，在本站可能同名。
- `export type ClaimBlocked = z.infer<typeof claimBlockedSchema>;`
- `export function sameNamedPerson(left, right)`，两边都是 `{ username: string; linuxDoId?: string | null }`：都有 ID 时只比 ID，否则比小写名字。
- `export function blockedHas(blocked: ClaimBlocked | undefined, viewer: { linuxDoId: string; username: string }): boolean`：有一项和看的人 `sameNamedPerson`。
- `export function sameBlocked(left: ClaimBlocked | undefined, right: ClaimBlocked | undefined): boolean`：左边每个人右边都有，右边每个人左边都有（`undefined` 当空的）。不比个数：只有名字的一项后来可能认出是名单里的另一个人。

`packages/contracts/src/index.ts`：

- `baseActivitySchema` 里 `scope` 后面加 `blocked: claimBlockedSchema.optional()`，不给默认值（创建请求的摘要不变）。创建、保存、作者自己读到的 `ManagedActivity.config` 都带它。
- `ActivityParticipationResponse` 加 `blocked?: true`：看的人在这个红包的黑名单里；不在就没有这个键。

| 请求 | 变化 |
|---|---|
| `POST /api/activities` | `activity.blocked` 可选 |
| `PATCH /api/me/activities/:id` | `activity.blocked` 可选：不带这个键就留着原来的，空数组是清空。旧网页不认识这个键，保存时不会把名单抹掉 |
| 上面两个 | `400 INVALID_ACTIVITY` 带第 4 节“保存被服务端退回”的三句话 |
| `GET /api/me/activities/:id` | `config.blocked`，名字是现在的 |
| `GET /api/activities/:id/participation` | `blocked?: true` |
| `POST /api/activities/:id/claim`（领取、报名、提交）、`POST /api/redemptions`、`/mini/claim` | 多一种拒绝：`403 CLAIM_BLOCKED` |
| `POST /api/activities/:id/page-identity` | 多一种拒绝：`403 CLAIM_BLOCKED` |
| `GET /api/people`、`GET /api/people/batch` | 原样用来查人 |

`apps/api/src/activities/claim-scope.ts`（查人用现有的 `people()`，查看的人用现有的 `scopeViewerStatement`；`resolveScope` 不动）：

- `export async function resolveBlocked(env, blocked: ClaimBlocked | undefined): Promise<ClaimBlocked | undefined>`：
  1. 空的返回 `undefined`。
  2. 没有 ID 的一项只按名字查，不拿原来名单里同名的 ID：那个人可能已经改了名，作者现在填的是用这个名字的另一个人。
  3. 一次 `people(env, 没有 ID 的名字, 有 ID 的 ID)`。有 ID 的按 ID 找，没有 ID 的按名字找（`vouchedByName`）。找到的记 `{ username: person.vouched ? person.username : 原来的名字, linuxDoId: person.external_id }`，没找到的原样留着。现在的名字过不了 `inviteUsernameSchema` 的（登录时存的名字比它宽）也留原来的名字，否则作者读不了自己的红包。
  4. 按 `linuxDoId ?? "@" + 小写名字` 去重，顺序不变。
- `export function blockedOf(row: ActivityRow): ClaimBlocked`：`(JSON.parse(row.config) as { blocked?: ClaimBlocked }).blocked ?? []`。
- `export function viewerBlocked(row, viewer: { external_id: string; username: string } | null | undefined): boolean`：`blockedHas(blockedOf(row), { linuxDoId: viewer.external_id, username: viewer.username })`，名字不看 `profile_seen_at`。
- `export function claimBlockedError(row)`：`new ActivityError(403, "CLAIM_BLOCKED", row.drawState === null ? "你在这个红包的黑名单里，不能领取。" : "你在这个红包的黑名单里，不能报名。")`。
- `checkInScope(row, viewer)`：最前面加 `if (viewerBlocked(row, viewer)) throw claimBlockedError(row);`，在 `if (!scope) return` 之前。
- `assertInScope`：提前返回的条件改成 `!scopeOf(row) && blockedOf(row).length === 0`。

领取（`admitClaim`）、代码判定（`admitCodeClaim`、`claimByCode`）、报名（`registerForDraw`）都只调这两个函数，这几处不用改。直接领、口令、报名在写入时比对 `activities.version`，保存把它加一，比输了会重读再查一遍，第 1 节第 6 条就成立。

第 5 版代码判定的队列要补一次检查：提交先查完再排队，保存可以排到它前面，而 `judgeBatch` 轮到时重新读红包，比的已经是新的版本。`apps/api/src/judge/batch.ts` 的 `judgeBatch` 在 `own.settled` 的检查后面加（红包和人都已经读好，不多读）：

```ts
if (viewerBlocked(activity, { external_id: account.externalId, username: account.username })) {
  outcomes[index] = { error: claimBlockedError(activity) };
  continue;
}
```

`others` 里写到名单里的人照常算，不能当成出错：连错 5 次会暂停整个红包。

`apps/api/src/activities/service.ts`：

- `createActivity`（`scope: await resolveScope(...)` 旁边）：`blocked: await resolveBlocked(env, input.activity.blocked)`。
- `updateActivity`（领取范围那一段后面）：

```ts
const storedBlocked = configuration(row).blocked;
const blocked = input.activity.blocked ?? storedBlocked;
if (row.openedAt !== null && activityStatus(row) !== "active") {
  if (!sameBlocked(blocked, storedBlocked))
    invalidActivity("红包已经结束，不能再修改黑名单");
  config.blocked = storedBlocked;
} else config.blocked = await resolveBlocked(env, blocked);
```

- `openActivity`（`scope: await resolveScope(env, checked.data.scope)` 旁边）：`blocked: await resolveBlocked(env, checked.data.blocked)`。
- `managed`：`config` 里 `blocked: await resolveBlocked(env, configuration(snapshot.row).blocked)`，作者看到的是现在的名字。没有名单时不查。

别处：

- `apps/api/src/activities/registration-queries.ts` 的 `getCurrentParticipationForActivity`：`blockedOf(activity).length > 0` 时在那个 `Promise.all` 里多读一次 `scopeViewerStatement(env, userId).first<ScopeViewer>()`（按主键），返回里加 `...(viewerBlocked(activity, viewer) ? { blocked: true as const } : {})`。没有名单的红包不多读。
- `apps/api/src/notices/events.ts` 的 `noticeSquareOpened`：`inScope` 再滤掉 `blockedHas(blocked, { linuxDoId: viewer.external_id, username: viewer.username })` 的人，`blocked` 从同一份 `activity.config` 里取。`noticeOpened` 不动。
- `apps/api/src/activities/page-identity.ts` 的 `signPageIdentity`：`PAGE_NOT_FOUND` 的检查后面加 `if (viewerBlocked(row, { external_id: String(person.id), username: person.username }) && !(await tookPart(env, row.id, input.userId))) throw claimBlockedError(row);`。`tookPart` 是一条语句，三个 `EXISTS`：`claims`、`activity_registrations`、`code_judge_people`，都是 `activity_id = ? AND user_id = ?`，各走自己的唯一键或主键；只有名单里的人才查。

## 7 网页

共用组件，新文件 `apps/web/src/components/hongbao-form/people-field.tsx`：把 `scope-fields.tsx` 里的 `PersonChip`、`BatchPeopleDialog`、`ScopePeople` 搬过来，`ScopePeople` 改名 `PeopleField`。

```ts
export type PeopleWords = {
  label: string;        // 指定的人 / 黑名单
  hint: string;
  full: string;         // 最多指定 100 人。 / 黑名单最多 100 人。
  unknown: string;      // 没查到这个人时的那一句
  unknownChip: string;  // 没查到的人，人名签的悬停说明
  batchTitle: string;   // 批量导入指定的人 / 批量导入到黑名单
  batchUnknown: (count: number) => string;
  batchRoom: (room: number, over: number) => string;
  batchFull: string;
};
export function PeopleField(props: {
  id: string;                                  // 输入框的 id：hb-scope-user / hb-blocked-user
  people: ScopePerson[];
  onChange: (people: ScopePerson[]) => void;
  limit: number;
  words: PeopleWords;
  error?: string;
  batch?: { open: boolean; onClose: () => void }; // 上面的标题已经说过名字，“批量导入”也在那里
  readOnly?: boolean;                          // 只列出人：没有输入框、批量导入和 ×
}): JSX.Element;
```

加人时把查到的 `linuxDoId` 一起记下；“已经加过了”用 `sameNamedPerson` 判断，人名签的 `key` 用 `linuxDoId ?? 小写名字`。`ScopeFields` 用它，传现在的那几句话，界面和保存的请求都不变。

黑名单，新文件 `apps/web/src/components/hongbao-form/blocked-fields.tsx`：`BlockedFields({ form, update, errorOf, opened, over, scopeUsers })`，里面是 `PeopleField`（`id="hb-blocked-user"`、`labelHidden`、`limit={CLAIM_BLOCK_LIMITS.users}`、`readOnly={over}`）和第 4 节的几句话。“进行中”是 `opened && !over && useContext(LockedBy) === "opened"`；“定时、进行中”是 `opened && !over`，这时用 `scopeUsers`（存下的指定的人，带 ID）找两边都有的人：表单里指定的人没有 ID，对方改过名就对不上。

`apps/web/src/components/hongbao-form/` 里要改的：

| 文件 | 改动 |
|---|---|
| `form-state.ts` | `ScopePerson` 加 `linuxDoId?: string \| null`；`FormState` 顶层加 `blocked: ScopePerson[]`（放顶层，`kept-form.ts` 取回旧表单时才会补上空名单）；`emptyForm` 给 `[]`；`formOf` 读 `config.blocked`，带上 `linuxDoId`，`known: linuxDoId !== null`（`copyFormOf` 从它来，再发一个就带着 ID）；新函数 `blockedFormOf(blocked)`：存下的名单变成表单里的；新函数 `blockedInputOf(form, saved?: { before: ScopePerson[]; now: ClaimBlocked \| undefined }): ClaimBlocked \| undefined`：编辑页开着时会重新读红包，表单不跟着变，所以名单和表单开始时的 `before` 相同（`sameBlocked`）就发最近读到的 `now`，不把别处的改动改回去，改过才发表单里的（每项 `{ username, linuxDoId: linuxDoId ?? null }`，去光了是 `[]`）；新建时没有 `saved`，没人就是 `undefined`；`inputOf` 加第三个参数 `saved`，有值才带 `blocked`；`openedInputOf` 加第三个参数 `before`，没结束时 `blocked` 照 `blockedInputOf` 发，结束了原样带回；`sameInput` 再比 `sameBlocked`；新函数 `blockedAndNamed(form, named?)`：黑名单里也在 `named` 里的人，不传就是限定时表单里的 `scope.users`；检查里超过 100 人报 `hb-blocked-user`“黑名单最多 100 人”，草稿（`fixed` 为假）里 `blockedAndNamed` 有人时报第 4 节那一句 |
| `use-submit.ts` | 多收一个 `baseline`（表单开始时的，保存后是存下的）；调 `inputOf`、`openedInputOf` 时传 `baseline.blocked` 和 `activity.config.blocked`；留在编辑页的保存把服务端的回答一起交给 `onSettled`，`hongbao-form.tsx` 用 `form-state.ts` 的 `withBlockedNoted` 给只有名字的人补上记下的 ID：表单保存以后不重新读，第二次保存就带着 ID |
| `kept-form.ts` | 旧网页存下的表单缺的项，编辑页照红包存下的补（原来都照空表单补，会把名单抹掉） |
| `scope-fields.tsx` | 搬走三个组件；`scopeLine(form, withBlocked = false)`：`withBlocked` 而且有名单时接上 `` ` · 黑名单 ${n} 人` `` |
| `step-bodies.tsx` | `ClaimStep` 没锁的那一行（`hb-quiet-scope`）改成 `scopeLine(form, true)`，锁住的那一行不变 |
| `steps.ts` | `SettingsGroup` 加 `"blocked"`；`stepOfField`：`hb-blocked` 开头的归 `"title"`；`groupOfField`：归 `"blocked"` |
| `settings-sheet.tsx` | `groupsOf(form, opened, over = false)`：`"scope"` 后面是 `"blocked"`，条件 `!over \|\| form.blocked.length > 0`，开放后也有；组件里的调用传 `pageOver`；领取范围那个 `Setting` 后面加 `<Setting group="blocked" title="黑名单"><BlockedFields … opened={opened} over={pageOver} scopeUsers={scopeUsers} /></Setting>` |
| `hongbao-form.tsx` | `quietLineOf` 加 `blocked: "hb-quiet-more"`；`moreError` 和 `hb-quiet-settings` 那一行的 `groupError([...])`、`moreAt` 的列表都加 `"blocked"`；`moreLine` 有名单时加 `` `黑名单 ${n} 人` ``；`CodeStep` 的 `scopeLine` 传 `scopeLine(form, !locked)`；`groupsOf(form, fixed)` 的调用多传是否已结束；结束以后 `form.blocked` 一律用存下的：改了没保存就结束的，不再显示，也不算没保存的修改 |

`apps/web/src/components/views/edit-view.tsx`：状态标签的说明按第 4 节最后一张表。

被拦的人这一边：

| 文件 | 改动 |
|---|---|
| `apps/web/src/lib/claim-scope.ts` | `scopeNoticeAtom` 的值加 `blocked?: true`；新函数 `noteBlocked(store, activityId)` |
| `apps/web/src/components/hongbao/scope-dialog.tsx` | `notice.blocked` 时是第 3 节的弹窗；`open` 改成 `notice !== null && (notice.blocked === true \|\| Boolean(read?.scope))`；关闭的淡出里记住上一次是哪一种 |
| `apps/web/src/components/hongbao/use-hongbao.ts` | `HongbaoData` 加 `blocked?: boolean`；`press()` 在领取范围的检查前面：`user && data.blocked` 时 `showScope({ activityId: activity.id, blocked: true })`，并 `queryClient.invalidateQueries({ queryKey: participationKey(user.id, activity.id), exact: true })`，然后返回。按一次最多读一次 |
| `apps/web/src/components/hongbao/use-hongbao-data.ts` | `blocked: participationQuery.data?.blocked === true` |
| `apps/web/src/lib/page-standing.ts` | `participation?.blocked` 时返回 `"not_in_scope"`，在“已经领过”的检查后面 |
| `apps/web/src/components/omnibox/use-omnibox-controller.ts` | 两处 `NOT_IN_SCOPE` 旁边各加 `CLAIM_BLOCKED`：`noteBlocked(store, activityId)`，把参与情况标成要重读；`redeemIn` 那一处也清掉没确认的提交；网页替你提交的那一处返回 `notJudged("not_in_scope", { message: error.message })` |

帮助：

| 文件 | 改动 |
|---|---|
| `apps/web/src/components/help/claim-help.tsx` | “为什么说我不在领取范围里？”后面加一问 `q-blocked`“为什么说我在黑名单里？”：红包作者可以给自己的红包设一份黑名单，名单里的人就算在领取范围里，也不能领这个红包（限时开奖是不能报名）。这份名单只管这一个红包，只有红包作者能把你去掉。已经领到的不受影响。 |
| `apps/web/src/lib/help-questions.ts` | `/help/claim` 加 `blocked: "为什么说我在黑名单里？"` |
| `apps/web/src/components/help/send-help.tsx`（`q-scope`） | 加一段：不想让某几个人领，在“更多设置”的“黑名单”里填对方的 LINUX DO 用户名，最多 100 人，可以批量导入。名单里的人就算在领取范围里，也不能领这个红包；来领的时候会知道自己在黑名单里，整份名单只有你看得到。红包结束前随时能改，保存后马上生效，已经领到的人不受影响。没来过本站的人只能按用户名拦，对方改过用户名的话，可能拦不住。 |
| `apps/web/src/components/help/send-help.tsx`（`q-edit`） | 开放后还能改的那一串后面加一句：红包结束前还能改黑名单。 |
| `apps/web/src/components/help/send-help.tsx`（`q-schedule`） | “只能改标题、说明这些文字，口令只能添加”改成“只能改标题、说明这些文字和黑名单，口令只能添加” |

规格和别的设计文档，跟着写到的界面一起改（第 9 节）：

| 文件 | 改动 |
|---|---|
| `docs/redesign/07-pages.md` | “更多设置”的领取范围后面加黑名单一条（状态照第 4 节的表）；编辑页状态标签的两句话；“开放后能改的”加黑名单（到结束为止） |
| `docs/business-spec-v1.md` | 第 8 节“开放后的修改权限”的“允许修改”加黑名单（没结束时）；新的一节“2026-12-19 黑名单（当前有效）”，写第 1 节的规则 |
| `docs/scheduled-opening-design.md`（第 2 节） | 定时以后能改的加黑名单，状态标签的说明跟着改 |
| `docs/claim-scope-design.md`（第 1 节） | 加一句：黑名单优先于领取范围，开放后也能改，见 claim-blocklist-design.md |
| `docs/play-again-design.md`（2.2） | 再发一个带的东西加黑名单 |
| `docs/help-center-design.md`（4.1） | 加 `q-blocked` |
| `docs/judge-page-design.md`（第 320、432 行两张原因表） | `not_in_scope`：不在领取范围，或在黑名单里 |
| `docs/page-identity-design.md`（`error` 那一条） | 举例：在黑名单里 |
| `docs/multi-prize-design.md`（3.3 和“`others` 写给……”那一条） | 中途被加进黑名单的人照样能写 |

开发包：

| 文件 | 改动 |
|---|---|
| `kit/page/hb.d.ts`（两处 `not_in_scope`） | 不在领取范围，或在黑名单里（`hb.submit()` 会带 `message`，先显示它） |
| `kit/judge.d.ts`（`others`）、`kit/AGENTS.md`（同桌的人） | “在领取范围以内的人”后面加：中途被发红包的人加进黑名单的，照样能写 |
| `kit/AGENTS.md`（红包信息的 `scope`） | 加一句：发红包的人还可以设黑名单，它不公开，不在红包信息里。名单里的人拿不到新的 `hb.identity()` 令牌（在这个红包里参加过的除外），提交也不判。玩到一半才被加进名单的人，手里的令牌到期以前还能用，已经连上的服务也不会知道：每开一局让网页重新要一次令牌。 |
| `kit/page/index.html`、`kit/examples/scratch-card/page/index.html`、`kit/examples/number-bomb/page/index.html`、`kit/examples/game-service/page/index.html` | `not_in_scope` 的固定句子改成“你不能领这个红包。”，没有设领取范围的红包也说得通 |

## 8 测试

`packages/contracts/test/claim-scope.test.ts`：`claimBlockedSchema` 的 100 人上限，同一个 ID 或同一个只有名字的算重复、同名不同 ID 的不算；`blockedHas` 有 ID 只比 ID、没有 ID 比名字；`sameBlocked` 一边有 ID 一边只有名字、一个人写了两项时都算相同；红包输入带和不带 `blocked` 都通过。

`apps/api/test/claim-blocklist.test.ts`（新文件，帮手照 `claim-scope.test.ts` 的 `person()`、`input()`、`open()`、`claim()`、`traces()`）：

1. 保存时来过的人记下 ID，没来过的留名字；两项是同一个人时只留一项。
2. 名单里的人领口令红包：`403 CLAIM_BLOCKED` 和那句话，口令对不对都一样，没有留下尝试记录和冷却；别人照常领。
3. 既是指定的人又在黑名单里：领不了。
4. 进行中加人：甲先领到；作者保存把乙加进去，乙被拒，甲的领取还在；去掉乙，乙领到。
5. 记下 ID 的人改了名，名字被另一个人用了：作者读到的是现在的名字；带 ID 保存，原来的人仍然被拒，用了旧名字的人能领。照作者读到的 `config.blocked` 新建一个红包（再发一个），结果一样。这时按旧名字加人，拦的是现在用这个名字的人（还没来过也拦）；同时去掉原来的人，他马上能领。改成名单存不下的名字时，作者照样能读、能开放、能保存，那个人仍然被拒。
6. 保存时不带 `blocked` 留着原来的，带空数组清空。
7. 已结束：改名单 `400`“红包已经结束，不能再修改黑名单”；不带、名单不变、名单里两项后来认出是同一个人的，保存都通过。
8. 定时开放：定了以后能加能删；到点开放时，只有名字、这期间来过本站的人记成 ID。
9. 限时开奖：名单里的人报名被拒（“不能报名”）；先报名、后被加进名单的人还在报名名单里，开奖照常。
10. 公开读取、红包广场列表、`GET /api/hongbao/:id`、实时消息里都没有 `blocked` 和名单里的名字；作者的 `GET /api/me/activities/:id` 有。
11. `GET /api/activities/:id/participation`：名单里的人有 `blocked: true`，别人没有。
12. `POST /api/redemptions` 匹配到一个红包：名单里的人 `403 CLAIM_BLOCKED`。

并进现有文件：

- `apps/api/test/judge-batch.test.ts`：名单里的人提交被拒，判定器没有运行；先排上队、作者保存把他加进名单、再判这一批，他这一条是 `CLAIM_BLOCKED`，同一批的别人照常。
- `apps/api/test/multi-prize.test.ts`：坐下等着的人被加进名单，同桌的人的判定照样替他加减、结算，付给他，判定器没有记成出错。
- `apps/api/test/mini-app.test.ts`：社区小程序建的账号按存下的名字被拦，回的是 `CLAIM_BLOCKED` 不是 `SIGN_IN_FIRST`；`/mini/hongbao` 里没有名单。
- `apps/api/test/notices.test.ts`：“下一个红包”的提醒跳过名单里的人，对方的订阅还在；“开放时提醒我”照常发给他。
- `apps/api/test/page-identity.test.ts`：名单里没参加过的人 `403 CLAIM_BLOCKED`；先领到、后加进名单的人还能拿到令牌。
- `scripts/test/page-sdk.test.ts`：`participation.blocked` 时 `pageStanding` 是 `not_in_scope`，领过的仍是 `already_claimed`。
- `scripts/test/claim-blocklist-form.test.ts`（新文件）：名单在别处改过、这里没动，发的是最近读到的；这里改过发表单里的；结束了原样带回；再发一个带着名单；两边都有的人按存下的 ID 认；旧网页存下的表单取回来时名单还在。

`e2e/claim-blocklist.spec.ts`（新文件，接口照 `e2e/claim-scope.spec.ts` 那样就地模拟）：

1. 草稿：更多设置里加一个人（出现头像和 @名字），说明写着“来领的时候会知道自己在黑名单里”；加一个没来过的，写“可能拦不住”；批量导入再粘贴两个名字；存草稿的请求带 `blocked`，查到的人带 ID；“怎么领”那一行有“黑名单 4 人”。
2. 草稿：同一个人加进指定的人和黑名单，标红，存不了；从一边去掉以后能存。
3. 进行中的红包：没有领取范围，有黑名单和“保存后马上生效。已经领到的人不受影响。”；锁住的“怎么领”一步没有“黑名单”；状态标签的说明有“还能改黑名单”；加人后“保存修改”的请求带 `blocked`；全部去掉后带空数组。
4. 进行中：加一个没来过的人，保存时服务端认出来了；不重新打开，再加一个人保存，请求里前一个人带着记下的 ID。
5. 已结束：有名单的只读并写“红包已经结束，黑名单不能再修改。”；没有名单的没有这一项。
6. 进行中：开着编辑页时名单在别处改过，只改标题再保存，请求带的是别处改过的名单；改了名单没保存就结束的，列出的是存下的那份，“保存修改”不能按。
7. 参与情况带 `blocked: true`、又在领取范围以外的人按封口：出现“你不能领这个红包”，没有“重新登录”，没有发领取请求。
8. 输口令被 `403 CLAIM_BLOCKED` 退回：同一个弹窗。

`e2e/form.spec.ts`：“再发一个同样的”的输入带 `blocked`（有 ID），断言存下的请求带同一个 ID；定时开放那一条的状态标签原文跟着改。领取范围和批量导入的几条原样通过，证明共用组件没改指定的人；`claim-scope.test.ts` 原样通过。

## 9 先后

每一步能单独上线，后一步要前一步。文档跟着写到的界面走，不留到最后。

1. 契约和服务端（第 5、6 节），加 `claim-scope-design.md`、`business-spec-v1.md` 的新一节、`multi-prize-design.md`、`page-identity-design.md`。这时没有界面，被拦的人在网页上看到的是那句 `message`。
2. 发红包表单和编辑页（第 4 节，第 7 节前三段），加 `q-edit`、`q-schedule`、`07-pages.md`、`business-spec-v1.md` 第 8 节、`scheduled-opening-design.md`、`play-again-design.md`。
3. 被拦的人的弹窗和附带网页的原因（第 3 节，第 7 节第四段），加 `judge-page-design.md`。
4. 帮助剩下的两问（`q-blocked`、`q-scope`）、`help-center-design.md` 和开发包。

服务端先于网页发布：旧服务端不认 `blocked` 这个键，会把带它的保存退回。

回滚服务端会让所有黑名单失效，带名单的红包作者打不开编辑、也开放不了（旧服务端读设置时不认这个键），所以出了问题优先往前修。非回滚不可时，先存下 `SELECT id, json_extract(config, '$.blocked') FROM activities WHERE json_extract(config, '$.blocked') IS NOT NULL`，再用 `json_remove(config, '$.blocked')` 去掉；修好重新发布以后照存下的写回去。

## 10 待你确认

这些是我自己定的：

1. 每个红包一份。没有全站黑名单，也没有“我常用的名单”；要沿用就“再发一个同样的”，或者把名单粘贴进批量导入。
2. 上限 100 人，和指定的人一样（批量查人一次正好 100 个）。
3. 黑名单优先于指定的人和等级。草稿里同一个人两边都填存不了。开放以后可以把指定的人加进黑名单，这时红包页上的领取范围仍然写着他能领，因为领取范围不能再改。
4. 名单不公开，结束后也不公开；对被拦的人明说“在黑名单里”，填名单的地方也告诉作者对方会知道。
5. 开放后能加也能去掉，到红包结束为止。
6. 中途加人不追回：已经领到的、已经报名的（照常开奖）、待结算的都不动。代码判定里，同桌的人的判定还能给他加钱、替他结算：不让加会打乱牌局，连错几次还会暂停整个红包。
7. 中途加人、去掉人都不通知对方：对方开着页面时，下一次按才知道；在附带网页里玩的，被去掉以后要刷新红包页。
8. 没查到的人只能按名字拦，有三种情况拦不住（第 2 节），表单里写明。没有让“第一次从社区小程序来的人”先登录一次再领：那能堵住伪造名字，但名单里只要有一个没来过的人，所有第一次来的人都要多登录一次。
9. 附带网页认人不给名单里没参加过的人签令牌。玩到一半被加进名单的人，手里的令牌 10 分钟内还能用，游戏服务也不会知道，他可能接着占用游戏里的名额和奖励；提交不判，拿不到钱。
10. 附带网页不加新的原因，名单里的人和范围以外的人一样是 `not_in_scope`，提交时多带一句说明。开发包的示例换成“你不能领这个红包。”；已经上线的游戏自己写的那句（比如揭棋的“你不在这个红包的领取范围里”）这次不改。
11. 社区小程序不改、不发新版：按了以后提示那句话。
12. 红包广场的“下一个红包”提醒跳过名单里的人；自己在某个红包上点的“开放时提醒我”照常发，点进去才知道不能领。
13. 管理后台的红包详情不显示黑名单（现在也不显示领取范围）。
14. 入口只在“更多设置”；名单页的人名上没有“加入黑名单”。
15. 批量导入是粘贴或者从网址读取，不做上传文件，也不做“复制名单”。
16. 没有迁移，名单存在红包配置里，0082 不用。
17. 新错误码 `CLAIM_BLOCKED`，不借用 `NOT_IN_SCOPE`（小程序对它有“先去登录”的处理，借用会说错）。
18. 名单里的人还能给这个红包加注（[加注](raise-design.md)上线以后）：加注是给钱，和领取范围以外的人一样不拦。
