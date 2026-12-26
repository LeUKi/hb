import {
  type AmountUnit,
  amountToMinor,
  DRAND_QUICKNET,
  formatAmount,
  formatCount,
  LDC_UNIT,
} from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Copy, Download } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { activityPath } from "../../lib/activity-route";
import {
  batchesMatch,
  claimedCount,
  claimedInOrder,
  commitmentMatches,
  DRAND_NODES,
  type DrawData,
  drandRoundUrl,
  drawnMoney,
  isRaised,
  knownVersion,
  nodesAgree,
  proofKey,
  type QueueData,
  queueMatches,
  raisedTotals,
  raisesMatch,
  raisesOf,
  readProofData,
  replayMatches,
  resultMatches,
  rosterMatches,
  seedMatches,
} from "../../lib/draw-check";
import { haptic } from "../../lib/haptics";
import { splitOf } from "../../lib/hongbao-text";
import { clockSeconds } from "../../lib/roster-time";
import { useSessionUser } from "../../lib/session";
import { amountText, fullAmount, shownAmount } from "../../lib/units";
import verifyScript from "../../lib/verify-draw.mjs?raw";
import { roundText } from "../hongbao/clock";
import {
  ProofOutcome,
  type ProofStep,
  ShortHex,
  StepList,
  useProofCheck,
} from "../hongbao/draw-proof";
import { amountWidth, YouMark } from "../hongbao/roster";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import {
  Callout,
  InfoList,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { usePageTitle } from "../shell/use-page-title";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { CopyButton } from "../ui/copy-button";
import { MorphLabel } from "../ui/morph-label";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { MessageView } from "./message-view";

// 🎲 开奖数据 (docs/draw-proof-design.md §5): everything that decided a v2
// 红包, the rule step by step, and the means to check it here or apart from
// this site. For whoever wants every detail; the same for everyone.

const ruleNames = { double_mean: "二倍均值", bounded_mean: "均值上下 50%" };
const ruleOf = (algorithm: string) => {
  const split = splitOf(algorithm);
  return split ? ruleNames[split] : algorithm;
};
/** 每人上限, when the split has one (docs/payout-cap-design.md §1). */
const capWords = (money: { maxEach?: string }, unit: AmountUnit) =>
  money.maxEach ? `，每份不超过 ${fullAmount(money.maxEach, unit)}` : "";

/** A file the viewer saves, made here. */
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * The way back to the 红包 by its name, and 刷新 while a step is still to
 * come; then where it stands.
 */
function DataHeader({
  activity,
  title,
  description,
  next,
}: {
  activity: { id: string; title: string };
  /** 开奖数据 or 发放数据. */
  title: string;
  description: string;
  /** Not over yet: what it is at, and what comes. */
  next: string | null;
}) {
  return (
    <>
      <PageHeader
        back={{ label: activity.title, href: activityPath(activity.id) }}
        title={title}
        description={description}
        refreshable={next !== null}
      />
      <Reveal show={next !== null}>
        <Callout>{next}</Callout>
      </Reveal>
    </>
  );
}

const muted = (text: string) => <span className="text-ink-3">{text}</span>;

/** A whole hex value, wrapped, with its copy button. */
function FullHex({ value }: { value: string }) {
  return <span className="font-mono text-sm break-all">{value}</span>;
}

function Formula({ children }: { children: ReactNode }) {
  return (
    <Squircle radius={radius.input}>
      <code className="block bg-fill px-3 py-2 font-mono text-xs leading-relaxed text-ink-2 break-all whitespace-pre-wrap">
        {children}
      </code>
    </Squircle>
  );
}

function Steps({ items }: { items: { title: string; formula?: string }[] }) {
  return (
    <Panel className="p-5">
      <ol className="grid gap-4">
        {items.map((item, index) => (
          <li
            key={item.title}
            className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 gap-y-1.5"
          >
            <span className="text-sm text-ink-3 tabular-nums">{index + 1}</span>
            <span className="text-sm text-ink">{item.title}</span>
            {item.formula && (
              <span className="col-start-2">
                <Formula>{item.formula}</Formula>
              </span>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

/** Someone in a table, the viewer marked as in the 名单; under it, `more`. */
function Person({
  user,
  more,
}: {
  user: { username: string; displayName: string };
  more?: ReactNode;
}) {
  const you = useSessionUser()?.username === user.username;
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{user.displayName}</span>
        {you && <YouMark />}
      </span>
      {more}
    </span>
  );
}

/** The amounts' column: the longest there is, 4.5rem at least. */
const amountsColumn = (minors: number[], unit: AmountUnit) =>
  `max(4.5rem, ${amountWidth(minors.length > 0 ? Math.max(...minors) : null, unit)})`;

/** Rows in a quiet table: a header line, then one line each. */
function Table({
  head,
  rows,
  widths,
}: {
  head: string[];
  rows: ReactNode[][];
  widths: string;
}) {
  return (
    <Panel className="overflow-hidden">
      <div
        className="grid gap-x-3 border-line border-b px-4 py-2 text-xs text-ink-3"
        style={{ gridTemplateColumns: widths }}
      >
        {head.map((cell) => (
          <span key={cell}>{cell}</span>
        ))}
      </div>
      {rows.map((row, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no other key.
          key={index}
          className="grid items-baseline gap-x-3 border-line border-b px-4 py-2 text-sm last:border-b-0"
          style={{ gridTemplateColumns: widths }}
        >
          {row.map((cell, column) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row's cells are fixed.
            <span key={column} className="min-w-0 truncate tabular-nums">
              {cell}
            </span>
          ))}
        </div>
      ))}
    </Panel>
  );
}

/**
 * 加注 (docs/raise-design.md §3.10): each in order, what it added, how many
 * were claimed by then and, for new shares, their batch's 封存值. A 模糊
 * 红包's numbers come out once it is over.
 */
function RaiseSection({
  data,
  unit,
}: {
  data: DrawData | QueueData;
  unit: AmountUnit;
}) {
  const draw = data.kind === "draw";
  const raises = raisesOf(data);
  return (
    <PageSection
      title="加注"
      description={
        draw
          ? "每笔加注都加进奖池，名额算进中奖名额。截止时和报名名单一起冻结，算出加注指纹。"
          : "每笔加注当场公开。加金额加到这时还没领的份上；加名额的几份排在最后，它们的种子结束后公开。"
      }
    >
      <div className="grid gap-3">
        {draw && (
          <InfoList
            items={[
              {
                label: "加注指纹",
                value: data.raiseHash ? (
                  <FullHex value={data.raiseHash} />
                ) : (
                  muted("截止时算出")
                ),
                action: data.raiseHash && (
                  <CopyButton value={data.raiseHash} label="加注指纹" />
                ),
              },
            ]}
          />
        )}
        <Panel as="ul" className="overflow-hidden">
          {raises.map((raise) => {
            const added =
              raise.kind === "amount"
                ? "加金额"
                : draw && raise.shares !== undefined
                  ? "加中奖名额"
                  : "加名额";
            const amount =
              raise.amountMinor === undefined
                ? null
                : shownAmount(raise.amountMinor, unit).text;
            return (
              <li
                key={raise.id}
                className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 border-line border-b px-4 py-2 text-sm last:border-b-0"
              >
                <span className="text-ink-3 tabular-nums">{raise.seq}</span>
                <span className="min-w-0 truncate text-ink">
                  {raise.user.name}
                </span>
                <span className="text-right tabular-nums">
                  {amount === null
                    ? added
                    : raise.kind === "amount"
                      ? `${added} ${amount}`
                      : `${added} ${formatCount(raise.shares ?? 0)} ${draw ? "个" : "份"}，共 ${amount}`}
                </span>
                <span className="col-span-2 col-start-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-3 tabular-nums">
                  <span>{clockSeconds(raise.at)}</span>
                  {!draw && raise.claimedBefore !== undefined && (
                    <span>
                      这时已经领走 {formatCount(raise.claimedBefore ?? 0)} 份
                    </span>
                  )}
                  {raise.commitment && (
                    <span className="flex min-w-0 items-center gap-1.5">
                      封存值
                      <ShortHex
                        value={raise.commitment}
                        label={`第 ${raise.seq} 笔的封存值`}
                      />
                    </span>
                  )}
                  {raise.secret && (
                    <span className="flex min-w-0 items-center gap-1.5">
                      种子
                      <ShortHex
                        value={raise.secret}
                        label={`第 ${raise.seq} 笔的种子`}
                      />
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </Panel>
      </div>
    </PageSection>
  );
}

/** 复制验证脚本: the script itself, for a file of one's own. */
function CopyScript() {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1400);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <Button
      onClick={() => {
        const write = navigator.clipboard?.writeText(verifyScript);
        if (!write) return setState("failed");
        write.then(
          () => {
            haptic("light");
            setState("done");
          },
          () => setState("failed"),
        );
      }}
    >
      <Copy />
      <MorphLabel>
        {state === "done"
          ? "已复制"
          : state === "failed"
            ? "请手动复制"
            : "复制验证脚本"}
      </MorphLabel>
    </Button>
  );
}

function VerifySection({
  steps,
  checks,
  success,
  data,
  name,
}: {
  steps: string[];
  checks: ProofStep[];
  success: string;
  data: DrawData | QueueData;
  /** The downloaded file's name. */
  name: string;
}) {
  const check = useProofCheck(steps.length);
  return (
    <PageSection
      title="自己验证"
      description="在浏览器里按上面的步骤重算一遍，逐项和公布的对照。不想相信本站页面上的代码，可以复制验证脚本，在自己的电脑上跑。"
    >
      <Panel className="grid gap-4 p-5">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onClick={() => {
              if (!check.running)
                void check.run(async () =>
                  knownVersion(data) ? checks : "outdated",
                );
            }}
            aria-disabled={check.running || undefined}
          >
            {check.states === null ? "在浏览器里验证" : "再验证一次"}
          </Button>
          <CopyScript />
          <Button
            onClick={() =>
              download(
                name,
                `${JSON.stringify(data, null, 2)}\n`,
                "application/json",
              )
            }
          >
            <Download />
            下载全部数据
          </Button>
        </div>
        <p className="text-xs text-ink-3">
          验证脚本无外部依赖：
          <code className="ml-1 font-mono">node verify.mjs 数据.json</code>
        </p>
        <Reveal show={check.states !== null}>
          <div className="grid gap-3">
            <StepList steps={steps} states={check.states} />
            <ProofOutcome check={check} success={success} />
          </div>
        </Reveal>
      </Panel>
    </PageSection>
  );
}

function DrawPage({ data }: { data: DrawData }) {
  const [all, setAll] = useState(false);
  const { compact } = useWindowInfo();
  const { activity, drand, roster, result, stage } = data;
  const unit = proofUnit(activity);
  const raised = isRaised(data);
  // With its 加注; a 模糊 红包's only as it opened, until they come out.
  const drawn = drawnMoney(data);
  const money = drawn ?? activity.money;
  const asOpened = drawn ? "" : "开放时";
  const open = stage === "registering";
  const registered = roster.entries.length;
  const winners = Math.min(registered, money.count);
  const entries = all ? roster.entries : roster.entries.slice(0, 10);
  const people = new Map(
    roster.entries.map((entry) => [entry.ordinal, entry.user]),
  );
  const undrawn = stage === "undrawn";
  const notYet = muted(
    open ? "开奖时公开" : undrawn ? "没有开奖" : "正在等待随机数",
  );
  usePageTitle(`开奖数据 · ${activity.title}`);
  return (
    <Page>
      <DataHeader
        activity={activity}
        title="开奖数据"
        description={
          open
            ? `${activity.author.displayName}的红包 · ${clockSeconds(Date.parse(activity.deadlineAt))} 截止 · 已报名 ${formatCount(registered)} 人 · ${asOpened}抽 ${formatCount(money.count)} 人 · ${asOpened}奖池 ${amountText(money.totalAmount, unit)}`
            : `${activity.author.displayName}的红包 · ${clockSeconds(Date.parse(activity.closedAt ?? activity.deadlineAt))} 截止 · 报名 ${formatCount(registered)} 人 · ${asOpened}抽 ${formatCount(winners)} 人 · ${asOpened}奖池 ${amountText(money.totalAmount, unit)}`
        }
        next={
          stage === "registering"
            ? "还在报名。截止时冻结报名名单，再用截止后的下一轮 drand 随机数开奖。"
            : stage === "waiting"
              ? `名单已冻结，正在等 ${roundText(drand.round)}随机数。`
              : stage === "drawing"
                ? "已取到随机数，中奖名单已经算出，正在创建付款。"
                : undrawn
                  ? "没有开奖：红包在开奖前就结束了。"
                  : null
        }
      />
      <PageSection
        title="随机数"
        description="drand quicknet 公开随机数：多家机构联合运行，Cloudflare 是其中之一，每 3 秒一轮，每轮带签名。"
      >
        <InfoList
          items={[
            {
              label: "轮次",
              value: roundText(drand.round),
              note: open
                ? `按现在的截止时间算，约 ${clockSeconds(Date.parse(drand.roundAt))} 产生；提前截止就换成那时之后的一轮`
                : `${clockSeconds(Date.parse(drand.roundAt))} 产生；截止后的下一轮`,
            },
            {
              label: "随机值",
              value: drand.randomness ? (
                <FullHex value={drand.randomness} />
              ) : (
                notYet
              ),
              action: drand.randomness && (
                <CopyButton value={drand.randomness} label="随机值" />
              ),
            },
            {
              label: "签名",
              value: drand.signature ? (
                <FullHex value={drand.signature} />
              ) : (
                notYet
              ),
              action: drand.signature && (
                <CopyButton value={drand.signature} label="签名" />
              ),
            },
            {
              label: "链",
              value: <FullHex value={DRAND_QUICKNET.chainHash} />,
              action: (
                <CopyButton value={DRAND_QUICKNET.chainHash} label="链" />
              ),
            },
            // Not before the round is out: a node keeps an early 404 a while.
            ...(drand.randomness
              ? [
                  {
                    label: "查看原始数据",
                    value: (
                      <span className="flex flex-wrap gap-x-4 text-sm">
                        {DRAND_NODES.map((node, index) => (
                          <a
                            key={node}
                            href={drandRoundUrl(drand.round, node)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-accent hover:underline"
                          >
                            {index === 0
                              ? "Cloudflare 节点 ↗"
                              : "drand 官方节点 ↗"}
                          </a>
                        ))}
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </PageSection>
      <PageSection
        title="报名名单"
        description={
          open
            ? "按报名先后排好。截止时冻结，算出名单哈希。"
            : "截止时冻结名单，按报名先后排好。名单哈希在截止那一刻就公布了。"
        }
      >
        <div className="grid gap-3">
          <InfoList
            items={[
              {
                label: "名单哈希",
                value: roster.hash ? (
                  <FullHex value={roster.hash} />
                ) : (
                  muted(undrawn ? "没有开奖" : "截止时算出")
                ),
                action: roster.hash && (
                  <CopyButton value={roster.hash} label="名单哈希" />
                ),
              },
            ]}
          />
          {registered > 0 ? (
            <Table
              // On a phone the 编号 goes under the name, which it left
              // three letters of.
              head={
                compact
                  ? ["#", "报名的人和编号", "报名时间"]
                  : ["#", "报名的人", "报名编号", "报名时间"]
              }
              widths={
                compact
                  ? "2.25rem minmax(0,1fr) 5.5rem"
                  : "2.25rem minmax(0,1fr) 6.5rem 5.5rem"
              }
              rows={entries.map((entry) => {
                const number = (
                  <span
                    key="id"
                    className={`font-mono text-xs ${compact ? "text-ink-3" : ""}`}
                    title={entry.registrationId}
                  >
                    {entry.registrationId.slice(0, 8)}…
                  </span>
                );
                const at = clockSeconds(Date.parse(entry.registeredAt));
                return compact
                  ? [
                      entry.ordinal,
                      <Person key="who" user={entry.user} more={number} />,
                      at,
                    ]
                  : [
                      entry.ordinal,
                      <Person key="who" user={entry.user} />,
                      number,
                      at,
                    ];
              })}
            />
          ) : (
            <Panel className="p-5 text-sm text-ink-3">还没有人报名。</Panel>
          )}
          {registered > 0 && (
            <div className="flex flex-wrap gap-2">
              {registered > 10 && (
                <Button size="sm" onClick={() => setAll((value) => !value)}>
                  {all
                    ? "只看前 10 个"
                    : `展开全部 ${formatCount(registered)} 人`}
                </Button>
              )}
              <Button
                size="sm"
                onClick={() =>
                  download(
                    "报名名单.csv",
                    `\uFEFF序号,报名编号,用户名,报名时间\n${roster.entries
                      .map(
                        (entry) =>
                          `${entry.ordinal},${entry.registrationId},${entry.user.username},${entry.registeredAt}`,
                      )
                      .join("\n")}\n`,
                    "text/csv",
                  )
                }
              >
                <Download />
                下载名单
              </Button>
            </div>
          )}
        </div>
      </PageSection>
      {raised && <RaiseSection data={data} unit={unit} />}
      <PageSection
        title={`算法：限时开奖 v${raised ? 3 : 2}`}
        description="哈希都是 SHA-256，文字按 UTF-8，各项之间用换行隔开。"
      >
        <Steps
          items={[
            {
              title: "名单哈希：每行“序号:报名编号”，按序号排好，用换行连起来",
              formula: 'SHA-256("1:<报名编号>\\n2:<报名编号>\\n…")',
            },
            ...(raised
              ? [
                  {
                    title:
                      "加注指纹：每行一笔，金额的单位是分，加金额写 amount、0 份，加名额写 shares，按第几笔排好，用换行连起来",
                    formula:
                      'SHA-256("1:amount:<金额>:0:<加注编号>\\n2:shares:<金额>:<份数>:<加注编号>\\n…")',
                  },
                ]
              : []),
            {
              title: "种子",
              formula: raised
                ? 'SHA-256("hb.lafi.sh/draw/v3\\n<红包编号>\\n<名单哈希>\\n<加注指纹>\\n<轮次>\\n<随机值>")'
                : 'SHA-256("hb.lafi.sh/draw/v2\\n<红包编号>\\n<名单哈希>\\n<轮次>\\n<随机值>")',
            },
            {
              title: "随机字节：依次算下面这些，接成一条字节流",
              formula: 'SHA-256("<种子>:0")  SHA-256("<种子>:1")  …',
            },
            {
              title:
                "取整：取够位数的字节，按大端读成整数，超出范围就丢掉重取，不偏向任何结果",
            },
            ...(raised
              ? [
                  {
                    title: drawn
                      ? `奖池和名额：开放时的奖池 ${fullAmount(activity.money.totalAmount, unit)}、${formatCount(activity.money.count)} 个名额，加上每笔加注，共 ${fullAmount(money.totalAmount, unit)}、${formatCount(money.count)} 个名额`
                      : `奖池和名额：开放时的奖池 ${fullAmount(activity.money.totalAmount, unit)}、${formatCount(activity.money.count)} 个名额，加上每笔加注`,
                  },
                ]
              : []),
            !drawn
              ? {
                  title:
                    "抽中奖者：Floyd 抽样，从 1…报名人数里抽名额那么多个序号，报名的人不够就全部中奖",
                }
              : {
                  title: open
                    ? `抽中奖者：Floyd 抽样，从 1…报名人数里抽 ${formatCount(money.count)} 个序号，报名不到 ${formatCount(money.count)} 人就全部中奖`
                    : `抽中奖者：Floyd 抽样，从 1…${formatCount(registered)} 里抽 ${formatCount(winners)} 个序号`,
                },
            {
              title: `生成金额：${ruleOf(money.algorithm)}，${
                !drawn
                  ? `份数等于${money.distributeFullPool ? "中奖人数" : "名额"}`
                  : !money.distributeFullPool
                    ? `${formatCount(money.count)} 份`
                    : open
                      ? "份数等于中奖人数"
                      : `${formatCount(winners)} 份`
              }，合计 ${drawn ? fullAmount(money.totalAmount, unit) : "整个奖池"}${capWords(money, unit)}`,
            },
            { title: "分配：从金额里抽位置再洗牌，按序号从小到大对到中奖者" },
          ]}
        />
      </PageSection>
      <PageSection title="中间结果">
        {data.seed ? (
          <div className="grid gap-3">
            <InfoList
              items={[
                {
                  label: "种子",
                  value: <FullHex value={data.seed} />,
                  action: <CopyButton value={data.seed} label="种子" />,
                },
                ...(result
                  ? [
                      {
                        label: "抽到的序号",
                        value: (
                          <span className="tabular-nums">
                            {result.picked.join("、") || "无"}
                          </span>
                        ),
                        note: "按抽取的先后",
                      },
                      {
                        label: "生成的金额",
                        value: (
                          <span className="tabular-nums">
                            {result.amounts
                              .map((minor) => shownAmount(minor, unit).text)
                              .join("、") || "无"}
                          </span>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
            {result && result.winners.length > 0 && (
              <Table
                head={["#", "中奖的人", unit.unit]}
                widths={`2.25rem minmax(0,1fr) ${amountsColumn(result.amounts, unit)}`}
                rows={result.winners.map((winner) => {
                  const user = people.get(winner.ordinal);
                  return [
                    winner.ordinal,
                    user ? <Person key="who" user={user} /> : "",
                    shownAmount(winner.amountMinor, unit).text,
                  ];
                })}
              />
            )}
          </div>
        ) : (
          <Panel className="p-5 text-sm text-ink-3">
            {undrawn ? "没有开奖。" : "开奖后公开。"}
          </Panel>
        )}
      </PageSection>
      {result && (
        <VerifySection
          steps={[
            `从两个 drand 节点取 ${roundText(drand.round)}，两个节点给的一样`,
            `重算名单哈希（${formatCount(registered)} 人）`,
            ...(raised ? ["核对加注指纹"] : []),
            "重算种子",
            "重算抽到的序号、金额和分配",
          ]}
          checks={[
            () => nodesAgree(data),
            () => rosterMatches(data),
            ...(raised ? [() => raisesMatch(data)] : []),
            () => seedMatches(data),
            () => resultMatches(data),
          ]}
          success={`重算出的名单哈希、${raised ? "加注指纹、" : ""}种子、中奖者和金额，和公布的一样。`}
          data={data}
          name="开奖数据.json"
        />
      )}
    </Page>
  );
}

function QueuePage({ data }: { data: QueueData }) {
  const { activity } = data;
  const unit = proofUnit(activity);
  const { money } = activity;
  const random = money.mode === "random";
  const count = random ? money.count : money.amounts.length;
  const total = random
    ? money.totalAmount
    : formatAmount(
        money.amounts.reduce((sum, amount) => sum + amountToMinor(amount), 0),
      );
  const split = random
    ? `拼手气（${ruleOf(money.algorithm)}）`
    : "自定义金额（随机顺序）";
  const raised = isRaised(data);
  // With its 加注; a 模糊 红包's only as it opened, until they come out.
  const added = raisedTotals(data);
  const asOpened = added ? "" : "开放时 ";
  const shares = count + (added?.shares ?? 0);
  const whole = formatAmount(amountToMinor(total) + (added?.amountMinor ?? 0));
  usePageTitle(`发放数据 · ${activity.title}`);
  return (
    <Page>
      <DataHeader
        activity={activity}
        title="发放数据"
        description={`${activity.author.displayName}的红包 · ${clockSeconds(Date.parse(activity.openedAt))} 开放 · ${split} · ${asOpened}${formatCount(shares)} 份 · ${asOpened.trim()}总额 ${amountText(whole, unit)}`}
        next={
          data.stage === "running"
            ? "还在发放。结束后公开种子和没领的份额，就能核对整个队列。"
            : null
        }
      />
      <PageSection
        title="封存"
        description={
          raised
            ? "原来的金额和顺序在开放时用种子定好；开放时公布种子的指纹（封存值），结束后公开种子。"
            : "金额和顺序在开放时用种子定好；开放时公布种子的指纹（封存值），结束后公开种子。"
        }
      >
        <InfoList
          items={[
            {
              label: "封存值",
              value: <FullHex value={data.commitment} />,
              note: `${clockSeconds(Date.parse(activity.openedAt))} 开放时公布`,
              action: <CopyButton value={data.commitment} label="封存值" />,
            },
            data.secret
              ? {
                  label: "种子",
                  value: <FullHex value={data.secret} />,
                  note: "结束时公开",
                  action: <CopyButton value={data.secret} label="种子" />,
                }
              : {
                  label: "种子",
                  value: muted("结束后公开"),
                },
          ]}
        />
      </PageSection>
      {raised && <RaiseSection data={data} unit={unit} />}
      <PageSection
        title={`算法：${random ? "拼手气 v2" : "随机顺序 v2"}${raised ? "，加注 v1" : ""}`}
        description="哈希都是 SHA-256，文字按 UTF-8，各项之间用换行隔开。"
      >
        <Steps
          items={[
            {
              title: "封存值",
              formula: 'SHA-256("hb.lafi.sh/queue/v2\\n<红包编号>\\n<种子>")',
            },
            {
              title: "队列种子",
              formula:
                'SHA-256("hb.lafi.sh/queue/v2/seed\\n<红包编号>\\n<种子>")',
            },
            {
              title: "随机字节：依次算下面这些，接成一条字节流",
              formula: 'SHA-256("<队列种子>:0")  SHA-256("<队列种子>:1")  …',
            },
            random
              ? {
                  title: `生成金额：${ruleOf(money.algorithm)}，${formatCount(count)} 份，合计 ${fullAmount(total, unit)}${capWords(money, unit)}`,
                }
              : {
                  title: `金额：红包作者填的 ${formatCount(count)} 份，合计 ${fullAmount(total, unit)}`,
                },
            {
              title: random ? "洗牌，排成队列" : "按填写的顺序洗牌，排成队列",
            },
            ...(raised
              ? [
                  {
                    title:
                      "加注按第几笔的顺序一笔一笔算。加金额：这时还没领的每份先加下面这个数（取整到分），剩下的零头一分一分给余数最大的几份，余数一样时位置靠前的先得",
                    formula: "⌊<加的金额> × <这一份> ÷ <还没领的合计>⌋",
                  },
                  {
                    title: random
                      ? "加名额：这一批的封存值"
                      : "加名额：这一批的封存值，最后一行是加注的人填的各份金额（单位是分，用逗号隔开）",
                    formula: `SHA-256("hb.lafi.sh/raise/v1\\n<红包编号>\\n<第几笔>\\n<这一批的种子>${random ? "" : "\\n<各份金额>"}")`,
                  },
                  {
                    title: random
                      ? "这一批的队列种子，用它按同样的算法生成这几份的金额，再洗牌，接在队列最后"
                      : "这一批的队列种子，用它把填的各份金额洗牌，接在队列最后",
                    formula:
                      'SHA-256("hb.lafi.sh/raise/v1/seed\\n<红包编号>\\n<第几笔>\\n<这一批的种子>")',
                  },
                ]
              : []),
            { title: "第 k 个领取的人，拿队列里的第 k 份" },
          ]}
        />
      </PageSection>
      <PageSection
        title="队列和领取"
        description={
          data.stage === "running"
            ? "领走的份额随时公开，名单里本来就有；没领的结束后公开。"
            : undefined
        }
      >
        <div className="grid gap-3">
          {data.queue.length > 0 ? (
            <Table
              head={["位置", unit.unit, "领到的人", "领取时间"]}
              widths={`2.75rem ${amountsColumn(
                data.queue.map((item) => item.amountMinor),
                unit,
              )} minmax(0,1fr) 5.5rem`}
              rows={data.queue.map((item) => [
                item.position + 1,
                shownAmount(item.amountMinor, unit).text,
                item.claim ? (
                  <Person key="who" user={item.claim.user} />
                ) : (
                  <span key="none" className="text-ink-3">
                    没人领
                  </span>
                ),
                item.claim
                  ? clockSeconds(Date.parse(item.claim.claimedAt))
                  : "",
              ])}
            />
          ) : (
            <Panel className="p-5 text-sm text-ink-3">还没有人领取。</Panel>
          )}
          {data.stage === "running" &&
            (!added || data.queue.length < shares) && (
              <p className="px-1 text-sm text-ink-3">
                {added
                  ? `还有 ${formatCount(shares - data.queue.length)} 份，结束后公开。`
                  : "没领的份额结束后公开。"}
              </p>
            )}
        </div>
      </PageSection>
      {data.secret && (
        <VerifySection
          steps={[
            "核对封存值",
            ...(raised ? ["核对每批加注的封存值"] : []),
            "重算金额和顺序",
            ...(raised ? ["按加注重算队列"] : []),
            `对照每份领到的人（${formatCount(claimedCount(data))} 人）`,
          ]}
          checks={[
            () => commitmentMatches(data),
            ...(raised ? [() => batchesMatch(data)] : []),
            () => queueMatches(data),
            ...(raised ? [() => replayMatches(data)] : []),
            () => claimedInOrder(data),
          ]}
          success="种子对得上开放时公布的封存值，重算出的队列和每个人领到的一样。"
          data={data}
          name="发放数据.json"
        />
      )}
    </Page>
  );
}

/** 🎲 at /🧧/<编号>/🎲: open to anyone, signed in or not. */
export function DrawDataView({ id }: { id: string }) {
  const { leaveTo } = useOmniboxController();
  const query = useQuery({
    queryKey: proofKey(id),
    queryFn: ({ signal }) => readProofData(id, signal),
    retry: false,
  });
  const data = query.data;
  return (
    <PageLoad load={queryLoad(query)}>
      {data?.kind === "draw" ? (
        <DrawPage data={data} />
      ) : data?.kind === "queue" ? (
        <QueuePage data={data} />
      ) : data ? (
        <MessageView
          title="没有开奖数据"
          text="这个红包用的是旧算法，或者没有随机的部分。"
          action={
            <Button onClick={() => void leaveTo({ to: "activity", id })}>
              <ArrowLeft />
              回到红包
            </Button>
          }
        />
      ) : null}
    </PageLoad>
  );
}

/** The unit a proof's amounts are in (三方积分's, or LDC). */
function proofUnit(activity: { unit?: string; step?: number }): AmountUnit {
  return activity.unit
    ? { unit: activity.unit, step: activity.step ?? 1 }
    : LDC_UNIT;
}
