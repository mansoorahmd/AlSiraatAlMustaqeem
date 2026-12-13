// The walkthrough — how to use MQ Research Gate, chapter by chapter, in the app itself.
//
// Written for the person reading it: each chapter says what something is for, how to reach it,
// and (where it can) takes you there with "Show me". It reads the LIVE account and plan
// features, so the locks it shows, and the "What your plan includes" table, are always what this
// account actually has — never a copy that can drift from the Admin settings.
//
// A chapter's "Watch" row lists its clips (lib/clips.ts): short silent animations of the real
// screen in use. They play in place, over the guide.
//
// Open from the ? in the top bar, the Home card, or ⌘K → "Guide". The last chapter you read is
// remembered on this device only (a convenience; the guide works without it).

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useAppDispatch, type Tab } from "../state/store";
import { useMe } from "../hooks/useMe";
import { remote, type RoleLevel } from "../api/remote";
import { useFeatureCatalog, type PlanFeature } from "../lib/features";
import { PlanLock } from "../components/PlanLock";
import { OPEN_ACCOUNT_EVENT } from "../components/CorpusAccessBanner";
import { clipById, clipClock, clipsOfChapter, openClips } from "../lib/clips";

const SEEN_KEY = "guide.chapter";
const remembered = (): string | null => { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } };
const remember = (id: string) => { try { localStorage.setItem(SEEN_KEY, id); } catch { /* private window */ } };

interface Chapter {
  id: string;
  title: string;
  /** one line under the title in the chapter list */
  blurb: string;
  /** features this chapter is about — a lock shows when the account lacks any of them */
  features?: PlanFeature[];
  maintainerOnly?: boolean;
  body: () => ReactNode;
  showMe?: { label: string; run: () => void };
}

/** A key or mark as the app draws it. */
const K = ({ children }: { children: ReactNode }) => <kbd className="guide-key">{children}</kbd>;

export function Guide() {
  const dispatch = useAppDispatch();
  const { me } = useMe();
  const catalog = useFeatureCatalog();
  const [roles, setRoles] = useState<RoleLevel[]>([]);
  useEffect(() => { remote.roles().then(setRoles).catch(() => {}); }, []);

  const isMaintainer = me?.role === "maintainer";
  const go = (tab: Tab) => () => dispatch({ type: "setTab", tab });
  const openPalette = () => window.dispatchEvent(new CustomEvent("open-palette"));
  const openAccount = () => window.dispatchEvent(new CustomEvent(OPEN_ACCOUNT_EVENT));
  const locked = (f: PlanFeature) => me?.features?.[f] === false;
  const planLabel = (p: string | null | undefined) =>
    p === null ? "Anyone" : p === "free" ? "Free" : p ? p.charAt(0).toUpperCase() + p.slice(1) : "…";

  const chapters: Chapter[] = useMemo(() => [
    {
      id: "welcome", title: "Welcome", blurb: "What the app is, and the two keys",
      body: () => (
        <>
          <p>MQ Research Gate is a place to study the Qur'an from its own words: read it, follow a root or a
            word through every place it occurs, weigh what the dictionaries say, and build your own reading,
            case by case.</p>
          <p>Two things decide what you can do, and they don't depend on each other:</p>
          <ul>
            <li><strong>Your role</strong> — what you may <em>do</em>: publish, review, run the system.
              Everyone starts as a <em>Student</em>.</li>
            <li><strong>Your plan</strong> — which <em>features</em> you may use. Everyone starts on
              <em> Free</em>, which covers reading and studying the Book.</li>
          </ul>
          <p>Your own research — notes, indications, cases — is private to your account. Nothing is shared
            unless you publish it.</p>
          {me && (
            <p className="guide-you">You're signed in as <strong>{me.displayName || me.email}</strong> —
              role <strong>{me.roleLabel || me.role}</strong>, plan <strong>{me.planLabel || me.plan}</strong>.
              Anything marked <PlanLock feature="notes" /> in this guide isn't in your plan yet.</p>
          )}
        </>
      ),
    },
    {
      id: "account", title: "Your account", blurb: "Signing in, your name, upgrades",
      body: () => (
        <>
          <p>You sign in through the <strong>MQ SSO</strong>, the sign-in the MQ apps share. The first
            time, choose <em>Register</em> on its page: give your name and email, verify the email from the
            message it sends (check your spam folder), and set up an authenticator app. After that, signing
            in asks for the app's code.</p>
          <p>Your account here is made the first time you sign in, as <strong>Student</strong> on the
            <strong> Free</strong> plan. A maintainer can give you a higher role, or move you to Pro (there's
            no online payment yet).</p>
          <p>The account panel opens from your initials at the top right. It shows your name (the pencil
            changes it), your role and your email; <em>Manage your sign-in</em> opens the MQ SSO's page for
            your password and authenticator. <em>Sign out</em> is at its end.</p>
        </>
      ),
      showMe: { label: "Open the account panel", run: openAccount },
    },
    {
      id: "read", title: "Reading", blurb: "Surahs, āyāt, scripts and translations",
      features: ["text", "translations"],
      body: () => (
        <>
          <p><strong>Read</strong> opens the list of surahs; <strong>Continue reading</strong> on Home takes you
            back to where you stopped. To jump anywhere, press <K>⌘K</K> / <K>Ctrl K</K> and type an āyah such as
            <em> 2:255</em>.</p>
          <p>Beside every āyah number is a <K>⇄ Links</K> button: it opens what the āyah shares with the
            rest of the Book, your saved links on it (their number shows on the button) and who speaks in it
            (see <em>Search and study tools</em>). The small marks after it appear only when
            they mean something:</p>
          <ul className="guide-marks">
            <li><K>✎</K> notes and questions on this āyah</li>
            <li><K>≡</K> a phrase in it is repeated elsewhere in the Book (echoes)</li>
            <li><K>✍</K> a word in it is written an unusual way here; tap it to see the other spellings above every word that has them</li>
            <li><K>↻</K> a root repeats within the āyah</li>
            <li><K>⇋</K> add the āyah to your comparison</li>
            <li><K>⚖</K> the āyah is evidence in one of your cases</li>
          </ul>
          <p>The script, text size and translations are in <strong>Settings</strong> (<K>⚙</K>, top right). The
            round <K>☰</K> button at the bottom left of the reader jumps to a surah or āyah, and can also set
            the āyah lens.</p>
        </>
      ),
      showMe: { label: "Go to Read", run: go("read") },
    },
    {
      id: "word", title: "A word, its root and meaning", blurb: "Tap any word",
      features: ["roots", "meanings", "wazn", "spelling"],
      body: () => (
        <>
          <p>Tap any word while reading. Its menu shows:</p>
          <ul>
            <li><strong>The root</strong> and how often it occurs in the Book — tap it for the root's own page
              (also under <em>Study → Roots</em>): every form, every occurrence and the roots it keeps company with.</li>
            <li><strong>Root core</strong> — the root's meaning in brief, and <K>📖 Lexicons</K> — what the
              classical dictionaries say.</li>
            <li><strong>صرف</strong> — the word's pattern (wazn), and <K>✍ written N ways</K> when the same word
              is spelled differently elsewhere.</li>
          </ul>
          <p>From the same menu you can follow the root or the word, pin it to an expression search, or — with
            Pro — add a note, an indication, or open a case.</p>
        </>
      ),
      showMe: { label: "Go to Read", run: go("read") },
    },
    {
      id: "trails", title: "Following a thread", blurb: "Walk a root or a word through the Book",
      features: ["follow-root", "follow-word"],
      body: () => (
        <>
          <p>In a word's menu choose <K>➶ Follow root</K> to walk every form of its root, occurrence by
            occurrence — or <K>➶ Follow this word</K> for only this exact spelling (the only thread for
            particles and names).</p>
          <p>The <strong>trail bar</strong> at the bottom shows where you are (for example <em>65 / 68</em>):</p>
          <ul>
            <li><K>‹</K> <K>›</K> step to the previous or next occurrence — the word is highlighted in place;</li>
            <li>the strip below maps the whole thread; each dot is an occurrence you've visited — click one to
              go back to it;</li>
            <li><K>promote to case</K> turns the thread into a case (Pro); <K>end trail</K> closes it — the
              trail is kept.</li>
          </ul>
          <p>Your trails are listed under <strong>Recent trails</strong> on Home; clicking one picks up at the
            last occurrence you reached.</p>
        </>
      ),
      showMe: { label: "See your recent trails", run: go("home") },
    },
    {
      id: "tools", title: "Search and study tools", blurb: "Search, links, echoes, the lens, compare",
      features: ["search", "echoes", "similar", "linkages", "lens", "links", "speakers", "compare", "readings"],
      body: () => (
        <>
          <ul>
            <li><strong>Search</strong> — the <em>Search</em> tab finds a phrase word for word, or āyāt related
              by their roots. <K>⌘K</K> jumps straight to an āyah, a sūrah, a root, a case or a screen.
              <K>⊕ Expression</K> in a word's menu finds āyāt where words occur together.</li>
            <li><strong>Search by grammar</strong> — in <em>Search → By grammar</em>, find āyāt that are built
              the same way even when they share no word: āyāt that open with وَإِذْ, the question أَرَءَيْتَ, a
              verb promised with سَ or سَوْفَ, or ٱلَّذِى followed by a verb. Pick a ready-made search, or
              describe up to four words in a row by written form, root, part of speech or prefix. Each
              result lights the matched words. It finds and counts; what a shared construction means is
              yours to establish.</li>
            <li><strong>Links</strong> <K>⇄ Links</K> — beside every āyah number. It lists everything the āyah
              shares with the rest of the Book: a phrase, two words side by side, a written word, a word, or a
              root, with how many āyāt carry it. The rarest come first, and a thing found in only two āyāt is
              marked, because it ties exactly those two. Point at a row to light its words in the āyah; tap an
              āyah number to go there with them lit, or <em>compare here</em> to read the other āyāt in place.
              The app only finds and counts; what a link means is yours to work out.</li>
            <li><strong>Saving a link</strong> — on a row, <em>Save link</em> keeps it: choose the other āyah,
              say what they share if you want to (the same wording; explained in one, used in the other; the
              same way of speaking; the same image; one refers to the other), give it a group name, and add a
              note. <em>Keep as a lead</em> saves it with this āyah only, for when you haven't found the other
              end yet; choose <em>Complete</em> on the lead when you have. Your saved links sit at the top of the
              panel, the button shows how many there are, and their words keep a pale green wash while you
              read, at both ends. When you tap a word that one of your "explained in one, used in the other"
              links is about, its menu shows <em>Defined at</em> with the āyah to go to.</li>
            <li><strong>Who speaks here</strong> — on the Links panel's <em>Speakers</em> tab, tag a run of
              words with who speaks and to whom (choose the first and last word; the whole āyah by
              default). You can add who else hears it, and whether the text states the speaker or you
              inferred it. Names you have used before, and your characters, are offered as you type.</li>
            <li><strong>Your assistant's proposals</strong> — links and speakers an assistant suggested are shown
              apart, marked <em>Proposed by your assistant</em>, until you <em>Accept</em> or delete them.</li>
            <li><strong>My links</strong> — <em>Study → My links</em> gathers what you saved: your links (filter
              by what they share, by group, by sūrah), your leads to follow up, your groups, a map of the 114
              sūrahs showing how many āyāt of each you have linked, and everyone you tagged as speaking.</li>
            <li><strong>Rare links</strong> — <em>Study → Rare links</em> lists, across the whole Book, every
              root, word, written form or phrase that exactly 2, 3, 4 or 5 āyāt share. Narrow it to one sūrah,
              or to links between different sūrahs, and tap a place to read it.</li>
            <li><strong>Spellings</strong> — <em>Study → Spellings</em> lists every word the Book writes in
              more than one way, by the kind of difference: ت or ة, an alif written or as a small mark, one ت
              or two, a letter doubled or written twice, and so on. Words that differ only by a grammatical
              ending (ذُو / ذِى) are kept apart, since that is grammar and not spelling. A word is listed once,
              with and without ٱل. Where a word is written both ة and ت, its places with a pronoun attached are
              shown apart, because ت is always written there. Order the list by most places or by the
              alphabet. <em>Check as a rule</em> under a spelling lists exactly the places shown for it.</li>
            <li><strong>Readings</strong> — <em>Study → Readings</em> lists where the seven readers' fourteen
              transmitters read a word otherwise than our Ḥafṣ text: our word beside the reading, the kind of
              difference (letters, vowels, a long ā, a hamza more or less), who reads it, and what a lookup in the
              Book found for the reading's word (the same lemma, another lemma of the root, another root, or
              nothing): a pointer to look at, not a meaning. Readings that differ only in pronunciation are hidden
              until you show them. Filter by kind, by what was found, by transmitter, by root or by sūrah; tap a
              place to read the āyah with its readings open. In the reader the same list for one āyah is the
              <em> Readings</em> tab of its <K>⇄</K> Links panel, and a root's page says how many readings touch
              the root. The readings are a draft, still under review.</li>
            <li><strong>Supplications</strong> — <em>Study → Supplications</em> lists every place the Lord is
              addressed with رَبَّنَا, رَبِّ or ٱللَّهُمَّ. It shows where the address is written; whether a place
              is a supplication is yours to say. <em>Check wording</em> in Search sets a duʿā' of your own
              against the Book's words.</li>
            <li><strong>Opening and close</strong> — <em>Study → Opening and close</em> shows the roots that the
              first āyāt of a sūrah share with its last, the rarest in the Book first.</li>
            <li><strong>The way back</strong> — when a Study screen, Search or a case takes you into the reader,
              the reader shows <K>← Back to …</K>. It returns you to that screen at the place you left.</li>
            <li><strong>Echoes</strong> <K>≡</K> — on an āyah that repeats a phrase of three or more words
              word for word, open the panel to see where it recurs.</li>
            <li><strong>Similar āyāt</strong> — āyāt that resemble one another: in an āyah case's evidence drawer,
              and in the āyah lens.</li>
            <li><strong>Where roots meet</strong> — on a root's page, the roots it keeps company with; pick one to
              see the āyāt where both occur.</li>
            <li><strong>Āyah lens</strong> — in the Links panel choose <K>Use as lens</K> (or pick an āyah or a
              case in the reader's <K>☰</K> menu). Wherever you read, words from the lens āyah's roots are lit,
              and a banner at the top steps through the āyāt most like it, closest first; <em>Map of related
              āyāt</em> shows them all by sūrah. <K>✕ Close lens</K> turns it off.</li>
            <li><strong>Compare</strong> — <K>⇋</K> adds an āyah, a form or a root to a comparison;
              <em> Study → Compare</em> sets them side by side.</li>
          </ul>
        </>
      ),
      showMe: { label: "Open search (⌘K)", run: openPalette },
    },
    {
      id: "checking", title: "Checking a reading", blurb: "Rule checks, characters, dialogue, what a reading rests on",
      features: ["rules", "characters", "speakers", "links"],
      body: () => (
        <>
          <p>The Book is a closed text: every place a word, a spelling or a construction occurs can be
            listed and looked at. These tools list the places and keep count of what you decide about
            each. They never decide for you.</p>
          <ul>
            <li><strong>Rule checks</strong> — <em>Study → Rule checks</em>. State a rule in your own words,
              say what would prove it wrong, and choose what it covers: a word as written, a word in all
              its forms, or a root. <em>Check as a rule</em> also starts one from a row of an āyah's Links
              panel, a written shape in Spellings, a root's page, a word's menu, or the results of a grammar
              search. Every place is listed in the order of the Book. Mark each one <K>Fits</K>,
              <K>Exception</K> or <K>Not sure</K>, with a note if you like. The tally shows how many you
              have checked and how many are left; a single exception is shown in red, because one is
              enough to rethink a rule.</li>
            <li><strong>Characters</strong> — <em>Study → Characters</em>. Name someone, then add the names
              and titles the Book uses: type one in Arabic, see how many places it has, and file them. Each
              place goes in as <em>potential</em>; you <em>establish</em> the ones you are sure of, one at a
              time or a group at once. <em>Who uses which name</em> counts, from your own speaker tags, which
              speaker uses which name.</li>
            <li><strong>Pronouns</strong> — in an āyah's Links panel, the <em>Pronouns</em> tab lists each
              pronoun in the āyah. Choose the character it points to (or name a new one) and it is filed as
              potential, like any other mention. A word that carries two pronouns (خَلَقْنَـٰكُمْ) lists them
              apart, and each can point to a different character. The tab shows how many are pointed. The
              <em> Characters</em> tab beside it lists everyone filed in that āyah.</li>
            <li><strong>Dialogue</strong> — <em>Study → Dialogue</em> shows a sūrah as a script: each speech you
              tagged, in order, with who speaks, to whom, who else hears, and whether the text states the
              speaker or you inferred it. Between them it lists every place speech is introduced (قَالَ,
              قَالُوا, قُلْ …) that you have not tagged yet, so none is skipped. <K>Tag it here</K> opens the
              speaker form in the row, so you stay on the page. A verb of calling (نَادَىٰ) is
              listed as <em>a call: speech may follow</em>; where none does, set it aside with <K>No speech
              here</K>. <em>Opener roots</em> lets you add roots of your own to the list.</li>
            <li><strong>Tensions</strong> — when two places seem to you to disagree, save a link between them
              with <em>These seem to disagree (to me)</em>. It stays in <em>My links → Tensions</em> as open
              until you mark it settled and say in a line how.</li>
            <li><strong>Evidence against</strong> — on a case's board, each āyah card says whether it counts
              <K>for</K> the reading or <K>against</K> it; tap to change. The dossier then says how many
              āyāt the reading rests on and how many you set against it, and has a line for <em>What would
              prove this wrong?</em></li>
            <li><strong>What a reading rests on</strong> — a reference slip on a case can say what kind of
              work it cites: a dictionary, a tafsīr, a narration, or a story from outside the Book. The case
              then shows one line counting the āyāt, your own observations and each kind of cited work, so
              you can see how much of a reading stands on the Book itself. It counts; it does not judge.</li>
            <li><strong>Earlier versions</strong> — when you replace a verdict, an established meaning, your
              own meaning for a root or an indication, the text that stood before is kept under <em>Earlier
              versions</em> with its date. You can add why you changed it, or remove an entry.</li>
            <li><strong>Your assistant</strong> — an assistant can suggest marks on your rules and file
              potential mentions for your characters. Its suggestions are shown apart and count for nothing
              until you accept them. It cannot state a rule, name a character, establish a mention or settle
              a tension.</li>
          </ul>
        </>
      ),
      showMe: { label: "Open Rule checks", run: go("rules") },
    },
    {
      id: "study", title: "Your own study", blurb: "Notes, indications, meanings, motifs",
      features: ["notes", "indications", "my-meanings", "motifs"],
      body: () => (
        <>
          <ul>
            <li><strong>Notes & questions</strong> — <K>✎</K> on an āyah, or <em>Note</em> in a word's menu. Open
              questions are counted on Home until you answer them.</li>
            <li><strong>Indications</strong> — <K>✒ Indications</K> in a word's menu: name what the root
              indicates, mark one as primary (your default gloss), and give each form its own shade. Turn on
              <em> My gloss</em> in Settings to see them under the words.</li>
            <li><strong>My meaning</strong> — on a root's page, your own understanding. The page shows the
              Book's own use of the root first, then your reading, then the dictionaries, each with who wrote
              it and when.</li>
            <li><strong>Motifs</strong> (بيوت) — group roots that belong together (<em>Study → Motifs</em>).
              <em> Spread</em> counts where a motif's roots occur, by sūrah and by page, and lists the pages
              with none.</li>
            <li><strong>Vault</strong> — the roots you've established (<em>Study → Vault</em>).</li>
          </ul>
          <p>These need the Pro plan. Without it they're <strong>read-only</strong>: anything you've already
            made stays visible, but you can't add or change it.</p>
        </>
      ),
      showMe: { label: "Open the Vault", run: go("vault") },
    },
    {
      id: "research", title: "Cases and publishing", blurb: "Investigate, share, the community",
      features: ["cases", "publish", "community", "divergences"],
      body: () => (
        <>
          <ul>
            <li><strong>Cases</strong> — open one from a word's menu (<K>⚖ Open a case</K> on its root,
              <K> ⚖ Case on</K> an āyah) or <K>＋ new</K> on Home for a phrase or theme. <em>Investigate</em> is the
              board: gather āyāt as evidence, link and group them, reach a conclusion, and export the case.</li>
            <li><strong>Publish</strong> — in a word's Indications, <K>◈ Propose to community</K> offers your
              reading of a root: say what it rests on, and choose who may see it. It shows to those people
              at once, marked <em>proposed</em>, until reviewers carry it. <K>↑</K> beside an open question
              on Home asks the community that question. Both need the Pro plan <em>and</em> a role that may
              publish (Researcher by default). Moderators review; a moderator cannot approve their own
              reading.</li>
            <li><strong>Community readings</strong> — the group's established readings appear (marked ◈) beside
              yours in a word's menu.</li>
            <li><strong>Where I stand apart</strong> — <em>Study</em>: forms where your reading and the group's
              differ.</li>
          </ul>
        </>
      ),
      showMe: { label: "Go to Investigate", run: go("investigate") },
    },
    {
      id: "ai", title: "Your AI assistant", blurb: "Study with Claude",
      features: ["ai"],
      body: () => (
        <>
          <p>Connect Claude (or another AI app) to study the Book with you. It reads the corpus and your
            research <em>as you</em> — exactly what your plan allows.</p>
          <ol>
            <li>Open the account panel → <strong>Connect an AI assistant</strong>, name it, and
              <em> Create token</em>.</li>
            <li><strong>Claude app</strong> (desktop or claude.ai): Settings → Connectors → Add custom connector,
              and paste the URL shown. <strong>Claude Code, Cursor and others</strong>: paste the config shown.</li>
            <li>The token is shown once — keep it like a password. <em>Revoke</em> cuts the assistant off at once.</li>
          </ol>
          <p>The assistant can read and <strong>suggest</strong> — its notes and indications arrive marked
            <em> AI</em> for you to accept. It can never publish, review, or change the Admin settings.</p>
        </>
      ),
      showMe: { label: "Open the account panel", run: openAccount },
    },
    {
      id: "plans", title: "What your plan includes", blurb: "Every feature, live",
      body: () => (
        <>
          <p>Every feature has its own setting, chosen by a maintainer. This is what applies right now
            {me ? <> — a <K>✓</K> is in your plan</> : null}.</p>
          {!catalog && <p className="loading">Loading…</p>}
          {catalog?.groups.map((g) => (
            <div key={g.key} className="guide-plan-group">
              <h4>{g.label}</h4>
              <ul className="guide-plan-list">
                {catalog.features.filter((f) => f.group === g.key).map((f) => (
                  <li key={f.key}>
                    <span className="guide-plan-name">{f.label}
                      <span className="guide-plan-desc">{f.description}</span></span>
                    <span className="guide-plan-min">{planLabel(f.minPlan)}</span>
                    {me && <span className="guide-plan-you">{locked(f.key) ? <PlanLock feature={f.key} /> : "✓"}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <h4>Roles, lowest first</h4>
          <p className="guide-roles">{roles.length ? roles.map((r) => r.label || r.name).join(" → ") : "…"}</p>
          <p>Each role can do everything the roles below it can. Publishing needs Researcher by default;
            reviewing needs Moderator; running the system needs Maintainer. Moderators and maintainers
            can use every feature, whatever their plan.</p>
        </>
      ),
    },
    {
      id: "admin", title: "For maintainers", blurb: "People, plans and features", maintainerOnly: true,
      body: () => (
        <>
          <p>The <strong>Admin</strong> tab (maintainers only) runs the community. Changes apply at once.</p>
          <ul>
            <li><strong>People</strong> — everyone with their role, plan, region, age and join date. Choose
              <em> Change</em> to move someone to Pro (optionally for a number of days) or to another role.
              People appear the first time they sign in, as Student · Free.</li>
            <li><strong>What each plan may use</strong> — every feature in its group. Set one feature, or a whole
              group at once, to <em>Anyone</em>, <em>Any signed-in account</em> or a plan. A locked tool is refused;
              locked personal features turn read-only.</li>
            <li><strong>Plan tiers</strong> — add plans such as <em>Scholar</em> between Free and Pro; they
              appear as choices everywhere.</li>
            <li><strong>Roles</strong> — add, rename or reorder learner roles between Student and Moderator, and
              choose which role may publish.</li>
            <li><strong>Translations & dictionaries</strong> — lock a single one to a higher plan.</li>
          </ul>
        </>
      ),
      showMe: { label: "Go to Admin", run: go("admin") },
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [me, catalog, roles]);

  const shown = chapters.filter((c) => !c.maintainerOnly || isMaintainer);
  const [current, setCurrent] = useState<string>(() => remembered() ?? "welcome");
  const idx = Math.max(0, shown.findIndex((c) => c.id === current));
  const chapter = shown[idx]!;
  const open = (id: string) => { setCurrent(id); remember(id); window.scrollTo({ top: 0 }); };
  const lockedHere = (chapter.features ?? []).filter(locked);
  const watch = clipsOfChapter(chapter.id);

  return (
    <div className="sheet home guide">
      <header className="home-hero">
        <h1 className="admin-title">Guide</h1>
        <p className="acct-hint">A walkthrough of MQ Research Gate — read it in order, or jump to any chapter.</p>
      </header>

      <div className="guide-layout">
        <nav className="guide-toc" aria-label="Chapters">
          <ol>
            {shown.map((c, i) => (
              <li key={c.id}>
                <button className={`guide-toc-item${c.id === chapter.id ? " active" : ""}`}
                  aria-current={c.id === chapter.id ? "step" : undefined} onClick={() => open(c.id)}>
                  <span className="guide-toc-num">{i + 1}</span>
                  <span className="guide-toc-text">
                    <span className="guide-toc-title">{c.title}
                      {(c.features ?? []).some(locked) && <> <PlanLock feature={(c.features ?? []).find(locked)!} /></>}
                    </span>
                    <span className="guide-toc-blurb">{c.blurb}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <article className="home-card guide-chapter">
          <p className="guide-step">Chapter {idx + 1} of {shown.length}</p>
          <h2 className="guide-title">{chapter.title}</h2>
          {lockedHere.length > 0 && (
            <p className="plan-readonly-note">
              <PlanLock feature={lockedHere[0]!} /> Some of this isn't in your plan yet — a maintainer can upgrade
              your account.
            </p>
          )}
          {watch.length > 0 && (
            <section className="guide-watch" aria-label="Clips for this chapter">
              <p className="guide-watch-title">Watch · {watch.length === 1 ? "a short clip" : "short clips"} of it in use, no sound</p>
              <div className="guide-watch-list">
                {watch.map((id) => {
                  const c = clipById(id)!;
                  return (
                    <button key={id} type="button" className="ctl guide-watch-item" onClick={() => openClips(watch, id)}>
                      <span className="how-ic" aria-hidden>▶</span>
                      <span className="guide-watch-name">{c.title}</span>
                      <span className="guide-watch-len">{clipClock(c.seconds)}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          <div className="guide-body">{chapter.body()}</div>

          <footer className="guide-foot">
            <button className="ctl" disabled={idx === 0} onClick={() => open(shown[idx - 1]!.id)}>← Back</button>
            {chapter.showMe && (
              <button className="ctl" onClick={chapter.showMe.run}>{chapter.showMe.label}</button>
            )}
            {idx < shown.length - 1 ? (
              <button className="ctl primary" onClick={() => open(shown[idx + 1]!.id)}>Next: {shown[idx + 1]!.title} →</button>
            ) : (
              <button className="ctl primary" onClick={go("read")}>Start reading →</button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}
