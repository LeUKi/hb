import { useEffect, useState } from "react";

/** All of it is over by then: the last row's delay and its rise. */
const LASTS = 700;

/**
 * The class that brings a list's rows up in turn (11-motion §2), for one
 * whose rows come and go afterwards (`ListItem`, a live roster): only while
 * it first shows, so a row added later opens in place and does not rise as
 * well. `ready`: its rows are there. A long list comes up in one go from
 * the ninth row, and what is below that does not move at all.
 */
export function useArrivingRows(ready = true) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!ready || over) return;
    const timer = window.setTimeout(() => setOver(true), LASTS);
    return () => window.clearTimeout(timer);
  }, [ready, over]);
  return over ? undefined : "arrive-rows arrive-few";
}
