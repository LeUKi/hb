// 小程序里发红包 (docs/mini-app-design.md §13): what one can be sent with,
// a 红包 made and opened in one go, sent again safely, and what a refusal
// leaves behind (nothing).
import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import type {
  MiniExtras,
  MiniSendInput,
  MiniSendOptions,
  MiniSendResult,
} from "@hb/contracts";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { prepareActivityOpening } from "../src/activities/service";
import { app } from "../src/app";
import { adjustBalance } from "../src/balance/ledger";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { type MiniForum, miniForum } from "./mini-fixtures";

const origin = "https://hb.example.com";
const forum = "https://linux.do";
type Refused = { error: { code: string; message: string } };
let mini: MiniForum;
let count = 0;

beforeAll(async () => {
  mini = await miniForum(
    {
      ...env,
      ADMIN_LINUX_DO_IDS: "",
      NOTICE_QUEUE: undefined,
    } as ApiBindings,
    origin,
  );
  await switchSending(true);
});

/** 网站管理's switch for 发红包 in the app: off until turned on. */
const switchSending = (on: boolean) =>
  env.DB.prepare(
    "UPDATE mini_settings SET send_on=?,version=version+1 WHERE id='global'",
  )
    .bind(Number(on))
    .run();

type Person = { id: string; externalId: string };

/** Someone known here; `seen`: they have signed in on 红包站. */
async function person({ seen = true } = {}): Promise<Person> {
  const id = crypto.randomUUID();
  const externalId = String(860_000 + ++count);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at,profile_seen_at)
     VALUES (?,'linux_do',?,?,?,1,?,?,?)`,
  )
    .bind(
      id,
      externalId,
      `ms_${externalId}`,
      `MS ${externalId}`,
      now,
      now,
      seen ? now : null,
    )
    .run();
  return { id, externalId };
}

const merchantOf = (user: Person, mode?: "real") =>
  createMerchant(mini.bindings, user.id, {
    requestId: crypto.randomUUID(),
    clientId: `mini_send_${crypto.randomUUID()}`,
    label: "我的集市应用",
    secret: "fake-only",
    ...(mode ? { mode } : {}),
  });

async function sender() {
  const user = await person();
  await merchantOf(user);
  return user;
}

/** Invited to 🐟额 (balanceAccessFor), and given some. */
async function give(user: Person, amount: string) {
  await member(user);
  await adjustBalance(mini.bindings, (await person()).id, user.id, {
    requestId: crypto.randomUUID(),
    direction: "add",
    amount,
    reason: "测试",
  });
}
const member = (user: Person) =>
  env.DB.prepare(
    "INSERT OR IGNORE INTO balance_members (user_id,created_at) VALUES (?,?)",
  )
    .bind(user.id, Date.now())
    .run();

const switchBalance = (on: boolean) =>
  env.DB.prepare(
    "UPDATE balance_settings SET hongbao_enabled=?,version=version+1 WHERE id='global'",
  )
    .bind(Number(on))
    .run();

async function call<T>(
  path: string,
  sub: string,
  options: { json?: unknown; bindings?: Partial<ApiBindings> } = {},
) {
  const method = options.json === undefined ? "GET" : "POST";
  const token = await mini.token(path, { sub, htm: method, version: "0.4.0" });
  const ctx = createExecutionContext();
  const response = await app.request(
    `${origin}${path}`,
    {
      method,
      headers: {
        Origin: forum,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body:
        options.json === undefined ? undefined : JSON.stringify(options.json),
    },
    { ...mini.bindings, ...options.bindings } as ApiBindings,
    ctx,
  );
  const body = (await response.json()) as T;
  // What goes on after the answer (a key check) is done for the next call.
  await waitOnExecutionContext(ctx);
  return { status: response.status, body };
}

const optionsOf = async (user: Person, bindings: Partial<ApiBindings> = {}) => {
  const read = await call<MiniSendOptions>(
    "/api/mini/send-options",
    user.externalId,
    { bindings },
  );
  expect(read.status).toBe(200);
  return read.body;
};

const form = (more: Partial<MiniSendInput> = {}): MiniSendInput => ({
  requestId: crypto.randomUUID(),
  funding: "merchant",
  mode: "fixed",
  totalAmount: "3.00",
  count: 3,
  participation: "password",
  passwords: [`社区口令${crypto.randomUUID().slice(0, 8)}`],
  title: "",
  beforeInfo: "",
  deadline: { value: 24, unit: "hours" },
  more: {},
  ...more,
});

const send = <T = MiniSendResult>(
  user: Person,
  input: unknown,
  bindings: Partial<ApiBindings> = {},
) => call<T>("/api/mini/send", user.externalId, { json: input, bindings });

/** The 红包's object with `open` answering for it, the real one at hand. */
const openingAs = (open: (real: () => Promise<Response>) => unknown) => {
  const real = mini.bindings.ACTIVITY_DO;
  return {
    ACTIVITY_DO: {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => ({
        fetch: async (url: string, init: RequestInit) => {
          const answer = () => real.get(id).fetch(url, init);
          return url.endsWith("/open") ? open(answer) : answer();
        },
      }),
    } as unknown as ApiBindings["ACTIVITY_DO"],
  };
};

/** The 红包's object refuses to open it, as `code` says. */
const refusing = (code: string, message: string, status = 409) =>
  openingAs(() => Response.json({ error: { code, message } }, { status }));

const open = <T = MiniSendResult>(
  user: Person,
  { id, version }: { id: string; version: number },
  waiting: boolean,
  bindings: Partial<ApiBindings> = {},
) =>
  call<T>("/api/mini/send-open", user.externalId, {
    json: { id, version, waiting },
    bindings,
  });

const savedBy = (user: Person) =>
  env.DB.prepare("SELECT COUNT(*) AS n FROM activities WHERE author_id=?")
    .bind(user.id)
    .first<number>("n");

type Row = {
  title: string;
  status: string;
  opened_at: number | null;
  funding: string;
  participation_mode: string;
  join_square: number;
  config: string;
};
const rowOf = async (id: string) => {
  const row = await env.DB.prepare("SELECT * FROM activities WHERE id=?")
    .bind(id)
    .first<Row>();
  if (!row) throw new Error("not saved");
  return { ...row, config: JSON.parse(row.config) as Record<string, unknown> };
};

/** Refused, in words, and nothing saved. */
async function refused(
  user: Person,
  input: unknown,
  status: number,
  code: string,
  words: string | RegExp,
) {
  const before = await savedBy(user);
  const { status: got, body } = await send<Refused>(user, input);
  expect([got, body.error.code]).toEqual([status, code]);
  if (typeof words === "string") expect(body.error.message).toContain(words);
  else expect(body.error.message).toMatch(words);
  expect(await savedBy(user)).toBe(before);
}

describe("what a 红包 can be sent with", () => {
  it("asks one to sign in on 红包站 first", async () => {
    // Never here, and here only by a claim: neither is a name to send as.
    const made = await person({ seen: false });
    for (const sub of ["990001", made.externalId]) {
      const { body } = await call<MiniSendOptions>(
        "/api/mini/send-options",
        sub,
      );
      expect(body.instead?.link.to).toBe("/new");
      expect(body.sources).toEqual([]);
      const { status, body: answer } = await call<Refused>(
        "/api/mini/send",
        sub,
        { json: form() },
      );
      expect([status, answer.error.code]).toEqual([403, "SIGN_IN_FIRST"]);
    }
  });

  it("tells a stopped account so, not to sign in", async () => {
    const user = await sender();
    await env.DB.prepare("UPDATE users SET active=0 WHERE id=?")
      .bind(user.id)
      .run();
    for (const [path, json] of [
      ["/api/mini/send-options", undefined],
      ["/api/mini/send", form()],
    ] as const) {
      const { status, body } = await call<Refused>(path, user.externalId, {
        json,
      });
      expect([status, body.error]).toEqual([
        403,
        { code: "ACCOUNT_INACTIVE", message: "这个账号已经停用。" },
      ]);
    }
  });

  it("leads to 红包站 for a 商户, whose key is only typed there", async () => {
    const user = await person();
    const before = await optionsOf(user);
    expect(before.instead).toBeNull();
    expect(before.sources).toMatchObject([
      { key: "merchant", ok: false, link: { to: "/merchant" } },
    ]);
    await refused(user, form(), 409, "SOURCE_UNAVAILABLE", "LDC 商户");
    await merchantOf(user);
    expect((await optionsOf(user)).sources[0]).toMatchObject({
      ok: true,
      text: "从商户「我的集市应用」付",
      maxShareMinor: 80_000,
    });
  });

  it("offers 🐟额 while it pays 红包, with what is there", async () => {
    const user = await sender();
    await switchBalance(false);
    expect((await optionsOf(user)).sources).toHaveLength(1);
    await switchBalance(true);
    try {
      // Not invited: as on 红包站, not shown at all.
      expect((await optionsOf(user)).sources).toHaveLength(1);
      await member(user);
      expect((await optionsOf(user)).sources[1]).toMatchObject({
        key: "balance",
        ok: false,
        link: { to: "/balance" },
      });
      await give(user, "5.00");
      expect((await optionsOf(user)).sources[1]).toMatchObject({
        ok: true,
        availableMinor: 500,
        maxShareMinor: null,
      });
    } finally {
      await switchBalance(false);
    }
  });

  it("describes 更多设置, each with a default", async () => {
    const { fields, more } = await optionsOf(await sender());
    expect(fields.map(({ key }) => key)).toEqual([
      "split",
      "afterClaimInfo",
      "topicUrl",
      "quantityVisibility",
      "joinSquare",
    ]);
    for (const field of fields)
      if (field.type !== "note") expect(field.default).toBeDefined();
    expect(more.link.to).toBe("/new");
    expect(more.rest.link.to).toBe("/new");
    // Each opens /new on a 玩法 that is not here (its `mode`).
    expect(more.modes.map(({ to }) => to)).toEqual([
      "/new?mode=timed_draw",
      "/new?mode=custom",
      "/new?mode=code",
    ]);
  });
});

describe("while 网站管理 has it off", () => {
  const off = async (work: () => Promise<void>) => {
    await switchSending(false);
    try {
      await work();
    } finally {
      await switchSending(true);
    }
  };

  it("leads to 红包站 and sends nothing, but for the 站长", async () => {
    const user = await sender();
    const extras = (bindings: Partial<ApiBindings> = {}) =>
      call<MiniExtras>("/api/mini/extras?place=home", user.externalId, {
        bindings,
      });
    expect((await extras()).body.send).toBe(true);
    await off(async () => {
      expect((await extras()).body.send).toBe(false);
      expect(await optionsOf(user)).toMatchObject({
        instead: { link: { to: "/new" } },
        sources: [],
      });
      await refused(user, form(), 403, "MINI_SEND_OFF", "请到红包站发");
      const own = { ADMIN_LINUX_DO_IDS: user.externalId };
      expect((await extras(own)).body.send).toBe(true);
      expect((await optionsOf(user, own)).instead).toBeNull();
      expect((await send(user, form(), own)).body.state).toBe("opened");
    });
  });

  it("follows one sent before to its end", async () => {
    const user = await sender();
    const out = form();
    expect((await send(user, out)).body.state).toBe("opened");
    const refusal = refusing("REAL_LDC_NOT_ENABLED", "这类红包暂时不能开放");
    const waits = form();
    expect((await send(user, waits, refusal)).body.state).toBe("draft");
    const { body: draft } = await send(user, form(), refusal);
    expect(draft.state).toBe("draft");
    await off(async () => {
      for (const { body } of [
        await send(user, out),
        await send(user, waits),
        await open(user, draft, false),
      ])
        expect(body.state).toBe("opened");
    });
  });

  it("asks a 站长 never here to sign in, not to go elsewhere", async () => {
    await off(async () => {
      const { body } = await call<MiniSendOptions>(
        "/api/mini/send-options",
        "990002",
        { bindings: { ADMIN_LINUX_DO_IDS: "990002" } },
      );
      expect(body.instead?.text).toContain("登录一次");
    });
  });
});

describe("sending", () => {
  it("opens 固定均分 behind a 口令", async () => {
    const user = await sender();
    const { status, body } = await send(user, form());
    expect(status).toBe(200);
    expect(body).toMatchObject({ state: "opened", reason: null });
    expect(body.activity.title).toBe("均分红包 · 3 份");
    expect(body.activity.participationMode).toBe("password");
    const row = await rowOf(body.id);
    expect(row.opened_at).not.toBeNull();
    expect(row).toMatchObject({
      funding: "merchant",
      join_square: 0,
      config: { quantityVisibility: "exact" },
    });
  });

  it("opens 拼手气 without a 口令, with its 更多设置", async () => {
    const user = await sender();
    const { body } = await send(
      user,
      form({
        mode: "random",
        totalAmount: "8.88",
        count: 4,
        participation: "direct",
        // Left in the form from before: not sent on with 无需口令.
        passwords: ["用不上的口令"],
        title: "  周末快乐 ",
        more: {
          split: "bounded_mean_v1",
          afterClaimInfo: "谢谢捧场！",
          topicUrl: "linux.do/t/topic/12345/6",
          quantityVisibility: "fuzzy",
          joinSquare: true,
        },
      }),
    );
    expect(body.state).toBe("opened");
    expect(await rowOf(body.id)).toMatchObject({
      title: "周末快乐",
      participation_mode: "direct",
      join_square: 1,
      config: {
        quantityVisibility: "fuzzy",
        afterClaimInfo: "谢谢捧场！",
        topicUrl: "https://linux.do/t/12345/6",
      },
    });
    const amounts = await env.DB.prepare(
      "SELECT amount_minor AS n FROM reward_inventory WHERE activity_id=?",
    )
      .bind(body.id)
      .all<{ n: number }>();
    const minor = amounts.results.map(({ n }) => n);
    expect(minor.reduce((sum, n) => sum + n, 0)).toBe(888);
    // 支付宝同款: 50% either side of 2.22.
    expect(Math.min(...minor)).toBeGreaterThanOrEqual(111);
    expect(Math.max(...minor)).toBeLessThanOrEqual(333);
  });

  it("sends the same request once, its 🐟 taken once", async () => {
    await switchBalance(true);
    try {
      const user = await person();
      await give(user, "3.00");
      const input = form({ funding: "balance" });
      const first = await send(user, input);
      expect(first.body.state).toBe("opened");
      // Its 🐟 are held now: asked again, that is not 🐟额不足.
      const again = await send(user, input);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ state: "opened", id: first.body.id });
      expect(await savedBy(user)).toBe(1);
      // Two at once, the second before the first is done: still one.
      await give(user, "3.00");
      const twice = form({ funding: "balance" });
      const both = await Promise.all([send(user, twice), send(user, twice)]);
      expect(both.map(({ status }) => status)).toEqual([200, 200]);
      expect(both[0].body.id).toBe(both[1].body.id);
      expect(await savedBy(user)).toBe(2);
      // Asked with what 红包站 would now refuse (a setting gone since):
      // still told what became of it, never that it was not sent.
      const other = await send(user, { ...input, more: { gone: true } });
      expect(other.status).toBe(200);
      expect(other.body).toMatchObject({ state: "opened", id: first.body.id });
      expect(await savedBy(user)).toBe(2);
      await refused(
        user,
        form({ funding: "balance" }),
        409,
        "SOURCE_UNAVAILABLE",
        "没有可用",
      );
    } finally {
      await switchBalance(false);
    }
  });

  it("refuses what cannot be opened, and keeps no draft of it", async () => {
    const user = await sender();
    await refused(
      user,
      form({ totalAmount: "2700.00" }),
      400,
      "INVALID_ACTIVITY",
      "每份最多 800.00 LDC",
    );
    await refused(
      user,
      form({ totalAmount: "1.00", count: 3 }),
      400,
      "INVALID_ACTIVITY",
      /./,
    );
    await refused(
      user,
      form({ passwords: [] }),
      400,
      "INVALID_ACTIVITY",
      "口令",
    );
    await refused(
      user,
      form({ deadline: { value: 91, unit: "days" } }),
      409,
      "DEADLINE_TOO_LONG",
      "90 天",
    );
    await refused(
      user,
      form({ more: { split: "其他" }, mode: "random" }),
      400,
      "INVALID_ACTIVITY",
      "分法",
    );
    await refused(
      user,
      form({ more: { later: true } }),
      409,
      "SETTING_UNKNOWN",
      "重新打开",
    );
    await refused(user, { ...form(), secret: "x" }, 400, "INVALID_SEND", /./);
    await refused(
      user,
      form({ funding: "balance" }),
      409,
      "SOURCE_UNAVAILABLE",
      /./,
    );
  });

  it("holds to what is available of 🐟额 and the week's 份", async () => {
    await switchBalance(true);
    const user = await person();
    try {
      await give(user, "2.00");
      await refused(
        user,
        form({ funding: "balance" }),
        409,
        "BALANCE_INSUFFICIENT",
        /🐟/u,
      );
      await merchantOf(user);
      await env.DB.prepare(
        "UPDATE share_quota_settings SET enabled=1,weekly_shares=2,weekly_shares_plus=2,version=version+1 WHERE id='global'",
      ).run();
      await refused(user, form(), 409, "SHARE_QUOTA_INSUFFICIENT", "不够发");
    } finally {
      await switchBalance(false);
      await env.DB.prepare(
        "UPDATE share_quota_settings SET enabled=0,version=version+1 WHERE id='global'",
      ).run();
    }
  });

  it("only shows a sandbox build of the production site", async () => {
    const user = await sender();
    const production = { MINI_APP_CHANNEL: "production" };
    expect((await optionsOf(user, production)).lookOnly).toBe(true);
    for (const path of ["send", "send-open"]) {
      const { status, body } = await call<Refused>(
        `/api/mini/${path}`,
        user.externalId,
        { json: form(), bindings: production },
      );
      expect([status, body.error.code]).toEqual([403, "LOOK_ONLY"]);
    }
    expect(await savedBy(user)).toBe(0);
  });
});

describe("saved, not opened yet", () => {
  it("says why, and opens when asked again", async () => {
    const user = await sender();
    const input = form();
    const { status, body } = await send(
      user,
      input,
      refusing("OPENING_PAUSED", "暂时不能开放。"),
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({
      state: "draft",
      reason: "暂时不能开放。草稿已保存。",
    });
    expect(body.activity.status).toBe("draft");
    // Only its sender's to open.
    expect((await open(await sender(), body, false)).status).toBe(404);
    const opened = await open(user, body, false);
    expect(opened.body).toMatchObject({ state: "opened", id: body.id });
    expect((await open(user, body, true)).body.state).toBe("opened");
    // The first request again: the same one, open.
    expect((await send(user, input)).body).toMatchObject({
      state: "opened",
      id: body.id,
    });
    expect(await savedBy(user)).toBe(1);
  });

  it("never calls one a draft that may have opened", async () => {
    const user = await sender();
    const failed = () =>
      Response.json(
        { error: { code: "INTERNAL_SERVER_ERROR", message: "请重试" } },
        { status: 500 },
      );
    // Opened, then the answer went wrong or was lost: the row says so.
    for (const lost of [
      async (real: () => Promise<Response>) => {
        await real();
        return failed();
      },
      async (real: () => Promise<Response>) => {
        await real();
        throw new Error("Network connection lost.");
      },
    ]) {
      const { status, body } = await send(user, form(), openingAs(lost));
      expect([status, body.state]).toEqual([200, "opened"]);
      expect(body.activity.status).toBe("active");
    }
    // Not known to have opened: no answer, and the same request finds out.
    const input = form();
    for (const unknown of [
      openingAs(failed),
      openingAs(() => Promise.reject(new Error("Network connection lost."))),
    ]) {
      const { status, body } = await send<Refused>(user, input, unknown);
      expect([status, body.error.code]).toEqual([500, "OPENING_UNCONFIRMED"]);
    }
    const saved = await env.DB.prepare(
      "SELECT id,version FROM activities WHERE author_id=? AND creation_request_id=?",
    )
      .bind(user.id, input.requestId)
      .first<{ id: string; version: number }>();
    if (!saved) throw new Error("not saved");
    expect(
      (await open<Refused>(user, saved, false, openingAs(failed))).status,
    ).toBe(500);
    expect((await send(user, input)).body).toMatchObject({
      state: "opened",
      id: saved.id,
    });
    expect(await savedBy(user)).toBe(3);
  });

  it("gives back one changed on 红包站 first, with its version now", async () => {
    const user = await sender();
    const { body } = await send(
      user,
      form(),
      refusing("OPENING_PAUSED", "暂时不能开放"),
    );
    // A refusal without its full stop is still two sentences.
    expect(body.reason).toBe("暂时不能开放。草稿已保存。");
    await env.DB.prepare("UPDATE activities SET version=version+1 WHERE id=?")
      .bind(body.id)
      .run();
    const changed = {
      state: "draft",
      version: body.version + 1,
      reason:
        "这个红包在红包站改过了。确认没有问题，就可以再试一次。草稿已保存。",
    };
    expect((await open(user, body, true)).body).toMatchObject(changed);
    const again = (await open(user, body, false)).body;
    expect(again).toMatchObject(changed);
    // Changed just as it was being opened: the same words.
    expect(
      (
        await open(
          user,
          again,
          false,
          refusing("ACTIVITY_VERSION_CONFLICT", "红包已更新，请刷新后重试"),
        )
      ).body,
    ).toMatchObject(changed);
    expect((await open(user, again, false)).body.state).toBe("opened");
  });

  it("does not open one changed on 红包站 when only the send is asked again", async () => {
    const user = await sender();
    const input = form();
    // No answer to the first: the app knows no version, and asks with that.
    const lost = await send<Refused>(
      user,
      input,
      openingAs(() => Promise.reject(new Error("Network connection lost."))),
    );
    expect(lost.body.error.code).toBe("OPENING_UNCONFIRMED");
    const at = Date.now() + 7 * 86_400_000;
    const timed = await env.DB.prepare(
      "UPDATE activities SET version=version+1,scheduled_open_at=? WHERE author_id=? AND creation_request_id=? RETURNING id",
    )
      .bind(at, user.id, input.requestId)
      .first<string>("id");
    for (let again = 0; again < 2; again += 1) {
      const { status, body } = await send(user, input);
      expect(status).toBe(200);
      expect(body).toMatchObject({
        state: "draft",
        id: timed,
        version: 2,
        reason:
          "这个红包在红包站改过了。确认没有问题，就可以再试一次。草稿已保存。",
      });
    }
    // Its time still stands.
    expect(
      await env.DB.prepare(
        "SELECT opened_at,scheduled_open_at FROM activities WHERE id=?",
      )
        .bind(timed)
        .first(),
    ).toEqual({ opened_at: null, scheduled_open_at: at });
    // Seen as it is now, it opens; the send then says so.
    const { body } = await send(user, input);
    expect((await open(user, body, false)).body.state).toBe("opened");
    expect((await send(user, input)).body).toMatchObject({
      state: "opened",
      id: timed,
    });
    expect(await savedBy(user)).toBe(1);
  });

  it("waits for the 商户's key check, then opens or says what it found", async () => {
    const user = await person();
    const merchant = await merchantOf(user);
    const verified = (status: string) =>
      env.DB.prepare(
        "UPDATE merchant_credentials SET verification_status=? WHERE merchant_id=?",
      )
        .bind(status, merchant.id)
        .run();
    const { body } = await send(
      user,
      form(),
      refusing("MERCHANT_CREDENTIALS_CHECKING", "正在检查。草稿已保存。"),
    );
    expect(body).toMatchObject({ state: "checking", reason: null });
    await verified("checking");
    expect((await open(user, body, true)).body.state).toBe("checking");
    await verified("rejected");
    const rejected = (await open(user, body, true)).body;
    expect(rejected.state).toBe("draft");
    expect(rejected.reason).toContain("草稿已保存");
    await verified("passed");
    expect((await open(user, body, true)).body.state).toBe("opened");
  });
});

describe("the 商户's key", () => {
  /** Real LDC may be sent, and Credit answers for the key as `accepts` says. */
  async function live(
    run: (
      bindings: Partial<ApiBindings>,
      credit: { accepts: boolean; asked: () => number },
    ) => Promise<void>,
  ) {
    const allow = (on: boolean) =>
      env.DB.prepare(
        "UPDATE platform_controls SET version=version+1,allow_real_open=? WHERE id='global'",
      )
        .bind(Number(on))
        .run();
    const credit = { accepts: true, asked: () => fetched.mock.calls.length };
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        credit.accepts
          ? Response.json(
              { code: -1, msg: "订单不存在或已完成" },
              { status: 404 },
            )
          : Response.json({ code: -1, msg: "商户信息不存在" }, { status: 400 }),
      );
    await allow(true);
    try {
      await run({ APP_ENV: "production", LDC_NETWORK_MODE: "live" }, credit);
    } finally {
      fetched.mockRestore();
      await allow(false);
    }
  }
  /** Last checked `minutes` ago, with that result. */
  const checked = (merchantId: string, status: string, minutes: number) => {
    const at = Date.now() - minutes * 60_000;
    return env.DB.prepare(
      "UPDATE merchant_credentials SET verification_status=?,verification_checked_at=?,verification_started_at=?,verification_next_at=? WHERE merchant_id=?",
    )
      .bind(status, at, at, at + 30_000, merchantId)
      .run();
  };
  const standsAs = (merchantId: string) =>
    env.DB.prepare(
      "SELECT verification_status FROM merchant_credentials WHERE merchant_id=?",
    )
      .bind(merchantId)
      .first<string>("verification_status");

  it("keeps its pass as the form opens, however old", () =>
    live(async (bindings, credit) => {
      const user = await person();
      const merchant = await merchantOf(user, "real");
      // The 红包 they have out are paid on that pass: neither looking nor a
      // send that is refused may put it at stake.
      await checked(merchant.id, "passed", 24 * 60);
      expect((await optionsOf(user, bindings)).sources[0]?.ok).toBe(true);
      const refusal = await send<Refused>(
        user,
        form({ deadline: { value: 91, unit: "days" } }),
        bindings,
      );
      expect(refusal.body.error.code).toBe("DEADLINE_TOO_LONG");
      expect(credit.asked()).toBe(0);
      expect(await standsAs(merchant.id)).toBe("passed");
      // The opening checks it, as 保存并开放 on 红包站 does.
      const input = form();
      const checking = {
        ...bindings,
        ...refusing("MERCHANT_CREDENTIALS_CHECKING", "正在检查。草稿已保存。"),
      };
      const { body } = await send(user, input, checking);
      expect(body).toMatchObject({ state: "checking", version: 1 });
      expect(credit.asked()).toBe(0);
      const check = await prepareActivityOpening(
        { ...mini.bindings, ...bindings },
        body.id,
        user.id,
      );
      expect(await standsAs(merchant.id)).toBe("checking");
      await check?.();
      expect(credit.asked()).toBe(1);
      expect(await standsAs(merchant.id)).toBe("passed");
      // That is no change to the 红包: the same send goes on to open it.
      expect((await send(user, input, checking)).body).toMatchObject({
        state: "checking",
        id: body.id,
        version: 1,
      });
    }));

  it("is checked again once turned down or not reached, not twice in a row", () =>
    live(async (bindings, credit) => {
      const user = await person();
      const merchant = await merchantOf(user, "real");
      await checked(merchant.id, "rejected", 5);
      credit.accepts = false;
      // Only looking (a sandbox build on the production site) checks nothing.
      await optionsOf(user, { ...bindings, MINI_APP_CHANNEL: "production" });
      expect(credit.asked()).toBe(0);
      expect((await optionsOf(user, bindings)).sources[0]?.ok).toBe(true);
      // Within the cooldown what was found stands, here and in sending.
      expect((await optionsOf(user, bindings)).sources[0]).toMatchObject({
        ok: false,
        link: { to: "/merchant" },
      });
      const refusal = await send<Refused>(user, form(), bindings);
      expect([refusal.status, refusal.body.error.code]).toEqual([
        409,
        "SOURCE_UNAVAILABLE",
      ]);
      expect(await savedBy(user)).toBe(0);
      expect(credit.asked()).toBe(1);
      // Accepted again: sending finds out by itself.
      await checked(merchant.id, "rejected", 5);
      credit.accepts = true;
      const { body } = await send(user, form(), {
        ...bindings,
        ...refusing("MERCHANT_CREDENTIALS_CHECKING", "正在检查。草稿已保存。"),
      });
      expect(body.state).toBe("checking");
      expect(credit.asked()).toBe(2);
      expect(await standsAs(merchant.id)).toBe("passed");
      // Credit not reached the last time: the form finds out too.
      await checked(merchant.id, "unavailable", 5);
      expect((await optionsOf(user, bindings)).sources[0]?.ok).toBe(true);
      expect(credit.asked()).toBe(3);
      expect(await standsAs(merchant.id)).toBe("passed");
    }));
});
