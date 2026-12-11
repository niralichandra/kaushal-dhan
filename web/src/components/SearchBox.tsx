import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { listings } from "../api/endpoints";
import type { Category, Listing } from "../api/types";
import { useSlashToFocus } from "../lib/interaction";
import { Button, Ksc } from "./ui";

const DEBOUNCE_MS = 200;

interface Option { key: string; to: string; listing?: Listing; category?: Category }

/** Home page search with live suggestions (WAI-ARIA combobox: ↑/↓ to move, Enter to open, Escape to close). */
export function SearchBox({ categories }: { categories: Category[] }) {
  const navigate = useNavigate();
  const listId = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // By key, not position: results that arrive while someone is moving through the list must not change their choice.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [found, setFound] = useState<{ q: string; items: Listing[] }>({ q: "", items: [] });
  useSlashToFocus("home-search");

  const q = text.trim();
  useEffect(() => {
    if (q.length < 2) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      // Suggestions are optional: on an error the form still works as a plain search.
      listings.search({ q, pageSize: 5 }).then((r) => { if (!stale) setFound({ q, items: r.items }); }, () => {});
    }, DEBOUNCE_MS);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [q]);

  const ready = q.length >= 2 && found.q === q;
  const options: Option[] = q.length < 2 ? [] : [
    ...categories.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 2)
      .map((c) => ({ key: `c-${c.slug}`, to: `/listings?category=${c.slug}`, category: c })),
    // While the next results load, keep showing the previous ones instead of flickering.
    ...found.items.map((l) => ({ key: `l-${l.id}`, to: `/listings/${l.id}`, listing: l })),
  ];
  const active = options.findIndex((o) => o.key === activeKey);
  const expanded = open && options.length > 0;
  const nothing = open && ready && options.length === 0;

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") { setOpen(false); setActiveKey(null); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (options.length === 0) return;
    e.preventDefault();
    setOpen(true);
    // -1 is the text field itself, so moving past either end returns to what was typed.
    const n = options.length + 1;
    setActiveKey(options[((active + 1 + (e.key === "ArrowDown" ? 1 : -1) + n) % n) - 1]?.key ?? null);
  }

  return (
    <form className="search-bar search-combo" role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const chosen = expanded ? options[active] : undefined;
        navigate(chosen?.to ?? (q ? `/listings?q=${encodeURIComponent(q)}` : "/listings"));
      }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <label htmlFor="home-search" className="visually-hidden">Search services</label>
      <div className="search-field">
        <input id="home-search" className="input" placeholder="Try “logo”, “tutoring”, “translation”…" value={text} autoComplete="off"
          role="combobox" aria-expanded={expanded} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
          onChange={(e) => { setText(e.target.value); setOpen(true); setActiveKey(null); }}
          onFocus={() => setOpen(true)} onKeyDown={onKeyDown} />
        {!text && <kbd className="kbd" aria-hidden title="Press / to search">/</kbd>}
        {/* mousedown would blur the input and close the list before the click lands */}
        <ul className="suggestions" id={listId} role="listbox" aria-label="Suggestions" hidden={!expanded} onMouseDown={(e) => e.preventDefault()}>
          {options.map((o, i) => (
            <li key={o.key} id={`${listId}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActiveKey(o.key)} onClick={() => navigate(o.to)}>
              {o.category ? (
                <><span>{o.category.name}</span><span className="small muted">Category</span></>
              ) : (
                <><span className="ellipsis">{o.listing!.title}<span className="small muted"> · {o.listing!.providerName}</span></span><Ksc amount={o.listing!.priceKsc} /></>
              )}
            </li>
          ))}
        </ul>
        {nothing && <div className="suggestions suggestions-none small muted" role="status">No services match “{q}” yet.</div>}
      </div>
      <Button type="submit" size="lg">Search</Button>
    </form>
  );
}
