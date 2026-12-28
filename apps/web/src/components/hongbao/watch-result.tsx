import { watchWords } from "../../lib/notices";
import { Reveal } from "../ui/reveal";

/** What came of a 通知我 press, on its own line under it. */
export function WatchResult({
  save,
  off,
}: {
  save: { isError: boolean; data?: { freed: number } };
  /** It called the wait off: how many 微通知 are 可用 again. */
  off: boolean;
}) {
  return (
    <>
      <Reveal show={save.isError}>
        <p role="alert" className="text-sm text-danger">
          {watchWords.failed}
        </p>
      </Reveal>
      <Reveal show={off && save.data !== undefined}>
        <p role="status" className="text-sm text-ink-3">
          {watchWords.released(save.data?.freed ?? 0)}
        </p>
      </Reveal>
    </>
  );
}
