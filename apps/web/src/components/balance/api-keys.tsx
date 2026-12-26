import { BALANCE_LIMITS, type BalanceApiKey, formatCount } from "@hb/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, KeyRound, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ReactNode, useId, useRef, useState } from "react";
import { ActivityRequestError, failureText } from "../../lib/activities";
import { useApiKey, useApiKeyActions, useApiKeys } from "../../lib/balance";
import { cn } from "../../lib/cn";
import { clockLabel, clockSeconds } from "../../lib/roster-time";
import type { SessionUser } from "../../lib/session";
import { inputAmount, typedAmount } from "../../lib/units";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { MoneyRow, RowIcon } from "../page/money-row";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
import {
  Bone,
  ListSkeleton,
  PageLoad,
  queryLoad,
  ResultError,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { CopyButton } from "../ui/copy-button";
import { Field, isPlainEnter, TextInput } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { fishText } from "../ui/fish";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, Swap } from "../ui/reveal";
import { Parts } from "./parts";
import { PlusBadge } from "./plus";
import { typedMinor } from "./states";
import { TransferDetailDialog, TransferRow } from "./transfer";

// 开放接口密钥 (docs/balance-design.md §16): made, listed, opened, limited
// and stopped on /balance/keys only. A key is shown once, as it is made.

const statusText = {
  active: "有效",
  revoked: "已停用",
  admin_revoked: "站长停用",
} as const;
const statusTone = {
  active: "success",
  revoked: "neutral",
  admin_revoked: "danger",
} as const;

function limitLine(key: BalanceApiKey) {
  return key.dailyLimitMinor === null
    ? `今天已转 ${fishText(key.usedTodayMinor)} 🐟，不限`
    : `今天已转 ${fishText(key.usedTodayMinor)} / ${fishText(key.dailyLimitMinor)} 🐟`;
}

/** A key in a list: what it is, and how it was used or stopped. */
function KeyRow({
  apiKey,
  onOpen,
}: {
  apiKey: BalanceApiKey;
  onOpen: (id: string) => void;
}) {
  const active = apiKey.status === "active";
  return (
    <MoneyRow
      lead={<RowIcon icon={KeyRound} />}
      title={apiKey.name}
      mark={
        <span className="shrink-0 font-mono text-xs text-ink-3">
          …{apiKey.lastFour}
        </span>
      }
      when={
        active ? (
          <Parts
            of={[
              limitLine(apiKey),
              apiKey.lastTransferAt
                ? `上次转账 ${clockLabel(apiKey.lastTransferAt)}`
                : "还没用它转过",
            ]}
          />
        ) : apiKey.revokedAt ? (
          `${clockLabel(apiKey.revokedAt)} 停用`
        ) : undefined
      }
      // The page lists the working ones alone: no word for them.
      status={
        active
          ? null
          : { text: statusText[apiKey.status], tone: statusTone[apiKey.status] }
      }
      onOpen={() => onOpen(apiKey.id)}
    />
  );
}

/**
 * What 🐟额's page says of the keys, for those who may 转账 or still have
 * one that works: a row above 明细 that opens their own page. All of them
 * there pushed 明细 off the first screen (07 §14, 2026-12-26).
 */
export function ApiKeysEntry({ user }: { user: SessionUser }) {
  const query = useApiKeys(user.id, true);
  const navigate = useNavigate();
  return (
    <Panel as="ul" className="p-1.5">
      {/* There from the start: the row itself does not open in. */}
      <AnimatePresence initial={false}>
        <MoneyRow
          key="keys"
          lead={<RowIcon icon={KeyRound} />}
          title="开放接口密钥"
          mark={<PlusBadge />}
          when={
            <Swap
              id={query.data ? "read" : query.isError ? "failed" : "reading"}
            >
              {query.data ? (
                keysSummary(query.data.items)
              ) : query.isError ? (
                "读取失败，点开重试"
              ) : (
                <span className="flex h-4 items-center">
                  <Bone className="h-3 w-40" />
                </span>
              )}
            </Swap>
          }
          href="/balance/keys"
          onGo={() => void navigate({ to: "/balance/keys" })}
        />
      </AnimatePresence>
    </Panel>
  );
}

function keysSummary(keys: BalanceApiKey[]) {
  const active = keys.filter((key) => key.status === "active");
  const byAdmin = keys.filter((key) => key.status === "admin_revoked").length;
  const today = active.reduce((sum, key) => sum + key.usedTodayMinor, 0);
  if (keys.length === 0) return "接入网站或程序时用，还没有密钥";
  // The 站长 stopped one: not to be missed behind a row.
  if (active.length === 0)
    return (
      <>
        没有有效的密钥，已停用 {keys.length} 个
        {byAdmin > 0 && (
          <>
            ，<span className="inline-block">其中 {byAdmin} 个由站长停用</span>
          </>
        )}
      </>
    );
  return (
    <Parts
      of={[
        `${active.length} 个有效`,
        `今天已转 ${fishText(today)} 🐟`,
        byAdmin > 0 && `${byAdmin} 个由站长停用`,
      ]}
    />
  );
}

/**
 * 开放接口密钥, a page of its own (/balance/keys): the working keys, and
 * the stopped ones behind a line (balance-design §16, 2026-10-26).
 */
export function ApiKeysPage({ user }: { user: SessionUser }) {
  const query = useApiKeys(user.id, true);
  const [making, setMaking] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [showStopped, setShowStopped] = useState(false);
  const keys = query.data?.items ?? [];
  const active = keys.filter((key) => key.status === "active");
  const stopped = keys.filter((key) => key.status !== "active");
  const byAdmin = stopped.filter(
    (key) => key.status === "admin_revoked",
  ).length;
  const max = query.data?.max ?? BALANCE_LIMITS.apiKeysMax;
  const full = active.length >= max;
  // 转账 is PLUS's: without it a key can be read here and stopped, and
  // none made (the server says so too).
  const plus = user.balancePlus === true;
  // The first rows come up in turn (11-motion §2).
  const arriving = useArrivingRows(query.data !== undefined);
  return (
    <PageLoad load={queryLoad(query)} frame>
      <Page>
        <PageHeader
          refreshable
          back={{ label: "🐟额", href: "/balance" }}
          title={
            <span className="inline-flex items-center gap-2">
              开放接口密钥
              <PlusBadge />
            </span>
          }
          // At the limit the reason is said where the eye is, not in a hover
          // title a phone never shows (sweep 2026-11-21, R3-TASTE-8).
          description={
            !plus ? (
              "开通🐟额 PLUS 后才能新建密钥。"
            ) : full ? (
              `最多 ${max} 个有效密钥，停用一个才能再新建。`
            ) : (
              <>
                接入网站或程序时用，用法见
                <Link
                  to="/help/api"
                  className="whitespace-nowrap text-accent-ink hover:underline"
                >
                  接口说明
                </Link>
                。
              </>
            )
          }
          actions={
            plus && (
              <Button
                variant="primary"
                onClick={() => {
                  if (!full) setMaking(true);
                }}
                aria-disabled={full || undefined}
                data-disabled={full || undefined}
              >
                新建
              </Button>
            )
          }
        />
        {/* Rows already there when the list appears stay put; one made or
          stopped later opens or closes. */}
        <ResultLoad
          id={active.length > 0 ? "rows" : "empty"}
          load={resultOf(query)}
          skeleton={<ListSkeleton rows={2} />}
          className="gap-2 @wide/window:gap-2"
        >
          {active.length === 0 ? (
            <EmptyNote
              title={stopped.length > 0 ? "没有有效的密钥" : "还没有密钥"}
              text={plus ? "新建一个，交给你的网站或程序。" : undefined}
            />
          ) : (
            <Panel
              as="ul"
              className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
            >
              <AnimatePresence initial={false}>
                {active.map((key) => (
                  <KeyRow key={key.id} apiKey={key} onOpen={setOpened} />
                ))}
              </AnimatePresence>
            </Panel>
          )}
          {stopped.length > 0 && (
            <Button
              variant="quiet"
              size="xs"
              aria-haspopup="dialog"
              className="gap-0.5 justify-self-center pr-1.5"
              onClick={() => setShowStopped(true)}
            >
              已停用的密钥 {stopped.length} 个
              {byAdmin > 0 && `（${byAdmin} 个由站长停用）`}
              <ChevronRight aria-hidden="true" />
            </Button>
          )}
        </ResultLoad>
        <NewKeyDialog
          open={making}
          onClose={() => setMaking(false)}
          user={user}
        />
        <KeyDialog user={user} id={opened} onClose={() => setOpened(null)} />
        <StoppedKeysDialog
          user={user}
          open={showStopped}
          keys={stopped}
          onClose={() => setShowStopped(false)}
        />
      </Page>
    </PageLoad>
  );
}

/** A dialog's rows: up in turn as it opens; more of them open in place. */
function DialogRows({ children }: { children: ReactNode }) {
  const arriving = useArrivingRows();
  return (
    <ul className={cn("flex flex-col gap-0.5", arriving)}>
      <AnimatePresence initial={false}>{children}</AnimatePresence>
    </ul>
  );
}

/** 已停用的密钥: the stopped keys, each opening its detail over this. */
function StoppedKeysDialog({
  user,
  open,
  keys,
  onClose,
}: {
  user: SessionUser;
  open: boolean;
  keys: BalanceApiKey[];
  onClose: () => void;
}) {
  const titleId = useId();
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      onClosed={() => setOpened(null)}
      labelledBy={titleId}
      width="30rem"
    >
      <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
        <h2 id={titleId} className="text-lg font-semibold text-ink">
          已停用的密钥 · {keys.length} 个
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
      <div className="view-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4">
        <DialogRows>
          {keys.map((key) => (
            <KeyRow key={key.id} apiKey={key} onOpen={setOpened} />
          ))}
        </DialogRows>
      </div>
      <KeyDialog user={user} id={opened} onClose={() => setOpened(null)} />
    </WindowDialog>
  );
}

/** The 每日上限 box: empty is no limit; `amount` is what the server takes. */
function typedLimit(value: string) {
  const empty = value.trim() === "";
  const minor = empty ? null : typedMinor(value);
  return {
    minor,
    bad: !empty && (minor === null || minor <= 0),
    amount: minor === null ? null : typedAmount(value),
  };
}

/** The 每日上限 box with its notes, for a new key and for changing one. */
function DailyLimitField({
  value,
  onChange,
  onEnter,
  labelHidden,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  labelHidden?: boolean;
  /** Another note under the box. */
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <Field label="每日上限" htmlFor={id} labelHidden={labelHidden}>
      <TextInput
        id={id}
        inputMode="decimal"
        suffix="🐟"
        value={value}
        placeholder="选填，不填就不限"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isPlainEnter(event)) onEnter();
        }}
      />
      <p className="text-xs text-ink-3">
        按北京时间每天 0 点重新算，网页上的转账不算在里面。
      </p>
      <Reveal show={typedLimit(value).bad}>
        <p className="text-xs text-danger">填一个大于 0 的数量</p>
      </Reveal>
      {children}
    </Field>
  );
}

/** 新建: a name and, if wanted, a daily limit; then the key, this once. */
function NewKeyDialog({
  open,
  onClose,
  user,
}: {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
}) {
  const nameId = useId();
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const { create } = useApiKeyActions(user.id);
  const trimmed = name.trim();
  const tooLong = Array.from(trimmed).length > BALANCE_LIMITS.apiKeyNameMax;
  const dailyLimit = typedLimit(limit);
  const ready =
    trimmed.length > 0 && !tooLong && !dailyLimit.bad && !create.isPending;
  const submit = async () => {
    if (!ready) return;
    setError(null);
    try {
      const made = await create.mutateAsync({
        name: trimmed,
        dailyLimit: dailyLimit.amount,
      });
      setToken(made.token);
    } catch (failure) {
      // A key made without its answer is never shown again: it can only be
      // stopped (07 §1; sweep 2026-11-21 E5).
      setError(
        failureText(
          failure,
          "生成密钥没有完成：网络或服务出了问题，密钥可能已经生成了。可以再试一次，多出来的密钥在列表里停用。",
        ),
      );
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setName("");
        setLimit("");
        setError(null);
        setToken(null);
      }}
      busy={create.isPending}
      title="新建开放接口密钥"
      text="交给你的网站或程序，它就能用你的🐟额转账。"
      error={error}
      actions={
        token ? (
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>返回</Button>
            <Button
              variant="primary"
              onClick={() => void submit()}
              aria-disabled={!ready || undefined}
              data-disabled={!ready || undefined}
            >
              {create.isPending ? "正在生成…" : "生成"}
            </Button>
          </>
        )
      }
    >
      <Swap id={token ? "made" : "form"}>
        {token ? (
          <div className="grid gap-2">
            <div className="flex items-center gap-2">
              <TextInput
                aria-label="密钥"
                readOnly
                value={token}
                mono
                className="min-w-0 flex-1"
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton value={token} label="密钥" />
            </div>
            <p className="text-xs text-warning">
              只显示这一次。丢了就停用它，再新建一个。
            </p>
            <p className="text-xs text-ink-3">
              拿到密钥的人能用它转走你的🐟，也能看到你收到的转账。
            </p>
          </div>
        ) : (
          <div className="grid gap-4">
            <Field label="名称" htmlFor={nameId}>
              <TextInput
                id={nameId}
                value={name}
                placeholder="比如网站名"
                onChange={(event) => setName(event.target.value)}
              />
              <Reveal show={tooLong}>
                <p className="text-xs text-danger">
                  名称最多 {BALANCE_LIMITS.apiKeyNameMax} 个字
                </p>
              </Reveal>
            </Field>
            <DailyLimitField
              value={limit}
              onChange={setLimit}
              onEnter={() => void submit()}
            />
          </div>
        )}
      </Swap>
    </ConfirmDialog>
  );
}

/** 修改 the daily limit of a key in use, over the key's own window. */
function KeyLimitDialog({
  user,
  apiKey,
  open,
  onClose,
}: {
  user: SessionUser;
  apiKey: BalanceApiKey | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const { setLimit } = useApiKeyActions(user.id);
  // Null until something is typed: the box starts at the limit as it is.
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = apiKey?.dailyLimitMinor ?? null;
  const used = apiKey?.usedTodayMinor ?? 0;
  const value = typed ?? (current === null ? "" : inputAmount(current));
  const limit = typedLimit(value);
  const changed = limit.minor !== current;
  const ready = Boolean(apiKey) && changed && !limit.bad && !setLimit.isPending;
  const submit = async () => {
    if (!ready || !apiKey) return;
    setError(null);
    try {
      await setLimit.mutateAsync({ id: apiKey.id, dailyLimit: limit.amount });
      onClose();
    } catch (failure) {
      setError(
        failureText(
          failure,
          "保存没有完成：网络或服务出了问题，新的上限可能已经生效了。可以再试一次。",
        ),
      );
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setTyped(null);
        setError(null);
      }}
      busy={setLimit.isPending}
      title="修改每日上限"
      text="保存后马上生效，这个密钥的下一笔转账就按新的上限算。"
      error={error}
      actions={
        <>
          <Button onClick={onClose}>返回</Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            aria-disabled={!ready || undefined}
            data-disabled={!ready || undefined}
          >
            {setLimit.isPending ? "正在保存…" : "保存"}
          </Button>
        </>
      }
    >
      <DailyLimitField
        labelHidden
        value={value}
        onChange={setTyped}
        onEnter={() => void submit()}
      >
        <Reveal show={changed && limit.minor !== null && used >= limit.minor}>
          <p className="text-xs text-warning">
            今天已经转了 {fishText(used)}{" "}
            🐟，保存后今天不能再用这个密钥转账，明天 0 点起按新的上限算。
          </p>
        </Reveal>
      </DailyLimitField>
    </ConfirmDialog>
  );
}

/** One key: how much it sent, where from last, and stopping it. */
function KeyDialog({
  user,
  id,
  onClose,
}: {
  user: SessionUser;
  id: string | null;
  onClose: () => void;
}) {
  const kept = useRef<string | null>(null);
  if (id) kept.current = id;
  const query = useApiKey(user.id, kept.current);
  const { revoke } = useApiKeyActions(user.id);
  const [stopping, setStopping] = useState(false);
  const [changingLimit, setChangingLimit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const first = query.data?.pages[0];
  const key = first?.key;
  const totals = first?.totals;
  // A first read that failed used to leave 正在读取… for good, with only
  // 关闭: now 重试, and only a 404 says it is not there (sweep 2026-11-21
  // E8). A refetch after 停用 that fails keeps what is shown.
  const missing =
    query.error instanceof ActivityRequestError && query.error.status === 404;
  const failed = !first && !missing && query.isError && !query.isFetching;
  const stop = async () => {
    if (!key) return;
    setError(null);
    try {
      await revoke.mutateAsync(key.id);
      setStopping(false);
      await query.refetch();
    } catch (failure) {
      setError(
        failureText(
          failure,
          "停用没有完成：网络或服务出了问题，可能已经停用了。可以再试一次。",
        ),
      );
    }
  };
  const sum = (part: { count: number; totalMinor: number }) =>
    `${formatCount(part.count)} 笔 · ${fishText(part.totalMinor)} 🐟`;
  return (
    <ConfirmDialog
      open={id !== null}
      onClose={onClose}
      onClosed={() => {
        kept.current = null;
        setStopping(false);
        setChangingLimit(false);
        setListing(false);
        setError(null);
      }}
      title={key ? `密钥「${key.name}」` : "密钥"}
      text={
        <MorphLabel fit={false}>
          {key
            ? key.status === "admin_revoked"
              ? `站长停用：${key.revokeReason ?? ""}`
              : key.status === "revoked"
                ? "已停用，用它的网站和程序转不了了。"
                : limitLine(key)
            : missing
              ? "没有找到这个密钥。"
              : failed
                ? ""
                : "正在读取…"}
        </MorphLabel>
      }
      actions={
        <>
          {key?.status === "active" && (
            <Button variant="danger" onClick={() => setStopping(true)}>
              停用
            </Button>
          )}
          <Button onClick={onClose}>关闭</Button>
        </>
      }
    >
      {!missing && (
        <Swap id={key && totals ? "key" : failed ? "failed" : "wait"}>
          {key && totals ? (
            <div className="grid gap-4">
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <dt className="text-ink-3">每日上限</dt>
                <dd className="flex min-w-0 items-center gap-1.5 text-ink tabular-nums">
                  <MorphLabel fit={false}>
                    {key.dailyLimitMinor === null
                      ? "不限"
                      : `${fishText(key.dailyLimitMinor)} 🐟`}
                  </MorphLabel>
                  {key.status === "active" && (
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-haspopup="dialog"
                      aria-label="修改每日上限"
                      className="-my-1.5"
                      onClick={() => setChangingLimit(true)}
                    >
                      修改
                    </Button>
                  )}
                </dd>
                {[
                  ["今天", sum(totals.today)],
                  ["近 7 天", sum(totals.week)],
                  ["全部", sum(totals.all)],
                  [
                    "上次转账",
                    key.lastTransferAt
                      ? `${clockSeconds(key.lastTransferAt)}${key.lastTransferIp ? `，来自 ${key.lastTransferIp}` : ""}`
                      : "还没用它转过",
                  ],
                  ["末 4 位", `…${key.lastFour}`],
                  ["新建时间", clockSeconds(key.createdAt)],
                ].map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-ink-3">{label}</dt>
                    <dd className="min-w-0 text-ink tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              {key.lastTransferIp && key.status === "active" && (
                <p className="text-xs text-ink-3">
                  这个 IP 不是你的网站或程序的，就该停用它。
                </p>
              )}
              {/* What it sent opens over this, so 停用 stays in reach. */}
              {totals.all.count > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-haspopup="dialog"
                  className="-ml-2 gap-0.5 justify-self-start pr-1.5"
                  onClick={() => setListing(true)}
                >
                  用它转的 {formatCount(totals.all.count)} 笔
                  <ChevronRight aria-hidden="true" />
                </Button>
              )}
            </div>
          ) : failed ? (
            <ResultError onRetry={() => void query.refetch()} />
          ) : (
            <ListSkeleton rows={2} />
          )}
        </Swap>
      )}
      <KeyTransfersDialog
        user={user}
        id={listing ? kept.current : null}
        onClose={() => setListing(false)}
      />
      <KeyLimitDialog
        user={user}
        apiKey={key}
        open={changingLimit}
        onClose={() => setChangingLimit(false)}
      />
      <ConfirmDialog
        open={stopping}
        onClose={() => {
          setStopping(false);
          setError(null);
        }}
        busy={revoke.isPending}
        title={`停用密钥「${key?.name ?? ""}」？`}
        text="停用后，用它的网站和程序就转不了了，不能恢复。"
        error={error}
        actions={
          <>
            <Button onClick={() => setStopping(false)}>返回</Button>
            <Button
              variant="danger"
              onClick={() => void stop()}
              aria-disabled={revoke.isPending || undefined}
            >
              {revoke.isPending ? "正在停用…" : "停用"}
            </Button>
          </>
        }
      />
    </ConfirmDialog>
  );
}

/** 用它转的: what one key sent, twenty more as it scrolls. */
function KeyTransfersDialog({
  user,
  id,
  onClose,
}: {
  user: SessionUser;
  id: string | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const kept = useRef<string | null>(null);
  if (id) kept.current = id;
  const query = useApiKey(user.id, kept.current);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const [transferId, setTransferId] = useState<string | null>(null);
  const first = query.data?.pages[0];
  const count = first?.totals.all.count ?? 0;
  const transfers = query.data?.pages.flatMap((page) => page.transfers) ?? [];
  return (
    <WindowDialog
      open={id !== null}
      onClose={onClose}
      onClosed={() => {
        kept.current = null;
        setTransferId(null);
      }}
      labelledBy={titleId}
      width="32rem"
    >
      <header className="grid gap-1 px-5 pt-4 pb-2">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            用它转的 · {formatCount(count)} 笔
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
        </div>
        {first && (
          <p className="truncate text-sm text-ink-2">
            密钥「{first.key.name}」
            <span className="font-mono text-xs text-ink-3">
              {" "}
              …{first.key.lastFour}
            </span>
          </p>
        )}
      </header>
      <div className="view-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4">
        <DialogRows>
          {transfers.map((transfer) => (
            <TransferRow
              key={transfer.id}
              // Every one of them is this key's: its name is above.
              transfer={{ ...transfer, apiKeyName: null }}
              onOpen={setTransferId}
            />
          ))}
        </DialogRows>
        <LazyListEnd list={list} done={`共 ${formatCount(count)} 笔`} />
      </div>
      <TransferDetailDialog
        user={user}
        id={transferId}
        onClose={() => setTransferId(null)}
        onOpen={setTransferId}
      />
    </WindowDialog>
  );
}
