# 帖子里猜数字：带后端推送的样例

判定器用事件处理函数写（见 `AGENTS.md` 的“事件处理函数”），后端把帖子里的回复推送给红包站，和玩家在红包页上提交一样判定。想让自己的后端往红包里推送，照着它改。

玩法：开放时抽一个数。玩家先在红包页点「开」参加，再在红包页猜，或者在帖子里回复“猜 50”。猜中的领一份，次数是参数。

## 里面有什么

| 文件 | 做什么 |
| --- | --- |
| `judge.js`、`tests.json`、`simulate.json` | 判定器。规则只写在 `check()` 里，`onUserSubmit`、`onBackendUserEvent`、`onHongbaoEnd` 都用它 |
| `service/push.mjs` | 拿去直接用：生成钥匙、签名、发送、等结果、该重试的重试；验判定器带来的 `X-Hb-Token`。Node 20 以上、Bun、Cloudflare Workers 都能跑，不用装包 |
| `service/bot.mjs` | 机器人后端：攒 10 秒推送一次，把结果回给每个人；帖子关了推送一个事件；红包结束时回答还有哪些没推送过去。回复从终端里打，换成你的机器人读到的 |

## 本机跑起来

在开发包根目录开两个终端：

```sh
node examples/forum-guess/service/bot.mjs
```

```sh
npm run page -- examples/forum-guess --local http://127.0.0.1:8800
```

`--local` 告诉模拟器，判定器里写的 `https://guess.example.com` 现在就是你电脑上的这个服务。

1. 浏览器里点「开」，让小明、小红参加。小明的编号是 10001，小红是 10002。
2. 在第一个终端打 `10002 猜 10`，等不到 10 秒，终端里会写出判定器回的话，模拟器里能看到小红猜了一次。
3. 打 `10003 猜 10`：小刚没参加过，会请小刚先去参加。
4. 打 `10001 猜 7`，马上点模拟器的“快进到截止”：这条还没推送，判定器结束时来问，照样算。
5. 重新开始一局，打 `关`：后端推送“帖子关了”，红包结束。

每开一局新的，先停掉 `bot.mjs`，删掉它存的 `bot-data.json` 再启动。这个文件里有私钥，不要提交进仓库。

## 上线

1. 把 `service/bot.mjs` 换成真的机器人：回复从哪里来、怎么回、存在哪里。私钥放进密钥管理，别放在文件里。
2. 后端放到一个 https 的域名上，确认 `https://你的后端/.well-known/hb-keys.json` 打得开，里面只有公钥，没有 `d`。
3. 把 `judge.js` 里两处 `https://guess.example.com` 换成你的域名，`tests.json`、`simulate.json` 里的也换掉，跑 `npm test`、`npm run check`，再去网站部署。
4. 后端设 `SITE=https://hb.lafi.sh`、`BACKEND` 和 `SELF` 都是你的域名、`HONGBAO` 是红包编号。
5. 先发一个小红包，自己从参加到结束玩一遍。
