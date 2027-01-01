import {
  ACTIVITY_LIMITS,
  CLAIM_BLOCK_LIMITS,
  CLAIM_SCOPE_LIMITS,
  chargedShares,
  DEADLINE_MAX_DAYS,
  formatCount,
  type LimitedShareQuota,
  PAYMENT_RESEND_MINUTES,
  PAYOUT_FUNDS_WAIT_DAYS,
  SCHEDULE_MAX_LEAD_MS,
  SCHEDULE_MIN_LEAD_MS,
  SHARE_BASE_DAYS,
  TRUST_LEVEL_MAX,
  TRUST_LEVEL_MIN,
} from "@hb/contracts";
import { useSessionUser } from "../../lib/session";
import { useShareQuota } from "../../lib/share-quota";
import { Code } from "../ui/code";
import {
  type HelpChapter,
  HelpDoc,
  HelpLink,
  type HelpQuestion,
  OwnerLink,
  topupOpenFor,
} from "./help-doc";

// 发红包 (docs/help-center-design.md §4.2).

const DAY_MS = 86_400_000;
const SCHEDULE_MIN_MINUTES = SCHEDULE_MIN_LEAD_MS / 60_000;
const SCHEDULE_MAX_DAYS = SCHEDULE_MAX_LEAD_MS / DAY_MS;

/** A label in a list of named items (as q-modes in claim-help). */
function Label({ children }: { children: string }) {
  return <b className="font-medium text-ink">{children}</b>;
}

/**
 * 一周能发多少份 (docs/send-quota-design.md §5), with one's own numbers:
 * only for someone whose 份 are limited, while 限制发放份数 is on.
 */
const weekQuestion = (quota: LimitedShareQuota): HelpQuestion => ({
  id: "q-week-shares",
  q: "一周能发多少份？",
  a: (
    <>
      <p>
        每周 {formatCount(quota.weekly)} 份，每周一 0:00（北京时间）重置，在
        <HelpLink to="/me">账号资料</HelpLink>
        能看到还剩多少。限时开奖按中奖名额算，代码判定红包不算份数。
      </p>
      <ul className="grid gap-1.5">
        <li>
          <Label>截止时间</Label>：开放超过 {SHARE_BASE_DAYS} 天的，份数按天数 ÷{" "}
          {SHARE_BASE_DAYS} 算得更多：100 份开放 30 天，算{" "}
          {formatCount(chargedShares(100, 30 * DAY_MS))} 份。
        </li>
        <li>
          <Label>没领完的</Label>
          ：红包结束后退回来，只退回开放的那一周，那一周过了就不退。
        </li>
        <li>
          <Label>定时开放</Label>
          ：定时的时候就占开放那一周的份数，取消定时退回。
        </li>
        <li>
          <Label>加名额</Label>：加注加出来的份数，算加注的人自己的。
        </li>
        {quota.offers && (
          <li>
            <Label>额度包</Label>：用🐟额另外买的份数，每周的用完才会用到，买后{" "}
            {quota.offers.days} 天有效，到期没用完的作废。
          </li>
        )}
      </ul>
    </>
  ),
});

export const sendChaptersOf = (
  quota: LimitedShareQuota | undefined,
  topupOpen: boolean,
): HelpChapter[] => [
  {
    id: "before",
    title: "开始之前",
    questions: [
      // source: docs/redesign/07-pages.md §5 (发多少), docs/balance-design.md §14, docs/third-party-points-design.md §8
      {
        id: "q-before-send",
        q: "发红包要先做什么？",
        a: (
          <>
            <p>先定从哪发，三种来源选一种：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>LDC 商户</Label>
                ：从你的 Credit 账户付。先在 Credit 站建一个“集市应用”，把它的
                Client ID 和密钥填到
                <HelpLink to="/merchant">LDC 商户配置</HelpLink>
                ，红包站才能替你付款。不用写代码，照
                <HelpLink to="/help/send#q-merchant">
                  LDC 商户配置怎么填
                </HelpLink>
                一步步做就行。也不用预先付款：每次有人领取，才从这里付给对方。
              </li>
              <li>
                <Label>🐟额</Label>
                ：用你存在红包站里的余额发，不用配置商户。
                {topupOpen ? (
                  <>
                    不够时，先在<HelpLink to="/balance">🐟额</HelpLink>
                    页转入。
                  </>
                ) : (
                  "还没有🐟额的，表单里可能看不到这一项，用 LDC 商户发就行。"
                )}
                见<HelpLink to="/help/fish#q-what">🐟额是什么</HelpLink>。
              </li>
              <li>
                <Label>三方积分</Label>
                ：用别的网站的积分发，要先填你在那个网站的密钥，见
                <HelpLink to="/help/send#q-send-points">
                  怎么用三方积分发红包
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              然后在<HelpLink to="/new">发红包</HelpLink>
              里一步一步填。没配好也能先存草稿，开放时才要求配好。
            </p>
            <p>
              想发小游戏红包，从挑一个判定器开始，见
              <HelpLink to="/help/send#q-use-judge">
                能用别人写的小游戏发红包吗
              </HelpLink>
              。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/merchant-guide.tsx, docs/redesign/07-pages.md §9
      {
        id: "q-merchant",
        q: "LDC 商户配置怎么填？",
        a: (
          <>
            <p>
              打开 Credit 站的集市应用页（
              <a
                href="https://credit.linux.do/merchant"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-accent-ink hover:underline"
              >
                credit.linux.do/merchant ↗
              </a>
              ），点“创建应用”：应用名称随意填写，应用主页 URL 和通知 URL 都填{" "}
              <Code>http://localhost:3000/</Code>
              ，其余几项留空。本站不用这两个地址。
            </p>
            <p>
              建好后，把“API 配置”里的 Client ID 填到
              <HelpLink to="/merchant">LDC 商户配置</HelpLink>
              的“Client ID”，Client Secret
              填到“商户密钥”。保存后本站自动检查密钥，检查通过才能开放红包。页面上的“怎么填”有截图。
            </p>
          </>
        ),
      },
      // source: docs/balance-design.md §14, apps/web/src/components/hongbao-form/fields.tsx (fundingNote)
      {
        id: "q-fund-source",
        q: "从🐟额发和从商户发有什么不同？",
        a: (
          <>
            <ul className="grid gap-1.5">
              <li>
                <Label>LDC 商户</Label>
                ：每有人领取，从你的集市应用直接付给对方。经过 Credit
                站：领取者要有 Credit 账户（没有的，见
                <HelpLink to="/help/send#q-no-credit-claimant">
                  领取者没有 Credit 账户怎么办
                </HelpLink>
                ），Credit
                站会扣分发费，也占每日额度；每一笔在付款记录里能看到。
              </li>
              <li>
                <Label>🐟额</Label>
                ：开放（或定时）时从🐟额的可用里锁住总额，领到的当场存进领取者的🐟额，结束后剩下的退回可用。不经过
                Credit 站：没有分发费，不占每日额度，领取者也不需要 Credit
                账户。
              </li>
            </ul>
            <p>开放后不能再换从哪发。</p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao-form/fields.tsx (fundingNote), docs/balance-design.md §14, docs/redesign/07-pages.md §9
      {
        id: "q-fees",
        q: "要手续费吗？",
        a: (
          <p>
            红包站不另外收费。从 LDC 商户发的，领取者到账时，Credit 站会按你在
            Credit
            站的等级扣分发费（4%–15%），从领取者收到的里面扣：你付出的不变，对方收到的比红包上写的少一点。从🐟额发的不经过
            Credit 站，没有分发费。
          </p>
        ),
      },
      // source: apps/web/src/components/hongbao-form/fields.tsx (DAILY_LIMIT_FLOOR hint), apps/api/src/judge/opening.ts, apps/api/src/activities/schedule.ts, docs/third-party-points-design.md §5
      {
        id: "q-daily-limit",
        q: "每天最多能发多少？",
        a: (
          <ul className="grid gap-1.5">
            <li>
              <Label>LDC 商户</Label>：Credit 站每天最多能发 800–2,000
              LDC（按你在 Credit 站的等级）。总额超过 800 LDC
              时表单会提醒，超出的部分可能顺延到第二天发放，见
              <HelpLink to="/help/send#q-daily-quota">每日额度用完了</HelpLink>
              。每人最多拿 800 LDC；你的等级能发更多时，打开“单份可以超过 800
              LDC”，每人最多 2,000 LDC。超过 800
              的一份当天额度不够时，第二天再试一次，还发不出就发放失败。
            </li>
            <li>
              <Label>🐟额</Label>：不占 Credit
              站的额度，能发多少看🐟额里的可用。
            </li>
            <li>
              <Label>三方积分</Label>：看你在那个网站的余额。
            </li>
            <li>
              <Label>代码判定红包</Label>
              ：每人每天能开放的个数有上限，按北京时间算一天。页面上不显示还剩几个，用完时会提示，草稿会留着，第二天再开放。定时开放的算在到点那天，那天用完了会退回草稿。
            </li>
          </ul>
        ),
      },
      ...(quota ? [weekQuestion(quota)] : []),
    ],
  },
  {
    id: "modes",
    title: "选玩法",
    questions: [
      // source: apps/web/src/components/hongbao-form/fields.tsx (modeOptions), apps/web/src/lib/hongbao-text.ts (splitNames), docs/redesign/07-pages.md §5
      {
        id: "q-pick-mode",
        q: "五种玩法怎么选？",
        a: (
          <>
            <ul className="grid gap-1.5">
              <li>
                <Label>拼手气</Label>
                ：总额随机分成几份。“分法”可以选微信同款（金额差距较大）或支付宝同款（金额比较接近）。
              </li>
              <li>
                <Label>固定均分</Label>：每人金额一样。
              </li>
              <li>
                <Label>自定义金额</Label>
                ：一行一份，自己定每份多少，按顺序或随机发出。
              </li>
              <li>
                <Label>限时开奖</Label>：大家先报名，到时间统一抽奖。
              </li>
              <li>
                <Label>代码判定</Label>
                ：小游戏红包用这种。挑一个判定器，由它决定谁领多少。有的点一下就参加，有的在网页里玩，有的能玩好几天、到时间自动公布结果。只能在红包页领。怎么挑，见
                <HelpLink to="/help/send#q-use-judge">
                  能用别人写的小游戏发红包吗
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              除了代码判定，每种都能选要口令（知道口令的人才能领）或无需口令（打开红包页就能领，限时开奖是报名）。
            </p>
          </>
        ),
      },
      // source: docs/play-again-design.md §2.2, §8; apps/web/src/components/hongbao-form/form-state.ts (copyFormOf)
      {
        id: "q-again",
        q: "怎么再发一个同样的？",
        a: (
          <>
            <p>
              打开你发过的红包，正文最后有一行“再发一个同样的”，点“再发一个”。发红包表单会照这个红包填好，从哪发也照旧；口令和指定的截止时刻要重新填。
            </p>
            <p>
              代码判定红包会用这个判定器现在能用的最新一版，不一定是上次那一版，见
              <HelpLink to="/help/send#q-judge-version">
                我的红包用哪一版
              </HelpLink>
              。参数里的时间、密钥和结束后公开的参数要重新填。
            </p>
          </>
        ),
      },
    ],
  },
  {
    id: "games",
    title: "发小游戏红包",
    description:
      "小游戏红包就是代码判定红包：挑一个判定器，由这段代码决定谁领多少。",
    questions: [
      // source: docs/judge-square-design.md §6, §7, §8, §17; docs/judge-wake-design.md §7.2; apps/web/src/components/judges/square-card.tsx (waitingWords); apps/web/src/components/hongbao-form/params-page.tsx
      {
        id: "q-use-judge",
        q: "能用别人写的小游戏发红包吗？",
        a: (
          <>
            <p>
              能，不用写代码。小游戏由判定器决定谁领多少，你挑一个现成的判定器就行。从头到尾是这几步：
            </p>
            <ol className="grid list-decimal gap-1 pl-5">
              <li>
                定好从哪发，见
                <HelpLink to="/help/send#q-before-send">
                  发红包要先做什么
                </HelpLink>
                。
              </li>
              <li>
                在<HelpLink to="/judges">判定器广场</HelpLink>
                挑一个，点“查看”，看它怎么玩、要不要联网，见
                <HelpLink to="/help/send#q-game-setup">
                  发之前要看清什么
                </HelpLink>
                。标着“精选”的，是站长挑选或改进过的。
              </li>
              <li>
                点“用它发红包”，玩法和判定器会自动选好。再填发多少、参数和标题，能玩多久在“更多设置”的“截止时间”里定。填好后点“保存并开放”，红包就发出去了。
              </li>
              <li>
                第一次用的，先发一个小的，自己玩一遍，没问题了再发正式的。
              </li>
              <li>
                点红包页右上角的“分享”，把红包发到帖子里，见
                <HelpLink to="/help/send#q-share">怎么分享</HelpLink>
                。谁赢了，见
                <HelpLink to="/help/send#q-records">怎么看谁赢了</HelpLink>。
              </li>
            </ol>
            <p>
              写着下面两句的暂时选不了，要等判定器的作者处理，你可以先换一个：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>“作者正在更新，暂时用不了”</Label>
                ：原来那一版是按旧规则写的，不能再用了；作者换了新版，自己还没用新版发过红包。等作者先发一个，大家就能用。
              </li>
              <li>
                <Label>“作者还没按新规则更新”</Label>
                ：等作者按现在的规则重新跑一遍测试。
              </li>
            </ul>
            <p>
              有的判定器要在作者的网页里填参数，第一次会先问你要不要打开。那个网页看得到这个红包的标题、金额、时间和你填的参数，结束后才公开的参数也看得到，比如答案。密钥和地址不在那里填，仍然在红包站填。
            </p>
            <p>
              那个网页打不开时，红包先不能开放。可以存草稿，等网页好了再来，或者换一个判定器。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/judge-public-view.tsx (参数, 联网, 版本); apps/web/src/components/judges/judge-notice.tsx; apps/web/src/components/hongbao-form/try-judge.tsx; apps/api/src/judge/hook-try.ts; apps/web/src/lib/notices.ts (watchWords.judge)
      {
        id: "q-game-setup",
        q: "发之前要看清什么？",
        a: (
          <>
            <p>先看判定器页，在判定器广场点“查看”就能打开。页面上有这几样：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>参数</Label>
                ：要你填什么，哪些结束后才公开。要填密钥的，密钥只会发给它写明的网站。
              </li>
              <li>
                <Label>附带网页</Label>
                ：写在参数下面，游戏常常就在这个网页里玩。选中判定器以后，“更多设置”的“附带网页”会自动填好。
              </li>
              <li>
                <Label>联网</Label>
                ：有这一节的，谁领多少由别人的网站决定，见
                <HelpLink to="/help/send#q-judge-network">
                  “会联网”是什么意思
                </HelpLink>
                。
              </li>
              <li>
                <Label>版本</Label>：每一版什么时候部署、开放过几个红包，见
                <HelpLink to="/help/send#q-judge-version">
                  我的红包用哪一版
                </HelpLink>
                。
              </li>
              <li>
                <Label>作者公告</Label>
                ：有的话写在最上面。标着“过时”的，作者已经不再维护。
              </li>
            </ul>
            <p>开放前再做这几件事：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>试一试</Label>
                ：填好参数，点“试一试”，随便输入一句，再点“判定”，会按现在的参数判定一次，不发奖励，也不记录。到时间才有的更新和网页里的玩法，在这里试不出来。要联网的判定器，在这里问不到那个网站，可能会显示出错，开放以后才能真的试。
              </li>
              <li>
                <Label>先发一个小的</Label>
                ：金额小一点，截止时间短一点，“领取范围”只选你自己，开放后玩一遍。你自己领到的不用付款。
              </li>
              <li>
                <Label>看要预留几条微通知</Label>
                ：有的判定器会私信大家结果，参加要先预留几条
                <HelpLink to="/help/claim#q-mini-notices">微通知</HelpLink>
                ，不够的人参加不了，条数越多，能参加的人就越少。条数由判定器定，发红包的表单里看不到。想先知道，在判定器页的“用它的红包”里点开一个正在进行的，看上面写着几条。
              </li>
            </ul>
            <p>
              小游戏红包一定会加入红包广场，谁都能看到。每人
              <HelpLink to="/help/send#q-daily-limit">
                每天能开放的个数
              </HelpLink>
              有上限，试着发的也算。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao-form/use-borrow-judge.tsx; apps/web/src/components/hongbao/code-section.tsx (联网); apps/api/src/judge/ledger.ts (poolLeft), keys.ts, backend-stops.ts; docs/judge-hooks-design.md §3
      {
        id: "q-judge-network",
        q: "判定器“会联网”“会把结果推送过来”，是什么意思？",
        a: (
          <>
            <p>
              意思是谁领多少由别人的网站决定，多半是判定器作者自己的网站。红包站没法核对它的结果对不对，它也随时能改。最坏的时候，奖池会被分光，或者谁都领不到。
            </p>
            <p>选这种判定器时会先提醒你，写明是哪个网站、用来做什么：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>把领的人提交的内容发过去</Label>
                ：有人提交时，判定器去问那个网站，再按它的回答判定。那个网站会收到提交的内容，也可能知道是谁提交的。
              </li>
              <li>
                <Label>按那个网站推送的结果判定</Label>
                ：不用等人提交，那个网站自己就能送来结果，判定器按它给人加钱、扣钱，或者让红包结束。
              </li>
            </ul>
            <p>
              它最多把这个红包的总奖池分完。你的商户和🐟额里别的钱，它动不了；没有用到它的红包，它也动不了。已经发给大家的，它收不回来。
            </p>
            <p>
              所以只在你信任判定器的作者时，才点“我知道，继续用”。拿不准就点“返回”，去判定器页看作者是谁、有没有标“精选”、用它发过的红包怎么样，或者换一个不联网的。
            </p>
            <p>
              用上以后，那个网站出了问题，只有判定器的作者和站长能停用它，发红包的人不能。先找判定器的作者，找不到再
              <OwnerLink />
              。停用以后红包还在进行，但判定器可能因为连不上它而出错，红包就会暂停领取。
            </p>
          </>
        ),
      },
      // source: packages/contracts/src/share-quota.ts (DEADLINE_MAX_DAYS); apps/web/src/components/hongbao/judge-board.tsx (下次更新); docs/judge-wake-design.md §4; docs/judge-hooks-design.md §5
      {
        id: "q-game-days",
        q: "能玩好几天吗，怎么叫大家回来？",
        a: (
          <>
            <p>
              能，红包从开放到截止最长 {DEADLINE_MAX_DAYS}{" "}
              天，在“更多设置”的“截止时间”里定。还要挑一个会到时间自动更新的判定器：到了定好的时间，它自己更新、公布结果，不用你操作，红包页上写着“下次更新”是什么时候。
            </p>
            <p>
              挑的时候看判定器的简介和“参数”，要你填每一回合时间的，就是能分几天玩的。
            </p>
            <p>
              有的判定器会叫大家回来，办法有两种。都不用你打开，也不花你的钱，用的是玩家自己预留的微通知：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>私信结果</Label>：更新以后，社区私信告诉参加的人。
              </li>
              <li>
                <Label>提醒</Label>
                ：玩家自己在附带网页上打开，到时间收到一条私信。
              </li>
            </ul>
            <p>
              想知道一个判定器会不会叫人回来，在判定器页的“用它的红包”里点开一个正在进行的：参加前写着要预留几条微通知的，就会。
            </p>
            <p>
              你自己不能给大家群发私信。可以在红包说明里请大家先去
              <HelpLink to="/help/claim#q-mini-notices">
                增加几条微通知
              </HelpLink>
              ，再把红包
              <HelpLink to="/help/send#q-share">分享</HelpLink>到帖子里。
            </p>
          </>
        ),
      },
      // source: apps/api/src/judge/version-sql.ts, square.ts (publicVersionOf); apps/web/src/components/hongbao-form/judge-picker.tsx (有第 N 版); docs/judge-square-design.md §15.3, §17, §23
      {
        id: "q-judge-version",
        q: "作者更新了判定器，我的红包用哪一版？",
        a: (
          <>
            <p>
              开放以后，判定器的代码不会变。但附带网页和判定器连的网站，做它们的人随时能改，改了以后，已经开放的红包也会跟着变。
            </p>
            <p>代码用哪一版，看红包到了哪一步：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>已经开放的</Label>
                ：一直用开放时的那一版。
              </li>
              <li>
                <Label>草稿</Label>
                ：停在存下的那一版。有新版时会写着“有第 N 版”，点“换成第 N
                版”才会换。
              </li>
              <li>
                <Label>新发的</Label>
                ：用大家现在能用的最新一版。作者刚部署的新版，要等测试全过、作者自己也用它开放过一个红包，大家才会换过去；在那以前，照旧用上一版。精选里被站长固定了版本的，不会跟着换。
              </li>
            </ul>
            <p>
              发红包时，判定器的名字旁边写着是第几版。你不能自己挑以前的版本。
            </p>
          </>
        ),
      },
      // source: docs/judge-square-design.md; docs/judge-hooks-design.md §3; apps/web/src/components/hongbao/code-section.tsx (判定器)
      {
        id: "q-borrowed-judge",
        q: "用别人的判定器，出了问题怎么办？",
        a: (
          <>
            <p>
              先看是下面哪一种，再到社区找判定器的作者。红包页的“判定器”一行写着作者的用户名。
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>很多人反复收到同一句，却没有领到</Label>
                ：在<HelpLink to="/help/send#q-records">判定记录</HelpLink>
                里能看到大家收到的回复，把那句话告诉作者。有的判定器要等红包结束后才看得到。
              </li>
              <li>
                <Label>金额变得奇怪</Label>
                ：看那一条记录是谁引起的。写着“由某网站提交”或“由某网站更新”的，是那个网站推送来的，不是玩家自己提交的。
              </li>
              <li>
                <Label>判定器一直出错</Label>
                ：红包会自动暂停领取，这时你可以提前结束，见
                <HelpLink to="/help/send#q-judge-paused">
                  红包暂停领取了怎么办
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              红包站只保证开放以后代码不变，管不到附带网页和判定器连的网站。它们改了，奖池可能被分光，也可能谁都领不到，所以只用你信任的作者的判定器。判定器连的网站出了问题，只有判定器的作者和站长能停用，见
              <HelpLink to="/help/send#q-judge-network">
                “会联网”是什么意思
              </HelpLink>
              。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/judge-records-view.tsx; apps/web/src/lib/judge-runs.ts (runLabel); apps/web/src/components/hongbao/author-tools.tsx (下载完整记录); docs/judge-records-design.md
      {
        id: "q-records",
        q: "怎么看谁赢了，判定记录怎么看？",
        a: (
          <>
            <p>
              只想看谁赢了，打开红包，点“参与名单”，“领到”里是已经领到的人和金额，谁都看得到。
            </p>
            <p>
              想看每个人怎么玩的、还有多少待结算，点“判定记录”，只有你看得到。里面分三页：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>时间线</Label>
                ：每一次参加、提交和更新，判定器怎么回复，金额变了多少。能只看加了金额、扣了金额、结算或出错的。
              </li>
              <li>
                <Label>按人</Label>
                ：每个人提交了几次，待结算或已结算多少。点一个人，能看到这个人的全部记录。
              </li>
              <li>
                <Label>按内容</Label>
                ：同样的内容合成一行，看提交了多少次，不写是谁。
              </li>
            </ul>
            <p>有的记录不是玩家自己提交的：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>定时更新</Label>
                ：到了定好的时间，判定器自己更新了红包。
              </li>
              <li>
                <Label>玩家自己的定时更新</Label>
                ：时间是给某一个人定的，到了就更新这个人的。
              </li>
              <li>
                <Label>加注后更新</Label>：有人
                <HelpLink to="/help/fish#q-raise">加注</HelpLink>
                ，也就是往这个红包里加了钱，判定器跟着更新了红包。
              </li>
              <li>
                <Label>结束时更新</Label>
                ：红包结束后、发钱以前，判定器最后算了一次。
              </li>
              <li>
                <Label>由某网站提交</Label>
                ：那个网站替这个玩家提交的，记在这个玩家名下。
              </li>
              <li>
                <Label>由某网站更新</Label>
                ：那个网站推送了结果，判定器按它更新了整个红包，可能改几个人的金额，也可能让红包结束。
              </li>
            </ul>
            <p>
              红包结束后，在红包页能点“下载完整记录”，里面是每次判定时交给判定器的数据。判定器的作者拿到它，能在自己电脑上重新判定一遍，查出哪里不对。里面有大家提交的内容，只发给判定器的作者，别贴到公开的地方。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/judge-records-view.tsx; docs/multi-prize-design.md §2; docs/judge-square-design.md §19
      {
        id: "q-complaint",
        q: "有人说赢了却没拿到钱，怎么查？",
        a: (
          <>
            <p>
              打开你发的红包，点“判定记录”，选“按人”，点那个人，看是哪一种：
            </p>
            <ul className="grid gap-1.5">
              <li>
                <Label>写着“待结算 1.20”这样的</Label>
                ：钱已经记在对方名下，还没到发的时候。判定器给对方结算，或者红包结束以后，就会付款。
              </li>
              <li>
                <Label>写着“已结算 1.20”这样的</Label>
                ：判定器这边没有问题，去看付款。从 LDC 商户发的，在
                <HelpLink to="/payments">付款记录</HelpLink>
                里找到那一笔，看它的状态，见
                <HelpLink to="/help/send#q-payment-failed">
                  待重新发送、发放异常和发放失败
                </HelpLink>
                。从🐟额发的，当场就存进了对方的🐟额；用三方积分发的，到那个网站查对方的账户。
              </li>
              <li>
                <Label>写着“待结算 0.00”或“已结算，没有领到”的</Label>
                ：看那几条记录里判定器的回复。多半是玩法的结果，比如答错了，或者到时间没操作。觉得判错了，等红包结束后点“下载完整记录”，发给判定器的作者去查。
              </li>
            </ul>
            <p>
              真的判错了，结果也改不了：红包站照判定器的结果发钱，你不能在这个红包里改金额或补发。想补给对方，可以另外发一个红包，“领取范围”只选这个人。
            </p>
          </>
        ),
      },
      // source: apps/api/src/judge/pause.ts, claims.ts (recordFailure), hook-run.ts; apps/web/src/components/hongbao/author-tools.tsx; apps/api/src/notices/templates.ts (judgePaused)
      {
        id: "q-judge-paused",
        q: "判定器出错，红包暂停领取了怎么办？",
        a: (
          <>
            <p>
              暂停以后不会自己恢复，也不能换判定器，你只能提前结束，或者等到截止时间。两种都一样：大家的待结算停在现在的数，结束时照这个数发，判定器不会再算；剩下的还是你的。
            </p>
            <p>这两种时候会暂停：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>参加或提交时出错</Label>
                ：有人参加或提交，或者判定器连的网站推送结果，连续出错 5 次。
              </li>
              <li>
                <Label>更新时出错</Label>
                ：到时间更新，或者有人加注后更新时，判定器的代码报错，一次就会暂停。超时，或者要联网的更新出错，会先自动再试几次，还不行才暂停。
              </li>
            </ul>
            <p>按这几步做：</p>
            <ol className="grid list-decimal gap-1 pl-5">
              <li>
                看出错的原因。红包页的“出错记录”写着最近几次，判定记录里选“出错”能看到全部。大家的提交在结束前保密的，要等红包结束后才看得到原因。
              </li>
              <li>
                把原因告诉判定器的作者。红包页的“判定器”一行写着作者的用户名，到社区能找到对方。
              </li>
              <li>
                在红包页的提示里点“提前结束”，到编辑页再点一次。剩下的怎么退，见
                <HelpLink to="/help/send#q-end-early">
                  怎么提前结束，剩下的怎么办
                </HelpLink>
                。
              </li>
            </ol>
            <p>作者修好了，这个红包也不会接着开，要再发一个新的。</p>
            <p>
              这和“发放暂停”不是一回事。“发放暂停”是你的 LDC 商户余额不足，见
              <HelpLink to="/help/send#q-funds-paused">
                发放暂停、余额不足是怎么回事
              </HelpLink>
              。
            </p>
          </>
        ),
      },
      // source: docs/judge-wake-design.md §5, apps/api/src/judge/sealed.ts
      {
        id: "q-sealed",
        q: "“大家的提交在结束前保密”是什么意思？",
        a: (
          <>
            <p>
              有的判定器会让大家的提交在结束前保密，比如出的价、投的票。红包结束前，红包站不给你看别人提交了什么、判定器怎么回复，判定记录里只有谁、什么时候、金额变了多少。判定器出错的原因，也要等结束后才看得到。
            </p>
            <p>结束后全都看得到，在红包页还能点“下载完整记录”。</p>
            <p>为了公平，还有几条限制：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>附带网页</Label>：只能用判定器自带的。
              </li>
              <li>
                <Label>提前结束</Label>
                ：有别人参加或提交过以后就不能，除非判定器出错、已暂停领取。你自己的提交出错，不算在暂停的次数里。
              </li>
              <li>
                <Label>人机验证</Label>：开放后只能关掉，不能打开。
              </li>
              <li>
                <Label>黑名单</Label>
                ：中途加进去的人，提交过的还能接着玩，见
                <HelpLink to="/help/send#q-blocklist">黑名单怎么设</HelpLink>。
              </li>
            </ul>
          </>
        ),
      },
      // source: docs/help-center-design.md §4.5, docs/judge-square-design.md §16.3
      {
        id: "q-own-game",
        q: "想做自己的小游戏，从哪开始？",
        a: (
          <p>
            先想玩法：玩什么、怎么算赢、要玩多久。想好以后再挑做法，代码可以让
            AI 帮你写。从想玩法到写好、测试、先发一个小的，每一步都写在
            <HelpLink to="/help/start">做玩法</HelpLink>里。
          </p>
        ),
      },
    ],
  },
  {
    id: "settings",
    title: "设置",
    questions: [
      // source: docs/claim-scope-design.md §1, §2, §5; apps/web/src/components/hongbao-form/scope-fields.tsx, apps/web/src/lib/remote-list.ts
      {
        id: "q-scope",
        q: "领取范围怎么设？",
        a: (
          <>
            <p>
              在“更多设置”的“领取范围”（限时开奖叫“报名范围”）选“限定”，再选指定的人（LINUX
              DO 用户名，最多 {CLAIM_SCOPE_LIMITS.users}{" "}
              人，可以批量导入，也能从网址读取），或者等级（Lv{TRUST_LEVEL_MIN}
              –Lv
              {TRUST_LEVEL_MAX}
              ，可以多选）。两项都选时，满足任意一项就能领。从网址读取的是一份名单文件，一行一个用户名，GitHub
              上的文件也行；只在点“读取”时读一次，以后文件改了，名单不会跟着变。
            </p>
            <p>
              开放后不能改。等级按领取者最近一次登录时的算，见
              <HelpLink to="/help/claim#q-level-stale">
                信任等级升了，为什么还是领不了
              </HelpLink>
              。你自己领也要在范围里。
            </p>
          </>
        ),
      },
      // source: docs/claim-blocklist-design.md §1, §2; apps/web/src/components/hongbao-form/blocked-fields.tsx; apps/api/src/judge/sealed.ts (staysIn)
      {
        id: "q-blocklist",
        q: "黑名单怎么设？",
        a: (
          <>
            <p>
              不想让某几个人领，在“更多设置”的“黑名单”里填对方的 LINUX DO
              用户名，最多 {CLAIM_BLOCK_LIMITS.users}{" "}
              人，可以批量导入，也能从网址读取。名单里的人就算在领取范围里，也不能领这个红包；来领的时候会知道自己在黑名单里，整份名单只有你看得到。
            </p>
            <p>
              红包结束前随时能改，保存后马上生效，已经领到的人不受影响。没来过本站的人只能按用户名拦，对方改过用户名的话，可能拦不住。
            </p>
            <p>
              代码判定红包里，有的判定器会让已经参加过的人接着玩完，中途加进黑名单也拦不住。想拦谁，最好在开放前就填好。
            </p>
          </>
        ),
      },
      // source: docs/redesign/07-pages.md §5 (更多设置 · 首页领取), apps/web/src/components/hongbao-form/settings-sheet.tsx
      {
        id: "q-home-claim",
        q: "首页领取是什么？",
        a: (
          <>
            <p>
              口令红包默认开着：在首页的输入框里输入口令，就能匹配到你的红包。
              关掉以后，口令只能在红包页输入。只把口令发给别人，对方在首页是找不到这个红包的，所以要点“分享”复制整段文案，里面带着红包的入口。这种红包还会自动加入红包广场。
            </p>
            <p>开放后不能改。代码判定红包只能在红包页领，没有这一项。</p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao-form/settings-sheet.tsx (加入红包广场), docs/scheduled-opening-design.md §7, docs/notification-design.md §3.1
      {
        id: "q-square",
        q: "加入红包广场是什么？",
        a: (
          <>
            <p>
              打开后，红包开放时出现在<HelpLink to="/square">红包广场</HelpLink>
              ，谁都能看到；定时开放的先出现在“即将开放”里。在红包广场点了“有新红包时通知我”的人，能领的会收到私信。
            </p>
            <p>
              代码判定红包和关闭了首页领取的红包一定会加入，关不掉。别的红包开放后也能打开，打开以后不能撤回。
            </p>
          </>
        ),
      },
      // source: docs/scheduled-opening-design.md §1–§5, apps/web/src/components/hongbao-form/schedule-fields.tsx
      {
        id: "q-schedule",
        q: "怎么定时开放？",
        a: (
          <>
            <p>
              在最后一步点“保存并开放”右边的箭头，选“定时开放…”，挑一个时间（最早{" "}
              {SCHEDULE_MIN_MINUTES} 分钟后，最晚 {SCHEDULE_MAX_DAYS}{" "}
              天后），再点“保存并定时”。到点自动开放；开放前拿到链接的人能看到红包，还不能领。不管是不是定时开放，红包从开放到截止最长{" "}
              {DEADLINE_MAX_DAYS} 天。
            </p>
            <p>
              定时以后能改的和开放后一样，见
              <HelpLink to="/help/send#q-edit">开放后还能改什么</HelpLink>
              ；要改别的，先在编辑页取消定时。从🐟额发的，定时的时候就锁住🐟额。到点开放不了的会退回草稿，红包页上写着原因。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao-form/settings-sheet.tsx (关联帖子)
      {
        id: "q-topic-link",
        q: "关联帖子有什么用？",
        a: "在“更多设置”的“关联帖子”填社区帖子的链接。填了以后，有人在输入框粘贴这个帖子的链接，就能找到这个红包。选填，开放后也能改。",
      },
      // source: apps/web/src/components/hongbao-form/settings-sheet.tsx (附带网页), docs/attached-page-design.md §2, docs/judge-page-design.md §11
      {
        id: "q-attached-page",
        q: "附带网页是什么？",
        a: (
          <>
            <p>
              在“更多设置”的“附带网页”填一个 https
              网页，红包页旁边会显示它（手机上在底部），比如
              题目、规则、排行榜或游戏界面。开放后到结束前，填的网址不能改；网页里的内容，做网页的人随时能改。
            </p>
            <p>
              想在红包说明里放一个打开它的按钮，照这个样子写：{" "}
              <Code>[点这里开始玩](#附带网页)</Code>
              。方括号里换成你想显示的字，其余照抄。也可以设成打开红包页时自动打开。
            </p>
            <p>
              有的判定器自带附带网页，选中判定器以后，这一栏会自动填好。可以改成别的，也可以删掉；小游戏在这个网页里玩的，删掉以后可能就没法玩了。
              有的判定器会让大家的提交在结束前保密，这种只能用判定器自带的网页，不能换也不能删。
            </p>
            <p>
              有的网站不允许被嵌入，只能在新标签页打开。怎么做一个能嵌进红包页的网页，见
              <HelpLink to="/help/start">做玩法</HelpLink>。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/hongbao-form/settings-sheet.tsx (允许用令牌领), docs/personal-token-design.md §8
      {
        id: "q-allow-token",
        q: "允许用令牌领是什么？",
        a: (
          <p>
            默认开着：用个人令牌的脚本和客户端也能领你的红包、能进附带网页，名单上会标出来。关掉后只能在网页上领。开放后也能改。个人令牌见
            <HelpLink to="/help/claim#q-token">能用脚本领吗</HelpLink>。
          </p>
        ),
      },
      // source: docs/third-party-points-design.md §1, §5, §8, §10
      {
        id: "q-send-points",
        q: "怎么用三方积分发红包？",
        a: (
          <>
            <p>
              有上线的三方积分时，“发多少”的“从哪发”里多一项“三方积分”：选好用哪一种，再填你在那个网站生成的密钥。有人领取时，本站用这把密钥从你在那个网站的账户直接转给领取者，不预先扣下。
            </p>
            <p>
              开放时，你在那个网站的余额要够发这个红包。同一把密钥还有别的红包没发完的，要加在一起算。开放以后，余额不够或者密钥失效，红包会立刻结束。代码判定红包只能用支持三方积分的判定器，选到不支持的，“从哪发”下面会提醒你。
            </p>
          </>
        ),
      },
      // source: docs/self-claim-design.md §1, §2; apps/web/src/components/hongbao/my-result.tsx
      {
        id: "q-self-claim",
        q: "能领自己发的红包吗？",
        a: (
          <>
            <p>
              能，领之前会先确认一次。自领和别人一样占一份，也要在领取范围里；名单里显示「自领的屑」，不算进排行榜。
            </p>
            <p>
              自领的那份不发放：LDC
              红包的金额仍在你的商户中，🐟额红包的退回你的🐟额，三方积分仍在你在那个网站的账户里。
            </p>
          </>
        ),
      },
    ],
  },
  {
    id: "opened",
    title: "开放以后",
    questions: [
      // source: docs/redesign/05-hongbao.md §5, apps/web/src/components/hongbao/share-dialog.tsx, packages/contracts/src/share-text.ts (codeLine)
      {
        id: "q-share",
        q: "怎么分享？",
        a: (
          <>
            <p>点红包页右上角的“分享”，先选发到哪：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>发到社区</Label>
                ：社区小程序（嵌入帖子，在帖子里直接领）、红包链接、红包链接与口令、红包实况图（嵌入帖子，实时更新）。
              </li>
              <li>
                <Label>发到别处</Label>：网页链接，或网页链接与口令。
              </li>
            </ul>
            <p>
              草稿也能分享：拿到链接的人先能看到，开放后才能领，可以用来预告。代码判定红包和要人机验证的红包，在社区小程序里要到红包站领。
            </p>
            <p>
              代码判定红包选“发到社区”的“红包链接”时，复制出来的最后一行会自动写明怎么参加，比如“打开后点一下就能参加”。要在红包页输入的，还会带上你写的“领取时的提示”。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/edit-view.tsx (HoverNote), docs/business-spec-v1.md §8, apps/web/src/components/hongbao-form/settings-sheet.tsx
      {
        id: "q-edit",
        q: "开放后还能改什么？",
        a: (
          <>
            <p>
              打开你发的红包，点“编辑”。开放后还能改标题、关联帖子、加入红包广场（只能打开）、
              说明、数量展示（剩几份写准确数字，还是只写个大概）、领取前人机验证、允许用令牌领、允许加注和对方没有
              Credit
              账户时改发到🐟额（只能打开）。口令红包进行中还能添加口令（合计最多{" "}
              {ACTIVITY_LIMITS.passwords}{" "}
              个），已有的口令不能改也不能删。红包结束前还能改黑名单。
            </p>
            <p>
              玩法、金额、份数、分法、从哪发、截止时间和领取范围都不能改；附带网页要等结束后才能改。
            </p>
          </>
        ),
      },
      // source: apps/web/src/components/views/edit-view.tsx (EndEarly), apps/api/src/activities/lifecycle.ts (endActivity), apps/api/src/judge/ending.ts, docs/balance-design.md §14, docs/self-claim-design.md §1, docs/third-party-points-design.md §5
      {
        id: "q-end-early",
        q: "怎么提前结束，剩下的怎么办？",
        a: (
          <>
            <p>
              打开你发的红包，点“编辑”，页面最下面有“提前结束”。还没有人领取或报名时才能用。有人领过以后，你自领的也算，就只能等领完或到截止时间。结束后不能重新开放。
            </p>
            <p>代码判定红包还要看这几条：</p>
            <ul className="grid gap-1.5">
              <li>
                <Label>有人有待结算的奖励</Label>
                ：也就是赢到了、还没发的钱，这时不能提前结束，编辑页上没有这个按钮。有人参加过，但没有人领到，也没有人有待结算的，还可以结束。
              </li>
              <li>
                <Label>提交在结束前保密</Label>
                ：有别人参加或提交过以后，不能提前结束。
              </li>
              <li>
                <Label>判定器出错，已暂停领取</Label>
                ：不管有没有人领过，都能提前结束，见
                <HelpLink to="/help/send#q-judge-paused">
                  红包暂停领取了怎么办
                </HelpLink>
                。
              </li>
            </ul>
            <p>
              红包一结束，待结算的就发给对方，这时红包写着“结算中”。有的判定器在结束时还会再算最后一次，所以最后领到的可能和结束前看到的不一样。
            </p>
            <p>
              剩下的：从 LDC
              商户发的本来就没有付出，还在你的商户里；从🐟额发的退回你的🐟额；三方积分没领走的本来就没有扣。
            </p>
          </>
        ),
      },
      // source: docs/viewer-stats-design.md §1, §6; docs/redesign/07-pages.md §6–§8; apps/web/src/components/hongbao/sender-links.tsx
      {
        id: "q-stats",
        q: "在看人数、尝试统计、付款记录在哪看？",
        a: (
          <>
            <ul className="grid gap-1.5">
              <li>
                <Label>在看人数</Label>
                ：红包页左上角。点开能看到最多同时有几人在看、一共来看过几人，还有人数曲线。
              </li>
              <li>
                <Label>尝试统计</Label>
                ：口令红包大家提交了什么，按内容匿名汇总。代码判定红包这里叫“判定记录”，见
                <HelpLink to="/help/send#q-records">判定记录怎么看</HelpLink>。
              </li>
              <li>
                <Label>付款记录</Label>
                ：从 LDC 商户发的每一笔付款和它的状态，所有红包的都在
                <HelpLink to="/payments">付款记录</HelpLink>
                。🐟额红包和三方积分红包没有付款记录。
              </li>
            </ul>
            <p>
              打开你发的红包，红包页上就有尝试统计和付款记录的入口。
              <HelpLink to="/history">红包记录</HelpLink>的“我发的”每一行也有。
            </p>
          </>
        ),
      },
    ],
  },
  {
    id: "payout",
    title: "发放出了问题",
    questions: [
      // source: docs/payout-stop-design.md §1, §4, §6; apps/api/src/payments/funds-stop.ts; apps/web/src/lib/payment-display.ts (merchantPause)
      {
        id: "q-funds-paused",
        q: "发放暂停、余额不足是怎么回事？",
        a: (
          <>
            <p>
              小游戏红包因为判定器出错而暂停领取的，不是这一种，见
              <HelpLink to="/help/send#q-judge-paused">
                判定器出错，红包暂停领取了怎么办
              </HelpLink>
              。
            </p>
            <p>
              Credit 站回复你的 LDC
              商户余额不足时，这个商户的奖励都暂停发放（“发放暂停”），用它发的红包暂停领取和报名，也不能开放新红包。本站会私信告诉你，红包页上也写着截止时间。
            </p>
            <p>
              在 Credit
              站补足余额后，系统自动继续发放，不用在本站操作；没发的全部发出后，领取自动恢复。从最早一笔没发出的奖励算起{" "}
              {PAYOUT_FUNDS_WAIT_DAYS}{" "}
              天后仍然不足，没发出的奖励终止发放（“发放失败”），用这个商户发的进行中的红包也会结束。
            </p>
          </>
        ),
      },
      // source: apps/api/src/payments/quota.ts, apps/web/src/lib/payment-display.ts (merchantPause), apps/web/src/components/hongbao-form/fields.tsx, docs/payout-cap-design.md
      {
        id: "q-daily-quota",
        q: "提示每日额度用完了",
        a: "Credit 站每天最多能发 800–2,000 LDC（按你在 Credit 站的等级）。当天额度不够发某一笔时，这一笔等到北京时间第二天 0 点后自动再发，不用操作；比它小的几笔当天还会接着试。超过 800 LDC 的一笔第二天还发不出，就发放失败。领取不受影响；🐟额红包不经过 Credit 站，没有这个额度。",
      },
      // source: docs/redesign/07-pages.md §8 (更新原订单密钥), apps/web/src/components/views/payment-view.tsx, apps/web/src/components/views/payments-view.tsx
      {
        id: "q-order-key",
        q: "什么时候要更新原来集市应用的密钥？",
        a: (
          <>
            <p>
              一般用不到。三件事都碰上时才要：你给商户换过集市应用，换之前有一笔付款到现在还没确认，旧应用的密钥又失效了。这时
              <HelpLink to="/payments">付款记录</HelpLink>
              顶上会写“有 N
              笔付款等你更新原来集市应用的密钥”，点进那一笔，在“更新原来集市应用的密钥”里填旧应用现在的密钥，系统会接着核对原订单。
            </p>
            <p>
              它只用于那一笔原来的应用，不改动当前商户。当前商户的密钥没通过检查时，到
              <HelpLink to="/merchant">LDC 商户配置</HelpLink>换密钥。
            </p>
          </>
        ),
      },
      // source: docs/claim-convert-design.md §8.1, §8.8; apps/web/src/components/hongbao-form/step-bodies.tsx
      {
        id: "q-no-credit-claimant",
        q: "领取者没有 Credit 账户怎么办？",
        a: (
          <>
            <p>
              从 LDC 商户发时，可以在“发多少”里开启“对方没有 Credit
              账户时，改发到对方的🐟额”；站长没有开放时不显示这一项。开启后，LINUX
              DO Credit 站找不到领取者的账户时，这一份由你的商户发给站长的
              Credit 账户，系统再记入对方的🐟额。你付出的 LDC
              和每日额度与发给对方本人相同。开放后仍可开启，开启后不能关闭。
            </p>
            <p>这一份照样算已发放，付款记录里的状态写“已转入🐟额”。</p>
          </>
        ),
      },
      // source: apps/web/src/components/views/payment-view.tsx (StateNote), apps/web/src/lib/payment-display.ts (payoutLabel, paymentReason recipient), packages/contracts/src/payments.ts (PAYMENT_LABELS)
      {
        id: "q-payment-failed",
        q: "某一笔显示“待重新发送”“发放异常”或“发放失败”",
        a: (
          <>
            <ul className="grid gap-1.5">
              <li>
                <Label>待重新发送</Label>
                ：领取者还没有 LINUX DO Credit 账户。从这一笔没发成算起，对方有{" "}
                {PAYMENT_RESEND_MINUTES}{" "}
                分钟去开好账户，再自己重新发送一次，不用你操作。红包开启了“改发到对方的🐟额”的，逾期会自动转入对方的🐟额。
              </li>
              <li>
                <Label>发放异常</Label>
                ：这一笔已经停住，不会重复付款，点开能看到原因。原因是找不到集市应用的支付配置时，给商户换一个新的集市应用后会自动继续。原因是收款人就是付款的账号，或者
                Credit
                站没有接受这笔订单时，系统会在几分钟内终止发放，状态变为“发放失败”。其他原因不会自动重新发送。
              </li>
              <li>
                <Label>发放失败</Label>
                ：已经终止，不再重试；这笔 LDC 没有付出去。点开能看到原因。
              </li>
            </ul>
            <p>付款记录里没有“重试”按钮：重试和核对都由系统自己做。</p>
          </>
        ),
      },
    ],
  },
];

export function SendHelpView() {
  const user = useSessionUser();
  const quota = useShareQuota(user?.id ?? "");
  return (
    <HelpDoc
      title="发红包"
      description="商户、玩法、小游戏红包、设置、发放暂停。"
      chapters={sendChaptersOf(quota, topupOpenFor(user))}
    />
  );
}
