import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');
const idFor = (relative) => `f_${hash(relative).slice(0,24)}`;
const revision = (bytes) => `sha256:${hash(bytes)}`;
const failure = (message) => { throw new Error(message); };
function git(root, args) {
  try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd(); }
  catch (e) { failure(`Git operation failed: ${String(e.stderr || e.message).trim()}`); }
}
function writeAtomic(file, bytes) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try { fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, file); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function jsonFile(file) { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; }
function safePath(root, relative) {
  if (typeof relative !== 'string' || !relative.endsWith('.md') || relative.startsWith('.') || relative.includes('\\') || relative.split('/').some(p => !p || p === '.' || p === '..' || p.startsWith('.'))) failure('Invalid memory Markdown path');
  const abs = path.resolve(root, relative);
  if (!abs.startsWith(root + path.sep)) failure('Path outside memory repository');
  let p = root;
  for (const part of relative.split('/')) {
    p = path.join(p, part);
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) failure('Symlinks are not supported in memory paths');
  }
  return abs;
}
function listMarkdown(root, dir = root) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listMarkdown(root, absolute));
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(path.relative(root, absolute).split(path.sep).join('/'));
  }
  return files.sort();
}
export class Memory {
  constructor(repository) {
    this.root = fs.realpathSync(path.resolve(repository));
    if (git(this.root, ['rev-parse', '--show-toplevel']) !== this.root) failure('Memory repository must be its own Git worktree');
    git(this.root, ['rev-parse', 'HEAD']); // Require an initial commit.
    this.gitdir = path.resolve(this.root, git(this.root, ['rev-parse', '--git-dir']));
    this.ownerFile = path.join(this.gitdir, 'pi-simple-memory-owner.json');
    this.lockDir = path.join(this.gitdir, 'pi-simple-memory-mutex');
  }
  snapshot() { return { owner: jsonFile(this.ownerFile), head: git(this.root, ['rev-parse', 'HEAD']), dirty: git(this.root, ['status', '--porcelain=v1', '--untracked-files=all']) }; }
  withLock(fn) {
    try { fs.mkdirSync(this.lockDir); }
    catch (e) { if (e.code === 'EEXIST') failure('Another memory operation is in progress; retry later. If its process crashed, inspect the repository and remove the stale mutex manually.'); throw e; }
    try { return fn(); } finally { fs.rmdirSync(this.lockDir); }
  }
  resolve(id) { return listMarkdown(this.root).find(p => idFor(p) === id) ?? null; }
  load({ query, file_id, status = false }, actor) {
    const state = this.snapshot();
    const overview = { dirty: !!state.dirty, pending_own: state.owner?.actor === actor, pending_other: !!state.owner && state.owner.actor !== actor, unmanaged_changes: !!state.dirty && !state.owner, write_in_progress: fs.existsSync(this.lockDir) }; 
    if (status) return { ...overview, files: state.owner?.actor === actor ? state.owner.files.map(p => ({ file_id: idFor(p), path: p })) : [] };
    if (file_id) {
      const relative = this.resolve(file_id);
      if (!relative) failure('Unknown file_id; search again');
      const bytes = fs.readFileSync(safePath(this.root, relative));
      return { file_id, path: relative, revision: revision(bytes), content: bytes.toString('utf8'), warning: fs.existsSync(this.lockDir) ? 'A memory write is in progress; reread this file before relying on it.' : state.owner?.actor !== actor && state.owner?.files.includes(relative) ? 'This file contains another session’s uncommitted edits; its content may not yet be final.' : undefined, unmanaged_changes: overview.unmanaged_changes };
    }
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) failure('Supply query, file_id, or status');
    const hits = [];
    for (const relative of listMarkdown(this.root)) {
      const text = fs.readFileSync(safePath(this.root, relative), 'utf8');
      const idx = text.toLowerCase().indexOf(q);
      if (idx < 0 && !relative.toLowerCase().includes(q)) continue;
      hits.push({ file_id: idFor(relative), path: relative, excerpt: text.slice(Math.max(0, idx < 0 ? 0 : idx - 100), Math.min(text.length, (idx < 0 ? 0 : idx) + 300)), uncommitted: !!state.owner?.files.includes(relative) && state.owner.actor !== actor });
      if (hits.length >= 20) break;
    }
    return { hits, ...overview };
  }
  store({ edits }, actor) {
    return this.withLock(() => {
      if (!Array.isArray(edits) || !edits.length || edits.length > 30) failure('Provide 1–30 exact edits');
      const state = this.snapshot();
      if (state.owner && state.owner.actor !== actor) failure('Memory repository has uncommitted edits owned by another session. Nothing was written. Retry after they are committed or manually resolved.');
      if (state.owner && state.owner.head !== state.head) failure('HEAD changed since the pending memory edits; inspect the repository manually.');
      if (!state.owner && state.dirty) failure('Memory repository is already dirty with unmanaged edits. Nothing was written; inspect and clean it first.');
      if (state.owner) {
        if (git(this.root, ['diff', '--cached', '--name-only'])) failure('Index has externally staged changes; inspect manually');
        const names = git(this.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean).map(e => e.slice(3));
        if (names.some(p => !state.owner.files.includes(p)) || state.owner.files.some(p => !names.includes(p))) failure('Worktree has changes outside pending memory edits; inspect manually');
      }
      const plans = new Map();
      for (const edit of edits) {
        if (!edit || !['replace', 'create'].includes(edit.operation)) failure('Supported operations: replace, create');
        let relative;
        if (edit.operation === 'create') {
          relative = edit.path;
          safePath(this.root, relative);
          if (this.resolve(idFor(relative))) failure(`File already exists: ${relative}`);
          if (typeof edit.content !== 'string' || !edit.content.trim()) failure('Create requires non-empty content');
          if (plans.has(relative)) failure('Only one create per path is permitted');
          plans.set(relative, { original: null, text: edit.content, expected: null, replacements: [] });
        } else {
          relative = this.resolve(edit.file_id);
          if (!relative) failure('Unknown file_id; reload before editing');
          if (typeof edit.expected_revision !== 'string' || typeof edit.old_text !== 'string' || !edit.old_text || typeof edit.new_text !== 'string') failure('Replace requires expected_revision, non-empty old_text and new_text');
          let plan = plans.get(relative);
          if (!plan) {
            const original = fs.readFileSync(safePath(this.root, relative));
            plan = { original, text: original.toString('utf8'), expected: edit.expected_revision, replacements: [] };
            plans.set(relative, plan);
          }
          if (plan.original === null || plan.expected !== edit.expected_revision || revision(plan.original) !== edit.expected_revision) failure(`Stale revision for ${relative}; reload before editing`);
          const first = plan.text.indexOf(edit.old_text);
          if (first < 0 || plan.text.indexOf(edit.old_text, first + 1) >= 0) failure(`old_text must occur exactly once in ${relative}`);
          const end = first + edit.old_text.length;
          if (plan.replacements.some(r => first < r.end && r.start < end)) failure(`Overlapping replacements in ${relative}`);
          plan.replacements.push({ start: first, end, newText: edit.new_text });
        }
      }
      for (const plan of plans.values()) {
        for (const r of plan.replacements.sort((a, b) => b.start - a.start)) plan.text = plan.text.slice(0, r.start) + r.newText + plan.text.slice(r.end);
      }
      const changed = [...plans].filter(([, p]) => p.original === null || p.text !== p.original.toString('utf8'));
      if (!changed.length) failure('No changes to store');
      for (const [relative, plan] of changed) {
        if (Buffer.byteLength(plan.text) > 1024 * 1024) failure(`File exceeds 1 MiB: ${relative}`);
        if (plan.original !== null && revision(fs.readFileSync(safePath(this.root, relative))) !== revision(plan.original)) failure('File changed during validation; reload');
      }
      if (state.owner) {
        if (state.dirty !== git(this.root, ['status', '--porcelain=v1', '--untracked-files=all'])) failure('Worktree changed during validation');
        for (const [relative, digest] of Object.entries(state.owner.revisions)) {
          if (!fs.existsSync(safePath(this.root, relative)) || revision(fs.readFileSync(safePath(this.root, relative))) !== digest) failure('Pending memory file changed outside the plugin; inspect manually');
        }
      }
      const written = [];
      let ownerUpdated = false;
      try {
        for (const [relative, plan] of changed) {
          const absolute = safePath(this.root, relative);
          fs.mkdirSync(path.dirname(absolute), { recursive: true });
          writeAtomic(absolute, Buffer.from(plan.text, 'utf8'));
          written.push([absolute, plan.original]);
        }
        const files = [...new Set([...(state.owner?.files ?? []), ...changed.map(([p]) => p)])].sort();
        const revisions = Object.fromEntries(files.map(p => [p, revision(fs.readFileSync(safePath(this.root, p)))]));
        writeAtomic(this.ownerFile, JSON.stringify({ actor, head: state.head, files, revisions }, null, 2));
        ownerUpdated = true;
        return { stored: changed.map(([p, plan]) => ({ file_id: idFor(p), path: p, revision: revision(Buffer.from(plan.text)) })), pending_commit: true, diff: git(this.root, ['diff', '--no-ext-diff', '--', ...files]) + (changed.some(([, p]) => p.original === null) ? '\nNew files are not shown by git diff until committed; inspect with memory_load.' : '') };
      } catch (error) {
        if (ownerUpdated) {
          if (state.owner) writeAtomic(this.ownerFile, JSON.stringify(state.owner, null, 2));
          else fs.unlinkSync(this.ownerFile);
        }
        for (const [absolute, original] of written.reverse()) {
          if (original === null) fs.unlinkSync(absolute); else writeAtomic(absolute, original);
        }
        throw error;
      }
    });
  }
  commit({ message }, actor) {
    return this.withLock(() => {
      if (typeof message !== 'string' || !message.trim() || message.length > 300 || message.includes('\0')) failure('Provide a meaningful commit message (1–300 characters)');
      const state = this.snapshot();
      if (!state.owner || state.owner.actor !== actor) failure('This session has no pending memory edits to commit');
      if (state.head !== state.owner.head) failure('HEAD has changed; inspect and resolve manually');
      if (!state.dirty) failure('No worktree changes to commit; inspect owner metadata manually');
      // No staged changes, external files, or manual changes to owned files are allowed.
      if (git(this.root, ['diff', '--cached', '--name-only']) !== '') failure('Index contains staged changes; inspect manually');
      const changed = git(this.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
      // -z output is binary; execFileSync with UTF-8 preserves NULs, trimEnd does not remove them.
      const entries = changed.split('\0').filter(Boolean);
      const names = entries.map(e => e.slice(3));
      if (names.some(p => !state.owner.files.includes(p)) || state.owner.files.some(p => !names.includes(p))) failure('Worktree includes unexpected or missing changes; inspect manually');
      for (const [relative, digest] of Object.entries(state.owner.revisions)) {
        if (!fs.existsSync(safePath(this.root, relative)) || revision(fs.readFileSync(safePath(this.root, relative))) !== digest) failure('Owned memory file changed outside plugin; inspect manually');
      }
      git(this.root, ['add', '--', ...state.owner.files]);
      try { git(this.root, ['commit', '-m', message]); }
      catch (error) { try { git(this.root, ['reset', '--quiet', '--mixed', 'HEAD']); } catch {} throw error; }
      const commit = git(this.root, ['rev-parse', 'HEAD']);
      fs.unlinkSync(this.ownerFile);
      return { commit, message, files: state.owner.files };
    });
  }
  alertFile(actor) { return path.join(this.gitdir, `pi-simple-memory-alert-${hash(actor).slice(0,24)}.json`); }
  hasAlert(actor) { return !!jsonFile(this.alertFile(actor)); }
  setAlert(actor, on) { if (on) writeAtomic(this.alertFile(actor), JSON.stringify({ blocked: true })); else if (fs.existsSync(this.alertFile(actor))) fs.unlinkSync(this.alertFile(actor)); }
}
export function expandHome(value) { return value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value; }
export const agentDir = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi/agent');
export const defaultRepository = () => path.join(agentDir(), 'memory-repo');
export const defaultConfigPath = () => path.join(agentDir(), 'pi-simple-memory.json');
const pathError = (detail) => failure(`Memory repository path may be incorrect (记忆库路径可能设置不正确): ${detail}`);

/** Called at Pi session startup. Never initialize a non-empty, non-Git directory. */
export function initializeMemory(configPath = defaultConfigPath()) {
  let data;
  try { data = jsonFile(configPath); }
  catch (e) { pathError(`Cannot read config ${configPath}: ${e.message}`); }
  if (data !== null && (typeof data !== 'object' || Array.isArray(data) || typeof data.repository !== 'string' || !data.repository.trim())) {
    pathError(`Invalid config ${configPath}; expected {"repository":"~/path/to/repo"}`);
  }
  const configured = data !== null;
  const target = path.resolve(expandHome(configured ? data.repository : defaultRepository()));
  let exists = false;
  try { fs.lstatSync(target); exists = true; }
  catch (e) { if (e.code !== 'ENOENT') pathError(`${target}: ${e.message}`); }
  if (exists) {
    try { if (!fs.statSync(target).isDirectory()) pathError(`${target} is a file, not a directory`); }
    catch (e) { if (e.message?.includes('记忆库路径可能设置不正确')) throw e; pathError(`${target}: ${e.message}`); }
  }
  let initialize = !exists;
  if (exists) {
    let entries;
    try { entries = fs.readdirSync(target); }
    catch (e) { pathError(`Cannot inspect ${target}: ${e.message}`); }
    initialize = entries.length === 0;
    if (!initialize) {
      let top;
      try { top = git(target, ['rev-parse', '--show-toplevel']); }
      catch { pathError(`${target} is non-empty and is not a Git repository`); }
      if (fs.realpathSync(top) !== fs.realpathSync(target)) pathError(`${target} is not the root of its own Git repository`);
      try { git(target, ['rev-parse', 'HEAD']); }
      catch { pathError(`${target} is a Git repository without an initial commit; initialize it manually`); }
    }
  }
  if (initialize) {
    try {
      if (!exists) fs.mkdirSync(target, { recursive: true });
      git(target, ['init', '-b', 'main']);
      git(target, ['-c', 'user.name=pi-simple-memory', '-c', 'user.email=pi-simple-memory@localhost', 'commit', '--allow-empty', '-m', 'Initialize memory repository']);
    } catch (e) { pathError(`Could not initialize ${target}: ${e.message}`); }
  }
  try { return { memory: new Memory(target), initialized: initialize, repository: target, configured }; }
  catch (e) { pathError(`${target}: ${e.message}`); }
}
