import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Memory } from '../src/core.mjs';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-memory-delete-'));
  git(root, 'init', '-q'); git(root, 'config', 'user.name', 'Test'); git(root, 'config', 'user.email', 'test@example.com');
  fs.mkdirSync(path.join(root, 'nested', 'leaf'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nested/leaf/old.md'), '# Old\nImportant details\n');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'Initial');
  return { root, memory: new Memory(root), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
test('deletion requires full read by same actor, exact content and revision; prunes empty directories', () => {
  const f = fixture(); try {
    const hit = f.memory.load({ query: 'Old' }, 'A').hits[0];
    const doc = f.memory.load({ file_id: hit.file_id }, 'A');
    assert.throws(() => f.memory.delete({ file_id: hit.file_id, expected_revision: doc.revision, expected_content: doc.content }, 'B'), /full-file memory_load/);
    assert.throws(() => f.memory.delete({ file_id: hit.file_id, expected_revision: doc.revision, expected_content: '# Old\n' }, 'A'), /content or revision/);
    assert.ok(fs.existsSync(path.join(f.root, hit.path)));
    const deleted = f.memory.delete({ file_id: hit.file_id, expected_revision: doc.revision, expected_content: doc.content }, 'A');
    assert.equal(deleted.deleted.path, hit.path);
    assert.equal(fs.existsSync(path.join(f.root, 'nested')), false);
    assert.equal(f.memory.load({ status: true }, 'A').files[0].deleted, true);
    assert.equal(f.memory.pendingDeletions('A').notified, false);
    f.memory.markDeletionsNotified('A');
    assert.equal(f.memory.pendingDeletions('A').notified, true);
    assert.throws(() => f.memory.store({ edits: [{ operation: 'create', path: hit.path, content: 'Replacement' }] }, 'B'), /another session/);
    const committed = f.memory.commit({ message: 'docs: remove obsolete memory' }, 'A');
    assert.deepEqual(committed.files, [hit.path]);
    assert.equal(git(f.root, 'status', '--porcelain'), '');
    assert.equal(git(f.root, 'ls-files'), '');
    assert.ok(f.memory.pendingDeletions('A'), 'notification persists through commit');
    f.memory.acknowledgeDeletions('A');
    assert.equal(f.memory.pendingDeletions('A'), null);
  } finally { f.cleanup(); }
});
test('pending delete coexists with new and later edits in same single-writer transaction', () => {
  const f = fixture(); try {
    const doc = f.memory.load({ file_id: f.memory.load({ query: 'Old' }, 'A').hits[0].file_id }, 'A');
    f.memory.store({ edits: [{ operation: 'create', path: 'nested/new.md', content: '# New\n' }] }, 'A');
    f.memory.delete({ file_id: doc.file_id, expected_revision: doc.revision, expected_content: doc.content }, 'A');
    const fresh = f.memory.load({ file_id: f.memory.load({ query: 'New' }, 'A').hits[0].file_id }, 'A');
    f.memory.store({ edits: [{ operation: 'replace', file_id: fresh.file_id, expected_revision: fresh.revision, old_text: '# New', new_text: '# Updated' }] }, 'A');
    assert.deepEqual(f.memory.load({ status: true }, 'A').files.map(f => f.deleted), [true, false]);
    f.memory.commit({ message: 'docs: replace obsolete note' }, 'A');
    assert.equal(git(f.root, 'status', '--porcelain'), '');
    assert.equal(git(f.root, 'ls-files'), 'nested/new.md');
    assert.equal(fs.readFileSync(path.join(f.root, 'nested/new.md'), 'utf8'), '# Updated\n');
  } finally { f.cleanup(); }
});
test('store atomically combines a new file and an edit; Unicode filename can be deleted', () => {
  const f = fixture(); try {
    const doc = f.memory.load({ file_id: f.memory.load({ query: 'Old' }, 'A').hits[0].file_id }, 'A');
    f.memory.store({ edits: [
      { operation: 'create', path: '记录/说明.md', content: '# 说明\n' },
      { operation: 'replace', file_id: doc.file_id, expected_revision: doc.revision, old_text: '# Old', new_text: '# Updated' },
    ] }, 'A');
    f.memory.commit({ message: 'docs: add memory and update index' }, 'A');
    const created = f.memory.load({ file_id: f.memory.load({ query: '说明' }, 'A').hits[0].file_id }, 'A');
    f.memory.delete({ file_id: created.file_id, expected_revision: created.revision, expected_content: created.content }, 'A');
    assert.equal(fs.existsSync(path.join(f.root, '记录')), false);
    f.memory.commit({ message: 'docs: remove old note' }, 'A');
    assert.equal(git(f.root, 'status', '--porcelain'), '');
  } finally { f.cleanup(); }
});
test('deletion refuses a stale or uncommitted file without changing worktree', () => {
  const f = fixture(); try {
    const doc = f.memory.load({ file_id: f.memory.load({ query: 'Old' }, 'A').hits[0].file_id }, 'A');
    fs.writeFileSync(path.join(f.root, 'nested/leaf/old.md'), '# Changed\n');
    assert.throws(() => f.memory.delete({ file_id: doc.file_id, expected_revision: doc.revision, expected_content: doc.content }, 'A'), /already dirty/);
    assert.equal(fs.readFileSync(path.join(f.root, 'nested/leaf/old.md'), 'utf8'), '# Changed\n');
    git(f.root, 'restore', '.');
    f.memory.store({ edits: [{ operation: 'create', path: 'new.md', content: '# Created\n' }] }, 'A');
    const created = f.memory.load({ file_id: f.memory.load({ query: 'Created' }, 'A').hits[0].file_id }, 'A');
    assert.throws(() => f.memory.delete({ file_id: created.file_id, expected_revision: created.revision, expected_content: created.content }, 'A'), /uncommitted new file/);
    assert.ok(fs.existsSync(path.join(f.root, 'new.md')));
  } finally { f.cleanup(); }
});
