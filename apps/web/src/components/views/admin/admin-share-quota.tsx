import type { ShareQuotaSettingsInput } from "@hb/contracts";
import { ADMIN_SETTING_LABELS } from "@hb/contracts";
import {
  type ShareQuotaSettingsResponse,
  useSaveShareQuotaSettings,
  useShareQuotaSettings,
} from "../../../lib/admin";
import { useIdentity } from "../../../lib/session";
import { PageSection } from "../../page/page";
import {
  RecentChanges,
  type SettingField,
  SettingInput,
  SettingInputs,
  SettingSwitch,
  SettingsFormBody,
  SettingsLoad,
  useSettingsForm,
} from "./admin-settings-form";

const labels = ADMIN_SETTING_LABELS.share_quota_settings;

const MOST = 1_000_000;

const shares = (
  key: "weeklyShares" | "weeklySharesPlus" | "smallShares" | "largeShares",
) =>
  ({
    key,
    label: labels[key] ?? key,
    kind: "whole",
    suffix: "份",
    min: 1,
    max: MOST,
  }) as const;
const price = (key: "smallMinor" | "largeMinor") =>
  ({
    key,
    label: labels[key] ?? key,
    kind: "fish",
    suffix: "🐟",
    min: 1,
    max: 100_000_000,
  }) as const;

const fields: SettingField<keyof ShareQuotaSettingsInput>[] = [
  { key: "enabled", label: labels.enabled ?? "", kind: "switch" },
  shares("weeklyShares"),
  shares("weeklySharesPlus"),
  shares("smallShares"),
  price("smallMinor"),
  shares("largeShares"),
  price("largeMinor"),
  {
    key: "packDays",
    label: labels.packDays ?? "",
    kind: "whole",
    suffix: "天",
    min: 1,
    max: 365,
    hint: "从买的时候算；改了以后，已经买的不变",
  },
];

/**
 * 发放份数 (docs/send-quota-design.md §3, §4, §6): the switch, 份 a week
 * and 额度包. Saved against the version read; in effect at once.
 */
export function ShareQuotaSection() {
  const query = useShareQuotaSettings();
  return (
    <PageSection
      title="发放份数"
      id="admin-share-quota"
      description="一个人一周能开放多少份红包，和能买的额度包。"
    >
      <SettingsLoad query={query} switches={1} inputs={7}>
        {(data) => (
          <ShareQuotaForm
            data={data}
            reread={async () => {
              const read = await query.refetch();
              return read.isError ? null : (read.data?.settings ?? null);
            }}
          />
        )}
      </SettingsLoad>
    </PageSection>
  );
}

function ShareQuotaForm({
  data,
  reread,
}: {
  data: ShareQuotaSettingsResponse;
  reread: () => Promise<ShareQuotaSettingsResponse["settings"] | null>;
}) {
  const { csrfToken } = useIdentity();
  const save = useSaveShareQuotaSettings(csrfToken ?? "");
  const form = useSettingsForm({
    saved: data.settings,
    fields,
    save: ({ version, updatedAt: _, ...next }) =>
      save.mutateAsync({ expectedVersion: version, ...next }),
    reread,
    check: (next): Partial<Record<keyof ShareQuotaSettingsInput, string>> =>
      next.largeShares > next.smallShares
        ? {}
        : { largeShares: "要比小额度包多" },
  });
  return (
    <>
      <SettingsFormBody form={form}>
        <SettingSwitch
          form={form}
          name="enabled"
          description="打开后，每个人每周能开放的份数有上限，每周一 0:00（北京时间）重置。代码判定红包和站长不受限；已经开放或已经定时的不受影响。"
        />
        <SettingInputs>
          {fields.map(
            (field) =>
              field.kind !== "switch" && (
                <SettingInput key={field.key} form={form} name={field.key} />
              ),
          )}
        </SettingInputs>
      </SettingsFormBody>
      <RecentChanges
        fields={fields}
        changes={data.recentChanges}
        type="share_quota_settings"
      />
    </>
  );
}
