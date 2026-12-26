import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useSettled } from "../views/admin/admin-frame";

/**
 * What a list is searched for (搜昵称或用户名), kept in the address as
 * useSearchChoice keeps a choice: read once as the page mounts, written
 * with a replace. `settled` is what to read by: typing, it waits for a
 * pause.
 */
export function useSearchText(key: string) {
  const router = useRouter();
  // From the address as written: the router reads ?q=100 as a number and
  // ?q=true as neither.
  const [typed, setTyped] = useState(
    () =>
      new URL(
        router.history.location.href,
        window.location.origin,
      ).searchParams.get(key) ?? "",
  );
  const text = typed.trim();
  const paused = useSettled(text);
  // Emptied, at once: the whole list is wanted back.
  const settled = text === "" ? "" : paused;
  useEffect(() => {
    const url = new URL(router.history.location.href, window.location.origin);
    if ((url.searchParams.get(key) ?? "") === settled) return;
    if (settled) url.searchParams.set(key, settled);
    else url.searchParams.delete(key);
    router.history.replace(
      `${url.pathname}${url.search}`,
      router.history.location.state,
    );
  }, [key, settled, router]);
  return { typed, setTyped, settled };
}
