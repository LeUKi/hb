// 试一试 on a 判定器 written with hooks (docs/judge-hooks-design.md §2): the
// 红包 as filled in is opened, joined by a made-up person and submitted to
// once, over the kit's own scenario. No money, no record.
import type { JudgeTry } from "@hb/contracts";
import type { HookName } from "../../../../kit/judge";
import { runHook, startHookScenario } from "../../../../kit/runtime/index.mjs";
import type { ApiBindings } from "../env";
import { inUnits, type JudgeUnit, unitsOf } from "../points/judge";
import { type AskOutcome, askedTwice, hookInJudge } from "./sandbox";

const TESTER = { id: 10000, username: "tester", level: 2 as const };

export async function tryHooks(
  env: ApiBindings,
  sandbox: { code: string; fingerprint: string; fresh: number },
  tried: {
    names: HookName[];
    network: string[] | null;
    declared: NonNullable<Parameters<typeof startHookScenario>[0]["declared"]>;
    params: Parameters<typeof startHookScenario>[0]["params"];
    /** As filled in; `total` in 分. */
    hongbao: {
      title: string;
      total: number;
      openedAt: number;
      endsAt: number;
    };
    unit: JudgeUnit;
    secret: string;
    input: string;
    now: number;
  },
): Promise<JudgeTry> {
  const { names, hongbao, unit } = tried;
  const scenario = startHookScenario({
    hooks: names,
    hongbao: {
      ...hongbao,
      total: inUnits(hongbao.total, unit),
      units: unitsOf(unit),
    },
    params: tried.params,
    hongbaoId: "try",
    secret: tried.secret,
    declared: tried.declared,
  });
  const steps = (
    ["onHongbaoOpen", "onUserJoin", "onUserSubmit"] as const
  ).filter((name) => names.includes(name));
  let message: string | undefined;
  for (const [index, hook] of steps.entries()) {
    const ran = await runHook<AskOutcome>(
      scenario,
      hook,
      {
        // A moment between, as between any two of a person's.
        at:
          hook === "onHongbaoOpen"
            ? hongbao.openedAt
            : Math.max(tried.now, hongbao.openedAt) + index * 1000,
        ...(hook === "onHongbaoOpen"
          ? {}
          : {
              user: TESTER,
              input: hook === "onUserSubmit" ? tried.input : "",
            }),
      },
      (name, input, seeds) =>
        askedTwice(() =>
          hookInJudge(
            env,
            {
              ...sandbox,
              // A 联网 version's requests get no answer here.
              network: { mode: "mock", list: tried.network, answers: [] },
            },
            { name, input, seeds },
            true,
          ),
        ),
    );
    // The opening, or their joining, ended it: nothing more to try.
    if ("refused" in ran) break;
    if ("failure" in ran.answer)
      return {
        failure: ran.answer.failure === "timeout" ? "timeout" : "error",
        detail: ran.answer.detail,
      };
    const { reading } = ran;
    if (!reading) throw new Error(`${hook} answered nothing to read`);
    if ("error" in reading)
      return { failure: "error", detail: reading.error.detail };
    if (reading.refuse !== null)
      return { ok: false, refused: true, message: reading.refuse };
    if (reading.self?.message !== undefined) message = reading.self.message;
  }
  const own = scenario.people.get(TESTER.id);
  return {
    judged: true,
    added: ((own?.settled ?? 0) + (own?.pending ?? 0)) * unit.step,
    settled: own !== undefined && own.settled !== null,
    ...(message ? { message } : {}),
  };
}
