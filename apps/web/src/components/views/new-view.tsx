import type { JudgeParam, ManagedActivity } from "@hb/contracts";
import { useSearch } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { revealsAtEnd } from "../../../../../kit/runtime/params.mjs";
import { useManagedActivity } from "../../lib/activities";
import {
  type LinkFill,
  linkFillOf,
  type NewSearch,
  newLinkOf,
} from "../../lib/link-fill";
import { type SessionUser, useIdentity } from "../../lib/session";
import { useHongbaoPageData } from "../hongbao/use-hongbao-data";
import {
  copiedJudgeOf,
  copyFormOf,
  emptyForm,
  presetFormOf,
} from "../hongbao-form/form-state";
import { HongbaoForm } from "../hongbao-form/hongbao-form";
import { Page, PageHeader } from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";

/** /new 发红包: four steps, one card open at a time. */
export function NewView() {
  // The same link again with another 口令 after its #, on the page already:
  // a 红包 of its own, so the form starts anew.
  const fill = useSearch({
    strict: false,
    select: (search) => (search as NewSearch).fill,
  });
  const arrival = useRef(fill);
  if (fill) arrival.current = fill;
  return <NewForm key={arrival.current} />;
}

function NewForm() {
  const { user, csrfToken } = useIdentity();
  // Read as the page opens: 用它发红包 (docs/judge-square-design.md §6),
  // 也发一个 and 再发一个同样的 (docs/play-again-design.md §2).
  const asked = useSearch({
    strict: false,
    select: (search) => search as NewSearch,
  });
  const [start] = useState(asked);
  const [fill] = useState(() => linkFillOf(asked));
  if (!user || !csrfToken) return null;
  if (start.from)
    return (
      <CopyOf
        user={user}
        csrfToken={csrfToken}
        id={start.from}
        link={newLinkOf(start)}
      />
    );
  return (
    <Page>
      <PageHeader title="发红包" />
      {!fill && (
        <p className="text-sm text-warning">
          链接里的口令和说明没有跟到这个标签页，请回到原来的网页再打开一次。
        </p>
      )}
      <HongbaoForm
        user={user}
        csrfToken={csrfToken}
        startJudge={start.judge}
        link={newLinkOf(start)}
        preset={presetOf(start, fill)}
        brought={
          !start.judge && start.mode
            ? {
                page: start.page,
                afterClaimInfo: fill?.afterClaimInfo,
                afterEndInfo: fill?.afterEndInfo,
              }
            : undefined
        }
      />
    </Page>
  );
}

/** The form a link starts: its 玩法, and the 三方积分 it pays with. */
function presetOf(start: NewSearch, fill: LinkFill | null) {
  if (start.judge) return undefined;
  const form = start.mode
    ? presetFormOf(start.mode, start.participation ?? "password", {
        page: start.page,
        title: start.title,
        ...fill,
      })
    : undefined;
  return start.points
    ? {
        ...(form ?? emptyForm()),
        funding: "points" as const,
        pointsSystemId: start.points,
      }
    : form;
}

/**
 * 再发一个同样的 (play-again-design §2.2): one's own sent 红包, read as
 * its sender reads it, as the starting point; its 判定器 picked again.
 */
function CopyOf({
  user,
  csrfToken,
  id,
  link,
}: {
  user: SessionUser;
  csrfToken: string;
  id: string;
  link?: string;
}) {
  const managed = useManagedActivity(user.id, id, true, false);
  const activity = managed.data?.activity;
  return (
    <PageLoad load={queryLoad(managed)}>
      <Page>
        <PageHeader title="发红包" />
        {activity &&
          (activity.config.money.mode === "code" ? (
            <CodedCopy
              activity={activity}
              user={user}
              csrfToken={csrfToken}
              link={link}
            />
          ) : (
            <CopyForm
              activity={activity}
              shown={[]}
              user={user}
              csrfToken={csrfToken}
              link={link}
            />
          ))}
      </Page>
    </PageLoad>
  );
}

/**
 * A 代码判定红包's copy keeps the params its page showed everyone from
 * opening (not those 结束后公开): read from its page first.
 */
function CodedCopy({
  activity,
  user,
  csrfToken,
  link,
}: {
  activity: ManagedActivity;
  user: SessionUser;
  csrfToken: string;
  link?: string;
}) {
  const [shown, setShown] = useState<readonly JudgeParam[] | null>(null);
  // Read once, then left alone: a running 红包's page goes on reading.
  if (!shown) return <CopiedParams id={activity.id} onRead={setShown} />;
  return (
    <CopyForm
      activity={activity}
      shown={shown}
      user={user}
      csrfToken={csrfToken}
      link={link}
    />
  );
}

function CopiedParams({
  id,
  onRead,
}: {
  id: string;
  onRead: (params: readonly JudgeParam[]) => void;
}) {
  const { data, missing, load } = useHongbaoPageData(id);
  const read = Boolean(data) || missing;
  const params = data?.activity.judge?.params;
  useLayoutEffect(() => {
    if (read)
      onRead(
        (params ?? [])
          .map(({ param }) => param)
          .filter((param) => !revealsAtEnd(param)),
      );
  }, [read, params, onRead]);
  // Its page's read under way, or failed: the sheen, or the error with 重试
  // (it once stayed blank for good after an error).
  return read ? null : <PageLoad load={load}>{null}</PageLoad>;
}

function CopyForm({
  activity,
  shown,
  user,
  csrfToken,
  link,
}: {
  activity: ManagedActivity;
  shown: readonly JudgeParam[];
  user: SessionUser;
  csrfToken: string;
  link?: string;
}) {
  // Taken once: later reads of the 红包 do not refill what was typed.
  const [start] = useState(() => ({
    form: copyFormOf(activity, shown),
    judge: copiedJudgeOf(activity),
  }));
  return (
    <HongbaoForm
      user={user}
      csrfToken={csrfToken}
      startJudge={start.judge ?? undefined}
      link={link}
      preset={start.form}
      copied
    />
  );
}
