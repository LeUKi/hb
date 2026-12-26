import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import type { AdminSearch } from "../../../router";
import { useQueryLazyList } from "../../page/lazy-list";
import { resultOf } from "../../page/page-state";
import { useSearchStep } from "../../shell/use-search-choice";
import { Segmented } from "../../ui/field";
import { FilterGroup, type FilterTag, ListFilters } from "./admin-filters";
import { ListCount, ListDetail, SearchBox, useSearchText } from "./admin-frame";

// What 🐟额's lists share (redesign/07 §10): a search box and 筛选 over the
// rows, both kept in the address, 20 rows at a time, and the chosen row's
// detail, which opens for a link to a row that is not among those read.

/** Writes some of the address, on the same history entry. */
export function useBalanceAddress() {
  const navigate = useNavigate({ from: "/admin/balance" });
  return (patch: AdminSearch) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
      // Kept: whether the chosen row was a step (useSearchStep).
      state: true,
    });
}

/** One 筛选: one of a few, the first (undefined) being all of them. */
export type BalanceFilter = {
  key: "anomaly" | "state" | "type";
  title: string;
  options: { value: string | undefined; label: string; tag?: string }[];
};

/** The address's value of a filter, if it is one of its choices. */
export function chosenOf(search: AdminSearch, filter: BalanceFilter) {
  return filter.options.find((item) => item.value === search[filter.key])
    ?.value;
}

/** The search and 筛选 of a list, over its rows. */
export function BalanceTools({
  status,
  search,
  placeholder,
  noun,
  filters,
  total,
  busy,
}: {
  /** The list's `status` in the address. */
  status: "all" | "withdrawals" | "transfers" | "adjustments";
  search: AdminSearch;
  /** What it can be found by. */
  placeholder: string;
  /** 转入, 转出, 转账, 调整. */
  noun: string;
  filters: BalanceFilter[];
  total: number | undefined;
  /** The list is still the last filter's. */
  busy: boolean;
}) {
  const address = useBalanceAddress();
  // With the list named: a link with only a `q` opened 转入 (viewOf), and
  // emptying that search must not leave for 要处理.
  const write = (patch: AdminSearch) => address({ status, ...patch });
  const text = useSearchText(search.q, (q) => write({ q }));
  const tags: FilterTag[] = filters.map((filter) => {
    const value = chosenOf(search, filter);
    const option = filter.options.find((item) => item.value === value);
    return {
      key: filter.key,
      label: value === undefined ? "" : (option?.tag ?? option?.label ?? value),
      onClear: () => write({ [filter.key]: undefined }),
    };
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SearchBox
        label={`搜索${noun}`}
        placeholder={placeholder}
        maxLength={200}
        value={text.value}
        onChange={text.onChange}
      />
      <ListFilters
        title={`筛选${noun}`}
        changed={tags.filter((tag) => tag.label !== "").length}
        onClear={() =>
          write({ anomaly: undefined, state: undefined, type: undefined })
        }
        total={total}
        unit="笔"
        busy={busy}
        tags={tags}
      >
        {filters.map((filter) => (
          <FilterGroup key={filter.key} title={filter.title} inline>
            <Segmented
              size="sm"
              label={filter.title}
              value={chosenOf(search, filter) ?? ""}
              onChange={(value) => write({ [filter.key]: value || undefined })}
              options={filter.options.map((option) => ({
                value: option.value ?? "",
                label: option.label,
              }))}
            />
          </FilterGroup>
        ))}
      </ListFilters>
      <ListCount total={total} unit="笔" busy={busy} />
    </div>
  );
}

/** The rows, and the chosen one's detail beside or over them. */
export function BalanceRows<T extends { id: string }>({
  query,
  items,
  total,
  chosen,
  chosenRead,
  listKey,
  row,
  detail,
  empty,
  noun,
}: {
  query: Omit<Parameters<typeof useQueryLazyList>[0], "pageCount"> &
    Parameters<typeof resultOf>[0];
  items: T[];
  total: number | undefined;
  /** The chosen row read on its own, when it is not among `items`. */
  chosen: T | null | undefined;
  /** That read, for the row that is not there to read (ListDetail). */
  chosenRead?: Parameters<typeof ListDetail>[0]["chosenRead"];
  /** Its search and filters (ListDetail). */
  listKey?: string;
  row: (item: T) => ReactNode;
  detail: (item: T) => ReactNode;
  empty: ReactNode;
  /** 转入, 转出, 转账, 调整; 要处理 holds two of them. */
  noun: string | ((item: T) => string);
}) {
  const selected = useSearchStep("id");
  // The chosen row as it was last listed: one just handled leaves 要处理
  // before it is read on its own, and its detail (a dialog in a narrow
  // window) stays open meanwhile.
  const listed = useRef<T | null>(null);
  listed.current =
    items.find((item) => item.id === selected.value) ??
    (listed.current?.id === selected.value ? listed.current : null);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: Math.ceil(items.length / 20),
    isPlaceholderData: query.isPlaceholderData,
  });
  return (
    <ListDetail
      items={items}
      list={list}
      total={total}
      load={resultOf(query)}
      selectedId={selected.value}
      onSelect={selected.select}
      chosen={chosen?.id === selected.value ? chosen : listed.current}
      chosenRead={chosenRead}
      listKey={listKey}
      placeholder="点一笔看详情。"
      unit="笔"
      noun={noun}
      empty={empty}
      row={row}
      detail={detail}
    />
  );
}
