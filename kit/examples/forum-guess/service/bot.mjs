// 机器人后端：把帖子里的回复推送给红包站，再把判定的结果回给每个人。
// 在本机试：回复不从论坛读，在终端里一行一行打，见 ../README.md。
// 做真的机器人，换掉三处：回复从哪里来（heard）、怎么回（say）、存在哪里（save）。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import {
  hongbaoPush,
  makeKey,
  PushRefused,
  publicKeys,
  readSiteToken,
} from "./push.mjs";

const {
  /** 判定器里写的 backend */
  BACKEND = "https://guess.example.com",
  /** 红包站；本机是模拟器 */
  SITE = "http://127.0.0.1:8730",
  /** 红包编号：红包页网址最后那一段；模拟器里固定是这个 */
  HONGBAO = "test",
  PORT = "8800",
  /** 判定器的请求发到哪里：正式用就是 BACKEND，本机是自己 */
  SELF = `http://127.0.0.1:${PORT}`,
  FILE = "bot-data.json",
} = process.env;

/** 攒多久推送一次；红包站一个红包一分钟最多收 10 次。 */
const EVERY_MS = 10_000;
/** 一次最多几条。 */
const BATCH = 500;

// 要存下来的：钥匙、还没推送的回复、正在推送的那一批、推送过几批。
// 先存再发：发到一半重启，用同一个编号、同样的内容接着发，不会漏，也不会判两次。
const data = existsSync(FILE)
  ? JSON.parse(readFileSync(FILE, "utf8"))
  : {
      keys: [await makeKey()],
      replies: [],
      sending: null,
      sent: 0,
      closed: false,
    };
const save = () => writeFileSync(FILE, JSON.stringify(data), { mode: 0o600 });
save();

const say = (id, text) => console.log(`回复 ${id}：${text}`);
const { deliver } = hongbaoPush({
  keys: data.keys,
  backend: BACKEND,
  site: SITE,
  log: console.log,
});

/** 帖子里有一条新回复。id 是回复的人的 LINUX DO 数字 ID，不是用户名：用户名能改。 */
function heard(id, text) {
  const guess = /^猜\s*(\d{1,6})$/.exec(text.trim())?.[1];
  if (!guess || data.closed) return;
  data.replies.push({ id, input: guess });
  save();
}

/** 帖子关掉了：等回复都推送完，再告诉判定器结束。 */
function close() {
  data.closed = true;
  save();
}

async function push() {
  if (!data.sending) {
    if (data.replies.length > 0)
      data.sending = {
        id: `replies-${++data.sent}`,
        users: data.replies.splice(0, BATCH),
      };
    else if (data.closed) data.sending = { id: "closed", type: "closed" };
    else return;
    save();
  }
  const event = data.sending;
  try {
    const answer = await deliver(HONGBAO, event);
    if (event.type === "closed") data.ended = true;
    // 红包结束以前没轮到的放回去，判定器来问还有哪些时给它（/api/late）。
    const left = new Set();
    for (const { index, result } of answer.results ?? [])
      if (result === "skipped") left.add(index);
    data.replies.unshift(
      ...(event.users ?? []).filter((_, index) => left.has(index)),
    );
    // 每条回复的结果，回给本人。
    for (const { index, id, result, message } of answer.results ?? [])
      if (!left.has(index))
        say(
          id,
          result === "not_joined" ? "先去红包页点「开」参加，再来猜" : message,
        );
    if (answer.status === "failed")
      console.log(`${answer.message}${answer.error ?? ""}`);
  } catch (error) {
    if (!(error instanceof PushRefused)) throw error;
    console.log(`红包站没收：${error.message}（${error.code}）`);
    // 没收下的放回去：红包正在结束的话，判定器会来问还有哪些（/api/late）。
    data.replies.unshift(...(event.users ?? []));
    data.ended = true;
  }
  data.sending = null;
  save();
}

/** 推送一次，隔一会儿再推送：上一次没有结果以前不发下一次。 */
async function loop() {
  if (!data.ended || data.sending) await push();
  setTimeout(loop, EVERY_MS);
}

createServer(async (request, response) => {
  const url = new URL(request.url, SELF);
  const answer = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/.well-known/hb-keys.json")
    return answer(200, publicKeys(data.keys));
  if (url.pathname === "/api/late") {
    // 判定器在红包结束时来问：还有哪些回复没推送过去。
    const claims = await readSiteToken(request.headers["x-hb-token"], {
      site: SITE,
      self: SELF,
    });
    if (claims?.hongbao !== HONGBAO) return answer(403, {});
    // 来问就是到截止时间了：这以后的回复不再算。
    data.closed = true;
    data.ended = true;
    save();
    // 有一批发出去了、还不知道收没收到：先答没好，判定器 30 秒后再来问。
    if (data.sending) return answer(200, { done: false });
    return answer(200, { done: true, guesses: data.replies });
  }
  answer(404, {});
}).listen(Number(PORT), "127.0.0.1", () => {
  console.log(`后端开在 ${SELF}，推送到 ${SITE}`);
  console.log(
    "打“10002 猜 50”就是编号 10002 的人回复了“猜 50”；打“关”就是帖子关掉了",
  );
});

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "关") return close();
  const [, id, text] = /^\s*(\d+)\s+(.+)$/.exec(line) ?? [];
  if (id) heard(Number(id), text);
});

loop();
