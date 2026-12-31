// npm run page (docs/judge-page-design.md §11.10): the simulator, a 红包 page
// on this computer to build a 附带网页 against. Two servers: the 红包 page
// itself (cli/page/host.html and the SDK it serves) on 127.0.0.1, and the
// page's folder on localhost — another site, as online — where
// https://hb.lafi.sh/sdk/v1.js is pointed at the first; a page under an
// 地址参数 (docs/judge-address-design.md §8) is the service at that
// address, passed through the second the same way. Submissions are
// judged by judge.js as npm run simulate judges them (runtime/scenario.mjs):
// setup() first, then state, each person's pending and the pool carried
// forward. A wake() runs once the 红包's clock is at its time, before
// whatever comes after it (docs/judge-wake-design.md §8). play.mjs plays
// one that way, hook-play.mjs a judge.js written with hooks.
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, relative, resolve } from "node:path";
import {
  defaultCount,
  namesHooks,
  pageOf,
  resolveBackend,
  TEST_DEFAULTS,
  TEST_HONGBAO_ID,
  TEST_SEED,
  unclaimedOf,
} from "../../runtime/index.mjs";
import { EVENTS_PATH, takePush } from "./backend-push.mjs";
import { AUTHOR, avatarOf, GUEST, iso } from "./desk.mjs";
import {
  KitError,
  keyLines,
  localAddressLines,
  localOrigin,
  readJudge,
  readLocalKeys,
  readText,
} from "./files.mjs";
import { startForm } from "./form.mjs";
import { openHookPlay } from "./hook-play.mjs";
import { openGame } from "./play.mjs";
import { openSandbox } from "./sandbox.mjs";
import {
  bodyOf,
  closeBoth,
  json,
  listenBoth,
  proxyPage,
  servePage,
} from "./serve.mjs";
import { INFO_PATH, localInfo, localSigner, SENDER_ID } from "./signer.mjs";

import { paramsOf } from "./simulate.mjs";
import { paramsIn, readHookSimulation, readSimulation } from "./simulation.mjs";
import { shownYuan, unitNow, yuan } from "./words.mjs";

export { avatarOf, GUEST };

/** One 加注 from the toolbar, in 最小单位: 10 🐟. */
const RAISE = 1000;

const HOUR = 3_600_000;
const DAY = 86_400_000;
const DEFAULT_PEOPLE = ["小明", "小红", "小刚"];

/** A backend that is itself on this computer (an 地址参数 filled so). */
const backendHere = (backend) =>
  backend && /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(backend)
    ? backend
    : null;

/** `[folder]`, `--form`, `--port 8730`, `--cooldown 3`, `--param abc`, `--live`, `--local http://127.0.0.1:8796`, `--shot`, `--play`. */
function readArgs(args) {
  const options = {
    folder: null,
    form: false,
    port: 8730,
    // As the site's: 2 seconds between one person's submissions.
    cooldown: 2,
    param: null,
    live: false,
    local: null,
    shot: false,
    play: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const [name, inline] = arg.split("=", 2);
    const value = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (args[index] === undefined)
        throw new KitError(`${name} 后面要写一个数`);
      return args[index];
    };
    if (name === "--port") {
      options.port = Number(value());
      if (!Number.isInteger(options.port) || options.port < 0)
        throw new KitError("--port 要是端口号");
    } else if (name === "--cooldown") {
      options.cooldown = Number(value());
      if (!Number.isFinite(options.cooldown) || options.cooldown < 0)
        throw new KitError("--cooldown 要是秒数");
    } else if (name === "--param") {
      // 链接参数: the ?p= the 红包 page is opened with (hb.ready().param).
      options.param = value();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(options.param))
        throw new KitError("--param 要是 1–64 个字母、数字、- 或 _");
    } else if (name === "--local") {
      options.local = localOrigin(value());
      options.live = true;
    } else if (arg === "--form") options.form = true;
    else if (arg === "--live") options.live = true;
    else if (arg === "--shot") options.shot = true;
    else if (arg === "--play") options.play = true;
    else if (!arg.startsWith("--")) options.folder = arg;
  }
  return options;
}

/**
 * The 红包 and its params from simulate.json (`text`), or the tests' default
 * 红包 without it; the people to be, in the order they first appear. `hooks`
 * are those judge.js exports, null for the old style.
 */
function planOf(text, hooks) {
  if (text === null) {
    const now = TEST_DEFAULTS.now;
    return {
      now,
      hongbao: {
        ...TEST_DEFAULTS.hongbao,
        count: defaultCount(TEST_DEFAULTS.hongbao.total),
        minEach: 1,
        openedAt: hooks ? now : now - HOUR,
        endsAt: now + DAY,
      },
      seed: TEST_SEED,
      params: {},
      ...(hooks ? { steps: [] } : {}),
      people: DEFAULT_PEOPLE,
    };
  }
  const read = hooks ? readHookSimulation(text, hooks) : readSimulation(text);
  if ("problem" in read) throw new KitError(read.problem);
  const people = [
    ...new Set(
      hooks
        ? read.plan.steps.flatMap(({ who }) => who ?? [])
        : read.plan.submissions.map(({ who }) => who),
    ),
  ];
  return { ...read.plan, people: people.length > 0 ? people : DEFAULT_PEOPLE };
}

/** A push in one line: turned down and why, or what became of its items. */
function pushedLine({ status, body }) {
  if (body.error?.message) return `没收（${status}）：${body.error.message}`;
  if (body.status === "failed") return `判定器报错：${body.error}`;
  if (!body.total) return body.ends ? "红包结束了" : "执行了";
  const done = body.results.filter(({ result }) => result === "done").length;
  return `${body.total} 条，判定了 ${done} 条`;
}

/**
 * Starts both servers for the kit at `root` (judge.js, simulate.json,
 * page/): `{ hostUrl, pageUrl, close }`, or a KitError said as it is.
 */
export async function startPage({
  root,
  port = 8730,
  cooldown = 0,
  param = null,
  live = false,
  local = null,
  shot = false,
  print = console.log,
}) {
  const code = await readJudge(root);
  const folder = join(root, "page");
  const file = join(root, "simulate.json");
  const text = existsSync(file) ? await readText(file, "simulate.json") : null;
  // One with hooks is read once it is known which it has.
  let plan = namesHooks(code) ? null : planOf(text, null);
  const keys = live ? await readLocalKeys(root) : {};
  const signer = await localSigner();
  const [host, sdk] = await Promise.all([
    readFile(new URL("../page/host.html", import.meta.url), "utf8"),
    readFile(new URL("../page/sdk-v1.js", import.meta.url), "utf8"),
  ]);
  let hostUrl = "";
  let pageOrigin = "";
  let game;
  // Opened once the simulator's address is known (the token's issuer):
  // nothing asks the servers before startPage returns.
  let sandbox;
  let params;
  let served = null;
  /** The backend it takes events from, and what that pushed before. */
  let backend = null;
  const pushed = new Map();
  /** What the pushes did, for the window's 日志; it asks for those since. */
  const pushLines = [];
  let paged = true;
  const reopen = async () => {
    const open = sandbox.style === "hooks" ? openHookPlay : openGame;
    game = await open({
      sandbox,
      plan,
      params: params.values,
      hostUrl,
      cooldown,
      live: live || local !== null,
      print,
    });
    pushed.clear();
  };

  const entry = () => {
    const { names = null, pageOnly = false } = sandbox.declarations.hooks ?? {};
    return names
      ? {
          pageOnly,
          joinOnly: !names.includes("onUserSubmit"),
        }
      : {};
  };

  const hostServer = createServer(async (request, response) => {
    const url = new URL(request.url, hostUrl);
    try {
      if (request.method === "GET" && url.pathname === "/")
        return response
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(
            host.replace(
              "__CONFIG__",
              JSON.stringify({
                hostUrl,
                /** null: no 附带网页. */
                pageUrl: !paged
                  ? null
                  : served
                    ? `${pageOrigin}${new URL(served).pathname}`
                    : `${pageOrigin}/`,
                pageOrigin,
                people: [...plan.people, GUEST],
                guest: GUEST,
                /** A backend pushes: what it did comes by asking. */
                pushes: backend !== null,
                cooldown,
                param,
                // What the toolbar's 加注 puts in; null for a judge without it.
                raise: game.raises
                  ? { amount: RAISE, text: shownYuan(RAISE) }
                  : null,
                // The 红包 as its sender starts it from this judge.
                // 模拟器里每个人的头像：一个带名字首字的色块（真的红包站是 LINUX DO 的头像）
                avatars: Object.fromEntries(
                  plan.people.map((who) => [who, avatarOf(who)]),
                ),
                hongbao: {
                  author: AUTHOR,
                  prompt: sandbox.declarations.hongbao?.prompt ?? "",
                  note: sandbox.declarations.hongbao?.note ?? "",
                  pageAutoOpen:
                    sandbox.declarations.hongbao?.pageAutoOpen === true,
                  // How people take part (the site's lib/judge-entry.ts).
                  ...entry(),
                  total: yuan(plan.hongbao.total),
                  unit: unitNow(),
                },
              }).replaceAll("<", "\\u003c"),
            ),
          );
      if (request.method === "GET" && url.pathname === "/sdk/v1.js")
        return response
          .writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(sdk);
      if (request.method === "GET" && url.pathname === "/api/state") {
        await game.catchUp();
        return json(response, game.state());
      }
      if (request.method === "GET" && url.pathname === "/api/me")
        return json(response, game.me(url.searchParams.get("who")));
      if (request.method === "GET" && url.pathname === "/api/pushes")
        return json(
          response,
          pushLines.slice(Number(url.searchParams.get("from"))),
        );
      if (request.method === "GET" && url.pathname === "/api/people")
        return json(response, game.people());
      if (request.method === "GET" && url.pathname === "/api/mine")
        return json(
          response,
          game.mine(url.searchParams.get("who"), url.searchParams.get("next")),
        );
      if (request.method === "GET" && url.pathname === "/api/reminders")
        return json(
          response,
          game.reminders?.(url.searchParams.get("who")) ?? [],
        );
      if (request.method === "POST" && url.pathname === "/api/remind") {
        const { who, keys, on, reserve } = await bodyOf(request);
        const answer = game.remind?.(who, keys, on === true, reserve === true);
        if (answer?.saved)
          print(`${who} ${on ? "打开" : "关掉"}了提醒 ${keys.join("、")}`);
        return json(response, answer ?? { saved: false, reason: "gone" });
      }
      // hb.join(): no input; else what the box or hb.submit() sent.
      if (
        request.method === "POST" &&
        (url.pathname === "/api/submit" || url.pathname === "/api/join")
      ) {
        const { who, input, param } = await bodyOf(request);
        const joins = url.pathname === "/api/join";
        if (typeof who !== "string" || (!joins && typeof input !== "string"))
          return json(response, { error: "who 和 input 要是字符串" }, 400);
        const answer = joins
          ? await (game.join?.(who, param) ?? {
              result: {
                judged: false,
                reason: "error",
                message: "这个红包不用先参加，直接提交就行",
              },
              line: `${who} 参加：judge.js 没写 onUserJoin`,
            })
          : await game.submit(who, input, param);
        print(answer.line);
        for (const line of answer.logs ?? []) print(`    ${line}`);
        return json(response, { ...answer, state: game.state() });
      }
      // 认人 (docs/page-identity-design.md §4): signed with this run's own
      // key, iss this fake page's address; a server under development
      // checks it against these keys, and only the site's once live.
      if (
        request.method === "GET" &&
        url.pathname === "/api/page-identity/keys"
      )
        return json(response, { keys: [signer.publicKey] }, 200, {
          "access-control-allow-origin": "*",
        });
      // 红包信息 (docs/judge-address-design.md §13.4), as the simulator
      // plays the 红包: ended once fast-forwarded to its deadline.
      if (request.method === "GET" && url.pathname === INFO_PATH)
        return json(
          response,
          localInfo({
            code,
            declarations: sandbox.declarations.params,
            values: params.values,
            ended: game.state().hongbao.status === "ended",
            shown: game.scenario.shown,
            hongbao: game.scenario.hongbao,
            unclaimed: unclaimedOf(game.scenario),
            raises: game.raises,
            page: pageOf(sandbox.declarations.meta, params.values, {
              local: true,
            }),
          }),
          200,
          { "access-control-allow-origin": "*" },
        );
      // 后端推送事件: the game's own server, as it calls the site.
      if (request.method === "POST" && url.pathname === EVENTS_PATH) {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const answer = await takePush(
          {
            authorization: request.headers.authorization,
            bytes: Buffer.concat(chunks),
          },
          {
            game,
            backend,
            names: sandbox.declarations.hooks?.names ?? [],
            local: local ?? backendHere(backend),
            site: hostUrl,
            known: pushed,
            print,
          },
        );
        pushLines.push(`后端推送：${pushedLine(answer)}`);
        return json(response, answer.body, answer.status);
      }
      if (request.method === "POST" && url.pathname === "/api/identity") {
        const { who, nonce } = await bodyOf(request);
        if (typeof who !== "string" || who === GUEST)
          return json(response, { error: "没登录" }, 400);
        // Their picture is the simulator's (the site's is their LINUX DO one).
        const { id, username, name, level, avatar } = game.userOf(who);
        const user = { id: String(id), username, name, level, avatar };
        const identity = await signer.identity({
          iss: hostUrl,
          // A page on its own service: that service's origin, as online.
          aud: served ? new URL(served).origin : pageOrigin,
          user,
          hongbao: TEST_HONGBAO_ID,
          sender: SENDER_ID,
          nonce: typeof nonce === "string" ? nonce : undefined,
          // Only where 参加 comes first, as the site has it.
          joined: game.state().hongbao.joins ? game.me(who).joined : undefined,
        });
        print(`${who} 的身份令牌签给了网页（10 分钟）`);
        // The token's iat and exp stay this computer's, as a server checks
        // them; expiresAt is on the red packet's clock, like hb.now().
        return json(response, {
          ...identity,
          expiresAt: iso(Date.parse(identity.expiresAt) + game.offset()),
        });
      }
      if (request.method === "POST" && url.pathname === "/api/reserve") {
        const { who, count } = await bodyOf(request);
        const kept = Number.isInteger(count) ? game.reserve(who, count) : null;
        if (kept !== null) print(`${who} 预留微通知，一共 ${kept} 条`);
        return json(response, { notices: kept });
      }
      if (request.method === "POST" && url.pathname === "/api/raise") {
        const { who, amount } = await bodyOf(request);
        if (typeof who !== "string" || who === GUEST)
          return json(response, { error: "没登录" }, 400);
        if (!Number.isSafeInteger(amount) || amount < 1)
          return json(response, { error: "amount 要是正整数" }, 400);
        const line = await game.raise(who, amount);
        print(line);
        return json(response, { line, state: game.state() });
      }
      if (request.method === "POST" && url.pathname === "/api/wake") {
        await game.jump();
        return json(response, { state: game.state() });
      }
      if (request.method === "POST" && url.pathname === "/api/end") {
        const settled = await game.end();
        print(
          settled.length > 0
            ? `快进到截止：还没结算的人一起结算：${settled.join("、")}`
            : "快进到截止",
        );
        return json(response, { settled, state: game.state() });
      }
      if (request.method === "POST" && url.pathname === "/api/reset") {
        await reopen();
        print("重新开始");
        return json(response, { state: game.state() });
      }
      response.writeHead(404).end();
    } catch (error) {
      json(
        response,
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });
  const pageServer = createServer((request, response) =>
    (served
      ? proxyPage(
          new URL(served).origin,
          `${hostUrl}/sdk/v1.js`,
          request,
          response,
        )
      : servePage(folder, `${hostUrl}/sdk/v1.js`, request, response)
    ).catch(() => response.writeHead(500).end()),
  );
  ({ hostUrl, pageOrigin } = await listenBoth(hostServer, pageServer, port));
  sandbox = await openSandbox(code, {
    live: live || local !== null,
    local,
    keys,
    params: plan ? plan.params : paramsIn(text ?? "{}"),
    // What the judgment's requests carry (judge-address §12.5).
    token: { iss: `${hostUrl}/judge`, sender: SENDER_ID, ...signer.key },
  });
  if (live)
    for (const line of keyLines(
      sandbox.declarations.params,
      keys,
      sandbox.values,
    ))
      print(line);
  const fail = async (problem) => {
    await sandbox.close();
    hostServer.close();
    pageServer.close();
    throw new KitError(problem);
  };
  if ("problems" in sandbox.network)
    await fail(sandbox.network.problems.join("\n"));
  if (sandbox.declarations.problems.length > 0)
    await fail(sandbox.declarations.problems.join("\n"));
  if (!plan)
    try {
      plan = planOf(text, sandbox.declarations.hooks?.names ?? null);
    } catch (error) {
      await fail(error.message);
    }
  if (plan.hongbao.points && sandbox.declarations.meta?.points !== true)
    await fail(
      "hongbao.points（三方积分红包）只能用在 meta 里写了 points: true 的判定器上",
    );
  params = await paramsOf(plan.params, plan.hongbao, sandbox);
  if ("problem" in params) await fail(params.problem);
  for (const line of localAddressLines(
    sandbox.declarations.params,
    params.values,
  ))
    print(line);
  backend = resolveBackend(
    sandbox.declarations.hooks?.backend ?? null,
    params.values,
  );
  // meta.page under an 地址参数: the service there, not page/.
  const pageRef = sandbox.declarations.meta?.page;
  // --local: a meta.page written as an address, from the service here.
  served =
    typeof pageRef === "object"
      ? pageOf(sandbox.declarations.meta, params.values, { local: true })
      : local && typeof pageRef === "string"
        ? `${local}${new URL(pageRef).pathname}`
        : null;
  if (typeof pageRef === "object" && !served)
    await fail(
      `meta.page 放在地址参数 ${pageRef.param} 下：simulate.json 的 params 里要填 ${pageRef.param}`,
    );
  if (!served && !existsSync(join(folder, "index.html"))) {
    // A judge played in the 红包 page alone, its backend pushing: no window.
    paged = !backend || pageRef !== undefined;
    if (paged || shot) await fail("找不到 page/index.html");
  }

  try {
    await reopen();
  } catch (error) {
    hostServer.close();
    pageServer.close();
    await sandbox.close();
    throw error;
  }
  return {
    hostUrl,
    pageUrl: pageOrigin,
    /** Whether there is a 附带网页 to show. */
    paged,
    network: sandbox.addresses,
    /** The service a page under an 地址参数 is passed through to. */
    served,
    /** Where a backend of its own pushes to, when judge.js declares one. */
    events: backend && `${hostUrl}${EVENTS_PATH}`,
    /** judge.js's own page to fill the params on, for --form; null for none. */
    form: sandbox.declarations.form,
    /**
     * --play: simulate.json's submissions, judged in order, each after the
     * wake()s due by its time; with hooks its steps, up to its end.
     */
    play: async (say = print) => {
      let told = 0;
      const tellWakes = () => {
        for (const { text } of game.wakes.slice(told)) say(`  ${text}`);
        told = game.wakes.length;
      };
      for (const step of plan.steps ?? []) {
        const { hook, who, input, param, at, fetch } = step;
        if (at === undefined || hook === "onHongbaoEnd") continue;
        while (!game.paused && game.state().wake?.at <= at) await game.jump();
        game.until(at);
        if (step.raise) await game.raise(who ?? AUTHOR, step.raise);
        let line = null;
        if (hook === "onUserJoin")
          ({ line } = await game.join(who, param, fetch));
        else if (hook === "onUserSubmit")
          ({ line } = await game.submit(who, input, param, fetch));
        else if (hook === "onHongbaoRaise")
          line = await game.raiseAll(
            step.raises.map(({ username, amount }) => ({ username, amount })),
          );
        else
          await game.push(
            hook === "onBackendEvent"
              ? { id: "event", ...step.event }
              : { id: "event", users: [{ id: step.user.id, input }] },
            fetch,
          );
        tellWakes();
        if (line) say(`  ${line}`);
      }
      for (const { who, input, param, at } of plan.submissions ?? []) {
        while (!game.paused && game.scenario.wake?.dueAt <= at)
          await game.jump();
        game.until(at);
        const answer = await game.submit(who, input, param);
        tellWakes();
        say(`  ${answer.line}`);
      }
    },
    close: async () => {
      await closeBoth(hostServer, pageServer);
      await sandbox.close();
    },
  };
}

/** npm run page: starts, says where, and runs until Ctrl+C. */
export async function pageCommand({
  dir,
  args = [],
  cwd = dir,
  print = console.log,
}) {
  const options = readArgs(args);
  const root = options.folder ? resolve(cwd, options.folder) : dir;
  if (options.shot)
    return shotCommand({
      root,
      out: join(cwd, "shots"),
      form: options.form,
      play: options.play,
      live: options.live,
      local: options.local,
      print,
    });
  if (options.form) return formCommand({ root, options, print });
  const page = await startPage({ root, ...options, print });
  print(`模拟器：${page.hostUrl}`);
  print(
    !page.paged
      ? "网页：没有（没有 page/index.html，只在红包页上玩）"
      : page.served
        ? `网页：${page.served}（经 ${page.pageUrl} 打开；身份令牌的 aud 是 ${new URL(page.served).origin}，sender 是 ${SENDER_ID}，红包信息在 ${page.hostUrl}${INFO_PATH}）`
        : `网页：${options.folder ? `${options.folder.replace(/\/$/, "")}/` : ""}page/index.html（从 ${page.pageUrl} 打开）`,
  );
  if (page.network)
    print(
      options.local
        ? `联网：${page.network.join("、")}（--local：带 X-Hb-Token 的请求改发到 ${options.local}，路径不变）`
        : options.live
          ? `联网：${page.network.join("、")}（--live：从这台电脑真的发出去）`
          : `联网：${page.network.join("、")}（请求没有返回；加 --live 真的发出去）`,
    );
  if (page.events)
    print(
      `后端推送：推到 ${page.events}，令牌的 aud 写 ${page.hostUrl}${options.local ? `；公钥从 ${options.local} 取` : "（要加 --local http://127.0.0.1:端口，才知道去哪里取公钥）"}`,
    );
  if (options.cooldown > 0)
    print(`冷却：每人每次提交后等 ${options.cooldown} 秒`);
  if (options.param)
    print(
      `链接参数：红包页带着 ?p=${options.param} 打开（hb.ready() 的 param）`,
    );
  if (page.form)
    print(
      `填参数的网页（${page.form.page}）：加 --form 打开发红包时填参数的那一步`,
    );
  return untilStopped(page, print);
}

/** Runs until Ctrl+C. */
async function untilStopped(page, print) {
  print("改了网页刷新就行；改了 judge.js 要 Ctrl+C 再运行一次");
  await new Promise((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await page.close();
  return { exitCode: 0 };
}

/** npm run page -- --form: the step where a sender fills the params (form.mjs). */
async function formCommand({ root, options, print }) {
  const page = await startForm({ root, ...options, print });
  print(`模拟器（用网页填参数）：${page.hostUrl}`);
  print(
    page.served
      ? `网页：${page.served}（经 ${page.pageUrl} 打开）`
      : `网页：${options.folder ? `${options.folder.replace(/\/$/, "")}/` : ""}page/${page.file}（从 ${page.pageUrl} 打开）`,
  );
  print(
    page.from
      ? `参数从 ${page.from} 的 params 开始，时间挪到了今天`
      : "参数从默认值开始",
  );
  return untilStopped(page, print);
}

/**
 * A browser to take the shots with (docs/kit-simulator-design.md §4): this
 * machine's Chrome, then Edge, then a Chromium Playwright downloaded; the
 * driver is the kit's playwright-core (the site's repository has it
 * through @playwright/test).
 */
async function browserOf() {
  let chromium;
  for (const name of ["playwright-core", "@playwright/test"])
    try {
      ({ chromium } = await import(name));
      break;
    } catch {
      // The next one.
    }
  if (!chromium)
    throw new KitError(
      "没有 playwright-core：在开发包目录里运行 npm install（只装驱动，不带浏览器）",
    );
  // The kit has playwright-core only: `npx playwright` would fetch the
  // latest playwright, whose Chromium build this driver does not look for,
  // so the hint names the kit's own bin. The bundled try's error says why
  // it failed (not there, or on Linux the system libraries); only its
  // first line, as the rest suggests `npx playwright` again (sweep
  // 2026-11-21). Tests skip on the 没找到浏览器 prefix.
  let last;
  for (const channel of ["chrome", "msedge", undefined])
    try {
      return await chromium.launch(channel ? { channel } : {});
    } catch (error) {
      last = error;
    }
  const why = String(last?.message ?? last ?? "").split("\n")[0];
  throw new KitError(
    `没找到浏览器：装 Chrome 或 Edge，或者在开发包目录里运行 npx playwright-core install chromium（约 150 MB；Linux 上加 --with-deps 连系统库一起装）${why ? `\n${why}` : ""}`,
  );
}

/** The 红包 and its page, as --shot takes them. */
const PAGE_SHOTS = [
  {
    file: "wide.png",
    what: "宽屏，网页窗口打开",
    size: { width: 1440, height: 900 },
    query: "layout=wide&open=1&accept=1",
    part: null,
    connects: true,
  },
  {
    file: "wide-720.png",
    what: "1280×720 的屏幕，网页窗口打开",
    size: { width: 1280, height: 720 },
    query: "layout=wide&open=1&accept=1",
    part: null,
    connects: true,
  },
  {
    file: "phone.png",
    what: "手机，抽屉露一条",
    size: { width: 600, height: 1040 },
    query: "layout=phone&open=0&accept=1",
    part: ".phone-screen",
    connects: false,
  },
  {
    file: "phone-open.png",
    what: "手机，抽屉拉起",
    size: { width: 600, height: 1040 },
    query: "layout=phone&open=1&accept=1",
    part: ".phone-screen",
    connects: true,
  },
  {
    file: "phone-turned.png",
    what: "手机横过来，抽屉拉起",
    size: { width: 1100, height: 640 },
    query: "layout=phone&turn=1&open=1&accept=1",
    part: ".phone-screen",
    connects: true,
  },
];

/** With --form: the step where a sender fills the params. */
const FORM_SHOTS = [
  {
    file: "form.png",
    what: "宽屏，发红包时填参数的网页",
    size: { width: 1440, height: 900 },
    query: "layout=wide",
    part: null,
    connects: true,
  },
  {
    file: "form-phone.png",
    what: "手机，填参数的网页",
    size: { width: 900, height: 1000 },
    query: "layout=phone",
    part: "#step",
    connects: true,
  },
];

/**
 * npm run page --shot: the simulator in a browser no one sees, five
 * shots (wide with the page open, a smaller 1280×720 screen the same way,
 * the phone with its sheet down, and up, and turned on its side with the
 * sheet up), and what went wrong in the page: its errors, requests that failed,
 * whether it reached the SDK. With --form two, of the step where a sender
 * fills the params. Not 0 when something did.
 */
export async function shotCommand({
  root,
  out,
  form = false,
  play,
  live,
  local = null,
  print,
}) {
  const page = await (form
    ? startForm({ root, port: 0, local, print: () => {} })
    : startPage({
        root,
        port: 0,
        live,
        local,
        shot: true,
        print: () => {},
      }));
  let browser;
  try {
    if (play && !form) {
      print("先按 simulate.json 提交：");
      await page.play(print);
    }
    browser = await browserOf();
    const problems = [];
    const notes = [];
    const pageOrigin = page.pageUrl;
    const watch = (tab) => {
      tab.on("console", (message) => {
        if (message.type() !== "error") return;
        const at = message.location();
        if (!at.url?.startsWith(pageOrigin)) return;
        problems.push(
          `网页报错：${message.text()}（${at.url.slice(pageOrigin.length) || "/"}${at.lineNumber ? ` 第 ${at.lineNumber + 1} 行` : ""}）`,
        );
      });
      tab.on("pageerror", (error) =>
        problems.push(`网页里没接住的异常：${error.message}`),
      );
      tab.on("requestfailed", (request) => {
        if (request.url().startsWith(pageOrigin))
          problems.push(
            `加载失败：${request.method()} ${request.url()}（${request.failure()?.errorText ?? "失败"}）`,
          );
      });
      tab.on("response", (response) => {
        if (response.url().startsWith(pageOrigin) && response.status() >= 400)
          problems.push(
            `加载失败：${response.request().method()} ${response.url()}（${response.status()}）`,
          );
      });
    };
    await mkdir(out, { recursive: true });
    const shots = form ? FORM_SHOTS : PAGE_SHOTS;
    let connected = true;
    for (const shot of shots) {
      const tab = await browser.newPage({ viewport: shot.size });
      watch(tab);
      await tab.goto(`${page.hostUrl}/?${shot.query}`);
      await tab.waitForFunction(() => window.__sim?.built === true, null, {
        timeout: 15_000,
      });
      if (shot.connects) {
        const said = await tab
          .waitForFunction(
            () => Object.keys(window.__sim.connected).length > 0,
            null,
            { timeout: 8_000 },
          )
          .then(
            () => true,
            () => false,
          );
        connected &&= said;
      }
      // Fonts, images and the page's first drawing.
      await tab.waitForTimeout(1_000);
      const path = join(out, shot.file);
      if (shot.part) await tab.locator(shot.part).screenshot({ path });
      else await tab.screenshot({ path });
      notes.push(`  ${relative(process.cwd(), path)}  ${shot.what}`);
      await tab.close();
    }
    print("截图：");
    for (const line of notes) print(line);
    if (form && !connected)
      problems.push("网页没有调用 hb.form()：网站上不会显示它");
    else
      print(
        connected
          ? "✓ 网页连上了红包站的 SDK"
          : "提醒：网页没有连上红包站的 SDK（hb.ready() 没回来）。不用 SDK 的网页可以不管",
      );
    const unique = [...new Set(problems)];
    if (unique.length === 0) print("✓ 网页没有报错，请求都加载成功");
    else for (const problem of unique) print(`✗ ${problem}`);
    print(
      unique.length === 0
        ? `没有发现问题：看看${form ? "两" : "五"}张图，宽屏和手机都对就行`
        : `发现 ${unique.length} 个问题`,
    );
    return { exitCode: unique.length === 0 ? 0 : 1 };
  } finally {
    await browser?.close();
    await page.close();
  }
}
