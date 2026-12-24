# Fix Markdown

Local Obsidian plugin that repairs a clipped note with one click. It runs the
vault's [`fix-markdown-file`](../../../obsidian/.claude/skills/fix-markdown-file/SKILL.md)
skill through the **local Claude Code CLI**, on the note you have open, with the
URL it was clipped from.

## Where the button is

- **Note header** — a wand icon at the top right of every note.
- **Left ribbon** — the same icon.
- **Right-click a note** (file explorer or tab menu) → *Fix Markdown with Claude*.
- **Command palette** — *Fix current note with Claude*, *Fix current note with instructions*, *Cancel fixing the current note*, *Cancel all running fixes*, *Show the fix report*.

## What a click does

1. Saves unsaved edits in the note.
2. Reads the source URL from the note's `source:` (or `url:`) property.
3. Runs, from the vault folder:

   ```
   claude -p '/fix-markdown-file "<note path>" <source url>' \
     --output-format stream-json --verbose --permission-mode auto \
     --model claude-opus-5-6 --effort medium
   ```

   *Model* and *Reasoning effort* in settings pick the last two flags
   (default Opus 5.6, medium). Either can be set to Claude Code's own
   default, and *Custom…* takes any model id or alias.

4. Opens the **Fix report** panel in the right sidebar and follows the run
   live: what Claude says it found, and each action it takes (reading, running
   checks, editing), with timestamps.
5. When it finishes, the same panel shows:
   - **Claude's report** — what was wrong, what it changed, new files, what it
     left as is and why;
   - **Changes to the note** — every changed line, with the changed words
     highlighted (red = removed, green = added);
   - **Other files** — attachments it created, changed or deleted;
   - **Not allowed** — actions the permission setting refused;
   - buttons to **Undo** (puts the note back as it was before the fix; new
     attachments are kept), **Copy resume command** (`claude --resume <id>`, to
     carry on in a terminal from the vault) and **Fix again**;
   - a box to **tell Claude what to adjust** (below).

If the note's name says nothing about it (`Post by @someone on X`), Claude
suggests a better one and the plugin renames the note through Obsidian, so links
to it are updated. The report shows the old name, and Undo brings it back. If
another note in the folder has that name, the new one gets a number and the
report says so, as it may be the same article clipped twice. A name that is
already good is left alone. The rules for a good name are in the skill.

## Telling Claude what to adjust

Under the buttons of a finished run is a box: write what should be different
("keep the comments", "the images in tip 3 are in the wrong order") and press
**Adjust** (or Cmd-Enter). The plugin runs

```
claude -p '<your request, with the note's path>' --resume <session id of that run> …
```

so Claude carries on from the fix it just made: it knows what it found, what it
changed and where the source is, and does only what you ask. Your request wins
where it differs from the skill's rules. The result is a run of its own, marked
*Adjusted*, with your request at the top, its own diff and its own Undo, which
goes back to the note as the first fix left it. You can adjust again as often
as you like.

- Only a note's latest run has the box; an older one links to the latest.
- A note that hasn't been fixed in this session has the same box above *Fix
  this note*, for instructions to go with the first fix (optional). The command
  *Fix current note with instructions* opens the panel with the cursor in it.
- A run without a Claude session to carry on (it failed before starting, or the
  session is gone) sends the instructions with a new fix instead.
- What you typed stays in the box until a run starts with it.
- Claude Code records the system prompt on a session's first run and reuses it
  on `--resume`, so what differs in an adjust round (dry run or not, the
  confirmation for a protected folder) is said in the message itself
  (`buildAdjustPrompt` in `src/main.ts`).

*Open the report panel* in settings picks when the panel appears: right away
(default), when the fix is done, or only when you click the notice. The command
*Show the fix report* opens it any time.

## Fixing several notes at once

Several notes can be fixed at the same time; one note can't be fixed twice at
once. Start a fix, switch to the next note, start another.

- **The panel follows the note you have open.** It shows that note's latest
  run, or a *Fix this note* button if it hasn't been fixed in this session.
  Clicking inside the panel or opening a non-note tab keeps the last note.
- **Fixes this session** at the top of the panel lists every run: a dot for
  its state, what a running fix is doing right now and for how long, and for a
  finished one its result and lines changed. Click a run to open its note
  (Cmd-click: in a new tab) and show that run. A run picked by hand, from the
  list or a notice, stays on screen until you open another note.
- The wand in a note's header pulses while that note is being fixed, and the
  status bar says *Fixing 2 notes*; click it to open the panel.
- When another fix finishes, only its row in the list changes: the report you
  are reading keeps its place. (With *Open the report panel: when the fix is
  done*, a finished fix opens the panel on itself only when the panel isn't
  showing another report; the notice still links to it.)

Each run lists the other files that changed while it ran. With two fixes
running, a file goes to the run whose commands or edits named it; a file
neither named is listed under both, marked *maybe*.

## Marking fixed notes

A fix that ends well writes `fixed: <date>` into the note's properties (a dry
run does not). Every note with that property gets a green wand after its name in
the file explorer, and the wand in its header turns green. Undo takes the mark
away again, and leaves the marks of Send to Kindle and Print Note in place.

The mark is in the note so that it follows renames and moves and reaches the
other computers with the vault. `src/noteStatus.ts` does this; the same file is
in `send-to-kindle` and `print-note`, which add their own icons to the same row.
Keep the three copies identical.

## Always the local Claude

The plugin starts the `claude` binary itself (default `~/.local/bin/claude`) and
removes `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from its environment, so a
run always uses the CLI's own login and can never fall back to API billing.

## Nobody is there to approve

A run is unattended, so *What Claude may do* in settings decides what happens
without a prompt:

| Setting | Effect |
|---------|--------|
| Auto (default) | Claude Code's safety classifier approves each action |
| Edits only | file edits go through; commands and downloads are refused |
| Dry run | nothing changes; the report says what it would fix |

Claude is also told that nobody can answer: where the skill says "ask first" it
takes the safe option and says so in the report.

Notes under *Ask before fixing notes in* (default `wiki/sources/`, except
`wiki/sources/_unsorted/`) ask in Obsidian before the run starts — the skill
treats ingested sources as immutable.

## Install

```bash
bun install
bun run build
ln -sfn /Users/mikko/code/mikko/obsidian-plugins/fix-markdown \
  /Users/mikko/obsidian/.obsidian/plugins/mikko-fix-markdown
```

Then enable `Fix Markdown` in Obsidian → Settings → Community plugins.

## Layout

```
src/main.ts      plugin: buttons, commands, the fix flow, prompt
src/claude.ts    starts claude -p and follows its stream (no Obsidian imports)
src/settings.ts  settings tab
src/view.ts      the Fix report side panel
src/diff.ts      line + word diff of the note (no Obsidian imports)
src/name.ts      the file name Claude suggests (no Obsidian imports)
src/runs.ts      what is kept about each run
src/modals.ts    the confirmation dialog
```
