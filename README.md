# pi-simple-memory

A small, Git-backed persistent-memory extension for Pi. No system-prompt changes, embeddings, database, automatic commits, or background model calls. Four model tools: `memory_load`, `memory_store`, `memory_delete`, `memory_commit`. The tools describe the expected workflow to the agent.

## Set up

Requires Pi, Node.js, and Git. Install the package:

```sh
pi install git:github.com/if-the-time-could-stop/pi-simple-memory
# Or try a local checkout:
pi -e ./src/extension.ts
```

The default memory repository is **`~/.pi/agent/memory-repo`** (under `PI_CODING_AGENT_DIR` when set). No config file is necessary. To choose another path, create `~/.pi/agent/pi-simple-memory.json`:

```json
{ "repository": "~/portable/memory", "pushOnCommit": false }
```

Settings: `repository` is an absolute or `~/`-relative path; `pushOnCommit` is a boolean, **false by default**. When true, `memory_commit` first commits locally, then invokes `git push` using the repository's normal upstream. Configure a Git remote/upstream and working non-interactive authentication first. If push fails, the local commit remains intact; Pi shows the raw Git error in the TUI and returns an error result with the local commit hash. Repair the remote and push manually—do **not** repeat `memory_commit`. Pi's agent directory may be changed with `PI_CODING_AGENT_DIR`; in that case place `pi-simple-memory.json` there. The memory repository is **separate** from this extension's source repository.

Restart Pi or use `/reload` after installing or changing the config. On Pi startup, if the selected repository path does not exist or is an **empty directory**, the extension creates it, initializes Git and makes an empty initial commit. Pi immediately displays a warning so you can catch a typo in the path. An existing nonempty Git repository with an initial commit is left intact. An existing file, a nonempty non-Git directory, a nested directory inside another Git repository, or invalid config is an error: **all memory tools refuse calls** and report that the repository path may be incorrect. The extension never initializes or overwrites such paths. The plugin is not an instruction file; it does not modify `AGENTS.md` or the system prompt.

> The extension reads `PI_CODING_AGENT_DIR` when set, otherwise `~/.pi/agent`. If you use only Pi's `--agent-dir` flag, set `PI_CODING_AGENT_DIR` to the same directory for this plugin.

## Tools

- `memory_load({query})`: find matching Markdown files; results include `file_id`, excerpts and matched keywords. Exact phrases rank first; otherwise whitespace-separated keywords are matched individually and ranked by match count. This is lexical search, not semantic search. For example, `bc-1 辰星` finds a file even when those words are not adjacent.
- `memory_load({file_id})`: read full current text and `revision` before editing. `memory_load({status:true})` shows pending write status.
- `memory_store({edits:[...]})`: one atomic batch of exact replacements **and/or new files**. Each replacement requires `operation:"replace"`, `file_id`, `expected_revision`, `old_text`, `new_text`. `old_text` must match exactly once in its file's **pre-edit** contents; overlapping changes fail. A new file uses `operation:"create"`, a relative Markdown `path`, and `content`; missing parent directories are created. No globs or fuzzy matching. Store changes the worktree, **not** Git history.
- `memory_delete({file_id,expected_revision,expected_content})`: delete a tracked Markdown file only after the **same Pi session** has loaded its **complete current text** with `memory_load({file_id})`. The plugin verifies the full text and revision again, then removes the file and now-empty parent directories. A newly created, still-uncommitted file cannot be deleted through this tool; commit first or reconcile manually.
- `memory_commit({message})`: the agent supplies the meaningful message and decides when the semantic change is complete. The plugin checks HEAD, staging, worktree files, and file hashes before committing, including deleted files. It never commits unrelated files. With `pushOnCommit: true`, it also pushes **after** committing locally.

One Pi session owns the dirty memory repository until it commits. A different session's store fails without touching files. Other sessions can still read; affected files are marked uncommitted. Manual edits to the repository are allowed, but may require manual cleanup before the plugin can write again.

If a write is blocked by another session or an unmanaged dirty repository, a **persistent widget above the Pi editor** reminds that session to retry. The widget is cleared only by a successful non-empty commit in that session or `/memory-dismiss` (dismiss only hides the reminder, not the unsaved fact). The widget does not show an internal session ID. It is restored when that Pi session is resumed.

After any successful `memory_delete`, when the agent finishes its run Pi **explicitly warns the user** with the deleted file paths. A separate reminder remains above the editor even after commit and across session restarts, until `/memory-ack-deletions` is run. These notices are stored in Git metadata (not committed with memory content). Review the worktree diff or Git history before acknowledging.

## Manual maintenance / failure recovery

This repository is normal, human-editable Git. Check `git status` and `git diff` yourself. The plugin's bookkeeping files are untracked Git metadata under the repository's `.git/` directory:

- `pi-simple-memory-owner.json`: owner session and exact file versions while there are pending edits.
- `pi-simple-memory-mutex/`: short operation lock. If a Pi process crashes during an operation, verify no process is writing before removing a stale mutex.
- `pi-simple-memory-alert-*.json`: per-session blocked-write reminders.
- `pi-simple-memory-deletions-*.json`: per-session deletion notices awaiting acknowledgement.

If the owner session is gone, inspect the diff, then manually commit, reset, or edit the memory repo. **After** reconciling it to a clean state, remove `.git/pi-simple-memory-owner.json`; do not delete this metadata while another Pi is actively editing. A repository using a Git worktree may have a `.git` file rather than directory; use `git rev-parse --git-dir` to locate these files. Git commits performed outside the plugin require the same owner-metadata cleanup. There is intentionally no force-unlock command in the plugin.

## Safety and limitations

- Normal operations require the memory repository to start clean. A separate short filesystem mutex serializes each store/commit, but is not held for the whole conversation.
- Files are written via temporary files and rename, so readers do not see a half-written file. A batch is validated before writes and rolled back on ordinary I/O failure; filesystem power loss cannot be made fully transactional by this simple plugin. Git remains the recovery mechanism.
- Only Markdown files are indexed. Individual Markdown files are limited to 1 MiB; search returns up to 20 results. File IDs are derived from relative paths and change if a file is renamed outside the plugin.
- Avoid storing secrets. The tool description instructs the agent not to do so, but this is **not a secret scanner or security boundary**. Review diffs before publishing or pushing a memory repository anywhere.
- Actor identity follows the Pi session file (or session ID for ephemeral sessions). The journal is for accidental-conflict prevention, not authentication against a malicious local process.

## Development

```sh
npm test
```

License: MIT (see [LICENSE](LICENSE)).
