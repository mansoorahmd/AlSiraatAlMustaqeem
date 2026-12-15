# The corpus

The corpus is the reference material: the Qur'an text in every script, each word's root and form
(morphology), the roots and their derived forms, the classical dictionaries (Lane, Lisān, Maqāyīs,
Mufradāt and others) keyed to each root, plus translations and search indexes. It is read-only to
the app and the MCP.

It exists in two places:

- **`quran.db`** (SQLite, project root, not in git) — the built source. Used by the tests, the
  parity check, the MCP with `MQ_CORPUS=local`, and the mobile app's build script.
- **Postgres schema `corpus`** on the research server — a copy loaded from `quran.db` and proven
  identical. This is what the app and the MCP read, at `/corpus`, gated by plan features
  (`SERVER.md`).

---

## `quran.db`

SQLite with WAL mode, foreign-key constraints enabled. Open it with DB Browser for SQLite or the
VS Code SQLite Viewer extension.

### Root hierarchy

```
roots
  id, root_buckwalter (UNIQUE), root_arabic, letters_arabic,
  letter_count, meaning_en, meaning_ar
    ↓
root_meanings                          ← per-source dictionary meanings
  id, root_id → roots, source, language, meaning, source_ref
  UNIQUE(root_id, source, language)
    ↓
root_forms
  id, root_id → roots, lemma_buckwalter, lemma_arabic,
  pos, pos_english, pos_arabic, pos_class, occurrence_count
    ↓
word_occurrences  ← VIEW (STEM segments joined to root_forms, roots, verses, words)
```

`roots.meaning_en` / `meaning_ar` are convenience columns synced from the highest-priority source
in `root_meanings`.

### Text & location

```
chapters   id, name_simple, name_arabic, name_complex, revelation_place,
           revelation_order, bismillah_pre, verses_count, pages_first, pages_last
juzs       id, juz_number, verse_mapping (JSON), first_verse_id, last_verse_id, verses_count
verses     id, chapter_id → chapters, verse_number, verse_key (UNIQUE, e.g. "2:255"),
           verse_index, text_uthmani, text_uthmani_simple, text_imlaei, text_imlaei_simple,
           text_indopak, text_uthmani_tajweed, juz_number, hizb_number, rub_el_hizb_number,
           page_number, ruku_number, manzil_number, …
words      id, verse_id → verses, verse_key, position, translation_text, transliteration_text,
           root_form_id → root_forms, root_buckwalter, root_arabic,
           lemma_buckwalter, lemma_arabic, pos, pos_arabic, pos_english, pos_class, …
word_segments
           id, verse_key, word_position, segment_number,
           segment_type (PREFIX | STEM | SUFFIX), form_buckwalter, form_arabic,
           tag, pos, pos_arabic, pos_english, pos_class,
           lemma_buckwalter, lemma_arabic, root_buckwalter, root_arabic,
           root_form_id → root_forms (STEM only), verb/noun morphology features, …
```

A word as the reader gets it (`/verses/:key/words`, `?words=true`) carries `arabic`, the whole
word (its segments joined: بِسْمِ), and `form`, its stem as the morphology reads it (the STEM
segment, the same text as `word_occurrences.form_arabic`: سْمِ). The two differ for 42,448 of the
77,915 words that have a stem. Where a word has two stems (486 words, particles such as إِنَّمَا),
`form` is the one its own lemma names. Anything keyed by a form (a per-form meaning, a row of
the evidence drawer) is found with `form`, never with `arabic`.

### Translations & search

```
translation_resources   id, name, language_name, author_name, resource_type (translation | tafsir)
verse_translations      id, verse_id → verses, verse_key, resource_id → translation_resources,
                        language_name, text
verses_fts / translations_fts   FTS5 indexes (unicode61)
```

`corpus_meta` holds the edition (`corpus_version`, `schema_version`), so it travels with the file.

### Variant readings (qirāʾāt)

```
reading_transmitters      id (1–14, at-Taysīr's order), reader, transmitter, has_text,
                          kfgqpc_text (the King Fahd Complex text of the transmission: warsh, qaloon,
                          bazzi, qumbul, doori, soosi, shouba, or hafs for ours; null without one)
reading_variants          id, verse_key, word_position (null for a stretch), word_positions ("21+22"),
                          variant_arabic, variant_translit, arabic_source, source, kind,
                          effect, effect_lemma, effect_root, effect_found_at, effect_by,
                          checked, decision, decision_note
reading_variant_readers   variant_id → reading_variants, transmitter_id → reading_transmitters,
                          taysir, kfgqpc_arabic, compared, listed, qf
reading_verses            transmitter_id → reading_transmitters, verse_key, basis, text, their_verses,
                          their_breaks, differs, alternatives, note, converted, unconverted, unpaired
                          (PK transmitter_id, verse_key)
```

Every word the seven readers (fourteen transmitters) read otherwise than our Ḥafṣ text: one row per
word and reading, and the transmitters who read it. Two sources, compared with each other: the
readings of **at-Taysīr** (ad-Dānī), from Corpus Coranicum via Nizamani's dataset
(github.com/arnizamani/corpus_coranicum_variants_dataset, data **CC BY-SA 4.0**: reuse must credit
it and share alike), and the **King Fahd Complex** texts of seven transmissions (`has_text`), which
also give the Arabic as printed. `source` says which of them shows a reading (`taysir`, `kfgqpc`,
`both`); `checked` counts the
sources that give one transmitter the reading (below). `arabic_source` is `kfgqpc:<text>` (as printed), `converted` (made from our Ḥafṣ word and
the transliteration, in our notation), `omitted` (the word is not read), or null: no Arabic, only
the transliteration. A conversion is kept only when it passes a plausibility check
(`checkConversion` in `qiraat-lib.mjs`): its letters line up with the transliteration again, it
has no two vowels on a letter, no doubling with a sukun, no dagger alif under another vowel, no
mark without a letter or word opening on a sukun, and around an alif or a hamza no pair of
neighbouring letters (with their marks) that neither our text nor the Complex's seven texts have.
Where a long vowel stands before a hamza it is first respelt as our text spells it (ىٓ, وٓ, آ) and
kept if that passes. 206 of 3,411 conversions fail and are shown as transliteration only; the
class that put `أَالْ` for ʾāl at 37:130 (a word-opening hamza with a long ā) now writes `ءَالْ`, as
our text does. Per transmitter (`reading_variant_readers`): `taysir` (at-Taysīr gives him the
reading), `kfgqpc_arabic` (his word there as the Complex prints it), `compared` (`agrees`;
`otherwise`: his print reads another word; `not-compared`: the two cannot be matched, because both
differ from Ḥafṣ only in a hamza, where the transliteration and the Complex encode a softened hamza
differently, or the reading does not show in writing, or his word is in an unpaired stretch), and
`listed` (JSON, every reading at-Taysīr lists for him there when it lists more than one, each with
`hafs` when it is the reference). `kind`: `letters`, `vowels`, `alif`, `hamza-added`,
`hamza-dropped`, and the pronunciation-only `silah`, `imala`, `connected`, `ishmam`.

**Quran.com's data is a third witness, for the seven.** Its qirāʾāt dataset (Quran Foundation API;
the raw responses the kit archived in `quran-db-kit/data/qiraat/`, which the build reads directly)
lists 1,634 places where the ten readers differ, each reading attributed to readers and
transmitters; at 1,461 of them one of the seven's transmitters differs from Ḥafṣ. It makes no row,
and none of its translations, explanations, commentary or categories is used. Its Arabic is typed
by hand (a phrase with a word of context or an ellipsis, plain spelling, marks left off, some word
positions wrong), so the two notations are never compared letter for letter. At a word of ours each
of its readings is scored by its nearest token to that word; the word is one it lists when its
Ḥafṣ reading has our Ḥafṣ word and another of its readings is further from it; and a reading of
ours is one of its readings when it is nearer that reading than its Ḥafṣ reading. A place with no
position, or a wrong one, is found by its wording where that names one word of the āyah (83 are;
40 are not found). `reading_variant_readers.qf` then says, per transmitter: `agrees` (it gives him
this reading: 7,408), `as-hafs` (it gives him its Ḥafṣ reading: 83), `otherwise` (another of its
readings: 17), `not-compared` (it lists the word and our reading cannot be told from its own: 167),
or null (it does not list the reading; Ḥafṣ and the pronunciation-only kinds are never set).
`checked` is the most sources that give one transmitter the reading, of at-Taysīr, his own printed
text and quran.com's data: `one-source` 19,862, `two-sources` 1,726, `three-sources` 1,125. The
662 times it gives one of these transmitters a reading we do not list for him are for the reviewer
(`reading_qf_only` in `sources/qiraat-test.db`, 177 rows, each with its reason) and are not in the
corpus. `--no-quran-com` builds without it. **No licence is recorded for this data**, which is why
only the verdict is kept; the three readers beyond the seven are not loaded.

`effect` is found, not judged: the reading's word is looked up among our own words and stems
(`effect_found_at` names where), and a match is `same-lemma`, `other-lemma` (same root) or
`other-root`; a pronunciation-only reading is `same-lemma`; a narrow rule settles dropped hamzas
of a transmission's general softening (`effect_by` = `rule`); the rest is `undecided`.

`reading_verses` is every āyah as each of the thirteen other transmitters reads it (13 × 6,236 =
81,068 rows; Ḥafṣ is our own text and has none). `basis` = `printed` for the seven with a King
Fahd Complex text: that text's words for our āyah, exactly as printed (pause marks kept, the āyah
numbers and the rubʿ sign left out), paired to our āyāt word by word; `their_verses` is the
transmission's own āyah number(s) for them (`2:9`, `1:6-1:7`) and `their_breaks` where one of its
āyāt ends inside ours (`4=1:6`: after word 4); a stretch the pairing could not match goes to the
āyah of its first word and is all counted as differing; an āyah of ours with no printed word (1:1
in the texts that do not count the basmala) has `text` null and a `note`. `basis` =
`reconstructed` for the six without a text (Hišām, Ibn Ḏakwān, Ḫallād, Ḫalaf, al-Kisāʾī's ad-Dūrī,
al-Laiṯ): their complete at-Taysīr reading word by word, our Ḥafṣ word where it equals the
reference reading and the converted transliteration where it differs. Nothing is added from
outside the dataset: no rule of a reader's usage is applied, so madd, hamza tashīl and the other
phonetic variations the transliteration does not carry are not there (the dataset's README says
so). Where the dataset lists more than one reading for him the first is given and the word is in
`alternatives` (JSON, with every reading listed). `converted` numbers the reconstructed words
whose Arabic is converted (not confirmed by a printed text; a word printed by another transmission
of the same reading is not counted), `unconverted` those left in transliteration (no plausible
Arabic; `text` holds the transliteration there, its spaces as U+00A0), `unpaired` the printed words
in a stretch the pairing could not match. `differs` numbers (from 1, as `text` splits on spaces) the words that differ
from Ḥafṣ. Rebuilt the same way, the seven printed transmissions match their print word for word
in 88.8–99.9% of words, where our Ḥafṣ text unchanged matches 87.4–99.2%
(`corpus_meta.readings_reconstruction_check` says so in a sentence the app and the MCP show).

**What is not confirmed is marked.** The service (`corpus-core/src/readings.ts`, `READING_MARKS`)
gives every reading and every whole-āyah reading `marks` in one fixed vocabulary, which the app and
the MCP show as they are: *Arabic converted, not confirmed by a printed text*; *No Arabic: the
transliteration could not be converted reliably*; *At-Taysīr only* / *The Complex's text only*;
*The Complex's text reads otherwise* (with his printed word); *Not compared with the Complex's
text*; *Quran.com's data gives him another reading here* (as Ḥafṣ, or another reading); *Matched by spelling elsewhere in the Book, not checked in context* (a lookup); *By a rule*;
*Not found in the Book*; *Reviewed* (the recorded decision); *More than one reading listed for him*
(with the others); *Not matched word for word with our text*; *This printed text has no words of
this āyah*; and the four āyāt whose text and grammar number the words differently.
`/readings/summary` counts each (`unconfirmed`).

The seven fonts of the Complex's printed texts are copied into `app/public/fonts/kfgqpc/` (woff2,
from `sources/kfgqpc/<text>/font/`); **their terms of use are not confirmed** (the KFGQPC files
state none).

The tables are **draft** (`corpus_meta.readings_status`) until the review is done. They are rebuilt
from `sources/` (not in git) and `quran-db-kit/data/qiraat/` by `node --no-warnings corpus-core/scripts/qiraat-build.mjs --into-corpus`,
which writes them only when all its checks pass, in one transaction, and touches no other table;
the working detail and the review list stay in `sources/qiraat-test.db`, and the reviewer's
decisions in `sources/qiraat-decisions.db`. `corpus_meta` also records `readings_built` and
`readings_sources`, `readings_reconstruction_check` and `readings_qf_check`. Then reload Postgres (`npm run corpus:migrate`), which carries the
`readings_*` keys into `corpus.corpus_meta` so the routes report the status. Served at
`/corpus/readings…` (below), behind the `readings` plan feature; the app's **Readings** screen
and the MCP's `get_readings`, `list_readings`, `readings_summary`, `read_ayah_as` read them.

### Handy queries

```sql
-- every occurrence of a root (e.g. هدي)
SELECT * FROM word_occurrences WHERE root_arabic = 'هدي';

-- a root with all its dictionary meanings
SELECT r.root_arabic, rm.source, rm.language, rm.meaning
FROM roots r JOIN root_meanings rm ON rm.root_id = r.id
WHERE r.root_arabic = 'هدي'
ORDER BY rm.language, rm.source;
```

### Provenance

`quran.db` was assembled by a Python pipeline, kept with its raw data in `quran-db-kit/`. Its sources:

1. **Quran Foundation Content API v4** — Arabic text in multiple scripts, word-by-word tokens,
   translations, transliterations, and location metadata.
2. **Quranic Arabic Corpus v0.4 (Kais Dukes)** — per-segment morphology (POS, root, lemma, case,
   voice, mood, …) in Buckwalter, converted to Arabic Unicode.
3. **Lane's Lexicon CSVs** — English root meanings (~95% of Quranic roots).
4. **arabic_lexicons DB** — 9 classical/modern dictionaries (Hans Wehr, Lane's, Lisan al-Arab,
   Maqayees, Mufradat, and others), reaching ~99% coverage of English + Arabic meanings.

To rebuild or extend the corpus (more translation editions, a refreshed download), use the kit in
`quran-db-kit/` (see its `README.md`): `python rebuild.py` recreates `quran.db` offline from the
archived raw data, and `python rebuild.py --refresh` downloads it again. Then put the new `quran.db`
in the project root, rebuild the `reading_*` tables
(`node --no-warnings corpus-core/scripts/qiraat-build.mjs --into-corpus`), re-apply any patches, and
reload Postgres (`npm run corpus:migrate`). The kit's own `qiraat_*` tables (quran.com's data as
tables) are not loaded into Postgres; build with `--no-qiraat` to leave them out. The kit's large raw
data is not in git: back up `quran-db-kit/data/lexicons/` in particular.

---

## The corpus in Postgres

### Loading it

```bash
npm run corpus:migrate              # load quran.db → Postgres schema "corpus", then verify
npm run corpus:migrate -- --verify  # re-verify an existing copy (e.g. after replacing quran.db)
```

Source is `QF_QURAN_DB` (default `./quran.db`), opened read-only. Target is the server's
`DATABASE_URL`, schema **`corpus`** — the research and community tables are never touched.
Code: `server/src/corpus/` (`schema.ts`, `load.ts`, `verify.ts`); tests
`server/test/corpus-migrate.test.ts`.

**Guarantees.** Refuses a non-UTF8 database before touching anything (Arabic would be corrupted).
The whole rebuild is **one transaction** — a failed load rolls back and the previous copy survives.
Re-running rebuilds to the same state. `corpus.corpus_meta` records the edition in the patch
channel's own keys (`corpus_version`, `schema_version`) plus the source file's sha256.

**Verification is total, not sampled.** Every table is reduced on both sides to a row count and an
order-independent fingerprint of every column of every row, so one changed diacritic fails it. Also
checked: column lists, the `word_occurrences` view (count + content), 11/11 foreign keys, 31/31
indexes, and that the copy is of *this* file. First real run: **294,804 rows, 143.5 MB, 18 s,
exact**.

**Translation choices that matter:**

- **`COLLATE "C"` on every text column.** Byte order — the exact equivalent of SQLite's `BINARY`.
  The database's own collation would sort and compare Arabic differently; identical ordering on
  both engines depends on this.
- **ids are copied verbatim**; AUTOINCREMENT tables become identity columns whose sequences are
  advanced past the copied ids, so a later insert can't collide.
- **FTS5 → Postgres full-text.** The two FTS5 tables were external-content indexes (no data of
  their own), so they become GIN indexes on `verses` / `verse_translations`.

### One corpus codebase, two drivers

Rather than a Postgres twin of the query layer (which would drift), **every corpus service is
written once**, async, against a small interface — `CorpusDb {query, one, scalar}` in
`corpus-core/src/corpus-db.ts` — with two drivers:

| Driver | Where | Used by |
|---|---|---|
| `sqliteCorpus(db)` | `corpus-core/src/corpus-db.ts` | tests, the parity check, the MCP with `MQ_CORPUS=local` |
| `pgCorpus(runner)` | `server/src/corpus/pg-corpus.ts` (`?` → `$n`) | the research server's `/corpus` |

`createCorpusServices(db)` (`corpus-core/src/corpus-services.ts`) builds all of them — content,
roots, linkages, wazn, expressions, echoes, links, constructions, spellings, free-text, similarity,
word forms. The route
builders in `corpus-core/src/routes/` take the services plus optional *entitlements* (translation
and lexicon filters); the research server mounts them at `/corpus` (`server/src/corpus/serve.ts`)
with the plan filters plugged in, and the tests mount the same builders over `quran.db`. Expensive
indexes are built once per process (`once()`); the server warms them at startup (`warmCorpus`).

**Portable SQL.** What makes one codebase give identical answers on both engines:

- `GROUP BY` every non-aggregated column (Postgres rejects bare columns; SQLite silently picks one).
- A **total** `ORDER BY` wherever order is visible — SQLite's storage order had been hiding ties.
  Example: 20:94 يَبْنَؤُمَّ carries two roots (ب ن ي, أ م م) at one word position; ordering by
  `root_form_id` as the last key fixed Postgres without changing SQLite's answer.
- `DISTINCT` → `GROUP BY … ORDER BY MIN(id)` (DISTINCT has no defined order).
- Nullable sort keys: `NULLS FIRST` ascending, `NULLS LAST` descending (SQLite's behaviour).
- Postgres `int8` counts are normalised to numbers in the driver.
- Text is `COLLATE "C"`, so Arabic compares byte for byte.

**Proven identical.** `npm run corpus:parity` serves the SAME routes over each driver and compares
the JSON of every answer over HTTP, key order included. Full sweep (2026-09-26): **77,439 requests,
all identical** — every chapter in every script, every verse (words, translations, echoes, similar
verses, neighbours, wazn, spellings), navigation filters, every root (list, detail, forms,
occurrences, linkages), root pairs, word occurrences, phrase / expression / free-text search; and
since Nov 2026 the variant readings (every āyah's, the list under each filter, the counts).
`-- --quick` samples ~4,400. `server/test/corpus-parity.test.ts` runs ~50 URLs on a fixture in CI,
and `corpus-core/test/mcp-remote-corpus.test.ts` proves the MCP's tools answer identically over
HTTP.

### Study tools that find and count

`corpus-core/src/routes/tools.ts`, over `occurrences.ts`, `spellings.ts`, `voices.ts`,
`wording.ts`, `spread.ts`, `supplications.ts` and `frame.ts`; tests in
`corpus-core/test/study-tools.test.ts`. None interprets.

| Route | Answers |
|---|---|
| `POST /occurrences` `{kind, key, query?, limit?, offset?}` | every place a thing occurs, Book order, several per āyah where it recurs; `total` / `ayahs` are full counts, `places` capped at 6000 (`truncated`). Kinds: `phrase`, `pair`, `form`, `lemma`, `root` take a `LinkMarker.key` first, then typed Arabic (a form or lemma with or without marks, a root spaced, unspaced or in Buckwalter); `spelling` one rasm shape (the whole word or its stem written so, whatever the word), or `<group key>|<spelling>` (`3:35:3|ٱمْرَأَتُ`): one spelling of one word exactly as `GET /spellings` counts it, no place when the list has no such spelling; `construction` a grammar `query`. A pair key, or a Rare-links phrase key (n 2–5), answers from that marker's own āyāt (`LinkIndex.runPlaces`), so its count is the list's by construction; a Links-panel phrase whose key is also a Rare link's is counted the Rare link's way (first word with or without a leading و / ف) |
| `GET /spellings?kind=&q=&sort=` · `GET /spellings/:key` | every word written more than one way (the ✍ grouping), most places first, or by the Arabic alphabet with `sort=alpha`. A word is one group: inflections that agree once case and definiteness are set aside (for a verb also person, gender, number and mood) and write the stem with the same letters somewhere are joined, so كِتَٰب is listed once with and without ٱل and قَالَ counts قَالُوا۟; tense, voice, verb form and a noun's number keep words apart. Each spelling is shown in the vocalisation most of its words carry; each spelling's count, āyāt and places (12 in the list, all in a group). `kinds` names where two spellings part by the letters only (ت/ة at the end, alif or small alif, ى/ي/small ي, ا or ى, و or ا, hamza seat, one ت or two, a letter doubled; آ against ا is a mark, named only alone) or `ending`: the shapes differ only in final long vowels that are the case ending of each shape's commonest case (و/وا nominative, ى/ي genitive or accusative, ا in a nominative dual or an accusative with tanwīn). Without `kind`, groups whose only kind is `ending` are left out and counted in `hidden`; their words are not ✍ variants (`/verses/:key/spelling`, `/chapters/:id/variants`). A feminine noun is one group whether or not it is indefinite, so ٱمْرَأَتُ (12:30) meets ٱمْرَأَةً (27:23). A ة that a pronoun turned into ت (ٱمْرَأَتُهُ, رَحْمَتِهِ) is the script's rule, not a spelling. Where the bare word is written both ة and ت, its pronoun-carrying words are counted with neither and returned as the group's `withPronoun` (ٱمْرَأَت: ت 7, ة 4, with a pronoun 13), and they carry no ✍ mark; where the bare word is only ever ة, such a word is read with ة and counted in that spelling's `attached`, so a difference elsewhere still shows (صَلَوٰة, صَلَاتِهِمْ). `ending` is strict about two cases: the ا of tanwīn only where every indefinite accusative has it and nothing else does, and ا beside ى only in a dual or where the ى keeps to its case (so the ا of هُدَاىَ is a spelling). Not grouped at all: a stem's ا / آ after the question ءَ (آللَّهُ, read as ٱللَّه), and verbs ending in weak letters with a different short vowel before them (يَبْلُوَ / يَبْلَىٰ, يَسْقِى / يُسْقَىٰ). A group's key is its first word, `chapter:verse:word` |
| `GET /chapters/:id/speech-openers?roots=` | every verb of ق و ل (`sure: true`) and of ن د و (`sure` only where the corpus tags a vocative (VOC) or an explaining أَنْ (INT) after it before another verb). `roots` = up to 10 more roots, Arabic letters, comma-separated (422 beyond): their verbs come `added: true`, `sure` as for ن د و; unknown roots find nothing. Where speech ends is not guessed |
| `GET /verses/:key/pronouns?verbs=1` | separate pronouns (PRON stems), attached ones (PRON suffixes, and a PRON stem after a preposition prefix), and with `verbs=1` each verb's person / number / gender (`type: "verb"`, `pronoun` empty). `part` numbers a word's pronouns from 1 in segment order, the verb's subject counted even when not returned, so it never shifts (mentions are stored by it) |
| `POST /spread` `{roots}` | 1–60 roots (Arabic or Buckwalter; 422 otherwise): places (words) and āyāt per sūrah (all 114, with `verses`) and per page (`verses.page_number`, all 604), totals, `emptyChapters`, `emptyPages`, `unknown`. An āyah with two of the roots counts once |
| `GET /supplications?opening=` | every رَبَّنَا (رَبّ + نَا, accusative, not after an ACC-tagged particle such as إِنَّ), رَبِّ (the ى of "my" not written) and ٱللَّهُمَّ (its own lemma), Book order; `openings` always counts all three. The morphology cannot tell an object from an address (25:21 is listed) |
| `GET /chapters/:id/frame?n=` | the roots both in the first and the last `n` āyāt (1–10, default 3, lowered to half the sūrah); per root its places at each end, `level` (`form` = same rasm, `lemma`, `root`), `inBook` (words with the root); rarest first |
| `POST /wording-check` `{text}` | up to 200 words (422 beyond): `written` (exact, vowels and all), `letters` (same letters, other vowels; also the long ā the Book writes with و, ٱلصَّلَوٰة for الصلاة), `stem` (after setting aside و ف, then ب ل ك س, then ال), `none` |
| `GET /diff?a=&b=` | two āyāt aligned (longest common run of their folded words; the stretches between by least cost on lemma, root, part of speech); rows `same`, `marks`, `spelling`, `changed`, `only-a`, `only-b` |

### Variant readings

`corpus-core/src/routes/readings.ts` over `readings.ts` (one index built once from the three tables
and our word segments); tests in `corpus-core/test/readings.test.ts`. They list and count; none
says what a reading means. Every answer carries `status` (`draft` until the review is done).

| Route | Answers |
|---|---|
| `GET /verses/:key/readings?pos=` | the āyah's readings by word (`pos`: one word): our Ḥafṣ word, its lemma and root, and each reading (Arabic, transliteration, kind, effect with lemma, root and `effectFoundAt` / `foundPlace`, `effectBy`, `checked`, `source`) with its readers grouped by reader in transmitter order (`both` when both transmitters read it; each transmitter with `printed`, `compared` and `quranCom`). Pronunciation-only kinds included. `wordCount` is the grammar's word count, so the app lights a word by number only where the displayed text has as many (2:181, 8:6, 13:37, 37:130 have one more in the text). 404 for no such āyah |
| `GET /readings?kind=&effect=&transmitter=&root=&chapter=&q=&pronunciation=1&limit=&offset=` | every reading in Book order, paged (limit ≤ 500). `kind`, `effect`, `transmitter` take one or several (comma or repeated); `root` is the Ḥafṣ word's root in Arabic (spaced or not) or Buckwalter; `q` one āyah key. The pronunciation-only kinds (`silah`, `imala`, `connected`, `ishmam`) are left out and counted in `hidden` unless `pronunciation=1` or the kind is named. `counts` gives each kind, effect and transmitter within the other filters. 422 on a bad filter |
| `GET /verses/:key/readings/as/:transmitter` | the whole āyah as one transmitter (id 1–14) reads it: `basis` (`printed`, `reconstructed`, or `hafs` for our own text, built from the word segments), `text` and `words`, `theirVerses`, `theirBreaks` [{after, verseKey}], `differs`, `converted`, `unconverted`, `unpaired`, `alternatives` [{word, listed}], `note`, `marks`, the transmitter (with `kfgqpcText`, which names the font the app sets a printed text in), and for a reconstruction `reconstruction` {note: what a reconstruction is, in two lines; more: the dataset's own note in full; check: the figure above}. 404 for no such āyah or transmitter, 422 for an id that is not a number |
| `GET /readings/summary` | counts by kind, by effect and by what decided it (`effectBy`), by transmitter (the 14, with `hasText`) and by sūrah (all 114): `count` without the pronunciation-only kinds, `all` with them; plus `status`, `built`, `sources` (the two sources and the CC BY-SA 4.0 credit) `reconstructionCheck` and `quranComCheck`; each transmitter carries `kfgqpcText` |

Construction search also takes `derivation` (`ACT_PCPL`, `PASS_PCPL`, `VN`: the corpus's own
marks), `verbForm` (I–XII; the corpus writes no form for I, so a verb or derived noun with none
is I), `suffix` (the attached pronoun's person-gender-number code, or `any`) and `noun`
(`number`, `gender`; a noun with a gender and no number is singular, as the corpus leaves the
singular unmarked). Text copied from the displayed āyah writes two things differently from the
morphology (a hamza on a tatweel, the small high ي U+06E7); `asSegments` in `spellings.ts`
reconciles them before any lookup.

---

## The patch channel

How corrections to `quran.db` are shipped: one-way (maintainer → everyone), no review. A correction
is a *release*, not a database row — a **signed, versioned patch file** that is verified and
applied in order. The patch tool is `quran.db`'s one sanctioned writer.

**Not yet for Postgres.** The patch tool writes SQLite only. After patching `quran.db`, re-run
`npm run corpus:migrate` to carry the correction into the server's copy. (The `corpus_meta` keys
are already mirrored in Postgres, so the ordering and idempotency rules carry over when a
Postgres target is built.)

### The pieces

- **`corpus-core/src/corpus/patch.ts`** — the whole contract: canonicalization, `sha256`, Ed25519
  sign/verify, and `applyPatch` (verify → order/idempotency gate → apply in one transaction).
- **`corpus-core/src/corpus/keys.ts`** — loads the trusted public key (`QF_CORPUS_PUBKEY`, or
  `corpus/trusted-key.pub.pem`).
- **`corpus-core/src/corpus/cli.ts`** — `keygen` / `sign` / `apply` / `version`.
- **`GET /corpus/corpus/version`** (on the research server) — reports the loaded edition
  (`{ version, schemaVersion }`), read-only.

### Patch shape

```jsonc
{
  "id": "corpus-2026.08-003",
  "schemaVersion": 1,        // corpus schema this patch targets
  "patchVersion": 3,         // monotonic; applied in ascending order
  "parent": 2,               // the corpus_version required before applying (null = base)
  "note": "fix tatweel in 55:1; lexicon typo for ر-ح-م",
  "ops": [
    { "op": "upsert", "table": "verses", "key": { "verse_key": "55:1" }, "set": { "text_uthmani": "…" } },
    { "op": "delete", "table": "root_meanings", "key": { "root_id": 42, "resource": "scratch" } }
  ]
}
```

Ops address rows by **natural key** (verse_key, root, segment position — never an internal
rowid), so a patch stays valid across a full corpus rebuild. `upsert` = UPDATE the row matching
`key`, or INSERT `key`+`set` if absent; `delete` removes the row matching `key`. Table/column
names are validated as identifiers; all values are bound parameters.

### Guarantees

- **Signed** — Ed25519 over the canonical patch bytes; a tampered patch (content ≠ `sha256`) or
  one signed by an untrusted key is refused.
- **Ordered** — a patch whose `parent` isn't the current `corpus_version` is refused, so
  intermediate editions can't be skipped.
- **Idempotent** — re-applying an already-applied patch (`patchVersion ≤ current`) is a safe no-op.
- **Atomic** — all ops of a patch land in one transaction; a failing op rolls the whole patch back
  and the version is not advanced.

### Using it

```bash
# one-time: generate the maintainer keypair. Commit corpus/trusted-key.pub.pem;
# keep corpus/maintainer-key.priv.pem secret (it is gitignored).
npm run corpus -w @alsiraat/corpus-core -- keygen

# author a patch.json (see shape above), then sign it:
npm run corpus -w @alsiraat/corpus-core -- sign patch.json corpus/maintainer-key.priv.pem > signed.json

# apply to a corpus (defaults to ./quran.db; honours QF_QURAN_DB):
QF_QURAN_DB=/path/to/quran.db npm run corpus -w @alsiraat/corpus-core -- apply signed.json

# check the loaded edition:
npm run corpus -w @alsiraat/corpus-core -- version
```
