import { Globe } from "lucide-react";
import type { ReactNode } from "react";

// What every page of somebody else's shown in a frame here shares: the
// 附带网页 beside a 红包 (attached-page.tsx, docs/attached-page-design.md) and
// a 判定器's page to fill its params on (params-page.tsx, docs/judge-wake-
// design.md §7.2).

/** The page's mark wherever it is named: a globe on the 红包's red. */
export function PageMark({ small = false }: { small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full bg-accent text-on-accent shadow-sm transition-[width,height] duration-[260ms] ${
        small ? "size-5" : "size-8"
      }`}
    >
      <Globe
        className={`transition-[width,height] duration-[260ms] ${small ? "size-3" : "size-4"}`}
      />
    </span>
  );
}

/** The 站长's LINUX DO username: whom to tell about a page that breaks the rules. */
const OWNER = "lafish";

/**
 * Asked before a site's page first loads in this browser (attached-page
 * §2.5): `what` it is and sees, the warning, and the answers.
 */
export function RiskWords({
  titleId,
  title,
  what,
  children,
}: {
  titleId: string;
  title: string;
  what: string;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col gap-4">
      <div className="grid gap-1">
        <h2 id={titleId} className="text-lg font-semibold text-ink">
          {title}
        </h2>
        <p className="text-sm text-ink-2">
          {what}
          不要在里面付款、转账或做任何交易；发现违规推广，请联系站长{" "}
          <a
            href={`https://linux.do/u/${OWNER}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent-ink underline underline-offset-2"
          >
            @{OWNER}
          </a>
          。
        </p>
      </div>
      <p className="text-xs text-ink-3">确认后，这个网站下次直接打开。</p>
      <div className="flex flex-wrap justify-end gap-2">{children}</div>
    </div>
  );
}
