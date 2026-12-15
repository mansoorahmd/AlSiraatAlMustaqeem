# MQ Research Gate — desktop (Electron)

The desktop app is a thin native shell around the **same** web app. There is no back end in it:
everything the app reads and writes (the corpus, your research, the community) is on the research
server, exactly as in the browser.

**It cannot sign you in.** The app signs in through the MQ SSO, which returns only to the web app's
registered addresses (`http://127.0.0.1:8000/research-gate/callback` locally,
`https://research-gate.mqadmin.site/callback` deployed). The window runs at another address, so it
opens on the app's "Sign-in isn't available here" screen, whose link opens the web app in the system
browser. This stays so until the SSO supports desktop clients. No installers are built.

## How it fits together

```
Electron main (electron/main.mjs)
  ├─ picks a stable local port (51789, or the next free one)
  ├─ serves the built app (app/dist, built with base "/") from a tiny file server on 127.0.0.1
  └─ opens a BrowserWindow at http://localhost:<port>/
```

- **The file server** is ~20 lines in `main.mjs`: files from `app/dist`, `index.html` for anything
  else, and nothing outside `app/dist` (a path that escapes it gets 403).
- **The base path.** The web build is served under `/research-gate/` locally (`VITE_BASE` in
  `app/.env`); the window serves `app/dist` at `/`, so `npm run electron:dev` builds it with
  `--base=/`. That leaves `app/dist` built for `/`; `npm start` rebuilds it for the web.
- **No preload, no IPC.** The window is a plain web page (`contextIsolation`, no Node). Links to any
  other address open in the system browser.
- **The MCP server is unrelated**: it's a separate stdio process Claude Desktop launches.

## Run it

```bash
npm run electron:dev        # builds the app for "/", launches Electron
```
