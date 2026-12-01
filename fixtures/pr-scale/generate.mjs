#!/usr/bin/env node
/**
 * Stand-in for novelaweddings/backend PR #1116 when that private repo
 * cannot be cloned. A large tree, then a branch that changes 9 files
 * by +953 −144 against main.
 *
 * Usage: node fixtures/pr-scale/generate.mjs [dest]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dest = path.resolve(process.argv[2] || '/tmp/code-explorer-pr-scale');
const folders = [
  ['agents', 220],
  ['services', 180],
  ['api', 160],
  ['lib', 160],
  ['controllers', 140],
  ['presenters', 120],
  ['prisma', 100],
  ['jobs', 80],
];

function git(args) {
  execFileSync('git', args, { cwd: dest, stdio: 'ignore' });
}

function write(rel, body) {
  const abs = path.join(dest, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function lines(tag, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(`${tag} ${i}`);
  return `${out.join('\n')}\n`;
}

if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
git(['init', '-b', 'main']);
git(['config', 'user.email', 'fixture@example.com']);
git(['config', 'user.name', 'Fixture']);

const files = [];
for (const [folder, count] of folders) {
  const buckets = ['inbound', 'outbound', 'shared', 'internal'];
  for (let i = 0; i < count; i++) {
    const bucket = buckets[i % buckets.length];
    const rel = `${folder}/${bucket}/file${String(i).padStart(3, '0')}.js`;
    const dep = files.length ? files[files.length - 1] : null;
    let importLine = '';
    if (dep) {
      let spec = path.posix.relative(path.posix.dirname(rel), dep);
      if (!spec.startsWith('.')) spec = `./${spec}`;
      importLine = `import { tag as up } from '${spec}';\n`;
    }
    write(rel, `${importLine}export function tag() { return '${rel}'; }\n`);
    files.push(rel);
  }
}
write('src/keep/neighbor.js', 'export function neighbor() { return "steady"; }\n');

const changed = Array.from({ length: 9 }, (_, i) => `src/pr/file${i}.js`);
// 9 files × 16 base lines = 144 deletions. Head lines sum to 953.
const headLines = [106, 106, 106, 106, 106, 106, 106, 106, 105];
changed.forEach((rel) => {
  write(rel, lines(`base ${rel}`, 16));
});
git(['add', '-A']);
git(['commit', '-m', 'base']);

git(['checkout', '-b', 'pr-1116-scale']);
changed.forEach((rel, index) => {
  const body = [
    "import { neighbor } from '../keep/neighbor.js';",
    ...Array.from({ length: headLines[index] - 1 }, (_, i) => `head ${rel} ${i}`),
  ];
  write(rel, `${body.join('\n')}\n`);
});
git(['add', '-A']);
git(['commit', '-m', 'nine file pull request']);

const numstat = execFileSync('git', ['diff', '--numstat', 'main...HEAD'], { cwd: dest, encoding: 'utf8' });
let filesChanged = 0;
let additions = 0;
let deletions = 0;
for (const line of numstat.split('\n')) {
  if (!line.trim()) continue;
  const [add, del] = line.split('\t');
  filesChanged += 1;
  additions += Number(add) || 0;
  deletions += Number(del) || 0;
}
const head = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: dest, encoding: 'utf8' }).trim();
const base = execFileSync('git', ['merge-base', 'main', 'HEAD'], { cwd: dest, encoding: 'utf8' }).trim();
console.log(JSON.stringify({
  dest,
  files: files.length + 1,
  changed: filesChanged,
  additions,
  deletions,
  head,
  mergeBase: base.slice(0, 8),
  note: 'Stand-in for novelaweddings/backend#1116. That private repo returned 404.',
}, null, 2));
