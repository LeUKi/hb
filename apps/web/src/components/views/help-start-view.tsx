import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { KIT_AGENTS_PAGE_URL, KIT_AGENTS_URL, KIT_URL } from "../../lib/judge";
import {
  abilities,
  approaches,
  approachLead,
  games,
  guideLines,
  keyPoints,
  moments,
  questions,
} from "../../lib/kit-guide";
import { HelpChapters, HelpFrame, HelpLink } from "../help/help-doc";
import { startFaq } from "../help/start-faq";
import { PageHeader, PageSection, Panel } from "../page/page";
import { Code } from "../ui/code";
import { Block } from "./help-api-view";

// /help/start: 做一个玩法 (docs/kit-guide-design.md §8), where someone making
// a game starts: the game first, then the 红包's life, what it can do, one
// way to make it, and trying it on a small 红包. Its tables are the kit's
// (the same in AGENTS.md and the Skill); /help/code and /help/page stay the
// references it leads to.

const linkClass = "text-accent-ink hover:underline";

/** The way here from the two reference pages. */
export function StartLink() {
  return (
    <Link to="/help/start" className={`text-sm ${linkClass}`}>
      想做一个新玩法？先看“做一个玩法”
    </Link>
  );
}

/** A table cell: its `marks` are code. */
function Marked({ text }: { text: string }) {
  return text.split(/`([^`]+)`/).map((piece, index) =>
    index % 2 === 1 ? (
      // Pieces only ever come in this order.
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      <Code key={index}>{piece}</Code>
    ) : (
      piece
    ),
  );
}

/** GitHub's anchor for a heading of AGENTS.md. */
const sectionHref = (name: string) =>
  `${KIT_AGENTS_PAGE_URL}#${name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-")}`;

function OutLink({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={linkClass}>
      {label} ↗
    </a>
  );
}

/**
 * 接着读: “节名” is a section of AGENTS.md, [字](地址) a page of this site
 * (the table has the production address, for those who read it in the kit).
 */
function Reading({ text }: { text: string }) {
  const pieces = [...text.matchAll(/“([^”]+)”|\[([^\]]+)\]\(([^)]+)\)/g)];
  return pieces.map((piece, index) => {
    const [whole, section, label, address] = piece;
    return (
      <Fragment key={whole}>
        {index > 0 && "、"}
        {section ? (
          <OutLink
            href={sectionHref(section)}
            label={section.replaceAll("`", "")}
          />
        ) : (
          <Link
            to={new URL(address ?? "/").pathname as "/help/page"}
            className={linkClass}
          >
            {label}
          </Link>
        )}
      </Fragment>
    );
  });
}

/**
 * For an AI, whichever way it goes: the key points and the tables of this
 * page, and where to read the rest. /help/code and /help/page keep theirs
 * for a chat AI that reads no address and has one part to write.
 */
const aiPrompt = (
  origin: string,
) => `你要帮我做一个“lafish的红包站”的红包玩法。先读完下面的要点和几张表，按这个次序来：先把玩法问清楚，再照“红包的一生”说一遍每个时候做什么，按需要挑能力，选一种做法，跟我确认以后再动手写。

资料：
- 本地开发包：${KIT_URL} ，用 npx degit LeUKi/hb/kit 我的红包 取到本地，里面有能跑通的模板、网页模板和模拟器。
- 完整说明 AGENTS.md（纯文本，能直接读）：${KIT_AGENTS_URL} 。选定做法以后，读里面用得到的几节。
- 如果你读不了网址，告诉我，我把 ${origin}/help/code 或 ${origin}/help/page 里的“给 AI 的说明”贴给你。

要点（先读）：
${keyPoints}

先想玩法，这几件事没说的就问我：
${guideLines.questions}

红包的一生，到了哪一步，红包站就执行 judge.js 里对应的函数，没写的什么都不做：
${guideLines.moments}

按需要挑能力：
${guideLines.abilities}

选做法。${approachLead}
${guideLines.approaches}

我的玩法是：（在这里写清楚：人来了先做什么、多久动一次、怎么算赢、钱什么时候给、结束时剩下的给谁、奖池多大、谁能玩、要不要网页）`;

/** 写、测、开一个小红包试, one step after another. */
const steps = [
  {
    name: "取开发包",
    does: (
      <>
        装好 Node.js 22 或更新的版本，运行{" "}
        <Code>npx degit LeUKi/hb/kit 我的红包</Code>，进到目录里运行{" "}
        <Code>npm install</Code>。里面有模板、
        <OutLink href={`${KIT_URL}/examples`} label="能照着改的例子" />
        和模拟器。
      </>
    ),
  },
  {
    name: "写判定器",
    does: (
      <>
        把上面定好的写成 judge.js，再把 tests.json（测试）和
        simulate.json（几个人怎么玩一局）换成这个玩法的。能写代码的看
        <HelpLink to="/help/code">开发文档</HelpLink>；让 AI 写的，把下面
        <HelpLink to="/help/start#ai">给 AI 的说明</HelpLink>
        整段给它。
      </>
    ),
  },
  {
    name: "测试",
    does: (
      <>
        <Code>npm test</Code> 跑测试，<Code>npm run simulate</Code> 照
        simulate.json 让几个人走一遍，看钱怎么发出去，<Code>npm run check</Code>{" "}
        照网站的规则查一遍。带网页的用 <Code>npm run page</Code>{" "}
        在模拟器里点着玩。
      </>
    ),
  },
  {
    name: "部署",
    does: (
      <>
        到判定器广场点<HelpLink to="/judges/new">“自己写一个”</HelpLink>
        ，贴上 judge.js 和 tests.json。测试全过，就能用它发红包。
      </>
    ),
  },
  {
    name: "开一个小红包试",
    does: "奖池小一点、截止时间短一点，和朋友从参加到发钱走完一遍。结束时才分钱的玩法，要等到它真的结束。没问题了再发大的。",
  },
] as const;

const row = "grid gap-1 border-line border-b py-3 text-sm last:border-b-0";

const docs = [
  {
    to: "/help/code",
    label: "代码判定红包 · 开发文档",
    note: "每个函数收到什么、返回什么，能用的模块，测试的写法",
  },
  {
    to: "/help/page",
    label: "附带网页 · 接入说明",
    note: "把自己的网站嵌进红包页、沿用网站的登录、接入 SDK",
  },
] as const;

const kitDocs = [
  {
    href: KIT_AGENTS_PAGE_URL,
    label: "开发包的完整说明 AGENTS.md ↗",
    note: "每种做法的写法，也是给 AI 读的",
  },
  { href: KIT_URL, label: "本地开发包 ↗", note: "模板、测试命令和模拟器" },
] as const;

const docRow =
  "grid gap-0.5 border-line border-b py-2.5 text-sm last:border-b-0";

export function HelpStartView() {
  return (
    <HelpFrame>
      <PageHeader
        back={{ label: "帮助", href: "/help" }}
        title="做一个玩法"
        description={
          <>
            先想玩法，再想红包从开放到发钱的每一步做什么，按需要挑能力，最后才写代码。不想写代码的话，去
            <Link to="/judges" className={linkClass}>
              判定器广场
            </Link>
            选一个现成的，填好参数就能发红包。
          </>
        }
      />
      <PageSection
        id="game"
        title="先想玩法"
        description="先别写代码，把这几件事想清楚。后面要用什么，都由它们定。"
      >
        <Panel as="ul" className="grid px-4">
          {questions.map(({ ask, decides }) => (
            <li key={ask} className={row}>
              <span className="text-ink">{ask}</span>
              <span className="text-ink-3">决定{decides}</span>
            </li>
          ))}
        </Panel>
      </PageSection>
      <PageSection
        id="life"
        title="红包的一生"
        description="用代码判定的红包都走同样几步。到了哪一步，红包站就执行判定器里对应的函数，没写的什么都不做。照着它给自己的玩法也写一遍，要写哪几个函数就定了。"
      >
        <Panel as="ul" className="grid px-4">
          {moments.map(({ when, happens, hooks, use }) => (
            <li key={when} className={row}>
              <span className="font-medium text-ink">{when}</span>
              <span className="text-ink-2">{happens}</span>
              <span className="text-ink-2">
                <Marked text={hooks} />
              </span>
              <span className="text-ink-3">
                {hooks.includes("`") && "常用来做："}
                {use}
              </span>
            </li>
          ))}
        </Panel>
        <p className="px-1 pt-2 text-sm text-ink-3">
          两个真的玩法，从头到尾是这样走的：
        </p>
        {games.map(({ name, lines }) => (
          <Panel key={name} className="grid gap-2.5 p-4 text-sm">
            <h3 className="font-medium text-ink">{name}</h3>
            <dl className="grid gap-2.5">
              {lines.map(({ when, does }) => (
                <div
                  key={when}
                  className="grid gap-0.5 @wide/window:grid-cols-[6rem_minmax(0,1fr)] @wide/window:gap-3"
                >
                  <dt className="text-ink-3">{when}</dt>
                  <dd className="text-ink-2">
                    <Marked text={does} />
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>
        ))}
      </PageSection>
      <PageSection
        id="abilities"
        title="按需要挑能力"
        description="先看想要什么效果，再看用什么。用不到的不用写。"
      >
        <Panel as="ul" className="grid px-4">
          {abilities.map(({ effect, use, know, example }) => (
            <li key={effect} className={row}>
              <span className="font-medium text-ink">{effect}</span>
              <span className="text-ink-2">
                <Marked text={use} />
              </span>
              <span className="text-ink-3">
                <Marked text={know} />
              </span>
              {example && (
                <span className="text-ink-3">
                  例子：
                  <OutLink
                    href={`${KIT_URL}/examples/${example}`}
                    label={example}
                  />
                </span>
              )}
            </li>
          ))}
        </Panel>
      </PageSection>
      <PageSection id="ways" title="选一种做法" description={approachLead}>
        <Panel as="ul" className="grid px-4">
          {approaches.map((way) => (
            <li key={way.name} className={row}>
              <span className="font-medium text-ink">{way.name}</span>
              <span className="text-ink-2">
                <Marked text={way.need} />
              </span>
              <span className="text-ink-3">
                要写的：
                <Marked text={way.write} />
              </span>
              <span className="text-ink-3">谁出费用：{way.cost}</span>
              <span className="text-ink-3">
                接着读：
                <Reading text={way.read} />
              </span>
            </li>
          ))}
        </Panel>
      </PageSection>
      <PageSection id="build" title="写、测、开一个小红包试">
        <Panel as="ul" className="grid px-4">
          {steps.map(({ name, does }, index) => (
            <li key={name} className={row}>
              <span className="font-medium text-ink">
                {index + 1}. {name}
              </span>
              <span className="text-ink-2">{does}</span>
            </li>
          ))}
        </Panel>
      </PageSection>
      <PageSection
        id="ai"
        title="给 AI 的说明"
        description="整段复制给 AI，把最后一行换成你的玩法。它会先把玩法问清楚，再选做法、写代码。"
      >
        <Block label="提示词" code={aiPrompt(window.location.origin)} wrap />
      </PageSection>
      <HelpChapters chapters={startFaq} />
      <PageSection id="docs" title="详细文档">
        <Panel as="ul" className="grid px-4">
          {docs.map((doc) => (
            <li key={doc.to} className={docRow}>
              <Link to={doc.to} className={linkClass}>
                {doc.label}
              </Link>
              <span className="text-ink-2">{doc.note}</span>
            </li>
          ))}
          {kitDocs.map((doc) => (
            <li key={doc.href} className={docRow}>
              <a
                href={doc.href}
                target="_blank"
                rel="noreferrer"
                className={linkClass}
              >
                {doc.label}
              </a>
              <span className="text-ink-2">{doc.note}</span>
            </li>
          ))}
        </Panel>
      </PageSection>
    </HelpFrame>
  );
}
