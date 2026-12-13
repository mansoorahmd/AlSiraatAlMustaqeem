// The account panel.
//
// Built to the pattern people already know from ordinary web apps (see the UI conventions in
// CLAUDE.md): an avatar + name + role badge + email header, the name shown as TEXT with a pencil
// to edit, labelled rows sharing one left edge, one primary action per section, and sign-out set
// apart at the end. Signing in, the password and the authenticator app belong to the MQ SSO;
// the panel links to its account page for them.
//
// If the research server can't be reached we say so plainly rather than showing an error.

import { useCallback, useEffect, useState } from "react";
import { remote, RemoteOffline, type Me, type ApiToken } from "../api/remote";
import { cachedMe, refreshMe } from "../hooks/useMe";
import { useFeature } from "../lib/features";
import { signOut, accountConsoleUrl } from "../auth";
import { PlanLock } from "./PlanLock";
import { HowItWorks } from "./ClipPlayer";

type Status = "loading" | "offline" | "blocked" | "missing" | "ready";

/** What the fixed rungs mean; the learner rungs between them (scholar, …) are the ladder's. */
const ROLE_HELP: Record<string, string> = {
  reader: "reads the community's work",
  student: "where every new account starts",
  moderator: "reviews what's published",
  maintainer: "full authority",
};

/** Up to two initials — the conventional avatar fallback. */
function initials(me: Me): string {
  const src = me.displayName.trim() || me.email;
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/**
 * The hosted MCP (server/src/mcp-http.ts) — nothing to install. A client that takes only a URL
 * (Claude's custom connectors) gets the token in the path; one with a config file sends it as a
 * header.
 */
const mcpUrl = (token: string) => `${remote.url}/mcp/${token}`;
function mcpConfig(token: string): string {
  return JSON.stringify({
    mcpServers: {
      "Organic-Quranic-Methodology": {
        type: "http",
        url: `${remote.url}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2);
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "never");

/**
 * "Connect an AI assistant": personal API tokens. The MCP runs headless, so it can't sign in
 * through the SSO — it reads the corpus AS YOU with a token instead, and so sees exactly what
 * your plan allows. A token stops working once you haven't signed in to the app for a while.
 * The secret is shown once, at creation; after that only its prefix.
 */
function AiAssistantSection() {
  const canAi = useFeature("ai");
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState<"url" | "config" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    remote.tokens().then(setTokens).catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const live = (tokens ?? []).filter((t) => !t.revokedAt);

  return (
    <section className="acct-section">
      <h3>Connect an AI assistant<HowItWorks clips={["assistant"]} of="Your AI assistant" /></h3>
      <p className="acct-hint">
        The MCP server lets an AI (Claude, etc.) read the Qur’an and propose research as you. Give
        it a token — it then reads exactly what your plan allows. Revoke a token to cut it off.
      </p>
      {err && <p className="acct-error" role="alert">{err}</p>}

      {live.length > 0 && (
        <ul className="acct-tokens">
          {live.map((t) => (
            <li key={t.id}>
              <span className="acct-token-label">{t.label}</span>
              <code>{t.prefix}…</code>
              <span className="acct-muted">created {when(t.createdAt)} · last used {when(t.lastUsedAt)}</span>
              <button className="ctl" disabled={busy}
                onClick={() => act(async () => { await remote.revokeToken(t.id); })}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}

      {!canAi ? (
        <p className="plan-readonly-note"><PlanLock feature="ai" /> Connecting an AI assistant needs a higher
          plan — a maintainer can upgrade your account.</p>
      ) : <>
      <div className="acct-field">
        <label htmlFor="acct-token-label">Name it</label>
        <input id="acct-token-label" placeholder="e.g. Claude on my laptop"
          value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="acct-actions">
        <button className="ctl primary" disabled={busy}
          onClick={() => act(async () => {
            const t = await remote.createToken(label.trim() || "MCP");
            setFresh(t.token); setCopied(null); setLabel("");
          })}>
          {busy ? "Creating…" : "Create token"}
        </button>
      </div>
      </>}

      {fresh && (
        <div className="acct-code-box acct-token-fresh">
          <span className="acct-hint">
            Copy this now — it won’t be shown again. It works like a password: anyone with it can
            act as you.
          </span>
          <span className="acct-hint">
            <strong>Claude app</strong> (desktop or claude.ai): Settings → Connectors → Add custom
            connector, and paste this URL:
          </span>
          <pre>{mcpUrl(fresh)}</pre>
          <button className="ctl"
            onClick={() => { void navigator.clipboard?.writeText(mcpUrl(fresh)); setCopied("url"); }}>
            {copied === "url" ? "Copied" : "Copy URL"}
          </button>
          <span className="acct-hint">
            <strong>Claude Code, Cursor and other MCP clients</strong> — add this to the MCP config:
          </span>
          <pre>{mcpConfig(fresh)}</pre>
          <button className="ctl"
            onClick={() => { void navigator.clipboard?.writeText(mcpConfig(fresh)); setCopied("config"); }}>
            {copied === "config" ? "Copied" : "Copy config"}
          </button>
          <button className="ctl" onClick={() => setFresh(null)}>Done</button>
        </div>
      )}
    </section>
  );
}

export function AccountSheet() {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the name is shown as text; the pencil opens the input
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const refresh = useCallback(async () => {
    setErr(null);
    try {
      const who = await remote.me();
      setMe(who);
      // keep the app-wide account in step (a name or role change shows everywhere)
      const key = (m: Me | null) => (m ? [m.id, m.displayName, m.role, m.plan, m.planActive, m.planExpiresAt].join("|") : "");
      if (key(who) !== key(cachedMe())) void refreshMe();
      if (who) setNameDraft(who.displayName);
      setStatus(who ? "ready" : "missing");
    } catch (e) {
      if (e instanceof RemoteOffline) {
        setStatus((await remote.reachable()) ? "blocked" : "offline");
        return;
      }
      setStatus("missing");
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const saveName = () => guard(async () => {
    await remote.setName(nameDraft);
    setEditingName(false);
    await refresh();
  });
  const cancelName = () => { setEditingName(false); setNameDraft(me?.displayName ?? ""); };

  if (status === "loading") return <p className="acct-note">Checking…</p>;

  if (status !== "ready" || !me) {
    return (
      <div className="acct">
        {err && <p className="acct-error" role="alert">{err}</p>}
        <p className="acct-note">
          {status === "offline" ? (
            <>The research server isn’t running at <code>{remote.url}</code>, so your account can’t be
            shown.</>
          ) : status === "blocked" ? (
            <>The research server is running but refused this app’s origin
            (<code>{window.location.origin}</code>). Add it to the server’s <code>CORS_ORIGINS</code> and
            restart it.</>
          ) : (
            <>Your account couldn’t be loaded.</>
          )}
        </p>
        <div className="acct-actions">
          <button className="ctl" onClick={() => void refresh()}>Try again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="acct">
      {err && <p className="acct-error" role="alert">{err}</p>}

      {/* identity header — avatar, name, role, email: the familiar arrangement */}
      <header className="acct-head">
        <div className="acct-avatar" aria-hidden>{initials(me)}</div>
        <div className="acct-who">
          {editingName ? (
            <div className="acct-name-edit">
              <input
                aria-label="Display name" autoFocus value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && nameDraft.trim()) void saveName();
                  if (e.key === "Escape") cancelName();
                }}
              />
              <button className="ctl primary" disabled={busy || !nameDraft.trim()} onClick={() => void saveName()}>Save</button>
              <button className="ctl" onClick={cancelName}>Cancel</button>
            </div>
          ) : (
            <div className="acct-name-row">
              <span className="acct-name">{me.displayName || me.email.split("@")[0]}</span>
              <button
                className="icon-btn" title="Edit your name" aria-label="Edit your name"
                onClick={() => { setNameDraft(me.displayName); setEditingName(true); }}
              >✎</button>
            </div>
          )}
          <span className="acct-email">{me.email}</span>
          <span className={`role-pill role-${me.role}`} title={ROLE_HELP[me.role] ?? ""}>{me.roleLabel || me.role}</span>
        </div>
      </header>

      <dl className="acct-rows">
        <div className="acct-row">
          <dt>Your research</dt>
          <dd><span className="acct-muted">kept privately in your account — only what you publish is shared</span></dd>
        </div>
        <div className="acct-row">
          <dt>Sign-in</dt>
          <dd>
            <a href={accountConsoleUrl} target="_blank" rel="noopener noreferrer">
              Manage your sign-in (password, authenticator)
            </a>
          </dd>
        </div>
      </dl>

      <AiAssistantSection />

      <div className="acct-footer">
        <button className="ctl" onClick={() => void signOut().catch((e) => setErr((e as Error).message))}>
          Sign out
        </button>
      </div>
    </div>
  );
}
