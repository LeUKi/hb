// 认人（开发包 AGENTS.md 的“后端认人和读红包”）：
// - 网页连上来，服务先发一个一次性的 nonce；网页拿它调 hb.identity({ nonce })，把令牌发回来。
// - 服务用红包站的公钥（JWKS，按 kid 找）验 ES256 签名，核对 iss、aud（网页的来源）、没过期（留 30 秒）、
//   judge 是自己的判定器、nonce 是这条连接拿到的那个；用过就作废。
// - 用 sub（LINUX DO 数字 ID）认人，不用用户名。
// 不装 JWT 库：ES256 的签名本来就是 r‖s 64 字节，WebCrypto 直接验。

export interface PageClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  username: string;
  name?: string;
  level: number;
  hongbao: string;
  sender: string;
  judge?: string;
  judgeVersion?: number;
  /** 参加了没有：判定器写了 onUserJoin 的红包才有 */
  joined?: boolean;
  nonce?: string;
  iat: number;
  exp: number;
  jti?: string;
}

export interface AuthOptions {
  /** 红包站，比如 https://hb.lafi.sh；本地是模拟器 http://127.0.0.1:8730 */
  site: string;
  /** 网页的来源，比如 https://game.example.com；本机有两个（server.ts） */
  pages: string[];
  /** 自己的判定器编号；本地是 test */
  judge: string;
  fetch?: typeof fetch;
  now?: () => number;
}

type Jwk = JsonWebKey & { kid?: string };

const NONCE = /^[A-Za-z0-9\-_.~]{8,128}$/;
const text = new TextDecoder();
const unb64 = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

/** 一次性 nonce：32 个字母数字 */
export function newNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

export class Auth {
  private keys = new Map<string, CryptoKey>();
  private fetchedAt = 0;
  private loading: Promise<void> | null = null;
  private fetch: typeof fetch;
  private now: () => number;

  constructor(private opts: AuthOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 读公钥：10 分钟一次；遇到不认识的 kid 时提前读，但一分钟最多一次 */
  private async loadKeys(force: boolean) {
    const age = this.now() - this.fetchedAt;
    if (!force && age < 600_000 && this.keys.size) return;
    if (force && age < 60_000) return;
    this.loading ??= (async () => {
      try {
        const r = await this.fetch(`${this.opts.site}/api/page-identity/keys`);
        if (!r.ok) return;
        const { keys } = (await r.json()) as { keys: Jwk[] };
        const next = new Map<string, CryptoKey>();
        for (const k of keys) {
          if (!k.kid || k.kty !== "EC" || k.crv !== "P-256") continue;
          const { kid, ...jwk } = k;
          delete (jwk as Record<string, unknown>).use;
          delete (jwk as Record<string, unknown>).alg;
          next.set(
            kid,
            await crypto.subtle.importKey(
              "jwk",
              jwk,
              { name: "ECDSA", namedCurve: "P-256" },
              false,
              ["verify"],
            ),
          );
        }
        this.keys = next;
        this.fetchedAt = this.now();
      } catch {
        // 读不到就用上次的
      } finally {
        this.loading = null;
      }
    })();
    await this.loading;
  }

  /** 验网页的令牌；不对就是 null，并给出原因（只写日志，不告诉网页细节） */
  async verify(
    token: string,
    nonce: string | null,
  ): Promise<{ claims: PageClaims } | { why: string }> {
    const parts = token.split(".");
    if (parts.length !== 3) return { why: "格式" };
    let header: { alg?: string; kid?: string };
    let claims: PageClaims;
    try {
      header = JSON.parse(text.decode(unb64(parts[0])));
      claims = JSON.parse(text.decode(unb64(parts[1])));
    } catch {
      return { why: "格式" };
    }
    if (header.alg !== "ES256" || !header.kid) return { why: "算法" };
    await this.loadKeys(false);
    if (!this.keys.has(header.kid)) await this.loadKeys(true);
    const key = this.keys.get(header.kid);
    if (!key) return { why: "钥匙" };
    const sig = unb64(parts[2]);
    if (sig.length !== 64) return { why: "签名" };
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      sig,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return { why: "签名" };
    const now = this.now() / 1000;
    if (claims.iss !== this.opts.site) return { why: "iss" };
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.some((a) => this.opts.pages.includes(a))) return { why: "aud" };
    if (typeof claims.exp !== "number" || claims.exp + 30 < now)
      return { why: "过期" };
    if (typeof claims.iat === "number" && claims.iat - 30 > now)
      return { why: "iat" };
    if (claims.judge !== this.opts.judge) return { why: "判定器" };
    if (!nonce || !NONCE.test(nonce) || claims.nonce !== nonce)
      return { why: "nonce" };
    if (!/^\d{1,15}$/.test(String(claims.sub)) || !claims.hongbao)
      return { why: "内容" };
    return { claims };
  }
}
