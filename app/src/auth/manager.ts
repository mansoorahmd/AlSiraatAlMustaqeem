// The one OIDC client of the app: Authorization Code + PKCE against the MQ SSO, built from the
// env (app/.env). Endpoints come from the issuer's discovery document; nothing is hard-coded.
//
// Tokens live in sessionStorage only (this tab, gone when it closes), never localStorage: both
// the user (oidc.user:<issuer>:<client_id>) and the in-flight sign-in state.
//
// The SSO issues an access token for 15 minutes and a refresh token for its session (7 days).
// The access token is renewed RENEW_AHEAD_S before it ends, with the refresh token, by the app's
// own single renewal (fetch.ts `renew`, started by `keepFresh`), not the library's automatic
// one: that one would race it with the same refresh token, and treats a network blip as the end
// of the session.

import { ErrorTimeout, UserManager, WebStorageStateStore } from "oidc-client-ts";

/** Renew the access token this many seconds before it ends (it is issued for 15 minutes). */
export const RENEW_AHEAD_S = 120;

const env = import.meta.env;

export const oidc = {
  issuer: env.VITE_OIDC_ISSUER,
  clientId: env.VITE_OIDC_CLIENT_ID,
  redirectUri: env.VITE_OIDC_REDIRECT_URI,
  postLogoutRedirectUri: env.VITE_OIDC_POST_LOGOUT_REDIRECT_URI,
  scopes: env.VITE_OIDC_SCOPES || "openid profile email",
};

/**
 * What to tell the reader when a sign-in step failed. A request to the SSO that got no answer at
 * all (the browser's network TypeError: "Failed to fetch", "Load failed", "NetworkError…", or the
 * library's timeout) means the SSO can't be reached from this network: say that, by name.
 */
export function signInErrorText(e: unknown): string {
  const unreachable = e instanceof ErrorTimeout ||
    (e instanceof TypeError && /fetch|network|load failed/i.test(e.message));
  if (unreachable) {
    return `Can't reach the MQ sign-in server (${new URL(oidc.issuer).host}) from this network. ` +
      "Try another connection, such as mobile data.";
  }
  return (e instanceof Error && e.message) || "Sign-in did not complete.";
}

/** Keycloak's own account console: password, authenticator app, sessions. */
export const accountConsoleUrl = `${oidc.issuer.replace(/\/+$/, "")}/account`;

/** Where the app is served from ("/research-gate/" locally, "/" deployed). */
export const BASE_PATH: string = import.meta.env.BASE_URL;

export const userManager = new UserManager({
  authority: oidc.issuer,
  client_id: oidc.clientId,
  redirect_uri: oidc.redirectUri,
  post_logout_redirect_uri: oidc.postLogoutRedirectUri,
  scope: oidc.scopes,
  response_type: "code",
  automaticSilentRenew: false,
  accessTokenExpiringNotificationTimeInSeconds: RENEW_AHEAD_S,
  monitorSession: false,
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
});

/** End the session at the SSO too; it returns to the post-logout URI, which signs in afresh. */
export function signOut(): Promise<void> {
  return userManager.signoutRedirect();
}
