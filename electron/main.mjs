// Electron main process for MQ Research Gate desktop.
//
// It serves the built web app (app/dist, built with base "/") from a tiny static file server on
// a local port and opens a window at it: a native shell around the same SPA. Everything the app
// reads and writes (the corpus, the reader's research, the community) is on the research server;
// nothing of it is on disk.
//
// The app signs in through the MQ SSO, which returns only to the web app's registered addresses,
// not to this window. Until the SSO supports desktop clients the window shows the app's
// "sign-in isn't available here" screen.

import { app, BrowserWindow, Menu, shell } from "electron";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, resolve, sep } from "node:path";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import net from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
// the built web app, in the repo (npm run electron:dev builds it first)
const DIST = resolve(join(here, "..", "app", "dist"));

// A stable port, so the window's origin (localhost:PORT) is the same on every launch. Only if
// it's taken do we step to the next one.
const PREFERRED_PORT = 51789;

function isFree(port) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once("error", () => res(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => res(true)));
  });
}

async function stablePort() {
  for (let p = PREFERRED_PORT; p < PREFERRED_PORT + 20; p++) {
    if (await isFree(p)) return p;
  }
  return PREFERRED_PORT; // give up gracefully; the server will report if truly blocked
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".webmanifest": "application/manifest+json",
};

let server = null;
let serverPort = null;

/** Serve app/dist on 127.0.0.1:<port> — unknown paths get index.html (the app routes itself). */
async function startServer() {
  if (serverPort) return serverPort;   // macOS re-activation: the one already running
  const port = await stablePort();
  const root = DIST;
  server = http.createServer(async (req, res) => {
    let file = resolve(root, "." + decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try { if (!(await stat(file)).isFile()) throw new Error("not a file"); } catch { file = join(root, "index.html"); }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, "127.0.0.1", ok); });
  return (serverPort = port);
}

function createWindow(port) {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#f4f1ea",
    title: "MQ Research Gate",
    autoHideMenuBar: true, // no File/Edit/View/Window/Help bar
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  // open every other address in the system browser, not inside the app (the web app's own
  // address among them: that is where signing in works)
  const own = `http://localhost:${port}`;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === own || url.startsWith(`${own}/`)) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.loadURL(`${own}/`);
}

app.whenReady().then(async () => {
  // no native menu bar (File / Edit / View / Window / Help). On macOS a minimal app
  // menu still shows in the system bar; on Windows/Linux the bar is gone entirely.
  Menu.setApplicationMenu(null);
  try {
    const port = await startServer();
    createWindow(port);
  } catch (err) {
    console.error("[mqrg] failed to start:", err);
    app.quit();
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) startServer().then(createWindow);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("quit", () => { try { server?.close(); } catch { /* already gone */ } });
