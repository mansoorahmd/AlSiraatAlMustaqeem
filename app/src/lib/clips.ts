// The "how it works" clips: one short silent animation per feature, showing the real screen in
// use. Each is a file in app/public/clips/<id>.json, drawn by app/public/clips/player.html inside
// components/ClipPlayer.tsx. This list is what the app knows about them: the title, the length,
// and the Guide chapter each belongs to (screens/Guide.tsx lists a chapter's clips under "Watch").
//
// A clip shows a tool listing and counting, and a reader deciding. It never says what the text
// means.

import type { Tab } from "../state/store";

export interface Clip {
  id: string;
  title: string;
  /** length in seconds */
  seconds: number;
  /** the Guide chapter it belongs to */
  chapter: string;
}

// In the order the Guide tells it.
export const CLIPS = [
  { id: "overview", title: "MQ Research Gate in one minute", seconds: 60, chapter: "welcome" },
  { id: "reading", title: "Reading", seconds: 36, chapter: "read" },
  { id: "word", title: "A word's menu", seconds: 35, chapter: "word" },
  { id: "roots", title: "A root's page", seconds: 40, chapter: "word" },
  { id: "trails", title: "Following a thread", seconds: 40, chapter: "trails" },
  { id: "search", title: "Search and jump", seconds: 40, chapter: "tools" },
  { id: "grammar", title: "Search by grammar", seconds: 36.25, chapter: "tools" },
  { id: "links", title: "Links", seconds: 35, chapter: "tools" },
  { id: "saving-links", title: "Saving a link", seconds: 38, chapter: "tools" },
  { id: "rare-links", title: "Rare links", seconds: 35.5, chapter: "tools" },
  { id: "spellings", title: "Spellings", seconds: 38, chapter: "tools" },
  { id: "supplications", title: "Supplications", seconds: 36, chapter: "tools" },
  { id: "frame", title: "Opening and close", seconds: 36, chapter: "tools" },
  { id: "way-back", title: "The way back", seconds: 27.5, chapter: "tools" },
  { id: "lens", title: "The āyah lens", seconds: 37.5, chapter: "tools" },
  { id: "compare", title: "Compare", seconds: 37.5, chapter: "tools" },
  { id: "rule-checks", title: "Rule checks", seconds: 36, chapter: "checking" },
  { id: "characters", title: "Characters", seconds: 40, chapter: "checking" },
  { id: "pronouns", title: "Pronouns", seconds: 40, chapter: "checking" },
  { id: "dialogue", title: "Dialogue", seconds: 40, chapter: "checking" },
  { id: "tensions", title: "Tensions", seconds: 36, chapter: "checking" },
  { id: "evidence", title: "What a reading rests on", seconds: 38.75, chapter: "checking" },
  { id: "versions", title: "Earlier versions", seconds: 36, chapter: "checking" },
  { id: "notes", title: "Notes and questions", seconds: 38.5, chapter: "study" },
  { id: "indications", title: "Indications", seconds: 37.5, chapter: "study" },
  { id: "motifs", title: "Motifs", seconds: 37.5, chapter: "study" },
  { id: "vault", title: "The Vault", seconds: 40, chapter: "study" },
  { id: "cases", title: "A case and its board", seconds: 38.75, chapter: "research" },
  { id: "publish", title: "Publishing and review", seconds: 37, chapter: "research" },
  { id: "assistant", title: "Your AI assistant", seconds: 37.5, chapter: "ai" },
] as const satisfies readonly Clip[];

export type ClipId = (typeof CLIPS)[number]["id"];

export const clipById = (id: string): Clip | undefined => CLIPS.find((c) => c.id === id);
export const clipsOfChapter = (chapter: string): ClipId[] => CLIPS.filter((c) => c.chapter === chapter).map((c) => c.id);

/**
 * The clips that explain each screen. The help mark (?) beside a screen's title and beside its
 * entry in the Study menu both read this, so the two always open the same clips.
 */
export const SCREEN_CLIPS: Partial<Record<Tab, ClipId[]>> = {
  read: ["reading", "word", "trails", "notes"],
  search: ["search", "grammar"],
  investigate: ["cases", "evidence", "publish"],
  roots: ["roots"],
  links: ["rare-links"],
  spellings: ["spellings"],
  supplications: ["supplications"],
  frame: ["frame"],
  mylinks: ["saving-links", "tensions"],
  rules: ["rule-checks"],
  characters: ["characters", "pronouns"],
  dialogue: ["dialogue"],
  motifs: ["motifs"],
  compare: ["compare"],
  vault: ["vault"],
  diverge: ["vault"],
};

/** 0:36 */
export const clipClock = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const OPEN_CLIPS_EVENT = "open-clips";
export interface OpenClips { ids: ClipId[]; start: ClipId }

/**
 * Play clips in place, over whatever screen is showing (components/ClipPlayer.tsx hosts the
 * dialog). Several ids make a short list to pick from; `start` is the one that plays first.
 */
export function openClips(ids: ClipId[], start?: ClipId): void {
  if (!ids.length) return;
  const detail: OpenClips = { ids, start: start && ids.includes(start) ? start : ids[0]! };
  window.dispatchEvent(new CustomEvent<OpenClips>(OPEN_CLIPS_EVENT, { detail }));
}

export function onOpenClips(handler: (open: OpenClips) => void): () => void {
  const listen = (e: Event) => handler((e as CustomEvent<OpenClips>).detail);
  window.addEventListener(OPEN_CLIPS_EVENT, listen);
  return () => window.removeEventListener(OPEN_CLIPS_EVENT, listen);
}
