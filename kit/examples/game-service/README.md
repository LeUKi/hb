# 翻牌配对：游戏放在自己服务上的例子

做游戏照着它改。做法见 `AGENTS.md` 的“中大型游戏：游戏放在自己的服务上”和“做游戏的经验”。

玩法：每次翻两张，一样的就配上；全配上算赢一局，拿一份每局奖励；翻错超过上限算输。难度、每人几局、每局奖励是发红包的人填的参数。

## 奖励怎么到手里

玩完不用做什么，钱会自动到账。一共有三道，前一道没成还有后一道：

1. **网页自动领。** 几局都玩完了，服务签一张领取凭证，网页马上用 `hb.submit()` 交给判定器，`onUserSubmit` 核对后当场结算。
2. **服务推送。** 玩完 30 秒还没到账的，多半是关了网页，服务把同一张凭证推送给红包站，`onBackendUserEvent` 照同一份规则结算。玩到一半就走的，等到截止前 2 分钟游戏收尾，也这样推送。红包站只收参加过的人的推送，所以网页上点“开始”会先调 `hb.join()`。
3. **红包结束时再问一次。** 红包提前结束的、推送没成的，`onHongbaoEnd` 去问服务每个人一共得了多少，还没结算的一起结算。

下面两种情况，没领的奖励结算不了，留在奖池里退回给发红包的人：

- 红包结束时一直连不上服务。判定器每 30 秒问一次，问 3 分钟；最后一次还连不上，给每个没结算的人写一句原因。
- 判定器出错，红包已经暂停领取，到结束都没恢复。这时不会执行 `onHongbaoEnd`。

## 里面有什么

| 文件 | 做什么 |
| --- | --- |
| `judge.js`、`tests.json`、`simulate.json` | 判定器：验凭证、发钱，结束时问服务。写了 `meta.points`，三方积分红包也能用。测试里有凭证不对的几种、服务推送的、结束时连不上的 |
| `service/server.ts` | 服务的入口：给网页、WebSocket、公开的排行榜接口 `/api/board?hb=`、结束时的结果接口 `/api/result`、推送用的公钥 `/.well-known/hb-keys.json`、判定器文件 `/judge/judge.js` 和 `tests.json` |
| `service/auth.ts` | 认人：一次性 nonce，验 `hb.identity()` 的令牌，核对是自己的判定器、这个人参加过 |
| `service/hongbao.ts` | 读红包信息，把参数换成一局的设置 |
| `service/hub.ts` | 红包里的游戏：预算先到先得，分完大家停；截止前 2 分钟收尾；同一个人只认最后连上的网页；排行榜；结束时停下游戏、交出总账 |
| `service/game.ts` | 一局的规则，牌面只在服务上 |
| `service/payout.ts` | 替没领的人推送：先存下来再发，问到结果再划掉，服务重启了接着发 |
| `service/push.mjs` | 推送的签名、发送、等结果、重试，还有验判定器带来的 `X-Hb-Token`。和 `examples/forum-guess/service/push.mjs` 一样，可以直接拿去用 |
| `service/db.ts` | SQLite：每个人在每个红包里的进度、已得、凭证，还没问到结果的推送。重启后接着玩 |
| `service/voucher.ts` | 签凭证，读写私钥文件 |
| `service/judge-bundle.ts` | 把 `judge.js` 里的公钥和域名换成这份服务的，测试里的凭证重签 |
| `service/sign-tests.ts` | 本机用：把开发钥匙的公钥写进 `judge.js`，签好 `tests.json` 和 `simulate.json` 的凭证 |
| `page/index.html` | 网页：规则卡、游戏里还剩、排行榜、开始；一局；自动领取。先做手机竖屏，宽屏两栏 |
| `test/game.test.ts` | 服务的测试：一局的规则，赢了签凭证，分完一起停，换到第二个网页接着玩，没参加的不让进，推送，结束时的总账 |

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
npm run page -- examples/game-service --local http://127.0.0.1:8800
```

`--local` 告诉模拟器，判定器里写的 `https://game.example.com` 现在就是你电脑上的这个服务。不写它，网页也能玩，但服务的推送进不来，结束时也不会真的来问，用的是 `simulate.json` 里写好的返回。

1. 浏览器打开模拟器，点“打开”进网页，点“开始”，再点“允许”，就能翻牌。几局都玩完，网页会自动领取。
2. 想看服务推送，开模拟器的命令后面加上 `--cooldown 600`：网页 10 分钟里都交不了凭证，玩完等半分钟，服务的终端里会写“替 1 个人交了凭证”，网页上变成“你领到了 …”。
3. 换一个人，只赢一局就点模拟器的“快进到截止”：判定器来问服务，这一局的奖励一起结算。
4. 想看连不上会怎样，先停掉服务，再点“快进到截止”，等十几秒：日志里写着问了几次，最后写给每个人的原因。

每开一局新的，先停掉服务，删掉 `data/` 再启动：结束过的红包，服务会记成停下，不再开新局。模拟器里红包的时间从 2026-10-24 12:00（北京时间）开始走，服务按 `SIM_CLOCK` 对齐，默认就是这个时间。

`secrets/` 里是两把私钥，`data/` 里是游戏的数据，都不要提交进仓库。

判定器的测试：把 `judge.js`、`tests.json`、`simulate.json` 复制到开发包根目录，再跑 `npm test`、`npm run check`、`npm run simulate`，见 `examples/README.md`。

## 上线

1. 一台服务器或容器跑 `bun run service/server.ts`，前面放一个 https 的反向代理，网页、`/ws`、`/api/result` 和 `/.well-known/hb-keys.json` 都在同一个域名上。设这些环境变量，先不设 `JUDGE_ID`：
   - `NODE_ENV=production`、`HOST`、`PORT`；
   - `PAGE`：你的域名，比如 `https://你的域名`；
   - `DB`：SQLite 文件放在哪；
   - `KEY_FILE`、`PUSH_KEY_FILE`：签凭证的私钥和推送用的私钥，没有就各生成一把。放在不进仓库的地方，两把都要备份。
2. 打开 `https://你的域名/.well-known/hb-keys.json`，里面只有公钥，没有 `d`。
3. 打开 `https://你的域名/judge/judge.js` 和 `tests.json`：公钥和域名都已经换成你的。存到开发包根目录跑 `npm test`、`npm run check`，都过了，贴到网站发布判定器。
4. 把判定器编号写进 `JUDGE_ID`，重启服务。
5. 用这个判定器发几个小红包，三种到账都试一遍：玩完等网页自动领；赢一局就关掉网页，等截止前服务推送；赢一局就关掉网页，再在红包页点“提前结束”（还没有人领到钱时才能点）。

测试环境和正式环境各跑一份，各用各的 `PAGE`、`JUDGE_ID`、数据和私钥，测试环境的 `SITE` 写测试站的地址。换版本前备份 `DB`。

## 换成你的玩法

改 `service/game.ts`、`service/hub.ts` 和 `page/index.html`。参数改 `judge.js` 的 `params` 和 `service/hongbao.ts` 的 `settingsOf`，两边一起改。认人、签凭证、推送和结束时的总账不用动。
