import {
  adminPageSize,
  decodeActivityEmoji,
  fromForumEmoji,
  normalizeActivityUuid,
  normalizeTopicLink,
} from "@hb/contracts";
import type { z } from "zod";
import { ActivityError } from "../activities/errors";
import { ActivityValidationError } from "../activities/routes";
import type { ApiBindings } from "../env";

export type BindValue = string | number | null;
export type Cursor = { createdAt: number; id: string };

export function asInt(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.trunc(value)
    : 0;
}

export function encodeCursor(row: Cursor | undefined) {
  return row ? `${row.createdAt}:${row.id}` : null;
}

export function parseCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  const match =
    /^(\d{1,16}):([A-Za-z0-9_-][A-Za-z0-9_-]{0,100}|[a-f0-9-]{36})$/i.exec(
      value,
    );
  if (!match) throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  const createdAt = Number(match[1]);
  if (!Number.isSafeInteger(createdAt))
    throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  return { createdAt, id: match[2] ?? "" };
}

export function parseAdminQuery<T extends z.ZodType>(
  schema: T,
  query: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(query);
  if (parsed.success) return parsed.data;
  throw new ActivityValidationError(
    parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  );
}

export function parseFilter<T extends z.ZodType>(
  schema: T,
  value: unknown,
  path: string,
): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ActivityValidationError([
    { path, message: parsed.error.issues[0]?.message ?? "筛选条件无效" },
  ]);
}

export function parseOptionalSafeInt(
  value: string | number | undefined,
  path: string,
) {
  if (value === undefined) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new ActivityValidationError([{ path, message: "日期筛选无效" }]);
  return number;
}

/**
 * Whether a column holds the words typed, letters of either case. Not LIKE:
 * D1 takes a pattern of 50 bytes at most, and 17 汉字 are more, so a whole
 * title pasted in was a 500. It reads the same rows: a pattern with a % in
 * front never used an index either.
 */
export const contains = (column: string, at = "?") =>
  `instr(lower(${column}),lower(${at}))>0`;

export function parseActivitySearch(
  value: string,
  origin?: string,
): ReturnType<typeof parseActivityText> {
  // A link copied from a forum post, each emoji a :name: (fromForumEmoji).
  const forum = fromForumEmoji(value);
  if (forum !== value) {
    const found = parseActivityText(forum, origin);
    if (found.kind === "activity") return found;
  }
  return parseActivityText(value, origin);
}

export function parseActivityText(value: string, origin?: string) {
  const q = value.trim();
  if (!q) return { kind: "empty" as const };
  const uuid = normalizeActivityUuid(q) ?? decodeActivityEmoji(q);
  if (uuid) return { kind: "activity" as const, id: uuid };
  const topic = normalizeTopicLink(q);
  if (topic) return { kind: "topic" as const, ...topic };
  try {
    const url = new URL(q);
    if (
      origin &&
      url.origin === new URL(origin).origin &&
      !url.username &&
      !url.password
    ) {
      const parts = url.pathname
        .split("/")
        .filter(Boolean)
        .map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return part;
          }
        });
      // /🧧/<表情码>, and its sender pages (📝 📊 🧾).
      if (parts[0] === "🧧" && parts.length >= 2 && parts.length <= 3) {
        const id = decodeActivityEmoji(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
      if (parts[0] === "activities" && parts.length === 2) {
        const id = normalizeActivityUuid(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
      if (parts[0] === "e" && parts.length === 2) {
        const id = decodeActivityEmoji(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
    }
  } catch {
    // Plain names fall through to substring search.
  }
  return { kind: "title" as const, title: q };
}

export function appendCursor(
  where: string[],
  values: BindValue[],
  cursor: Cursor | null,
  alias = "",
) {
  if (!cursor) return;
  const prefix = alias ? `${alias}.` : "";
  where.push(
    `(${prefix}created_at < ? OR (${prefix}created_at = ? AND ${prefix}id < ?))`,
  );
  values.push(cursor.createdAt, cursor.createdAt, cursor.id);
}

export function nextCursor<T extends Cursor>(items: T[]) {
  return items.length > adminPageSize
    ? encodeCursor(items[adminPageSize - 1])
    : null;
}

export function page<T>(items: T[]) {
  return items.slice(0, adminPageSize);
}

/**
 * A list page's rows, and on the first page (no cursor) how many match the
 * filters: `count` is the same query without the cursor, counted.
 */
export async function rowsWithTotal(
  env: ApiBindings,
  list: D1PreparedStatement,
  count: D1PreparedStatement | null,
) {
  if (!count)
    return {
      rows: (await list.all<Record<string, unknown>>()).results,
      total: undefined,
    };
  const [rows, total] = await env.DB.batch<Record<string, unknown>>([
    list,
    count,
  ]);
  return {
    rows: rows?.results ?? [],
    total: asInt(total?.results[0]?.count),
  };
}

export function activityAuthor(row: Record<string, unknown>) {
  return {
    id: String(row.author_id),
    username: String(row.authorUsername ?? ""),
    displayName: String(row.authorDisplayName ?? ""),
    avatarUrl: row.authorAvatarUrl == null ? null : String(row.authorAvatarUrl),
  };
}
