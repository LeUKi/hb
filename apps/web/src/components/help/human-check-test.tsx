import type { HumanCheckTest as TestKeys } from "@hb/contracts";
import { useState } from "react";
import { capProblemText } from "../../lib/cap-problem";
import { loadHumanCheckTest } from "../../lib/human-check";
import { turnstileProblemText } from "../../lib/turnstile";
import { CapWidget, TurnstileWidget } from "../hongbao/human-check-dialog";
import { Button } from "../ui/button";
import { Reveal } from "../ui/reveal";

// 人机验证测试 (领红包 help, “人机验证加载不出来，或者没有通过”): each kind
// tried on its own, as a 红包's dialog would, bound to no 红包. What it
// passes with goes nowhere: it only shows whether this network and browser
// get through.

type Kind = "turnstile" | "cap";

const names: Record<Kind, string> = {
  turnstile: "Cloudflare 验证",
  cap: "Cap 验证",
};

/** How to try again here: the row's own button. */
const RETRY = "再测一次";

type Outcome = { passed: true } | { passed: false; text: string };

function problemText(kind: Kind, code: string) {
  if (code === "keys") return `没有连上红包站，检查网络后${RETRY}。`;
  if (code === "none") return `红包站现在没有开 ${names[kind]}。`;
  return kind === "cap"
    ? capProblemText(code, RETRY)
    : turnstileProblemText(code, RETRY);
}

/** One kind: its button, and under it the widget and what came of it. */
function TestRow({ kind }: { kind: Kind }) {
  // 0: not tried yet. Each press draws a fresh widget.
  const [round, setRound] = useState(0);
  const [keys, setKeys] = useState<TestKeys | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const passedText = `通过了，现在的网络和浏览器能完成 ${names[kind]}。`;

  const start = () => {
    const next = round + 1;
    setRound(next);
    setOutcome(null);
    loadHumanCheckTest().then(
      (loaded) => {
        setKeys(loaded);
        if (!loaded[kind])
          setOutcome({ passed: false, text: problemText(kind, "none") });
      },
      () => setOutcome({ passed: false, text: problemText(kind, "keys") }),
    );
  };
  const fail = (code: string) =>
    setOutcome({ passed: false, text: problemText(kind, code) });
  const pass = () => setOutcome({ passed: true });

  const problem = outcome && !outcome.passed ? outcome.text : null;
  const passed = outcome?.passed === true;
  // Asked for keys that never came: nothing to draw.
  const drawn = round > 0 && !(problem && !keys?.[kind]);
  const said =
    round === 0 || problem
      ? ""
      : passed
        ? passedText
        : kind === "cap"
          ? "正在测试 Cap 验证…"
          : "正在测试 Cloudflare 验证…";
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" className="w-fit" onClick={start}>
        测试 {names[kind]}
      </Button>
      {kind === "cap" ? (
        <Reveal show={drawn && !problem}>
          <CapWidget
            key={round}
            challenge={keys?.cap ?? null}
            onToken={pass}
            onProblem={fail}
            done={passed ? passedText : null}
          />
        </Reveal>
      ) : (
        <>
          <Reveal show={drawn}>
            <TurnstileWidget
              key={round}
              challenge={keys?.turnstile ?? null}
              onToken={pass}
              onProblem={fail}
            />
          </Reveal>
          <Reveal show={passed}>
            <p className="text-sm text-ink-2">{passedText}</p>
          </Reveal>
        </>
      )}
      <Reveal show={problem !== null}>
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      </Reveal>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

/** Both kinds, each tested on its own. */
export function HumanCheckTest() {
  return (
    <div className="grid gap-4 pt-1">
      <TestRow kind="turnstile" />
      <TestRow kind="cap" />
    </div>
  );
}
