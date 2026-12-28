import {
  type AmountUnit,
  formatUnitAmount,
  type JudgeParam,
  type JudgeParamProblem,
} from "@hb/contracts";
import { type RefObject, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { currentTheme } from "../../lib/theme";
import { paramsFromPage, siteFills, valuesForPage } from "./page-params";

// The SDK (/sdk/v1.js) in a 判定器's page to fill its params on (docs/judge-
// wake-design.md §7.2): hb.form(), hb.setParams() and hb.on("form"),
// answered from the 发红包 form. Beside a 红包 it is page-bridge.ts that
// answers; hello and the rest are not answered here, as there is no 红包 yet.

/** What the form says of itself to the page, as of this render. */
export type FormForPage = {
  params: readonly JudgeParam[];
  /** The params as the form holds them. */
  values: Record<string, unknown>;
  /** Every problem of a param now: the site's rules, then check()'s. */
  problems: JudgeParamProblem[];
  /** The 判定器's version it is filled for. */
  version: number | null;
  title: string;
  /** 分; null while it is not filled. */
  total: number | null;
  unit: AmountUnit;
  /** 从🐟额发. */
  fish: boolean;
  /** 定时开放's time; null: as it is saved. */
  opensAt: number | null;
  /** The deadline as chosen; null while it says none. */
  deadline: { at: number } | { after: number } | null;
};

/** All but endsAt, which goes with the clock: what a push goes by. */
function stateOf(form: FormForPage) {
  const { unit, total } = form;
  return {
    values: valuesForPage(form.params, form.values),
    problems: form.problems.filter(({ key }) =>
      form.params.some((item) => item.key === key && !siteFills(item)),
    ),
    hongbao: {
      title: form.title,
      // As the code's check() gets it: whole 最小单位.
      total:
        total !== null && total % unit.step === 0 ? total / unit.step : null,
      unit: form.fish ? "🐟" : unit.unit,
      step: formatUnitAmount(unit.step, unit.step),
      opensAt: form.opensAt,
    },
    version: form.version,
  };
}

const keyOf = (form: FormForPage) =>
  JSON.stringify([stateOf(form), form.deadline]);

/** hb.form(). */
function sayOf(form: FormForPage) {
  const state = stateOf(form);
  const { deadline, opensAt } = form;
  return {
    ...state,
    hongbao: {
      ...state.hongbao,
      endsAt: !deadline
        ? null
        : "at" in deadline
          ? deadline.at
          : (opensAt ?? Date.now()) + deadline.after,
    },
    theme: currentTheme(),
  };
}

type Ask =
  | { hb: 1; id: number; type: "form" }
  | { hb: 1; id: number; type: "setParams"; params: unknown };

function askOf(data: unknown): Ask | null {
  if (typeof data !== "object" || data === null) return null;
  const ask = data as Record<string, unknown>;
  if (ask.hb !== 1 || !Number.isSafeInteger(ask.id)) return null;
  return ask.type === "form" || ask.type === "setParams" ? (ask as Ask) : null;
}

/**
 * Answers the page in `frame` (at `url`), only from the address it was
 * given: `onAsked` as it first calls hb.form(), which is how it is known to
 * fill params at all; what it sets, through `onChange`, answered once the
 * form holds it. Pushed: what changed elsewhere since it was last told.
 */
export function useParamsPageBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  url: string,
  {
    form,
    frozen,
    onAsked,
    onChange,
  }: {
    form: FormForPage;
    /** The form is being saved: nothing in it changes. */
    frozen: boolean;
    onAsked: () => void;
    onChange: (values: Record<string, unknown>) => void;
  },
) {
  const origin = new URL(url).origin;
  const latest = useRef({ form, frozen, onAsked, onChange });
  latest.current = { form, frozen, onAsked, onChange };
  /** What the page was last told; null before it asked. */
  const told = useRef<string | null>(null);
  /** What it set is on its way into the form: answered, not pushed. */
  const taking = useRef(false);

  const push = useRef(() => {});
  push.current = () => {
    const { form } = latest.current;
    const key = keyOf(form);
    if (told.current === null || told.current === key) return;
    told.current = key;
    frame.current?.contentWindow?.postMessage(
      { hb: 1, event: "form", value: sayOf(form) },
      origin,
    );
  };

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || event.origin !== origin) return;
      const ask = askOf(event.data);
      if (!ask) return;
      const reply = (answer: { value: unknown } | { error: object }) =>
        target.postMessage({ hb: 1, re: ask.id, ...answer }, origin);
      const { form, frozen, onAsked, onChange } = latest.current;
      if (ask.type === "form") {
        told.current = keyOf(form);
        reply({ value: sayOf(form) });
        onAsked();
        return;
      }
      if (frozen)
        return reply({
          error: {
            code: "busy",
            message: "hb.setParams：正在保存，这次没有改",
          },
        });
      const read = paramsFromPage(
        form.params,
        form.values,
        ask.params,
        form.unit,
      );
      if ("problem" in read)
        return reply({
          error: {
            code: "bad_params",
            message: `hb.setParams：${read.problem}`,
          },
        });
      taking.current = true;
      try {
        flushSync(() => onChange(read.values));
      } finally {
        taking.current = false;
      }
      const now = latest.current.form;
      reply({ value: { problems: stateOf(now).problems } });
      // What it set it knows, and must not have put back under its caret;
      // what a choice set along with it, it is told.
      if (read.follows) push.current();
      else told.current = keyOf(now);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [frame, origin]);

  const key = keyOf(form);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as what it was told changes
  useEffect(() => {
    if (!taking.current) push.current();
  }, [key]);
}
