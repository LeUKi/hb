import {
  type BuySharePackInput,
  formatCount,
  type LimitedShareQuota,
  type SharePackChoice,
  sharePackChoice,
  shareRoom,
} from "@hb/contracts";
import { CalendarClock, Ticket, Wallet, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { writeFailureText } from "../../lib/balance";
import { useSessionUser } from "../../lib/session";
import { useBuySharePack } from "../../lib/share-quota";
import {
  expiryLabel,
  fitHint,
  laterTitle,
  laterWeek,
  packsEnding,
  packsFor,
  resetTime,
  type ShortOfShares,
  shortLine,
} from "../../lib/share-quota-plan";
import { useKeptOnceRequest } from "../balance/transfer";
import { FundingLine, LineButton } from "../hongbao-form/funding-lines";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { WindowDialog } from "../shell/window-dialog";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { ChoiceCards } from "../ui/field";
import { fishText } from "../ui/fish";
import { Reveal } from "../ui/reveal";
import { ShareBar } from "../ui/share-bar";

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
                补 {formatCount(short.missing)} 份
              </LineButton>
            }
          />
        </div>
      )}
    </Reveal>
  );
}

const about = (quota: LimitedShareQuota) =>
  `另外买的份数，每周的 ${formatCount(quota.weekly)} 份用完才会用到。买后 ${quota.offers?.days ?? 14} 天有效。`;

const keyOf = (choice: SharePackChoice) => `${choice.large}+${choice.small}`;

/** The one sent with no answer yet, in its own card's place or before them. */
function withHeld(choices: SharePackChoice[], held: SharePackChoice | null) {
  if (!held) return choices;
  return choices.some((choice) => keyOf(choice) === keyOf(held))
    ? choices.map((choice) => (keyOf(choice) === keyOf(held) ? held : choice))
    : [held, ...choices];
}

function PackCards({
  choices,
  value,
  onChange,
  busy,
  note,
}: {
  choices: SharePackChoice[];
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  note?: (choice: SharePackChoice) => string;
}) {
  return (
    <ChoiceCards
      label="买额度包"
      columns={1}
      value={value}
      // The one being paid for stays picked.
      onChange={(next) => {
        if (!busy) onChange(next);
      }}
      options={choices.map((choice) => ({
        value: keyOf(choice),
        title: `${formatCount(choice.shares)} 份`,
        description: [`${fishText(choice.amountMinor)} 🐟`, note?.(choice)]
          .filter(Boolean)
          .join(" · "),
        icon: Ticket,
      }))}
    />
  );
}

type Purchase = ReturnType<typeof usePurchase>;

/**
 * Paying for 额度包, held by the window itself, not by what is in it: it
 * stays open while one is on its way, and one whose answer never came is
 * the same request when the window is opened again.
 */
function usePurchase(quota: LimitedShareQuota | undefined, onDone: () => void) {
  const userId = useSessionUser()?.id ?? "";
  const buy = useBuySharePack(userId);
  const once = useKeptOnceRequest<BuySharePackInput>("share-pack", userId);
  const [failed, setFailed] = useState<string | null>(null);
  const available = Math.max(0, quota?.availableMinor ?? 0);
  // On its way, or sent and its answer lost: still offered as it was,
  // whatever the 份 and prices read since then add up to, and it goes again
  // as the very request it was. A new one would buy twice.
  const held = once.kept() ?? null;
  return {
    busy: buy.isPending,
    available,
    held,
    enough: (choice: SharePackChoice) =>
      available >= choice.amountMinor || choice === held,
    error: (choice: SharePackChoice) =>
      failed ?? (choice === held && !buy.isPending ? unsureText : null),
    pay: async (choice: SharePackChoice) => {
      if (buy.isPending) return;
      setFailed(null);
      try {
        const { small, large, shares, amountMinor } = choice;
        const days = quota?.offers?.days ?? 0;
        const kept = once.kept();
        await buy.mutateAsync(
          kept && choice === kept
            ? kept
            : once.input({ small, large, shares, amountMinor, days }, {}),
        );
        once.settle();
        onDone();
      } catch (failure) {
        once.settle(failure);
        setFailed(writeFailureText(failure, unsureText));
      }
    },
    /** Another picked, or the window opened again. */
    forgetError: () => setFailed(null),
    /** There is enough by now: whatever comes next is a new purchase. */
    settle: () => once.settle(),
  };
}

/** 可用 on the left; 付, or the way to 🐟额 when there is not enough. */
function PayFooter({
  purchase,
  choice,
}: {
  purchase: Purchase;
  choice: SharePackChoice;
}) {
  const { leaveTo } = useOmniboxController();
  const { busy, available } = purchase;
  const error = purchase.error(choice);
  const enough = purchase.enough(choice);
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
            aria-disabled={busy || undefined}
            onClick={() => void purchase.pay(choice)}
          >
            {busy ? "正在付款…" : `付 ${fishText(choice.amountMinor)} 🐟`}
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
  busy,
  onClose,
}: {
  id: string;
  title: string;
  busy: boolean;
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
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) onClose();
        }}
      >
        <X />
      </Button>
    </header>
  );
}

/**
 * 还差 600 份: wait for a week with room, which costs nothing, or buy
 * 额度包. `onLater` (a 红包 not opened yet) times it to that week.
 * `onClosed`: the line that opened it is gone once there is enough, so
 * focus goes to something that stays.
 */
export function ShortOfSharesDialog({
  open,
  short,
  onClose,
  onClosed,
  onLater,
  nested,
}: {
  open: boolean;
  short: ShortOfShares | null;
  onClose: () => void;
  onClosed?: () => void;
  onLater?: (at: number) => void;
  nested?: boolean;
}) {
  const titleId = useId();
  const purchase = usePurchase(short?.quota, onClose);
  const latest = useRef({ onClose, purchase });
  latest.current = { onClose, purchase };
  const enough = short === null;
  // Enough by now, say one bought after all: closed for good, not until the
  // next change makes it short again.
  useEffect(() => {
    if (!open || !enough || purchase.busy) return;
    latest.current.purchase.settle();
    latest.current.onClose();
  }, [open, enough, purchase.busy]);
  useEffect(() => {
    if (open) latest.current.purchase.forgetError();
  }, [open]);
  return (
    <WindowDialog
      open={open && short !== null}
      onClose={onClose}
      onClosed={onClosed}
      labelledBy={titleId}
      busy={purchase.busy}
      nested={nested}
    >
      {short && (
        <ShortBody
          titleId={titleId}
          short={short}
          purchase={purchase}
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
  purchase,
  onClose,
  onLater,
}: {
  titleId: string;
  short: ShortOfShares;
  purchase: Purchase;
  onClose: () => void;
  onLater?: (at: number) => void;
}) {
  const { quota, missing } = short;
  const later = onLater ? laterWeek(short) : null;
  const { held } = purchase;
  const choices = withHeld(packsFor(short), held);
  const [picked, setPicked] = useState<string | null>(null);
  const pick = (next: string) => {
    if (purchase.busy) return;
    purchase.forgetError();
    setPicked(next);
  };
  const first = held ?? choices[0];
  const value =
    picked === "later" || choices.some((choice) => keyOf(choice) === picked)
      ? picked
      : first
        ? keyOf(first)
        : "later";
  const choice = choices.find((item) => keyOf(item) === value);
  const reset = later === null ? null : resetTime(later - 1);
  return (
    <div className="flex min-h-0 flex-col">
      <Head
        id={titleId}
        title={`还差 ${formatCount(missing)} 份`}
        busy={purchase.busy}
        onClose={onClose}
      />
      <div className="grid gap-3 px-5">
        {later !== null && reset && (
          <ChoiceCards
            label="等重置"
            columns={1}
            value={value ?? ""}
            onChange={pick}
            options={[
              {
                value: "later",
                title: laterTitle(later),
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
              busy={purchase.busy}
              onChange={pick}
              note={(item) =>
                item.shares === missing
                  ? "刚好够"
                  : item.shares > missing
                    ? `多出 ${formatCount(item.shares - missing)} 份`
                    : `还差 ${formatCount(missing - item.shares)} 份`
              }
            />
          </>
        )}
        {!reset && choices.length === 0 && (
          <p className="text-sm text-ink-2">{fitHint(short, !onLater)}</p>
        )}
      </div>
      {choice ? (
        <PayFooter purchase={purchase} choice={choice} />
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
  const { compact } = useWindowInfo();
  const [open, setOpen] = useState(false);
  const now = Date.now();
  const { weekly, packs, total } = shareRoom(quota, now);
  const { day, time } = resetTime(now);
  const ending = packsEnding(quota, now);
  // Beside 重置 on a phone, when some end soon would take three lines.
  const apart = compact && ending !== null;
  const kept = (
    <>
      额度包还剩 {formatCount(packs)} 份
      {/* What is not used by then is lost, and the week's go first. */}
      {ending && (
        <>
          ，
          <span className="text-warning">
            {!ending.whole && `其中 ${formatCount(ending.shares)} 份 `}
            <span className="whitespace-nowrap">{ending.when}到期</span>
          </span>
        </>
      )}
    </>
  );
  return (
    <div className="grid gap-2 border-line border-t pt-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-ink-3">
          本周还能发{" "}
          <span className="font-semibold text-ink tabular-nums">
            {formatCount(total)} 份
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
      <div className="grid text-xs text-ink-3 tabular-nums">
        <div className="flex items-start justify-between gap-3">
          <span className="text-pretty">
            每周 {formatCount(quota.weekly)} 份
            {packs > 0 && !apart && <>，{kept}</>}
          </span>
          <span className="shrink-0">
            {day} {time} 重置
          </span>
        </div>
        {packs > 0 && apart && <span className="text-pretty">{kept}</span>}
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
  // It stays once paid: the new one shows on top.
  const purchase = usePurchase(quota, () => {});
  const latest = useRef(purchase.forgetError);
  latest.current = purchase.forgetError;
  useEffect(() => {
    if (open) latest.current();
  }, [open]);
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      busy={purchase.busy}
    >
      {open && (
        <PacksBody
          titleId={titleId}
          quota={quota}
          purchase={purchase}
          onClose={onClose}
        />
      )}
    </WindowDialog>
  );
}

function PacksBody({
  titleId,
  quota,
  purchase,
  onClose,
}: {
  titleId: string;
  quota: LimitedShareQuota;
  purchase: Purchase;
  onClose: () => void;
}) {
  const { offers } = quota;
  const { held } = purchase;
  const choices =
    offers && quota.availableMinor !== null
      ? withHeld(
          [sharePackChoice(offers, 1, 0), sharePackChoice(offers, 0, 1)],
          held,
        )
      : [];
  const [picked, setPicked] = useState<string | null>(null);
  const choice =
    choices.find(
      (item) => keyOf(item) === (picked ?? (held ? keyOf(held) : null)),
    ) ??
    choices[0] ??
    null;
  return (
    <div className="flex min-h-0 flex-col">
      <Head
        id={titleId}
        title="额度包"
        busy={purchase.busy}
        onClose={onClose}
      />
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
                      {formatCount(pack.left)} 份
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
            busy={purchase.busy}
            onChange={(next) => {
              purchase.forgetError();
              setPicked(next);
            }}
          />
        )}
      </div>
      {choice ? (
        <PayFooter purchase={purchase} choice={choice} />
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
