import {
  decodeActivityEmoji,
  fromForumEmoji,
  normalizeActivityUuid,
  normalizeTopicLink,
} from "@hb/contracts";
import { type SQL, sql } from "drizzle-orm";
import { activities, users } from "../db/schema";
import { ActivityError } from "./errors";

// 红包记录's search (redesign 07 §3): one box for a 红包's name, or for a
// link pasted into it. As 网站管理's 红包 search reads one (admin/routes.ts).

/** A link of 14 emoji, each percent-encoded or a forum's :name:, fits. */
export const RECORD_SEARCH_MAX = 500;

export type RecordSearch =
  | { kind: "activity"; id: string }
  | { kind: "topic"; topicId: string }
  | { kind: "text"; text: string };

const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The 红包 or the post a pasted link names; null for any other words. */
function linked(value: string, origin?: string): RecordSearch | null {
  const id = normalizeActivityUuid(value) ?? decodeActivityEmoji(value);
  if (id) return { kind: "activity", id };
  // Every 红包 of the topic: its address names whichever post was in view.
  const topic = normalizeTopicLink(value);
  if (topic) return { kind: "topic", topicId: topic.topicId };
  if (!origin || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.origin !== new URL(origin).origin) return null;
  // /🧧/<码> with its sender pages, /e/<码>, /activities/<uuid>.
  const [place, code = ""] = url.pathname
    .split("/")
    .filter(Boolean)
    .map(decoded);
  const found =
    place === "🧧" || place === "e"
      ? decodeActivityEmoji(code)
      : place === "activities"
        ? normalizeActivityUuid(code)
        : null;
  return found ? { kind: "activity", id: found } : null;
}

export function recordSearch(
  value: unknown,
  origin?: string,
): RecordSearch | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > RECORD_SEARCH_MAX)
    throw new ActivityError(
      400,
      "INVALID_SEARCH",
      `搜索内容最多 ${RECORD_SEARCH_MAX} 个字`,
    );
  const text = value.trim();
  if (!text) return null;
  return (
    linked(text, origin) ??
    // Copied from a forum post, each emoji a :name: there.
    linked(fromForumEmoji(text), origin) ?? { kind: "text", text }
  );
}

/** In a list's cursor: a page goes on only in the search it came from. */
export const recordSearchScope = (search: RecordSearch | null) =>
  search ? `:${encodeURIComponent(Object.values(search).join(" "))}` : "";

/** SQL: whether it holds these words. No LIKE: D1 allows it 50 bytes. */
const holds = (column: SQL | typeof activities.title, text: string) =>
  sql`instr(lower(${column}),lower(${text}))>0`;

/**
 * SQL: the rows of `activities` it finds, by name and, with `author`, by
 * whose they are (read per row that its name did not match).
 */
export function recordSearchSql(
  search: RecordSearch | null,
  { author = false } = {},
) {
  if (!search) return undefined;
  if (search.kind === "activity") return sql`${activities.id}=${search.id}`;
  if (search.kind === "topic")
    return sql`${activities.topicId}=${search.topicId}`;
  const title = holds(activities.title, search.text);
  if (!author) return title;
  const name = search.text.replace(/^@(?=.)/u, "");
  return sql`(${title} OR EXISTS(SELECT 1 FROM ${users} u WHERE u.id=${activities.authorId}
    AND (${holds(sql.raw("u.display_name"), name)} OR ${holds(sql.raw("u.username"), name)})))`;
}
