// The "how it works" clips, played in place.
//
//   <HowItWorks screen="rules" of="Rule checks" />  the help mark (?) beside a title or a menu entry
//   <ClipHost />                mounted once in App: the dialog those buttons (and the Guide) open
//   <ClipPlayer />              the stage and its controls
//
// A clip is drawn by app/public/clips/player.html in a sandboxed frame: it gets the clip's file
// and the time to draw, and nothing of the app (no session, no storage). The clock and the
// controls are here. There is no sound. The dialog opens over the screen you are on and closes
// back to it, so watching never takes you away from your place.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SCREEN_CLIPS, clipById, clipClock, onOpenClips, openClips, type ClipId, type OpenClips } from "../lib/clips";
import type { Tab } from "../state/store";

const BASE = import.meta.env.BASE_URL;

type Stage = "loading" | "ready" | "error";

export function ClipPlayer({ id, title }: { id: ClipId; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const time = useRef(0);
  const clip = useRef<unknown>(null);
  const frameUp = useRef(false);
  const sent = useRef(false);
  const [stage, setStage] = useState<Stage>("loading");
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);

  const post = (msg: unknown) => frame.current?.contentWindow?.postMessage(msg, "*");

  // hand the clip to the frame once both have arrived
  const handOver = useCallback(() => {
    if (sent.current || !frameUp.current || !clip.current) return;
    sent.current = true;
    post({ type: "clip-load", clip: clip.current });
  }, []);

  useEffect(() => {
    let live = true;
    fetch(`${BASE}clips/${id}.json`)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((data) => { if (live) { clip.current = data; handOver(); } })
      .catch(() => { if (live) setStage("error"); });
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data) return;
      const msg = e.data as { type?: string; duration?: number };
      if (msg.type === "clip-ready") { frameUp.current = true; handOver(); }
      else if (msg.type === "clip-loaded") {
        setDuration(Number(msg.duration) || 0);
        setStage("ready");
        // it was asked for, so it plays; unless the reader has asked the system for less motion
        setPlaying(!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      } else if (msg.type === "clip-error") { setPlaying(false); setStage("error"); }
    };
    window.addEventListener("message", hear);
    return () => { live = false; window.removeEventListener("message", hear); };
  }, [id, handOver]);

  // Draw one moment. The slider and the readout are moved directly: sixty React renders a second
  // for a clock is waste.
  const show = useCallback((t: number) => {
    time.current = t;
    post({ type: "clip-time", t });
    if (range.current) range.current.value = String(t);
    if (readout.current) readout.current.textContent = clipClock(t);
  }, []);

  useEffect(() => {
    if (!playing || stage !== "ready") return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // a tab that was in the background comes back with one long gap: don't leap over it
      const next = time.current + Math.min(0.1, (now - last) / 1000);
      last = now;
      if (next >= duration) { show(duration); setPlaying(false); setEnded(true); return; }
      show(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, stage, duration, show]);

  const toggle = () => {
    if (stage !== "ready") return;
    if (ended) { show(0); setEnded(false); setPlaying(true); } else setPlaying((p) => !p);
  };
  const seek = (t: number) => {
    const to = Math.max(0, Math.min(duration, t));
    show(to);
    setEnded(to >= duration);
  };
  const onKey = (e: KeyboardEvent) => {
    if (stage !== "ready") return;
    if (e.key === "ArrowLeft") { e.preventDefault(); seek(time.current - 5); }
    else if (e.key === "ArrowRight") { e.preventDefault(); seek(time.current + 5); }
    else if (e.key === "k" || (e.key === " " && !(e.target instanceof HTMLButtonElement))) { e.preventDefault(); toggle(); }
  };

  const action = ended ? "Play again" : playing ? "Pause" : "Play";
  return (
    <div className="clip-player" onKeyDown={onKey}>
      {stage === "error" && (
        <p className="clip-error" role="alert">This clip could not be loaded. The Guide explains the same steps in words.</p>
      )}
      <div className="clip-stage">
        <iframe ref={frame} className="clip-frame" src={`${BASE}clips/player.html`} sandbox="allow-scripts"
          title={`${title}: an animation of the screen in use, without sound`} tabIndex={-1}
          onLoad={() => { frameUp.current = true; handOver(); }} />
        {/* the frame would swallow clicks and the keyboard; this takes them instead */}
        <button type="button" className="clip-hit" onClick={toggle} disabled={stage !== "ready"} aria-label={action} title={action}>
          {stage === "loading" && <span className="clip-wait">Loading…</span>}
          {stage === "ready" && !playing && <span className="clip-big" aria-hidden>{ended ? "↻" : "▶"}</span>}
        </button>
      </div>
      <div className="clip-controls">
        <button type="button" className="ctl clip-play" onClick={toggle} disabled={stage !== "ready"} aria-label={action} title={action}>
          <span className="clip-ic" aria-hidden>{ended ? "↻" : playing ? "❚❚" : "▶"}</span>
        </button>
        <input ref={range} className="clip-range" type="range" min={0} max={duration || 1} step="any" defaultValue={0}
          disabled={stage !== "ready"} aria-label="Position in the clip"
          onPointerDown={() => setPlaying(false)}
          onChange={(e) => seek(Number(e.target.value))} />
        <span className="clip-time"><span ref={readout}>0:00</span> / {clipClock(duration)}</span>
      </div>
    </div>
  );
}

/** The dialog the clips play in. Mounted once (App.tsx); opened with openClips(). */
export function ClipHost() {
  const [open, setOpen] = useState<OpenClips | null>(null);
  const [current, setCurrent] = useState<ClipId | null>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => onOpenClips((o) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(o);
    setCurrent(o.start);
  }), []);

  const close = useCallback(() => {
    setOpen(null);
    setCurrent(null);
    opener.current?.focus?.();
  }, []);

  useEffect(() => {
    if (!open) return;
    closeBtn.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  const clip = current ? clipById(current) : undefined;
  if (!open || !current || !clip) return null;
  const at = open.ids.indexOf(current);
  const next = at >= 0 && at < open.ids.length - 1 ? clipById(open.ids[at + 1]!) : undefined;

  return (
    <div className="modal-overlay clip-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`clip-modal${open.ids.length > 1 ? " has-list" : ""}`} role="dialog" aria-modal="true" aria-labelledby="clip-title">
        <header className="clip-head">
          <div className="clip-head-text">
            <p className="clip-title" id="clip-title">{clip.title}</p>
            <p className="clip-sub">How it works · {Math.round(clip.seconds)} seconds · no sound</p>
          </div>
          <button ref={closeBtn} type="button" className="ctl clip-close" onClick={close} title="Close" aria-label="Close">✕</button>
        </header>
        <div className="clip-body">
          {/* a screen's few clips sit side by side; a Guide chapter's many go in a menu, so the
              picture keeps its place under them */}
          {open.ids.length > 4 && (
            <label className="clip-choose">
              <span className="clip-choose-label">Clip {at + 1} of {open.ids.length}</span>
              <select className="settings-select clip-select" value={current} onChange={(e) => setCurrent(e.target.value as ClipId)}>
                {open.ids.map((id) => {
                  const c = clipById(id);
                  return c ? <option key={id} value={id}>{c.title} · {clipClock(c.seconds)}</option> : null;
                })}
              </select>
            </label>
          )}
          {open.ids.length > 1 && open.ids.length <= 4 && (
            <div className="clip-list" role="group" aria-label="Clips for this screen">
              {open.ids.map((id) => {
                const c = clipById(id);
                if (!c) return null;
                return (
                  <button key={id} type="button" className={`ctl clip-pick${id === current ? " active" : ""}`}
                    aria-pressed={id === current} onClick={() => setCurrent(id)}>
                    <span className="clip-pick-name">{c.title}</span>
                    <span className="clip-pick-len">{clipClock(c.seconds)}</span>
                  </button>
                );
              })}
            </div>
          )}
          <ClipPlayer key={current} id={current} title={clip.title} />
        </div>
        <footer className="clip-foot">
          <span className="clip-foot-note">Every clip is in the Guide, under ? in the top bar.</span>
          <button type="button" className="ctl" onClick={close}>Close</button>
          {next && (
            <button type="button" className="ctl primary" onClick={() => setCurrent(next.id as ClipId)}>Next: {next.title} →</button>
          )}
        </footer>
      </div>
    </div>
  );
}

/**
 * The way into a clip. By default a help mark: a small round "?" that sits at the end of a page
 * title, a section heading or a menu entry, the place people look for help on a thing. `of`
 * names the thing, for the tooltip and for screen readers. With `label` it is a labelled button
 * instead, for a menu or a banner where every entry is words.
 *
 * Pass `screen` to open that screen's clips (SCREEN_CLIPS), or `clips` for a panel's own. One
 * clip plays; several give a short list to pick from, the first playing.
 */
export function HowItWorks({ clips, screen, of, label, onOpen }: {
  clips?: ClipId[]; screen?: Tab; of?: string; label?: string; onOpen?: () => void;
}) {
  const ids = clips ?? (screen ? SCREEN_CLIPS[screen] : undefined) ?? [];
  if (!ids.length) return null;
  const open = () => { openClips(ids); onOpen?.(); };
  if (label) {
    return (
      <button type="button" className="ctl how-btn" onClick={open} title="Watch a short clip of this in use (no sound)">
        <span className="how-ic" aria-hidden>▶</span>{label}
      </button>
    );
  }
  const what = of ? `How it works: ${of}` : "How it works";
  return (
    <button type="button" className="how-tip" onClick={open} title={`${what} (a short clip, no sound)`} aria-label={what}>?</button>
  );
}
