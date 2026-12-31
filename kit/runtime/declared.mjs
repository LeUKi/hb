// What a judge.js written with hooks declares (docs/judge-hooks-design.md
// §3): what readDeclarations (params.mjs) reads of either style, and which
// hooks it has, its backend and who may go online. The site's deploy and the
// kit's commands both read main.mjs's answer to { describe: true } here.
import { HOOK_NAMES, HOOKS, isBackend } from "./hooks.mjs";
import { readBackend, readHookNetwork } from "./network.mjs";
import { networkParamProblems, readDeclarations } from "./params.mjs";

/** The style of what the new runtime said a judge.js exports. */
export function styleOf(answer) {
  const hooks = Object.keys(answer?.hooks ?? {});
  const old = answer?.old ?? [];
  if (hooks.length === 0) return old.length > 0 ? "judge" : "none";
  return old.length > 0 ? "mixed" : "hooks";
}

/** Why a "mixed" one is not taken. */
export const mixedStyles = (answer) =>
  `${(answer.old ?? []).join("、")} 是旧写法，${Object.keys(answer.hooks).join("、")} 是新写法，一份代码只能用一种`;

/**
 * `{ meta, params, hongbao, form, check, explain, setup, wake, problems }` as
 * readDeclarations reads it — `setup` and `wake` never — with `hooks`:
 * `{ names, backend, only }`, the names in HOOK_NAMES' order, `only` for each
 * entry of `network` (readHookNetwork). `network`, its list without them, or
 * null, and `networkProblems`, kept apart as a deploy says them.
 */
export function readHookDeclarations(answer) {
  const unreadable = answer?.unreadable ?? [];
  // meta.pageOnly is the hooks' alone.
  const { pageOnly, ...meta } =
    answer?.meta !== null && typeof answer?.meta === "object"
      ? answer.meta
      : {};
  const { problems, ...declared } = readDeclarations({
    ...answer,
    meta: pageOnly === undefined ? answer?.meta : meta,
    setup: null,
    wake: null,
  });
  if (pageOnly !== undefined && pageOnly !== true)
    problems.push("meta.pageOnly 要是 true，或者不写");
  if (pageOnly === true && declared.meta && !declared.meta.page)
    problems.push("写了 meta.pageOnly（只能在网页里玩），就要写 meta.page");
  const names = HOOK_NAMES.filter((name) => answer?.hooks?.[name] === true);
  for (const name of HOOK_NAMES)
    if (answer?.hooks?.[name] === false) problems.push(`${name} 要是一个函数`);
  if (!names.some((name) => name === "onUserJoin" || name === "onUserSubmit"))
    problems.push("onUserJoin 和 onUserSubmit 至少写一个，不然没人能参加");

  const read = unreadable.includes("network")
    ? { problems: ["network 要是数组，每项是地址，或者一个对象"] }
    : readHookNetwork(answer?.network, names);
  const network = "list" in read ? read.list : null;

  const site = unreadable.includes("backend")
    ? { problem: "backend 转不成 JSON" }
    : readBackend(answer?.backend);
  const backend = "backend" in site ? site.backend : null;
  if ("problem" in site) problems.push(site.problem);
  else if (names.some(isBackend) && backend === null)
    problems.push(
      `写了 ${names.filter(isBackend).join("、")}，就要写 backend（认哪个后端）`,
    );
  else if (backend !== null && !names.some(isBackend))
    problems.push(
      "写了 backend，就要写 onBackendUserEvent 或 onBackendEvent，不然它推送不了什么",
    );
  if (backend !== null && typeof backend === "object")
    problems.push(
      ...networkParamProblems(declared.params, [backend]).map((problem) =>
        problem.replace(/^network 第 1 个：/, "backend："),
      ),
    );
  // As with network: whoever pushes would know what others submit.
  if (declared.meta?.sealed === true && backend !== null)
    problems.push("写了 meta.sealed（结束前保密）就不能有 backend");
  return {
    ...declared,
    meta: declared.meta
      ? {
          ...declared.meta,
          ...(pageOnly === true ? { pageOnly: true } : {}),
          // Written for a 加注, it takes them.
          ...(names.includes("onHongbaoRaise") ? { raise: true } : {}),
        }
      : null,
    hooks: {
      names,
      backend,
      only: "only" in read ? read.only : [],
      ...(pageOnly === true ? { pageOnly: true } : {}),
    },
    network,
    networkProblems: "problems" in read ? read.problems : [],
    problems,
  };
}

/** The hooks of one family a judge.js has. */
export const hooksOf = (names, family) =>
  names.filter((name) => HOOKS[name] === family);
