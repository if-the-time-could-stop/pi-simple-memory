import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { initializeMemory, type Memory } from './core.mjs';

const widgetKey = 'pi-simple-memory-pending';
const actorOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionFile() ?? ctx.sessionManager.getSessionId();
function render(ctx: ExtensionContext, memory: Memory | null) {
  ctx.ui.setWidget(widgetKey, memory?.hasAlert(actorOf(ctx))
    ? ['⚠ Memory write was blocked in this session. Ask the agent to retry and commit, or use /memory-dismiss to hide this reminder.']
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
  pi.registerCommand('memory-dismiss', {
    description: 'Hide this session’s blocked-memory-write reminder (does not change the repository)',
    handler: async (_args, ctx) => {
      try { ready().setAlert(actorOf(ctx), false); render(ctx, memory); ctx.ui.notify('Memory reminder hidden; no memory was written.', 'info'); }
      catch (e) { ctx.ui.notify(e instanceof Error ? e.message : String(e), 'error'); }
    },
  });
  pi.registerTool({
    name: 'memory_load', label: 'Memory: search, read, or status',
    description: 'Read the durable, human-editable Git memory repository. Use query to find relevant files, then file_id to read the complete current text and revision before editing; status reports pending writes. Search excerpts are not authoritative. Uncommitted content may be incomplete. Use memory when a task involves local setup, paths, servers, deployments, or prior operating decisions.',
    parameters: Type.Object({ query: Type.Optional(Type.String()), file_id: Type.Optional(Type.String()), status: Type.Optional(Type.Boolean()) }),
    async execute(_id, params, _signal, _update, ctx) {
      try { return result(ready().load(params, actorOf(ctx))); } catch (e) { return error(e); }
    },
  });
  pi.registerTool({
    name: 'memory_store', label: 'Memory: exact batch edits',
    description: 'Treat maintaining durable memory as a normal part of every relevant task, not an operation requiring an explicit user request. After verifying lasting facts or changing configurations, update the corresponding memory before finishing; do not store guesses, transient output, credentials, or secrets. First memory_load each target file to obtain file_id, full text, and revision. Submit 1–30 exact replacements (old_text must occur once per file) and/or new Markdown files in one atomic batch. This changes the Git worktree but does NOT commit. On a write conflict, nothing is saved: report it honestly and do not claim to have remembered it. If you stored changes, use memory_commit when the semantic change is complete. The repository has one writer at a time.',
    parameters: Type.Object({ edits: Type.Array(Type.Union([
      Type.Object({ operation: Type.Literal('replace'), file_id: Type.String(), expected_revision: Type.String(), old_text: Type.String(), new_text: Type.String() }),
      Type.Object({ operation: Type.Literal('create'), path: Type.String({ description: 'Relative .md path within the memory repository' }), content: Type.String() }),
    ])) }),
    async execute(_id, params, _signal, _update, ctx) {
      try { return result(ready().store(params, actorOf(ctx))); }
      catch (e) {
        if (memory && e instanceof Error && /owned by another session|already dirty with unmanaged edits|operation is in progress/.test(e.message)) {
          try { memory.setAlert(actorOf(ctx), true); render(ctx, memory); } catch {}
        }
        return error(e);
      }
    },
  });
  pi.registerTool({
    name: 'memory_commit', label: 'Memory: commit completed changes',
    description: 'Commit this session’s pending memory edits as ONE meaningful semantic change. Supply your own accurate Git commit message; the plugin will never invent one. Commit only when the memory edit is complete. This tool rechecks HEAD, worktree, staged changes, and exact file versions; it refuses foreign or manually changed content. A successful non-empty commit clears this session’s blocked-write reminder. If not ready, leave edits pending and tell the user.',
    parameters: Type.Object({ message: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) {
      try {
        const value = ready().commit(params, actorOf(ctx));
        memory!.setAlert(actorOf(ctx), false); render(ctx, memory);
        return result(value);
      } catch (e) { return error(e); }
    },
  });
}
