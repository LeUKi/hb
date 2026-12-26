import { forumMiniAppUrl } from "@hb/contracts";
import { useAtom } from "jotai";
import { useRef } from "react";
import { holdMiniOffer, miniOfferAtom } from "../../lib/mini-offer";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";

/**
 * 小程序通知 offered once a reminder is set (docs/mini-app-design.md §11):
 * the reminder stays as it is; agreeing in the 社区小程序 has the 社区 send
 * it instead of the mail.
 */
export function MiniOfferDialog() {
  const [offer, setOffer] = useAtom(miniOfferAtom);
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef(offer);
  if (offer) last.current = offer;
  const activityId = (offer ?? last.current)?.activityId ?? null;
  const close = () => setOffer(null);
  return (
    <ConfirmDialog
      open={offer !== null}
      onClose={close}
      title="提醒设好了，要不要改用小程序通知"
      text="现在是发邮件到社区，再转成私信，有时会晚到或漏掉。到社区的“红包”小程序里点一次同意，这次提醒就由社区直接私信你。"
      actions={
        <>
          <Button
            onClick={() => {
              holdMiniOffer();
              close();
            }}
          >
            不用了
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              window.open(
                forumMiniAppUrl(activityId),
                "_blank",
                "noopener,noreferrer",
              );
              close();
            }}
          >
            打开小程序
          </Button>
        </>
      }
    >
      <p className="text-xs text-ink-3">
        每同意一次能收一条，30 天内有效。不同意也没关系，还是照原来的方式提醒。
      </p>
    </ConfirmDialog>
  );
}
