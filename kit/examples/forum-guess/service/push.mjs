// 玩法后端和红包站说话要用的两样，直接拿去用：Node 20 以上、Bun、Cloudflare Workers
// 都能跑，不用装包。规则见开发包 AGENTS.md 的“后端推送”。
// - 往红包站推送：makeKey() 生成钥匙，publicKeys() 是要公开的那一半，
//   hongbaoPush() 签名、发送、等结果，该重试的按规则重试。
// - 验判定器发来的请求：readSiteToken() 验 X-Hb-Token，告诉你是哪个红包。

const encoder = new TextEncoder();
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };
const SIGNING = { name: "ECDSA", hash: "SHA-256" };
/** 红包站收下就回，不等执行完；这么久没回就是没通。 */
const WAIT_MS = 15_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const unbase64url = (text) =>
  Uint8Array.from(
    atob(text.replaceAll("-", "+").replaceAll("_", "/")),
    (letter) => letter.charCodeAt(0),
  );
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 一把新钥匙（JWK）。里面的 d 是私钥：存成密钥，不要提交进仓库、不要打印在日志里。
 * 换钥匙时把新的放在列表最前面；用旧的签过的推送都有了结果，再去掉旧的。
 */
export async function makeKey() {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, [
    "sign",
    "verify",
  ]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey,
  );
  return {
    kty,
    crv,
    x,
    y,
    d,
    kid: `${Date.now().toString(36)}-${x.slice(0, 4)}`,
  };
}

/** 在 https://你的后端/.well-known/hb-keys.json 返回它（JSON）。没有私钥。 */
export const publicKeys = (keys) => ({
  keys: keys.map(({ kty, crv, x, y, kid }) => ({ kty, crv, x, y, kid })),
});

async function signToken({ d, kty, crv, x, y, kid }, claims) {
  const part = (value) => base64url(encoder.encode(JSON.stringify(value)));
  const text = `${part({ alg: "ES256", typ: "JWT", kid })}.${part(claims)}`;
  const jwk = { kty, crv, x, y, d };
  const key = await crypto.subtle.importKey("jwk", jwk, ALGORITHM, false, [
    "sign",
  ]);
  const signature = await crypto.subtle.sign(
    SIGNING,
    key,
    encoder.encode(text),
  );
  return `${text}.${base64url(signature)}`;
}

/** 红包站不收，重发也没用：status、code、message 是它说的原因。 */
export class PushRefused extends Error {
  constructor(status, { code, message } = {}) {
    super(message ?? `红包站返回 ${status}`);
    this.status = status;
    this.code = code ?? "UNKNOWN";
  }
}

/**
 * keys 是 makeKey() 的列表，第一把用来签；backend 是判定器写的那个域名；site 是红包站，
 * 比如 https://hb.lafi.sh。
 */
export function hongbaoPush({ keys, backend, site, log = () => {} }) {
  /** 发一次请求。没收到回答时 status 是 0。 */
  async function request(hongbao, id, body) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: backend,
      aud: site,
      hongbao,
      jti: id,
      iat: now,
      exp: now + 60,
    };
    if (body !== undefined)
      claims.body = base64url(
        await crypto.subtle.digest("SHA-256", encoder.encode(body)),
      );
    const token = await signToken(keys[0], claims);
    const events = `${site}/api/hongbao/${hongbao}/events`;
    try {
      const response = await fetch(
        body === undefined ? `${events}/${id}` : events,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          body,
          signal: AbortSignal.timeout(WAIT_MS),
        },
      );
      return {
        status: response.status,
        wait: Number(response.headers.get("Retry-After")) * 1000,
        answer: await response.json().catch(() => ({})),
      };
    } catch {
      return { status: 0, wait: 0, answer: {} };
    }
  }

  /**
   * 推送一个事件，等到有结果再返回：answer.status 是 "done" 执行了、"failed" 判定器报错
   * （别自动重发，改好以后换一个编号；写 users 的，前面做完的已经算数，只重发没做成的）、
   * "stopped" 红包先结束了。
   * event 是 { id, users: [{ id, input }] }，或者 { id, type, data }。
   * 先把 event 存好再调用：中途重启，用同一个编号、同样的内容再调用一次，不会执行两次。
   */
  async function deliver(hongbao, event) {
    const body = JSON.stringify(event);
    let taken = false;
    let tries = 0;
    let unsigned = 0;
    for (;;) {
      const { status, wait, answer } = taken
        ? await request(hongbao, event.id)
        : await request(hongbao, event.id, body);
      if (status === 200) return answer;
      if (status === 202) {
        // 收下了，在排队或正在执行。waiting 是商户余额不足、站长暂停，恢复以后自己接着做。
        taken = true;
        tries = 0;
        await sleep(answer.status === "waiting" ? MINUTE : 3000);
      } else if (status === 429) {
        await sleep(wait || 10_000);
      } else if (status === 401 && unsigned < 2) {
        // 令牌只管 1 分钟：重签一张再试。一直不过，是钥匙或时钟不对。
        unsigned += 1;
        await sleep(1000);
      } else if (status === 0 || status >= 500) {
        // 不知道收没收到，编号不变再发一次：第一次等 5 秒，然后 1、2、4 分钟，最长 1 小时。
        const pause =
          tries === 0 ? 5000 : Math.min(MINUTE * 2 ** (tries - 1), HOUR);
        tries += 1;
        log(
          `没发出去（${answer.error?.message ?? "没有回答"}），${pause / 1000} 秒后再试`,
        );
        await sleep(pause);
      } else throw new PushRefused(status, answer.error);
    }
  }

  return { deliver };
}

/**
 * 验判定器带来的 X-Hb-Token，对了返回里面写的（hongbao 是红包编号，judge 是判定器编号，
 * sender 是发红包的人），不对返回 null。self 是这个请求的来源，比如 https://你的后端。
 */
export async function readSiteToken(token, { site, self }) {
  const [head, payload, signature] = (token ?? "").split(".");
  if (!signature) return null;
  try {
    const read = (part) =>
      JSON.parse(new TextDecoder().decode(unbase64url(part)));
    const { alg, kid } = read(head);
    const claims = read(payload);
    const now = Date.now() / 1000;
    if (alg !== "ES256" || claims.iss !== `${site}/judge`) return null;
    if (claims.aud !== self || claims.exp + 30 < now) return null;
    const key = await siteKey(site, kid);
    if (!key) return null;
    const { kty, crv, x, y } = key;
    const jwk = { kty, crv, x, y };
    const verified = await crypto.subtle.verify(
      SIGNING,
      await crypto.subtle.importKey("jwk", jwk, ALGORITHM, false, ["verify"]),
      unbase64url(signature),
      encoder.encode(`${head}.${payload}`),
    );
    return verified ? claims : null;
  } catch {
    return null;
  }
}

let kept = { keys: [], at: 0 };
/** 红包站的公钥，10 分钟读一次；没见过的 kid 提前读，最多 1 分钟一次。 */
async function siteKey(site, kid) {
  const known = () => kept.keys.find((one) => one.kid === kid);
  if (Date.now() - kept.at < (known() ? 10 : 1) * MINUTE) return known();
  try {
    const response = await fetch(`${site}/api/page-identity/keys`, {
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const { keys } = await response.json();
    if (Array.isArray(keys)) kept = { keys, at: Date.now() };
  } catch {
    // 红包站在维护、连不上：先用上次读到的，下一个请求再读
  }
  return known();
}
