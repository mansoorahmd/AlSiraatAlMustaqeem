// Build one "how it works" clip file for the app from a saved copy of its film.
//
//   node app/scripts/build-clip.mjs <clip id> <folder of the film's documents>
//
// A clip is made as a Motion film on claude.ai (docs/atlas.json lists each film's address under
// `clips`). The film's store holds scenes.json, base.css, shared.js, one scene-<id>.js per scene
// and a score. Saved to a folder, each document is a file `<name>.json` whose `text` is the
// document. This writes app/public/clips/<id>.json: the scenes' code and styles, without the
// score, since the in-app player (app/public/clips/player.html) is silent.
//
// After changing a film: save its store, run this, and update the clip's length in
// app/src/lib/clips.ts if it changed.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [id, dir] = process.argv.slice(2);
if (!id || !dir) {
  console.error("usage: node app/scripts/build-clip.mjs <clip id> <folder of the film's documents>");
  process.exit(1);
}

const text = (name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")).text;
const film = JSON.parse(text("scenes.json"));
if (film.width !== 1920 || film.height !== 1080) throw new Error(`the player draws a 1920 × 1080 stage; this film is ${film.width} × ${film.height}`);

const clip = {
  id,
  width: film.width,
  height: film.height,
  background: film.background,
  scenes: film.scenes.map((s) => ({ id: s.id, name: s.name, dur: s.dur })),
  css: text("base.css"),
  shared: text("shared.js"),
  code: Object.fromEntries(film.scenes.map((s) => [s.id, text(`scene-${s.id}.js`)])),
};

// the player gives a scene only these; anything else would throw when the scene runs
const known = new Set(["scene", "stage", "h", "seg", "eo", "ei", "eio", "lerp", "clamp01", "TextFx", "W", "H", "score"]);
const all = clip.shared + Object.values(clip.code).join("\n");
const unknown = new Set([...all.matchAll(/\bkit\.([A-Za-z_]+)/g)].map((m) => m[1]).filter((k) => !known.has(k)));
for (const m of all.matchAll(/TextFx\.([A-Za-z_]+)/g)) if (m[1] !== "fadeFromRight") unknown.add(`TextFx.${m[1]}`);
if (unknown.size) throw new Error(`the player has no kit.${[...unknown].join(", kit.")}: add it to app/public/clips/player.html first`);

const out = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public", "clips", `${id}.json`);
writeFileSync(out, JSON.stringify(clip));
const seconds = film.scenes.reduce((a, s) => a + s.dur, 0);
console.log(`${id}: ${film.scenes.length} scenes, ${seconds} s -> ${out}`);
