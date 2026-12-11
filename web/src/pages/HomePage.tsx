import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { listings } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { ListingCard } from "../components/ListingCard";
import { Button, Skeleton } from "../components/ui";
import { useAsync } from "../lib/useAsync";

function HeroArt() {
  // Abstract "exchange" motif: two circles of skill passing a credit between them.
  return (
    <svg className="hero-art" viewBox="0 0 400 400" role="img" aria-label="Two people exchanging skills">
      <circle cx="200" cy="200" r="180" fill="var(--surface-2)" />
      <circle cx="140" cy="170" r="70" fill="var(--brand)" />
      <circle cx="265" cy="235" r="70" fill="var(--accent-bright)" opacity="0.9" />
      <path d="M150 300 C 220 330, 300 300, 330 240" fill="none" stroke="var(--ink-2)" strokeWidth="3" strokeDasharray="6 8" strokeLinecap="round" />
      <path d="M250 105 C 180 75, 100 100, 75 160" fill="none" stroke="var(--ink-2)" strokeWidth="3" strokeDasharray="6 8" strokeLinecap="round" />
      <circle cx="205" cy="200" r="26" fill="var(--surface)" stroke="var(--accent)" strokeWidth="5" />
      <text x="205" y="207" textAnchor="middle" fontSize="18" fontWeight="700" fill="var(--accent)" fontFamily="system-ui">K</text>
    </svg>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const { me } = useAuth();
  const [q, setQ] = useState("");
  const cats = useAsync(() => listings.categories(), []);
  const latest = useAsync(() => listings.search({ sort: "newest", pageSize: 6 }), []);

  return (
    <>
      <section className="hero">
        <div>
          <div className="eyebrow">Skill-based community economy</div>
          <h1>Trade what you <em>know</em> for what you need.</h1>
          <p className="lead">
            Offer a service, earn Kaushal Credits, and spend them on help from your community.
            Credits are held safely in escrow until you're happy with the work.
          </p>
          <form className="search-bar" role="search" onSubmit={(e) => { e.preventDefault(); navigate(`/listings${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`); }}>
            <label htmlFor="home-search" className="visually-hidden">Search services</label>
            <input id="home-search" className="input" placeholder="Try “logo”, “tutoring”, “translation”…" value={q} onChange={(e) => setQ(e.target.value)} />
            <Button type="submit" size="lg">Search</Button>
          </form>
          {!me && <p className="small muted" style={{ marginTop: 12 }}>New members get <strong>100 KSC</strong> after verifying their email. <Link to="/register">Join free</Link></p>}
        </div>
        <HeroArt />
      </section>

      <section className="section" aria-labelledby="cats-h">
        <h2 id="cats-h">Browse by category</h2>
        <div className="chips">
          {cats.loading && Array.from({ length: 8 }, (_, i) => <Skeleton key={i} width={120} height={30} />)}
          {cats.data?.categories.map((c) => (
            <Link key={c.slug} to={`/listings?category=${c.slug}`} className="chip">
              {c.name}{c.listingCount > 0 && <span className="muted" style={{ marginLeft: 6 }}>{c.listingCount}</span>}
            </Link>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="latest-h">
        <div className="row-between" style={{ marginBottom: 16 }}>
          <h2 id="latest-h" style={{ margin: 0 }}>Fresh on the marketplace</h2>
          <Link to="/listings">See all →</Link>
        </div>
        {latest.loading ? (
          <div className="grid grid-listings">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={220} />)}</div>
        ) : latest.data?.items.length ? (
          <div className="grid grid-listings">{latest.data.items.map((l) => <ListingCard key={l.id} listing={l} />)}</div>
        ) : (
          <div className="empty">
            <h3>No services yet</h3>
            <p>Be the first to offer something.</p>
            <Link to={me ? "/listings/new" : "/register"} className="btn btn-primary">Offer a service</Link>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="how-h">
        <h2 id="how-h">How it works</h2>
        <div className="steps">
          <div className="card-flat step"><h3>Request a service</h3><p className="muted small">Pick a listing and describe what you need. The price is reserved from your balance into escrow.</p></div>
          <div className="card-flat step"><h3>The provider delivers</h3><p className="muted small">Track progress, ask for changes, and talk through the task timeline.</p></div>
          <div className="card-flat step"><h3>Accept and pay</h3><p className="muted small">Credits move to the provider when you accept, or after 7 days without a response. Problems? Open a dispute and an admin reviews it.</p></div>
        </div>
      </section>
    </>
  );
}
