# Caddy with the web app built in: it serves the app at https://$DOMAIN/ and proxies everything
# else to the research server (deploy/Caddyfile). Build from the REPO ROOT — compose does this.

FROM node:22-bookworm-slim AS build
WORKDIR /repo
# npm validates the lockfile against every workspace, so all their manifests come along;
# only the app's dependencies are installed.
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY corpus-core/package.json corpus-core/
COPY mcp/package.json mcp/
COPY server/package.json server/
RUN npm ci --workspace app --include-workspace-root=false && npm cache clean --force
COPY app ./app
# The app is served from / and calls the research server at its own public address. It signs in
# with the MQ SSO, which returns to https://$DOMAIN/callback (Caddy serves the app there) and, on
# sign-out, to https://$DOMAIN/: both must be the redirect URIs registered for the client.
ARG DOMAIN
ARG OIDC_ISSUER=https://auth.mqadmin.site/realms/mq
ARG OIDC_CLIENT_ID=mq-research-gate
RUN test -n "$DOMAIN" \
 && VITE_BASE=/ \
    VITE_REMOTE_URL="https://$DOMAIN" \
    VITE_OIDC_ISSUER="$OIDC_ISSUER" \
    VITE_OIDC_CLIENT_ID="$OIDC_CLIENT_ID" \
    VITE_OIDC_REDIRECT_URI="https://$DOMAIN/callback" \
    VITE_OIDC_POST_LOGOUT_REDIRECT_URI="https://$DOMAIN/" \
    VITE_OIDC_SCOPES="openid profile email" \
    npm run build -w app

FROM caddy:2
COPY --from=build /repo/app/dist /srv/app
