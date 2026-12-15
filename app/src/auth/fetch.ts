// Every call to the research server goes through `authFetch`: it carries the SSO access token
// as `Authorization: Bearer …` (never the ID or refresh token), read from the UserManager on
// every call because the token is renewed every 13 minutes or so (it lives for 15).
//
// A `401` with code `invalid_token` means the server no longer accepts the token: renew it once
// (concurrent refusals share one renewal) and send the request once more. If the SSO refuses the
// renewal (the refresh token or the 7-day session is over) the user is removed, and the sign-in
// bar (AuthGate) takes over without unmounting the app. A renewal that fails for any other reason
// (offline, a timeout) keeps the session and is tried again.
// A `403` with code `email_unverified` is announced to the gate, which explains it.

import { ErrorResponse, type User } from "oidc-client-ts";
import { userManager, RENEW_AHEAD_S } from "./manager";

/** Something the server said about the account itself, shown by the gate over the app. */
export interface AccountBlock { code: "email_unverified"; detail: string }

let block: AccountBlock | null = null;
const blockListeners = new Set<(b: AccountBlock | null) => void>();

export function accountBlock(): AccountBlock | null { return block; }
export function onAccountBlock(fn: (b: AccountBlock | null) => void): () => void {
  blockListeners.add(fn);
  return () => { blockListeners.delete(fn); };
}
function setBlock(b: AccountBlock | null): void {
  block = b;
  for (const fn of blockListeners) fn(b);
}

let renewing: Promise<User | null> | null = null;

/**
 * One renewal at a time (with the refresh token). When the SSO refuses it, the session is over
 * and the user is removed (signed out in this tab); any other failure leaves the session as it
 * is, and null comes back.
 */
export function renew(): Promise<User | null> {
  renewing ??= userManager.signinSilent()
    .catch(async (e: unknown) => {
      if (e instanceof ErrorResponse) await userManager.removeUser();
      return null;
    })
    .finally(() => { renewing = null; });
  return renewing;
}

/** Renew if the access token ends within `aheadS` seconds (or has ended). */
async function renewIfDue(aheadS: number): Promise<void> {
  const user = await userManager.getUser();
  if (user && (user.expires_in ?? 0) <= aheadS) await renew();
}

/**
 * Keeps the access token fresh while the app is open: renew when the library says it is about to
 * end, and check again every 30 s and whenever the tab comes back or the network returns (a
 * hidden tab's timers are slowed, a sleeping laptop's stop, and a failed renewal needs a retry).
 * Returns the cleanup.
 */
export function keepFresh(): () => void {
  const check = () => void renewIfDue(RENEW_AHEAD_S);
  const onShow = () => { if (document.visibilityState === "visible") check(); };
  const offExpiring = userManager.events.addAccessTokenExpiring(() => void renew());
  const timer = window.setInterval(check, 30_000);
  document.addEventListener("visibilitychange", onShow);
  window.addEventListener("online", check);
  return () => {
    offExpiring();
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onShow);
    window.removeEventListener("online", check);
  };
}

/** The current access token, renewed first if it ends within 30 s. */
async function currentToken(): Promise<string | null> {
  await renewIfDue(30);
  const user = await userManager.getUser();
  return user && !user.expired ? user.access_token : null;
}

function send(input: string | URL, init: RequestInit, token: string | null): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  else headers.delete("Authorization");
  return fetch(input, { ...init, headers });
}

/** The `code` in a JSON error body, without consuming the response. */
async function codeOf(res: Response): Promise<{ code?: string; detail?: string }> {
  try { return (await res.clone().json()) as { code?: string; detail?: string }; } catch { return {}; }
}

export async function authFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const token = await currentToken();
  let res = await send(input, init, token);

  if (res.status === 401 && token && (await codeOf(res)).code === "invalid_token") {
    // another request may already have renewed it while this one was out
    // (or the renewal already failed and the user is gone: then there is nothing to retry with)
    const current = await userManager.getUser();
    if (!current) return res;
    const fresh = current.access_token !== token ? current.access_token : (await renew())?.access_token ?? null;
    if (!fresh) return res;
    res = await send(input, init, fresh);
    if (res.status === 401 && (await codeOf(res)).code === "invalid_token") await userManager.removeUser();
  }

  if (res.status === 403) {
    const body = await codeOf(res);
    if (body.code === "email_unverified") {
      setBlock({ code: "email_unverified", detail: body.detail ?? "Your email address isn't verified yet." });
    }
  }
  return res;
}
