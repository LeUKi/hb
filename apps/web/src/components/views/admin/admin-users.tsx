import {
  ADMIN_USER_LEVELS,
  type AdminUserFish,
  type AdminUserLevel,
  type AdminUserListItem,
  type AdminUserLogin,
  type AdminUserSort,
  levelsText,
  TRUST_LEVEL_NAMES,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useAdminList, useAdminUser } from "../../../lib/admin";
import { useRefreshAdminUser } from "../../../lib/admin-users";
import { cn } from "../../../lib/cn";
import { clockLabel } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote } from "../../page/page";
import { PageLoad, resultOf } from "../../page/page-state";
import { useSearchStep } from "../../shell/use-search-choice";
import { Avatar } from "../../ui/avatar";
import { Field, Segmented, ToggleCards } from "../../ui/field";
import { Fish } from "../../ui/fish";
import { FilterGroup, type FilterTag, ListFilters } from "./admin-filters";
import {
  AdminFrame,
  countLine,
  ListDetail,
  listLoad,
  SearchBox,
  useSearchText,
} from "./admin-frame";
import { levelLabel, UserDetail, UserMarks } from "./admin-user-detail";

/** In the address as the page says it; the API calls 停用 disabled. */
type State = "all" | "active" | "inactive" | "silenced";

type Filters = {
  sort: AdminUserSort;
  levels: AdminUserLevel[];
  fish: AdminUserFish;
  login: AdminUserLogin;
  state: State;
};

const sortLabels: Record<AdminUserSort, string> = {
  created: "最新注册",
  login: "最近登录",
  idle: "最久没登录",
  fish: "🐟额最多",
  level: "等级最高",
};
const fishLabels: Record<AdminUserFish, string> = {
  all: "全部",
  has: "有🐟额",
  negative: "🐟额为负",
  plus: "PLUS",
  none: "没有🐟额",
};
const loginLabels: Record<AdminUserLogin, string> = {
  all: "全部",
  week: "7 天内",
  month: "30 天内",
  away: "超过 30 天",
};
/** The tag of a login filter: what it keeps, in a phrase. */
const loginTags: Record<AdminUserLogin, string> = {
  all: "",
  week: "7 天内登录",
  month: "30 天内登录",
  away: "超过 30 天没登录",
};
const stateLabels: Record<State, string> = {
  all: "全部",
  active: "可用",
  inactive: "停用",
  silenced: "禁言",
};

/** Lv0–Lv4 with LINUX DO's names, and those never read. */
const levelOptions = [
  ...TRUST_LEVEL_NAMES.map((name, level) => ({
    value: level as AdminUserLevel,
    title: `Lv${level}`,
    description: name,
  })),
  { value: "unknown" as const, title: "未知", description: "还没读到" },
];

const choiceOf = <T extends string>(
  labels: Record<T, string>,
  value: string | undefined,
  fallback: T,
): T => (value !== undefined && value in labels ? (value as T) : fallback);

/**
 * A 等级 as the address writes it: lv2, unknown (a bare 2 would come back
 * quoted, the router keeping it a string).
 */
const levelWord = (level: AdminUserLevel) =>
  level === "unknown" ? level : `lv${level}`;

function filtersOf(search: AdminSearch): Filters {
  const levels = search.level?.split(",") ?? [];
  return {
    sort: choiceOf(sortLabels, search.sort, "created"),
    levels: ADMIN_USER_LEVELS.filter((level) =>
      levels.includes(levelWord(level)),
    ),
    fish: choiceOf(fishLabels, search.fish, "all"),
    login: choiceOf(loginLabels, search.login, "all"),
    state: choiceOf(stateLabels, search.status, "all"),
  };
}

/** The filters as the address writes them: the defaults are left out. */
function searchOf(filters: Filters): Partial<AdminSearch> {
  return {
    sort: filters.sort === "created" ? undefined : filters.sort,
    level: filters.levels.length
      ? filters.levels.map(levelWord).join(",")
      : undefined,
    fish: filters.fish === "all" ? undefined : filters.fish,
    login: filters.login === "all" ? undefined : filters.login,
    status: filters.state === "all" ? undefined : filters.state,
  };
}

const defaults: Filters = {
  sort: "created",
  levels: [],
  fish: "all",
  login: "all",
  state: "all",
};

/** "Lv2、Lv3", "Lv2 及以上、未知": the levels picked. */
function levelTag(levels: readonly AdminUserLevel[]) {
  const known = levels.filter((level) => level !== "unknown");
  return [
    ...(known.length ? [levelsText(known)] : []),
    ...(levels.includes("unknown") ? ["未知"] : []),
  ].join("、");
}

/** Something available, owed or held: 有🐟额. */
const holdsFish = (user: AdminUserListItem) =>
  user.fish !== null &&
  (user.fish.availableMinor !== 0 || user.fish.lockedMinor > 0);

function RowBody({
  user,
  sort,
}: {
  user: AdminUserListItem;
  sort: AdminUserSort;
}) {
  // What the list is sorted by reads a shade darker.
  const sorted = (on: boolean) => (on ? "text-ink-2" : undefined);
  return (
    <>
      <Avatar name={user.displayName} src={user.avatarUrl} size={36} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base text-ink">
            {user.displayName}
          </span>
          <span className="truncate text-xs text-ink-3">@{user.username}</span>
          <UserMarks user={user} />
        </span>
        <span className="truncate text-xs text-ink-3">
          <span className={sorted(sort === "level")}>
            {levelLabel(user.trustLevel)}
          </span>
          {user.fish && holdsFish(user) && (
            <>
              {" · "}
              <Fish
                minor={user.fish.availableMinor}
                className={
                  user.fish.availableMinor < 0
                    ? "text-danger"
                    : sorted(sort === "fish")
                }
              />
            </>
          )}
          {" · "}
          <span className={sorted(sort !== "level" && sort !== "fish")}>
            {sort === "created"
              ? `${clockLabel(user.createdAt)} 注册`
              : user.lastLoginAt
                ? `${clockLabel(user.lastLoginAt)} 登录`
                : "注册后没再登录"}
          </span>
        </span>
      </span>
    </>
  );
}

/** How many of the order and filters are not the default. */
function changedCount(filters: Filters) {
  return Object.values(searchOf(filters)).filter(Boolean).length;
}

/** A one-line switcher's options, from its labels. */
const optionsOf = <T extends string>(labels: Record<T, string>) =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => ({
    value,
    label,
  }));

/**
 * /admin/users 用户: everyone who has signed in, newest first unless sorted
 * otherwise, narrowed by 等级, 🐟额, login and state. 可用 / 停用 and 等级
 * follow the LINUX DO account at each sign-in, and admins come from the
 * deployment's settings, so there is nothing to switch about a person here;
 * what they made (打赏卡, 个人令牌, 开放接口密钥) can be stopped from their
 * detail (admin-user-detail.tsx).
 */
export function AdminUsers({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/users" });
  const write = (patch: Partial<AdminSearch>) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
    });
  const text = useSearchText(search.q, (q) => write({ q }));
  // In the address, so a reload or the way back keeps them.
  const filters = filtersOf(search);
  const setFilters = (patch: Partial<Filters>) =>
    write(searchOf({ ...filters, ...patch }));
  // The chosen row, in the address: a reload, a link from another page or
  // the way back finds it open, listed here or not.
  const selected = useSearchStep("id");
  const listQuery = useAdminList("users", {
    q: text.q || undefined,
    state:
      filters.state === "all"
        ? undefined
        : filters.state === "inactive"
          ? "disabled"
          : filters.state,
    sort: filters.sort === "created" ? undefined : filters.sort,
    level: filters.levels.length ? filters.levels.join(",") : undefined,
    fish: filters.fish === "all" ? undefined : filters.fish,
    login: filters.login === "all" ? undefined : filters.login,
  });
  const detail = useAdminUser(selected.value);
  const refresh = useRefreshAdminUser(selected.value);
  const busy = listQuery.isPlaceholderData;
  const list = useQueryLazyList({
    hasNextPage: listQuery.hasNextPage && !busy,
    isFetchingNextPage: listQuery.isFetchingNextPage,
    isFetchNextPageError: listQuery.isFetchNextPageError,
    fetchNextPage: listQuery.fetchNextPage,
    pageCount: listQuery.data?.pages.length ?? 0,
  });
  const pages = listQuery.data?.pages ?? [];
  const total = pages[0]?.total;
  const seen = new Set<string>();
  const users = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
  // Each condition in force, removable on its own.
  const tag = (
    key: string,
    label: string,
    clear: Partial<Filters>,
  ): FilterTag => ({ key, label, onClear: () => setFilters(clear) });
  const tags = [
    tag(
      "sort",
      filters.sort === "created" ? "" : `排序：${sortLabels[filters.sort]}`,
      { sort: "created" },
    ),
    tag("level", levelTag(filters.levels), { levels: [] }),
    tag("fish", filters.fish === "all" ? "" : fishLabels[filters.fish], {
      fish: "all",
    }),
    tag("login", loginTags[filters.login], { login: "all" }),
    tag("state", filters.state === "all" ? "" : stateLabels[filters.state], {
      state: "all",
    }),
  ];

  return (
    // The search and filters stay once shown; the list loads in place.
    <PageLoad load={listLoad(listQuery, refresh)} area frame>
      <AdminFrame>
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox
            label="搜索用户"
            value={text.value}
            onChange={text.onChange}
            maxLength={200}
            placeholder="用户名、昵称、本站 ID 或 LINUX DO ID"
          />
          <ListFilters
            title="筛选用户"
            changed={changedCount(filters)}
            onClear={() => setFilters(defaults)}
            total={total}
            unit="人"
            busy={busy}
            tags={tags}
          >
            <FilterGroup title="排序" inline>
              <Segmented
                size="sm"
                label="排序"
                value={filters.sort}
                onChange={(sort) => setFilters({ sort })}
                options={optionsOf(sortLabels)}
              />
            </FilterGroup>
            <FilterGroup title="等级">
              <Field
                label="等级"
                labelHidden
                hint="登录时从 LINUX DO 读到；10 月 22 日以后没登录过的是未知。"
              >
                <ToggleCards
                  label="等级"
                  values={filters.levels}
                  options={levelOptions}
                  onChange={(levels) => setFilters({ levels })}
                />
              </Field>
            </FilterGroup>
            <FilterGroup title="🐟额" inline>
              <Segmented
                size="sm"
                label="🐟额"
                value={filters.fish}
                onChange={(fish) => setFilters({ fish })}
                options={optionsOf(fishLabels)}
              />
            </FilterGroup>
            <FilterGroup title="登录" inline>
              <Segmented
                size="sm"
                label="登录"
                value={filters.login}
                onChange={(login) => setFilters({ login })}
                options={optionsOf(loginLabels)}
              />
            </FilterGroup>
            <FilterGroup title="状态" inline>
              <Segmented
                size="sm"
                label="账号状态"
                value={filters.state}
                onChange={(state) => setFilters({ state })}
                options={optionsOf(stateLabels)}
              />
            </FilterGroup>
          </ListFilters>
          <span
            className={cn(
              "ml-auto text-sm text-ink-3 transition-opacity",
              busy && "opacity-60",
            )}
          >
            {countLine(total, "人")}
          </span>
        </div>
        <ListDetail
          items={users}
          list={list}
          total={total}
          load={resultOf(listQuery)}
          selectedId={selected.value}
          onSelect={selected.choose}
          chosen={detail.data?.user}
          placeholder="点一个人看详情。"
          unit="人"
          noun="用户"
          empty={<EmptyNote title="没有符合条件的用户" text="换个筛选看看。" />}
          row={(user) => <RowBody user={user} sort={filters.sort} />}
          detail={(user) => (
            <UserDetail
              user={user}
              part={search.part}
              onPart={(part) => write({ part })}
            />
          )}
        />
      </AdminFrame>
    </PageLoad>
  );
}
