import type { PersonalTokenAdminView } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  usePersonalTokenAdmin,
  useSavePersonalTokenSettings,
} from "../../../lib/personal-tokens";
import { limitsLine, TokenUsageChart } from "../../account/token-usage";
import { PageSection, Panel } from "../../page/page";
import { Avatar } from "../../ui/avatar";
import { radius, Squircle } from "../../ui/squircle";
import { Board } from "./admin-judge";
import {
  type SettingField,
  SettingSwitch,
  SettingsFormBody,
  SettingsLoad,
  useSettingsForm,
} from "./admin-settings-form";

/**
 * 个人令牌 (docs/personal-token-design.md §8): the master switch, every
 * account's calls by hour and by day, and the last day's busiest accounts,
 * to see whether the per-minute limits are too tight or too loose.
 */
export function PersonalTokensAdminSection() {
  const query = usePersonalTokenAdmin();
  return (
    <PageSection
      title="个人令牌"
      description="用户给自己的脚本或客户端用的令牌。"
    >
      <SettingsLoad query={query} switches={1}>
        {(view) => (
          <>
            <SwitchForm
              saved={view.settings}
              reread={async () => {
                const read = await query.refetch();
                return read.isError ? null : (read.data?.settings ?? null);
              }}
            />
            <Panel className="grid gap-3 p-5">
              <h3 className="text-sm font-medium text-ink-2">所有账号的调用</h3>
              <TokenUsageChart usage={view.usage} />
              <p className="text-xs text-ink-3">{limitsLine}</p>
            </Panel>
            <Board
              title="最近 24 小时调用最多的账号"
              empty="最近 24 小时没有人用令牌。"
            >
              {view.topUsers.map((user) => (
                <AccountRow key={user.userId} id={user.userId}>
                  <Avatar
                    name={user.displayName ?? user.username ?? "?"}
                    src={user.avatarUrl}
                    size={32}
                  />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate text-sm font-medium text-ink">
                      {user.displayName ?? "已删除的账号"}
                      {user.username && (
                        <span className="ml-1.5 font-normal text-ink-3">
                          @{user.username}
                        </span>
                      )}
                    </span>
                    <span className="truncate text-xs text-ink-3 tabular-nums">
                      {formatCount(user.calls)} 次
                      {user.limited ? (
                        <span className="text-danger">
                          {" "}
                          · 被限流 {formatCount(user.limited)} 次
                        </span>
                      ) : null}
                    </span>
                  </span>
                </AccountRow>
              ))}
            </Board>
          </>
        )}
      </SettingsLoad>
    </PageSection>
  );
}

/** A busy account's row: to its tokens on 用户, where each can be stopped. */
function AccountRow({ id, children }: { id: string; children: ReactNode }) {
  return (
    <li>
      <Squircle radius={radius.row}>
        <Link
          to="/admin/users"
          search={{ id, part: "tokens" }}
          className="press flex w-full items-center gap-3 p-3 text-left hover:bg-fill-2"
        >
          {children}
        </Link>
      </Squircle>
    </li>
  );
}

const fields: SettingField<"enabled">[] = [
  { key: "enabled", label: "允许用个人令牌", kind: "switch" },
];

function SwitchForm({
  saved,
  reread,
}: {
  saved: PersonalTokenAdminView["settings"];
  reread: () => Promise<PersonalTokenAdminView["settings"] | null>;
}) {
  const save = useSavePersonalTokenSettings();
  const form = useSettingsForm({
    saved,
    fields,
    save: ({ version, enabled }) =>
      save.mutateAsync({ expectedVersion: version, enabled }),
    reread,
  });
  return (
    <SettingsFormBody form={form}>
      <SettingSwitch
        form={form}
        name="enabled"
        description="关掉后，带令牌的请求都会被拒绝，网页上照常。已有的令牌不会停用，打开后接着能用。"
      />
    </SettingsFormBody>
  );
}
