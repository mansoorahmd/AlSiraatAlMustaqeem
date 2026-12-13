import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Configuration is in app/.env; a real environment variable of the same name wins over it (the
// deployed build sets VITE_BASE=/ and its own addresses). The MQ SSO only returns to exact
// redirect URIs, so dev and preview both serve on 127.0.0.1:8000 — never localhost, never another
// port. Everything the app reads and writes is on the research server (VITE_REMOTE_URL), so
// there is nothing to proxy.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const at = { host: "127.0.0.1", port: 8000, strictPort: true };
  return {
    base: env.VITE_BASE || "/",
    plugins: [react()],
    server: at,
    preview: at,
  };
});
