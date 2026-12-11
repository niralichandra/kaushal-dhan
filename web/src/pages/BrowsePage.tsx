import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { listings } from "../api/endpoints";
import type { ListingQuery, ListingSort } from "../api/types";
import { ListingCard } from "../components/ListingCard";
import { Button, Empty, ErrorState, Pagination, Skeleton } from "../components/ui";
import { pluralize } from "../lib/format";
import { useSlashToFocus } from "../lib/interaction";
import { useAsync } from "../lib/useAsync";

const SORT_LABELS: Record<ListingSort, string> = {
  newest: "Newest",
  rating: "Top rated",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
};

interface ActiveFilter {
  id: string;
  label: string;
  /** URL params to remove when this chip is dismissed. */
  clear: Record<string, undefined>;
}

const DEBOUNCE_MS = 350;

/** The fields that apply while typing. Kept apart from the URL so typing is never interrupted by a navigation. */
interface Draft { q: string; minPrice: string; maxPrice: string }
const draftOf = (p: URLSearchParams): Draft => ({ q: p.get("q") ?? "", minPrice: p.get("minPrice") ?? "", maxPrice: p.get("maxPrice") ?? "" });
const sameDraft = (a: Draft, b: Draft) => a.q === b.q && a.minPrice === b.minPrice && a.maxPrice === b.maxPrice;

const toInt = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

/** Search state lives in the URL so results are linkable and the back button works. */
export function BrowsePage() {
  const [params, setParams] = useSearchParams();
  const query: ListingQuery = {
    q: params.get("q") ?? undefined,
    category: params.get("category") ?? undefined,
    skill: params.get("skill") ?? undefined,
    minPrice: toInt(params.get("minPrice")),
    maxPrice: toInt(params.get("maxPrice")),
    sort: (params.get("sort") as ListingSort) in SORT_LABELS ? (params.get("sort") as ListingSort) : "newest",
    page: toInt(params.get("page")) ?? 1,
    pageSize: 12,
  };
  const key = params.toString();
  const results = useAsync(() => listings.search(query), [key]);
  const cats = useAsync(() => listings.categories(), []);

  const [draft, setDraft] = useState<Draft>(() => draftOf(params));
  const applied = useRef(draftOf(params)); // what the URL held when we last wrote or read it
  useSlashToFocus("browse-q");

  // Follow changes made elsewhere (back button, removed chip), but not our own, which may lag behind the typing.
  useEffect(() => {
    const fromUrl = draftOf(params);
    if (sameDraft(fromUrl, applied.current)) return;
    applied.current = fromUrl;
    setDraft(fromUrl);
  }, [params]);

  const priceConflict = draft.minPrice !== "" && draft.maxPrice !== "" && Number(draft.minPrice) > Number(draft.maxPrice);

  function applyDraft() {
    const next = { ...draft, q: draft.q.trim() };
    if (priceConflict || sameDraft(next, draftOf(params))) return;
    // One history entry per search, not one per keystroke: Back leaves the search in a single step.
    const refining = !sameDraft(draftOf(params), { q: "", minPrice: "", maxPrice: "" });
    applied.current = next;
    update({ ...next }, refining);
  }
  useEffect(() => {
    const timer = window.setTimeout(applyDraft, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, params]);

  function update(changes: Record<string, string | number | undefined>, replace = false) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === "") next.delete(k);
      else next.set(k, String(v));
    }
    if (!("page" in changes)) next.delete("page"); // any filter change returns to page 1
    setParams(next, { replace });
  }

  function applyNow(e: FormEvent) {
    e.preventDefault();
    applyDraft();
  }

  const activeCategory = cats.data?.categories.find((c) => c.slug === query.category);

  // Every active filter as a removable chip. Sort is a view preference, not a filter, so it isn't listed
  // and survives "Reset all".
  const activeFilters: ActiveFilter[] = [];
  if (query.q) activeFilters.push({ id: "q", label: `Search: “${query.q}”`, clear: { q: undefined } });
  if (query.category) activeFilters.push({ id: "category", label: activeCategory?.name ?? query.category, clear: { category: undefined } });
  if (query.skill) activeFilters.push({ id: "skill", label: `Skill: ${query.skill}`, clear: { skill: undefined } });
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    const { minPrice: lo, maxPrice: hi } = query;
    const label = lo !== undefined && hi !== undefined ? `${lo}–${hi} KSC` : lo !== undefined ? `${lo}+ KSC` : `Up to ${hi} KSC`;
    activeFilters.push({ id: "price", label: `Price: ${label}`, clear: { minPrice: undefined, maxPrice: undefined } });
  }
  const hasFilters = activeFilters.length > 0;

  function resetFilters() {
    setDraft({ q: "", minPrice: "", maxPrice: "" }); // also drops anything typed but not applied yet
    update({ q: undefined, category: undefined, skill: undefined, minPrice: undefined, maxPrice: undefined });
    document.getElementById("browse-q")?.focus(); // the removed chips took focus with them
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{activeCategory ? activeCategory.name : query.skill ? `Services by people skilled in “${query.skill}”` : "Explore services"}</h1>
          <p>{results.data ? pluralize(results.data.total, "service") + " available" : " "}</p>
        </div>
        <form className="search-bar" style={{ marginTop: 0, flex: "1 1 320px", maxWidth: 440 }} role="search" onSubmit={applyNow}>
          <label htmlFor="browse-q" className="visually-hidden">Search</label>
          <div className="search-field">
            <input id="browse-q" className="input" placeholder="Search services" autoComplete="off" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
            {results.loading && results.data ? <span className="spinner search-status" aria-hidden />
              : !draft.q && <kbd className="kbd" aria-hidden title="Press / to search">/</kbd>}
          </div>
        </form>
      </div>

      {hasFilters && (
        <div className="active-filters" role="region" aria-label="Active filters">
          <span className="small muted">Filtered by</span>
          <ul className="chips">
            {activeFilters.map((f) => (
              <li key={f.id}>
                <button type="button" className="chip chip-removable" aria-label={`Remove filter ${f.label}`} onClick={() => update(f.clear)}>
                  {f.label}<span aria-hidden className="x">×</span>
                </button>
              </li>
            ))}
          </ul>
          <Button tone="ghost" size="sm" className="reset-filters" onClick={resetFilters}>
            Reset all{activeFilters.length > 1 ? ` (${activeFilters.length})` : ""}
          </Button>
        </div>
      )}

      <div className="sidebar-layout">
        <aside className="stack filters" aria-label="Filters">
          <div className="stack-sm">
            <span className="label">Category</span>
            <div className="chips">
              <button className={`chip ${!query.category ? "active" : ""}`} aria-pressed={!query.category} onClick={() => update({ category: undefined })}>All</button>
              {cats.data?.categories.map((c) => (
                <button key={c.slug} className={`chip ${query.category === c.slug ? "active" : ""}`} aria-pressed={query.category === c.slug}
                  onClick={() => update({ category: c.slug })}>{c.name}</button>
              ))}
            </div>
          </div>
          <form className="stack-sm" onSubmit={applyNow}>
            <span className="label">Price (KSC)</span>
            <div className="form-row" style={{ gap: 8, gridTemplateColumns: "1fr 1fr" }}>
              <div className="field"><label htmlFor="minp">Min</label><input id="minp" className="input" inputMode="numeric" pattern="\d*" value={draft.minPrice} aria-invalid={priceConflict || undefined} onChange={(e) => setDraft({ ...draft, minPrice: e.target.value.replace(/\D/g, "") })} /></div>
              <div className="field"><label htmlFor="maxp">Max</label><input id="maxp" className="input" inputMode="numeric" pattern="\d*" value={draft.maxPrice} aria-invalid={priceConflict || undefined} onChange={(e) => setDraft({ ...draft, maxPrice: e.target.value.replace(/\D/g, "") })} /></div>
            </div>
            {priceConflict && <span className="small" style={{ color: "var(--danger)" }} role="status">Min is higher than max.</span>}
            <button type="submit" className="visually-hidden" tabIndex={-1} aria-hidden>Apply</button>
          </form>
          <div className="field">
            <label htmlFor="sort" className="label">Sort by</label>
            <select id="sort" className="select" value={query.sort} onChange={(e) => update({ sort: e.target.value === "newest" ? undefined : e.target.value })}>
              {Object.entries(SORT_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </aside>

        <section aria-busy={results.loading}>
          <p className="visually-hidden" aria-live="polite">{results.data && !results.loading ? `${pluralize(results.data.total, "service")} found` : ""}</p>
          {results.error ? (
            <ErrorState error={results.error} onRetry={results.reload} />
          ) : results.loading && !results.data ? (
            <div className="grid grid-listings">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={220} />)}</div>
          ) : results.data && results.data.items.length > 0 ? (
            <>
              <div className={`grid grid-listings ${results.loading ? "refreshing" : ""}`}>
                {results.data.items.map((l) => <ListingCard key={l.id} listing={l} />)}
              </div>
              <Pagination page={results.data.page} totalPages={results.data.totalPages} onPage={(p) => update({ page: p })} />
            </>
          ) : (
            <Empty title="Nothing matches yet" action={hasFilters ? <Button onClick={resetFilters}>Reset filters</Button> : undefined}>
              {hasFilters ? "Try a broader search, or remove a filter above." : "No one has offered a service yet."}
            </Empty>
          )}
        </section>
      </div>
    </>
  );
}
