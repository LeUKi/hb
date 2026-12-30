import {
  PERSONAL_TOKEN_LIMITS,
  PERSONAL_TOKEN_PREFIX,
  PERSONAL_TOKEN_RATE_LIMITS,
} from "@hb/contracts";
import { Link } from "@tanstack/react-router";
import { HelpFrame } from "../help/help-doc";
import { PageHeader, PageSection, Panel } from "../page/page";
import { Code } from "../ui/code";
import { Block, Fields } from "./help-api-view";

// /help/token: 个人令牌 (docs/personal-token-design.md §3, §4, §8) in words,
// for someone writing a script or a client for their own account. Keep it
// with the design doc when either changes.

const endpoints = [
  ["GET /session", "我是谁"],
  ["GET /me/claims", "我领到的"],
  ["GET /me/claims/{id}", "一笔领取的详情"],
  [
    "GET /me/participations",
    "我参与的（限时开奖的报名等）；带上 ?played=1，也列出玩过、没有领取记录的代码判定红包",
  ],
  ["GET /me/activities", "我发的"],
  ["GET /me/history-summary", "发了多少、领了多少"],
  ["GET /me/balance", "我的🐟额，数量是整数，单位是分（0.01）"],
  ["GET /discovery/activities", "红包广场"],
  ["GET /activities/{id}", "一个红包"],
  ["GET /activities/{id}/claim", "我在这个红包领到的"],
  ["GET /activities/{id}/registration", "我在这个红包的报名"],
  ["GET /activities/{id}/participation", "我在这个红包的领取和报名"],
  ["GET /activities/{id}/judgments", "我在这个代码判定红包的提交"],
  ["POST /activities/{id}/claim", "领取"],
  ["POST /redemptions/discover", "口令兑换：只找，不领"],
  ["POST /redemptions", "口令兑换：找到一个就领"],
  ["GET /redemptions/{id}", "口令兑换的结果"],
  [
    "POST /activities/{id}/page-identity",
    "拿附带网页的身份令牌：请求体 {}，可以带网页给的 nonce；和 hb.identity() 拿到的一样",
  ],
  [
    "GET /people?username={用户名}",
    "按用户名找来过本站的人：数字 ID（linuxDoId）、昵称、头像；没来过时 person 是 null",
  ],
  [
    "GET /people/batch?username={用户名}",
    "一次找多个，重复写 username，最多 100 个；没来过的不在 people 里",
  ],
] as const;

const judgeEndpoints = [
  ["GET /me/judges", "我的判定器"],
  ["GET /me/judges/{id}", "一个判定器和它的版本"],
  ["GET /me/judges/{id}/versions/{n}", "一版的代码和测试"],
  ["GET /judges/{id}", "判定器页，自己的没进广场也能看"],
  ["GET /judges/{id}/versions/{n}", "判定器页上一版的代码"],
  ["GET /judges/{id}/activities", "用它的红包"],
  ["POST /judge/check", "部署并跑测试"],
  ["POST /me/judges/{id}/versions/{n}/check", "检查填的参数"],
  ["POST /me/judges/{id}/versions/{n}/fill", "填参数时自动检查"],
  ["POST /me/judges/{id}/versions/{n}/try", "试一试，不发钱、不留记录"],
  ["POST /me/judges/{id}/versions/{n}/withdraw", "撤回没开放过红包的最新版"],
] as const;

function Endpoints({
  items,
}: {
  items: readonly (readonly [string, string])[];
}) {
  return (
    <Panel as="ul" className="grid px-4">
      {items.map(([path, use]) => (
        <li
          key={path}
          className="grid gap-x-4 gap-y-0.5 border-line border-b py-2.5 last:border-b-0 @wide/window:grid-cols-[minmax(0,1fr)_14rem]"
        >
          <span className="min-w-0 font-mono text-sm text-ink [overflow-wrap:anywhere]">
            {path}
          </span>
          <span className="text-sm text-ink-2">{use}</span>
        </li>
      ))}
    </Panel>
  );
}

const errors = [
  ["INVALID_PERSONAL_TOKEN", "401", "令牌不对、已过期或已停用"],
  [
    "PERSONAL_TOKEN_NOT_ALLOWED",
    "403",
    "这件事令牌做不了，比如新建、停用令牌，只能在网页上",
  ],
  ["PERSONAL_TOKENS_PAUSED", "403", "站长暂时停用了所有个人令牌"],
  ["TOKEN_CLAIMS_OFF", "403", "红包作者关了“允许用令牌领”"],
  ["HUMAN_CHECK_REQUIRED", "403", "这个红包要人机验证，只能在网页上领"],
  ["RATE_LIMITED", "429", "太频繁，带 Retry-After"],
  ["CLAIM_RATE_LIMITED", "429", "离上一次提交太近，带 Retry-After"],
  [
    "GLOBAL_REDEMPTION_RATE_LIMITED",
    "429",
    "口令兑换离上一次提交太近，带 Retry-After",
  ],
  ["JUDGE_RUN_BUSY", "429", "上一次测试还在跑，等它跑完再试"],
  ["JUDGE_RUN_LIMIT", "429", "今天跑测试的次数用完了，明天再来"],
  ["JUDGE_DEPLOY_LIMIT", "429", "今天的部署次数用完了，明天再来"],
] as const;

export function HelpTokenView() {
  const base = `${window.location.origin}/api`;
  const claim = `# 我是谁
curl ${base}/session \\
  -H "Authorization: Bearer ${PERSONAL_TOKEN_PREFIX}你的令牌"

# 领一个不用口令的红包
curl -X POST ${base}/activities/红包编号/claim \\
  -H "Authorization: Bearer ${PERSONAL_TOKEN_PREFIX}你的令牌" \\
  -H "Content-Type: application/json" \\
  -d '{"submissionId":"'"$(uuidgen)"'","participationMode":"direct"}'`;
  const redeem = `curl -X POST ${base}/redemptions \\
  -H "Authorization: Bearer ${PERSONAL_TOKEN_PREFIX}你的令牌" \\
  -H "Content-Type: application/json" \\
  -d '{"submissionId":"'"$(uuidgen)"'","password":"口令"}'`;
  const deploy = `jq -n --rawfile code judge.js --rawfile tests tests.json \\
  '{code: $code, tests: $tests, judge: {name: "我的判定器"}}' |
curl -X POST ${base}/judge/check \\
  -H "Authorization: Bearer ${PERSONAL_TOKEN_PREFIX}你的令牌" \\
  -H "Content-Type: application/json" -d @-`;
  const python = `import os, requests

headers = {"Authorization": f"Bearer {os.environ['HB_TOKEN']}"}
page = requests.get("${base}/me/claims", headers=headers, timeout=10).json()
for claim in page["items"]:
    print(claim["claimedAt"], claim["activity"]["title"], claim.get("amount"))`;
  return (
    <HelpFrame>
      <PageHeader
        back={{ label: "帮助", href: "/help" }}
        title="个人令牌"
        description={
          <>
            在
            <Link
              to="/me"
              hash="me-personal-tokens"
              className="text-accent-ink hover:underline"
            >
              我的
            </Link>
            新建，给你自己的脚本或客户端用。它代表你的账号，能做的是你在网页上本来就能做的一小部分。
          </>
        }
      />
      <PageSection id="auth" title="认证">
        <Fields
          items={[
            { name: "地址", note: <Code>{base}</Code> },
            {
              name: "Authorization",
              note: (
                <>
                  <Code>Bearer {PERSONAL_TOKEN_PREFIX}…</Code>
                  ，就是新建时只显示一次的那串。
                  <Code>{PERSONAL_TOKEN_PREFIX}</Code>
                  是个人令牌的开头（hb 是红包站，p
                  是个人），开放接口密钥的开头是 <Code>hbk_</Code>，两样不通用。
                </>
              ),
            },
            {
              name: "有效期",
              note: `新建时选 ${PERSONAL_TOKEN_LIMITS.lifetimeDays.join("、")} 天，到期自动失效，不能续期。同时最多 ${PERSONAL_TOKEN_LIMITS.activeMax} 个有效令牌。`,
            },
            {
              name: "只给自己用",
              note: "不开跨域：浏览器里的网页调不了，令牌也别写进网页、别交给别人。丢了就在“我的”停用它。",
            },
            {
              name: "格式",
              note: (
                <>
                  收发 JSON；出错时是{" "}
                  <Code>{'{ "error": { "code", "message" } }'}</Code>
                  。带令牌的请求不用 cookie，也不用 CSRF 令牌。
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="endpoints"
        title="接口"
        description="只有这些和下面写判定器的认令牌，别的接口不认。"
      >
        <Endpoints items={endpoints} />
        <p className="px-1 text-sm text-ink-2">
          列表一次给一页，返回里有 <Code>nextCursor</Code> 就把它放进{" "}
          <Code>cursor</Code> 读下一页。红包广场可以带 <Code>status</Code>：
          <Code>upcoming</Code> 即将开放、<Code>active</Code> 进行中、
          <Code>ended</Code> 最近结束。
        </p>
      </PageSection>
      <PageSection
        id="claim"
        title="领取"
        description="和网页上领一样：领取范围、信任等级、口令尝试间隔、每个账号的次数，都照样检查。"
      >
        <Fields
          items={[
            {
              name: "submissionId",
              note: "这一次领取的编号，你自己生成的 UUID。超时、断线后用同一个重发，不会领两次。",
            },
            {
              name: "红包编号",
              note: (
                <>
                  红包的 <Code>id</Code>，一个 UUID：红包广场和口令兑换返回的{" "}
                  <Code>items</Code> 里的 <Code>id</Code>，领取记录里的{" "}
                  <Code>activity.id</Code>
                  。只有红包链接时，把 /🧧/ 后面那串表情（链接里是 %F0… 的先做
                  URL 解码）按 Ecoji V2 解码，得到的 16 个字节就是它。
                </>
              ),
            },
            {
              name: "participationMode",
              note: (
                <>
                  <Code>direct</Code> 不用口令；<Code>password</Code>{" "}
                  带口令，再填 <Code>password</Code>；<Code>code</Code>{" "}
                  代码判定，再填 <Code>input</Code>，红包链接带 ?p=
                  的，把它的值填进 <Code>link</Code>（选填）。填哪个看{" "}
                  <Code>{"GET /activities/{id}"}</Code> 返回的{" "}
                  <Code>participationMode</Code>。
                </>
              ),
            },
          ]}
        />
        <Block label="curl" code={claim} />
        {/* 代码判定 answers judged since protocol 5 (ClaimResult in
            packages/contracts; docs/multi-prize-design.md §4.1): this page
            said rejected, which only older 红包 still give (sweep
            2026-11-21). */}
        <p className="px-1 text-sm text-ink-2">
          返回 <Code>result</Code>：<Code>claimed</Code> 领到了、
          <Code>already_claimed</Code> 已经领过、<Code>registered</Code>{" "}
          限时开奖报上名了、<Code>already_registered</Code> 已经报过名、
          <Code>incorrect</Code> 口令不对、<Code>draft</Code> 还没开放、
          <Code>ended</Code> 已经结束、<Code>archived</Code> 已归档、
          <Code>cancelled</Code> 排队时取消了。
        </p>
        <p className="px-1 text-sm text-ink-2">
          代码判定红包每判定一次都返回 <Code>judged</Code>：<Code>message</Code>{" "}
          是判定器的回复，<Code>moved.added</Code> 是这次加减的，
          <Code>moved.pending</Code> 是这次以后的待结算；这次结算了才有{" "}
          <Code>settled</Code>
          ，领到了在 <Code>settled.claim</Code>，结算 0 时是 <Code>null</Code>
          。更早开放的代码判定红包还可能返回 <Code>claimed</Code> 或{" "}
          <Code>rejected</Code>（没通过）。
        </p>
        <p className="px-1 text-sm text-ink-2">
          别人的提交和红包结束也可能给你结算，之后读{" "}
          <Code>{"GET /activities/{id}/participation"}</Code>：
          <Code>standing.pending</Code> 是待结算，<Code>standing.settled</Code>{" "}
          是有没有结算，领到的在 <Code>claim</Code>。
        </p>
        <p className="px-1 text-sm text-ink-2">
          领到的 LDC 还没轮到发放时（<Code>claim.payment.status</Code> 是{" "}
          <Code>pending</Code>），同一个接口的{" "}
          <Code>claim.payment.line.ahead</Code> 是前面还有几笔，
          <Code>1000</Code> 表示 1000 笔以上；没有 <Code>line</Code>
          ，或者它是 <Code>null</Code>，就是现在说不准。
        </p>
      </PageSection>
      <PageSection
        id="redeem"
        title="口令兑换"
        description="不知道口令是哪个红包的，就交给口令兑换：只找到一个时直接领，找到几个时返回它们，让你自己挑。"
      >
        <Block label="curl" code={redeem} />
        <p className="px-1 text-sm text-ink-2">
          返回 <Code>result</Code>：<Code>none</Code> 没找到、
          <Code>single</Code> 找到一个（领取的结果在 <Code>claimResult</Code>
          ）、<Code>multiple</Code> 找到几个（在 <Code>items</Code>
          ，再到那个红包领）。红包作者关了“允许用令牌领”的红包，带令牌找不到。
        </p>
      </PageSection>
      <PageSection
        id="judges"
        title="写判定器"
        description="在自己的编辑器里写，用命令行部署、跑测试。谁能部署、每天的次数，和网页上合在一起算。"
      >
        <Endpoints items={judgeEndpoints} />
        <Block label="curl" code={deploy} />
        <p className="px-1 text-sm text-ink-2">
          <Code>judge</Code> 填 <Code>{'{ "name" }'}</Code> 新建一个，以后填{" "}
          <Code>{'{ "id" }'}</Code> 部署新版本，编号在返回的{" "}
          <Code>check.judge.id</Code>
          。新建的是“结束后公开”，也不进判定器广场；这两样要改，到网页上改。
        </p>
        <p className="px-1 text-sm text-ink-2">
          返回的 <Code>check.passed</Code> 是测试有没有全过：没过也返回
          200、照样部署成一版，原因在 <Code>tests</Code> 和名字里带 problem
          的几项。
          <Code>check.judge.version</Code> 是第几版。
        </p>
        <p className="px-1 text-sm text-ink-2">
          “检查填的参数”“填参数时自动检查”“试一试”这三个接口的请求体是{" "}
          <Code>{'{ "params": {…}, "hongbao": { "title", "total" } }'}</Code>，
          <Code>total</Code> 是总额，单位是分；试一试再加 <Code>input</Code>
          ，就是要试的那次提交。部署、重跑测试、检查参数和试一试合起来，每人每天最多
          50 次。
        </p>
        <p className="px-1 text-sm text-ink-2">
          已经在广场里的判定器，新版本测试全过后会显示“作者正在更新，暂时用不了”，别人不能选它发新红包，到你用新版本开放一个红包为止；站长精选的不会这样，别人照样用原来那一版，等你用新版本开放一个红包后自动换过去（站长固定在某一版的不换）。部署错了可以撤回这一版。
        </p>
        <p className="px-1 text-sm text-ink-2">
          用自己的判定器发红包时，默认选测试通过的最新一版，用令牌部署的也算。令牌泄露了，先停用它，再检查判定器的版本。
        </p>
      </PageSection>
      <PageSection id="records" title="看记录">
        <Block label="Python" code={python} />
      </PageSection>
      <PageSection id="cannot" title="不能做的">
        <Panel className="grid gap-1 px-4 py-3 text-sm text-ink-2">
          <p>
            要人机验证的红包：人机验证只在本站网页上过得了，这类红包只能在网页上领。
          </p>
          <p>
            转账：用🐟额 PLUS 的
            <Link to="/help/api" className="text-accent-ink hover:underline">
              开放接口密钥
            </Link>
            。
          </p>
          <p>
            公开判定器的代码、加入判定器广场、写公告：别人会看到，只能在网页上做。
          </p>
          <p>
            发红包、加注、转出、改设置、新建和停用令牌，以及领到以后的“重新发送”和“转入🐟额”：只能在网页上做。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="rate" title="频率">
        <Panel className="grid gap-1 px-4 py-3 text-sm text-ink-2">
          <p>
            按账号算，一个账号的所有令牌合在一起，每分钟最多：读取{" "}
            {PERSONAL_TOKEN_RATE_LIMITS.read} 次，红包广场{" "}
            {PERSONAL_TOKEN_RATE_LIMITS.square} 次，领取和口令兑换合计{" "}
            {PERSONAL_TOKEN_RATE_LIMITS.claim} 次，附带网页确认身份{" "}
            {PERSONAL_TOKEN_RATE_LIMITS.identity} 次，写判定器{" "}
            {PERSONAL_TOKEN_RATE_LIMITS.judge} 次。
          </p>
          <p>
            超了返回 429，带 <Code>Retry-After</Code>
            。用了多少、被拒了几次，在“我的”看得到。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="errors" title="错误码">
        <Panel as="dl" className="grid px-4">
          {errors.map(([code, status, note]) => (
            <div
              key={code}
              className="grid gap-x-4 gap-y-0.5 border-line border-b py-2.5 last:border-b-0 @wide/window:grid-cols-[16rem_1fr]"
            >
              <dt className="font-mono text-sm text-ink">
                {code} <span className="text-ink-3">{status}</span>
              </dt>
              <dd className="text-sm text-ink-2">{note}</dd>
            </div>
          ))}
        </Panel>
        <p className="px-1 text-sm text-ink-2">
          领取本身的错误（领完了、不在领取范围里等）和网页上一样，按{" "}
          <Code>message</Code> 给人看就行。
        </p>
      </PageSection>
    </HelpFrame>
  );
}
