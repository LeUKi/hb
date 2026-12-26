import {
  ADMIN_SETTING_LABELS,
  type BalanceSettings,
  formatCount,
  type PlatformApp,
} from "@hb/contracts";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { refused } from "../../../lib/activities";
import {
  type BalanceSettingsResponse,
  useBalanceAdmin,
  useBalanceSettings,
  useClaimConvertStats,
} from "../../../lib/admin-balance";
import { useSettingsSaved } from "../../../lib/admin-settings";
import { useCreditVerifyStats } from "../../../lib/credit-verify";
import { useIdentity } from "../../../lib/session";
import { fullAmount } from "../../../lib/units";
import { Facts, PageSection, Panel } from "../../page/page";
import { Button } from "../../ui/button";
import { Field, SecretInput, TextInput } from "../../ui/field";
import { fishText } from "../../ui/fish";
import { Reveal } from "../../ui/reveal";
import { StatusChip } from "../../ui/status-chip";
import { clientIdError } from "../merchant-change";
import { DetailPart } from "./admin-frame";
import {
  RecentChanges,
  type SettingField,
  SettingInput,
  SettingInputs,
  SettingSwitch,
  type SettingsForm,
  SettingsFormBody,
  SettingsLoad,
  useSettingsForm,
  useUnsaved,
} from "./admin-settings-form";

type Key = Exclude<keyof BalanceSettings, "version" | "updatedAt">;

const labels = ADMIN_SETTING_LABELS.balance_settings;
const labelOf = (key: Key) => labels[key] ?? key;

const onOff = (key: Key): SettingField<Key> => ({
  key,
  label: labelOf(key),
  kind: "switch",
});
const percent = (key: Key, hint: string): SettingField<Key> => ({
  key,
  label: labelOf(key),
  kind: "whole",
  suffix: "%",
  min: 0,
  max: 50,
  hint,
});

// 🐟额's settings are one row, saved whole against one version
// (docs/balance-design.md §7), and three groups on the page: each saves its
// own fields over what is saved now.
const moneyFields = [
  onOff("topupEnabled"),
  onOff("topupOpenEnabled"),
  onOff("withdrawEnabled"),
  onOff("transferEnabled"),
  percent("topupFeePercent", "转入时 Credit 站收的，0–50"),
  percent("withdrawFeePercent", "转出时 Credit 站收的，0–50"),
  {
    key: "withdrawMaxMinor",
    label: labelOf("withdrawMaxMinor"),
    kind: "fish",
    suffix: "🐟",
    min: 100,
    max: 200_000,
    hint: "要低于平台应用每天能付出的 LDC",
  },
] satisfies SettingField<Key>[];

const hongbaoFields = [
  onOff("hongbaoEnabled"),
  onOff("raiseEnabled"),
  onOff("pageEnabled"),
  onOff("tipEnabled"),
  onOff("tipPasswordFreeEnabled"),
];

const payoutFields = [
  onOff("creditVerifyEnabled"),
  onOff("claimConvertEnabled"),
  percent(
    "claimConvertFeePercent",
    "填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。",
  ),
];

/**
 * One group's form over 🐟额's settings: its own fields, over the others as
 * they are saved now.
 */
function useBalanceForm(
  data: BalanceSettingsResponse,
  fields: readonly SettingField<Key>[],
  reread: () => Promise<BalanceSettingsResponse | null>,
) {
  const { csrfToken } = useIdentity();
  const { saveSettings } = useBalanceAdmin(csrfToken ?? "");
  return useSettingsForm<Key, BalanceSettings>({
    saved: data.settings,
    fields,
    save: ({ version, updatedAt: _, ...next }) =>
      saveSettings({ expectedVersion: version, ...next }),
    reread: async () => (await reread())?.settings ?? null,
  });
}

type Part = {
  data: BalanceSettingsResponse;
  reread: () => Promise<BalanceSettingsResponse | null>;
};

/** 🐟额's settings around one group of them: its heading, its own read. */
function BalancePart({
  id,
  title,
  description,
  switches,
  inputs,
  children,
}: {
  id: string;
  title: string;
  description: string;
  switches?: number;
  inputs?: number;
  children: (part: Part) => ReactNode;
}) {
  const query = useBalanceSettings();
  const reread = async () => {
    const read = await query.refetch();
    return read.isError ? null : (read.data ?? null);
  };
  return (
    <PageSection id={id} title={title} description={description}>
      <SettingsLoad query={query} switches={switches} inputs={inputs}>
        {(data) => children({ data, reread })}
      </SettingsLoad>
    </PageSection>
  );
}

function BalanceChanges({
  data,
  fields,
}: {
  data: BalanceSettingsResponse;
  fields: readonly SettingField<Key>[];
}) {
  return (
    <RecentChanges
      fields={fields}
      changes={data.recentChanges}
      type="balance_settings"
    />
  );
}

/**
 * 🐟额 (docs/balance-design.md §7, §16): 转入, 转出 and 转账, the two rates
 * and the cap on one 转出. Who may 转入 is by invitation, until
 * 转入对所有人开放 is on (docs/topup-open-design.md).
 */
export function BalanceSettingsSection() {
  return (
    <BalancePart
      id="balance-settings"
      title="🐟额"
      description="费率要和平台应用在 Credit 站的等级一致：填低了，差价由本站垫上。"
      switches={4}
      inputs={3}
    >
      {(part) => <MoneyForm {...part} />}
    </BalancePart>
  );
}

function MoneyForm({ data, reread }: Part) {
  const form = useBalanceForm(data, moneyFields, reread);
  return (
    <>
      <SettingsFormBody form={form} save="保存🐟额设置">
        <SettingSwitch
          form={form}
          name="topupEnabled"
          description="关掉后不能新建转入，已建的照常查单到账。"
        />
        <SettingSwitch
          form={form}
          name="topupOpenEnabled"
          under
          description="关着时只有开通🐟额 PLUS 的人能转入。打开后，登录的人都能转入。"
          waiting={waits(form, "topupEnabled")}
        />
        <SettingSwitch
          form={form}
          name="withdrawEnabled"
          description="关掉后不能再申请转出，已申请的照常发放。"
        />
        <SettingSwitch
          form={form}
          name="transferEnabled"
          description="开着时，开通🐟额 PLUS 的人能在网页和开放接口转账，收到转账的人能退回。关掉后不能转账也不能退回，查单和流水照常，已经在发放中的照常发完。"
        />
        <SettingInputs>
          <SettingInput form={form} name="topupFeePercent" />
          <SettingInput form={form} name="withdrawFeePercent" />
          <SettingInput form={form} name="withdrawMaxMinor" />
        </SettingInputs>
      </SettingsFormBody>
      <BalanceChanges data={data} fields={moneyFields} />
    </>
  );
}

/**
 * What a switch says while the one it rests on is off, in this form as
 * typed. One in another group counts as it is saved.
 */
const off = (name: string) => `${name}关着，现在不起作用。`;
const waits = (form: SettingsForm<Key>, on: Key) =>
  form.typed(on) === true ? null : off(labelOf(on));

/**
 * 红包和打赏: 🐟额红包 (docs/balance-design.md §14), 加注
 * (docs/raise-design.md), 附带网页 (docs/attached-page-design.md), and 打赏
 * with 免密打赏 (docs/tip-design.md), which is a 转账 of 🐟: it needs that
 * switch too.
 */
export function HongbaoSettingsSection() {
  return (
    <BalancePart
      id="hongbao-settings"
      title="红包和打赏"
      description="用🐟额发红包、附带网页和打赏卡的开关。"
      switches={5}
    >
      {(part) => <HongbaoForm {...part} />}
    </BalancePart>
  );
}

function HongbaoForm({ data, reread }: Part) {
  const form = useBalanceForm(data, hongbaoFields, reread);
  return (
    <>
      <SettingsFormBody form={form}>
        <SettingSwitch
          form={form}
          name="hongbaoEnabled"
          description="开着时，有可用🐟的人能用🐟额发红包。关掉后不能新建、开放，也不能加注，已经开放的照常能领、照常退回。"
        />
        <SettingSwitch
          form={form}
          name="raiseEnabled"
          under
          description="开着时，红包作者能在🐟额红包上打开“允许加注”，也能给自己的🐟额红包加注。关掉后不能再加注，已经加的不变，红包照常领、照常退回。"
          waiting={waits(form, "hongbaoEnabled")}
        />
        <SettingSwitch
          form={form}
          name="pageEnabled"
          description="开着时，开通🐟额 PLUS 的人发红包时可以附带一个网页，显示在红包页旁边。关掉后，已附带的网页也不显示。"
        />
        <SettingSwitch
          form={form}
          name="tipEnabled"
          description="开着时，大家能建打赏卡、通过打赏卡打赏。关掉后打赏卡都显示“打赏暂停”，这期间不能打赏；已经在等付款的照常查单。"
        />
        <SettingSwitch
          form={form}
          name="tipPasswordFreeEnabled"
          under
          description="开着时，开通🐟额 PLUS 的人能用🐟额打赏，不用输 Credit 站的密码。关掉后只能去 Credit 站付。"
          waiting={
            waits(form, "tipEnabled") ??
            (data.settings.transferEnabled
              ? null
              : off(labelOf("transferEnabled")))
          }
        />
      </SettingsFormBody>
      <BalanceChanges data={data} fields={hongbaoFields} />
    </>
  );
}

/**
 * 收款账户: what to do about someone with no Credit 账户 — 验证 LINUX DO
 * Credit 账户 (docs/ldc-verify-design.md), a small 转出 from the 站长's 🐟额,
 * and 发放失败转入🐟额 (docs/claim-convert-design.md), which pays the
 * 平台应用. How much each did so far is under them.
 */
export function PayoutSettingsSection() {
  return (
    <BalancePart
      id="payout-settings"
      title="收款账户"
      description="领取者没有 LINUX DO Credit 账户时，怎么提前知道、怎么办。"
      switches={2}
      inputs={1}
    >
      {(part) => <PayoutForm {...part} />}
    </BalancePart>
  );
}

function PayoutForm({ data, reread }: Part) {
  const form = useBalanceForm(data, payoutFields, reread);
  return (
    <>
      <SettingsFormBody form={form}>
        <SettingSwitch
          form={form}
          name="creditVerifyEnabled"
          description="开着时，没在本站收到过 LDC 的人能让红包站往自己的 Credit 账户打 0.01 LDC，看账户能不能收款，从你的🐟额里出。"
          waiting={
            data.settings.withdrawEnabled
              ? null
              : off(labelOf("withdrawEnabled"))
          }
        />
        <SettingSwitch
          form={form}
          name="claimConvertEnabled"
          description="开着时，作者用自己的商户发 LDC 红包，可以打开“对方没有 Credit 账户时，改发到对方的🐟额”：这一份改付给平台应用，确认后给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。"
          waiting={
            data.platformApp === null && "还没有平台应用，现在不起作用。"
          }
        />
        <SettingInputs>
          <SettingInput form={form} name="claimConvertFeePercent" />
        </SettingInputs>
      </SettingsFormBody>
      <BalanceChanges data={data} fields={payoutFields} />
      <PayoutFacts />
    </>
  );
}

/** What the two did so far; each reads on its own. */
function PayoutFacts() {
  const verify = useCreditVerifyStats();
  const convert = useClaimConvertStats();
  return (
    <Panel className="flex flex-col gap-5 p-5">
      <section className="grid gap-3">
        <h3 className="text-sm font-medium text-ink-2">到现在的验证</h3>
        <DetailPart query={verify} lines={2} what="验证的数字">
          {(stats) => (
            <Facts
              items={[
                {
                  label: "验证通过",
                  value: `${formatCount(stats.passed)} 人`,
                  note: `今天 ${formatCount(stats.passedToday)} 人`,
                },
                {
                  label: "没找到账户",
                  value: `${formatCount(stats.noAccount)} 次`,
                },
                {
                  label: "一共花了",
                  value: `${fishText(stats.spentMinor)} 🐟`,
                },
                {
                  label: "你的🐟额可用",
                  value: `${fishText(stats.ownerAvailableMinor)} 🐟`,
                },
              ]}
            />
          )}
        </DetailPart>
      </section>
      <section className="grid gap-3">
        <h3 className="text-sm font-medium text-ink-2">到现在转入🐟额的</h3>
        <DetailPart query={convert} lines={2} what="转入的数字">
          {({ paid, direct, sending }) => (
            <Facts
              items={[
                {
                  label: "作者的商户付的",
                  value: `${formatCount(paid.count)} 笔`,
                  note: `${fullAmount(paid.amount)} LDC，记入 ${fullAmount(paid.credit)} 🐟`,
                },
                {
                  label: "你自己发的红包",
                  value: `${formatCount(direct.count)} 笔`,
                  note: `记入 ${fullAmount(direct.credit)} 🐟`,
                },
                { label: "正在转入", value: `${formatCount(sending)} 笔` },
              ]}
            />
          )}
        </DetailPart>
      </section>
    </Panel>
  );
}

/** How the 平台应用's key fared at its last check. */
export const verificationText = {
  unverified: "还没检查",
  checking: "正在检查",
  passed: "凭证通过",
  rejected: "凭证被拒",
  unavailable: "暂时查不了",
} as const;
const verificationTone = {
  unverified: "neutral",
  checking: "neutral",
  passed: "success",
  rejected: "danger",
  unavailable: "warning",
} as const;

/**
 * 平台应用 (docs/balance-design.md §2): its own Credit 集市应用, not an
 * author's merchant. The key is checked as it is saved.
 */
export function PlatformAppSection() {
  return (
    <BalancePart
      id="balance-platform-app"
      title="平台应用"
      description="Credit 站里单独新建的集市应用，专门收转入、发转出。回调地址填 http://localhost/，关闭测试模式。"
      inputs={3}
    >
      {({ data, reread }) => (
        <PlatformAppForm
          app={data.platformApp}
          owner={data.owner}
          reread={reread}
        />
      )}
    </BalancePart>
  );
}

function PlatformAppForm({
  app,
  owner,
  reread,
}: {
  app: PlatformApp | null;
  /** What the 站长 holds in 🐟额: warned of when the Client ID changes. */
  owner: BalanceSettingsResponse["owner"];
  reread: Part["reread"];
}) {
  const identity = useIdentity();
  const settled = useSettingsSaved();
  const actions = useBalanceAdmin(identity.csrfToken ?? "");
  const ids = { label: useId(), clientId: useId(), secret: useId() };
  const [label, setLabel] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A save says so, as the other groups do; a key-only save otherwise just
  // emptied the field (sweep 2026-11-21). The check's state is the chip.
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);
  const requestId = useRef(crypto.randomUUID());
  const saved = { label: app?.label ?? "🐟额", clientId: app?.clientId ?? "" };
  const next = {
    label: (label ?? saved.label).trim(),
    clientId: (clientId ?? saved.clientId).trim(),
  };
  const clientChanged = app !== null && next.clientId !== app.clientId;
  const needsSecret = app === null || clientChanged;
  // 站长补加 rests on this app (balance-design §15): another app takes it on.
  const held = owner ? owner.availableMinor + owner.lockedMinor : 0;
  const changes = [
    ...(next.label === saved.label ? [] : ["名称"]),
    ...(next.clientId === saved.clientId ? [] : ["Client ID"]),
    // A key is never read back, so one typed is always a change.
    ...(secret ? ["密钥"] : []),
  ].map((name) => ({ name, text: name }));
  const changed = changes.length > 0;
  // Said under the field as it is typed (redesign/07 §1); one not filled
  // yet only holds 保存.
  const idError = clientIdError(next.clientId);
  const missingSecret = clientChanged && next.clientId !== "" && !secret;
  const ok =
    next.label.length > 0 &&
    next.clientId.length > 0 &&
    !idError &&
    (!needsSecret || secret.length > 0);
  const status = app?.credentialVerification.status ?? "unverified";
  useUnsaved(changed && busy === null);
  const reset = () => {
    setLabel(null);
    setClientId(null);
    setSecret("");
    setError(null);
  };
  const finish = () => {
    // Typed since 保存 was pressed: those are kept.
    setLabel((current) => (current === label ? null : current));
    setClientId((current) => (current === clientId ? null : current));
    setSecret((current) => (current === secret ? "" : current));
    setError(null);
    requestId.current = crypto.randomUUID();
    setDone(true);
    settled();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    setBusy("save");
    setError(null);
    setDone(false);
    try {
      await actions.savePlatformApp({
        requestId: requestId.current,
        ...(app ? { version: app.version } : {}),
        ...next,
        ...(secret ? { secret } : {}),
      });
      finish();
    } catch (failure) {
      const answered = refused(failure);
      if (answered && failure.status !== 409) {
        requestId.current = crypto.randomUUID();
        setError(failure.issues[0]?.message ?? failure.message);
        return;
      }
      // Changed elsewhere, or the answer was lost: read it now, so the next
      // save carries its version; what was typed stays (sweep 2026-11-21).
      const fresh = await reread();
      if (answered) requestId.current = crypto.randomUUID();
      const now = fresh?.platformApp;
      if (
        !answered &&
        now &&
        now.version !== app?.version &&
        now.label === next.label &&
        now.clientId === next.clientId
      ) {
        // Saved after all (the answer was lost on the way back).
        finish();
        return;
      }
      // Refused for a reason of its own (a 转出 still being sent, a Client
      // ID that is a merchant's): nobody changed it meanwhile.
      if (answered && fresh && now?.version === app?.version) {
        setError(failure.message);
        return;
      }
      setError(
        answered
          ? fresh
            ? "保存没有完成：平台应用刚在别处改过，已读到新的内容。你的输入还在，确认后再保存一次。"
            : "保存没有完成：平台应用刚在别处改过，但没能读到新的内容。稍后刷新页面再保存。"
          : fresh
            ? "保存没有完成：网络或服务出了问题，设置没有改。可以再试一次。"
            : "保存结果未知：网络或服务出了问题。稍后刷新，看看是否已经生效。",
      );
    } finally {
      setBusy(null);
    }
  };
  const check = async () => {
    if (busy) return;
    setBusy("check");
    setError(null);
    try {
      await actions.checkPlatformApp();
      settled();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "检查没有完成。可以再试一次。",
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <SettingsFormBody
      form={{
        changes,
        changed,
        ok,
        busy: busy === "save",
        done,
        error,
        reset,
        submit,
      }}
      save={app ? "保存平台应用" : "新建平台应用"}
      done="已保存"
    >
      {app && (
        <div className="flex min-h-8 flex-wrap items-center gap-2 text-sm">
          <StatusChip tone={verificationTone[status]} dot>
            {verificationText[status]}
          </StatusChip>
          <span className="text-ink-3">凭证第 {app.credentialVersion} 版</span>
          {status !== "passed" && status !== "checking" && (
            <Button
              size="sm"
              variant="quiet"
              aria-disabled={busy !== null || undefined}
              onClick={() => void check()}
            >
              {busy === "check" ? "正在检查…" : "重新检查"}
            </Button>
          )}
        </div>
      )}
      <SettingInputs>
        <Field label="名称" htmlFor={ids.label}>
          <TextInput
            id={ids.label}
            value={label ?? saved.label}
            maxLength={100}
            onChange={(event) => {
              setLabel(event.target.value);
              setDone(false);
            }}
          />
        </Field>
        <Field label="Client ID" htmlFor={ids.clientId} error={idError} live>
          <TextInput
            id={ids.clientId}
            mono
            value={clientId ?? saved.clientId}
            invalid={idError !== null}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setClientId(event.target.value);
              setDone(false);
            }}
          />
        </Field>
      </SettingInputs>
      <Reveal show={clientChanged && held > 0}>
        <p className="text-sm text-warning">
          你的账上还有 {fishText(held)} 🐟。换成别的 Credit
          应用后，这些🐟以后从新应用转出；不想这样，先在🐟额页扣回。
        </p>
      </Reveal>
      <Field
        label="密钥"
        htmlFor={ids.secret}
        hint={
          needsSecret
            ? "保存后自动检查；密钥不会显示出来。"
            : "留空就保留现在的密钥。"
        }
        error={
          missingSecret ? "改了 Client ID，请同时填写这个应用的密钥" : null
        }
        live
      >
        {/* A Credit 应用's key, pasted in: masked, never offered a generated
            password (sweep 2026-11-21, T4). */}
        <SecretInput
          id={ids.secret}
          value={secret}
          invalid={missingSecret}
          onChange={(event) => {
            setSecret(event.target.value);
            setDone(false);
          }}
        />
      </Field>
    </SettingsFormBody>
  );
}
