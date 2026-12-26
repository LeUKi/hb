// A 三方积分's 详情页 (/points/$id, docs/third-party-points-design.md §9):
// whose points they are, how to receive them, the issuer's own words, what
// 三方积分 is (this site's words), and — signed in — one's own key for it:
// first with one, as its owner comes to send; else after 怎么领到, which is
// what most come for, from a 红包.
import { POINTS_EXPLAINER } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useRef } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { useHashTarget } from "../../lib/hash-target";
import { statusWords, usePointsDetail } from "../../lib/points";
import { clockLabel } from "../../lib/roster-time";
import { useSessionUser } from "../../lib/session";
import { amountText } from "../../lib/units";
import {
  Callout,
  InfoList,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { MyKeySection } from "../points/my-key";
import { ButtonLink } from "../ui/button-link";
import { NoteMarkdown } from "../ui/markdown";
import { PersonName } from "../ui/person";
import { PointsCapsule } from "../ui/points-mark";
import { MessageView } from "./message-view";

export function PointsDetailView({ id }: { id: string }) {
  const user = useSessionUser();
  const navigate = useNavigate();
  const query = usePointsDetail(id);
  // 我的 → 三方积分密钥 links to #my-key (§8).
  useHashTarget();
  const data = query.data;
  // Where 我的密钥 is, settled as the page opens: a key pasted or removed
  // here changes the section where it is, not its place.
  const settled = useRef<{ id: string; first: boolean } | null>(null);
  if (data && settled.current?.id !== id)
    settled.current = { id, first: data.key !== null };
  const keyFirst = settled.current?.first === true;
  const system = data?.system;
  const unit = system ? { unit: system.unit, step: system.step } : undefined;
  // Off line, a key already pasted can still be removed: 我的 → 三方积分密钥
  // links here (§8).
  const myKey = user && system && (system.status === "online" || data.key) && (
    <MyKeySection system={system} saved={data.key} />
  );
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这种积分"
        text="链接不对，或者它已经不在了。"
      />
    );
  return (
    <PageLoad load={queryLoad(query)}>
      {system && unit && (
        <Page>
          <PageHeader
            {...(user
              ? { back: { label: "三方积分", href: "/points" } }
              : { eyebrow: "三方积分" })}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <PointsCapsule name={system.name} />
                {system.issuerName}
              </span>
            }
            description={
              <>
                {system.issuerName}的积分，来自{" "}
                <a
                  href={`https://${system.host}`}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-medium text-ink underline-offset-2 hover:underline"
                >
                  {system.host}
                </a>
                。
              </>
            }
            actions={
              system.mine ? (
                <>
                  {system.onlineAt !== null && (
                    <ButtonLink
                      variant="secondary"
                      href={`/points/${id}/records`}
                      onGo={() =>
                        void navigate({ href: `/points/${id}/records` })
                      }
                    >
                      发放记录
                    </ButtonLink>
                  )}
                  <ButtonLink
                    variant="secondary"
                    href={`/points/${id}/edit`}
                    onGo={() => void navigate({ href: `/points/${id}/edit` })}
                  >
                    设置
                  </ButtonLink>
                </>
              ) : undefined
            }
          />
          {system.status !== "online" && (
            <Callout tone="warning" title={statusWords[system.status]}>
              {system.status === "retired"
                ? `「${system.name}」已下架，不能再用它发红包；还开着的红包已结束。`
                : `「${system.name}」${system.pausedBy === "admin" ? "被站长暂停了" : system.pausedBy === "owner" ? "被添加的人暂停了" : "暂停了"}，现在不能用来发红包，领取也要等它恢复。${system.pauseReason ? `原因：${system.pauseReason.replace(/[。.]$/u, "")}。` : ""}`}
            </Callout>
          )}
          {keyFirst && myKey}
          <PageSection title="怎么领到">
            <Panel className="grid gap-2 p-4 text-sm text-ink-2">
              <p>
                领到的{system.unit}直接进你在 {system.host}{" "}
                的账户，要先有那边的账户。领取时会把你的 LINUX DO 用户名发给{" "}
                {system.host}。
              </p>
              {system.noRecipient && (
                <NoteMarkdown className="text-sm">
                  {system.noRecipient}
                </NoteMarkdown>
              )}
            </Panel>
          </PageSection>
          {!keyFirst && myKey}
          {system.intro && (
            <PageSection title="介绍">
              <Panel className="p-4">
                <NoteMarkdown className="text-sm">{system.intro}</NoteMarkdown>
              </Panel>
            </PageSection>
          )}
          <PageSection title="三方积分是什么">
            <Panel className="p-4 text-sm text-ink-2">{POINTS_EXPLAINER}</Panel>
          </PageSection>
          <PageSection title="基本信息">
            <InfoList
              items={[
                { label: "最小单位", value: amountText(system.step, unit) },
                {
                  label: "添加的人",
                  value: (
                    <PersonName
                      name={`@${system.ownerUsername}`}
                      username={system.ownerUsername}
                    />
                  ),
                },
                {
                  label: "上线时间",
                  value: system.onlineAt
                    ? clockLabel(system.onlineAt)
                    : "还没上线",
                },
              ]}
            />
          </PageSection>
          <ButtonLink
            href={`https://${system.host}`}
            variant="secondary"
            className="w-fit max-w-full min-w-0 gap-1.5"
          >
            <span className="truncate">去 {system.issuerName}</span>
            <ArrowUpRight aria-hidden="true" />
          </ButtonLink>
        </Page>
      )}
    </PageLoad>
  );
}
