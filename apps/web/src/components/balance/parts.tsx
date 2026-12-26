import { createElement, Fragment, type ReactNode } from "react";

/**
 * A few short facts on one line (a time, what it waits for, which key),
 * each kept whole: a line too narrow for them all breaks between two. Each
 * brings the dot before it, and the first of a line has its own cut off
 * at the edge, so no line begins or ends with one.
 */
export function Parts({ of }: { of: (string | false | null | undefined)[] }) {
  const parts = of.filter((part): part is string => Boolean(part));
  return (
    <span className="block overflow-x-clip">
      <span className="-ml-3 flex flex-wrap">
        {parts.map((part, index) => (
          <span key={part} className="flex min-w-0">
            <span className="w-3 shrink-0 text-center whitespace-pre">
              {index > 0 && " · "}
            </span>
            <span className="min-w-0">{part}</span>
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * @用户名 in a narrow row: one too long for its line breaks after its own
 * _ - or ., before anywhere else.
 */
export function Handle({ username }: { username: string }) {
  const pieces: ReactNode[] = ["@"];
  for (const piece of username.split(/([_.-]+)/)) {
    pieces.push(piece);
    if (/^[_.-]/.test(piece)) pieces.push(createElement("wbr"));
  }
  return createElement(Fragment, null, ...pieces);
}
