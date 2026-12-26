import { Squircle } from "./squircle";

/**
 * A thin bar, as the form's own progress is: how much of a whole is used,
 * sent or taken. One number beside it says it in words.
 */
export function ShareBar({ part }: { part: number }) {
  const share = Math.min(100, Math.max(0, part * 100));
  return (
    <Squircle radius={3}>
      <div aria-hidden="true" className="step-track relative">
        <span
          className="step-fill absolute inset-0"
          style={{ clipPath: `inset(0 ${100 - share}% 0 0 round 3px)` }}
        />
      </div>
    </Squircle>
  );
}
