import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Memory, initializeMemory } from '../src/core.mjs';
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-memory-push-'));
  const local = path.join(base, 'local'); const remote = path.join(base, 'remote.git');
  fs.mkdirSync(local); git(local, 'init', '-q'); git(local, 'config', 'user.name', 'Test'); git(local, 'config', 'user.email', 'test@example.com');
  fs.mkdirSync(path.join(local, 'machines'));
  fs.writeFileSync(path.join(local, 'machines/bc-1.md'), '辰星和苏见都在 bc-1 上。\n');
  git(local, 'add', '.'); git(local, 'commit', '-qm', 'Initial');
  git(base, 'init', '--bare', '-q', remote); git(local, 'remote', 'add', 'origin', remote); git(local, 'push', '-u', 'origin', 'HEAD');
  return { base, local, remote, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
test('multiword query finds ranked partial matches; recorded names were not missing', () => {
  const f = fixture(); try {
    const m = new Memory(f.local);
    const result = m.load({ query: 'bc-1 辰星 SSH server memory plugin' }, 'A');
    assert.equal(result.hits[0].path, 'machines/bc-1.md');
    assert.ok(result.hits[0].matched_terms.includes('辰星'));
    assert.equal(m.load({ query: '苏见' }, 'A').hits.length, 1);
    assert.equal(m.load({ query: 'completely-absent-token' }, 'A').hits.length, 0);
  } finally { f.cleanup(); }
});
test('optional push follows commit, and failure reports raw stderr without undoing local commit', () => {
  const f = fixture(); try {
    const m = new Memory(f.local, { pushOnCommit: true });
    m.store({ edits: [{ operation: 'create', path: 'machines/new.md', content: '# new' }] }, 'A');
    const succeeded = m.commit({ message: 'docs: add note' }, 'A');
    assert.equal(succeeded.pushed, true);
    const branch = git(f.local, 'branch', '--show-current');
    assert.equal(git(f.remote, 'rev-parse', `refs/heads/${branch}`), succeeded.commit);
    git(f.local, 'remote', 'set-url', 'origin', path.join(f.base, 'nonexistent.git'));
    m.store({ edits: [{ operation: 'create', path: 'machines/more.md', content: '# more' }] }, 'A');
    let failure;
    try { m.commit({ message: 'docs: add another note' }, 'A'); } catch (e) { failure = e; }
    assert.equal(failure?.name, 'MemoryPushError');
    assert.match(failure.message, /does not appear to be a git repository/);
    assert.equal(failure.commit, git(f.local, 'rev-parse', 'HEAD'));
    assert.equal(git(f.local, 'status', '--porcelain'), '');
    assert.equal(m.load({ status: true }, 'A').pending_own, false);
    git(f.local, 'remote', 'set-url', 'origin', f.remote);
    git(f.local, 'push');
    assert.equal(git(f.remote, 'rev-parse', `refs/heads/${branch}`), failure.commit);
  } finally { f.cleanup(); }
});
test('pushOnCommit config is optional, validated, and defaults off', () => {
  const f = fixture(); try {
    const config = path.join(f.base, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ repository: f.local, pushOnCommit: true }));
    assert.equal(initializeMemory(config).memory.pushOnCommit, true);
    fs.writeFileSync(config, JSON.stringify({ repository: f.local, pushOnCommit: 'yes' }));
    assert.throws(() => initializeMemory(config), /Invalid config/);
    fs.writeFileSync(config, JSON.stringify({ repository: f.local }));
    assert.equal(initializeMemory(config).memory.pushOnCommit, false);
  } finally { f.cleanup(); }
});
