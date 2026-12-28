/**
 * 打开附带网页？ (docs/attached-page-design.md §2.5): before a site's page
 * first loads in this browser, the viewer accepts what it is, in the
 * page's window. Accepted sites are kept here, by host; 收起 is not kept.
 * A 判定器's page to fill its params on is asked about apart (docs/judge-
 * wake-design.md §7.2): it is told more, and by the sender.
 */
const ACCEPTED = { page: "hb.page-sites", form: "hb.form-sites" } as const;
type Use = keyof typeof ACCEPTED;
const ACCEPTED_MAX = 200;
/** Where storage is not kept (a private window): this load's. */
const acceptedNow = { page: new Set<string>(), form: new Set<string>() };

function acceptedList(use: Use): string[] {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(ACCEPTED[use]) ?? "[]",
    );
    return Array.isArray(saved)
      ? saved.filter((site): site is string => typeof site === "string")
      : [];
  } catch {
    return [];
  }
}

export function siteAccepted(site: string, use: Use = "page") {
  return acceptedNow[use].has(site) || acceptedList(use).includes(site);
}

export function acceptSite(site: string, use: Use = "page") {
  acceptedNow[use].add(site);
  try {
    localStorage.setItem(
      ACCEPTED[use],
      JSON.stringify(
        [...acceptedList(use).filter((saved) => saved !== site), site].slice(
          -ACCEPTED_MAX,
        ),
      ),
    );
  } catch {
    // Kept for this load only.
  }
}
