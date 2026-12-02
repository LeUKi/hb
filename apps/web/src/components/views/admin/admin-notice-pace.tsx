import {
  NOTICE_CLOUDFLARE_CAP_MAX,
  NOTICE_LINUX_DO_CAP_MAX,
  type NoticePace,
} from "@hb/contracts";
import { Check } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { refused } from "../../../lib/activities";
import { useNoticePace, useSaveNoticePace } from "../../../lib/notices";
import { PageSection, Panel } from "../../page/page";
import { LeaveGuard } from "../../shell/leave-guard";
import { Button } from "../../ui/button";
import { Field, TextInput } from "../../ui/field";
import { Reveal, RevealInline } from "../../ui/reveal";

const whole = (value: string, max: number) =>
  /^\d+$/.test(value.trim()) && Number(value) <= max;

/** The form's four numbers, each with its bounds and words. */
const FIELDS = [
  {
    key: "anyGapSeconds",
    label: "任意两封之间",
    suffix: "秒",
    max: 600,
    hint: "默认 20 秒",
  },
  {
    key: "samePersonGapSeconds",
    label: "同一个人的两封之间",
    suffix: "秒",
    max: 3600,
    hint: "默认 20 秒",
  },
  {
    key: "linuxDoDailyCap",
    label: "社区邮箱 24 小时内最多发",
    suffix: "封",
    max: NOTICE_LINUX_DO_CAP_MAX,
    hint: "默认 50 封，社区邮箱最多允许 50 封",
  },
  {
    key: "cloudflareMonthlyCap",
    label: "Cloudflare 每月最多发",
    suffix: "封",
    max: NOTICE_CLOUDFLARE_CAP_MAX,
    hint: "默认 3000 封，按北京时间的自然月算，3000 封以内不另收费",
  },
] as const;

type Key = (typeof FIELDS)[number]["key"];

/**
 * 私信通知的间隔和额度 (docs/notification-design.md §2.3, §2.5): the 社区
 * drops mail that comes too close together, so any two wait a little and
 * two to one person longer; the 社区's mailbox sends so many in 24 hours,
 * then Cloudflare so many a month, then none. Saved against the version
 * read; in effect at once.
 */
export function NoticePaceSection() {
  const query = useNoticePace();
  const pace = query.data?.pace;
  return (
    <Reveal show={Boolean(pace)}>{pace && <PaceForm saved={pace} />}</Reveal>
  );
}

function PaceForm({ saved }: { saved: NoticePace }) {
  const save = useSaveNoticePace();
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
  const value = (key: Key) => draft[key] ?? String(saved[key]);
  const ok = FIELDS.every((field) => whole(value(field.key), field.max));
  const changed = FIELDS.some((field) => draft[field.key] !== undefined)
    ? !ok ||
      FIELDS.some((field) => Number(value(field.key)) !== saved[field.key])
    : false;
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const idPrefix = useId();
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || save.isPending) return;
    setError(null);
    setDone(false);
    try {
      await save.mutateAsync({
        expectedVersion: saved.version,
        anyGapSeconds: Number(value("anyGapSeconds")),
        samePersonGapSeconds: Number(value("samePersonGapSeconds")),
        linuxDoDailyCap: Number(value("linuxDoDailyCap")),
        cloudflareMonthlyCap: Number(value("cloudflareMonthlyCap")),
      });
      setDraft({});
      setDone(true);
    } catch (failure) {
      setError(
        refused(failure) && failure.status === 409
          ? "设置刚被改过，已经读到最新的，你的输入还在，确认后再保存一次。"
          : refused(failure)
            ? failure.message
            : "保存结果未知：网络或服务出了问题。稍后刷新看看是否已经生效。",
      );
    }
  };

  return (
    <PageSection
      title="私信通知的间隔和额度"
      description="社区收到挨得太近的信只会转成第一封私信，其余的会丢：发给不同的人隔得短一些，发给同一个人隔得长一些。先用社区邮箱发，24 小时内发满了就改用 Cloudflare 发；Cloudflare 这个月也发满了就不再发，记为发送失败。"
    >
      <Panel>
        <LeaveGuard
          when={changed && !save.isPending}
          message="私信通知的间隔和额度改过还没保存，离开后会丢失。"
        />
        <form className="flex flex-col gap-4 p-5" onSubmit={submit} noValidate>
          <div className="grid gap-4 @wide/window:grid-cols-2">
            {FIELDS.map((field) => {
              const id = `${idPrefix}-${field.key}`;
              const valid = whole(value(field.key), field.max);
              return (
                <Field
                  key={field.key}
                  label={field.label}
                  htmlFor={id}
                  hint={field.hint}
                  error={valid ? null : `请填写 0–${field.max} 的整数`}
                  live
                >
                  <TextInput
                    id={id}
                    inputMode="numeric"
                    suffix={field.suffix}
                    value={value(field.key)}
                    invalid={!valid}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }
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
                  setDraft({});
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
    </PageSection>
  );
}
