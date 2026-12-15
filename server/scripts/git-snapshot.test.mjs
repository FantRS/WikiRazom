import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changes, snapshot } from './git-snapshot.mjs';

function repoWithFiles(files) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'git-snapshot-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  try {
    git('init', '-q');
    git('config', 'user.email', 'snapshot-test@example.invalid');
    git('config', 'user.name', 'Snapshot Test');
    for (const [name, value] of Object.entries(files)) {
      const target = path.join(repo, name);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, value);
    }
    git('add', '-A');
    git('commit', '-qm', 'fixture');
  } catch (error) {
    rmSync(repo, { recursive: true, force: true });
    throw error;
  }
  return { repo, git, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

test('snapshot returns sorted source paths and blob ids, excluding data and secrets', () => {
  const fixture = repoWithFiles({
    'z.ts': 'export const z = 1;\n',
    'src/Привіт.tsx': 'export default 1;\n',
    'README.md': '# Wiki\n',
    '.env': 'secret',
    'server/data/dump.sql': 'private',
    'dist/app.js': 'built',
    'vendor/lib/index.js': 'vendor',
    'patches/change.patch': 'diff',
    'image.png': 'bytes',
  });
  try {
    const result = snapshot(fixture.repo);
    assert.match(result.commit, /^[0-9a-f]{40,64}$/);
    assert.deepEqual(result.files.map((file) => file.path), ['README.md', 'src/Привіт.tsx', 'z.ts']);
    assert.ok(result.files.every((file) => /^[0-9a-f]{40,64}$/.test(file.oid)));
  } finally { fixture.cleanup(); }
});

test('snapshot excludes symlinks', () => {
  const fixture = repoWithFiles({ 'real.ts': 'export {};\n' });
  try {
    symlinkSync(path.join(fixture.repo, 'real.ts'), path.join(fixture.repo, 'linked.ts'));
    fixture.git('add', 'linked.ts');
    fixture.git('commit', '-qm', 'symlink');
    assert.deepEqual(snapshot(fixture.repo).files.map((file) => file.path), ['real.ts']);
  } finally { fixture.cleanup(); }
});

test('changes reports sorted additions, removals, and oid changes', () => {
  assert.deepEqual(changes(
    { files: [{ path: 'same.ts', oid: '1' }, { path: 'gone.ts', oid: '2' }] },
    { files: [{ path: 'same.ts', oid: '3' }, { path: 'new.ts', oid: '4' }] },
  ), { added: ['new.ts'], removed: ['gone.ts'], changed: ['same.ts'] });
});
