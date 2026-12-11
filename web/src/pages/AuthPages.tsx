import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { auth } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { safeNext } from "../components/guards";
import { Alert, Button, ErrorAlert, Field, useSubmit } from "../components/ui";
import { hasWallet, signChallenge } from "../lib/wallet";

function AuthCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <div className="card auth-card">
      <h1 style={{ fontSize: "1.8rem" }}>{title}</h1>
      {subtitle && <p className="muted">{subtitle}</p>}
      {children}
    </div>
  );
}

export function LoginPage() {
  const { login, adopt } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const submit = useSubmit(login);
  const wallet = useSubmit(async () => {
    const { nonce, signature } = await signChallenge((address) => auth.walletChallenge(address, "LOGIN"));
    adopt(await auth.walletLogin(nonce, signature));
  });
  const next = safeNext(params.get("next"));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if ((await submit.run(email, password)).ok) navigate(next, { replace: true });
  }

  return (
    <AuthCard title="Welcome back" subtitle="Log in to manage your tasks and credits.">
      <form className="stack" onSubmit={onSubmit} noValidate>
        {params.get("reset") === "1" && <Alert tone="success">Password updated — log in with your new password.</Alert>}
        <ErrorAlert error={submit.error} />
        <Field label="Email">{(p) => <input {...p} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(p) => <input {...p} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <div className="row-between small">
          <Link to="/forgot-password">Forgot password?</Link>
        </div>
        <Button type="submit" size="lg" block loading={submit.pending}>Log in</Button>
      </form>
      {hasWallet() && (
        <>
          <div className="row" style={{ margin: "20px 0", gap: 12 }}><hr style={{ flex: 1, margin: 0 }} /><span className="small muted">or</span><hr style={{ flex: 1, margin: 0 }} /></div>
          <ErrorAlert error={wallet.error} />
          <Button tone="secondary" block loading={wallet.pending} onClick={async () => {
            if ((await wallet.run()).ok) navigate(next, { replace: true });
          }}>Sign in with your wallet</Button>
          <p className="small muted" style={{ marginTop: 8 }}>Only works for a wallet you've linked in Settings. Signing is free.</p>
        </>
      )}
      <p className="small" style={{ marginTop: 20, marginBottom: 0 }}>New here? <Link to={`/register${params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : ""}`}>Create an account</Link></p>
    </AuthCard>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ displayName: "", email: "", password: "" });
  const submit = useSubmit(register);
  const fe = submit.fieldErrors;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if ((await submit.run(form.email, form.password, form.displayName)).ok) navigate(safeNext(params.get("next")), { replace: true });
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const generalError = submit.error instanceof ApiError && submit.error.code === "VALIDATION_ERROR" ? null : submit.error;

  return (
    <AuthCard title="Join Kaushal Dhan" subtitle="Offer what you're good at. Get help with what you're not. Verify your email to get 100 welcome credits.">
      <form className="stack" onSubmit={onSubmit} noValidate>
        <ErrorAlert error={generalError} />
        <Field label="Your name" error={fe.displayName} hint="Shown on your profile and listings.">
          {(p) => <input {...p} className="input" autoComplete="name" required minLength={2} maxLength={60} value={form.displayName} onChange={set("displayName")} />}
        </Field>
        <Field label="Email" error={fe.email}>{(p) => <input {...p} className="input" type="email" autoComplete="email" required value={form.email} onChange={set("email")} />}</Field>
        <Field label="Password" error={fe.password} hint="At least 10 characters. A short phrase works well.">
          {(p) => <input {...p} className="input" type="password" autoComplete="new-password" required minLength={10} value={form.password} onChange={set("password")} />}
        </Field>
        <Button type="submit" size="lg" block loading={submit.pending}>Create account</Button>
      </form>
      <p className="small" style={{ marginTop: 20, marginBottom: 0 }}>Already have an account? <Link to="/login">Log in</Link></p>
    </AuthCard>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const { setMe, refreshCounters, status } = useAuth();
  const [state, setState] = useState<"working" | "done" | "error">("working");
  const [error, setError] = useState<string>();
  const started = useRef(false); // StrictMode runs effects twice in dev; the token is single-use.

  useEffect(() => {
    const token = params.get("token");
    if (started.current) return;
    started.current = true;
    if (!token) { setState("error"); setError("This link is missing its token."); return; }
    auth.verifyEmail(token).then(
      (r) => { setState("done"); if (status === "authenticated") { setMe(r.user); refreshCounters(); } },
      (e: unknown) => { setState("error"); setError(e instanceof Error ? e.message : "Verification failed"); },
    );
  }, [params, setMe, refreshCounters, status]);

  return (
    <AuthCard title="Email verification">
      {state === "working" && <p className="muted">Verifying…</p>}
      {state === "done" && (
        <div className="stack">
          <Alert tone="success">Your email is verified and your welcome credits have been added. 🎉</Alert>
          <Link to="/listings" className="btn btn-primary">Explore services</Link>
        </div>
      )}
      {state === "error" && (
        <div className="stack">
          <Alert>{error}</Alert>
          <p className="small muted">Links expire after 48 hours and work once. Log in and use “Resend email” to get a new one.</p>
        </div>
      )}
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const submit = useSubmit(auth.forgotPassword);
  return (
    <AuthCard title="Reset your password" subtitle="We'll email you a link to choose a new one.">
      {sent ? (
        <Alert tone="success">If an account exists for <strong>{email}</strong>, a reset link is on its way. It expires in 1 hour.</Alert>
      ) : (
        <form className="stack" noValidate onSubmit={async (e) => { e.preventDefault(); if ((await submit.run(email)).ok) setSent(true); }}>
          <ErrorAlert error={submit.error} />
          <Field label="Email" error={submit.fieldErrors.email}>{(p) => <input {...p} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Button type="submit" block loading={submit.pending}>Send reset link</Button>
        </form>
      )}
      <p className="small" style={{ marginTop: 20, marginBottom: 0 }}><Link to="/login">Back to log in</Link></p>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const submit = useSubmit(auth.resetPassword);
  const token = params.get("token") ?? "";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) { setMismatch(true); return; }
    setMismatch(false);
    if ((await submit.run(token, password)).ok) navigate("/login?reset=1", { replace: true });
  }

  return (
    <AuthCard title="Choose a new password" subtitle="This signs you out on every device.">
      {!token ? <Alert>This link is missing its token. Request a new one.</Alert> : (
        <form className="stack" noValidate onSubmit={onSubmit}>
          <ErrorAlert error={submit.error instanceof ApiError && submit.error.code === "VALIDATION_ERROR" ? null : submit.error} />
          <Field label="New password" error={submit.fieldErrors.password} hint="At least 10 characters.">
            {(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <Field label="Confirm new password" error={mismatch ? "Passwords don't match" : undefined}>
            {(p) => <input {...p} className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
          <Button type="submit" block loading={submit.pending}>Update password</Button>
        </form>
      )}
    </AuthCard>
  );
}
