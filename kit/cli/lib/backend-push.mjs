// 后端推送事件 to the simulator (docs/judge-hooks-design.md §3): a 玩法's own
// server, run on this computer (npm run page -- --local), pushes to
// POST /api/hongbao/test/events as it will to the site's, and its token and
// body are checked the same way (the site's backend-auth.ts, events.ts).
// Run at once here: the answer is what became of it (200).
import { TEST_HONGBAO_ID } from "../../runtime/index.mjs";
import { iso } from "./desk.mjs";
import { base64Url } from "./signer.mjs";

export const EVENTS_PATH = `/api/hongbao/${TEST_HONGBAO_ID}/events`;
/** Where a backend's public keys are, on its own site. */
const KEYS_PATH = "/.well-known/hb-keys.json";
const TOKEN_SECONDS = 60;
const SKEW_SECONDS = 60;
const EVENT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const DATA_BYTES = 64 * 1024;

/** Refused, as the site answers it: `{ code, message }`. */
class Refused extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const invalid = (why) => new Refused(400, "EVENT_INVALID", why);
const refusedToken = (why) =>
  new Refused(401, "BACKEND_UNAUTHORIZED", `签名没通过：${why}。`);

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The body of a push: `{ id, users }` or `{ id, type, data }`. */
function readEvent(bytes) {
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw invalid("请求内容要是 JSON。");
  }
  if (!isObject(body)) throw invalid("请求内容要是一个对象。");
  const { id, users, type, data = null, ...rest } = body;
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) throw invalid(`没有 ${unknown} 这一项。`);
  if (typeof id !== "string" || !EVENT_ID.test(id))
    throw invalid("id 要是 1–64 个字母、数字、点、下划线或短横线。");
  if (users === undefined) {
    if (typeof type !== "string" || type.length < 1 || type.length > 64)
      throw invalid(
        "要么写 users（针对玩家），要么写 type，1–64 个字（针对整个红包）。",
      );
    if (bytes.length > DATA_BYTES)
      throw new Refused(
        413,
        "EVENT_TOO_LARGE",
        `针对整个红包的事件最大 ${DATA_BYTES / 1024} KB。`,
      );
    return { id, type, data };
  }
  if (type !== undefined || body.data !== undefined)
    throw invalid("写了 users 就不能写 type 和 data，分两次推送。");
  if (!Array.isArray(users) || users.length < 1 || users.length > 500)
    throw invalid("users 要是 1–500 项的数组。");
  return {
    id,
    users: users.map((item, index) => {
      const where = `users 第 ${index + 1} 项`;
      if (!isObject(item))
        throw invalid(`${where}要写成 { "id": 12345, "input": "50" }。`);
      const { id: who, input, ...others } = item;
      const [more] = Object.keys(others);
      if (more !== undefined) throw invalid(`${where}里没有 ${more} 这一项。`);
      if (!Number.isSafeInteger(who) || who < 1)
        throw invalid(`${where}的 id 要是玩家在 LINUX DO 的数字编号。`);
      const text = typeof input === "string" ? input.trim() : "";
      if (!text || [...text].length > 200 || /[\r\n]/.test(text))
        throw invalid(`${where}的 input 要是 1–200 个字，只能一行。`);
      return { id: who, input: text };
    }),
  };
}

const decoded = (part) => {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};

/** Whether `backend`'s service, running at `local`, signed this one. */
async function checkToken(authorization, { backend, local, site, id, bytes }) {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(
    authorization?.trim() ?? "",
  )?.[1];
  if (!token)
    throw refusedToken("请求头要带 Authorization: Bearer 加签名令牌（JWT）");
  const [head, payload, signature] = token.split(".");
  const header = decoded(head);
  const claims = decoded(payload);
  if (!header || !claims) throw refusedToken("令牌读不出来");
  if (header.alg !== "ES256") throw refusedToken("只认 ES256 签的令牌");
  if (claims.iss !== backend)
    throw refusedToken(`iss 要是判定器写的后端 ${backend}`);
  if (claims.aud !== site) throw refusedToken(`aud 要是 ${site}，只写这一个`);
  if (claims.hongbao !== TEST_HONGBAO_ID)
    throw refusedToken("hongbao 要是这个红包的 id");
  if (claims.jti !== id) throw refusedToken("jti 要和事件的 id 一样");
  const now = Date.now() / 1000;
  const { iat, exp } = claims;
  if (typeof iat !== "number" || typeof exp !== "number")
    throw refusedToken("iat 和 exp 要是秒数");
  if (exp - iat > TOKEN_SECONDS || exp <= iat)
    throw refusedToken(`exp 最多比 iat 晚 ${TOKEN_SECONDS} 秒`);
  if (exp <= now - SKEW_SECONDS) throw refusedToken("令牌过期了，重新签一张");
  if (iat > now + SKEW_SECONDS)
    throw refusedToken("iat 在将来，后端的时钟快了");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (claims.body !== base64Url(digest))
    throw refusedToken("body 要是请求内容的 SHA-256（base64url）");
  let keys;
  try {
    ({ keys } = await (await fetch(`${local}${KEYS_PATH}`)).json());
  } catch {
    keys = null;
  }
  if (!Array.isArray(keys))
    throw new Refused(
      503,
      "BACKEND_KEYS_UNREACHABLE",
      `取不到公钥：${local}${KEYS_PATH}，要返回 { "keys": [...] }。`,
    );
  const named = keys.filter(
    (key) =>
      key?.kty === "EC" &&
      key.crv === "P-256" &&
      (header.kid === undefined || key.kid === header.kid),
  );
  if (named.length === 0)
    throw refusedToken(
      `${local}${KEYS_PATH} 里没有 ${header.kid ?? "P-256 的公钥"}`,
    );
  for (const { x, y } of named)
    if (await verifies({ x, y }, signature, `${head}.${payload}`)) return;
  throw refusedToken("签名和公钥对不上");
}

async function verifies({ x, y }, signature, signing) {
  try {
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const jwk = { kty: "EC", crv: "P-256", x, y };
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(signing),
    );
  } catch {
    return false;
  }
}

/** What one item, or one whose run it was, moved, in whole 最小单位. */
const movedOf = (move, settled) => ({
  added: move.after - move.before,
  pending: settled === undefined ? move.after : 0,
  ...(settled === undefined ? {} : { settled }),
  ...(move.message === undefined ? {} : { message: move.message }),
});
const settledIn = (ran, id) =>
  ran.ledger.settled.find((person) => person.id === id)?.amount;
const UNDONE = {
  not_joined: "还没参加这个红包",
  settled: "已经结算了",
  failed: "判定器报错，已回滚",
  skipped: "没有执行",
};

/**
 * One push at `bytes` (its body) for the 红包 `game` plays: `{ status, body }`
 * as the site answers it. `backend` is what judge.js declares, `names` its
 * hooks, `local` where that service runs here, `known` those taken before.
 */
export async function takePush(
  { authorization, bytes },
  { game, backend, names, local, site, known, print },
) {
  try {
    if (!backend)
      throw new Refused(
        400,
        "BACKEND_UNDECLARED",
        "这个红包的判定器没写 backend，不收后端推送。",
      );
    if (!local)
      throw new Refused(
        503,
        "BACKEND_KEYS_UNREACHABLE",
        "模拟器不知道后端在这台电脑的哪里：用 npm run page -- --local http://127.0.0.1:端口 打开。",
      );
    const event = readEvent(bytes);
    await checkToken(authorization, {
      backend,
      local,
      site,
      id: event.id,
      bytes,
    });
    const hook = event.users ? "onBackendUserEvent" : "onBackendEvent";
    if (!names.includes(hook))
      throw new Refused(
        400,
        "BACKEND_UNDECLARED",
        `这个红包的判定器没写 ${hook}，不收这种推送。`,
      );
    const text = new TextDecoder().decode(bytes);
    const before = known.get(event.id);
    if (before && before.text !== text)
      throw new Refused(
        409,
        "EVENT_CHANGED",
        `编号 ${event.id} 用过了，内容和上次不一样。换一个编号。`,
      );
    if (before) return { status: 200, body: before.body };
    print(`后端推送 ${event.id}`);
    const pushed = await game.push(event);
    if (pushed.stopped)
      throw game.paused
        ? new Refused(
            409,
            "CODE_PAUSED",
            "判定器出错，红包暂停领取，不再收后端推送。",
          )
        : new Refused(409, "ACTIVITY_ENDED", "红包已经结束了。");
    const at = iso(game.clock());
    const { run } = pushed;
    const body = {
      id: event.id,
      status: run?.problem ? "failed" : "done",
      ...(run?.problem ? { reason: "failed", error: run.problem } : {}),
      receivedAt: at,
      finishedAt: at,
      ...(run
        ? {
            changed: Boolean(run.ledger?.moves.length || run.ledger?.ended),
            ends: run.reading?.end === true,
            results: (run.ledger?.moves ?? []).map((move) => ({
              id: move.id,
              ...movedOf(move, settledIn(run, move.id)),
            })),
          }
        : {
            done: pushed.results.length,
            total: pushed.results.length,
            results: pushed.results.map(({ ran, ...item }) => ({
              ...item,
              ...(item.result === "done"
                ? movedOf(ran.ledger.moves[0], settledIn(ran, item.id))
                : { message: UNDONE[item.result] }),
            })),
          }),
      hongbao: { status: game.ended() ? "ended" : "active", paused: false },
    };
    known.set(event.id, { text, body });
    return { status: 200, body };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    print(`后端推送没收：${error.message}`);
    return {
      status: error.status,
      body: { error: { code: error.code, message: error.message } },
    };
  }
}
