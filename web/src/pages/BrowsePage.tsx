import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { listings } from "../api/endpoints";
import type { ListingQuery, ListingSort } from "../api/types";
import { ListingCard } from "../components/ListingCard";
import { Button, Empty, ErrorState, Pagination, Skeleton } from "../components/ui";
import { pluralize } from "../lib/format";
import { useAsync } from "../lib/useAsync";

const SORT_LABELS: Record<ListingSort, string> = {
  newest: "Newest",
  rating: "Top rated",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
};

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

  const [text, setText] = useState(query.q ?? "");
  const [minPrice, setMinPrice] = useState(params.get("minPrice") ?? "");
  const [maxPrice, setMaxPrice] = useState(params.get("maxPrice") ?? "");
  useEffect(() => { setText(params.get("q") ?? ""); }, [params]);

  function update(changes: Record<string, string | number | undefined>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined || v === "") next.delete(k);
      else next.set(k, String(v));
    }
    if (!("page" in changes)) next.delete("page"); // any filter change returns to page 1
    setParams(next);
  }

  function applyText(e: FormEvent) {
    e.preventDefault();
    update({ q: text.trim() || undefined });
  }

  const activeCategory = cats.data?.categories.find((c) => c.slug === query.category);
  const hasFilters = Boolean(query.q || query.category || query.skill || query.minPrice !== undefined || query.maxPrice !== undefined);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{activeCategory ? activeCategory.name : query.skill ? `Services by people skilled in “${query.skill}”` : "Explore services"}</h1>
          <p>{results.data ? pluralize(results.data.total, "service") + " available" : " "}</p>
        </div>
        <form className="search-bar" style={{ marginTop: 0, flex: "1 1 320px", maxWidth: 440 }} role="search" onSubmit={applyText}>
          <label htmlFor="browse-q" className="visually-hidden">Search</label>
          <input id="browse-q" className="input" placeholder="Search services" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit">Search</Button>
        </form>
      </div>

      <div className="sidebar-layout">
        <aside className="stack filters" aria-label="Filters">
          <div className="stack-sm">
            <span className="label">Category</span>
            <div className="chips">
              <button className={`chip ${!query.category ? "active" : ""}`} onClick={() => update({ category: undefined })}>All</button>
              {cats.data?.categories.map((c) => (
                <button key={c.slug} className={`chip ${query.category === c.slug ? "active" : ""}`} aria-pressed={query.category === c.slug}
                  onClick={() => update({ category: c.slug })}>{c.name}</button>
              ))}
            </div>
          </div>
          <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); update({ minPrice: minPrice || undefined, maxPrice: maxPrice || undefined }); }}>
            <span className="label">Price (KSC)</span>
            <div className="form-row" style={{ gap: 8, gridTemplateColumns: "1fr 1fr" }}>
              <div className="field"><label htmlFor="minp">Min</label><input id="minp" className="input" inputMode="numeric" pattern="\d*" value={minPrice} onChange={(e) => setMinPrice(e.target.value.replace(/\D/g, ""))} /></div>
              <div className="field"><label htmlFor="maxp">Max</label><input id="maxp" className="input" inputMode="numeric" pattern="\d*" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/\D/g, ""))} /></div>
            </div>
            <Button tone="secondary" size="sm" type="submit">Apply price</Button>
          </form>
          <div className="field">
            <label htmlFor="sort" className="label">Sort by</label>
            <select id="sort" className="select" value={query.sort} onChange={(e) => update({ sort: e.target.value === "newest" ? undefined : e.target.value })}>
              {Object.entries(SORT_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {hasFilters && (
            <Button tone="ghost" size="sm" onClick={() => { setMinPrice(""); setMaxPrice(""); setParams(new URLSearchParams()); }}>Clear all filters</Button>
          )}
        </aside>

        <section aria-live="polite" aria-busy={results.loading}>
          {results.error ? (
            <ErrorState error={results.error} onRetry={results.reload} />
          ) : results.loading && !results.data ? (
            <div className="grid grid-listings">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={220} />)}</div>
          ) : results.data && results.data.items.length > 0 ? (
            <>
              <div className="grid grid-listings" style={{ opacity: results.loading ? 0.6 : 1 }}>
                {results.data.items.map((l) => <ListingCard key={l.id} listing={l} />)}
              </div>
              <Pagination page={results.data.page} totalPages={results.data.totalPages} onPage={(p) => update({ page: p })} />
            </>
          ) : (
            <Empty title="Nothing matches yet">
              {hasFilters ? "Try a broader search or clear some filters." : "No one has offered a service yet."}
            </Empty>
          )}
        </section>
      </div>
    </>
  );
}
