import { useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Bone } from "../page/page-state";
import { Button } from "../ui/button";

// 账号资料's sections each read their own (07 §4): how one stands, what it
// shows until it is in and when it could not be read, and how long the page
// waits for them as it opens.

type Read = { data: unknown; isError: boolean; isFetched: boolean };

/** Read, or could not be: either way there is no more to wait for. */
export const settled = (read: Read) => read.data !== undefined || read.isError;

/**
 * How a section's read stands. `again` is 重试 after a failure: the section
 * stays, with its bars, where one read for the first time may not be there.
 */
export function readState(read: Read) {
  if (read.data !== undefined) return "ready";
  if (read.isError) return "failed";
  return read.isFetched ? "again" : "loading";
}

/** 重试 on any of them: every part of the page that failed is read again. */
export function useRereadFailed() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.refetchQueries({
      type: "active",
      predicate: (query) => query.state.status === "error",
    });
}

/** How long the page waits for its sections, once it could be shown. */
const SECTIONS_WAIT_MS = 400;

/**
 * Whether to show the page: once its own reads are over, and its sections'
 * too or a moment later. A section that comes after that opens in place,
 * and pushes what is under it down.
 */
export function useShownWith(own: boolean, sections: boolean) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!own || sections) return;
    const timer = window.setTimeout(() => setWaited(true), SECTIONS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [own, sections]);
  return own && (sections || waited);
}

export function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <Button size="xs" variant="quiet" className="-my-1" onClick={onRetry}>
      <RotateCw aria-hidden="true" />
      重试
    </Button>
  );
}

/** In a section's panel: 🐟额读取失败。 重试 */
export function SectionReadFailed({
  what,
  onRetry,
}: {
  what: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
      <span role="alert">{what}读取失败。</span>
      <RetryButton onRetry={onRetry} />
    </div>
  );
}

/** A figure (Facts) not in yet: never a 0 that is not one. */
export function FigureBone({ said = false }: { said?: boolean }) {
  return (
    <span
      // Said once for the panel, by one of its bars.
      {...(said
        ? { role: "status", "aria-label": "正在读取" }
        : { "aria-hidden": true })}
      className="flex h-7 items-center"
    >
      <Bone className="h-5 w-24 max-w-full" radius={6} />
    </span>
  );
}

/** The small line under one. */
export function NoteBone() {
  return (
    <span aria-hidden="true" className="flex h-5 items-center">
      <Bone className="h-3 w-14" />
    </span>
  );
}
