// npm run page -- --form (docs/judge-wake-design.md §7.2): the step where a
// sender fills the params, on this computer, with judge.js's own page for it
// (`form`) in the frame: page/form.html here, or the service at --local. The
// page asks hb.form() and hb.setParams() of cli/page/form.html as it does of
// the site, and what it fills is held to the declarations and to check() by
// the site's own rules (runtime/params.mjs). Nothing is judged here: npm run
// page without --form plays the 红包.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  defaultCount,
  HOOK_NAMES,
  namesHooks,
  paramValues,
  TEST_DEFAULTS,
  unitFieldsOf,
} from "../../runtime/index.mjs";
import { KitError, readJudge, readText } from "./files.mjs";
import {
  movedBy,
  paramsFromPage,
  siteFills,
  startValues,
  valuesForPage,
} from "./form-params.mjs";
import { openSandbox } from "./sandbox.mjs";
import {
  bodyOf,
  closeBoth,
  json,
  listenBoth,
  proxyPage,
  servePage,
} from "./serve.mjs";
import { readHookSimulation, readSimulation } from "./simulation.mjs";
import { failureText } from "./words.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The 红包 being made and the params to start from: simulate.json's, else
 * tests.json's; `from` is the file they came from, null for the defaults.
 * `hooks`: judge.js is written with them, and so is simulate.json.
 */
async function sampleOf(root, hooks) {
  const { now, hongbao } = TEST_DEFAULTS;
  let sample = {
    now,
    hongbao: { ...hongbao, endsAt: now + DAY },
    params: {},
    from: null,
  };
  if (existsSync(join(root, "simulate.json"))) {
    const text = await readText(join(root, "simulate.json"), "simulate.json");
    // Which hooks it has is npm run simulate's to hold it to.
    const read = hooks
      ? readHookSimulation(text, HOOK_NAMES)
      : readSimulation(text);
    if ("problem" in read) throw new KitError(read.problem);
    const { plan } = read;
    sample = { ...plan, from: "simulate.json" };
  }
  if (Object.keys(sample.params).length > 0) return sample;
  sample.from = null;
  if (!existsSync(join(root, "tests.json"))) return sample;
  let params;
  try {
    ({ params } = JSON.parse(await readText(join(root, "tests.json"))));
  } catch {
    // npm test says what is wrong with it.
  }
  return isObject(params) && Object.keys(params).length > 0
    ? { ...sample, params, from: "tests.json" }
    : sample;
}

/** Where the form page is in page/: form.html, or form/index.html. */
function formFile(folder) {
  for (const file of ["form.html", "form/index.html"])
    if (existsSync(join(folder, file))) return file;
  throw new KitError(
    "找不到 page/form.html：把填参数的网页放在这里，或者用 --local 指向本机的服务",
  );
}

/**
 * Starts the simulator and the page for the kit at `root`: `{ hostUrl,
 * pageUrl, served, file, from, close }`, or a KitError said as it is.
 */
export async function startForm({
  root,
  port = 8730,
  local = null,
  print = console.log,
}) {
  const code = await readJudge(root);
  const sample = await sampleOf(root, namesHooks(code));
  const folder = join(root, "page");
  const [host, sdk] = await Promise.all([
    readFile(new URL("../page/form.html", import.meta.url), "utf8"),
    readFile(new URL("../page/sdk-v1.js", import.meta.url), "utf8"),
  ]);
  const sandbox = await openSandbox(code, { params: sample.params });
  const { declarations } = sandbox;
  const list = declarations.params;
  let served = null;
  let file = null;
  try {
    if ("problems" in sandbox.network)
      throw new KitError(sandbox.network.problems.join("\n"));
    if (declarations.problems.length > 0)
      throw new KitError(declarations.problems.join("\n"));
    if (!declarations.form)
      throw new KitError(
        'judge.js 没有写 form：加上 export const form = { page: "https://…/form" }，见 AGENTS.md 的“用网页填参数”',
      );
    const { pathname, search } = new URL(declarations.form.page);
    if (local) served = `${local}${pathname}${search}`;
    else file = formFile(folder);
  } catch (error) {
    await sandbox.close();
    throw error;
  }

  const { title, total } = sample.hongbao;
  const units = unitFieldsOf(sample.hongbao.points);
  /** What the form holds; `values` as they were put in, right or not. */
  let state;
  const start = (from) => {
    // To the minute: a 时间 has no seconds.
    const by = Math.ceil((Date.now() - sample.now) / MINUTE) * MINUTE;
    state = {
      values: startValues(
        list,
        from === "defaults" ? {} : movedBy(list, sample.params, by),
      ),
      hongbao: {
        title,
        total,
        opensAt: null,
        endsAt: sample.hongbao.endsAt + by,
      },
    };
  };
  start();

  /** What check() says of them, once the declarations' rules find nothing. */
  async function checkOf(values, hongbao) {
    if (!declarations.check) return [];
    // Not filled yet: the 判定器's own default, as the site asks.
    const pool = hongbao.total ?? declarations.hongbao?.total?.default ?? 100;
    const answer = await sandbox.check(values, {
      title: hongbao.title,
      total: pool,
      count: defaultCount(pool),
      minEach: 1,
      openedAt: hongbao.opensAt ?? Date.now(),
      endsAt: hongbao.endsAt,
      ...units,
    });
    if ("problems" in answer) return answer.problems;
    return [
      {
        key: list[0].key,
        message: `判定器检查参数时出错：${"invalid" in answer ? answer.invalid : failureText(answer.failure, answer.detail)}`,
      },
    ];
  }

  /**
   * `page`: hb.form()'s answer. `checked`: its problems are check()'s, which
   * hb.setParams() does not wait for. `site`: what is left to fill on the
   * site itself, which the page is not told.
   */
  async function answer() {
    const { values, hongbao } = state;
    const read = paramValues(list, values, { local: true });
    const checked = "values" in read;
    const problems = checked
      ? await checkOf(read.values, hongbao)
      : read.problems;
    const onSite = ({ key }) =>
      list.some((item) => item.key === key && siteFills(item));
    return {
      page: {
        values: valuesForPage(list, values),
        problems: problems.filter((problem) => !onSite(problem)),
        hongbao: { ...hongbao, unit: units.unit, step: units.step },
        version: 0,
        theme: "light",
      },
      checked,
      site: problems.filter(onSite),
    };
  }

  let hostUrl = "";
  let pageOrigin = "";
  const hostServer = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, hostUrl);
    const post = request.method === "POST";
    try {
      if (!post && pathname === "/")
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
                pageOrigin,
                pageUrl: served
                  ? `${pageOrigin}${served.slice(new URL(served).origin.length)}`
                  : `${pageOrigin}/${file.replace(/index\.html$/, "")}`,
                page: declarations.form.page,
                from: sample.from,
                labels: Object.fromEntries(
                  list.map((item) => [item.key, item.label]),
                ),
              }).replaceAll("<", "\\u003c"),
            ),
          );
      if (!post && pathname === "/sdk/v1.js")
        return response
          .writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(sdk);
      if (!post && pathname === "/api/form")
        return json(response, await answer());
      if (post && pathname === "/api/params") {
        const { params, by } = await bodyOf(request);
        const read = paramsFromPage(list, state.values, params, units);
        if ("problem" in read)
          return json(response, { error: read.problem }, 400);
        state.values = { ...state.values, ...read.values };
        const now = await answer();
        const left = now.page.problems.length + now.site.length;
        const line = `${by === "page" ? "网页" : "右边"}填了 ${Object.keys(params).join("、") || "0 项"}：${left > 0 ? `还有 ${left} 处要改` : "没有要改的"}`;
        print(line);
        return json(response, { ...now, follows: read.follows, line });
      }
      if (post && pathname === "/api/hongbao") {
        const given = await bodyOf(request);
        for (const key of ["title", "total", "opensAt", "endsAt"])
          if (key in given) state.hongbao[key] = given[key];
        return json(response, await answer());
      }
      if (post && pathname === "/api/start") {
        start((await bodyOf(request)).from);
        return json(response, await answer());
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
  const pageServer = createServer((request, response) => {
    const sdkUrl = `${hostUrl}/sdk/v1.js`;
    (served
      ? proxyPage(new URL(served).origin, sdkUrl, request, response)
      : servePage(folder, sdkUrl, request, response)
    ).catch(() => response.writeHead(500).end());
  });
  try {
    ({ hostUrl, pageOrigin } = await listenBoth(hostServer, pageServer, port));
  } catch (error) {
    await sandbox.close();
    throw error;
  }
  return {
    hostUrl,
    pageUrl: pageOrigin,
    /** With --local: where the page is on this computer. */
    served,
    /** Without: its file in page/. */
    file,
    /** The file its params came from, or null: the defaults. */
    from: sample.from,
    close: async () => {
      await closeBoth(hostServer, pageServer);
      await sandbox.close();
    },
  };
}
