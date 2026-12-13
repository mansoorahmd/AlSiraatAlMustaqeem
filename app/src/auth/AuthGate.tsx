// The whole app is behind sign-in through the MQ SSO. This gate wraps it (main.tsx):
//
//   wrong origin        localhost:8000 is moved to 127.0.0.1:8000 (the SSO returns only there);
//                       any other origin is told that sign-in can't work from it
//   callback / loading  a loading state only
//   signed out          one redirect to the SSO, carrying the reader's place (the hash); if it
//                       fails, the error and a "Sign in" button, never an automatic retry
//   signed in           the app. From then on it stays mounted: when the session ends (a renewal
//                       failed, the token was refused) a sign-in bar sits over it and signs in
//                       again in a popup, so work not yet saved survives
//   email unverified    the server's 403 explained, with sign-out
//
// The SSO is the only way in, so this file and the rest of app/src/auth hold all the sign-in
// code; no Node or Electron API is used, so a desktop flow could replace the redirect handling.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AuthProvider, useAuth } from "react-oidc-context";
import { boot, type Boot } from "./boot";
import { userManager, signOut } from "./manager";
import { accountBlock, onAccountBlock, keepFresh, renew, type AccountBlock } from "./fetch";

const message = (e: unknown) => (e instanceof Error && e.message) || "Sign-in did not complete.";
const toSignIn = () => userManager.signinRedirect({ state: { returnTo: window.location.hash } });

/** The automatic redirect is attempted once per page load, however often the gate renders. */
let autoSignInTried = false;

export function AuthGate({ children, onUserChange }: { children: ReactNode; onUserChange?: () => void }) {
  const [started, setStarted] = useState<Boot | null>(null);
  useEffect(() => {
    let live = true;
    void boot().then((b) => { if (live) setStarted(b); });
    return () => { live = false; };
  }, []);

  if (!started || started.kind === "away") return <Waiting text="Signing in…" />;
  if (started.kind === "elsewhere") return <Elsewhere appUrl={started.appUrl} />;
  return (
    // the callback was finished in boot(), before anything mounted
    <AuthProvider userManager={userManager} skipSigninCallback>
      <Gate startError={started.error ?? null} onUserChange={onUserChange}>{children}</Gate>
    </AuthProvider>
  );
}

function Gate({ children, startError, onUserChange }: {
  children: ReactNode; startError: string | null; onUserChange?: () => void;
}) {
  const auth = useAuth();
  const signedIn = auth.isAuthenticated;
  const [entered, setEntered] = useState(false);
  const [error, setError] = useState<string | null>(startError);
  const [block, setBlock] = useState<AccountBlock | null>(accountBlock());
  useEffect(() => onAccountBlock(setBlock), []);

  useEffect(() => { if (signedIn) setEntered(true); }, [signedIn]);

  // renew the 15-minute access token before it ends; when the SSO refuses (its 7-day session is
  // over) the user is removed and the bar takes over
  useEffect(() => keepFresh(), []);

  // a new person: load their account; a DIFFERENT person while the app is open: what's on
  // screen is the previous person's, so start over
  const sub = signedIn ? auth.user?.profile.sub : undefined;
  const lastSub = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!sub || sub === lastSub.current) return;
    if (lastSub.current) { window.location.reload(); return; }
    lastSub.current = sub;
    onUserChange?.();
  }, [sub, onUserChange]);

  // signed out before the app ever showed: go to the SSO, once
  const failed = error ?? (auth.error ? auth.error.message : null);
  useEffect(() => {
    if (entered || signedIn || auth.isLoading || failed || autoSignInTried) return;
    autoSignInTried = true;
    void (async () => {
      // a kept session whose access token ran out (a reload after a while): renew it quietly
      const kept = await userManager.getUser();
      if (kept?.refresh_token) {
        if (await renew()) return;   // the same renewal a refused request would share
      }
      try { await toSignIn(); } catch (e) { setError(message(e)); }
    })();
  }, [entered, signedIn, auth.isLoading, failed]);

  if (!entered && !signedIn) {
    if (failed) {
      return (
        <Card title="Sign in to MQ Research Gate">
          <p className="acct-error" role="alert">{failed}</p>
          <p className="gate-lede">You sign in with your MQ account.</p>
          <div className="acct-actions">
            <button className="ctl primary" onClick={() => { setError(null); toSignIn().catch((e) => setError(message(e))); }}>
              Sign in
            </button>
          </div>
        </Card>
      );
    }
    return <Waiting text={auth.isLoading ? "Loading…" : "Taking you to sign in…"} />;
  }

  return (
    <>
      {children}
      {!signedIn && <SessionBar />}
      {block && <Blocked detail={block.detail} />}
    </>
  );
}

/** Over the open app when the session has ended: sign in again without leaving the page. */
function SessionBar() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const again = async () => {
    setBusy(true); setErr(null);
    try {
      await userManager.signinPopup({ popupAbortOnClose: true });
    } catch (e) {
      const m = message(e);
      if (/closed by user/i.test(m)) return;   // the reader closed it: just offer it again
      setErr(/disposed window/i.test(m) ? "Your browser blocked the sign-in window." : m);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-bar" role="alert">
      <div className="auth-bar-text">
        <strong>You've been signed out</strong>
        <span>Sign in again to keep working. Nothing on this page is lost.</span>
        {err && (
          <span className="auth-bar-error">
            {err}{" "}
            <button className="linkish" onClick={() => { toSignIn().catch((e) => setErr(message(e))); }}>
              Sign in on this page instead
            </button>{" "}
            (anything not yet saved is lost).
          </span>
        )}
      </div>
      <div className="auth-bar-actions">
        <button className="ctl primary" disabled={busy} onClick={() => void again()}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
    </div>
  );
}

/** The server refuses an account whose email isn't verified at the SSO. */
function Blocked({ detail }: { detail: string }) {
  return (
    <div className="auth-scrim">
      <Card title="Verify your email address">
        <p className="acct-error" role="alert">{detail}</p>
        <p className="gate-lede">Follow the link in the email the MQ SSO sent you (check your spam folder),
          then sign in again.</p>
        <div className="acct-actions">
          <button className="ctl primary" onClick={() => void signOut()}>Sign out</button>
        </div>
      </Card>
    </div>
  );
}

function Elsewhere({ appUrl }: { appUrl: string }) {
  return (
    <Card title="Sign-in isn't available here">
      <p className="gate-lede">
        This copy of the app runs at <code>{window.location.origin}</code>, and the MQ SSO only signs
        people in to the app at <a href={appUrl} target="_blank" rel="noopener noreferrer">{appUrl}</a>.
        Open it there.
      </p>
    </Card>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <div className="gate">
      <p className="gate-wait" role="status">{text}</p>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="gate">
      <div className="gate-card">
        <h1 className="gate-title">{title}</h1>
        {children}
      </div>
    </div>
  );
}
