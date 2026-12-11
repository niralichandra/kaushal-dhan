import { useState, type FormEvent } from "react";
import { Link, NavLink, Route, Routes } from "react-router-dom";
import { admin } from "../../api/endpoints";
import type { AdminDispute, AdminStats, AdminUser } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/toast";
import { Alert, Button, ConfirmDialog, Dialog, Empty, ErrorAlert, ErrorState, Field, Ksc, LoadingBlock, Pagination, useSubmit } from "../../components/ui";
import { formatDate, STATUS_LABEL, timeAgo } from "../../lib/format";
import { useAsync } from "../../lib/useAsync";

function Overview() {
  const { data, error, loading, reload } = useAsync(() => admin.stats(), []);
  if (loading) return <LoadingBlock />;
  if (error || !data) return <ErrorState error={error!} onRetry={reload} />;
  const c = data.credits;
  const pct = Math.min(100, (c.totalIssued / c.issuanceCap) * 100);
  return (
    <div className="stack">
      {!c.ledgerBalanced && <Alert>Ledger invariant violated: account balances do not sum to zero. Investigate immediately.</Alert>}
      <div className="stat-grid">
        <div className="card-flat stat"><span className="k">Users</span><span className="v">{data.users.total}</span><span className="small muted">{data.users.verified} verified</span></div>
        <div className="card-flat stat"><span className="k">Active listings</span><span className="v">{data.listings.active}</span></div>
        <div className="card-flat stat"><span className="k">Open disputes</span><span className="v" style={{ color: data.openDisputes ? "var(--danger)" : undefined }}>{data.openDisputes}</span></div>
        <div className="card-flat stat"><span className="k">Held in escrow</span><span className="v">{c.heldInEscrow}</span><span className="small muted">KSC</span></div>
      </div>
      <div className="card-flat stack-sm">
        <div className="row-between"><h2 style={{ fontSize: "1.1rem", margin: 0 }}>Credit supply</h2><span className="small muted">Ledger {c.ledgerBalanced ? "balanced ✓" : "UNBALANCED"}</span></div>
        <div className="row-between small"><span>Issued <Ksc amount={c.totalIssued} /> of <Ksc amount={c.issuanceCap} /> cap</span><span className="nums">{pct.toFixed(1)}%</span></div>
        <div className="progress" aria-hidden><span className="done" style={{ flex: `0 0 ${pct}%` }} /><span /></div>
        <div className="small muted">{c.issuanceByType.map((i) => `${i.type === "ISSUANCE_STARTER" ? "Welcome" : "Admin grants"}: ${i.total} KSC (${i.count})`).join(" · ") || "Nothing issued yet"}</div>
      </div>
      <div className="split" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <div className="card-flat">
          <h2 style={{ fontSize: "1.1rem" }}>Tasks by status</h2>
          {data.tasks.length ? data.tasks.map((t) => <div key={t.status} className="row-between small"><span>{STATUS_LABEL[t.status]}</span><span className="nums">{t.count}</span></div>) : <p className="muted small">No tasks yet.</p>}
        </div>
        <ChainCard chain={data.chain} onChanged={reload} />
      </div>
    </div>
  );
}

function ChainCard({ chain, onChanged }: { chain: AdminStats["chain"]; onChanged: () => void }) {
  const retry = useSubmit((id: number) => admin.retryChain(id));
  const head = chain.head;
  const failing = head?.status === "FAILED";
  return (
    <div className="card-flat stack-sm">
      <div className="row-between">
        <h2 style={{ fontSize: "1.1rem", margin: 0 }}>On-chain anchoring</h2>
        <span className={`badge ${!chain.enabled ? "badge-neutral" : failing ? "badge-danger" : "badge-success"}`}>
          {!chain.enabled ? "Disabled" : failing ? "Blocked" : head ? "Syncing" : "In sync"}
        </span>
      </div>
      {!chain.enabled && <p className="small muted" style={{ margin: 0 }}>Set CHAIN_ENABLED=true to mirror the ledger on-chain. Entries stay queued until then.</p>}
      {chain.outbox.map((o) => <div key={o.status} className="row-between small"><span>{o.status.toLowerCase()}</span><span className="nums">{o.count}</span></div>)}
      {failing && head && (
        <Alert tone="warning">
          <div><strong>#{head.id} {head.action}</strong> failed {head.attempts} time{head.attempts === 1 ? "" : "s"}; later entries wait behind it.</div>
          <div className="mono" style={{ marginTop: 4 }}>{head.lastError}</div>
          {head.nextAttemptAt && <div className="small" style={{ marginTop: 4 }}>Next automatic retry {timeAgo(head.nextAttemptAt)}.</div>}
          <div style={{ marginTop: 8 }}>
            <Button size="sm" tone="secondary" loading={retry.pending} onClick={async () => { if ((await retry.run(head.id)).ok) onChanged(); }}>Retry now</Button>
          </div>
        </Alert>
      )}
      <ErrorAlert error={retry.error} />
    </div>
  );
}

function ResolveDialog({ dispute, onClose, onResolved }: { dispute: AdminDispute; onClose: () => void; onResolved: () => void }) {
  const [outcome, setOutcome] = useState<"RELEASE" | "REFUND" | "">("");
  const [note, setNote] = useState("");
  const submit = useSubmit(() => admin.resolve(dispute.taskId, outcome as "RELEASE" | "REFUND", note.trim()));
  return (
    <Dialog title="Resolve dispute" onClose={onClose}>
      <form className="stack" onSubmit={async (e: FormEvent) => { e.preventDefault(); if ((await submit.run()).ok) onResolved(); }}>
        <p className="small" style={{ margin: 0 }}>
          The full <Ksc amount={dispute.priceKsc} /> goes to one side. This can't be undone. Read the{" "}
          <Link to={`/tasks/${dispute.taskId}`} target="_blank">task timeline</Link> first.
        </p>
        <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">Outcome</legend>
          <label className="row"><input type="radio" name="outcome" checked={outcome === "RELEASE"} onChange={() => setOutcome("RELEASE")} /> Pay the provider ({dispute.providerName})</label>
          <label className="row"><input type="radio" name="outcome" checked={outcome === "REFUND"} onChange={() => setOutcome("REFUND")} /> Refund the client ({dispute.clientName})</label>
        </fieldset>
        <Field label="Note to both parties" hint="Explain the decision (at least 5 characters).">
          {(p) => <textarea {...p} className="textarea" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <ErrorAlert error={submit.error} />
        <div className="actions">
          <Button type="button" tone="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={submit.pending} disabled={!outcome || note.trim().length < 5}>Resolve</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Disputes() {
  const [status, setStatus] = useState<"OPEN" | "RESOLVED">("OPEN");
  const [page, setPage] = useState(1);
  const [resolving, setResolving] = useState<AdminDispute | null>(null);
  const { data, error, loading, reload } = useAsync(() => admin.disputes(status, page), [status, page]);
  return (
    <>
      <div className="tabs" role="tablist">
        {(["OPEN", "RESOLVED"] as const).map((s) => (
          <button key={s} role="tab" className="tab" aria-selected={status === s} onClick={() => { setStatus(s); setPage(1); }}>{s === "OPEN" ? "Open" : "Resolved"}</button>
        ))}
      </div>
      {loading && !data ? <LoadingBlock /> : error ? <ErrorState error={error} onRetry={reload} /> : data!.items.length === 0 ? (
        <Empty title={status === "OPEN" ? "No open disputes" : "No resolved disputes"} />
      ) : (
        <div className="stack">
          {data!.items.map((d) => (
            <div key={d.taskId} className="card-flat stack-sm">
              <div className="row-between">
                <Link to={`/tasks/${d.taskId}`}><strong>{d.title}</strong></Link>
                <Ksc amount={d.priceKsc} />
              </div>
              <div className="small muted">
                Client {d.clientName} · Provider {d.providerName} · opened by {d.openedBy === d.clientId ? "client" : "provider"} {timeAgo(d.createdAt)}
              </div>
              <div className="note" style={{ background: "var(--surface-2)", padding: "10px 12px", borderRadius: "var(--radius)", whiteSpace: "pre-wrap" }}>{d.reason}</div>
              {d.status === "OPEN"
                ? <div><Button size="sm" onClick={() => setResolving(d)}>Resolve…</Button></div>
                : <span className="badge badge-neutral">{d.outcome === "RELEASE" ? "Paid to provider" : "Refunded to client"}</span>}
            </div>
          ))}
          <Pagination page={data!.page} totalPages={data!.totalPages} onPage={setPage} />
        </div>
      )}
      {resolving && <ResolveDialog dispute={resolving} onClose={() => setResolving(null)} onResolved={() => { setResolving(null); reload(); }} />}
    </>
  );
}

function GrantDialog({ user, onClose, onDone }: { user: AdminUser; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const submit = useSubmit(() => admin.grant(user.id, Number(amount), reason.trim()));
  return (
    <Dialog title={`Grant credits to ${user.displayName}`} onClose={onClose}>
      <form className="stack" onSubmit={async (e: FormEvent) => { e.preventDefault(); if ((await submit.run()).ok) onDone(); }}>
        <p className="small muted" style={{ margin: 0 }}>Grants count against the global issuance cap and are recorded in the audit log.</p>
        <Field label="Amount">{(p) => <div className="input-group"><input {...p} className="input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} /><span className="addon">KSC</span></div>}</Field>
        <Field label="Reason" hint="Required, at least 5 characters.">{(p) => <input {...p} className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        <ErrorAlert error={submit.error} />
        <div className="actions">
          <Button type="button" tone="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={submit.pending} disabled={!Number(amount) || reason.trim().length < 5}>Grant</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Users() {
  const { me } = useAuth();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [granting, setGranting] = useState<AdminUser | null>(null);
  const [suspending, setSuspending] = useState<AdminUser | null>(null);
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => admin.users(query, page), [query, page]);
  const update = useSubmit((id: string, body: { status?: "ACTIVE" | "SUSPENDED" }) => admin.updateUser(id, body));

  return (
    <div className="stack">
      <form className="search-bar" style={{ marginTop: 0 }} onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPage(1); }}>
        <label htmlFor="user-q" className="visually-hidden">Search users</label>
        <input id="user-q" className="input" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" tone="secondary">Search</Button>
      </form>
      <ErrorAlert error={suspending ? null : update.error} />
      {loading && !data ? <LoadingBlock /> : error ? <ErrorState error={error} onRetry={reload} /> : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>User</th><th>Status</th><th className="num">Balance</th><th>Joined</th><th></th></tr></thead>
              <tbody>
                {data!.items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <Link to={`/users/${u.id}`}><strong>{u.displayName}</strong></Link>
                      {u.role === "ADMIN" && <span className="badge badge-info badge-plain" style={{ marginLeft: 6 }}>Admin</span>}
                      <div className="small muted">{u.email}{!u.emailVerified && " · unverified"}</div>
                    </td>
                    <td><span className={`badge ${u.status === "ACTIVE" ? "badge-success" : "badge-danger"}`}>{u.status === "ACTIVE" ? "Active" : "Suspended"}</span></td>
                    <td className="num">{u.availableKsc}</td>
                    <td className="small nums">{formatDate(u.createdAt)}</td>
                    <td>
                      <div className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                        {u.id !== me?.id && <Button size="sm" tone="secondary" onClick={() => setGranting(u)}>Grant</Button>}
                        {u.id !== me?.id && (
                          <Button size="sm" tone={u.status === "ACTIVE" ? "danger" : "secondary"} disabled={update.pending}
                            onClick={async () => {
                              if (u.status === "ACTIVE") { update.setError(null); setSuspending(u); return; }
                              if ((await update.run(u.id, { status: "ACTIVE" })).ok) { toast({ message: `${u.displayName} reinstated` }); reload(); }
                            }}>
                            {u.status === "ACTIVE" ? "Suspend" : "Reinstate"}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={data!.page} totalPages={data!.totalPages} onPage={setPage} />
        </>
      )}
      {granting && <GrantDialog user={granting} onClose={() => setGranting(null)} onDone={() => { toast({ message: `Credits granted to ${granting.displayName}` }); setGranting(null); reload(); }} />}
      {suspending && (
        <ConfirmDialog title={`Suspend ${suspending.displayName}?`} confirmLabel="Suspend" pending={update.pending} error={update.error}
          onClose={() => { setSuspending(null); update.setError(null); }}
          onConfirm={async () => {
            if ((await update.run(suspending.id, { status: "SUSPENDED" })).ok) { toast({ message: `${suspending.displayName} suspended` }); setSuspending(null); reload(); }
          }}>
          They'll be signed out and can't log in until you reinstate them.
        </ConfirmDialog>
      )}
    </div>
  );
}

export function AdminPage() {
  return (
    <>
      <div className="page-head"><div><div className="eyebrow">Administration</div><h1>Admin console</h1></div></div>
      <nav className="tabs" aria-label="Admin sections">
        <NavLink end to="/admin" className="tab">Overview</NavLink>
        <NavLink to="/admin/disputes" className="tab">Disputes</NavLink>
        <NavLink to="/admin/users" className="tab">Users & grants</NavLink>
      </nav>
      <Routes>
        <Route index element={<Overview />} />
        <Route path="disputes" element={<Disputes />} />
        <Route path="users" element={<Users />} />
      </Routes>
    </>
  );
}
