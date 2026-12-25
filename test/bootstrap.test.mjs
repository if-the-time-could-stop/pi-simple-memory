import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initializeMemory } from '../src/core.mjs';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function sandbox(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-memory-bootstrap-'));
  const config = path.join(root, 'config.json');
  const configure = (repository) => fs.writeFileSync(config, JSON.stringify({ repository }));
  try { fn({ root, config, configure }); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('missing path is initialized and an empty initial commit exists', () => sandbox(({ root, config, configure }) => {
  const target = path.join(root, 'nested', 'memory'); configure(target);
  const first = initializeMemory(config);
  assert.equal(first.initialized, true);
  assert.equal(first.repository, target);
  assert.equal(git(target, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(git(target, 'status', '--porcelain'), '');
  assert.equal(initializeMemory(config).initialized, false);
  assert.deepEqual(first.memory.load({ query: 'anything' }, 'A').hits, []);
}));
test('existing empty directory is initialized; nonempty non-Git directory and file are refused without modification', () => sandbox(({ root, config, configure }) => {
  const empty = path.join(root, 'empty'); fs.mkdirSync(empty); configure(empty);
  assert.equal(initializeMemory(config).initialized, true);
  const nonGit = path.join(root, 'not-git'); fs.mkdirSync(nonGit); fs.writeFileSync(path.join(nonGit, 'notes.md'), 'keep me'); configure(nonGit);
  assert.throws(() => initializeMemory(config), /记忆库路径可能设置不正确.*non-empty/);
  assert.deepEqual(fs.readdirSync(nonGit), ['notes.md']);
  const file = path.join(root, 'file'); fs.writeFileSync(file, 'keep me'); configure(file);
  assert.throws(() => initializeMemory(config), /记忆库路径可能设置不正确.*file/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep me');
}));
test('default path when config is missing and invalid config is not treated as default', () => sandbox(({ root, config }) => {
  const agentDir = path.join(root, 'agent'); fs.mkdirSync(agentDir);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const first = initializeMemory();
    assert.equal(first.repository, path.join(agentDir, 'memory-repo'));
    assert.equal(first.configured, false);
    fs.writeFileSync(config, '{"repository":42}');
    assert.throws(() => initializeMemory(config), /记忆库路径可能设置不正确.*Invalid config/);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
}));
test('nonempty nested directory in another Git repo and unborn Git repo are refused', () => sandbox(({ root, config, configure }) => {
  const parent = path.join(root, 'parent'); fs.mkdirSync(parent); git(parent, 'init', '-q');
  const nested = path.join(parent, 'nested'); fs.mkdirSync(nested); fs.writeFileSync(path.join(nested, 'notes.md'), 'keep');
  configure(nested);
  assert.throws(() => initializeMemory(config), /记忆库路径可能设置不正确.*not the root/);
  const unborn = path.join(root, 'unborn'); fs.mkdirSync(unborn); git(unborn, 'init', '-q');
  configure(unborn);
  assert.throws(() => initializeMemory(config), /记忆库路径可能设置不正确.*without an initial commit/);
}));
test('existing nonempty Git repo with initial commit is preserved', () => sandbox(({ root, config, configure }) => {
  const target = path.join(root, 'existing'); fs.mkdirSync(target); git(target, 'init', '-q');
  git(target, 'config', 'user.name', 'Test'); git(target, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(target, 'notes.md'), '# Existing'); git(target, 'add', '.'); git(target, 'commit', '-qm', 'Existing');
  const head = git(target, 'rev-parse', 'HEAD'); configure(target);
  assert.equal(initializeMemory(config).initialized, false);
  assert.equal(git(target, 'rev-parse', 'HEAD'), head);
  assert.equal(fs.readFileSync(path.join(target, 'notes.md'), 'utf8'), '# Existing');
}));
