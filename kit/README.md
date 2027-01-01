# 代码判定红包 · 开发包

在自己电脑上写、测代码判定红包的代码（`judge.js`）用的工具。有人参加、有人提交、到了时间、红包结束，各写一个函数。红包站到时候执行它，按它的返回给大家加钱、结算。

这个目录用 MIT 许可（见 `LICENSE`），和仓库其余部分的 AGPL 分开：照着这里写的代码不受牵连。

## 怎么开始

先装好 Node.js 22 或更新的版本，然后：

```sh
npx degit LeUKi/hb/kit 我的红包
cd 我的红包
npm install
npm test
```

不用 degit 也行：下载仓库的压缩包，取出里面的 `kit` 目录，进去运行 `npm install`。

测试通过以后，改 `judge.js` 里的模板，或者从 `examples/README.md` 开头的表里挑一个最像你想法的例子照着改。用 AI 写，先让它读 `AGENTS.md`。

## 五个命令

- `npm test`：跑 `tests.json`，每条一行，`console` 的输出跟在下面。`npm test -- 名字` 只跑名字里含这几个字的。
- `npm run check`：照网站部署时的规则查一遍，最后写“可以去网站部署了”或“还不能开放”，还有代码指纹，和网站上展开代码时显示的对得上。
- `npm run simulate`：让 `simulate.json` 里的人依次来领，看每个人的待结算怎么变、钱怎么发出去，到了定好的时间就执行定时，给谁发微通知、公开了表格的前几行也写出来。`npm run simulate -- --seed 别的` 换一个种子，`--live` 让联网的请求真的发出去。
- `npm run replay -- judge-records-xxx.json`：红包结束后，用网站上下载的完整记录逐条重放核对。重放以前先取最新的开发包，旧的可能会把对的说成不一致。
- `npm run page`：本地的模拟器，看附带网页（`page/`）和 `judge.js` 配合起来是什么样。有宽屏、手机、多人三种布局，红包窗口和提示大致照网站，提交交给本地的 `judge.js` 跑。点“跳到下一次”马上执行下一次定时，要玩几天的玩法几分钟就能看完。
  - `npm run page -- examples/number-bomb`：打开一个例子。
  - `npm run page -- --local http://127.0.0.1:8800`：连上你电脑上跑着的后端。判定器联网去问的、后端推送过来的，在本地都能走通，签名规则和网站一样。写了 `backend` 的没有网页也能这样打开。
  - `npm run page -- --form`：判定器写了 `form`（用网页填参数）的，打开发红包时填参数的那一步。
  - `npm run page -- --shot`：不开窗口，截宽屏和手机五张图到 `shots/`，列出网页报错，给 AI 用。

失败时退出码都不是 0，脚本和 AI 都能据此判断。

## 本地和线上差在哪

`npm install` 装的 `wrangler` 版本和网站一致，五个命令用它自带的 Miniflare 在本地起 workerd。兼容日期、`nodejs_compat` 和 `tools` 都和线上一样。另外装的 `playwright-core` 只给 `npm run page -- --shot` 截图用，不带浏览器。

不一样的有两处：

- **联网**：代码导出 `network` 才能联网。`npm test` 从不真的联网，用的是 `tests.json` 里写好的返回。`npm run simulate` 用 `simulate.json` 里写好的，加上 `--live` 或 `--local` 才真的发出去。在 `npm run page` 里试联网，也要加上它们。
- **计算时间**：本地不限 CPU，只看执行了多久，不算等联网的时间。超过线上的限制标“慢”，再久就算超时。

| 什么时候执行 | 线上最多用多少 CPU，本地超过就标“慢” | 多久算超时 |
| --- | --- | --- |
| 有人参加、有人提交，后端替人提交也算 | 50 毫秒 | 1 秒 |
| 开放、定时、加注、结束，后端推送整个红包的事 | 200 毫秒 | 3 秒 |

## 文件

- `judge.js`、`tests.json`、`simulate.json`：模板，一个能跑通的示例玩法，改成你自己的。玩法是猜暗号：每人最多猜 3 次，前三个猜中的各领 20.00，之后猜中的拼手气。
- `page/index.html`、`page/hb.d.ts`：附带网页的模板（接好了红包站的 SDK）和 SDK 的类型。不需要网页就不用管它。填参数的网页（`judge.js` 的 `form`）放在 `page/form.html`。
- `examples/`：十三个能跑通的例子，想做什么该看哪个，见 `examples/README.md` 开头的表。分回合、到时间一起揭晓的照着 `timed-guess` 改，每个人自己倒数的照着 `hot-potato` 改，后端要主动推送结果的照着 `forum-guess` 改，要实时操作的游戏照着 `game-service` 改。
- `tests.hooks.schema.json`、`simulate.hooks.schema.json`：两个 JSON 的格式，编辑器据此补全、标错。用以前的写法 `judge()` 写的判定器，用不带 `hooks` 的那两份：`tests.schema.json`、`simulate.schema.json`。
- `judge.d.ts`、`modules.d.ts`、`jsconfig.json`：类型。`tools` 和能用的 Node 模块，编辑器和 AI 都看得到。
- `AGENTS.md`：完整的说明，给 AI 也给人看。先讲怎么想玩法、挑能力、选做法，再讲九个事件处理函数怎么写、带网页和后端的玩法、回合制、中大型游戏，最后是测试的格式、常见错误和上线前。开头的“要点”和 `.claude/skills/`、`.cursor/rules/` 里的一字不差：AI 一定会先读到它。
- `runtime/`：沙箱里和代码一起跑的那部分，网站上用的是同一份。
- `cli/`：五个命令。

## 写完以后

带网页的玩法：网页改好、`npm run page` 里试过以后，放到静态托管上（Cloudflare Workers、GitHub Pages、Netlify、Vercel 的正式部署都行；Cloudflare Drop 拖上去的要先认领），把地址写进 `judge.js` 的 `meta.page`，`hongbao` 里写上 `pageAutoOpen: true`，说明（`note`）第一行放打开网页的按钮。网页有自己的后端、要知道是谁，用 SDK 的 `hb.identity()`，见 `AGENTS.md` 的“后端认人和读红包”。

`npm test` 和 `npm run check` 都过了，就去网站写判定器：判定器广场右上的“自己写一个”（`https://hb.lafi.sh/judges/new`），起个名字，贴上 `judge.js` 和 `tests.json`，部署。测试全过以后，在它的判定器页点“用它发红包”，或者发红包时在第 2 步从判定器广场的“我的”里挑它。用 AI 写也一样：告诉它你的玩法，让它照 `AGENTS.md` 写，两个命令都过了再贴。

也可以不贴代码，用个人令牌在命令行部署：在网站“我的”新建一个，放进环境变量 `HB_TOKEN`，别写进文件。

```sh
jq -n --rawfile code judge.js --rawfile tests tests.json \
  '{code: $code, tests: $tests, judge: {name: "我的判定器"}}' |
curl -X POST https://hb.lafi.sh/api/judge/check \
  -H "Authorization: Bearer $HB_TOKEN" -H "Content-Type: application/json" -d @-
```

`judge` 写 `name` 是新建一个判定器；以后部署新版本，换成 `{"id": "…"}`，编号在返回的 `check.judge.id`。加入判定器广场、发红包仍然在网页上做。

## 两种写法

这份开发包里的模板、例子和说明，默认都是事件处理函数的写法：`onHongbaoOpen`、`onUserJoin`、`onUserSubmit`、`onUserTimer`、`onHongbaoTimer`、`onHongbaoRaise`、`onHongbaoEnd`、`onBackendUserEvent`、`onBackendEvent`，用到哪个写哪个。

以前的写法是一个 `judge()`，要定时再加 `wake()`，开放时要做事再加 `setup()`。它长期能用，已经部署的判定器不用改，新的判定器别再这样写。一份代码只能用一种。要维护旧的，看 `AGENTS.md` 的“以前的写法（`judge()`）”和 `examples/minority`。

## 版本和设计文档

开发包按协议版本发布，这一份是第五版，两种写法都在这一版里。兼容日期 2026-09-01，开了 `nodejs_compat`。

- 第二版加上联网，第三版加上参数，第四版加上公开数据、动态和提前结束。
- 第五版加上每个人的待结算、自己的状态、只给自己看的数据和同桌的人，没有份数，只有总奖池；后来又加上了事件处理函数。
- 更早几版开放的红包，用 `npm run replay` 也能重放，那几版的运行时在 `runtime/frozen/`。
- 第四版和更早写的判定器，网站上标“旧判定器”，要先按第五版重新跑一遍测试才能发新红包。改什么见 `AGENTS.md` 的“从第四版改过来”。

协议的来龙去脉在仓库的 `docs/` 里：

| 想知道 | 看哪份 |
| --- | --- |
| 协议、开发包、联网 | `programmable-hongbao-design.md` 第 4、5、9 节 |
| 事件处理函数、后端推送、提醒 | `judge-hooks-design.md` |
| 参数 | `judge-square-design.md` 第 3–5 节 |
| 公开数据 | `judge-page-design.md` 第 2 节 |
| 待结算和结算 | `multi-prize-design.md` |
| 微通知、结束前保密、先公开前几行、用网页填参数，以前的写法的定时 | `judge-wake-design.md` |
