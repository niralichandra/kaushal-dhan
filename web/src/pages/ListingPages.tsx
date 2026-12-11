import { useMemo, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { listings, tasks } from "../api/endpoints";
import type { Listing, ListingInput } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { bookingFaq, FaqEditor, FaqList, useFaqEditor } from "../components/Faq";
import { ListingCard } from "../components/ListingCard";
import { useToast } from "../components/toast";
import { Alert, Avatar, Button, ConfirmDialog, Empty, ErrorAlert, ErrorState, Field, Ksc, LoadingBlock, Stars, useSubmit } from "../components/ui";
import { formatDate } from "../lib/format";
import { useAsync } from "../lib/useAsync";

const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

function RequestPanel({ listing }: { listing: Listing }) {
  const { me, balance, refreshCounters } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [requirements, setRequirements] = useState("");
  // One key per visit: a double click or a retry after a timeout can't book (and charge) twice.
  const idempotencyKey = useMemo(newKey, []);
  const submit = useSubmit(() => tasks.request(listing.id, requirements.trim(), idempotencyKey));

  if (!me) {
    return (
      <div className="stack">
        <p className="muted small">Log in to request this service. Credits are held in escrow until you accept the work.</p>
        <Link className="btn btn-primary btn-block" to={`/login?next=${encodeURIComponent(location.pathname)}`}>Log in to request</Link>
      </div>
    );
  }
  if (me.id === listing.providerId) {
    return (
      <div className="stack">
        <p className="muted small">This is your listing{listing.status !== "ACTIVE" ? ` (${listing.status.toLowerCase()})` : ""}.</p>
        <Link className="btn btn-secondary btn-block" to={`/listings/${listing.id}/edit`}>Edit listing</Link>
      </div>
    );
  }
  if (!me.emailVerified) return <Alert tone="warning">Verify your email to request services.</Alert>;

  const available = balance?.available;
  const short = available !== undefined && available < listing.priceKsc;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const r = await submit.run();
    if (r.ok) {
      refreshCounters();
      navigate(`/tasks/${r.value.task.id}`, { state: { justRequested: true } });
    }
  }

  return (
    <form className="stack" onSubmit={onSubmit}>
      <Field label="What do you need?" hint="Details, links, deadlines — anything the provider should know.">
        {(p) => <textarea {...p} className="textarea" maxLength={5000} value={requirements} onChange={(e) => setRequirements(e.target.value)} />}
      </Field>
      {available !== undefined && (
        <div className="cost-preview">
          <div className="row-between small"><span className="muted">Your available balance</span><Ksc amount={available} /></div>
          {!short && (
            <>
              <div className="cost-bar" aria-hidden><span style={{ width: `${available ? (listing.priceKsc / available) * 100 : 0}%` }} /></div>
              <div className="row-between small"><span className="muted">Left after this request</span><strong><Ksc amount={available - listing.priceKsc} /></strong></div>
            </>
          )}
        </div>
      )}
      {short && <Alert tone="warning">You need {listing.priceKsc - available!} more KSC for this service.</Alert>}
      <ErrorAlert error={submit.error} />
      <Button type="submit" size="lg" block loading={submit.pending} disabled={short}>
        Request for {listing.priceKsc.toLocaleString()} KSC
      </Button>
      <p className="small muted" style={{ margin: 0 }}>
        The price is reserved now and only released to {listing.providerName} when you accept the delivery, or 7 days after it if you don't respond. Declined or cancelled requests are refunded.
      </p>
    </form>
  );
}

export function ListingDetailPage() {
  const { id = "" } = useParams();
  const { data, error, loading, reload } = useAsync(() => listings.get(id), [id]);
  const more = useAsync(
    () => (data ? listings.search({ category: data.listing.categorySlug, pageSize: 4 }) : Promise.resolve(null)),
    [data?.listing.id],
  );

  if (loading) return <LoadingBlock />;
  if (error || !data) return <ErrorState error={error ?? new Error("Not found")} onRetry={reload} />;
  const l = data.listing;
  const related = more.data?.items.filter((x) => x.id !== l.id).slice(0, 3) ?? [];

  return (
    <>
      <nav className="small muted" aria-label="Breadcrumb" style={{ marginBottom: 12 }}>
        <Link to="/listings">Explore</Link> / <Link to={`/listings?category=${l.categorySlug}`}>{l.categoryName}</Link>
      </nav>
      <div className="split">
        <article className="stack">
          <div>
            <h1>{l.title}</h1>
            <div className="row">
              <Stars value={l.ratingAverage} count={l.ratingCount} />
              <span className="muted small">· Delivery in {l.deliveryDays} day{l.deliveryDays === 1 ? "" : "s"}</span>
              <span className="muted small">· Listed {formatDate(l.createdAt)}</span>
            </div>
          </div>
          {l.status !== "ACTIVE" && <Alert tone="info">This listing is {l.status.toLowerCase()} and hidden from search.</Alert>}
          <div className="card-flat">
            <h2 style={{ fontSize: "1.1rem" }}>About this service</h2>
            <p style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}>{l.description}</p>
          </div>
          {l.faqs && l.faqs.length > 0 && (
            <section className="card-flat" aria-labelledby="faq-h">
              <h2 id="faq-h" style={{ fontSize: "1.1rem" }}>Questions &amp; answers</h2>
              <FaqList items={l.faqs} />
            </section>
          )}
          <Link to={`/users/${l.providerId}`} className="card-flat card-link row" style={{ gap: 14 }}>
            <Avatar name={l.providerName} size={48} />
            <div>
              <div className="small muted">Offered by</div>
              <strong>{l.providerName}</strong>
            </div>
            <span className="muted" style={{ marginLeft: "auto" }}>View profile →</span>
          </Link>
          <section className="card-flat" aria-labelledby="booking-faq-h">
            <h2 id="booking-faq-h" style={{ fontSize: "1.1rem" }}>Booking on Kaushal Dhan</h2>
            <FaqList items={bookingFaq(l.providerName, l.deliveryDays)} />
          </section>
        </article>
        <aside className="card sticky">
          <div className="row-between" style={{ marginBottom: 16 }}>
            <span className="muted">Price</span>
            <Ksc amount={l.priceKsc} className="nums" />
          </div>
          <RequestPanel listing={l} />
        </aside>
      </div>
      {related.length > 0 && (
        <section className="section">
          <h2>More in {l.categoryName}</h2>
          <div className="grid grid-listings">{related.map((x) => <ListingCard key={x.id} listing={x} />)}</div>
        </section>
      )}
    </>
  );
}

const EMPTY: ListingInput = { title: "", description: "", category: "", priceKsc: 20, deliveryDays: 3, faqs: [] };

export function ListingFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const existing = useAsync(() => (id ? listings.get(id) : Promise.resolve(null)), [id]);
  const cats = useAsync(() => listings.categories(), []);

  if (editing && existing.loading) return <LoadingBlock />;
  if (editing && existing.error) return <ErrorState error={existing.error} />;
  const l = existing.data?.listing;
  const initial: ListingInput = l
    ? { title: l.title, description: l.description, category: l.categorySlug, priceKsc: l.priceKsc, deliveryDays: l.deliveryDays, faqs: l.faqs ?? [] }
    : EMPTY;
  return <ListingForm key={l?.id ?? "new"} listing={l ?? null} initial={initial} categories={cats.data?.categories ?? []} onStatusChanged={existing.reload} />;
}

function ListingForm({ listing, initial, categories, onStatusChanged }: { listing: Listing | null; initial: ListingInput; categories: { slug: string; name: string }[]; onStatusChanged: () => void }) {
  const navigate = useNavigate();
  const { me } = useAuth();
  const [form, setForm] = useState(initial);
  const save = useSubmit((body: ListingInput) => (listing ? listings.update(listing.id, body) : listings.create(body)));
  const setStatus = useSubmit((status: "ACTIVE" | "PAUSED" | "ARCHIVED") => listings.update(listing!.id, { status }));
  const [archiving, setArchiving] = useState(false);
  const toast = useToast();
  const faqEditor = useFaqEditor(initial.faqs ?? []);
  const [submittedFaqKeys, setSubmittedFaqKeys] = useState<string[]>([]);
  const fe = save.fieldErrors;

  if (listing && me && listing.providerId !== me.id) return <Empty title="You can only edit your own listings" />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const { faqs, keys } = faqEditor.submittable();
    setSubmittedFaqKeys(keys);
    const r = await save.run({ ...form, title: form.title.trim(), description: form.description.trim(), faqs });
    if (r.ok) {
      toast({ message: listing ? "Changes saved" : "Your service is live" });
      navigate(`/listings/${r.value.listing.id}`);
    }
  }

  const num = (k: "priceKsc" | "deliveryDays") => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value === "" ? 0 : Number(e.target.value.replace(/\D/g, "")) });
  const generalError = save.error instanceof ApiError && save.error.code === "VALIDATION_ERROR" ? null : save.error;

  return (
    <div style={{ maxWidth: 720 }}>
      <div className="page-head">
        <div>
          <h1>{listing ? "Edit listing" : "Offer a service"}</h1>
          <p>{listing ? "Changes don't affect tasks that were already requested." : "Describe what you'll do, how long it takes, and what it costs in KSC."}</p>
        </div>
      </div>
      <form className="card stack" onSubmit={onSubmit} noValidate>
        <ErrorAlert error={generalError} />
        <Field label="Title" error={fe.title} hint="Start with what the client gets, e.g. “Logo design with two revisions”.">
          {(p) => <input {...p} className="input" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <Field label="Category" error={fe.category}>
          {(p) => (
            <select {...p} className="select" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="" disabled>Choose a category</option>
              {categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
            </select>
          )}
        </Field>
        <Field label="Description" error={fe.description} hint={`What's included, what you need from the client, what's not included. ${form.description.length}/5000`}>
          {(p) => <textarea {...p} className="textarea" style={{ minHeight: 180 }} maxLength={5000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
        </Field>
        <div className="form-row">
          <Field label="Price" error={fe.priceKsc} hint="1 – 100,000">
            {(p) => <div className="input-group"><input {...p} className="input" inputMode="numeric" value={form.priceKsc || ""} onChange={num("priceKsc")} /><span className="addon">KSC</span></div>}
          </Field>
          <Field label="Delivery time" error={fe.deliveryDays}>
            {(p) => <div className="input-group"><input {...p} className="input" inputMode="numeric" value={form.deliveryDays || ""} onChange={num("deliveryDays")} /><span className="addon">days</span></div>}
          </Field>
        </div>
        <FaqEditor editor={faqEditor} errors={fe} submittedKeys={submittedFaqKeys} />
        {Object.keys(fe).length > 0 && <Alert>Some fields need attention — see the messages above.</Alert>}
        <div className="row">
          <Button type="submit" loading={save.pending}>{listing ? "Save changes" : "Publish listing"}</Button>
          <Button type="button" tone="ghost" onClick={() => navigate(-1)}>Cancel</Button>
        </div>
      </form>

      {listing && (
        <div className="card-flat stack" style={{ marginTop: 20 }}>
          <h2 style={{ fontSize: "1.1rem", margin: 0 }}>Visibility</h2>
          <ErrorAlert error={archiving ? null : setStatus.error} />
          <div className="row-between">
            <span className="muted small">{listing.status === "ACTIVE" ? "Visible in search and open for requests." : "Paused: hidden from search; existing tasks continue."}</span>
            <div className="row">
              {listing.status === "ACTIVE"
                ? <Button tone="secondary" loading={setStatus.pending} onClick={async () => { if ((await setStatus.run("PAUSED")).ok) { toast({ message: "Listing paused" }); onStatusChanged(); } }}>Pause</Button>
                : <Button tone="secondary" loading={setStatus.pending} onClick={async () => { if ((await setStatus.run("ACTIVE")).ok) { toast({ message: "Listing is live again" }); onStatusChanged(); } }}>Reactivate</Button>}
              <Button tone="danger" disabled={setStatus.pending} onClick={() => { setStatus.setError(null); setArchiving(true); }}>Archive</Button>
            </div>
          </div>
          {archiving && (
            <ConfirmDialog title="Archive this listing?" confirmLabel="Archive" pending={setStatus.pending} error={setStatus.error}
              onClose={() => { setArchiving(false); setStatus.setError(null); }}
              onConfirm={async () => {
                if ((await setStatus.run("ARCHIVED")).ok) { toast({ message: "Listing archived" }); navigate("/me/listings"); }
              }}>
              It will disappear permanently. Existing tasks are not affected.
            </ConfirmDialog>
          )}
        </div>
      )}
    </div>
  );
}

export function MyListingsPage() {
  const { data, error, loading, reload } = useAsync(() => listings.mine(), []);
  return (
    <>
      <div className="page-head">
        <div><h1>My listings</h1><p>Services you offer. Paused listings are hidden from search.</p></div>
        <Link to="/listings/new" className="btn btn-primary">New listing</Link>
      </div>
      {loading ? <LoadingBlock /> : error ? <ErrorState error={error} onRetry={reload} /> : data!.items.length === 0 ? (
        <Empty title="You haven't offered anything yet" action={<Link to="/listings/new" className="btn btn-primary">Offer a service</Link>}>
          Everyone is good at something — tutoring, design, repairs, translation…
        </Empty>
      ) : (
        <div className="grid grid-listings">{data!.items.map((l) => <ListingCard key={l.id} listing={l} showStatus />)}</div>
      )}
    </>
  );
}
