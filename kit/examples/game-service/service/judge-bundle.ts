// 这份服务对应的判定器（发布用）：拿 judge.js 和 tests.json，把公钥换成这把钥匙的、meta.page 换成这份服务的网页地址，
// 测试里的凭证用这把钥匙重签（改过金额的照样签不对、不认识的钥匙照样不认识）。发布判定器时从 <网页>/judge/judge.js、tests.json 取。
// 判定器的代码本来就公开；测试凭证绑的是测试里的开放时间，真红包用不了。
import { type Jwk, publicOf, Signer, unb64, VOUCHER } from "./voucher";

function oldKeys(src: string): Record<string, JsonWebKey> {
  const m = /const PUBLIC_KEYS = (\{[\s\S]*?\n\});/.exec(src);
  if (!m) throw new Error("judge.js 里找不到 PUBLIC_KEYS");
  return Function(`return (${m[1]})`)();
}

async function validUnder(voucher: string, keys: Record<string, JsonWebKey>) {
  const m = VOUCHER.exec(voucher);
  if (!m || !keys[m[4]]) return false;
  const key = await crypto.subtle.importKey(
    "jwk",
    keys[m[4]],
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    unb64(m[5]),
    new TextEncoder().encode(voucher.slice(0, -m[5].length - 1)),
  );
}

export async function judgeBundle(opts: {
  judgeDir: string;
  jwk: Jwk;
  page: string;
}) {
  const src = await Bun.file(`${opts.judgeDir}/judge.js`).text();
  const tests = JSON.parse(
    await Bun.file(`${opts.judgeDir}/tests.json`).text(),
  );
  const old = oldKeys(src);
  const signer = new Signer(opts.jwk);
  const page = opts.page.endsWith("/") ? opts.page : `${opts.page}/`;
  let js = src.replace(
    /const PUBLIC_KEYS = \{[\s\S]*?\n\};/,
    `const PUBLIC_KEYS = {\n  ${signer.kid}: ${JSON.stringify(publicOf(opts.jwk)).replaceAll('":', '": ').replaceAll(',"', ', "')},\n};`,
  );
  js = js.replace(/page: "https?:\/\/[^"]+"/, `page: "${page}"`);
  // 发布时放在开发包根目录跑 npm test、npm run check：类型和 schema 的路径按那里写
  js = js.replaceAll('import("../../judge")', 'import("./judge")');
  tests.$schema = "./tests.schema.json";
  const resign = async (input: string): Promise<string> => {
    const m = VOUCHER.exec(input);
    if (!m || !old[m[4]]) return input;
    const body = { openedAt: +m[1], id: m[2], amount: +m[3] };
    if (await validUnder(input, old)) return signer.sign(body);
    const wrong = await signer.sign({ ...body, amount: body.amount + 1 });
    return wrong.replace(`.${body.amount + 1}.`, `.${body.amount}.`);
  };
  for (const t of tests.tests) {
    if (typeof t.input === "string") t.input = await resign(t.input);
    for (const s of t.steps ?? [])
      if (typeof s.input === "string") s.input = await resign(s.input);
  }
  return { js, tests: `${JSON.stringify(tests, null, 2)}\n`, kid: signer.kid };
}
