import {
  type AmountUnit,
  type JudgeTry,
  type JudgeTryInput,
  LDC_UNIT,
} from "@hb/contracts";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { refused } from "../../lib/activities";
import { useJudgeTry } from "../../lib/judge";
import { amountText, shownAmount } from "../../lib/units";
import { Button } from "../ui/button";
import { isPlainEnter, TextInput } from "../ui/field";
import { Reveal, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";

// 试一试 (docs/judge-square-design.md §6, §14.4): one judgment with the
// params as filled, by a made-up claimant (level 2, a first submission), on
// the 红包 as it is filled in: no money, no record. Folded until asked for.

/**
 * What it would do for the one trying, as the 红包 page says it (docs/
 * multi-prize-design.md §4.1): “+0.50 · 待结算 0.50 LDC”, settled or not.
 */
function verdictLine(
  outcome: Exclude<JudgeTry, { failure: string }>,
  unit: AmountUnit,
) {
  if (!("judged" in outcome))
    return outcome.ok
      ? `会发 ${amountText(outcome.amount, unit)}`
      : outcome.refused
        ? "不让参加"
        : "不发";
  if (outcome.added === 0)
    return outcome.settled ? "结算，没有领到" : "金额没变";
  return `+${shownAmount(outcome.added, unit).text} · ${outcome.settled ? "结算" : "待结算"} ${amountText(outcome.added, unit)}`;
}

function Outcome({ outcome, unit }: { outcome: JudgeTry; unit: AmountUnit }) {
  if ("failure" in outcome)
    return (
      <p className="text-sm text-danger">
        {outcome.failure === "timeout"
          ? "判定超时"
          : `判定器出错：${outcome.detail}`}
      </p>
    );
  return (
    <div className="grid gap-0.5 text-sm">
      <p className="font-medium text-ink">{verdictLine(outcome, unit)}</p>
      {outcome.message && <p className="text-ink-2">回复：{outcome.message}</p>}
    </div>
  );
}

export function TryJudge({
  judgeId,
  n,
  params,
  hongbao,
  prompt,
  disabled,
  unit = LDC_UNIT,
}: {
  judgeId: string;
  n: number;
  params: Record<string, unknown>;
  /** The 红包 as filled in (its judge's defaults where empty), in 分. */
  hongbao: JudgeTryInput["hongbao"];
  prompt: string;
  disabled: boolean;
  /** The 红包's unit: LDC, or its 三方积分's. */
  unit?: AmountUnit;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  // Each answer numbered: a new one fades in over the last.
  const [outcome, setOutcome] = useState<{ n: number; try: JudgeTry } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const run = useJudgeTry();
  const panel = useId();
  const judge = () => {
    if (run.isPending || !input.trim()) return;
    setError(null);
    run.mutate(
      { judgeId, n, params, hongbao, input },
      {
        onSuccess: (answer) =>
          setOutcome((last) => ({ n: (last?.n ?? 0) + 1, try: answer })),
        onError: (failure) => {
          setOutcome(null);
          setError(
            refused(failure)
              ? failure.message
              : "试一试没有完成：网络或服务出了问题。",
          );
        },
      },
    );
  };
  return (
    <Squircle radius={radius.card}>
      <div className="grid bg-fill">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 items-center gap-2 px-3.5 py-2.5 text-left text-sm"
        >
          <ChevronRight
            className={`size-4 text-ink-3 transition-transform ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          <span className="shrink-0 font-medium text-ink">试一试</span>
          <span className="text-ink-3">
            · 按现在的参数判定一次，不发奖励，也不记录
          </span>
        </button>
        <Reveal show={open}>
          <div id={panel} className="grid gap-3 px-3.5 pb-3.5">
            <div className="flex min-w-0 gap-2">
              <div className="min-w-0 flex-1">
                <TextInput
                  value={input}
                  placeholder={prompt || "输入"}
                  aria-label="试一试的输入"
                  disabled={disabled}
                  // What a claimer types into the omnibox, which keeps case
                  // as typed (programmable-hongbao-design 输入): no capital
                  // or correction here either (sweep 2026-11-21).
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (!isPlainEnter(event)) return;
                    // Its own Enter: not the form's 下一步.
                    event.preventDefault();
                    judge();
                  }}
                />
              </div>
              <Button
                aria-disabled={
                  disabled || run.isPending || !input.trim() || undefined
                }
                onClick={() => {
                  if (!disabled) judge();
                }}
              >
                {run.isPending ? "正在判定…" : "判定"}
              </Button>
            </div>
            <Reveal show={Boolean(outcome)}>
              {outcome && (
                <Swap id={String(outcome.n)}>
                  <Outcome unit={unit} outcome={outcome.try} />
                </Swap>
              )}
            </Reveal>
            <Reveal show={Boolean(error)}>
              <p className="text-sm text-danger">{error}</p>
            </Reveal>
          </div>
        </Reveal>
      </div>
    </Squircle>
  );
}
