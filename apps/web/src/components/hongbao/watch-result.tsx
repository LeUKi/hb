import { useEffect } from "react";
import { watchWords } from "../../lib/notices";
import { Reveal } from "../ui/reveal";

/** What came of a 通知我 press, on its own line under it. */
export function WatchResult({
  save,
  off,
  on = false,
}: {
  save: { isError: boolean; data?: { released?: number }; reset: () => void };
  /** It called the wait off: how many 微通知 are 可用 again. */
  off: boolean;
  /** They wait again, set in the 小程序 or another tab: that is over. */
  on?: boolean;
}) {
  const said = off && save.data !== undefined;
  const { reset } = save;
  useEffect(() => {
    if (said && on) reset();
  }, [said, on, reset]);
  return (
    <>
      <Reveal show={save.isError}>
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
