import { useRouter } from "@tanstack/react-router";
import { type CompositionEvent, useEffect, useRef, useState } from "react";

/**
 * What a list is searched for (红包记录, 付款记录, 判定记录, 发放记录), kept
 * in the address as useSearchChoice keeps a choice: read once as the page
 * mounts, written with a replace, so Back finds it and adds no step.
 * `typed` is what the box holds, `q` what to read by.
 */
export function useSearchText(
  key: string,
  /** As long as the server takes: the address can hold more. */
  max: number,
) {
  const router = useRouter();
  // From the address as written: the router reads ?q=100 as a number.
  const [typed, setTyped] = useState(() =>
    (
      new URL(
        router.history.location.href,
        window.location.origin,
      ).searchParams.get(key) ?? ""
    ).slice(0, max),
  );
  const [words, setWords] = useState(typed);
  const composing = useRef(false);
  const text = words.trim();
  // What it was once typing paused. Emptied, at once: the whole list is
  // wanted back, and what is typed next is not the old search again.
  const [q, setQ] = useState(text);
  if (text === "" && q !== "") setQ("");
  useEffect(() => {
    if (text === "") return;
    const timer = window.setTimeout(() => setQ(text), 300);
    return () => window.clearTimeout(timer);
  }, [text]);
  // One that came in the address, or has been searched in, keeps its box,
  // emptied too: it never closes under who is typing in it.
  const [came, setCame] = useState(q !== "");
  if (q !== "" && !came) setCame(true);
  // Written once typing pauses, so not over the page gone to meanwhile: a
  // page that is leaving stays mounted for a moment.
  const [page] = useState(() => router.history.location.pathname);
  useEffect(() => {
    if (router.history.location.pathname !== page) return;
    // The router's address, not the window's, which follows a moment later.
    const url = new URL(router.history.location.href, window.location.origin);
    if ((url.searchParams.get(key) ?? "") === q) return;
    if (q) url.searchParams.set(key, q);
    else url.searchParams.delete(key);
    router.history.replace(
      `${url.pathname}${url.search}`,
      router.history.location.state,
    );
  }, [key, q, page, router]);
  return {
    typed,
    q,
    came,
    max,
    type: (next: string) => {
      setTyped(next);
      if (!composing.current) setWords(next);
    },
    /**
     * On what is around the box, as they rise from it: letters still being
     * composed (拼音) are no words yet.
     */
    compose: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: (event: CompositionEvent) => {
        composing.current = false;
        setWords((event.target as HTMLInputElement).value);
      },
    },
  };
}
