// 翻牌配对的服务：HTTP + WebSocket，一个进程。
// 网页从红包页里打开，hb.identity() 拿令牌交过来，服务认人、读红包、发牌、管预算、签凭证（hub.ts）。
// 环境变量：
//   PORT、HOST（容器里 0.0.0.0）、DB（SQLite 文件）、KEY_FILE（签凭证的私钥，没有就生成一把）
//   SITE（红包站）、PAGE（网页的来源）、JUDGE_ID（自己的判定器编号）
//   NODE_ENV=production 时这三个要写上：SITE 默认 https://hb.lafi.sh，PAGE、JUDGE_ID 没有默认；
//   不是 production 时默认接本机的模拟器（npm run page -- examples/game-service）。
//   SIM_CLOCK（只在接模拟器时）：模拟器里红包的时间从哪一刻开始走，默认同 simulate.json 的默认 now。
import { join } from "node:path";
import { Auth, newNonce } from "./auth";
import { openDb } from "./db";
import { HongbaoInfos } from "./hongbao";
import { type Conn, Hub } from "./hub";
import { judgeBundle } from "./judge-bundle";
import { loadOrCreateKey, Signer } from "./voucher";

const env = process.env;
const ROOT = new URL("..", import.meta.url).pathname;
const LIVE = env.NODE_ENV === "production";
const trim = (s: string) => s.replace(/\/$/, "");
const SITE = trim(
  env.SITE || (LIVE ? "https://hb.lafi.sh" : "http://127.0.0.1:8730"),
);
const PAGE = trim(env.PAGE || (LIVE ? "" : "http://localhost:8731"));
const JUDGE_ID = env.JUDGE_ID || (LIVE ? "" : "test");
const PORT = Number(env.PORT ?? 8800);

// 签名钥匙：KEY_FILE（服务器上，第一次启动时生成），本机默认 secrets/dev.jwk（同 judge.js 里的开发公钥）
const jwk = await loadOrCreateKey(
  env.KEY_FILE || join(ROOT, "secrets/dev.jwk"),
);
const signer = new Signer(jwk);
const db = openDb(env.DB || join(ROOT, "data/game.sqlite"));

// 这份服务对应的判定器（公钥、网页地址换好，测试凭证重签）：发布时从 <网页>/judge/judge.js 和 tests.json 取
const bundle = await judgeBundle({
  judgeDir: ROOT,
  jwk,
  page: PAGE || "https://game.example.com",
});

// 本机模拟器的时间是假的（从 simulate.json 的 now 开始走），截止按它算
const simOffset =
  !LIVE && SITE.startsWith("http://127.0.0.1")
    ? Date.now() - Date.parse(env.SIM_CLOCK || "2026-10-24T12:00:00+08:00")
    : 0;

// 没有判定器编号时只给判定器文件：先起服务、发布判定器，再把编号写进来重启
const READY = !!(PAGE && JUDGE_ID);
const hub = READY
  ? new Hub({
      db,
      infos: new HongbaoInfos(SITE),
      signer,
      judge: JUDGE_ID,
      now: () => Date.now() - simOffset,
    })
  : null;
const auth = READY
  ? new Auth({ site: SITE, page: PAGE, judge: JUDGE_ID })
  : null;
if (!READY) console.warn("没设 PAGE 或 JUDGE_ID：只给判定器文件，玩不了");

type WsData = {
  conn: Conn;
  nonce: string | null;
  tries: number;
  bucket: number;
  at: number;
};

/** 每条连接每秒最多 10 条消息，攒满 20 条；超了断开 */
function allow(d: WsData) {
  const now = Date.now();
  d.bucket = Math.min(20, d.bucket + ((now - d.at) / 1000) * 10);
  d.at = now;
  if (d.bucket < 1) return false;
  d.bucket -= 1;
  return true;
}

const open = {
  "access-control-allow-origin": "*",
  "cache-control": "no-cache",
};
const missing = () => new Response("没有这个页面", { status: 404 });

const server = Bun.serve<WsData>({
  port: PORT,
  hostname: env.HOST || "127.0.0.1",
  routes: {
    // 网页：线上由服务自己给，WebSocket 同源；本机由模拟器给（npm run page）
    "/": () =>
      new Response(Bun.file(join(ROOT, "page/index.html")), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      }),
    "/health": () => new Response("ok"),
    // 排行榜（公开的：红包页的动态里本来就看得到谁领了多少）：开始页还没认人时先看
    "/api/board": (req: Request) => {
      const id = new URL(req.url).searchParams.get("hb") || "";
      if (!hub || !id || id.length > 64) return missing();
      return Response.json(
        { board: hub.board(id), left: hub.leftKnown(id) },
        { headers: { ...open, "cache-control": "no-store" } },
      );
    },
    "/judge/judge.js": () =>
      new Response(bundle.js, {
        headers: { ...open, "content-type": "text/javascript; charset=utf-8" },
      }),
    "/judge/tests.json": () =>
      new Response(bundle.tests, {
        headers: { ...open, "content-type": "application/json; charset=utf-8" },
      }),
  },
  fetch(req, srv) {
    if (new URL(req.url).pathname !== "/ws") return missing();
    // 只接自己网页来的连接
    if (!hub || req.headers.get("origin") !== PAGE)
      return new Response("不认识这个来源", { status: 403 });
    const conn: Conn = { send: () => {}, close: () => {} };
    const data: WsData = {
      conn,
      nonce: null,
      tries: 0,
      bucket: 20,
      at: Date.now(),
    };
    return srv.upgrade(req, { data })
      ? undefined
      : new Response("要用 WebSocket 连", { status: 400 });
  },
  websocket: {
    maxPayloadLength: 16 * 1024,
    idleTimeout: 120,
    open(ws) {
      ws.data.conn.send = (m) => void ws.send(JSON.stringify(m));
      ws.data.conn.close = () => ws.close(4000, "换到别的网页了");
    },
    async message(ws, raw) {
      const d = ws.data;
      if (!allow(d)) return void ws.close(1008, "太快了");
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(
          typeof raw === "string" ? raw : new TextDecoder().decode(raw),
        );
      } catch {
        return;
      }
      if (!hub || !auth) return;
      switch (msg.t) {
        // 认人：先要一个一次性的 nonce，网页拿它调 hb.identity()，把令牌交回来
        case "nonce":
          d.nonce = newNonce();
          d.conn.send({ t: "nonce", nonce: d.nonce });
          break;
        case "auth": {
          if (d.conn.who || typeof msg.token !== "string") return;
          if (++d.tries > 5) return void ws.close(1008, "试太多次了");
          const nonce = d.nonce;
          d.nonce = null;
          const r = await auth.verify(msg.token, nonce);
          if ("why" in r) {
            console.log(`令牌没通过：${r.why}`);
            return d.conn.send({
              t: "deny",
              why: "没能确认你是谁，请重试。",
              retry: true,
            });
          }
          await hub.hello(d.conn, r.claims);
          break;
        }
        case "play":
          await hub.play(d.conn);
          break;
        case "flip":
          await hub.flip(d.conn, msg.i);
          break;
        case "next":
          await hub.next(d.conn);
          break;
        case "claimed":
          hub.claimed(d.conn);
          break;
      }
    },
    close(ws) {
      hub?.gone(ws.data.conn);
    },
  },
});

console.log(
  `翻牌配对：http://${server.hostname}:${server.port}/（红包站 ${SITE}，网页 ${PAGE || "没设"}，判定器 ${JUDGE_ID || "没设"}）`,
);
console.log(
  `判定器：${PAGE || `http://${server.hostname}:${server.port}`}/judge/judge.js 和 tests.json（钥匙 ${bundle.kid}）`,
);
