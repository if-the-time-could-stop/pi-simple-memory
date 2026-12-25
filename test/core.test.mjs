import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Memory } from '../src/core.mjs';
const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-simple-memory-'));
  run(dir, 'init', '-q'); run(dir, 'config', 'user.name', 'Test'); run(dir, 'config', 'user.email', 'test@example.com');
  fs.mkdirSync(path.join(dir, 'machines')); fs.writeFileSync(path.join(dir, 'machines/a.md'), 'A path: /old\nB path: /old\n');
  run(dir, 'add', '.'); run(dir, 'commit', '-qm', 'Initial memory');
  return { dir, memory: new Memory(dir), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
test('batch replaces are atomic, versioned, and require unique disjoint text', () => {
  const f = fixture(); try {
    const entry = f.memory.load({ query: 'path' }, 'A').hits[0];
    const doc = f.memory.load({ file_id: entry.file_id }, 'A');
    assert.throws(() => f.memory.store({ edits: [{ operation: 'replace', file_id: entry.file_id, expected_revision: doc.revision, old_text: '/old', new_text: '/new' }] }, 'A'), /exactly once/);
    assert.equal(fs.readFileSync(path.join(f.dir, 'machines/a.md'), 'utf8'), doc.content);
    const changes = [
      { operation: 'replace', file_id: entry.file_id, expected_revision: doc.revision, old_text: 'A path: /old', new_text: 'A path: /one' },
      { operation: 'replace', file_id: entry.file_id, expected_revision: doc.revision, old_text: 'B path: /old', new_text: 'B path: /two' },
    ];
    f.memory.store({ edits: changes }, 'A');
    assert.match(fs.readFileSync(path.join(f.dir, 'machines/a.md'), 'utf8'), /\/one\nB path: \/two/);
    assert.throws(() => f.memory.store({ edits: changes }, 'A'), /Stale revision/);
    assert.throws(() => f.memory.store({ edits: [{ ...changes[0], expected_revision: f.memory.load({ file_id: entry.file_id }, 'A').revision, old_text: 'A path: /one', new_text: 'A path: /three' }, { ...changes[1], expected_revision: f.memory.load({ file_id: entry.file_id }, 'A').revision, old_text: 'not present' }] }, 'A'), /exactly once/);
    assert.match(fs.readFileSync(path.join(f.dir, 'machines/a.md'), 'utf8'), /\/one/);
  } finally { f.cleanup(); }
});
test('one writer, read warning, explicit commit and no foreign files', () => {
  const f = fixture(); try {
    const d = f.memory.load({ file_id: f.memory.load({ query: 'path' }, 'A').hits[0].file_id }, 'A');
    f.memory.store({ edits: [{ operation: 'replace', file_id: d.file_id, expected_revision: d.revision, old_text: '/old\nB', new_text: '/new\nB' }] }, 'A');
    assert.match(f.memory.load({ file_id: d.file_id }, 'B').warning, /uncommitted/);
    assert.throws(() => f.memory.store({ edits: [{ operation: 'create', path: 'new.md', content: 'x' }] }, 'B'), /another session/);
    fs.writeFileSync(path.join(f.dir, 'alien.txt'), 'unrelated');
    assert.throws(() => f.memory.commit({ message: 'docs: update paths' }, 'A'), /unexpected/);
    fs.unlinkSync(path.join(f.dir, 'alien.txt'));
    const committed = f.memory.commit({ message: 'docs: update server path' }, 'A');
    assert.equal(committed.commit, run(f.dir, 'rev-parse', 'HEAD'));
    assert.equal(run(f.dir, 'status', '--porcelain'), '');
    assert.equal(f.memory.load({ status: true }, 'B').pending_other, false);
    f.memory.store({ edits: [{ operation: 'create', path: 'new.md', content: '# New\n' }] }, 'B');
    f.memory.commit({ message: 'docs: add new memory' }, 'B');
    assert.equal(run(f.dir, 'status', '--porcelain'), '');
  } finally { f.cleanup(); }
});
test('manual modification blocks commit and unmanaged dirt blocks first store', () => {
  const f = fixture(); try {
    fs.writeFileSync(path.join(f.dir, 'manual.md'), 'manual');
    assert.throws(() => f.memory.store({ edits: [{ operation: 'create', path: 'new.md', content: 'new' }] }, 'A'), /unmanaged/);
    fs.unlinkSync(path.join(f.dir, 'manual.md'));
    f.memory.store({ edits: [{ operation: 'create', path: 'new.md', content: 'new' }] }, 'A');
    fs.writeFileSync(path.join(f.dir, 'new.md'), 'user changed it');
    assert.throws(() => f.memory.commit({ message: 'docs: new' }, 'A'), /outside plugin/);
    assert.equal(run(f.dir, 'rev-list', '--count', 'HEAD'), '1');
  } finally { f.cleanup(); }
});
