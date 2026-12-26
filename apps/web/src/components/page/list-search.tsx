import { formatCount } from "@hb/contracts";
import type { useSearchText } from "../shell/use-search-text";
import { SearchBox } from "../views/admin/admin-frame";

/** The box over a list that searches it (useSearchText). */
export function ListSearch({
  search,
  label,
  placeholder = label,
  found,
}: {
  search: ReturnType<typeof useSearchText>;
  label: string;
  placeholder?: string;
  /** How many it found, once that is read: said to a screen reader. */
  found?: number | null | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-1 basis-64" {...search.compose}>
      <SearchBox
        label={label}
        placeholder={placeholder}
        maxLength={search.max}
        value={search.typed}
        onChange={search.type}
      />
      <span role="status" className="sr-only">
        {!search.q || typeof found !== "number"
          ? ""
          : found > 0
            ? `找到 ${formatCount(found)} 个`
            : "没有找到"}
      </span>
    </div>
  );
}
