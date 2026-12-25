import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { initializeMemory, type Memory } from './core.mjs';

const widgetKey = 'pi-simple-memory-pending';
const deletionWidgetKey = 'pi-simple-memory-deletions';
const actorOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionFile() ?? ctx.sessionManager.getSessionId();
function render(ctx: ExtensionContext, memory: Memory | null) {
  ctx.ui.setWidget(widgetKey, memory?.hasAlert(actorOf(ctx))
    ? ['⚠ Memory write was blocked in this session. Ask the agent to retry and commit, or use /memory-dismiss to hide this reminder.']
    : undefined);
  const deletions = memory?.pendingDeletions(actorOf(ctx));
  ctx.ui.setWidget(deletionWidgetKey, deletions?.paths.length
    ? [`⚠ Memory files deleted in this session: ${deletions.paths.join(', ')}. Review the Git diff/history; /memory-ack-deletions hides this reminder.`]
    : undefined);
}
const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });
const error = (cause: unknown) => ({ ...result({ error: cause instanceof Error ? cause.message : String(cause) }), isError: true });

export default function (pi: ExtensionAPI) {
  let memory: Memory | null = null;
  let startupError = 'Memory is unavailable: Pi startup has not finished.';
  pi.on('session_start', (_event, ctx) => {
    try {
      const initialized = initializeMemory();
      memory = initialized.memory;
      startupError = '';
      if (initialized.initialized) ctx.ui.notify(`Memory repository did not exist or was empty. Created a new Git repository at ${initialized.repository}. Check that the configured path is correct.`, 'warning');
    } catch (e) {
      memory = null;
      startupError = e instanceof Error ? e.message : String(e);
      ctx.ui.notify(startupError, 'error');
    }
    render(ctx, memory);
  });
  const ready = () => { if (!memory) throw new Error(startupError); return memory; };
  const writeError = (e: unknown, ctx: ExtensionContext) => {
    if (memory && e instanceof Error && /owned by another session|already dirty with unmanaged edits|operation is in progress|externally staged changes|Worktree has changes outside pending memory edits|HEAD changed/.test(e.message)) {
      try { memory.setAlert(actorOf(ctx), true); render(ctx, memory); } catch {}
    }
    return error(e);
  };
  pi.on('agent_settled', (_event, ctx) => {
    if (!memory) return;
    try {
      const notice = memory.pendingDeletions(actorOf(ctx));
      if (notice?.paths.length && !notice.notified) {
        ctx.ui.notify(`Memory file deletion: ${notice.paths.join(', ')}. Please review the change in the memory Git repository.`, 'warning');
        memory.markDeletionsNotified(actorOf(ctx));
      }
      render(ctx, memory);
    } catch (e) { ctx.ui.notify(`Could not report memory deletion: ${String(e)}`, 'error'); }
  });
  pi.registerCommand('memory-ack-deletions', {
    description: 'Hide the persistent file-deletion reminder after reviewing the memory repository',
    handler: async (_args, ctx) => {
      try { ready().acknowledgeDeletions(actorOf(ctx)); render(ctx, memory); ctx.ui.notify('Memory deletion reminder acknowledged; no files were changed.', 'info'); }
      catch (e) { ctx.ui.notify(e instanceof Error ? e.message : String(e), 'error'); }
    },
  });
  pi.registerCommand('memory-dismiss', {
    description: 'Hide this session’s blocked-memory-write reminder (does not change the repository)',
    handler: async (_args, ctx) => {
      try { ready().setAlert(actorOf(ctx), false); render(ctx, memory); ctx.ui.notify('Memory reminder hidden; no memory was written.', 'info'); }
      catch (e) { ctx.ui.notify(e instanceof Error ? e.message : String(e), 'error'); }
    },
  });
  pi.registerTool({
    name: 'memory_load', label: 'Memory: search, read, or status',
    description: 'Read the durable, human-editable Git memory repository. Search query first (exact phrase ranked highest; space-separated keywords also match individually), then use file_id to read the complete current text and revision before editing. Status reports pending writes. Search excerpts are not authoritative. Uncommitted content may be incomplete. Use memory when a task involves local setup, paths, servers, deployments, or prior operating decisions.',
    parameters: Type.Object({ query: Type.Optional(Type.String()), file_id: Type.Optional(Type.String()), status: Type.Optional(Type.Boolean()) }),
    async execute(_id, params, _signal, _update, ctx) {
      try { return result(ready().load(params, actorOf(ctx))); } catch (e) { return error(e); }
    },
  });
  pi.registerTool({
    name: 'memory_store', label: 'Memory: exact batch edits',
    description: 'Treat maintaining durable memory as a normal part of every relevant task, not an operation requiring an explicit user request. After verifying lasting facts or changing configurations, update memory before finishing; do not store guesses, transient output, credentials, or secrets. This tool can CREATE a new Markdown file (operation=create, relative path and complete content; missing parent directories are created) OR REPLACE exact text in existing files (operation=replace, file_id, expected_revision, unique old_text, new_text). First memory_load each existing target file for its full current text and revision. A single batch may combine 1–30 creates and non-overlapping replaces atomically. For removal use memory_delete. Store changes the Git worktree but does NOT commit; use memory_commit when the semantic change is complete. On a write conflict nothing was saved: report it honestly. One session may write at a time.',
    parameters: Type.Object({ edits: Type.Array(Type.Union([
      Type.Object({ operation: Type.Literal('replace'), file_id: Type.String(), expected_revision: Type.String(), old_text: Type.String(), new_text: Type.String() }),
      Type.Object({ operation: Type.Literal('create'), path: Type.String({ description: 'New relative .md path; parent directories are created' }), content: Type.String() }),
    ])) }),
    async execute(_id, params, _signal, _update, ctx) {
      try { return result(ready().store(params, actorOf(ctx))); }
      catch (e) { return writeError(e, ctx); }
    },
  });
  pi.registerTool({
    name: 'memory_delete', label: 'Memory: delete a fully inspected file',
    description: 'Delete a memory file only after memory_load({file_id}) returned its COMPLETE current content in THIS session. You must pass the exact full content as expected_content, plus its file_id and expected_revision. Search excerpts are insufficient. The plugin verifies that this session fully read this exact revision, then checks the complete contents, Git status and single-writer ownership again before deleting. Empty parent directories are removed. This edit is not committed: call memory_commit when ready. At agent completion, the user receives an explicit warning and persistent editor reminder listing deleted files. Never hide the deletion from the user.',
    parameters: Type.Object({ file_id: Type.String(), expected_revision: Type.String(), expected_content: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) {
      try { return result(ready().delete(params, actorOf(ctx))); }
      catch (e) { return writeError(e, ctx); }
    },
  });
  pi.registerTool({
    name: 'memory_commit', label: 'Memory: commit completed changes',
    description: 'Commit this session’s pending memory edits as ONE meaningful semantic change. Supply your own accurate Git commit message; the plugin will never invent one. Commit only when the memory edit is complete. This tool rechecks HEAD, worktree, staged changes, and exact file versions; it refuses foreign or manually changed content. If pushOnCommit is configured, it pushes after a successful local commit. A push failure is reported as an error, but the LOCAL COMMIT ALREADY SUCCEEDED: do not retry memory_commit; repair the remote and push manually. A successful non-empty commit clears this session’s blocked-write reminder. If not ready, leave edits pending and tell the user.',
    parameters: Type.Object({ message: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) {
      try {
        const value = ready().commit(params, actorOf(ctx));
        memory!.setAlert(actorOf(ctx), false); render(ctx, memory);
        return result(value);
      } catch (e) {
        if (e instanceof Error && e.name === 'MemoryPushError') {
          try { memory!.setAlert(actorOf(ctx), false); render(ctx, memory); } catch {}
          ctx.ui.notify(e.message, 'error'); // Raw git push stderr, not a paraphrase.
          return { ...result({ error: 'Push failed after local commit', commit: (e as Error & { commit?: string }).commit, push_error: e.message }), isError: true };
        }
        return error(e);
      }
    },
  });
}
