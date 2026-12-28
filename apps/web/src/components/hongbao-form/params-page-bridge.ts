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
  | { hb: 1; id: number; type: "settled" }
  | { hb: 1; id: number; type: "setParams"; params: unknown };

function askOf(data: unknown): Ask | null {
  if (typeof data !== "object" || data === null) return null;
  const ask = data as Record<string, unknown>;
  if (ask.hb !== 1 || !Number.isSafeInteger(ask.id)) return null;
  return ask.type === "form" ||
    ask.type === "setParams" ||
    ask.type === "settled"
    ? (ask as Ask)
    : null;
}

/** How long what a page sets waits for more: about a frame. */
const TAKE_MS = 16;
/** More waiting than this is no one typing. */
const WAITING_MAX = 200;
/** The longest a page is waited for, before the form goes on without it. */
const SETTLE_MS = 2_000;

/**
 * Takes in what was typed in the page and is not in the form yet; null when
 * there is nothing to wait for (no page, or one that never asked).
 */
export type SettlePage = () => Promise<void> | null;

/**
 * Answers the page in `frame` (at `url`), only from the address it was
 * given: `onAsked` each time it calls hb.form(), which is how it is known to
 * fill params at all; what it sets, through `onChange`, answered once the
 * form holds it. Pushed: what changed elsewhere since it was last told.
 *
 * A press on the site reaches it before what the page says as its box loses
 * focus (always so with a finger): `settle` is for whoever reads the form,
 * or takes the page away, to call and wait for first.
 */
export function useParamsPageBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  url: string,
  {
    form,
    frozen,
    settle,
    onAsked,
    onChange,
  }: {
    form: FormForPage;
    /** The form is being saved: what is set meanwhile goes in after. */
    frozen: boolean;
    settle: RefObject<SettlePage | null>;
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
  /** What it set and the form does not hold yet, in order. */
  const waiting = useRef<{ id: number; params: unknown }[]>([]);
  const timer = useRef(0);
  /** How long the form took to take the last of it in. */
  const took = useRef(0);

  const post = (message: object) =>
    frame.current?.contentWindow?.postMessage({ hb: 1, ...message }, origin);

  const push = useRef(() => {});
  push.current = () => {
    const { form } = latest.current;
    const key = keyOf(form);
    if (told.current === null || told.current === key) return;
    told.current = key;
    post({ event: "form", value: sayOf(form) });
  };

  const take = useRef((_leaving?: boolean) => {});
  take.current = (leaving = false) => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const { form, frozen, onChange } = latest.current;
    if (frozen || waiting.current.length === 0) return;
    const started = performance.now();
    const set: Record<string, unknown> = {};
    let follows = false;
    const answers = waiting.current.splice(0).map(({ id, params }) => {
      const read = paramsFromPage(
        form.params,
        { ...form.values, ...set },
        params,
        form.unit,
      );
      if ("problem" in read)
        return {
          re: id,
          error: {
            code: "bad_params",
            message: `hb.setParams：${read.problem}`,
          },
        };
      Object.assign(set, read.values);
      follows ||= read.follows;
      return { re: id };
    });
    const taken = answers.some((answer) => !("error" in answer));
    if (taken) {
      taking.current = true;
      try {
        if (leaving) onChange(set);
        else flushSync(() => onChange(set));
      } finally {
        taking.current = false;
      }
    }
    const now = latest.current.form;
    const { problems } = stateOf(now);
    for (const answer of answers)
      post("error" in answer ? answer : { ...answer, value: { problems } });
    // What it set it knows, and must not have put back under its caret;
    // what a choice set along with it, it is told.
    if (follows) push.current();
    else if (taken) told.current = keyOf(now);
    took.current = performance.now() - started;
  };

  // Together, and the form drawn no more than half the time: a page that
  // sets on every move of a finger must not leave the site's buttons dead.
  const takeSoon = useRef(() => {
    if (timer.current === 0 && waiting.current.length > 0)
      timer.current = window.setTimeout(
        () => take.current(),
        Math.max(TAKE_MS, took.current),
      );
  });

  useEffect(() => {
    let settling: { id: number; done: () => void } | null = null;
    let settles = 0;
    const listen = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || event.origin !== origin) return;
      const ask = askOf(event.data);
      if (!ask) return;
      const { form, onAsked } = latest.current;
      if (ask.type === "form") {
        told.current = keyOf(form);
        target.postMessage({ hb: 1, re: ask.id, value: sayOf(form) }, origin);
        onAsked();
      } else if (ask.type === "settled") {
        if (settling?.id === ask.id) settling.done();
      } else if (waiting.current.length >= WAITING_MAX) {
        const error = {
          code: "busy",
          message: "hb.setParams：一下子发来太多，这次没有改",
        };
        target.postMessage({ hb: 1, re: ask.id, error }, origin);
      } else {
        waiting.current.push(ask);
        takeSoon.current();
      }
    };
    window.addEventListener("message", listen);
    const settlePage: SettlePage = () => {
      const target = frame.current?.contentWindow;
      if (!target || told.current === null) return null;
      // Where a press does not take the focus itself (Safari).
      frame.current?.blur();
      return new Promise((resolve) => {
        const id = ++settles;
        const done = () => {
          window.clearTimeout(late);
          if (settling?.id === id) settling = null;
          take.current();
          resolve();
        };
        const late = window.setTimeout(done, SETTLE_MS);
        settling = { id, done };
        target.postMessage({ hb: 1, event: "settle", id }, origin);
      });
    };
    settle.current = settlePage;
    return () => {
      window.removeEventListener("message", listen);
      if (settle.current === settlePage) settle.current = null;
      take.current(true);
      settling?.done();
    };
  }, [frame, origin, settle]);

  // Saved, or refused: what came meanwhile.
  useEffect(() => {
    if (!frozen) takeSoon.current();
  }, [frozen]);

  const key = keyOf(form);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as what it was told changes
  useEffect(() => {
    if (!taking.current) push.current();
  }, [key]);
}
