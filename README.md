# pi-simple-memory

A small, Git-backed persistent-memory extension for Pi. No system-prompt changes, embeddings, database, automatic commits, or background model calls. Three model tools: `memory_load`, `memory_store`, `memory_commit`. The tools describe the expected workflow to the agent.

## Set up

Requires Pi, Node.js, and Git. Make a **separate memory repository** with an initial commit:

```sh
mkdir -p ~/portable/memory && cd ~/portable/memory
git init
printf '# Memory\n\nVerified durable facts only.\n' > README.md
git add README.md && git commit -m 'Initialize memory repository'
mkdir -p ~/.pi/agent
printf '{"repository":"%s"}\n' "$HOME/portable/memory" > ~/.pi/agent/pi-simple-memory.json
```

Only one setting currently exists: `repository`, an absolute or `~/`-relative path to that repository. Pi's agent directory may be changed with `PI_CODING_AGENT_DIR`; in that case place `pi-simple-memory.json` there as well. For local use:

```sh
pi install ~/portable/working/pi-simple-memory
# Or test without installing:
pi -e ~/portable/working/pi-simple-memory/src/extension.ts
```

Restart Pi or use `/reload` after installing. The plugin is not an instruction file; it does not modify `AGENTS.md` or the system prompt.

> The extension reads `PI_CODING_AGENT_DIR` when set, otherwise `~/.pi/agent`. If you use only Pi's `--agent-dir` flag, set `PI_CODING_AGENT_DIR` to the same directory for this plugin.

## Tools

- `memory_load({query})`: find matching Markdown files; results include `file_id` and excerpts. Search is simple case-insensitive substring matching, not semantic search.
- `memory_load({file_id})`: read full current text and `revision` before editing. `memory_load({status:true})` shows pending write status.
- `memory_store({edits:[...]})`: one atomic batch of exact replacements or creations. Each replacement requires `file_id`, `expected_revision`, `old_text`, `new_text`. `old_text` must match exactly once in its file's **pre-edit** contents; overlapping changes fail. Create requires a relative Markdown `path` and `content`. No globbing or fuzzy matching. Store changes the worktree, **not** Git history.
- `memory_commit({message})`: the agent supplies the meaningful message and decides when the semantic change is complete. The plugin checks HEAD, staging, worktree files, and file hashes before committing. It never commits unrelated files.

One Pi session owns the dirty memory repository until it commits. A different session's store fails without touching files. Other sessions can still read; affected files are marked uncommitted. Manual edits to the repository are allowed, but may require manual cleanup before the plugin can write again.

If a store is blocked by another session or an unmanaged dirty repository, a **persistent widget above the Pi editor** reminds that session to retry. The widget is cleared only by a successful non-empty commit in that session or `/memory-dismiss` (dismiss only hides the reminder, not the unsaved fact). The widget does not show an internal session ID. It is restored when that Pi session is resumed.

## Manual maintenance / failure recovery

This repository is normal, human-editable Git. Check `git status` and `git diff` yourself. The plugin's bookkeeping files are untracked Git metadata under the repository's `.git/` directory:

- `pi-simple-memory-owner.json`: owner session and exact file versions while there are pending edits.
- `pi-simple-memory-mutex/`: short operation lock. If a Pi process crashes during an operation, verify no process is writing before removing a stale mutex.
- `pi-simple-memory-alert-*.json`: per-session editor reminders.

If the owner session is gone, inspect the diff, then manually commit, reset, or edit the memory repo. **After** reconciling it to a clean state, remove `.git/pi-simple-memory-owner.json`; do not delete this metadata while another Pi is actively editing. A repository using a Git worktree may have a `.git` file rather than directory; use `git rev-parse --git-dir` to locate these files. Git commits performed outside the plugin require the same owner-metadata cleanup. There is intentionally no force-unlock command in the plugin.

## Safety and limitations

- Normal operations require the memory repository to start clean. A separate short filesystem mutex serializes each store/commit, but is not held for the whole conversation.
- Files are written via temporary files and rename, so readers do not see a half-written file. A batch is validated before writes and rolled back on ordinary I/O failure; filesystem power loss cannot be made fully transactional by this simple plugin. Git remains the recovery mechanism.
- Only Markdown files are indexed. Individual Markdown files are limited to 1 MiB; search returns up to 20 results. File IDs are derived from relative paths and change if a file is renamed outside the plugin.
- Avoid storing secrets. The tool description instructs the agent not to do so, but this is **not a secret scanner or security boundary**. Review diffs before pushing a private memory repository anywhere.
- Actor identity follows the Pi session file (or session ID for ephemeral sessions). The journal is for accidental-conflict prevention, not authentication against a malicious local process.

## Development

```sh
npm test
```
