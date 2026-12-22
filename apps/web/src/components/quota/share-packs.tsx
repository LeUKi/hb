import {
  type LimitedShareQuota,
  type SharePackChoice,
  sharePackChoice,
  sharePackChoices,
  shareRoom,
  startOfBeijingWeek,
  WEEK_MS,
} from "@hb/contracts";
import { CalendarClock, Ticket, Wallet, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useOnceRequest, writeFailureText } from "../../lib/balance";
import { haptic } from "../../lib/haptics";
import { useSessionUser } from "../../lib/session";
import { useBuySharePack } from "../../lib/share-quota";
import {
  expiryLabel,
  laterWeek,
  resetTime,
  type ShortOfShares,
  shareCount,
  shortLine,
} from "../../lib/share-quota-plan";
import { FundingLine, LineButton } from "../hongbao-form/funding-lines";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { ChoiceCards } from "../ui/field";
import { fishText } from "../ui/fish";
import { Reveal } from "../ui/reveal";
import { Squircle } from "../ui/squircle";

// 发放份数额度 on the pages (docs/send-quota-design.md §5): the amber line
// where a 红包 is short of 份, the window it opens, and 额度包 from 账号资料.
// Nothing of its own: the lines, cards and bar the site has.

const unsureText =
  "没有收到结果，可能已经买好了。再按一次会告诉你结果，不会重复扣。";

/** The line over the form's fields or buttons; its button opens the window. */
export function ShareQuotaLine({
  id,
  short,
  onOpen,
}: {
  id?: string;
  short: ShortOfShares | null;
  onOpen: () => void;
}) {
  return (
    <Reveal show={short !== null}>
      {short && (
        <div id={id} tabIndex={-1} className="outline-none">
          <FundingLine
            state="shares"
            tone="warn"
            text={shortLine(short)}
            action={
              <LineButton icon={<Ticket aria-hidden="true" />} onClick={onOpen}>
                补 {shareCount(short.missing)} 份
              </LineButton>
            }
          />
        </div>
      )}
    </Reveal>
  );
}

const about = (quota: LimitedShareQuota) =>
  `另外买的份数，每周的 ${shareCount(quota.weekly)} 份用完才会用到。买后 ${quota.offers?.days ?? 14} 天有效。`;

/** A thin bar, as the form's own progress is. */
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

const keyOf = (choice: SharePackChoice) => `${choice.large}+${choice.small}`;

function PackCards({
  choices,
  value,
  onChange,
  note,
}: {
  choices: SharePackChoice[];
  value: string;
  onChange: (value: string) => void;
  note?: (choice: SharePackChoice) => string;
}) {
  return (
    <ChoiceCards
      label="买额度包"
      columns={1}
      value={value}
      onChange={onChange}
      options={choices.map((choice) => ({
        value: keyOf(choice),
        title: `${shareCount(choice.shares)} 份`,
        description: [`${fishText(choice.amountMinor)} 🐟`, note?.(choice)]
          .filter(Boolean)
          .join(" · "),
        icon: Ticket,
      }))}
    />
  );
}

/** 可用 on the left; 付, or the way to 🐟额 when there is not enough. */
function PayFooter({
  quota,
  choice,
  onDone,
}: {
  quota: LimitedShareQuota;
  choice: SharePackChoice;
  onDone: () => void;
}) {
  const user = useSessionUser();
  const buy = useBuySharePack(user?.id ?? "");
  const once = useOnceRequest<{
    requestId: string;
    small: number;
    large: number;
    amountMinor: number;
  }>();
  const { leaveTo } = useOmniboxController();
  const [error, setError] = useState<string | null>(null);
  const available = Math.max(0, quota.availableMinor ?? 0);
  const ask = {
    small: choice.small,
    large: choice.large,
    amountMinor: choice.amountMinor,
  };
  // Sent, its answer lost: it goes again as it was, whatever is left now.
  const enough = available >= choice.amountMinor || once.unsure(ask);
  const pay = async () => {
    if (buy.isPending) return;
    setError(null);
    try {
      await buy.mutateAsync(once.input(ask, {}));
      once.settle();
      haptic("success");
      onDone();
    } catch (failure) {
      once.settle(failure);
      haptic("error");
      setError(writeFailureText(failure, unsureText));
    }
  };
  return (
    <>
      <Reveal show={error !== null}>
        <p role="alert" className="px-5 pt-3 text-sm text-danger">
          {error}
        </p>
      </Reveal>
      <Footer
        left={
          <span className={enough ? "text-ink-3" : "text-warning"}>
            可用 {fishText(available)} 🐟
          </span>
        }
      >
        {enough ? (
          <Button
            variant="primary"
            size="sm"
            aria-disabled={buy.isPending || undefined}
            onClick={() => void pay()}
          >
            {buy.isPending
              ? "正在付款…"
              : `付 ${fishText(choice.amountMinor)} 🐟`}
          </Button>
        ) : (
          <ButtonLink
            href="/balance"
            onGo={() => void leaveTo({ to: "/balance" })}
            className="shrink-0 gap-1.5"
          >
            <Wallet aria-hidden="true" />
            去🐟额
          </ButtonLink>
        )}
      </Footer>
    </>
  );
}

function Footer({ left, children }: { left?: ReactNode; children: ReactNode }) {
  return (
    <footer className="flex flex-wrap items-center justify-end gap-2 px-5 pt-4 pb-4">
      <span className="mr-auto text-sm tabular-nums">{left}</span>
      {children}
    </footer>
  );
}

function Head({
  id,
  title,
  onClose,
}: {
  id: string;
  title: string;
  onClose: () => void;
}) {
  return (
    <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
      <h2 id={id} className="text-lg font-semibold text-ink">
        {title}
      </h2>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="关闭"
        className="-mr-2 shrink-0"
        onClick={onClose}
      >
        <X />
      </Button>
    </header>
  );
}

/**
 * 还差 600 份: wait for a week with room, which costs nothing, or buy
 * 额度包. `onLater` (a 红包 not opened yet) times it to that week.
 */
export function ShortOfSharesDialog({
  open,
  short,
  onClose,
  onLater,
  nested,
}: {
  open: boolean;
  short: ShortOfShares | null;
  onClose: () => void;
  onLater?: (at: number) => void;
  nested?: boolean;
}) {
  const titleId = useId();
  return (
    <WindowDialog
      open={open && short !== null}
      onClose={onClose}
      labelledBy={titleId}
      nested={nested}
    >
      {short && (
        <ShortBody
          titleId={titleId}
          short={short}
          onClose={onClose}
          onLater={onLater}
        />
      )}
    </WindowDialog>
  );
}

function ShortBody({
  titleId,
  short,
  onClose,
  onLater,
}: {
  titleId: string;
  short: ShortOfShares;
  onClose: () => void;
  onLater?: (at: number) => void;
}) {
  const { quota, missing } = short;
  const now = Date.now();
  const later = onLater ? laterWeek(short) : null;
  const choices =
    quota.offers && quota.availableMinor !== null
      ? sharePackChoices(quota.offers, missing)
      : [];
  const [picked, setPicked] = useState<string | null>(null);
  const first = choices[0];
  const value =
    picked === "later" || choices.some((choice) => keyOf(choice) === picked)
      ? picked
      : first
        ? keyOf(first)
        : "later";
  const choice = choices.find((item) => keyOf(item) === value);
  const reset = later === null ? null : resetTime(later - 1);
  const soon = later === startOfBeijingWeek(now) + WEEK_MS;
  return (
    <div className="flex min-h-0 flex-col">
      <Head
        id={titleId}
        title={`还差 ${shareCount(missing)} 份`}
        onClose={onClose}
      />
      <div className="grid gap-3 px-5">
        {reset && (
          <ChoiceCards
            label="等重置"
            columns={1}
            value={value ?? ""}
            onChange={setPicked}
            options={[
              {
                value: "later",
                title: soon ? `下${reset.day}再开放` : `${reset.date}再开放`,
                description: `${reset.date} ${reset.time} 重置，不花🐟额`,
                icon: CalendarClock,
              },
            ]}
          />
        )}
        {choices.length > 0 && (
          <>
            <div className="grid gap-0.5 px-1 pt-1">
              <p className="text-sm font-medium text-ink">额度包</p>
              <p className="text-xs text-ink-3">{about(quota)}</p>
            </div>
            <PackCards
              choices={choices}
              value={value ?? ""}
              onChange={setPicked}
              note={(item) =>
                item.shares === missing
                  ? "刚好够"
                  : `多出 ${shareCount(item.shares - missing)} 份`
              }
            />
          </>
        )}
        {!reset && choices.length === 0 && (
          <p className="text-sm text-ink-2">
            每周能发 {shareCount(quota.weekly)} 份，把份数改小就能发。
          </p>
        )}
      </div>
      {choice ? (
        <PayFooter
          key={keyOf(choice)}
          quota={quota}
          choice={choice}
          onDone={onClose}
        />
      ) : later !== null && onLater ? (
        <Footer>
          <Button variant="primary" size="sm" onClick={() => onLater(later)}>
            选时间
          </Button>
        </Footer>
      ) : (
        <Footer>
          <Button size="sm" onClick={onClose}>
            好
          </Button>
        </Footer>
      )}
    </div>
  );
}

/** 账号资料's 红包: what is left this week, when it starts over, 额度包. */
export function WeekShares({ quota }: { quota: LimitedShareQuota }) {
  const [open, setOpen] = useState(false);
  const now = Date.now();
  const { weekly, packs, total } = shareRoom(quota, now);
  const { day, time } = resetTime(now);
  return (
    <div className="grid gap-2 border-line border-t pt-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-ink-3">
          本周还能发{" "}
          <span className="font-semibold text-ink tabular-nums">
            {shareCount(total)} 份
          </span>
        </span>
        {(quota.packs.length > 0 ||
          (quota.offers !== null && quota.availableMinor !== null)) && (
          <Button
            variant="quiet"
            size="xs"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <Ticket aria-hidden="true" />
            额度包
          </Button>
        )}
      </div>
      <ShareBar part={1 - weekly / quota.weekly} />
      <div className="flex items-center justify-between gap-3 text-xs text-ink-3 tabular-nums">
        <span>
          每周 {shareCount(quota.weekly)} 份
          {packs > 0 && `，额度包还剩 ${shareCount(packs)} 份`}
        </span>
        <span>
          {day} {time} 重置
        </span>
      </div>
      <SharePacksDialog
        open={open}
        quota={quota}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

/** 额度包 from 账号资料: what is left of each, and the two on sale. */
export function SharePacksDialog({
  open,
  quota,
  onClose,
}: {
  open: boolean;
  quota: LimitedShareQuota;
  onClose: () => void;
}) {
  const titleId = useId();
  return (
    <WindowDialog open={open} onClose={onClose} labelledBy={titleId}>
      {open && <PacksBody titleId={titleId} quota={quota} onClose={onClose} />}
    </WindowDialog>
  );
}

function PacksBody({
  titleId,
  quota,
  onClose,
}: {
  titleId: string;
  quota: LimitedShareQuota;
  onClose: () => void;
}) {
  const { offers } = quota;
  const choices =
    offers && quota.availableMinor !== null
      ? [sharePackChoice(offers, 1, 0), sharePackChoice(offers, 0, 1)]
      : [];
  const [picked, setPicked] = useState<string | null>(null);
  const choice =
    choices.find((item) => keyOf(item) === picked) ?? choices[0] ?? null;
  return (
    <div className="flex min-h-0 flex-col">
      <Head id={titleId} title="额度包" onClose={onClose} />
      <div className="grid gap-3 px-5">
        <p className="text-sm text-ink-2">{about(quota)}</p>
        {quota.packs.length > 0 && (
          <ul className="grid gap-3 py-1">
            {quota.packs.map((pack) => (
              <li key={pack.id} className="grid gap-2">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-ink-3">
                    还剩{" "}
                    <span className="font-semibold text-ink tabular-nums">
                      {shareCount(pack.left)} 份
                    </span>
                  </span>
                  <span className="text-xs text-ink-3 tabular-nums">
                    {expiryLabel(pack.expiresAt)} 到期
                  </span>
                </div>
                <ShareBar part={1 - pack.left / pack.shares} />
              </li>
            ))}
          </ul>
        )}
        {choice && (
          <PackCards
            choices={choices}
            value={keyOf(choice)}
            onChange={setPicked}
          />
        )}
      </div>
      {choice ? (
        <PayFooter
          key={keyOf(choice)}
          quota={quota}
          choice={choice}
          // It stays: the new one shows on top.
          onDone={() => setPicked(null)}
        />
      ) : (
        <Footer>
          <Button size="sm" onClick={onClose}>
            好
          </Button>
        </Footer>
      )}
    </div>
  );
}
