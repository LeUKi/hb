// 领取凭证（开发包 AGENTS.md 的“中大型游戏：游戏放在自己的服务上”）：
//   v1.<openedAt 毫秒>.<LINUX DO ID>.<金额（最小单位）>.<钥匙>.<签名>
// 一人一张：几局都完了时签，金额是这个人一共得的；再要回同一张。没有奖励的不签。
// 签名 ES256（P-256），签的是它前面的全部文字，base64url 86 个字。私钥只在服务器的一个文件里，公钥写在 judge.js。
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Jwk = JsonWebKey & { kid?: string };
export interface VoucherBody {
  openedAt: number;
  id: string | number;
  amount: number;
}

export const VOUCHER =
  /^v1\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;
export const DEFAULT_KID = "k1";

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const unb64 = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

export class Signer {
  private key: Promise<CryptoKey>;
  readonly kid: string;
  constructor(jwk: Jwk, kid?: string) {
    this.kid = kid ?? jwk.kid ?? DEFAULT_KID;
    const { kid: _, ...k } = jwk;
    this.key = crypto.subtle.importKey(
      "jwk",
      k,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  }
  async sign(v: VoucherBody): Promise<string> {
    const body = `v1.${v.openedAt}.${v.id}.${v.amount}.${this.kid}`;
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        await this.key,
        new TextEncoder().encode(body),
      ),
    );
    return `${body}.${b64url(sig)}`;
  }
}

export function parseVoucher(
  text: string,
): (VoucherBody & { kid: string; sig: string }) | null {
  const m = VOUCHER.exec(text);
  return m
    ? { openedAt: +m[1], id: m[2], amount: +m[3], kid: m[4], sig: m[5] }
    : null;
}

/** 服务器上的钥匙文件：没有就用 make 生成，之后一直用它；谁都不用经手私钥 */
export async function keyFile<T>(
  file: string,
  make: () => Promise<T>,
): Promise<T> {
  const f = Bun.file(file);
  if (await f.exists()) return JSON.parse(await f.text());
  const made = await make();
  mkdirSync(dirname(file), { recursive: true });
  await Bun.write(file, JSON.stringify(made));
  await Bun.$`chmod 600 ${file}`.quiet().nothrow();
  console.log(`生成了钥匙，私钥只在 ${file}`);
  return made;
}

/** 签凭证的新钥匙（JWK） */
export async function newVoucherKey(): Promise<Jwk> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { ...jwk, kid: DEFAULT_KID };
}

export const publicOf = (jwk: Jwk) => ({
  kty: "EC",
  crv: "P-256",
  x: String(jwk.x),
  y: String(jwk.y),
});
