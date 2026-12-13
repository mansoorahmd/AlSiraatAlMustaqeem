// Pure address helpers for the sign-in flow (no browser globals, so they can be checked alone).

/**
 * The reader's place to return to after signing in, carried through the SSO in the OIDC `state`.
 * The app routes by hash, so only an in-app hash is accepted ("#/read/2:255"); anything else
 * (another path, another origin, a script URL, a non-string) is refused, so the state can never
 * send the reader somewhere else.
 */
export function safeReturnTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value.startsWith("#/") || value.length > 2048) return null;
  // no control characters or whitespace: a hash the app wrote never has them
  if (/[\u0000- \u007f]/.test(value)) return null;
  return value;
}

/** Is this address the sign-in callback (the redirect URI's own path, with its query)? */
export function isCallbackPath(pathname: string, redirectUri: string): boolean {
  return trimSlash(pathname) === trimSlash(new URL(redirectUri).pathname);
}

/** Does the query carry an authorization response (a code or an error, with its state)? */
export function hasAuthResponse(search: string): boolean {
  const q = new URLSearchParams(search);
  return (q.has("code") || q.has("error")) && q.has("state");
}

/**
 * Where to send a reader who opened the app on the wrong origin. The SSO returns only to the
 * registered redirect URI's origin, and the sign-in state is kept per origin, so the round trip
 * must start there. Only a loopback alias of the same address is moved (localhost:8000 →
 * 127.0.0.1:8000); any other origin gets null, meaning sign-in cannot work from here.
 */
export function canonicalAddress(current: URL, redirectUri: string): string | null | "same" {
  const want = new URL(redirectUri);
  if (current.origin === want.origin) return "same";
  const loopback = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  if (current.protocol === want.protocol && current.port === want.port &&
      loopback(current.hostname) && loopback(want.hostname)) {
    return `${want.origin}${current.pathname}${current.search}${current.hash}`;
  }
  return null;
}

const trimSlash = (p: string) => p.replace(/\/+$/, "");
