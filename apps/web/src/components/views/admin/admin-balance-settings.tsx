import type {
  BalanceSettings,
  ClaimConvertStats,
  PlatformApp,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { refused } from "../../../lib/activities";
import { adminKey, useAdminIdentity } from "../../../lib/admin";
import {
  type BalanceSettingsResponse,
  useBalanceAdmin,
  useClaimConvertStats,
} from "../../../lib/admin-balance";
import { useCreditVerifyStats } from "../../../lib/credit-verify";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { PageSection, Panel } from "../../page/page";
import { LeaveGuard } from "../../shell/leave-guard";
import { Button } from "../../ui/button";
import { MoreLink } from "../../ui/button-link";
import { Field, SecretInput, Switch, TextInput } from "../../ui/field";
import { fishText } from "../../ui/fish";
import { Reveal, RevealInline } from "../../ui/reveal";
import { StatusChip } from "../../ui/status-chip";

/**
 * Reads 🐟额's settings again, past any cache, after a 409: the page's own
 * read only comes back when the tab is shown again, so a save made on
 * another device left the form on the old version and every save after it
 * refused (sweep 2026-11-21). The fresh answer, or null when it could not be
 * read. The key is useBalanceSettings' (lib/admin-balance.ts); the answer
 * becomes the page's data for both sections. Also has 操作记录 read again.
 */
function useRereadBalanceSettings() {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return {
    reread: async () => {
      const queryKey = adminKey(identity, "balance", "settings");
      const started = Date.now();
      await queryClient.refetchQueries({ queryKey, exact: true });
      const state =
        queryClient.getQueryState<BalanceSettingsResponse>(queryKey);
      return state?.status === "success" && state.dataUpdatedAt >= started
        ? (state.data ?? null)
        : null;
    },
    rereadAudit: () =>
      void queryClient.invalidateQueries({
        queryKey: adminKey(identity, "audit"),
      }),
  };
}

const percentValid = (value: string) =>
  /^\d{1,2}$/.test(value.trim()) && Number(value) <= 50;

/** 单笔转出上限 as typed: cents, or null while it is not 1.00–2000.00. */
function capMinor(value: string) {
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(value.trim())) return null;
  const minor = Math.round(Number(value.trim()) * 100);
  return minor >= 100 && minor <= 200_000 ? minor : null;
}

/** 发放失败转入🐟额 so far, under its switch; a half with nothing is left out. */
function convertedSoFar({ paid, direct, sending }: ClaimConvertStats) {
  const moving = sending > 0 ? `${sending} 笔正在转入` : "";
  const merchants =
    paid.count > 0
      ? `作者的商户已付到平台账户 ${paid.count} 笔，共 ${paid.amount} LDC，记入 ${paid.credit} 🐟${moving && `；${moving}`}。`
      : moving && `${moving}。`;
  const own =
    direct.count > 0
      ? `你自己发的红包直接记入 ${direct.count} 笔，共 ${direct.credit} 🐟。`
      : "";
  return merchants + own;
}

type Draft = {
  topupEnabled?: boolean;
  topupOpenEnabled?: boolean;
  topupFee?: string;
  withdrawEnabled?: boolean;
  withdrawFee?: string;
  withdrawMax?: string;
  hongbaoEnabled?: boolean;
  raiseEnabled?: boolean;
  transferEnabled?: boolean;
  pageEnabled?: boolean;
  tipEnabled?: boolean;
  tipPasswordFreeEnabled?: boolean;
  creditVerifyEnabled?: boolean;
  claimConvertEnabled?: boolean;
  claimConvertFee?: string;
};

/**
 * 🐟额's settings (docs/balance-design.md §7, §14, §16): the switches for
 * 转入, 转出, 🐟额红包, 加注 (docs/raise-design.md), 转账, 附带网页
 * (docs/attached-page-design.md) and 打赏 with 免密打赏 (docs/tip-design.md), 验证 LINUX DO Credit 账户
 * (docs/ldc-verify-design.md) and 发放失败转入🐟额
 * (docs/claim-convert-design.md) with their numbers,
 * the three rates and the cap on one 转出. Who may 转入 is by invitation,
 * until 转入对所有人开放 is on (docs/topup-open-design.md).
 * Saved against the version read, like the attempt intervals. 代码判定红包's
 * are in 判定器 (07 §10).
 */
export function BalanceSettingsSection({
  data,
}: {
  data: BalanceSettingsResponse;
}) {
  const identity = useIdentity();
  const navigate = useNavigate();
  const actions = useBalanceAdmin(identity.csrfToken ?? "");
  const { reread, rereadAudit } = useRereadBalanceSettings();
  const [base, setBase] = useState<BalanceSettings | null>(null);
  const shown = base ?? data.settings;
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const ids = {
    topupFee: useId(),
    withdrawFee: useId(),
    withdrawMax: useId(),
    claimConvertFee: useId(),
  };
  const values = {
    topupEnabled: draft.topupEnabled ?? shown.topupEnabled,
    topupOpenEnabled: draft.topupOpenEnabled ?? shown.topupOpenEnabled,
    topupFee: draft.topupFee ?? String(shown.topupFeePercent),
    withdrawEnabled: draft.withdrawEnabled ?? shown.withdrawEnabled,
    withdrawFee: draft.withdrawFee ?? String(shown.withdrawFeePercent),
    withdrawMax: draft.withdrawMax ?? (shown.withdrawMaxMinor / 100).toFixed(2),
    hongbaoEnabled: draft.hongbaoEnabled ?? shown.hongbaoEnabled,
    raiseEnabled: draft.raiseEnabled ?? shown.raiseEnabled,
    transferEnabled: draft.transferEnabled ?? shown.transferEnabled,
    pageEnabled: draft.pageEnabled ?? shown.pageEnabled,
    tipEnabled: draft.tipEnabled ?? shown.tipEnabled,
    tipPasswordFreeEnabled:
      draft.tipPasswordFreeEnabled ?? shown.tipPasswordFreeEnabled,
    creditVerifyEnabled: draft.creditVerifyEnabled ?? shown.creditVerifyEnabled,
    claimConvertEnabled: draft.claimConvertEnabled ?? shown.claimConvertEnabled,
    claimConvertFee:
      draft.claimConvertFee ?? String(shown.claimConvertFeePercent),
  };
  const verifyStats = useCreditVerifyStats().data;
  const convertStats = useClaimConvertStats().data;
  const cap = capMinor(values.withdrawMax);
  const ok =
    percentValid(values.topupFee) &&
    percentValid(values.withdrawFee) &&
    percentValid(values.claimConvertFee) &&
    cap !== null;
  const changed = Object.keys(draft).length > 0;
  const edit = (patch: Draft) => {
    setBase((current) => current ?? data.settings);
    setDraft((current) => ({ ...current, ...patch }));
    setDone(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    setBusy(true);
    setError(null);
    const expected = shown.version;
    const next = {
      topupEnabled: values.topupEnabled,
      withdrawEnabled: values.withdrawEnabled,
      topupFeePercent: Number(values.topupFee),
      withdrawFeePercent: Number(values.withdrawFee),
      withdrawMaxMinor: cap ?? shown.withdrawMaxMinor,
      hongbaoEnabled: values.hongbaoEnabled,
      raiseEnabled: values.raiseEnabled,
      transferEnabled: values.transferEnabled,
      pageEnabled: values.pageEnabled,
      tipEnabled: values.tipEnabled,
      tipPasswordFreeEnabled: values.tipPasswordFreeEnabled,
      creditVerifyEnabled: values.creditVerifyEnabled,
      topupOpenEnabled: values.topupOpenEnabled,
      claimConvertEnabled: values.claimConvertEnabled,
      claimConvertFeePercent: Number(values.claimConvertFee),
    };
    try {
      await actions.saveSettings({ expectedVersion: expected, ...next });
      setBase(null);
      setDraft({});
      setDone(true);
      rereadAudit();
    } catch (failure) {
      if (refused(failure) && failure.status === 409) {
        // Someone saved first: their version, read now, under what was
        // typed. Still busy until it is read, so the next save carries it.
        const fresh = await reread();
        if (!fresh) {
          setError(
            "保存没有完成：🐟额设置刚在别处改过，但没能读到新版本。稍后刷新页面再保存。",
          );
          return;
        }
        const saved = fresh.settings;
        if (
          (Object.keys(next) as (keyof typeof next)[]).every(
            (field) => saved[field] === next[field],
          )
        ) {
          // What is saved now is what was typed (a save whose answer was
          // lost, retried): nothing left to do.
          setBase(null);
          setDraft({});
          setDone(true);
          rereadAudit();
          return;
        }
        // Pinned to the version read, as the attempt intervals are.
        setBase(saved);
        setError(
          `保存没有完成：🐟额设置刚在别处改成第 ${saved.version} 版。你的输入还在，确认后再保存一次。`,
        );
      } else
        setError(failure instanceof Error ? failure.message : "保存没有完成。");
    } finally {
      setBusy(false);
    }
  };
  const change = data.recentChanges.find(
    (item) => item.nextVersion === shown.version,
  );
  return (
    <PageSection
      id="balance-settings"
      title="🐟额"
      description="转入、转出、🐟额红包和转账的开关，以及费率。费率要和平台账户在 Credit 站的等级一致：填低了，差价由本站垫上。"
    >
      <Panel>
        <LeaveGuard
          when={changed && !busy}
          message="🐟额设置改过的内容还没保存，离开后会丢失。"
        />
        <form className="flex flex-col gap-4 p-5" onSubmit={submit} noValidate>
          <Switch
            label="转入"
            description="关掉后不能新建转入，已建的照常查单到账。"
            checked={values.topupEnabled}
            onChange={(topupEnabled) => edit({ topupEnabled })}
          />
          <Switch
            label="转入对所有人开放"
            description="关着时只有开通🐟额 PLUS 的人能转入。打开后，登录的人都能转入。"
            checked={values.topupOpenEnabled}
            onChange={(topupOpenEnabled) => edit({ topupOpenEnabled })}
          />
          <Switch
            label="转出"
            description="关掉后不能新申请转出，已申请的照常发放。"
            checked={values.withdrawEnabled}
            onChange={(withdrawEnabled) => edit({ withdrawEnabled })}
          />
          <Switch
            label="🐟额红包"
            description="开着时，🐟额里有可用的人能用🐟额发红包。关掉后不能新建、开放，也不能加注，已经开放的照常能领、照常退回。"
            checked={values.hongbaoEnabled}
            onChange={(hongbaoEnabled) => edit({ hongbaoEnabled })}
          />
          <Switch
            label="加注"
            description="开着时，红包作者能在🐟额红包上打开“允许加注”，也能给自己的🐟额红包加注。关掉后不能再加注，已经加的不变，红包照常领、照常退回。"
            checked={values.raiseEnabled}
            onChange={(raiseEnabled) => edit({ raiseEnabled })}
          />
          <Switch
            label="转账"
            description="开着时，开通🐟额 PLUS 的人能在网页和开放接口转账。关掉后都不能转，查单和流水照常，已经在发放中的照常发完。"
            checked={values.transferEnabled}
            onChange={(transferEnabled) => edit({ transferEnabled })}
          />
          <Switch
            label="附带网页"
            description="PLUS 发红包时可以附带一个网页，显示在红包页旁边。关闭后，已附带的网页也不显示。"
            checked={values.pageEnabled}
            onChange={(pageEnabled) => edit({ pageEnabled })}
          />
          <Switch
            label="打赏"
            description="开着时，大家能建打赏卡、通过打赏卡打赏。关掉后打赏卡都显示“打赏暂停”，这期间不能打赏；已经在等付款的照常查单。"
            checked={values.tipEnabled}
            onChange={(tipEnabled) => edit({ tipEnabled })}
          />
          <Switch
            label="免密打赏"
            description="开着时，打赏的人能从自己的 LDC 商户直接打赏，开通🐟额 PLUS 的人还能用🐟额打赏，都不用输 Credit 站的密码。关掉后只能去 Credit 站付。"
            checked={values.tipPasswordFreeEnabled}
            onChange={(tipPasswordFreeEnabled) =>
              edit({ tipPasswordFreeEnabled })
            }
          />
          <Switch
            label="验证 LINUX DO Credit 账户"
            description={
              <>
                开着时，没在本站收到过 LDC 的人能让红包站往自己的 Credit 账户打
                0.01
                LDC，看账户能不能收款，从站长的🐟额里出；转出关着时也不能验证。
                {verifyStats && (
                  <>
                    {" "}
                    已验证通过 {verifyStats.passed} 人（今天{" "}
                    {verifyStats.passedToday} 人），没找到账户{" "}
                    {verifyStats.noAccount} 次，共花{" "}
                    {fishText(verifyStats.spentMinor)} 🐟；站长的🐟额可用{" "}
                    {fishText(verifyStats.ownerAvailableMinor)} 🐟。
                  </>
                )}
              </>
            }
            checked={values.creditVerifyEnabled}
            onChange={(creditVerifyEnabled) => edit({ creditVerifyEnabled })}
          />
          <Switch
            label="发放失败转入🐟额"
            description={
              <>
                开着时，商户直发的 LDC 红包可以由作者开启“对方没有 Credit
                账户时，改发到对方的🐟额”：Credit
                站找不到领取者的账户时，作者的商户把这一份发给平台应用所在的
                Credit 账户，Credit
                站确认后系统给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。
                {data.platformApp === null &&
                  "还没有平台应用，开着也不会转入。"}
                {convertStats && convertedSoFar(convertStats)}
              </>
            }
            checked={values.claimConvertEnabled}
            onChange={(claimConvertEnabled) => edit({ claimConvertEnabled })}
          />
          <div className="grid gap-4 @wide/window:grid-cols-3">
            <Field
              label="流转费率"
              htmlFor={ids.topupFee}
              hint="转入时 Credit 站收的，0–50"
              error={percentValid(values.topupFee) ? null : "请填 0–50 的整数"}
            >
              <TextInput
                id={ids.topupFee}
                inputMode="numeric"
                suffix="%"
                value={values.topupFee}
                onChange={(event) => edit({ topupFee: event.target.value })}
              />
            </Field>
            <Field
              label="分发费率"
              htmlFor={ids.withdrawFee}
              hint="转出时 Credit 站收的，0–50"
              error={
                percentValid(values.withdrawFee) ? null : "请填 0–50 的整数"
              }
            >
              <TextInput
                id={ids.withdrawFee}
                inputMode="numeric"
                suffix="%"
                value={values.withdrawFee}
                onChange={(event) => edit({ withdrawFee: event.target.value })}
              />
            </Field>
            <Field
              label="单笔转出上限"
              htmlFor={ids.withdrawMax}
              hint="要低于平台账户每天能付出的 LDC"
              error={cap === null ? "请填 1.00–2000.00" : null}
            >
              <TextInput
                id={ids.withdrawMax}
                inputMode="decimal"
                suffix="🐟"
                value={values.withdrawMax}
                onChange={(event) => edit({ withdrawMax: event.target.value })}
              />
            </Field>
            <Field
              label="奖励转入的费率"
              htmlFor={ids.claimConvertFee}
              hint="填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。"
              error={
                percentValid(values.claimConvertFee) ? null : "请填 0–50 的整数"
              }
            >
              <TextInput
                id={ids.claimConvertFee}
                inputMode="numeric"
                suffix="%"
                value={values.claimConvertFee}
                onChange={(event) =>
                  edit({ claimConvertFee: event.target.value })
                }
              />
            </Field>
          </div>
          <Reveal show={Boolean(error)}>
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          </Reveal>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              aria-disabled={!changed || !ok || busy || undefined}
              data-disabled={!changed || !ok || undefined}
            >
              {busy ? "正在保存…" : "保存🐟额设置"}
            </Button>
            <RevealInline show={changed && !busy}>
              <Button
                variant="quiet"
                onClick={() => {
                  setBase(null);
                  setDraft({});
                  setError(null);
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
        第 {shown.version} 版
        {change
          ? ` · ${clockLabel(change.createdAt)} 由 ${change.actorDisplayName} 修改`
          : ""}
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

const verificationText: Record<string, string> = {
  unverified: "还没检查",
  checking: "正在检查",
  passed: "凭证通过",
  rejected: "凭证被拒",
  unavailable: "暂时查不了",
};
const verificationTone = {
  unverified: "neutral",
  checking: "neutral",
  passed: "success",
  rejected: "danger",
  unavailable: "warning",
} as const;

/**
 * The platform app (docs/balance-design.md §2): its own Credit 集市应用,
 * not an author's merchant. The key is checked as it is saved.
 */
export function PlatformAppSection({
  app,
  owner,
}: {
  app: PlatformApp | null;
  /** What the 站长 holds in 🐟额: warned of when the Client ID changes. */
  owner: BalanceSettingsResponse["owner"];
}) {
  const identity = useIdentity();
  const actions = useBalanceAdmin(identity.csrfToken ?? "");
  const { reread } = useRereadBalanceSettings();
  const ids = { label: useId(), clientId: useId(), secret: useId() };
  const [label, setLabel] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A save says so, as the other forms on this page do; a key-only save
  // otherwise just emptied the field (sweep 2026-11-21). The check's state
  // is the chip above.
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);
  const requestId = useRef(crypto.randomUUID());
  const shownLabel = label ?? app?.label ?? "🐟额";
  const shownClientId = clientId ?? app?.clientId ?? "";
  const clientChanged = app !== null && shownClientId.trim() !== app.clientId;
  const needsSecret = app === null || clientChanged;
  // 站长补加 rests on this app (balance-design §15): another app takes it on.
  const held = owner ? owner.availableMinor + owner.lockedMinor : 0;
  const changed = label !== null || clientId !== null || secret.length > 0;
  const ok =
    shownLabel.trim().length > 0 &&
    /^[A-Za-z0-9_-]+$/.test(shownClientId.trim()) &&
    (!needsSecret || secret.length > 0);
  const status = app?.credentialVerification.status ?? "unverified";
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    setBusy("save");
    setError(null);
    setDone(false);
    try {
      await actions.savePlatformApp({
        requestId: requestId.current,
        ...(app ? { version: app.version } : {}),
        label: shownLabel.trim(),
        clientId: shownClientId.trim(),
        ...(secret ? { secret } : {}),
      });
      setLabel(null);
      setClientId(null);
      setSecret("");
      requestId.current = crypto.randomUUID();
      setDone(true);
    } catch (failure) {
      requestId.current = crypto.randomUUID();
      if (refused(failure) && failure.status === 409) {
        // Changed elsewhere: read it now, so the next save carries its
        // version; what was typed stays (sweep 2026-11-21).
        const fresh = await reread();
        setError(
          fresh
            ? "保存没有完成：平台应用刚在别处改过，已读到新的内容。你的输入还在，确认后再保存一次。"
            : "保存没有完成：平台应用刚在别处改过，但没能读到新的内容。稍后刷新页面再保存。",
        );
      } else
        setError(failure instanceof Error ? failure.message : "保存没有完成。");
    } finally {
      setBusy(null);
    }
  };
  return (
    <PageSection
      id="balance-platform-app"
      title="平台应用"
      description="Credit 站里单独新建的集市应用，专门收转入、发转出。回调地址填 http://localhost/，关闭测试模式。"
    >
      <Panel>
        <LeaveGuard
          when={changed && busy === null}
          message="平台应用改过的内容还没保存，离开后会丢失。"
        />
        <form className="flex flex-col gap-4 p-5" onSubmit={save} noValidate>
          {app && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <StatusChip tone={verificationTone[status]} dot>
                {verificationText[status] ?? status}
              </StatusChip>
              <span className="text-ink-3">
                凭证第 {app.credentialVersion} 版
              </span>
              {status !== "passed" && status !== "checking" && (
                <Button
                  size="sm"
                  variant="quiet"
                  aria-disabled={busy !== null || undefined}
                  onClick={async () => {
                    if (busy) return;
                    setBusy("check");
                    setError(null);
                    try {
                      await actions.checkPlatformApp();
                    } catch (failure) {
                      setError(
                        failure instanceof Error
                          ? failure.message
                          : "没有完成，请稍后再试。",
                      );
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === "check" ? "正在检查…" : "重新检查"}
                </Button>
              )}
            </div>
          )}
          <div className="grid gap-4 @wide/window:grid-cols-2">
            <Field label="名称" htmlFor={ids.label}>
              <TextInput
                id={ids.label}
                value={shownLabel}
                maxLength={100}
                onChange={(event) => {
                  setLabel(event.target.value);
                  setDone(false);
                }}
              />
            </Field>
            <Field label="Client ID" htmlFor={ids.clientId}>
              <TextInput
                id={ids.clientId}
                mono
                value={shownClientId}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setClientId(event.target.value);
                  setDone(false);
                }}
              />
            </Field>
          </div>
          <Reveal show={clientChanged && held > 0}>
            <p className="text-sm text-warning">
              站长账上还有 {fishText(held)} 🐟。换成别的 Credit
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
          >
            {/* A Credit 应用's key, pasted in: masked, never offered a
                generated password (sweep 2026-11-21, T4). */}
            <SecretInput
              id={ids.secret}
              value={secret}
              onChange={(event) => {
                setSecret(event.target.value);
                setDone(false);
              }}
            />
          </Field>
          <Reveal show={Boolean(error)}>
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          </Reveal>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              aria-disabled={!changed || !ok || busy !== null || undefined}
              data-disabled={!changed || !ok || undefined}
            >
              {busy === "save"
                ? "正在保存…"
                : app
                  ? "保存平台应用"
                  : "新建平台应用"}
            </Button>
            <span role="status" className="text-sm text-success">
              <RevealInline show={done}>
                <span className="inline-flex items-center gap-1">
                  <Check className="size-4" aria-hidden="true" />
                  已保存
                </span>
              </RevealInline>
            </span>
          </div>
        </form>
      </Panel>
    </PageSection>
  );
}
