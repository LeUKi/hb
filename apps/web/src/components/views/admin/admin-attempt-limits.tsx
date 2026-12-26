import type { AttemptRateLimitsResponse } from "@hb/contracts";
import { ADMIN_SETTING_LABELS } from "@hb/contracts";
import { useRateLimits, useSaveRateLimits } from "../../../lib/admin";
import { useIdentity } from "../../../lib/session";
import { PageSection } from "../../page/page";
import {
  RecentChanges,
  type SettingField,
  SettingInput,
  SettingInputs,
  SettingsFormBody,
  SettingsLoad,
  useSettingsForm,
} from "./admin-settings-form";

const labels = ADMIN_SETTING_LABELS.attempt_rate_limits;

const interval = (
  key: "homeIntervalSeconds" | "activityIntervalSeconds",
  hint: string,
) =>
  ({
    key,
    label: labels[key] ?? key,
    kind: "whole",
    suffix: "秒",
    min: 1,
    max: 3600,
    hint,
  }) as const;

const fields: SettingField<
  "homeIntervalSeconds" | "activityIntervalSeconds"
>[] = [
  interval("homeIntervalSeconds", "默认 5 秒"),
  interval("activityIntervalSeconds", "默认 2 秒"),
];

/**
 * 口令尝试间隔: how long a person waits between two 口令 attempts, on the
 * start page and on a 红包 page. Saves are checked against the version
 * read.
 */
export function AttemptLimitsSection() {
  const query = useRateLimits();
  return (
    <PageSection
      title="口令尝试间隔"
      id="admin-attempt-limits"
      description="同一个人两次提交口令之间至少隔多久。首页查口令和红包页领取分开计算；无需口令的红包按红包页的间隔。"
    >
      <SettingsLoad query={query} inputs={2}>
        {(data) => (
          <AttemptLimitsForm
            data={data}
            reread={async () => {
              const read = await query.refetch();
              return read.isError ? null : (read.data?.config ?? null);
            }}
          />
        )}
      </SettingsLoad>
    </PageSection>
  );
}

function AttemptLimitsForm({
  data,
  reread,
}: {
  data: AttemptRateLimitsResponse;
  reread: () => Promise<AttemptRateLimitsResponse["config"] | null>;
}) {
  const { csrfToken } = useIdentity();
  const save = useSaveRateLimits(csrfToken ?? "");
  const form = useSettingsForm({
    saved: data.config,
    fields,
    save: ({ version, homeIntervalSeconds, activityIntervalSeconds }) =>
      save({
        expectedVersion: version,
        homeIntervalSeconds,
        activityIntervalSeconds,
      }),
    reread,
  });
  return (
    <>
      <SettingsFormBody form={form}>
        <SettingInputs>
          <SettingInput form={form} name="homeIntervalSeconds" />
          <SettingInput form={form} name="activityIntervalSeconds" />
        </SettingInputs>
      </SettingsFormBody>
      <RecentChanges
        fields={fields}
        changes={data.recentChanges.map((change) => ({
          id: change.id,
          createdAt: change.createdAt,
          previous: {
            homeIntervalSeconds: change.previousHomeIntervalSeconds,
            activityIntervalSeconds: change.previousActivityIntervalSeconds,
          },
          next: {
            homeIntervalSeconds: change.homeIntervalSeconds,
            activityIntervalSeconds: change.activityIntervalSeconds,
          },
        }))}
        type="attempt_rate_limits"
      />
    </>
  );
}
