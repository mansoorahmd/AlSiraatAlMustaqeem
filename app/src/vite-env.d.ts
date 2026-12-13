/// <reference types="vite/client" />

// The app's configuration (app/.env; a real environment variable of the same name overrides it).
interface ImportMetaEnv {
  /** where the app is served from, e.g. "/research-gate/" locally and "/" deployed */
  readonly VITE_BASE: string;
  /** the MQ SSO issuer; its discovery document names every endpoint */
  readonly VITE_OIDC_ISSUER: string;
  readonly VITE_OIDC_CLIENT_ID: string;
  /** one registered URI serves the redirect, popup and silent sign-in callbacks */
  readonly VITE_OIDC_REDIRECT_URI: string;
  readonly VITE_OIDC_POST_LOGOUT_REDIRECT_URI: string;
  readonly VITE_OIDC_SCOPES: string;
  /** the research server */
  readonly VITE_REMOTE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
