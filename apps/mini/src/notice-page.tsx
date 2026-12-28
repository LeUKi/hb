import type { MiniExtras, MiniNoticeAdd } from "@hb/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CircleCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../../web/src/components/ui/button";
import { MorphLabel } from "../../web/src/components/ui/morph-label";
import { Reveal } from "../../web/src/components/ui/reveal";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { haptic } from "../../web/src/lib/haptics";
import { addNotice, type NoticeFor, readNotice } from "./api";
import { addLabel, canAsk, forumName, permitInput, useAdd } from "./extras";
import type { MiniSdk } from "./sdk";
import { ReadFailed } from "./sheet";

// 增加微通知 (docs/mini-app-design.md §15), for the one thing the address
// names (`?page=notice&for=`): 红包站 opens it in a small window beside what
// they pressed. Why, how many are missing and the button are all there at
// once, nothing to look for. The words are 红包站's, this file's only for
// what it cannot say: still reading, not read, not open.

export function NoticePage({
  sdk,
  target,
  guest,
  onBack,
}: {
  sdk: MiniSdk;
  target: NoticeFor;
  /** In place of it all for someone not signed in to the 社区. */
  guest: ReactNode;
  onBack: () => void;
}) {
  const [signedIn, setSignedIn] = useState(true);
  useEffect(() => {
    sdk.user.getCurrent().then(
      (user) => setSignedIn(user !== null),
      () => {},
    );
  }, [sdk]);
  const client = useQueryClient();
  const queryKey = ["mini-notice", target.what, target.id, target.count];
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: () => readNotice(sdk, target),
  });
  const took = (next: MiniExtras) => {
    // One being read since before this was added knows less.
    void client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, next);
    void client.invalidateQueries({ queryKey: ["mini-extras"] });
  };
  // Beside 红包站's window, which may have used some: counted again on
  // coming back to this one.
  useEffect(() => {
    const again = () => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refetch]);
  return (
    <div className="hb-mini-page mx-auto grid max-w-[36rem] content-start gap-4 px-4 pt-3 pb-8">
      <button
        type="button"
        onClick={onBack}
        className="justify-self-start py-1 text-sm text-ink-2"
      >
        ‹ 首页
      </button>
      {!signedIn ? (
        guest
      ) : data ? (
        data.add ? (
          <Add sdk={sdk} target={target} add={data.add} took={took} />
        ) : (
          <p className="py-16 text-center text-lg text-balance text-ink">
            微通知还没开放。
          </p>
        )
      ) : error ? (
        <ReadFailed
          why={error.message}
          onRetry={() => refetch().then(() => {})}
        />
      ) : (
        <Reading />
      )}
    </div>
  );
}

function Add({
  sdk,
  target,
  add,
  took,
}: {
  sdk: MiniSdk;
  target: NoticeFor;
  add: MiniNoticeAdd;
  took: (next: MiniExtras) => void;
}) {
  const { title, lines, status, missing, enough, ask } = add;
  const done = missing === 0 && enough !== null;
  const Icon = done ? CircleCheck : BellRing;
  return (
    <div className="arrive grid gap-5">
      <div className="grid gap-2">
        <h1 className="text-xl font-bold text-balance text-ink [overflow-wrap:anywhere]">
          {title}
        </h1>
        {lines.map((line) => (
          <p
            key={line}
            className="text-sm text-pretty text-ink-2 [overflow-wrap:anywhere]"
          >
            {line}
          </p>
        ))}
      </div>
      <Squircle radius={radius.card}>
        <div
          role="status"
          className="flex min-h-18 items-center gap-3 bg-fill px-4 py-3"
        >
          <Icon
            key={done ? "done" : "short"}
            aria-hidden="true"
            className={cn(
              "arrive size-6 shrink-0",
              done ? "text-success" : ask ? "text-gold-ink" : "text-ink-3",
            )}
          />
          <div className="min-w-0 flex-1">
            <p className="text-base font-bold text-ink">{status}</p>
            <Reveal show={done}>
              <p className="text-sm text-ink-2">{enough}</p>
            </Reveal>
          </div>
        </div>
      </Squircle>
      {ask &&
        (add.practice ? (
          <Practise
            sdk={sdk}
            target={target}
            ask={ask}
            took={took}
            done={done}
          />
        ) : canAsk(sdk) ? (
          <Press sdk={sdk} target={target} ask={ask} took={took} done={done} />
        ) : (
          <p className="text-sm text-ink-2">
            这个版本还不能增加微通知，正式版才可以。
          </p>
        ))}
    </div>
  );
}

type PressProps = {
  sdk: MiniSdk;
  target: NoticeFor;
  ask: NonNullable<MiniNoticeAdd["ask"]>;
  took: (next: MiniExtras) => void;
  /** Enough already: one more is up to them. */
  done: boolean;
};

function Press({ sdk, target, ask, took, done }: PressProps) {
  const { phase, problem, held, press } = useAdd(
    sdk,
    ask,
    async (permit) =>
      addNotice(sdk, target, await permitInput(sdk, ask, permit)),
    took,
  );
  return (
    <AddButton
      busy={phase !== null}
      label={addLabel(phase, held, ask.button)}
      problem={problem}
      done={done}
      onPress={() => void press()}
    />
  );
}

/** On Stage: nobody is asked, and what is added is never sent. */
function Practise({ sdk, target, ask, took, done }: PressProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const press = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const name = await forumName(sdk);
      const next = await addNotice(sdk, target, {
        practice: true,
        for: ask.for,
        ...name,
      });
      haptic("light");
      took(next);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "没有存上。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <AddButton
        busy={busy}
        label={addLabel(busy ? "keeping" : null, false, ask.button)}
        problem={problem}
        done={done}
        onPress={() => void press()}
      />
      <p className="text-xs text-ink-3">
        这是测试站，增加的是练习用的微通知：社区不会弹窗问你，也不会真的发私信。
      </p>
    </>
  );
}

function AddButton({
  busy,
  label,
  problem,
  done,
  onPress,
}: {
  busy: boolean;
  label: string;
  problem: string | null;
  done: boolean;
  onPress: () => void;
}) {
  return (
    <div className="grid gap-2">
      <Button
        variant={done ? "secondary" : "primary"}
        size="lg"
        className="w-full"
        aria-disabled={busy || undefined}
        onClick={onPress}
      >
        <MorphLabel>{label}</MorphLabel>
      </Button>
      <Reveal show={problem !== null}>
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      </Reveal>
    </div>
  );
}

/** As tall as what most often comes: a title, two lines, how it stands. */
function Reading() {
  return (
    <div role="status" aria-label="正在读取" className="grid gap-5">
      <div className="grid gap-2">
        <span className="loading-sheen h-7 w-3/5 rounded-[7px] bg-fill-2" />
        <span className="loading-sheen h-5 w-full rounded-[5px] bg-fill" />
        <span className="loading-sheen h-5 w-4/5 rounded-[5px] bg-fill" />
      </div>
      <span className="loading-sheen h-18 rounded-[16px] bg-fill" />
      <span className="loading-sheen h-12 rounded-[14px] bg-fill" />
    </div>
  );
}
