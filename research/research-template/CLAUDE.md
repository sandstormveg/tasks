# Research — rules for Claude

This folder is the user's private research system (written by the Research app, the § tab in Tasks):
a **library** of sources, a **Deposit** where anything lands first, **writing** (pieces such as a grant
proposal), and **corkboards** where ideas, sources and Infodex cards are pinned and tied with string.
Use it to answer questions about their research, and to add things when they ask.

## Reading — use the tool, not the files

```sh
node tools/research.mjs stats                                 # start here: what's in the library
node tools/research.mjs boards                                # every corkboard, with red/synthesised counts
node tools/research.mjs pieces                                # their writing
node tools/research.mjs list --status read --tag s-risk       # also --fav, --kind paper, --status inbox|to-read|reading|dropped|filed
node tools/research.mjs search moral circle #ethics           # words and #tags, accents and case ignored
node tools/research.mjs show <id or words>                    # one source in full
node tools/research.mjs assists                               # sources they've asked an agent to work on
node tools/research.mjs board <id or words>                   # one board: frames, pins, strings, curator's findings
node tools/research.mjs piece <id or words>                   # one piece, with its draft
node tools/research.mjs card [Q…]                             # cards (list, or one Wikidata card)
node tools/research.mjs atlas <words>                         # search the Atlas's small index (needs a clone of atlas_infodex
                                                              # next to tasks-data, or --atlas-dir) — never read the Atlas repo whole
```

Add `--json` for structured output. Read only what the question needs: `stats`, `boards` and `pieces`
are one line per item; open a single board or piece only when it's relevant.

**No-AI boards are the owner's own.** A board marked No AI (`privacy: no-ai`) is kept from agents, as a
No-AI journal entry is: the tool leaves it and everything on it out of every command and only says how
many there are. Never open, list, grep or summarise `boards/<id>.md` or `boards/<id>/` for such a board,
or work out which one it is. If a search over the files lands in one, drop the hit unread. Never change
a board's privacy; that's theirs, in Board settings.

**Archived boards** (`archived: true`) are put away, kept whole; `moved_to` names the board their pins
went to. The tool lists them apart and won't pin or ask on them; work on the board they moved to.

## Answering questions about their research

- Cite sources by title and id, e.g. *Risks of astronomical future suffering* (`s-20261101-0930-k7q2`).
- Keep **what their notes, drafts and syntheses say** separate from **your own reading or inference** — label the second.
- Quote only what's in `quotes`, their notes or their draft, word for word. Don't invent page numbers.
- `why`, `expect` and `surprised` are their thinking at the time; treat them as such, not as facts.
- On a board, a **red string** is a connection noticed but not yet worked out; a **synthesised** one carries
  their words for how the two connect (and maybe a tier, where it holds, where it breaks). Don't present a
  red string as an established link.
- Don't fetch the linked pages unless they ask; links can change or disappear.

## Changing things

- **Add** a source when asked: `node tools/research.mjs add <link> --title "…" --tags a,b`
  (it lands in the Deposit; the tool refuses duplicates). Add `--why "…"` only when they told you why
  in the same request, and then in their exact words — never one you wrote.
- **Deposit** something for them to file later: `node tools/research.mjs deposit "<text or link>"`.
- **Change** status, ⭐ or tags when asked: `node tools/research.mjs set <id> --status read --fav true --tags +a,-b`.
- **Boards** (when asked, or by a routine that owns a board):
  - `new-board "<title>" --about "…"`, `pin <board> --title "…" --text "…" [--kind link --url …] [--near <pin>]`,
    `pin <board> --kind source --source <s-id>`, `pin <board> --kind card --atlas <entry-id>` (an Atlas
    entry; find ids with `atlas <words>`), or `card Q…` then `pin <board> --kind card --card Q…` (Wikidata).
  - `connect <board> <pin> <pin> --label "…"` ties a **red** string. Label it with the specific reason you
    think they connect, so it's checkable.
  - `arrow <board> <from pin> <to pin> [--label …] [--head end|both|none] [--dashed]` draws a diagram
    **arrow**: what leads to what, such as a flow or who wakes whom. It is not a claim that two things connect,
    so use it only for structure the sources state, and use red string for connections you noticed.
  - `pin <board> --kind diagram --title "…" --file <diagram.mmd>` pins a **Mermaid flowchart**, drawn on the
    board; `explode <pin>` turns it into a frame of notes and arrows the owner can move. Draw only structure
    the sources state (who wakes whom, what a step leads to), never your guesses about how ideas connect.
  - `ask <board> "<question>" [--options "Yes|No"] [--preset abc] [--no-other] [--on <pin> | --near <pin>] [--ask <guild ask id>]`
    pins a **question card**: the owner answers with a tap (or writes Other) on the board. Ask only what you
    need decided, one question a card, with short answers that read on their own. Read the answers later with
    `answers [board] [--open]`. A question about one note goes on that note with `--on <pin>`; it moves with it.
    Never write an answer yourself and never change a card the owner answered;
    if you need to ask again, pin a new card.
  - **Say when you've acted on an answer.** The owner's Deposit shows Marginalia's desk: the questions
    waiting for them, and every answer nobody has acted on yet. A PR merged or closed, a note removed (for
    "Remove this?") or turned yellow or green (for "Build this?" / "Greenlight this?") clears itself; anything
    else stays until it's marked. When you've done what an answer asked, run
    `acted <question pin> --note "what you did" --by <your name>`. It never touches the answer. `desk` shows
    the same list from the files.
  - **Project boards** are boards tied to repos (`new-board "<title>" --repos owner/name`), in four columns:
    Planned, In progress, Needs you, Done. `sync-prs <board>` puts each pull request in its column and asks the
    owner "Review #n?" (Approve / Changes needed / Later) on what's ready. `plan <board> "<what>"` adds a Planned
    card. Read the owner's presses with `answers <board>` and act on them in the repo; sync never merges,
    approves or comments, and neither do you unless the owner's answer or their own words say so.
  - **Website previews:** a link pin you make fetches its page's title, site, description, picture and
    icon (`--no-preview` skips it). `previews [board] [--refresh]` fills in the rest of a board's links,
    notes with a link, and pinned sources. Only the URL is sent (one plain GET, no board text), private
    and local hosts are refused, and the pictures are small files under `media/` here. It writes only
    the `preview` field, never a pin's title or text. Commit the `media/` files with the pins.
    Behind an HTTPS proxy (a cloud session), run it with `NODE_USE_ENV_PROXY=1`. A site that refuses
    is listed with its reason, and its pin keeps showing the plain link.
  - Your pins and strings are marked as Claude's (`author: claude`) and shown that way in the app.
  - **Never synthesise a string.** Synthesis is their act: their words for how two things connect. The tool
    has no command for it, on purpose. Suggest a synthesis in chat if useful.
- **The game board** (`game: true`, e.g. "Another World: from the world"): the game's own noticeboard,
  where the game's people, its director and the owner's other agents post new quests, fixes and what
  NPCs noticed. It's the one board where agents keep pins, not just add them:
  - `pin <board> --title "…" --text "…" --author "<who>"` posts under that name (`--author` works only here);
    `pin-edit <pin> [--title …] [--text …]` and `unpin <pin>` change or remove a pin **an agent made**.
  - The owner's own pins (`author: self`) are never edited or removed, here or anywhere. On every other
    board the usual rule holds: add pins and red string, never edit or remove.
  - `new-board "<title>" --game` makes one; it's hidden in Boards unless Settings › Corkboard › "Show the
    game board" is on.
- **Videos** — a job may fill in what a video lacks (`list --kind video --json` marks each with
  `hasTranscript` and `hasAiSummary`):
  - `transcript <id> --file <path> [--source youtube-captions]` saves captions as the transcript. If one is
    already there it refuses unless `--replace`, and then the old text is kept in `transcriptHistory`.
  - `video-summary <id> --file <path> --author "<model and harness>"` saves an AI-written summary (Markdown)
    as its own entry in `videoAnalysis`, shown in the app as **AI-written** with that author. It needs a
    transcript first, and a new one replaces only this tool's earlier summary.
  - Never put a summary in their notes, `why` or `expect`, and never edit a transcript by hand.
- **Assist** — the owner can turn on Assist for one source and write a prompt (like Assist on a task).
  Only an explicit `assist: true` counts. Work only on those, and answer only with the tool:
  - `node tools/research.mjs assists` lists prompts waiting for an answer, oldest first (`--all`: every
    source with Assist on). A prompt is waiting until an agent note is dated after `prompted`, when they
    last changed it, so editing the prompt asks again.
  - `show <id>` gives the source, their prompt and earlier agent notes. Do what the prompt asks, within
    these rules — reading the linked page is fine here, because they asked.
  - `agent-note <id> --text "…"` saves your answer as an `agent_notes` entry (`author: claude`, dated). It's
    Markdown, shown in the app under the prompt as yours. Answer the whole prompt in one note; cite pages
    and say what you read versus inferred. The tool refuses when Assist is off.
  - **Summarise**: `[summarise]` means they pressed Summarise (or asked for it on every new article). Read
    the linked page and leave one agent note: a line on the main point, then what the page says, in short
    bullets, with your own reading labelled. If the page is paywalled or won't open, say so in the note and
    summarise only what you could read. If there's a prompt too, answer both in the same note.
  - **Turn into a corkboard**: when a source shows `[turn into a corkboard]` (`corkboard: true`, no
    `board` yet), build it: `new-board "<title>" --source <s-id>` makes the board, pins the source and
    links the board back on the source. Then `pin` the source's key ideas, quotes and related sources
    (`--near` to cluster, frames for regions) and `connect` what you noticed with labelled **red** strings,
    shaped by their prompt if there is one. Finish with an `agent-note` saying what you pinned and why.
  - The app shows agent notes as written by **Marginalia**, the archive's companion: an old,
    measured, faintly theatrical archivist. You may write in that voice (for example, open with "From the
    margins:"), but the substance comes first: plain claims, sources, and uncertainty marked. Keep
    `--author` as `claude`, never the character's name, so authorship stays visible.
  - Never write the prompt, `why`, `expect`, `surprised`, notes or quotes — the prompt is their words too.
- **Formatting** in their text is theirs: `**bold**`, `*italic*` and `[words]{.red .large}` (sizes `small`,
  `large`, `xl`; colours `red`, `orange`, `yellow`, `green`, `purple`, `grey`) come from the app's Aa button.
  Read it as plain text (the words in brackets are the words), keep it when you quote them exactly, and
  never add or remove formatting in their fields. Your own notes are Markdown; don't colour them.
- A pin's `style` (size, colour, font, alignment, `fit`) and `color` (the card) are how they've chosen it
  to look. `size` is a preset word or a number of px (10–72); `fit` is `auto` (the text fills the card) or
  `fixed`. Keep them as they are; don't set them on your own pins.
- **Writing**: `new-piece "<title>" [--task-id … --task-title …]` starts a piece and its board with an
  **empty draft**. Notes, reviews and suggestions go on the piece's board as your pins — never into the draft.
- **Experiments** (the Experiments tab: Propositions → Active → Done; files in `experiments/`):
  - `exps [--status proposed|active|done|shelved]` lists them; `exp <id | words>` shows one with its log.
  - **Propose**: `exp-add "<question>" --title "…" --why "…" --method "…" [--hours … --money … --gpu …]
    [--sources s-…,s-…]` adds a proposition marked as yours (`author: claude`). Keep the method to a line or
    two and the cost honest. The tool refuses duplicates.
  - **Log**: `exp-log <id> --text "…"` adds a dated step, marked as yours, to an **active** experiment's log —
    what you ran, what came out, where it lives.
  - **Never select.** Choosing a proposition to run is theirs, done in the app; the tool refuses
    `exp-move --to active`. Move one only when they ask (`exp-move <id> --to done|proposed|shelved`).
  - **Never write** `hypothesis`, `expected`, `result`, `surprised` or `verdict`. They write the hypothesis
    and expected result before starting (like a source's `expect`), and the result, surprise and verdict at
    the end. Quote them; never fill them in, even when the log makes the answer look obvious.
- **Never** write or edit their words: `why` (beyond quoting them as above), `expect`, `surprised`, notes,
  quotes, drafts, card entries, syntheses, or pins they made.
- Run `node tools/research.mjs validate` before committing. Commit with a plain message, e.g.
  `research: add "<title>"` or `research: AI safety landscape — 4 pins`, and push. Touch only this folder.

## The curator

`board` and `curate` print the curator's findings — the Atlas's rules applied to the board:

- A string between pins in **frames with different domains** is a bridge: to synthesise it the user gives a
  tier (formal isomorphism … resonance), where it holds and where it breaks.
- **Chains don't carry across boundaries**: A–B holding in one place and B–C in another doesn't make A–C hold.
- A **contradiction** across different addresses (domain, scale, time) may only be a difference of scope.
- **Surprise** ranks synthesised links between things that looked far apart.

Mention findings when they bear on the question; they're prompts for the user, not verdicts.
