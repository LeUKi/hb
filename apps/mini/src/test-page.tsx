import {
  MINI_APP_PAGE_PARAM,
  MINI_NOTICE_TEMPLATE,
  type MiniTestView,
} from "@hb/contracts";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../../web/src/components/ui/button";
import { Field, TextArea, TextInput } from "../../web/src/components/ui/field";
import { askTest } from "./api";
import { askPermit, canAsk, codeOf, handOver } from "./extras";
import type { MiniSdk } from "./sdk";

// 通知测试页 (docs/mini-app-design.md §11), for the 站长 alone (`?page=test`,
// or from the home): asks the 社区 for permits one by one or in a row, shows
// how long each took and what it answered, and sends with the one picked.

type Try = { id: number; text: string; good: boolean };

const ASK = { template: MINI_NOTICE_TEMPLATE, reason: "测试小程序通知" };
const time = (at: number) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const states = {
  ready: "可以用",
  sending: "正在发",
  used: "已经用掉",
  dead: "失效了",
} as const;
const outcomes = {
  queued: "等着发",
  sent: "已发出",
  skipped: "没有发",
  failed: "没发成",
} as const;

export function TestPage({
  sdk,
  onBack,
}: {
  sdk: MiniSdk;
  onBack: () => void;
}) {
  const [view, setView] = useState<MiniTestView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState<Try[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [title, setTitle] = useState("测试通知");
  const [body, setBody] = useState("这是一条从红包站发来的测试通知。");

  const read = useCallback(
    () =>
      askTest(sdk, { action: "read" }).then(
        (next) => {
          setView(next);
          setProblem(null);
        },
        (error: Error) => setProblem(error.message),
      ),
    [sdk],
  );
  useEffect(() => void read(), [read]);

  const note = (text: string, good: boolean) =>
    setTries((list) => [{ id: list.length + 1, text, good }, ...list]);

  /** `times` permits from one press, one after another. */
  const ask = async (times: number) => {
    if (busy) return;
    setBusy(true);
    for (let index = 1; index <= times; index += 1) {
      const which = times > 1 ? `连续第 ${index} 次` : "单独一次";
      const from = Date.now();
      const took = () => `用时 ${((Date.now() - from) / 1000).toFixed(1)} 秒`;
      try {
        const permit = await askPermit(sdk, ASK);
        const waited = took();
        try {
          await handOver(
            sdk,
            "home",
            null,
            { ...ASK, for: { kind: "any" } },
            permit,
          );
          note(
            `${which}：社区给了凭证，${waited}，${time(permit.expiresAt)} 到期，已存到红包站`,
            true,
          );
        } catch (error) {
          note(
            `${which}：社区给了凭证，${waited}，但红包站没有存上（${codeOf(error)}）`,
            false,
          );
        }
      } catch (error) {
        note(`${which}：社区没有给凭证，${took()}，${codeOf(error)}`, false);
      }
    }
    await read();
    setBusy(false);
  };

  const ready = view?.permits.filter(({ state }) => state === "ready") ?? [];
  const chosen = ready.find(({ id }) => id === picked) ?? ready[0];
  const send = async (delaySeconds: number) => {
    if (busy || !chosen) return;
    setBusy(true);
    await askTest(sdk, {
      action: "send",
      permitId: chosen.id,
      title,
      body,
      delaySeconds,
    }).then(
      (next) => {
        setView(next);
        setPicked(null);
        if (next.answer)
          note(
            `现在发：社区回答 ${next.answer.status || "没有回答"}${next.answer.code ? `，${next.answer.code}` : ""}`,
            next.answer.status === 202,
          );
      },
      (error: Error) => note(`没有发：${error.message}`, false),
    );
    setBusy(false);
  };

  return (
    <div className="hb-mini-page mx-auto grid max-w-[36rem] gap-4 px-4 pt-6 pb-6 text-sm">
      <button
        type="button"
        onClick={onBack}
        className="justify-self-start text-sm text-ink-2"
      >
        ‹ 首页
      </button>
      <h1 className="text-lg font-bold text-ink">通知测试页</h1>
      {problem && (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ink-2">
        <dt className="text-ink-3">小程序版本</dt>
        <dd>
          {view
            ? `${view.version}（${view.channel === "production" ? "正式版" : view.channel}）`
            : "正在读取…"}
        </dd>
        <dt className="text-ink-3">通知权限</dt>
        <dd>{canAsk(sdk) ? "有" : "没有"}</dd>
        <dt className="text-ink-3">对大家开放</dt>
        <dd>{view ? (view.noticesOn ? "已开" : "没开，只有你能测") : "…"}</dd>
        <dt className="text-ink-3">能用的凭证</dt>
        <dd>{view ? `${ready.length} 条` : "…"}</dd>
        <dt className="text-ink-3">打开这一页</dt>
        <dd>在小程序链接后面加 ?{MINI_APP_PAGE_PARAM}=test</dd>
      </dl>

      <section className="grid gap-2">
        <b className="text-ink">第一步：向社区申请</b>
        <p className="text-ink-2">
          看每次是否都弹窗。连续申请是点一下、向社区要三次。社区只让正式版申请，沙箱里会报错。
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void ask(1)}>
            申请 1 条
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void ask(3)}
          >
            连续申请 3 条
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void read()}
          >
            刷新
          </Button>
        </div>
      </section>

      <section className="grid gap-3">
        <b className="text-ink">第二步：用一条发给自己</b>
        <Field label="标题" htmlFor="test-title">
          <TextInput
            id="test-title"
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="正文" htmlFor="test-body">
          <TextArea
            id="test-body"
            rows={3}
            value={body}
            maxLength={2000}
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          {[
            { label: "现在发", delay: 0 },
            { label: "60 秒后发", delay: 60 },
          ].map(({ label, delay }) => (
            <Button
              key={delay}
              size="sm"
              variant="secondary"
              disabled={busy || !chosen || !title.trim() || !body.trim()}
              onClick={() => void send(delay)}
            >
              {label}
            </Button>
          ))}
        </div>
      </section>

      {tries.length > 0 && (
        <section className="grid gap-1" role="status">
          <b className="text-ink">刚才的结果</b>
          {tries.map((item) => (
            <p
              key={item.id}
              className={item.good ? "text-ink-2" : "text-danger"}
            >
              {item.text}
            </p>
          ))}
        </section>
      )}

      {view && view.permits.length > 0 && (
        <section className="grid gap-1">
          <b className="text-ink">存着的凭证（点一条，指定用它发）</b>
          {view.permits.map((permit) => (
            <button
              key={permit.id}
              type="button"
              disabled={permit.state !== "ready"}
              aria-pressed={permit.id === chosen?.id}
              onClick={() => setPicked(permit.id)}
              className="rounded-[12px] border border-line px-3 py-2 text-left text-ink-2 disabled:opacity-60 aria-pressed:border-accent"
            >
              {time(permit.createdAt)} 申请 · {states[permit.state]} ·{" "}
              {time(permit.expiresAt)} 到期
              {permit.reservedFor ? ` · 留给 ${permit.reservedFor}` : ""}
              {permit.lastCode ? ` · ${permit.lastCode}` : ""}
            </button>
          ))}
        </section>
      )}

      {view && view.sent.length > 0 && (
        <section className="grid gap-1">
          <b className="text-ink">发送记录</b>
          {view.sent.map((sent) => (
            <p key={sent.id} className="text-ink-2">
              {time(sent.createdAt)} · {sent.subject} · {outcomes[sent.status]}
              {sent.reason ? `（${sent.reason}）` : ""}
              {sent.sentAt ? ` · ${time(sent.sentAt)} 发出` : ""}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
