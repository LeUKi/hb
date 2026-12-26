import { BALANCE_LIMITS, formatCount, ungroupDigits } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useId, useState } from "react";
import {
  useAdminInviteLinks,
  useAdminInvites,
  useAdminMembers,
  useBalanceAdmin,
} from "../../../lib/admin-balance";
import { useInviteePreview } from "../../../lib/balance";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote } from "../../page/page";
import { ResultLoad, resultOf } from "../../page/page-state";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { WindowDialog } from "../../shell/window-dialog";
import { Avatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import {
  ChoiceCards,
  Field,
  isPlainEnter,
  Segmented,
  TextArea,
  TextInput,
} from "../../ui/field";
import { Fish } from "../../ui/fish";
import { PersonLine } from "../../ui/person-line";
import { Reveal, RevealInline, Swap } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";
import { StatusChip } from "../../ui/status-chip";
import { FilterChip, SearchBox, useSettled } from "./admin-frame";
import { UserLink } from "./admin-links";

/** One 通用链接, by when it was made: whose 开通的人 to show. */
type MembersOfLink = { id: string; createdAt: number };

const inviteStatusText = {
  pending: "待接受",
  accepted: "已接受",
  expired: "已过期",
  stopped: "已停用",
} as const;
const inviteStatusTone = {
  pending: "warning",
  accepted: "success",
  expired: "neutral",
  stopped: "neutral",
} as const;

/** A link just made: shown until the modal closes, and never again. */
type MadeLink = {
  url: string;
  /** Null: any number of people; for good. */
  maxUses: number | null;
  days: number | null;
  /** In whose name, when not one's own. */
  inviter: string | null;
};

/**
 * 邀请: 开通的人 (everyone who opened 🐟额 PLUS, and who brought them in),
 * 邀请记录 (every link for a username, and what became of it) and 通用链接
 * (an admin's links for whoever has them).
 */
export function InvitesDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const [view, setView] = useState<"members" | "invites" | "links">("members");
  // 开通的人 of one 通用链接, from its row.
  const [link, setLink] = useState<MembersOfLink | null>(null);
  const [made, setMade] = useState<MadeLink | null>(null);
  const query = useAdminInvites(open && view === "invites");
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setView("members");
        setMade(null);
        setLink(null);
      }}
      labelledBy={titleId}
      width="32rem"
    >
      <div className="flex h-[min(36rem,80cqh)] min-h-0 flex-col">
        <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            邀请
          </h2>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="关闭"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <div className="px-5 pb-3">
          <Segmented
            size="sm"
            label="邀请"
            value={view}
            onChange={setView}
            options={[
              { value: "members", label: "开通的人" },
              { value: "invites", label: "邀请记录" },
              { value: "links", label: "通用链接" },
            ]}
          />
        </div>
        <div className="view-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
          <Swap id={view} place={["members", "invites", "links"].indexOf(view)}>
            {view === "members" ? (
              <Members
                open={open}
                onPick={onClose}
                link={link}
                onLink={setLink}
              />
            ) : view === "links" ? (
              <InviteLinks
                open={open}
                made={made}
                onMade={setMade}
                onMembers={(next) => {
                  setLink(next);
                  setView("members");
                }}
              />
            ) : (
              <ResultLoad
                id={items.length ? "rows" : "empty"}
                load={resultOf(query)}
              >
                {items.length === 0 ? (
                  <EmptyNote
                    title="还没有邀请"
                    text="开通🐟额 PLUS 的人和你在🐟额页发出的邀请，都记在这里。"
                  />
                ) : (
                  <div className="grid gap-2">
                    <ul className="grid">
                      {items.map((invite) => (
                        <li
                          key={invite.id}
                          className="flex items-center gap-3 border-line border-b py-2.5 last:border-b-0"
                        >
                          <Avatar
                            name={invite.inviter?.displayName ?? "?"}
                            src={invite.inviter?.avatarUrl ?? null}
                            size={28}
                          />
                          <span className="grid min-w-0 flex-1 gap-0.5">
                            <span className="text-sm text-ink [overflow-wrap:anywhere]">
                              <UserLink
                                id={invite.inviterId}
                                name={invite.inviter?.displayName ?? "站长"}
                              />{" "}
                              邀请{" "}
                              <UserLink
                                id={invite.acceptedUserId}
                                name={`@${invite.acceptedBy?.username ?? invite.username}`}
                              />
                            </span>
                            <span className="text-xs text-ink-3 tabular-nums">
                              {clockSeconds(invite.createdAt)}
                              {invite.acceptedAt !== null
                                ? ` · ${clockLabel(invite.acceptedAt)} 接受`
                                : ""}
                            </span>
                          </span>
                          <StatusChip tone={inviteStatusTone[invite.status]}>
                            {inviteStatusText[invite.status]}
                          </StatusChip>
                        </li>
                      ))}
                    </ul>
                    <LazyListEnd
                      list={list}
                      done={`共 ${formatCount(items.length)} 条`}
                    />
                  </div>
                )}
              </ResultLoad>
            )}
          </Swap>
        </div>
      </div>
    </WindowDialog>
  );
}

const linkStatusText = {
  active: "有效",
  used_up: "已用完",
  expired: "已过期",
  stopped: "已停用",
} as const;
const linkStatusTone = {
  active: "success",
  used_up: "neutral",
  expired: "neutral",
  stopped: "neutral",
} as const;

/** What 最多几个人用 may be. */
const maxUsesRange = `1–${formatCount(BALANCE_LIMITS.inviteLinkMaxUses)}`;

/** 最多几个人用: nothing is any number (null); else 1–1000, or invalid. */
function maxUsesOf(text: string): number | null | "invalid" {
  const typed = ungroupDigits(text.trim());
  if (!typed) return null;
  if (!/^\d{1,4}$/.test(typed)) return "invalid";
  const value = Number(typed);
  return value >= 1 && value <= BALANCE_LIMITS.inviteLinkMaxUses
    ? value
    : "invalid";
}

/** 永久 or a number of days, as the segmented control has it. */
type LinkLifetime = "1" | "7" | "forever";

/**
 * 通用链接 (docs/balance-design.md §13): up to how many people (or any),
 * for 1 or 7 days or for good, in one's own name or that of someone who
 * has been here, with a 附言; then the link, once. Below, every one made;
 * an open one can be stopped (who is in stays in).
 */
function InviteLinks({
  open,
  made,
  onMade,
  onMembers,
}: {
  open: boolean;
  made: MadeLink | null;
  onMade: (made: MadeLink | null) => void;
  /** See who came through one. */
  onMembers: (link: MembersOfLink) => void;
}) {
  const identity = useIdentity();
  const actions = useBalanceAdmin(identity.csrfToken ?? "");
  const query = useAdminInviteLinks(open);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  const inputId = useId();
  const nameId = useId();
  const noteId = useId();
  const [count, setCount] = useState("");
  const [days, setDays] = useState<LinkLifetime>("1");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept while the confirmation closes, so its sentence does not blank.
  const [stopping, setStopping] = useState<(typeof items)[number] | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const maxUses = maxUsesOf(count);
  // 以谁的名义: who that is here; one who has not been cannot be named.
  const named = name.trim().toLowerCase();
  // Looked up once typing pauses (0.3 s), not on every key; until then
  // (and while it reads) nothing is said about the name.
  const settledName = useSettled(named);
  const preview = useInviteePreview(identity.user?.id ?? "", settledName);
  const found =
    settledName === named && !preview.isPlaceholderData && preview.data
      ? preview.data.user
      : undefined;
  const nameMissing = named.length > 0 && found === null;
  const nameReady = !named || found?.username.toLowerCase() === named || false;
  const noteLength = Array.from(note.trim()).length;
  const ready =
    maxUses !== "invalid" &&
    nameReady &&
    noteLength <= BALANCE_LIMITS.inviteLinkNoteMax &&
    !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const lifetime = days === "forever" ? null : days === "7" ? 7 : 1;
      const result = await actions.createInviteLink({
        maxUses,
        days: lifetime,
        inviterUsername: named || null,
        note: note.trim() || null,
      });
      onMade({
        url: result.url,
        maxUses,
        days: lifetime,
        inviter: found && !preview.data?.self ? found.username : null,
      });
      setCount("");
      setName("");
      setNote("");
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "链接没有生成。可以再试一次。",
      );
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!stopping || stopBusy) return;
    setStopBusy(true);
    setStopError(null);
    try {
      await actions.stopInviteLink(stopping.id);
      setStopOpen(false);
    } catch (failure) {
      setStopError(
        failure instanceof Error
          ? failure.message
          : "停用没有完成。可以再试一次。",
      );
    } finally {
      setStopBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <Swap id={made ? "made" : "form"}>
        {made ? (
          <div className="grid gap-2">
            <p className="text-sm text-ink-2">
              通用链接（
              {made.maxUses === null
                ? "不限人数"
                : `最多 ${formatCount(made.maxUses)} 人`}
              ，{made.days === null ? "永久有效" : `${made.days} 天内有效`}
              {made.inviter && `，以 @${made.inviter} 的名义`}）：
            </p>
            <div className="flex items-center gap-2">
              <TextInput
                aria-label="通用链接"
                readOnly
                value={made.url}
                mono
                className="min-w-0 flex-1"
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton value={made.url} label="通用链接" />
            </div>
            <p className="text-xs text-ink-3">
              链接只显示这一次，关掉弹窗前先复制好。
            </p>
            <div>
              <Button size="sm" onClick={() => onMade(null)}>
                再生成一条
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-2">
              不写用户名，谁拿到都能接受，适合发到群里。
            </p>
            <Field
              label="最多几个人用"
              htmlFor={inputId}
              hint={`${maxUsesRange} 人，不填不限`}
              error={
                maxUses === "invalid"
                  ? `填 ${maxUsesRange} 之间的整数`
                  : undefined
              }
            >
              <TextInput
                id={inputId}
                value={count}
                inputMode="numeric"
                autoComplete="off"
                placeholder="不限"
                suffix="人"
                onChange={(event) => {
                  setCount(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (isPlainEnter(event)) void submit();
                }}
              />
            </Field>
            <Field label="有效期">
              <ChoiceCards
                label="有效期"
                value={days}
                onChange={setDays}
                columns={3}
                options={[
                  {
                    value: "1",
                    title: "1 天",
                    description: "24 小时后失效，适合当场发到群里。",
                  },
                  {
                    value: "7",
                    title: "7 天",
                    description: "一周后失效，适合发在帖子里。",
                  },
                  {
                    value: "forever",
                    title: "永久",
                    description: "不会过期，不用了记得停用。",
                  },
                ]}
              />
            </Field>
            <Field
              label="以谁的名义"
              optional
              htmlFor={nameId}
              hint="不填就是你自己。"
              error={nameMissing ? "这个人还没来过本站" : undefined}
            >
              <TextInput
                id={nameId}
                value={name}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                prefix="@"
                invalid={nameMissing}
                onChange={(event) => {
                  // The @ is already there: a pasted “@name” keeps just one.
                  setName(event.target.value.replace(/^\s*@+/, ""));
                  setError(null);
                }}
              />
              <Reveal show={Boolean(named && found)}>
                {found && <PersonLine person={found} />}
              </Reveal>
            </Field>
            <Field
              label="附言"
              optional
              htmlFor={noteId}
              aside={`${noteLength}/${BALANCE_LIMITS.inviteLinkNoteMax}`}
              hint={`显示在邀请页的标题下面，最多 ${BALANCE_LIMITS.inviteLinkNoteMax} 个字。`}
              error={
                noteLength > BALANCE_LIMITS.inviteLinkNoteMax
                  ? `附言最多 ${BALANCE_LIMITS.inviteLinkNoteMax} 个字`
                  : undefined
              }
            >
              <TextArea
                id={noteId}
                rows={2}
                value={note}
                invalid={noteLength > BALANCE_LIMITS.inviteLinkNoteMax}
                onChange={(event) => {
                  setNote(event.target.value);
                  setError(null);
                }}
              />
            </Field>
            <Reveal show={Boolean(error)}>
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            </Reveal>
            <div>
              <Button
                variant="primary"
                onClick={() => void submit()}
                aria-disabled={!ready || undefined}
                data-disabled={!ready || undefined}
              >
                {busy ? "正在生成…" : "生成链接"}
              </Button>
            </div>
          </div>
        )}
      </Swap>
      <section className="grid gap-1 border-line border-t pt-3">
        <h3 className="text-xs text-ink-3">生成过的链接</h3>
        <ResultLoad id={items.length ? "rows" : "empty"} load={resultOf(query)}>
          {items.length === 0 ? (
            <p className="py-2 text-sm text-ink-3">还没有生成过。</p>
          ) : (
            <div className="grid gap-2">
              <ul className="grid">
                {items.map((link) => (
                  <li
                    key={link.id}
                    className="flex items-center gap-3 border-line border-b py-2.5 last:border-b-0"
                  >
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="text-sm text-ink tabular-nums">
                        {link.maxUses === null
                          ? `已用 ${formatCount(link.useCount)} 人`
                          : `已用 ${formatCount(link.useCount)} / ${formatCount(link.maxUses)} 人`}
                      </span>
                      <span className="text-xs text-ink-3 tabular-nums">
                        邀请人 @{link.inviter?.username} · 生成于{" "}
                        {clockLabel(link.createdAt)} ·{" "}
                        {link.stoppedAt !== null
                          ? `@${link.stoppedBy?.username} 停用于 ${clockLabel(link.stoppedAt)}`
                          : link.expiresAt === null
                            ? "永久有效"
                            : `${clockLabel(link.expiresAt)} 到期`}
                      </span>
                      {link.note && (
                        <span className="truncate text-xs text-ink-3">
                          附言：{link.note.replaceAll("\n", " ")}
                        </span>
                      )}
                    </span>
                    <StatusChip tone={linkStatusTone[link.status]}>
                      {linkStatusText[link.status]}
                    </StatusChip>
                    {link.useCount > 0 && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          onMembers({
                            id: link.id,
                            createdAt: link.createdAt,
                          })
                        }
                      >
                        看谁接受了
                      </Button>
                    )}
                    {link.status === "active" && (
                      <Button
                        size="xs"
                        onClick={() => {
                          setStopError(null);
                          setStopping(link);
                          setStopOpen(true);
                        }}
                      >
                        停用
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              <LazyListEnd
                list={list}
                done={`共 ${formatCount(items.length)} 条`}
              />
            </div>
          )}
        </ResultLoad>
      </section>
      <ConfirmDialog
        open={stopOpen}
        onClose={() => setStopOpen(false)}
        busy={stopBusy}
        title="停用这条链接？"
        text={
          stopping
            ? `停用后没人能再用它接受邀请；已经接受的 ${formatCount(stopping.useCount)} 个人不受影响。`
            : ""
        }
        error={stopError}
        actions={
          <>
            <Button
              aria-disabled={stopBusy || undefined}
              onClick={() => {
                if (!stopBusy) setStopOpen(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="danger"
              onClick={() => void stop()}
              aria-disabled={stopBusy || undefined}
            >
              {stopBusy ? "正在停用…" : "停用"}
            </Button>
          </>
        }
      />
    </div>
  );
}

/**
 * 开通的人, searched by name, or those of one 通用链接: a row opens that
 * person in 用户.
 */
function Members({
  open,
  onPick,
  link,
  onLink,
}: {
  open: boolean;
  onPick: () => void;
  link: MembersOfLink | null;
  onLink: (link: MembersOfLink | null) => void;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const q = useSettled(text.trim());
  const query = useAdminMembers(open, {
    q: q || undefined,
    invite: link?.id,
  });
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const total = pages[0]?.total;
  const rows = (
    <ResultLoad id={items.length ? "rows" : "empty"} load={resultOf(query)}>
      {items.length === 0 ? (
        q || link ? (
          <EmptyNote title="没有找到" text="换个用户名看看。" />
        ) : (
          <EmptyNote
            title="还没有开通的人"
            text="在🐟额页点“邀请”发出链接，对方接受后就在这里。"
          />
        )
      ) : (
        <div className="grid gap-2">
          <ul className="grid">
            {items.map((member) => (
              <li
                key={member.id}
                className="-mx-2 border-line border-b last:border-b-0"
              >
                <Squircle radius={radius.row}>
                  <button
                    type="button"
                    className="press flex w-full items-center gap-3 px-2 py-2.5 text-left hover:bg-fill-2"
                    onClick={() => {
                      onPick();
                      void navigate({
                        to: "/admin/users",
                        search: { id: member.id },
                      });
                    }}
                  >
                    <Avatar
                      name={member.user?.displayName ?? "?"}
                      src={member.user?.avatarUrl ?? null}
                      size={28}
                    />
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-sm text-ink">
                        {member.user?.displayName} @{member.user?.username}
                      </span>
                      <span className="truncate text-xs text-ink-3">
                        {member.invitedBy
                          ? `@${member.invitedBy.username} ${member.viaLink ? "的通用链接邀请" : "邀请"}`
                          : "站长加入"}{" "}
                        · {clockLabel(member.since)} 接受
                        {member.invitedCount > 0 &&
                          ` · 邀请了 ${formatCount(member.invitedCount)} 人`}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-ink-2">
                      可用 <Fish minor={member.availableMinor} />
                    </span>
                  </button>
                </Squircle>
              </li>
            ))}
          </ul>
          <LazyListEnd
            list={list}
            done={`共 ${formatCount(total ?? items.length)} 人`}
          />
        </div>
      )}
    </ResultLoad>
  );
  return (
    <div className="flex flex-col gap-2">
      {/* Clear of the scroller's clip at the sides: its focus ring. */}
      <div className="flex flex-wrap items-center gap-2 px-1 pt-1">
        <SearchBox
          label="搜索开通的人"
          placeholder="用户名、昵称或 LINUX DO ID"
          maxLength={200}
          value={text}
          onChange={setText}
        />
        <RevealInline show={link !== null}>
          <FilterChip
            label={
              link ? `${clockLabel(link.createdAt)}的通用链接` : "通用链接"
            }
            onClear={() => onLink(null)}
          />
        </RevealInline>
      </div>
      {rows}
    </div>
  );
}
