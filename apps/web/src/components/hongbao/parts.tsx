import { AnimatePresence, motion } from "motion/react";
import { cn } from "../../lib/cn";
import { MorphLabel } from "../ui/morph-label";

export type SealState = "idle" | "pending" | "disabled" | "muted";

/**
 * The gold seal: the 红包's one action, and a coin, so it stays a true
 * circle. Flat with light: a sheen crosses it now and then; while a claim
 * is being confirmed the sheen runs continuously and a gold arc circles it.
 */
export function Seal({
  glyph,
  label,
  state,
  onPress,
  describedBy,
  shortcut,
}: {
  glyph: string;
  label: string;
  state: SealState;
  onPress: () => void;
  describedBy?: string;
  shortcut?: string;
}) {
  const live = state === "idle";
  return (
    <span className="relative grid place-items-center">
      <AnimatePresence>
        {state === "pending" && (
          <motion.span
            key="ring"
            aria-hidden="true"
            className="pointer-events-none absolute -inset-[9px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 100 100"
              className="hb-seal-ring size-full animate-spin reduce-motion:animate-none"
            >
              <circle cx="50" cy="50" r="48" pathLength={100} />
            </svg>
          </motion.span>
        )}
      </AnimatePresence>
      <motion.button
        type="button"
        aria-label={label}
        aria-busy={state === "pending" || undefined}
        aria-disabled={state === "disabled" || undefined}
        aria-describedby={describedBy}
        aria-keyshortcuts={shortcut}
        disabled={state === "muted"}
        data-state={state}
        onClick={live ? onPress : undefined}
        className={cn(
          "hb-seal grid place-items-center rounded-full",
          state === "muted" && "hb-seal-muted",
        )}
        whileHover={live ? { scale: 1.04 } : undefined}
        whileTap={live ? { scale: 0.96 } : undefined}
      >
        <span
          aria-hidden="true"
          className="hb-seal-glyph"
          data-words={Array.from(glyph).length > 1 || undefined}
        >
          <MorphLabel>{glyph}</MorphLabel>
        </span>
      </motion.button>
    </span>
  );
}
