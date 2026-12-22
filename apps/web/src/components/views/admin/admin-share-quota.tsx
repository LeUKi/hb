import type {
  ShareQuotaSettings,
  ShareQuotaSettingsInput,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { refused } from "../../../lib/activities";
import {
  type ShareQuotaSettingsResponse,
  useSaveShareQuotaSettings,
  useShareQuotaSettings,
} from "../../../lib/admin";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { minorOf } from "../../../lib/units";
import { PageSection, Panel } from "../../page/page";
import { LeaveGuard } from "../../shell/leave-guard";
import { Button } from "../../ui/button";
import { MoreLink } from "../../ui/button-link";
import { Field, Switch, TextInput } from "../../ui/field";
import { fishText } from "../../ui/fish";
import { Reveal, RevealInline } from "../../ui/reveal";

type Key = Exclude<keyof ShareQuotaSettingsInput, "enabled">;

const MOST = 1_000_000;

/** The numbers, each with its bounds and words; a price is typed in 🐟. */
const FIELDS: {
  key: Key;
  label: string;
  suffix: string;
  max: number;
  price?: true;
  hint?: string;
}[] = [
  { key: "weeklyShares", label: "每周能发", suffix: "份", max: MOST },
  {
    key: "weeklySharesPlus",
    label: "开通 PLUS 的人每周能发",
    suffix: "份",
    max: MOST,
  },
  { key: "smallShares", label: "小额度包", suffix: "份", max: MOST },
  {
    key: "smallMinor",
    label: "小额度包价格",
    suffix: "🐟",
    max: 100_000_000,
    price: true,
  },
  { key: "largeShares", label: "大额度包", suffix: "份", max: MOST },
  {
    key: "largeMinor",
    label: "大额度包价格",
    suffix: "🐟",
    max: 100_000_000,
    price: true,
  },
  {
    key: "packDays",
    label: "额度包有效期",
    suffix: "天",
    max: 365,
    hint: "从买的时候算；改了以后，已经买的不变",
  },
];

type Values = Partial<Record<Key, string>>;

function read({ price, max }: (typeof FIELDS)[number], text: string) {
  const value = price
    ? minorOf(text.trim())
    : /^\d+$/.test(text.trim())
      ? Number(text)
      : null;
  return value !== null && value >= 1 && value <= max ? value : null;
}

function versionLine({ settings, recentChanges }: ShareQuotaSettingsResponse) {
  const change = recentChanges.find(
    (item) => item.nextVersion === settings.version,
  );
  return change
    ? `第 ${settings.version} 版 · ${clockLabel(change.createdAt)} 由 ${change.actorDisplayName} 修改`
    : `第 ${settings.version} 版`;
}

/**
 * 发放份数 (docs/send-quota-design.md §3, §4, §6): the switch, 份 a week
 * and 额度包. Saved against the version read; in effect at once.
 */
export function ShareQuotaSection() {
  const query = useShareQuotaSettings();
  return (
    <Reveal show={Boolean(query.data)}>
      {query.data && <SettingsForm data={query.data} />}
    </Reveal>
  );
}

function SettingsForm({ data }: { data: ShareQuotaSettingsResponse }) {
  const navigate = useNavigate();
  const { csrfToken } = useIdentity();
  const save = useSaveShareQuotaSettings(csrfToken ?? "");
  const saved: ShareQuotaSettings = data.settings;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<Values>({});
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const idPrefix = useId();
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);

  const text = (field: (typeof FIELDS)[number]) =>
    draft[field.key] ??
    (field.price ? fishText(saved[field.key]) : String(saved[field.key]));
  const numbers = FIELDS.map((field) => [field.key, read(field, text(field))]);
  const valid = numbers.every(([, value]) => value !== null);
  const next = {
    enabled: enabled ?? saved.enabled,
    ...Object.fromEntries(numbers),
  } as ShareQuotaSettingsInput;
  const larger = !valid || next.largeShares > next.smallShares;
  const ok = valid && larger;
  const changed =
    !valid ||
    (Object.keys(next) as (keyof ShareQuotaSettingsInput)[]).some(
      (key) => next[key] !== saved[key],
    );
  const errorOf = (field: (typeof FIELDS)[number]) =>
    read(field, text(field)) === null
      ? field.price
        ? "请填写大于 0 的金额，最多两位小数"
        : `请填写 1–${field.max} 的整数`
      : field.key === "largeShares" && !larger
        ? "要比小额度包多"
        : null;
  const reset = () => {
    setEnabled(null);
    setDraft({});
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || save.isPending) return;
    setError(null);
    setDone(false);
    try {
      await save.mutateAsync({ expectedVersion: saved.version, ...next });
      reset();
      setDone(true);
    } catch (failure) {
      setError(
        refused(failure) && failure.status === 409
          ? "设置刚被改过，已经读到最新的，你的输入还在，确认后再保存一次。"
          : refused(failure)
            ? (failure.issues[0]?.message ?? failure.message)
            : "保存结果未知：网络或服务出了问题。稍后刷新看看是否已经生效。",
      );
    }
  };

  return (
    <PageSection title="发放份数" id="admin-share-quota">
      <Panel>
        <LeaveGuard
          when={changed && !save.isPending}
          message="发放份数的设置改过还没保存，离开后会丢失。"
        />
        <form className="flex flex-col gap-4 p-5" onSubmit={submit} noValidate>
          <Switch
            label="限制发放份数"
            description="打开后，每个人每周能开放的份数有上限，每周一 0:00（北京时间）重置。代码判定红包和站长不受限；已经开放或已经定时的不受影响。"
            checked={next.enabled}
            onChange={setEnabled}
          />
          <div className="grid gap-4 @wide/window:grid-cols-2">
            {FIELDS.map((field) => {
              const id = `${idPrefix}-${field.key}`;
              const problem = errorOf(field);
              return (
                <Field
                  key={field.key}
                  label={field.label}
                  htmlFor={id}
                  hint={field.hint}
                  error={problem}
                  live
                >
                  <TextInput
                    id={id}
                    inputMode={field.price ? "decimal" : "numeric"}
                    suffix={field.suffix}
                    value={text(field)}
                    invalid={problem !== null}
                    onChange={(event) => {
                      const typed = event.target.value;
                      setDraft((current) => ({
                        ...current,
                        [field.key]: typed,
                      }));
                    }}
                  />
                </Field>
              );
            })}
          </div>
          <Reveal show={Boolean(error)}>
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          </Reveal>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              ref={saveRef}
              type="submit"
              variant="primary"
              aria-disabled={!changed || !ok || save.isPending || undefined}
              data-disabled={!changed || !ok || undefined}
            >
              {save.isPending ? "正在保存…" : "保存设置"}
            </Button>
            <RevealInline show={changed && !save.isPending}>
              <Button
                variant="quiet"
                onClick={() => {
                  reset();
                  setError(null);
                  saveRef.current?.focus();
                }}
              >
                撤销修改
              </Button>
            </RevealInline>
            <span role="status" className="text-sm text-success">
              <RevealInline show={done}>
                <span className="inline-flex items-center gap-1">
                  <Check className="size-4" aria-hidden="true" />
                  已保存，立即生效
                </span>
              </RevealInline>
            </span>
          </div>
        </form>
      </Panel>
      <p className="flex flex-wrap items-center gap-x-2 px-1 text-xs text-ink-3">
        {versionLine(data)}
        <MoreLink
          className="-my-1"
          href="/admin/audit"
          onGo={() => void navigate({ to: "/admin/audit" })}
        >
          操作记录
        </MoreLink>
      </p>
    </PageSection>
  );
}
