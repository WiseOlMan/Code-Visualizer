#!/usr/bin/env node
/**
 * Reproduce a pull request whose local main is behind the real base.
 *
 * History:
 *   A  stale local main (a few files)
 *   P  branch point — main has moved on since A
 *   C  feature, the pull request (three files)
 *   M  main advanced again after the branch point
 *
 * Local `main` is left at A. A bare origin's `main` is M, and the
 * remote-tracking ref starts at A so a compare has to fetch.
 *
 * Usage: node fixtures/stale-base/generate.mjs [dest]
 * Prints before/after file counts. Before is a diff against stale local main.
 * After is merge-base(fresh base M, HEAD), which is what Compare-to-PR uses.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { collectGitChanges } from '../../tools/git-changes.mjs';
import { ensureBaseCommit } from '../../tools/pr-base.mjs';

const dest = path.resolve(process.argv[2] || '/tmp/code-explorer-stale-base');
const origin = `${dest}.git`;

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function write(rel, body) {
  const abs = path.join(dest, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function tally(changes) {
  const files = changes[0]?.files || [];
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions || 0;
    deletions += file.deletions || 0;
  }
  return {
    files: files.length,
    additions,
    deletions,
    paths: files.map((file) => file.path).sort(),
    baseSha: changes[0]?.baseSha || null,
  };
}

if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
if (fs.existsSync(origin)) fs.rmSync(origin, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });

git(dest, ['init', '-b', 'main']);
git(dest, ['config', 'user.email', 'fixture@example.com']);
git(dest, ['config', 'user.name', 'Fixture']);

for (let i = 0; i < 6; i++) {
  write(`src/base/file${i}.js`, `export function base${i}() { return ${i}; }\n`);
}
git(dest, ['add', '-A']);
git(dest, ['commit', '-m', 'stale main']);
const stale = git(dest, ['rev-parse', 'HEAD']);

for (let i = 0; i < 14; i++) {
  write(`src/landed/file${i}.js`, `export function landed${i}() {\n  return ${i};\n}\n`);
}
git(dest, ['add', '-A']);
git(dest, ['commit', '-m', 'main reached the branch point']);
const branchPoint = git(dest, ['rev-parse', 'HEAD']);

git(dest, ['checkout', '-b', 'feature']);
write('src/base/file0.js', 'export function base0() { return "edited"; }\nexport const flag = true;\n');
write('src/pr/added.js', 'export function added() {\n  return "pr";\n}\n');
write('src/pr/other.js', 'import { added } from "./added.js";\nexport function other() { return added(); }\n');
git(dest, ['add', '-A']);
git(dest, ['commit', '-m', 'pull request']);
const head = git(dest, ['rev-parse', 'HEAD']);

git(dest, ['checkout', 'main']);
for (let i = 0; i < 10; i++) {
  write(`src/after/file${i}.js`, `export function after${i}() {\n  return ${i};\n}\n`);
}
git(dest, ['add', '-A']);
git(dest, ['commit', '-m', 'main moved after the branch point']);
const advanced = git(dest, ['rev-parse', 'HEAD']);

execFileSync('git', ['clone', '--bare', dest, origin], { stdio: 'ignore' });
git(dest, ['remote', 'add', 'origin', origin]);
git(dest, ['checkout', 'feature']);
git(dest, ['branch', '-f', 'main', stale]);
git(dest, ['update-ref', 'refs/remotes/origin/main', stale]);

const pkgs = [{ root: dest, name: 'app', prefix: '' }];
const before = tally(collectGitChanges(pkgs, { base: 'main' }));
const twoDot = git(dest, ['diff', '--name-only', advanced, 'HEAD']).split('\n').filter(Boolean);
const fresh = await ensureBaseCommit(dest, { ref: 'main', sha: advanced });
const after = tally(collectGitChanges(pkgs, { base: 'main', baseSha: fresh.sha }));

const report = {
  dest,
  origin,
  shas: {
    staleLocalMain: stale,
    branchPoint,
    head,
    freshBase: advanced,
  },
  before: {
    describe: 'diff against stale local main (the bug)',
    ...before,
  },
  twoDotAgainstAdvancedMain: {
    describe: 'two-dot diff of the fresh base tip vs head (also wrong once main moves past the branch point)',
    files: twoDot.length,
  },
  after: {
    describe: 'merge-base(fresh base, head) vs head',
    fetched: fresh.ok,
    fetchedSha: fresh.sha,
    ...after,
  },
};

fs.writeFileSync(path.join(dest, '..', 'code-explorer-stale-base.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
