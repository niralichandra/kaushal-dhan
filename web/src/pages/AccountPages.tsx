import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { auth, credits, listings, notifications, profiles } from "../api/endpoints";
import type { Profile, SkillLevel } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ListingCard } from "../components/ListingCard";
import { Alert, Avatar, Button, Empty, ErrorAlert, ErrorState, Field, Ksc, LoadingBlock, Pagination, Stars, useSubmit } from "../components/ui";
import { formatDate, formatDateTime, NOTIFICATION_TEXT, timeAgo, TX_LABEL } from "../lib/format";
import { useAsync } from "../lib/useAsync";
import { hasWallet, shortAddress, signChallenge } from "../lib/wallet";

// ── Credits ─────────────────────────────────────────────────────────────────────────────────────────

export function CreditsPage() {
  const { balance, refreshCounters } = useAuth();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page")) || 1;
  const history = useAsync(() => credits.history(page), [page]);
  useEffect(refreshCounters, [refreshCounters]);

  return (
    <>
      <div className="page-head"><div><h1>Credits</h1><p>Kaushal Credits (KSC) are earned by helping others and spent on services. They have no cash value.</p></div></div>
      <div className="stack">
        <div className="balance-hero">
          <div className="k">Available to spend</div>
          <div className="v">{balance ? balance.available.toLocaleString() : "—"}<small>KSC</small></div>
        </div>
        {balance && (
          <div className="stat-grid">
            <div className="card-flat stat"><span className="k">Reserved in escrow</span><span className="v">{balance.reserved}</span><span className="small muted">for tasks you requested</span></div>
            <div className="card-flat stat"><span className="k">Pending income</span><span className="v">{balance.pendingIncoming}</span><span className="small muted">from tasks you're providing</span></div>
            <div className="card-flat stat"><span className="k">Earned</span><span className="v">{balance.earned}</span></div>
            <div className="card-flat stat"><span className="k">Spent</span><span className="v">{balance.spent}</span></div>
            <div className="card-flat stat"><span className="k">Refunded</span><span className="v">{balance.refunded}</span></div>
            <div className="card-flat stat"><span className="k">Welcome & grants</span><span className="v">{balance.promotional}</span></div>
          </div>
        )}

        <h2 style={{ marginTop: 16 }}>History</h2>
        {history.loading && !history.data ? <LoadingBlock /> : history.error ? <ErrorState error={history.error} onRetry={history.reload} /> : history.data!.items.length === 0 ? (
          <Empty title="No transactions yet">Verify your email to receive your welcome credits.</Empty>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>Description</th><th>Ledger record</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {history.data!.items.map((tx) => (
                    <tr key={tx.id}>
                      <td className="nums" style={{ whiteSpace: "nowrap" }}>{formatDateTime(tx.createdAt)}</td>
                      <td>
                        {TX_LABEL[tx.type]}
                        {tx.taskId && <> · <Link to={`/tasks/${tx.taskId}`}>task</Link></>}
                        {tx.reason && <div className="small muted">{tx.reason}</div>}
                      </td>
                      <td className="small">
                        {tx.chainStatus === "CONFIRMED" ? <span className="badge badge-success" title={tx.chainTxHash ?? ""}>On-chain</span>
                          : tx.chainStatus === "FAILED" ? <span className="badge badge-danger">Retrying</span>
                          : <span className="badge badge-neutral" title="Will be anchored on-chain">Queued</span>}
                      </td>
                      <td className="num" style={{ color: tx.direction === "IN" ? "var(--success)" : "var(--ink)", fontWeight: 700 }}>
                        {tx.direction === "IN" ? "+" : "−"}{tx.amount.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={history.data!.page} totalPages={history.data!.totalPages} onPage={(p) => setParams({ page: String(p) })} />
          </>
        )}
      </div>
    </>
  );
}

// ── Public profile ──────────────────────────────────────────────────────────────────────────────────

const LEVEL_LABEL: Record<SkillLevel, string> = { BEGINNER: "Beginner", INTERMEDIATE: "Intermediate", EXPERT: "Expert" };

export function ProfilePage() {
  const { id = "" } = useParams();
  const { me } = useAuth();
  const profile = useAsync(() => profiles.get(id), [id]);
  const theirListings = useAsync(() => listings.search({ provider: id, pageSize: 12 }), [id]);

  if (profile.loading) return <LoadingBlock />;
  if (profile.error) return <ErrorState error={profile.error} onRetry={profile.reload} />;
  const p = profile.data!.profile;
  const isMe = me?.id === p.id;

  return (
    <div className="stack">
      <div className="card profile-head">
        <Avatar name={p.displayName} url={p.avatarUrl} size={88} />
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ marginBottom: 4 }}>{p.displayName}</h1>
          <div className="row small muted">
            {p.location && <span>{p.location}</span>}
            <span>Member since {formatDate(p.memberSince)}</span>
            <span>{p.completedTasks} task{p.completedTasks === 1 ? "" : "s"} completed</span>
          </div>
          <div style={{ marginTop: 8 }}><Stars value={p.rating.average} count={p.rating.count} /></div>
        </div>
        {isMe && <Link to="/settings" className="btn btn-secondary">Edit profile</Link>}
      </div>

      <div className="split">
        <div className="stack">
          {p.bio ? <div className="card-flat"><h2 style={{ fontSize: "1.1rem" }}>About</h2><p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{p.bio}</p></div>
            : isMe && <Empty title="Tell people about yourself" action={<Link to="/settings" className="btn btn-secondary">Add a bio</Link>} />}
          <h2 style={{ fontSize: "1.2rem", margin: "8px 0 0" }}>Services</h2>
          {theirListings.data?.items.length ? (
            <div className="grid grid-listings">{theirListings.data.items.map((l) => <ListingCard key={l.id} listing={l} />)}</div>
          ) : <p className="muted">No active services.</p>}
        </div>
        <aside className="stack">
          <div className="card-flat">
            <h2 style={{ fontSize: "1.05rem" }}>Skills</h2>
            {p.skills.length ? (
              <div className="chips">
                {p.skills.map((s) => (
                  <Link key={s.name} to={`/listings?skill=${encodeURIComponent(s.name)}`} className="skill-tag" style={{ textDecoration: "none", color: "inherit" }}>
                    {s.name} <span className="lvl">{LEVEL_LABEL[s.level]}</span>
                  </Link>
                ))}
              </div>
            ) : <p className="muted small" style={{ margin: 0 }}>No skills listed yet.</p>}
          </div>
          <div className="card-flat">
            <h2 style={{ fontSize: "1.05rem" }}>Recent reviews</h2>
            {p.recentReviews.length ? (
              <div className="stack-sm">
                {p.recentReviews.map((r, i) => (
                  <div key={i}>
                    <span className="stars small">{"★".repeat(r.rating)}</span> <span className="small muted">by {r.reviewerName} · {timeAgo(r.createdAt)}</span>
                    {r.comment && <p className="small" style={{ margin: "2px 0 0" }}>“{r.comment}”</p>}
                  </div>
                ))}
              </div>
            ) : <p className="muted small" style={{ margin: 0 }}>No reviews yet.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────────────────────────────

function ProfileForm({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const { me, setMe } = useAuth();
  const [form, setForm] = useState({ displayName: profile.displayName, bio: profile.bio, location: profile.location, avatarUrl: profile.avatarUrl ?? "" });
  const [saved, setSaved] = useState(false);
  const save = useSubmit(() => profiles.update({ ...form, avatarUrl: form.avatarUrl.trim() || null }));
  const fe = save.fieldErrors;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const r = await save.run();
    if (r.ok) { setSaved(true); onSaved(r.value.profile); if (me) setMe({ ...me, displayName: r.value.profile.displayName }); }
  }
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setSaved(false); setForm({ ...form, [k]: e.target.value }); };

  return (
    <form className="card stack" onSubmit={onSubmit} noValidate>
      <h2>Profile</h2>
      {saved && <Alert tone="success">Profile saved.</Alert>}
      <ErrorAlert error={save.error instanceof ApiError && save.error.code === "VALIDATION_ERROR" ? null : save.error} />
      <div className="form-row">
        <Field label="Display name" error={fe.displayName}>{(p) => <input {...p} className="input" maxLength={60} value={form.displayName} onChange={set("displayName")} />}</Field>
        <Field label="Location" error={fe.location} hint="City or region — optional">{(p) => <input {...p} className="input" maxLength={100} value={form.location} onChange={set("location")} />}</Field>
      </div>
      <Field label="Bio" error={fe.bio} hint="What you do, what you love helping with.">{(p) => <textarea {...p} className="textarea" maxLength={2000} value={form.bio} onChange={set("bio")} />}</Field>
      <Field label="Avatar image URL" error={fe.avatarUrl} hint="Optional. Must start with https://">{(p) => <input {...p} className="input" type="url" value={form.avatarUrl} onChange={set("avatarUrl")} placeholder="https://…" />}</Field>
      <div><Button type="submit" loading={save.pending}>Save profile</Button></div>
    </form>
  );
}

function SkillsForm({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const [skills, setSkills] = useState(profile.skills);
  const [name, setName] = useState("");
  const [level, setLevel] = useState<SkillLevel>("INTERMEDIATE");
  const [saved, setSaved] = useState(false);
  const suggestions = useAsync(() => (name.trim().length >= 1 ? profiles.searchSkills(name.trim()) : Promise.resolve({ skills: [] })), [name]);
  const save = useSubmit(() => profiles.setSkills(skills));

  function add(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || skills.length >= 20) return;
    setSkills([...skills.filter((s) => s.name.toLowerCase() !== n.toLowerCase()), { name: n, level }]);
    setName("");
    setSaved(false);
  }

  return (
    <div className="card stack">
      <h2>Skills</h2>
      <p className="muted small" style={{ margin: 0 }}>Skills help people find you. Up to 20.</p>
      {skills.length > 0 && (
        <div className="chips">
          {skills.map((s) => (
            <span key={s.name} className="skill-tag">
              {s.name} <span className="lvl">{LEVEL_LABEL[s.level]}</span>
              <button type="button" className="btn-ghost" style={{ border: 0, background: "none", cursor: "pointer", color: "var(--muted)" }}
                aria-label={`Remove ${s.name}`} onClick={() => { setSkills(skills.filter((x) => x !== s)); setSaved(false); }}>×</button>
            </span>
          ))}
        </div>
      )}
      <form className="row" style={{ alignItems: "flex-end" }} onSubmit={add}>
        <div className="field" style={{ flex: "1 1 200px" }}>
          <label htmlFor="skill-name">Skill</label>
          <input id="skill-name" className="input" list="skill-suggestions" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Photography" />
          <datalist id="skill-suggestions">{suggestions.data?.skills.map((s) => <option key={s.name} value={s.name} />)}</datalist>
        </div>
        <div className="field">
          <label htmlFor="skill-level">Level</label>
          <select id="skill-level" className="select" value={level} onChange={(e) => setLevel(e.target.value as SkillLevel)}>
            {Object.entries(LEVEL_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <Button type="submit" tone="secondary" disabled={!name.trim() || skills.length >= 20}>Add</Button>
      </form>
      {saved && <Alert tone="success">Skills saved.</Alert>}
      <ErrorAlert error={save.error} />
      <div><Button loading={save.pending} onClick={async () => { const r = await save.run(); if (r.ok) { setSaved(true); onSaved(r.value.profile); } }}>Save skills</Button></div>
    </div>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const save = useSubmit(() => auth.changePassword(current, next));
  return (
    <form className="card stack" noValidate onSubmit={async (e) => {
      e.preventDefault(); setDone(false);
      if ((await save.run()).ok) { setDone(true); setCurrent(""); setNext(""); }
    }}>
      <h2>Password</h2>
      {done && <Alert tone="success">Password changed. Other devices have been signed out.</Alert>}
      <ErrorAlert error={save.error instanceof ApiError && save.error.code === "VALIDATION_ERROR" ? null : save.error} />
      <div className="form-row">
        <Field label="Current password">{(p) => <input {...p} className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
        <Field label="New password" error={save.fieldErrors.newPassword} hint="At least 10 characters">{(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      </div>
      <div><Button type="submit" tone="secondary" loading={save.pending} disabled={!current || !next}>Change password</Button></div>
    </form>
  );
}

function WalletCard() {
  const { me, setMe } = useAuth();
  const link = useSubmit(async () => {
    const { nonce, signature } = await signChallenge((address) => auth.walletChallenge(address, "LINK"));
    return auth.walletLink(nonce, signature);
  });
  const unlink = useSubmit(() => auth.walletUnlink());
  if (!me) return null;
  return (
    <div className="card stack">
      <h2>Wallet</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Link an Ethereum wallet to sign in without a password. Your credits stay in your Kaushal Dhan account — linking never moves funds,
        and we will never ask for your seed phrase or private key.
      </p>
      {me.walletAddress ? (
        <div className="row-between">
          <span>Linked: <code className="mono" title={me.walletAddress}>{shortAddress(me.walletAddress)}</code></span>
          <Button tone="danger" size="sm" loading={unlink.pending} onClick={async () => { const r = await unlink.run(); if (r.ok) setMe(r.value.user); }}>Unlink</Button>
        </div>
      ) : hasWallet() ? (
        <div><Button tone="secondary" loading={link.pending} onClick={async () => { const r = await link.run(); if (r.ok) setMe(r.value.user); }}>Link wallet</Button></div>
      ) : (
        <Alert tone="info">No browser wallet detected. Install one (for example MetaMask) to link it.</Alert>
      )}
      <ErrorAlert error={link.error ?? unlink.error} />
    </div>
  );
}

export function SettingsPage() {
  const { me } = useAuth();
  const profile = useAsync(() => profiles.get(me!.id), [me?.id]);
  if (profile.loading && !profile.data) return <LoadingBlock />;
  if (profile.error) return <ErrorState error={profile.error} onRetry={profile.reload} />;
  const p = profile.data!.profile;
  const onSaved = (updated: Profile) => profile.setData({ profile: updated });
  return (
    <div style={{ maxWidth: 760 }} className="stack">
      <div className="page-head">
        <div><h1>Settings</h1><p>Signed in as {me!.email}</p></div>
        <Link to={`/users/${me!.id}`} className="btn btn-ghost">View public profile →</Link>
      </div>
      <ProfileForm profile={p} onSaved={onSaved} />
      <SkillsForm profile={p} onSaved={onSaved} />
      <WalletCard />
      <PasswordForm />
    </div>
  );
}

// ── Notifications ───────────────────────────────────────────────────────────────────────────────────

export function NotificationsPage() {
  const navigate = useNavigate();
  const { refreshCounters } = useAuth();
  const [page, setPage] = useState(1);
  const list = useAsync(() => notifications.list(page), [page]);
  const markAll = useSubmit(() => notifications.markAllRead());

  return (
    <div style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div><h1>Notifications</h1><p>{list.data ? `${list.data.unreadCount} unread` : " "}</p></div>
        {list.data && list.data.unreadCount > 0 && (
          <Button tone="secondary" loading={markAll.pending} onClick={async () => { if ((await markAll.run()).ok) { list.reload(); refreshCounters(); } }}>Mark all as read</Button>
        )}
      </div>
      {list.loading && !list.data ? <LoadingBlock /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data!.items.length === 0 ? (
        <Empty title="You're all caught up">Updates about your tasks and credits will appear here.</Empty>
      ) : (
        <>
          <div className="card" style={{ padding: 0, overflow: "hidden" }}>
            {list.data!.items.map((n) => {
              const text = (NOTIFICATION_TEXT[n.type] ?? (() => n.type))(String(n.data.title ?? "your task"));
              const href = n.data.taskId ? `/tasks/${n.data.taskId}` : n.type === "CREDITS_GRANTED" ? "/credits" : null;
              return (
                <a key={n.id} href={href ?? "#"} className={`notif ${n.readAt ? "" : "unread"}`}
                  onClick={async (e) => {
                    e.preventDefault();
                    if (!n.readAt) { await notifications.markRead(n.id).catch(() => {}); refreshCounters(); }
                    if (href) navigate(href); else list.reload();
                  }}>
                  <span className="pip" aria-hidden />
                  <span style={{ flex: 1 }}>
                    {text}
                    {n.type === "CREDITS_GRANTED" && typeof n.data.amount === "number" && <> — <Ksc amount={n.data.amount} /></>}
                    {n.type === "TASK_REVIEW_REMINDER" && typeof n.data.releaseAt === "string" && <> on {formatDateTime(n.data.releaseAt)}</>}
                    <span className="small muted" style={{ display: "block" }}>{timeAgo(n.createdAt)}{!n.readAt && <span className="visually-hidden"> (unread)</span>}</span>
                  </span>
                </a>
              );
            })}
          </div>
          <Pagination page={list.data!.page} totalPages={list.data!.totalPages} onPage={setPage} />
        </>
      )}
    </div>
  );
}
