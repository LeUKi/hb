import { useState } from "react";

/**
 * Whether what is shown (`key`) is still what it was when this first showed:
 * a list comes up row by row then (11-motion §2), and a change of filter or
 * of what is typed only slides or swaps it. Once changed, false for good.
 */
export function useStillFirst(key: string) {
  const [first, setFirst] = useState<string | null>(key);
  const still = first === key;
  if (first !== null && !still) setFirst(null);
  return still;
}
