import { useState } from "react";
import { RollingNumber } from "../ui/morph-label";
import { Squircle } from "../ui/squircle";

/**
 * How far the 发红包 flow is: the boot loader's bar (a 6px track, gold to
 * red). The gradient stays put along the track and is uncovered as the
 * steps go by, so the bar turns from gold to red on the way; a step done
 * also sends one light along it (11-motion). Only transforms move: the
 * uncovered part slides out, the gradient in it slides back by as much.
 */
export function StepProgress({
  step,
  count,
  title,
}: {
  step: number;
  count: number;
  /** This step's title (a 玩法 may name it its own way). */
  title: string;
}) {
  // The light runs on the way on, never back or as the page opens.
  const [last, setLast] = useState({ step, onward: false });
  if (last.step !== step) setLast({ step, onward: step > last.step });
  const covered = 100 - (step / count) * 100;
  return (
    <div className="flex items-center gap-3 px-1">
      <Squircle radius={3}>
        <div
          role="progressbar"
          aria-label="发红包进度"
          aria-valuemin={1}
          aria-valuemax={count}
          aria-valuenow={step}
          aria-valuetext={`第 ${step} 步，共 ${count} 步：${title}`}
          className="step-track relative min-w-0 flex-1"
        >
          <span
            aria-hidden="true"
            className="step-done"
            style={{ translate: `${-covered}%` }}
          >
            <span
              className="step-fill absolute inset-0"
              style={{ translate: `${covered}%` }}
            >
              {last.onward && <span key={step} className="step-gleam" />}
            </span>
          </span>
        </div>
      </Squircle>
      <span className="shrink-0 text-xs text-ink-3 tabular-nums">
        <RollingNumber value={step} /> / {count}
      </span>
    </div>
  );
}
