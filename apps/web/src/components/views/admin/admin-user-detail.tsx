import {
  type AdminUserDetail,
  type AdminUserListItem,
  formatCount,
  TRUST_LEVEL_NAMES,
} from "@hb/contracts";
import type { ReactNode } from "react";
import { useAdminUser } from "../../../lib/admin";
import { cn } from "../../../lib/cn";
import { clockLabel, fullTime } from "../../../lib/roster-time";
import { amountText } from "../../../lib/units";
import { PlusMark } from "../../balance/plus";
import { Facts } from "../../page/page";
import { Bone } from "../../page/page-state";
import { useWindowInfo } from "../../shell/window-info";
import { Avatar } from "../../ui/avatar";
import { CopyButton } from "../../ui/copy-button";
import { Segmented } from "../../ui/field";
import { Fish } from "../../ui/fish";
import { PersonName } from "../../ui/person";
import { Swap } from "../../ui/reveal";
import { StatusChip } from "../../ui/status-chip";
import { UserBalance } from "./admin-balance-user";
import { DetailPart, DetailRetry, DetailRows } from "./admin-frame";
import { TabLine, UserJoined, UserSending } from "./admin-user-records";
import { UserTips, UserTokens } from "./admin-user-stops";

// 用户's detail (redesign/07 §10): everything about one person in tabs. Each
// reads its own as it opens, so looking at someone's 等级 costs two rows.

const parts = [
  { value: "info", label: "资料" },
  { value: "joined", label: "领到" },
  { value: "sent", label: "发出" },
  { value: "fish", label: "🐟额" },
  { value: "tips", label: "打赏" },
  { value: "tokens", label: "令牌" },
] as const;

type Part = (typeof parts)[number]["value"];

/** "Lv3 活跃用户", or 等级未知 for one never read. */
export function levelLabel(level: number | null) {
  return level === null
    ? "等级未知"
    : `Lv${level} ${TRUST_LEVEL_NAMES[level] ?? ""}`.trim();
}

const monthDay = (at: number) => {
  const date = new Date(at);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
};

function dateLabel(at: number) {
  const date = new Date(at);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 站长, 停用, 禁言 and PLUS, beside a name. */
export function UserMarks({ user }: { user: AdminUserListItem }) {
  return (
    <>
      {user.admin && <StatusChip tone="gold">站长</StatusChip>}
      {!user.active && <StatusChip>停用</StatusChip>}
      {user.silenced && <StatusChip>禁言</StatusChip>}
      {user.plus && <PlusMark />}
    </>
  );
}

const small = (text: string) => (
  <span className="ms-1.5 text-xs text-ink-3">{text}</span>
);

/** 资料: how much of the site they use, then who they are. */
function UserInfo({
  user,
  query,
}: {
  user: AdminUserListItem;
  query: ReturnType<typeof useAdminUser>;
}) {
  const read = query.data?.user;
  const failed = query.isError;
  // Read with the detail: a short grey bar until it is in.
  const later = (value: (detail: AdminUserDetail) => ReactNode) =>
    read ? value(read) : failed ? "—" : <Bone className="my-1 h-4 w-20" />;
  const note = (value: (detail: AdminUserDetail) => string) =>
    read ? (
      value(read)
    ) : failed ? undefined : (
      <Bone className="my-0.5 h-3 w-24" />
    );
  return (
    <div className="grid gap-5">
      <Facts
        className="gap-x-4 @wide/window:grid-cols-2"
        items={[
          {
            label: "领到",
            value: later((detail) => amountText(detail.amounts.received)),
            note: note(
              ({ counts }) =>
                `领取 ${formatCount(counts.claims)} 次${counts.registrations ? ` · 报名 ${formatCount(counts.registrations)} 次` : ""}`,
            ),
          },
          {
            label: "发出",
            value: later((detail) => amountText(detail.amounts.sent)),
            note: note(({ counts }) =>
              counts.authoredActivities
                ? `${formatCount(counts.authoredActivities)} 个红包，只算领走的`
                : "没有发过红包",
            ),
          },
        ]}
      />
      <DetailRetry query={query} />
      <DetailRows
        rows={[
          {
            label: "🐟额",
            value: user.fish ? (
              <Fish
                minor={user.fish.availableMinor}
                className={cn(user.fish.availableMinor < 0 && "text-danger")}
              />
            ) : (
              "没有用过"
            ),
          },
          {
            label: "等级",
            value:
              user.trustLevel === null ? (
                <>未知{small("10 月 22 日以后还没登录过")}</>
              ) : (
                <>
                  {levelLabel(user.trustLevel)}
                  {user.profileSeenAt !== null &&
                    small(`${monthDay(user.profileSeenAt)}读到`)}
                </>
              ),
          },
          {
            label: "状态",
            value: `${user.active ? "正常" : "停用（LINUX DO 账号已停用）"}${user.silenced ? "，社区禁言中" : ""}`,
          },
          {
            label: "第一次登录",
            value: (
              <span title={fullTime(user.createdAt)}>
                {dateLabel(user.createdAt)}
              </span>
            ),
          },
          {
            label: "最近来过",
            value: later((detail) => (
              <span title={fullTime(detail.lastSeenAt ?? user.createdAt)}>
                {detail.lastSeenAt === null
                  ? "之后没再来过"
                  : clockLabel(detail.lastSeenAt)}
              </span>
            )),
          },
          { label: "LINUX DO ID", value: user.externalId },
          {
            label: "本站 ID",
            value: (
              <span className="flex items-center gap-1">
                <span className="min-w-0 font-mono text-xs">{user.id}</span>
                <CopyButton value={user.id} label="本站 ID" />
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}

/**
 * One person. The tab is in the address (`part`), handed down: someone's
 * detail that is leaving keeps the one it was shown with. A link to another
 * person from here starts at 资料, choosing another row keeps it.
 */
export function UserDetail({
  user,
  part: wanted,
  onPart,
}: {
  user: AdminUserListItem;
  part: string | undefined;
  onPart: (part: string | undefined) => void;
}) {
  const { roomy, compact } = useWindowInfo();
  const query = useAdminUser(user.id);
  const read = query.data?.user;
  const part = parts.find((item) => item.value === wanted)?.value ?? "info";
  return (
    <div
      className={cn(
        "flex flex-col gap-4",
        // The narrow windows' dialog keeps its full height, whatever the tab
        // holds: standing at the bottom (or the middle), it would move the
        // tabs under the finger as each one's rows come in.
        !roomy &&
          (compact
            ? "min-h-[calc(85cqh-6.1rem)]"
            : "min-h-[calc(min(42rem,85cqh)-5.25rem)]"),
      )}
    >
      <div className="flex items-center gap-3">
        <Avatar name={user.displayName} src={user.avatarUrl} size={44} />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <PersonName
              name={user.displayName}
              username={user.username}
              avatarUrl={user.avatarUrl}
              className="min-w-0 text-base font-semibold text-ink"
            />
            <UserMarks user={user} />
          </span>
          <span className="truncate text-sm text-ink-2">@{user.username}</span>
        </div>
      </div>
      <div className="max-w-full">
        <Segmented<Part>
          size="sm"
          stretch
          label="看这个人的什么"
          value={part}
          options={[...parts]}
          onChange={(next) => onPart(next === "info" ? undefined : next)}
        />
      </div>
      <Swap id={part} place={parts.findIndex((item) => item.value === part)}>
        {part === "info" ? (
          <UserInfo user={user} query={query} />
        ) : part === "joined" ? (
          <UserJoined userId={user.id} counts={read?.counts ?? null} />
        ) : part === "sent" ? (
          <UserSending
            userId={user.id}
            authored={read?.counts.authoredActivities ?? null}
          />
        ) : part === "fish" ? (
          <div className="grid gap-3">
            <UserBalance userId={user.id} username={user.username} />
            <TabLine
              more={{
                label: "这个人的转入转出",
                to: "/admin/balance",
                search: { q: user.username },
              }}
            />
          </div>
        ) : part === "tips" ? (
          <DetailPart query={query} lines={3} what="打赏">
            {(data) => <UserTips userId={user.id} tips={data.user.tips} />}
          </DetailPart>
        ) : (
          <UserTokens userId={user.id} />
        )}
      </Swap>
    </div>
  );
}
