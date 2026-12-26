import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../../lib/cn";
import type { AdminSearch } from "../../../router";

// One 网站管理 page to another's row (redesign/07 §10): a name in a detail
// opens that person, 红包 or payment there, its detail already open (`?id=`,
// which each list reads on its own when the row is not among those loaded).

export type AdminListPath =
  | "/admin"
  | "/admin/activities"
  | "/admin/users"
  | "/admin/payments"
  | "/admin/balance"
  | "/admin/points"
  | "/admin/roadmap"
  | "/admin/judge"
  | "/admin/audit"
  | "/admin/settings";

/** A name or title in running text that goes to another admin page. */
export function AdminLink({
  to,
  search,
  className,
  children,
}: {
  to: AdminListPath;
  search?: AdminSearch;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      search={search ?? {}}
      className={cn(
        "rounded-[4px] text-ink underline decoration-ink-3/50 underline-offset-3 transition-colors hover:decoration-ink",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** Someone, by their 本站 ID; without one (never signed in here), the name. */
export function UserLink({
  id,
  name,
  username,
}: {
  id: string | null | undefined;
  name: string;
  username?: string | null;
}) {
  const text = username ? `${name} @${username}` : name;
  return id ? (
    <AdminLink to="/admin/users" search={{ id }}>
      {text}
    </AdminLink>
  ) : (
    text
  );
}

/** A 红包, by its full id. */
export function ActivityLink({
  id,
  title,
}: {
  id: string | null | undefined;
  title: string;
}) {
  return id ? (
    <AdminLink to="/admin/activities" search={{ id }}>
      {title}
    </AdminLink>
  ) : (
    title
  );
}
