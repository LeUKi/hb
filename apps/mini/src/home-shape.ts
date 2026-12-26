import {
  MINI_HOME_JOINED,
  MINI_HOME_SQUARE,
  type MiniBoardItem,
} from "@hb/contracts";
import { useEffect, useState } from "react";
import type { MiniSdk } from "./sdk";

// What the home looked like the last time it was read here, in the 社区's own
// storage for this app: while it is read again, the sheen is as tall as the
// lists will most likely be and the 公告 above them is there, so nothing moves
// as they come in. Where that storage does not answer, a usual home.

export type HomeShape = {
  /** How many of each. */
  square: number;
  joined: number;
  tips: number;
  board: MiniBoardItem[];
};

const KEY = "home-shape";
const usual: HomeShape = {
  square: 2,
  joined: MINI_HOME_JOINED,
  tips: 1,
  board: [],
};

function readShape(text: string | null): HomeShape {
  try {
    const kept = JSON.parse(text ?? "null") as Partial<HomeShape> | null;
    const count = (key: "square" | "joined" | "tips", most: number) => {
      const value = kept?.[key];
      return Number.isInteger(value)
        ? Math.min(most, Math.max(0, value as number))
        : usual[key];
    };
    return {
      square: count("square", MINI_HOME_SQUARE),
      joined: count("joined", MINI_HOME_JOINED),
      tips: count("tips", 10),
      board: Array.isArray(kept?.board)
        ? kept.board.filter((item) => typeof item?.text === "string")
        : [],
    };
  } catch {
    return usual;
  }
}

/** The last one, and `now` kept for the next time once it is known. */
export function useHomeShape(sdk: MiniSdk, now: HomeShape | null) {
  const [shape, setShape] = useState(usual);
  useEffect(() => {
    sdk.localStorage?.getItem(KEY).then(
      (text) => setShape(readShape(text)),
      () => {},
    );
  }, [sdk]);
  const text = now && JSON.stringify(now);
  useEffect(() => {
    if (text) sdk.localStorage?.setItem(KEY, text).catch(() => {});
  }, [sdk, text]);
  return shape;
}
