// What happens before the app mounts: put the reader on the right origin, and finish a sign-in
// that has just come back from the SSO.
//
// The registered redirect URI is a real path (…/callback) while the app routes by hash, so the
// address is only treated as a callback on exactly that path. After a redirect sign-in the
// reader's place comes back from the OIDC `state` (`returnTo`, a hash) and the address becomes
// the base path plus that hash BEFORE the app mounts, so the app opens where the reader was.
// The `code` and `state` never stay in the address.
//
// The same URI also answers the popup (re-authentication while the app is open) and the silent
// renew iframe. Those windows only hand the response to the window that asked, and show nothing.

import { userManager, oidc, BASE_PATH } from "./manager";
import { canonicalAddress, hasAuthResponse, isCallbackPath, safeReturnTo } from "./urls";

export type Boot =
  /** go on to the app; `error` when a sign-in came back failed (show it, don't retry by itself) */
  | { kind: "ready"; error?: string }
  /** opened on an origin the SSO will never return to: sign-in cannot work here */
  | { kind: "elsewhere"; appUrl: string }
  /** this window is leaving (moved to the right origin), or is a popup / iframe callback */
  | { kind: "away" };

let booting: Promise<Boot> | null = null;

/** Runs once per page load (React StrictMode mounts twice; the work must not). */
export function boot(): Promise<Boot> {
  booting ??= run();
  return booting;
}

async function run(): Promise<Boot> {
  const here = new URL(window.location.href);

  const where = canonicalAddress(here, oidc.redirectUri);
  if (where === null) return { kind: "elsewhere", appUrl: oidc.postLogoutRedirectUri };
  if (where !== "same") {
    window.location.replace(where);
    return { kind: "away" };
  }

  if (isCallbackPath(here.pathname, oidc.redirectUri)) {
    if (!hasAuthResponse(here.search)) {
      // the callback address opened by hand: nothing to finish
      window.history.replaceState(null, "", BASE_PATH);
      return { kind: "ready" };
    }
    return finishSignin(here);
  }

  // back from the SSO's sign-out: clear that request's state and the query it left
  if (here.searchParams.has("state") && sameDir(here.pathname, new URL(oidc.postLogoutRedirectUri).pathname)) {
    try { await userManager.signoutCallback(here.href); } catch { /* stale: nothing to clear */ }
    window.history.replaceState(null, "", `${BASE_PATH}${here.hash}`);
  }
  return { kind: "ready" };
}

async function finishSignin(here: URL): Promise<Boot> {
  const url = here.href;
  try {
    // the silent-renew iframe: hand the response to the app around it
    if (window.parent !== window) {
      await userManager.signinSilentCallback(url);
      return { kind: "away" };
    }
    // A popup that was opened before its sign-in state was written may not have a copy of this
    // tab's sessionStorage; the window that opened it holds the state and finishes the sign-in.
    const stateId = here.searchParams.get("state") ?? "";
    const known = await userManager.settings.stateStore.get(stateId);
    if (!known && sameOriginOpener()) {
      await userManager.signinPopupCallback(url);
      return { kind: "away" };
    }
    if (!known) {
      throw new Error("This sign-in answer doesn't belong to this tab — it may be old, or from another tab.");
    }
    const user = await userManager.signinCallback(url);
    if (!user) return { kind: "away" };   // it was a popup's or an iframe's; handed over
    const back = safeReturnTo((user.state as { returnTo?: unknown } | undefined)?.returnTo);
    window.history.replaceState(null, "", `${BASE_PATH}${back ?? ""}`);
    return { kind: "ready" };
  } catch (e) {
    window.history.replaceState(null, "", BASE_PATH);
    return { kind: "ready", error: (e as Error)?.message || "Sign-in did not complete." };
  }
}

function sameOriginOpener(): boolean {
  try {
    return !!window.opener && window.opener !== window && window.opener.location.origin === window.location.origin;
  } catch {
    return false;   // a cross-origin opener: not ours
  }
}

const sameDir = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
