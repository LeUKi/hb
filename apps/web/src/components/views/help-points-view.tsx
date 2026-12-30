import { PAYMENT_RESEND_MINUTES, POINTS_LIMITS } from "@hb/contracts";
import { Link } from "@tanstack/react-router";
import { HelpChapters, HelpFrame, OwnerLink } from "../help/help-doc";
import { pointsFaq } from "../help/points-faq";
import { PageHeader, PageSection, Panel } from "../page/page";
import { Code } from "../ui/code";
import { Block, Fields } from "./help-api-view";

// /help/points: 三方积分's 接入说明 for an issuer (docs/third-party-points-
// design.md §3 §4 §5): the three endpoints of protocol 1, the self-test,
// and what this site does with each answer. Keep it with §3–§5 and with
// apps/api/src/points/protocol.ts and self-test.ts.

/** The example issuer, for a developer to start from. */
const EXAMPLE_URL =
  "https://github.com/LeUKi/hb/tree/main/examples/points-issuer";

const seconds = POINTS_LIMITS.timeoutMs / 1000;
const kb = POINTS_LIMITS.responseBytesMax / 1024;

const balanceAnswer = `{ "result": "ok", "account": { "id": 12345, "username": "alice" }, "available": "123400" }`;

const transferAsk = `{
  "out_trade_no": "hbp_01J…",
  "to": { "id": 67890, "username": "bob" },
  "amount": "10000",
  "remark": "红包站 · 新年快乐"
}`;

const transferAnswer = `{ "result": "ok", "trade_no": "你那边的单号", "amount": "10000", "to": { "id": 67890 } }`;

const queryAnswer = `{ "result": "ok", "trade_no": "你那边的单号", "amount": "10000", "to": { "id": 67890 } }
{ "result": "not_found" }`;

/** 发放's answers (§3): each but ok guarantees no order was made. */
const transferResults = [
  ["ok", "转好了。同一个 out_trade_no 再来，回同一笔，不能再转一次"],
  ["insufficient", "余额不够"],
  ["no_recipient", "找不到收款人：对方在你那边没有账户"],
  ["not_allowed", "你的规则不允许（比如这个人被限制）"],
  ["key_invalid", "密钥无效或已收回"],
  ["bad_request", "参数不对（比如数量不是最小单位的整数倍）"],
  ["conflict", "这个单号用过，但收款人或数量不一样"],
] as const;

/** 接口测试 (§4), in order. */
const selfTest = [
  ["1", "用一把错的密钥查余额", "key_invalid"],
  ["2", "用测试密钥查余额", "账户 ID、用户名、可用，格式对"],
  ["3", "查一个从没发过的单号", "not_found"],
  ["4", "给测试收款人发 1 个最小单位", "ok，带你那边的单号"],
  ["5", "查这一笔", "ok，数量、收款人、单号都一致"],
  ["6", "同一个单号原样再发", "ok，还是同一个单号（不能转两次）"],
  ["7", "再查余额", "正好少了 1 个最小单位"],
  ["8", "同一个单号换个数量再发", "conflict"],
  ["9", "发给一个不存在的 ID，再查这一笔", "先 no_recipient，再 not_found"],
  [
    "10",
    "发 9,007,199,254,740,991 分，再查这一笔",
    "先 insufficient 或 bad_request，再 not_found",
  ],
  ["11", "最小单位大于 0.01 时，发最小单位加 0.01", "bad_request"],
] as const;

/** What this site does with each answer (§5). */
const handling = [
  ["ok", "已发放，领取者看到你写的到账说明"],
  [
    "insufficient、key_invalid",
    "这一份发放失败，红包立即结束，红包作者看到你写的提醒；这个红包还没发的不再调用你，没拿到回复的仍会来查单",
  ],
  [
    "no_recipient",
    `领取者看到你写的说明和 ${PAYMENT_RESEND_MINUTES} 分钟倒计时，开户后可以重新发送一次；逾期算发放失败`,
  ],
  ["not_allowed", "这一份发放失败，领取者看到你写的一句话"],
  [
    "bad_request、conflict",
    "这一份发放失败，记入站长后台的异常：你的实现有问题",
  ],
  [
    "没拿到回复",
    `先查单：ok 就算已发放，not_found 就用原单号重发；最多重发 3 次（1、5、30 分钟后），之后查单确认没有这笔才算发放失败，查不通，或者查单时回 key_invalid，就标“结果不明”，等站长处理。红包已经因为余额不够、密钥无效或积分下架提前结束的，只查单，不再重发`,
  ],
] as const;

const aiPrompt = (
  origin: string,
) => `我要把自己网站的积分接进“lafish的红包站”（${origin}）的三方积分：别人发红包时，积分从红包作者在我网站的账户里扣，领到的直接进领取者在我网站的账户。请帮我在我的网站上实现红包站要的三个接口。

说明文档：${origin}/help/points （网页要用浏览器打开，直接抓取读不到内容；下面是要点）

1. 我提供一个接口地址（https，比如 https://我的网站/hb），三个接口都在它下面：POST /balance、/transfer、/query。请求和回复都是 JSON（UTF-8）。
2. 请求头：Authorization: Bearer <密钥>、Content-Type: application/json、Hb-Points-Protocol: 1。密钥是我网站发给用户的，一个用户一把（或几把），能随时收回；红包站用红包作者自己的密钥，从红包作者的账户扣。
3. 红包站只看回复 JSON 里的 result，不看 HTTP 状态码。${seconds} 秒内回复，不超过 ${kb} KB，不跳转（3xx）。
4. 人一律按 LINUX DO 数字 ID 认，用户名只用来显示。我网站的用户要绑定 LINUX DO 数字 ID。
5. 数量一律是“整数分”的字符串（"10000" 是 100 积分）。我的积分最小单位是多少（比如整数积分就是 100 分），红包站发的每一笔都是它的整数倍；不是整数倍的回 bad_request。
6. POST /balance，请求体 {}：回 { "result": "ok", "account": { "id": LINUX DO 数字 ID, "username" }, "available": "可用，整数分" }；密钥不对回 { "result": "key_invalid" }。
7. POST /transfer，请求体 { "out_trade_no", "to": { "id", "username" }, "amount", "remark" }（out_trade_no 最多 ${POINTS_LIMITS.outTradeNoMax} 个字符，只有字母、数字、_、-；remark 最多 ${POINTS_LIMITS.remarkMax} 个字，是“红包站 · 红包标题”）：
   - 转好了回 { "result": "ok", "trade_no": 我的单号, "amount", "to": { "id" } }；
   - 同一个 out_trade_no 再来：收款人和数量一样，回同一笔 ok，绝不再转；不一样回 conflict。单号在我整个网站里只能用一次，不按账户分开记，换一个账户拿同一个单号来也一样；
   - 其他结果：insufficient（余额不够）、no_recipient（收款人在我这边没有账户）、not_allowed（我的规则不允许）、key_invalid、bad_request、conflict。除了 ok，其他回复都必须保证没有建单、没有转。
   - 扣款、入账和记单号在一个事务里做，同一个单号不能被并发转两次。
8. POST /query，请求体 { "out_trade_no" }：有这笔回 { "result": "ok", "trade_no", "amount", "to": { "id" } }，没有回 { "result": "not_found" }，密钥不对回 key_invalid。只查这把密钥的账户发出的单；同一个账户换了新密钥，也要查得到旧密钥发出的。
9. 写完以后在红包站的设置页跑“接口测试”（11 步，真实花掉 1 个最小单位），全部通过才能提交审核。
10. 还要做：让用户在我的网站上生成、查看、收回给红包站用的密钥；告诉用户怎么拿到密钥（这段说明我会写进红包站的设置页）。

我的网站：（在这里写技术栈、积分怎么存、用户怎么绑定 LINUX DO）`;

const text = "grid gap-2 px-4 py-3 text-sm leading-6 text-ink-2";

export function HelpPointsView() {
  const origin = window.location.origin;
  return (
    <HelpFrame>
      <PageHeader
        back={{ label: "帮助", href: "/help" }}
        title="三方积分 · 接入说明"
        description="让大家用你网站的积分发红包：做好三个接口，通过接口测试，站长审核通过后，大家发红包时就能选它。红包里的积分从红包作者在你网站的账户转出，领到的直接进领取者在你网站的账户。红包站不保管、不兑换这些积分。"
      />
      <HelpChapters chapters={pointsFaq} />
      <PageSection
        id="ai"
        title="给 AI 的说明"
        description="整段复制给聊天 AI，把最后一行换成你网站的情况，让它照着写。"
      >
        <Block label="提示词" code={aiPrompt(origin)} wrap />
      </PageSection>
      <PageSection id="steps" title="1. 怎么接进来">
        <Panel className={text}>
          <p>
            要先开通🐟额 PLUS，每人最多同时接入 {POINTS_LIMITS.systemsPerOwner}{" "}
            种。还没开通的，可以在社区
            <OwnerLink />
            ，说说你的网站和积分，正常的请求都会收到开通邀请。
          </p>
          <ol className="grid list-decimal gap-1 pl-5">
            <li>
              在你的网站上实现下面三个接口，让用户能生成给红包站用的密钥。
            </li>
            <li>
              在
              <Link
                to="/points"
                className="mx-1 text-accent-ink underline underline-offset-2"
              >
                三方积分
              </Link>
              点“添加积分”：填名称、单位、最小单位、接口地址和各处的说明文字，每一项旁边能看到它在红包站上的样子。
            </li>
            <li>用一把测试密钥跑接口测试（第 6 节），全部通过。</li>
            <li>提交审核。站长通过后上线，大家发红包时就能选它。</li>
          </ol>
          <p>
            说明文字改了马上生效；改接口地址或最小单位要先暂停，再重新测试、审核。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="rules" title="2. 共同的规则">
        <Fields
          items={[
            {
              name: "地址",
              note: (
                <>
                  一个 https 接口地址（比如{" "}
                  <Code>https://stars.example.com/hb</Code>
                  ），三个接口都在它下面。不能是 IP 或
                  localhost。它的域名会写在红包皮的提示里和领取按钮下面。
                </>
              ),
            },
            {
              name: "请求",
              note: (
                <>
                  都是 <Code>POST</Code>，JSON（UTF-8）；请求头{" "}
                  <Code>Authorization: Bearer 密钥</Code>、
                  <Code>Content-Type: application/json</Code>、
                  <Code>Hb-Points-Protocol: 1</Code>。
                </>
              ),
            },
            {
              name: "回复",
              note: (
                <>
                  只看回复 JSON 里的 <Code>result</Code>，不看 HTTP 状态码。
                  {seconds} 秒内回复、不超过 {kb}{" "}
                  KB、不跳转；做不到的都算“没拿到回复”。
                </>
              ),
            },
            {
              name: "人",
              note: "一律按 LINUX DO 数字 ID 认；用户名只用来显示和记录。你的用户要绑定 LINUX DO 数字 ID。",
            },
            {
              name: "数量",
              note: (
                <>
                  一律是“整数分”的字符串：<Code>"10000"</Code> 是 100
                  积分。红包站发的每一笔都是你填的最小单位的整数倍（整数积分就是
                  100 分）；你那边可以按自己的单位换算。
                </>
              ),
            },
            {
              name: "单号",
              note: (
                <>
                  红包站的 <Code>out_trade_no</Code>：最多{" "}
                  {POINTS_LIMITS.outTradeNoMax} 个字符，只有字母、数字、
                  <Code>_</Code>、<Code>-</Code>。
                </>
              ),
            },
          ]}
        />
      </PageSection>
      <PageSection
        id="balance"
        title="3. 查余额"
        description="返回这把密钥对应的账户和可用余额。红包作者填密钥、开放红包时，以及限时开奖的红包开奖前，红包站都会来查。"
      >
        <Block
          label="POST {接口地址}/balance，请求体 {}"
          code={balanceAnswer}
          lang="json"
          wrap
        />
        <Panel className={text}>
          <p>
            <Code>account.id</Code> 是这把密钥的账户的 LINUX DO 数字
            ID；红包作者填密钥时看到“将从 @用户名 的账户扣”。密钥不对回{" "}
            <Code>{`{ "result": "key_invalid" }`}</Code>。
          </p>
        </Panel>
      </PageSection>
      <PageSection
        id="transfer"
        title="4. 发放"
        description="有人领到时，红包站用红包作者的密钥调一次，从红包作者的账户转给领取者。"
      >
        <Block
          label="POST {接口地址}/transfer"
          code={transferAsk}
          lang="json"
          wrap
        />
        <Block label="转好了" code={transferAnswer} lang="json" wrap />
        <Fields
          items={transferResults.map(([name, note]) => ({ name, note }))}
        />
        <Panel className={text}>
          <p>
            <strong className="font-medium text-ink">
              除了 <Code>ok</Code>，其他回复都必须保证没有建单、没有转。
            </strong>
            红包站靠这一条才能当场判失败。同一个单号再来，收款人和数量一样就回同一笔{" "}
            <Code>ok</Code>，不一样回 <Code>conflict</Code>
            ：没拿到回复时红包站会用原单号重发。扣款、入账和记单号放在一个事务里。
          </p>
          <p>
            <strong className="font-medium text-ink">
              单号在你的整个网站里只能用一次，不按账户分开记。
            </strong>
            换一把密钥、换一个账户拿同一个单号来，也按上面的办，不能再转一次。
          </p>
          <p>
            <Code>remark</Code> 是“红包站 · 红包标题”，最多{" "}
            {POINTS_LIMITS.remarkMax} 个字。
          </p>
        </Panel>
      </PageSection>
      <PageSection
        id="query"
        title="5. 查单"
        description="没拿到发放的回复时，红包站先查这一笔再决定重发还是算已发放。"
      >
        <Block
          label={`POST {接口地址}/query，请求体 { "out_trade_no" }`}
          code={queryAnswer}
          lang="json"
          wrap
        />
        <Panel className={text}>
          <p>
            只查这把密钥的账户发出的单；同一个账户换了新密钥，也要查得到旧密钥发出的。密钥不对回{" "}
            <Code>key_invalid</Code>。
          </p>
        </Panel>
      </PageSection>
      <PageSection
        id="self-test"
        title="6. 接口测试"
        description="在设置页填一把测试密钥和一个测试收款人的 LINUX DO 数字 ID（可以是自己，前提是你允许自己转给自己），红包站按顺序调你的接口。一共真实花掉 1 个最小单位。"
      >
        <Fields
          items={selfTest.map(([n, ask, want]) => ({
            name: `第 ${n} 步`,
            note: `${ask}：要得到 ${want}`,
          }))}
        />
        <Panel className={text}>
          <p>
            每一步都查：https、不跳转、{seconds} 秒内、不超过 {kb} KB、JSON
            格式对。每一步发了什么、回了什么都列出来，密钥打码。测试期间测试账户不要有别的进出，不然第
            7 步对不上；两次测试至少隔 {POINTS_LIMITS.selfTestCooldownMs / 1000}{" "}
            秒。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="answers" title="7. 红包站怎么处理你的回复">
        <Fields items={handling.map(([name, note]) => ({ name, note }))} />
        <Panel className={text}>
          <p>
            连续 {POINTS_LIMITS.breakerMisses} 次没拿到回复，你的积分暂停发放{" "}
            {POINTS_LIMITS.breakerPauseMs / 60_000}{" "}
            分钟，期间来领的先拦下。红包站每秒最多调你的接口多少次，在设置页的“每秒最多调用”里设（默认{" "}
            {POINTS_LIMITS.rateDefault}，最多 {POINTS_LIMITS.rateMax}
            ），多出来的发放排队再发。
          </p>
          <p>
            开放红包时查一次余额：要够这个红包的总额，加上同一把密钥下其他红包尚未发放的部分，已经结束、还没发完的也算。领取时直接从红包作者的账户扣，没有预扣，也没有要退的。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="keys" title="8. 密钥和说明文字">
        <Panel className={text}>
          <p>
            密钥是你的网站发给用户的。谁能用你的积分发红包、一次最多发多少，都由你决定：不想让谁发，就不给对方密钥，或者在发放时回{" "}
            <Code>not_allowed</Code>。收回密钥以后，用它开放的红包下一次发放会回{" "}
            <Code>key_invalid</Code>
            ，红包随即结束；还没拿到回复的那几笔也查不了，会标“结果不明”，等站长处理。红包站加密保存密钥，只用来调你的接口。
          </p>
          <p>
            红包作者换密钥时，如果还有发放没拿到回复或结果不明，只能换成同一个账户的（按{" "}
            <Code>account.id</Code> 认），因为别的账户查不到那几笔。
          </p>
          <p>
            这些说明文字由你写，在设置页每一项旁边能看到它在红包站上的样子：介绍、怎么拿到密钥（支持
            Markdown
            和链接，不显示图片）、领取者还没开户时（告诉对方怎么开户）、到账后、不让发给领取者时，以及余额不够、密钥失效时给红包作者的说明。改过的说明文字站长能看到改动记录。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="records" title="9. 发放记录">
        <Panel className={text}>
          <p>
            上线以后，在“我添加的积分”或详情页点“发放记录”。最上面是今天和近 7
            天的合计，和近 14
            天每天的发放笔数，下面分四页：“要留意的”是结果不明的、在等领取者开户的、近
            7
            天发放失败的，可以按原因筛选；“按红包”列出用你的积分发的红包，每个写着已发放、处理中、发放失败各几笔，点进去才是这个红包的每一笔；“红包作者”是用你的积分发红包的人，每人发了几个、发出多少、密钥是否还有效，近
            7
            天发得多的在前；“调用记录”默认只列出错的调用：你回了什么，或者为什么没拿到回复。
          </p>
          <p>
            要找某一笔，在搜索框里输入领取者的用户名或 LINUX DO
            ID，或者本站单号、你的单号。点开一笔，写着发生了什么、还会不会再发。对账、查问题都从这里开始。
          </p>
        </Panel>
      </PageSection>
      <PageSection id="example" title="10. 示例发行方">
        <Panel className={text}>
          <p>
            一个最小的实现：三个接口加一个开户、发密钥的演示页，账本放在
            Cloudflare Durable Object 的 SQLite
            里。可以照着改，也可以先部署一份跑通接口测试，看清每一步。
          </p>
          <p>
            <a
              href={EXAMPLE_URL}
              target="_blank"
              rel="noreferrer"
              className="text-accent-ink underline underline-offset-2"
            >
              examples/points-issuer ↗
            </a>
          </p>
        </Panel>
      </PageSection>
    </HelpFrame>
  );
}
