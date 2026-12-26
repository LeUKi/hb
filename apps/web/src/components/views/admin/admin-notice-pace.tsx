import {
  formatCount,
  NOTICE_CLOUDFLARE_CAP_MAX,
  NOTICE_LINUX_DO_CAP_MAX,
  type NoticeAdminStats,
  type NoticePace,
} from "@hb/contracts";
import { cn } from "../../../lib/cn";
import {
  useNoticeAdmin,
  useNoticePace,
  useSaveNoticePace,
} from "../../../lib/notices";
import { clockLabel } from "../../../lib/roster-time";
import { PageSection } from "../../page/page";
import { Bone } from "../../page/page-state";
import { MorphLabel } from "../../ui/morph-label";
import { Squircle } from "../../ui/squircle";
import {
  type SettingField,
  SettingInput,
  SettingInputs,
  SettingsFormBody,
  SettingsLoad,
  useSettingsForm,
} from "./admin-settings-form";

type Key = Exclude<keyof NoticePace, "version" | "updatedAt">;

/** The form's four numbers, each with its bounds and words. */
const fields: SettingField<Key>[] = [
  {
    key: "anyGapSeconds",
    label: "任意两封之间",
    kind: "whole",
    suffix: "秒",
    min: 0,
    max: 600,
    hint: "默认 20 秒",
  },
  {
    key: "samePersonGapSeconds",
    label: "同一个人的两封之间",
    kind: "whole",
    suffix: "秒",
    min: 0,
    max: 3600,
    hint: "默认 20 秒",
  },
  {
    key: "linuxDoDailyCap",
    label: "社区邮箱 24 小时内最多发",
    kind: "whole",
    suffix: "封",
    min: 0,
    max: NOTICE_LINUX_DO_CAP_MAX,
    hint: "默认 50 封，社区邮箱最多允许 50 封",
  },
  {
    key: "cloudflareMonthlyCap",
    label: "Cloudflare 每月最多发",
    kind: "whole",
    suffix: "封",
    min: 0,
    max: NOTICE_CLOUDFLARE_CAP_MAX,
    hint: "默认 3,000 封，按北京时间的自然月算，3,000 封以内不另收费",
  },
];

/**
 * 私信通知的间隔和额度 (docs/notification-design.md §2.3, §2.5): the 社区
 * drops mail that comes too close together, so any two wait a little and
 * two to one person longer; the 社区's mailbox sends so many in 24 hours,
 * then Cloudflare so many a month, then none. Saved against the version
 * read; in effect at once. How much of each is used is under its number.
 */
export function NoticePaceSection() {
  const query = useNoticePace();
  return (
    <PageSection
      id="admin-notice-pace"
      title="私信通知"
      description="社区收到挨得太近的信只会转成第一封私信，其余的会丢，所以要隔开发。先用社区邮箱发，24 小时内发满了就改用 Cloudflare 发；Cloudflare 这个月也发满了就不再发，记为发送失败。"
    >
      <SettingsLoad query={query} inputs={4}>
        {({ pace }) => (
          <PaceForm
            saved={pace}
            reread={async () => {
              const read = await query.refetch();
              return read.isError ? null : (read.data?.pace ?? null);
            }}
          />
        )}
      </SettingsLoad>
    </PageSection>
  );
}

function PaceForm({
  saved,
  reread,
}: {
  saved: NoticePace;
  reread: () => Promise<NoticePace | null>;
}) {
  const save = useSaveNoticePace();
  const usage = useNoticeAdmin(true);
  const form = useSettingsForm<Key, NoticePace>({
    saved,
    fields,
    save: ({ version, updatedAt: _, ...next }) =>
      save.mutateAsync({ expectedVersion: version, ...next }),
    reread,
  });
  // Never changed, it is the epoch.
  const changedAt = Date.parse(saved.updatedAt);
  return (
    <>
      <SettingsFormBody form={form}>
        <SettingInputs>
          <SettingInput form={form} name="anyGapSeconds" />
          <SettingInput form={form} name="samePersonGapSeconds" />
          <div className="flex flex-col gap-2.5">
            <SettingInput form={form} name="linuxDoDailyCap" />
            <Used
              way={usage.data?.usage.linuxDo}
              failed={usage.isError}
              saved={saved.linuxDoDailyCap}
              cap={Number(form.now("linuxDoDailyCap"))}
              since="过去 24 小时"
              full="已经发满，现在改用 Cloudflare 发。"
              after="保存后先改用 Cloudflare 发。"
            />
          </div>
          <div className="flex flex-col gap-2.5">
            <SettingInput form={form} name="cloudflareMonthlyCap" />
            <Used
              way={usage.data?.usage.cloudflare}
              failed={usage.isError}
              saved={saved.cloudflareMonthlyCap}
              cap={Number(form.now("cloudflareMonthlyCap"))}
              since="这个月"
              full="已经发满，这个月不再用它发。"
              after="保存后这个月不再用它发。"
            />
          </div>
        </SettingInputs>
      </SettingsFormBody>
      {changedAt > 0 && (
        <p className="px-1 text-xs text-ink-3">
          上次修改：{clockLabel(changedAt)}
        </p>
      )}
    </>
  );
}

/**
 * How much of one way's allowance is used, against the number typed: one
 * that is not saved yet says what saving it does (`after`).
 */
function Used({
  way,
  failed,
  saved,
  cap,
  since,
  full,
  after,
}: {
  way: NoticeAdminStats["usage"]["linuxDo"] | undefined;
  failed: boolean;
  saved: number;
  cap: number;
  since: string;
  full: string;
  after: string;
}) {
  if (!way)
    return failed ? (
      <p className="text-xs text-ink-3">用了多少没有读到。</p>
    ) : (
      <div className="grid gap-1.5" aria-hidden="true">
        <Bone className="h-1.5 w-full" radius={3} />
        <span className="flex h-4 items-center">
          <Bone className="h-3 w-28" />
        </span>
      </div>
    );
  if (!way.configured)
    return <p className="text-xs text-ink-3">还没有设置好，不会用它发。</p>;
  const over = way.used >= cap;
  return (
    <div className="grid gap-1.5">
      <Squircle radius={3}>
        <span
          aria-hidden="true"
          className="block h-1.5 w-full overflow-hidden bg-fill-2"
        >
          <span
            className={cn(
              "block h-full w-full origin-left transition-transform duration-300 ease-out motion-reduce:transition-none",
              over ? "bg-warning" : "bg-ink-3/45",
            )}
            style={{
              transform: `scaleX(${over ? 1 : way.used / Math.max(1, cap)})`,
            }}
          />
        </span>
      </Squircle>
      <p className="text-xs text-ink-3 tabular-nums">
        <MorphLabel fit={false}>
          {`${since}已发 ${formatCount(way.used)} 封${
            over ? `，${way.used >= saved ? full : after}` : ""
          }`}
        </MorphLabel>
      </p>
    </div>
  );
}
