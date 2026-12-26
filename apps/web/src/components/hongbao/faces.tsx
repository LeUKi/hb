import { AnimatePresence, motion } from "motion/react";
import { ease, useReducedMotionPref } from "../../lib/motion";
import { Avatar } from "../ui/avatar";

const SIZE = 22;
/** What each face adds to the row: the next one covers 6px of it. */
const STEP = SIZE - 6;

/**
 * The faces of an entry on the cover (名单入口, 加注名单). Someone new shows
 * where they stand in it: a place opens, the others move along, and their
 * face pops up there with a gold ring; whoever drops out shrinks away. The
 * faces there from the start are just there.
 */
export function Faces({
  people,
}: {
  people: readonly { id: string; name: string; avatarUrl: string | null }[];
}) {
  const reduced = useReducedMotionPref();
  return (
    <motion.span
      aria-hidden="true"
      className="flex"
      initial={false}
      // The last face's covered 6px; with nobody, the button's own gap too.
      animate={{ marginRight: people.length > 0 ? SIZE - STEP : -8 }}
      transition={{ duration: reduced ? 0 : 0.3, ease }}
    >
      <AnimatePresence initial={false}>
        {people.map((person) => (
          <motion.span
            key={person.id}
            className="flex"
            initial={{ width: 0 }}
            animate={{ width: STEP }}
            exit={{ width: 0 }}
            transition={{ duration: reduced ? 0 : 0.3, ease }}
          >
            <motion.span
              className="hb-data-avatar relative flex shrink-0 rounded-full"
              initial={{ scale: 0, opacity: 0 }}
              animate={{
                scale: reduced ? 1 : [0, 1.18, 0.96, 1],
                opacity: 1,
                transition: reduced
                  ? { duration: 0 }
                  : {
                      duration: 0.46,
                      delay: 0.1,
                      times: [0, 0.5, 0.78, 1],
                      opacity: { duration: 0.1, delay: 0.1 },
                    },
              }}
              exit={{
                scale: 0.4,
                opacity: 0,
                transition: { duration: reduced ? 0 : 0.18 },
              }}
            >
              <Avatar name={person.name} src={person.avatarUrl} size={SIZE} />
              {!reduced && (
                <motion.span
                  className="hb-face-ring"
                  initial={{ scale: 0.8, opacity: 0.9 }}
                  animate={{ scale: 2.1, opacity: 0 }}
                  transition={{ duration: 0.55, delay: 0.26, ease: "easeOut" }}
                />
              )}
            </motion.span>
          </motion.span>
        ))}
      </AnimatePresence>
    </motion.span>
  );
}
