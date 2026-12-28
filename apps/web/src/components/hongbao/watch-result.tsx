import { useEffect, useRef } from "react";
import { watchWords } from "../../lib/notices";
import { Reveal } from "../ui/reveal";

/** What came of a 通知我 press, on its own line under it. */
export function WatchResult({
  save,
  off,
  on = false,
  now,
}: {
  save: {
    isError: boolean;
    data?: { released?: number; short?: number };
    reset: () => void;
  };
  /** It called the wait off: how many 微通知 are 可用 again. */
  off: boolean;
  /** They wait again, set in the 小程序 or another tab: that is over. */
  on?: boolean;
  /** What is set by now: changed since, a press that failed is past. */
  now?: number | boolean;
}) {
  const said = off && save.data !== undefined;
  const { reset, isError } = save;
  useEffect(() => {
    if (said && on) reset();
  }, [said, on, reset]);
  const before = useRef(now);
  useEffect(() => {
    if (before.current === now) return;
    before.current = now;
    if (isError) reset();
  }, [now, isError, reset]);
  return (
    <>
      <Reveal show={isError}>
        <p role="alert" className="text-sm text-danger">
          {watchWords.failed}
        </p>
      </Reveal>
      <Reveal show={said && !on}>
        <p role="status" className="text-sm text-ink-3">
          {watchWords.released(save.data?.released ?? 0)}
        </p>
      </Reveal>
    </>
  );
}
