# 翻牌配对：游戏放在自己服务上的样例

做游戏照着它改。做法见 `AGENTS.md` 的“中大型游戏：游戏放在自己的服务上”和“做游戏的经验”。

玩法：每次翻两张，一样的就配上；全配上算赢一局，拿一份每局奖励；翻错超过上限算输。每人几局、每局奖励、难度是发红包的人填的参数。

## 里面有什么

| 文件 | 做什么 |
| --- | --- |
| `judge.js`、`tests.json`、`simulate.json` | 判定器：只验服务签的领取凭证，`meta.points: true`（三方积分红包也能用）；测试里有三方积分红包的一条 |
| `service/server.ts` | 服务：给网页、WebSocket、公开的排行榜接口 `/api/board?hb=`、判定器文件 `/judge/judge.js` 和 `tests.json` |
| `service/auth.ts` | 认人：一次性 nonce，验 `hb.identity()` 的令牌，核对 `judge` 是自己的判定器 |
| `service/hongbao.ts` | 读红包信息（30 秒缓存），参数换成一局的设置，领取范围 |
| `service/hub.ts` | 红包里的游戏：预算按 `units.pool` 管，先到先得、分完大家停；截止前 2 分钟收尾；同一个人只认最后连上的网页；排行榜 |
| `service/game.ts` | 一局的规则：牌面只在服务上 |
| `service/db.ts` | SQLite：每个人在每个红包里的进度、已得、凭证；重启后接着玩 |
| `service/voucher.ts` | 签凭证；私钥文件第一次启动时生成，只在这台机器上 |
| `service/judge-bundle.ts` | 把 `judge.js` 的公钥换成服务这把钥匙的、`meta.page` 换成服务的网页地址，测试凭证重签 |
| `service/sign-tests.ts` | 本机：开发钥匙的公钥写进 `judge.js`，签好 `tests.json` 和 `simulate.json` 的凭证 |
| `page/index.html` | 网页：规则卡、游戏里还剩、排行榜、开始；一局；结束时自动领取。手机竖屏先做，宽屏两栏 |
| `test/game.test.ts` | 服务的测试：一局的规则，两局都赢签凭证，分完一起停，第二个网页接过去，截止前收尾 |

## 本机跑起来

要 [Bun](https://bun.sh)。在这个目录里：

```sh
bun install       # 只装类型检查用的 @types/bun 和 typescript
bun run sign      # 生成开发钥匙，写进 judge.js，签好测试凭证
bun test          # 服务的测试
bun run check     # 类型检查
bun run dev       # 服务：http://127.0.0.1:8800，默认接本机的模拟器
```

另开一个终端，在开发包根目录：

```sh
npm run page -- examples/game-service
```

浏览器打开模拟器，点“开始”，允许网页知道你是谁，翻牌；几局都完了网页会替你领取。服务不是 production 时默认接模拟器：红包站 `http://127.0.0.1:8730`、网页 `http://localhost:8731`、判定器 `test`；模拟器里红包的时间从 2026-10-24 12:00（北京时间）开始走，服务按 `SIM_CLOCK` 对齐（默认就是这个时间）。

判定器的测试：把 `judge.js`、`tests.json` 复制到开发包根目录跑 `npm test`、`npm run check`（照 `examples/README.md` 的说明），或者在开发包里用 `npm run page -- examples/game-service` 直接看。

## 上线

1. 一台服务器（或容器）跑 `bun run service/server.ts`，设 `NODE_ENV=production`、`HOST`、`PORT`、`DB`、`KEY_FILE`（私钥文件放在不进仓库、要备份的地方）和 `PAGE`（网页的来源，比如 `https://game.example.com`），先不设 `JUDGE_ID`。前面放一个 https 的反向代理，网页和 `/ws` 同一个域名。
2. 打开 `<网页>/judge/judge.js` 和 `tests.json`：公钥已经换成服务这把钥匙的。存到开发包里跑 `npm test`、`npm run check`，都过了贴到网站发布判定器。
3. 把判定器编号写进 `JUDGE_ID`，重启服务。用这个判定器发一个小红包，自己玩一遍。
4. 测试环境和正式各跑一份，各用各的 `PAGE`、`JUDGE_ID`、数据和私钥（测试环境的 `SITE` 是测试站的地址）。换版本前备份 `DB`。

想让服务主动把结果推送给红包站、不用每个人来领，要把 `judge.js` 换成事件处理函数的写法（分步开放），见 `AGENTS.md` 的“事件处理函数”；签名和推送的代码在 `examples/forum-guess/service/push.mjs`，能直接用。

换玩法时改 `service/game.ts`、`service/hub.ts` 和 `page/index.html`，参数改 `judge.js` 的 `params` 和 `service/hongbao.ts` 的 `settingsOf`，两边一起改。
