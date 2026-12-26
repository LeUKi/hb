import type { useSearchText } from "../shell/use-search-text";
import { SearchBox } from "../views/admin/admin-frame";

/** The box over a list that searches it (useSearchText). */
export function ListSearch({
  search,
  label,
  placeholder = label,
}: {
  search: ReturnType<typeof useSearchText>;
  label: string;
  placeholder?: string;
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
    </div>
  );
}
