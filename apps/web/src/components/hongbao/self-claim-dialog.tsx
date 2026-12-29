import { useAtomValue } from "jotai";
import { useRef } from "react";
import { type SelfClaimKind, selfClaimAtom } from "../../lib/self-claim";
import { useSettledPress } from "../../lib/use-settled-press";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";

const words: Record<SelfClaimKind, [title: string, text: string, go: string]> =
  {
    share: ["领自己的红包", "会占掉一份，名单里显示「自领的屑」。", "领取"],
    draw: [
      "报名自己的红包",
      "会占掉一个名额；中了的话，名单里显示「自领的屑」。",
      "报名",
    ],
    pool: [
      "参加自己的红包",
      "和别人一样由判定器判定；领到了的话，名单里显示「自领的屑」。",
      "参加",
    ],
  };

/**
 * 自领 (docs/self-claim-design.md): before the sender first takes a share
 * of their own 红包, however it was asked for (the seal, the box, a 口令
 * from the start page). 返回 sends nothing.
 */
export function SelfClaimDialog() {
  const request = useAtomValue(selfClaimAtom);
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef(request);
  if (request) last.current = request;
  const [agree, settled] = useSettledPress(request !== null);
  const [title, text, go] = words[(request ?? last.current)?.kind ?? "share"];
  return (
    <ConfirmDialog
      open={request !== null}
      onClose={() => request?.resolve(false)}
      title={title}
      text={text}
      actions={
        <>
          <Button onClick={() => request?.resolve(false)}>返回</Button>
          <Button
            ref={agree}
            variant="primary"
            {...settled(() => request?.resolve(true))}
          >
            {go}
          </Button>
        </>
      }
    >
      <p className="text-xs text-ink-3">确认后，这个红包不再问。</p>
    </ConfirmDialog>
  );
}
