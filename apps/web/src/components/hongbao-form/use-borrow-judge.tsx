import type { JudgePage } from "@hb/contracts";
import { useState } from "react";
import { fixedAddresses } from "../../../../../kit/runtime/network.mjs";
import { refused } from "../../lib/activities";
import { siteLabel } from "../../lib/cover-tags";
import { fetchJudgePage } from "../../lib/judge";
import { addressLabel, backendOf } from "../judges/judge-bits";
import { noticeWords } from "../judges/judge-notice";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { type FormState, withJudgeDefaults } from "./form-state";
import { noVersions } from "./judge-versions";
import { paramsFor } from "./params-fields";

// Another's 判定器 for a draft (docs/judge-square-design.md §7, §15.3,
// §15.4): the version others use, read from its page, put in as the
// form's — no deploy — after 这个判定器会联网 is answered when it goes
// online to addresses not confirmed yet: those written in its code, not an
// 地址参数, which its sender fills in (docs/judge-address-design.md §4). The
// site whose 事件 it takes (docs/judge-hooks-design.md §3) is asked about too.

/** The same addresses, whatever their order. */
const sameAddresses = (left: string[], right: string[] | null) =>
  right !== null &&
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

export type BorrowOutcome =
  | { picked: JudgePage }
  /** One's own after all: the caller picks it as its own. */
  | { own: JudgePage }
  | { cancelled: true }
  | { failed: true };

/** Where what is submitted goes, and whose results it goes by; "" for none. */
function sendsWords({
  network,
  filled,
  backend,
}: {
  network: string[];
  filled: string[];
  backend: string | null;
}) {
  const does = [
    network.length > 0 &&
      `把领的人提交的内容发到 ${network.map(siteLabel).join("、")}`,
    backend &&
      (network.includes(`${backend}/`)
        ? "按那里推送的结果判定"
        : `按 ${backend} 推送的结果判定`),
  ].filter(Boolean);
  if (does.length === 0) return "";
  return `它会${does.join("，也会")}。那不是本站，也不是你的网站。${filled.length ? `也会发到你自己填的${filled.join("、")}。` : ""}`;
}

export function useBorrowJudge() {
  const [asking, setAsking] = useState<{
    page: JudgePage;
    network: string[];
    /** Its 地址参数 it also asks, by name. */
    filled: string[];
    /** The site that pushes to it, written in its code. */
    backend: string | null;
    answer: (go: boolean) => void;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const answer = (go: boolean) => {
    asking?.answer(go);
    setAsking(null);
  };

  /**
   * Its page read; 联网 asked about unless `acked` has its addresses; then
   * the form changed by `commit` (the form's own update, or the start of a
   * new one).
   */
  const pick = async (
    judgeId: string,
    {
      acked,
      commit,
    }: {
      acked: string[] | null;
      commit: (change: (form: FormState) => FormState) => void;
    },
  ): Promise<BorrowOutcome> => {
    setBusy(true);
    setError(null);
    try {
      const page = await fetchJudgePage(judgeId);
      if (page.own) return { own: page };
      // 在更新 (judge-square §17): no version of it to pick meanwhile.
      if (page.updating !== undefined) {
        setError(
          "原来的版本是按旧规则写的，不能再用来发新红包，要等作者用新版本开放一个红包后才能用。",
        );
        return { failed: true };
      }
      const version = page.version;
      const code = version?.code;
      if (!version || !code) {
        setError("这个判定器现在没有能用的版本。");
        return { failed: true };
      }
      const network = version.network;
      const backend = backendOf(version.declarations)?.site ?? null;
      const asked = network ? fixedAddresses(network) : [];
      const fixed = backend === null ? asked : [...asked, backend];
      const online = fixed.length > 0 && !sameAddresses(fixed, acked);
      // 过时 and 公告 (judge-square §20): its author's words, every pick.
      if (online || page.outdated || page.notice) {
        const params = version.declarations?.params ?? [];
        const filled = (network ?? []).flatMap((entry) =>
          typeof entry !== "string" && "param" in entry
            ? [addressLabel(params, entry.param)]
            : [],
        );
        const go = await new Promise<boolean>((resolve) =>
          setAsking({
            page,
            network: online ? asked : [],
            filled,
            backend: online ? backend : null,
            answer: resolve,
          }),
        );
        if (!go) return { cancelled: true };
      }
      commit((current) =>
        withJudgeDefaults(
          {
            ...current,
            judge: {
              ...current.judge,
              judgeId: page.id,
              name: page.name,
              description: page.description,
              code,
              tests: "",
              versions: noVersions(),
              params: paramsFor(
                version.declarations?.params ?? [],
                current.judge.params,
              ),
              borrowed: {
                n: version.n,
                source: {
                  author: page.author,
                  featured: page.featured,
                  bySiteOwner: page.bySiteOwner,
                  basedOn: page.basedOn?.username ?? null,
                  listed: page.listed,
                  takenDown: false,
                  newer: null,
                },
                declarations: version.declarations,
                network,
                networkAck: fixed.length > 0 ? fixed : null,
              },
            },
          },
          version.declarations?.hongbao,
        ),
      );
      return { picked: page };
    } catch (failure) {
      setError(
        refused(failure)
          ? failure.message
          : "没有取到这个判定器：网络或服务出了问题。可以再试一次。",
      );
      return { failed: true };
    } finally {
      setBusy(false);
    }
  };

  const notice = asking
    ? noticeWords({
        outdated: asking.page.outdated,
        notice: asking.page.notice,
      })
    : null;
  const sendsTo = asking ? sendsWords(asking) : "";
  const online = sendsTo !== "";
  const risk = asking && (
    <>
      <p>
        判定结果由对方的网站决定，对方随时能改，可能让奖池被领走，或者谁都领不到。
      </p>
      <p>只在你信任 @{asking.page.author.username} 时使用。</p>
    </>
  );
  const dialog = (
    <ConfirmDialog
      open={asking !== null}
      onClose={() => answer(false)}
      title={
        asking?.page.outdated
          ? "作者把这个判定器标为过时"
          : notice
            ? "作者的公告"
            : "这个判定器会联网"
      }
      // 过时 and 公告 first (judge-square §20); 联网 after, as it was.
      text={
        notice ? (
          <span className="whitespace-pre-wrap">{notice.lines[0]}</span>
        ) : (
          sendsTo
        )
      }
      actions={
        <>
          <Button onClick={() => answer(false)}>返回</Button>
          <Button variant="primary" onClick={() => answer(true)}>
            我知道，继续用
          </Button>
        </>
      }
    >
      {(!notice || online) && (
        <div className="grid gap-1 text-sm text-ink-2">
          {notice && (
            <>
              <p className="font-medium text-ink">这个判定器还会联网</p>
              <p>{sendsTo}</p>
            </>
          )}
          {risk}
        </div>
      )}
    </ConfirmDialog>
  );

  return { pick, busy, error, setError, dialog };
}
