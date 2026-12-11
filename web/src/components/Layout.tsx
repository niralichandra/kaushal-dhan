import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Alert, AnimatedNumber, Avatar, BrandMark } from "./ui";
import { auth as authApi } from "../api/endpoints";

function BellIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

function UserMenu() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (!me) return null;
  return (
    <div className="menu" ref={ref}>
      <button className="icon-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label="Account menu">
        <Avatar name={me.displayName} size={34} />
      </button>
      {open && (
        <div className="menu-panel" role="menu">
          <div className="menu-head">
            <strong>{me.displayName}</strong>
            <small>{me.email}</small>
          </div>
          <Link role="menuitem" to={`/users/${me.id}`}>Public profile</Link>
          <Link role="menuitem" to="/me/listings">My listings</Link>
          <Link role="menuitem" to="/credits">Credits</Link>
          <Link role="menuitem" to="/settings">Settings</Link>
          {me.role === "ADMIN" && <Link role="menuitem" to="/admin">Admin</Link>}
          <button role="menuitem" onClick={async () => { await logout(); navigate("/"); }}>Log out</button>
        </div>
      )}
    </div>
  );
}

function VerifyBanner() {
  const { me } = useAuth();
  const [state, setState] = useState<"idle" | "sent" | "error">("idle");
  if (!me || me.emailVerified) return null;
  return (
    <div className="container" style={{ marginTop: 16 }}>
      <Alert tone="warning">
        <div className="row-between">
          <span>Verify <strong>{me.email}</strong> to receive your welcome credits and start booking or offering services.</span>
          {state === "sent" ? <span>Sent — check your inbox.</span> : (
            <button className="btn btn-sm btn-secondary" onClick={() => authApi.resendVerification().then(() => setState("sent"), () => setState("error"))}>
              {state === "error" ? "Couldn't send — retry" : "Resend email"}
            </button>
          )}
        </div>
      </Alert>
    </div>
  );
}

export function Layout() {
  const { status, me, balance, unread } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setNavOpen(false), [location.pathname]);
  // Move focus to the page on navigation so screen readers announce the new page.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => { mainRef.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [location.pathname]);

  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="header">
        <div className="container">
          <button className="icon-btn nav-toggle" aria-label="Menu" aria-expanded={navOpen} aria-controls="primary-nav" onClick={() => setNavOpen((o) => !o)}>
            <MenuIcon />
          </button>
          <Link to="/" className="brand" aria-label="Kaushal Dhan home"><BrandMark /><span className="brand-name">Kaushal Dhan</span></Link>
          <nav id="primary-nav" className={`nav ${navOpen ? "open" : ""}`} aria-label="Primary">
            <NavLink to="/listings">Explore</NavLink>
            {me && <NavLink to="/tasks">My tasks</NavLink>}
            {me && <NavLink to="/listings/new">Offer a service</NavLink>}
          </nav>
          <div className="header-right">
            {status === "authenticated" && me ? (
              <>
                <Link to="/credits" className="balance-pill" title="Available credits">
                  <span className="label">Balance</span>
                  <span>{balance ? <AnimatedNumber value={balance.available} /> : "—"} KSC</span>
                </Link>
                <Link to="/notifications" className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
                  <BellIcon />
                  {unread > 0 && <span key={unread} className="dot-badge">{unread > 99 ? "99+" : unread}</span>}
                </Link>
                <UserMenu />
              </>
            ) : status === "anonymous" ? (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">Log in</Link>
                <Link to="/register" className="btn btn-primary btn-sm">Join</Link>
              </>
            ) : null}
          </div>
        </div>
      </header>
      <VerifyBanner />
      <main id="main" ref={mainRef} tabIndex={-1} style={{ outline: "none" }}>
        <div className="container">
          <Outlet />
        </div>
      </main>
      <footer className="footer">
        <div className="container">
          <span>Kaushal Dhan — trade skills, not money.</span>
          <span>Kaushal Credits (KSC) have no cash value and can't be bought, sold or withdrawn.</span>
        </div>
      </footer>
    </div>
  );
}
