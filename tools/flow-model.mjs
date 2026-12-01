/**
 * Build a flow view for one repo.
 * Head sources come from disk. The base call graph reuses unchanged files
 * and reads merge-base blobs for everything the diff touches.
 * `resolveMergeBase` is the swap point for the compare-base helper: if
 * git-changes exports `gitMergeBase`, that wins.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as gitChanges from './git-changes.mjs';
import { parseSources } from './languages.mjs';
import { derivePathView, matchGlob, parseCodevizYaml } from './paths.mjs';
import { applyPathSummaries } from './flow-summary.mjs';
import { listRepoSources } from './extract-graph.mjs';

const summaryStore = new Map();

function git(cwd, args) {
  try {
    let out = execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (out.endsWith('\n')) out = out.slice(0, -1);
    return out;
  } catch {
    return null;
  }
}

/**
 * Merge-base of `baseRev` and HEAD. Prefer a helper from the compare-base
 * change when that export exists, so this file does not grow a second policy.
 */
export function resolveMergeBase(cwd, baseRev) {
  if (!cwd || !baseRev) return null;
  if (typeof gitChanges.gitMergeBase === 'function') {
    return gitChanges.gitMergeBase(cwd, baseRev) || null;
  }
  const rev = gitChanges.resolveRev?.(cwd, baseRev) || baseRev;
  return git(cwd, ['merge-base', rev, 'HEAD']);
}

function readHead(root) {
  const modules = [];
  for (const source of listRepoSources(root)) {
    try {
      modules.push({ file: source.file, source: fs.readFileSync(source.abs, 'utf8') });
    } catch { /* unreadable file */ }
  }
  return modules;
}

function loadConfig(root) {
  try {
    const file = path.join(root, '.codeviz.yml');
    return parseCodevizYaml(fs.readFileSync(file, 'utf8'));
  } catch {
    return { ignore: [], entries: [], topics: {} };
  }
}

function ignored(file, config) {
  return (config.ignore || []).some((pattern) => matchGlob(file, pattern));
}

function moduleId(modules, diffPath) {
  const norm = String(diffPath || '').replace(/\\/g, '/');
  const hit = modules.find((mod) => mod.file === norm || mod.file.endsWith(`/${norm}`));
  return hit?.file || norm;
}

function showBlob(cwd, rev, filePath) {
  if (!cwd || !rev || !filePath) return null;
  return git(cwd, ['show', `${rev}:${filePath}`]);
}

/**
 * @param {{
 *   root: string,
 *   changes?: object[],
 *   baseRev?: string|null,
 *   mergeBase?: string|null,
 *   baseLabel?: string|null,
 *   headSha?: string|null,
 *   baseSha?: string|null,
 * }} input
 */
export function buildFlowView(input) {
  const root = input.root;
  const config = loadConfig(root);
  const mergeBase = input.mergeBase || resolveMergeBase(root, input.baseRev);
  const headModules = readHead(root).filter((mod) => !ignored(mod.file, config));
  const diffText = mergeBase ? (git(root, ['diff', '-U3', mergeBase]) || '') : '';
  const nameStatus = mergeBase ? (git(root, ['diff', '--name-status', '--no-renames', mergeBase]) || '') : '';

  const statusById = new Map();
  const baseSource = new Map();
  const deleted = [];
  for (const line of nameStatus.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = (parts[0] || '').replace(/\d+$/, '').slice(0, 1);
    const filePath = (parts[parts.length - 1] || '').replace(/\\/g, '/');
    if (!filePath || ignored(filePath, config)) continue;
    const id = moduleId(headModules, filePath);
    if (ignored(id, config)) continue;
    statusById.set(id, status);
    if (status === 'D') {
      const blob = showBlob(root, mergeBase, filePath);
      if (blob != null) deleted.push({ file: id, source: blob });
      continue;
    }
    if (status === 'A') continue;
    const blob = showBlob(root, mergeBase, filePath);
    if (blob != null) baseSource.set(id, blob);
  }

  const baseModules = [];
  for (const mod of headModules) {
    const status = statusById.get(mod.file);
    if (status === 'A') continue;
    if (status && baseSource.has(mod.file)) {
      baseModules.push({ file: mod.file, source: baseSource.get(mod.file) });
      continue;
    }
    if (!status) baseModules.push(mod);
  }
  for (const mod of deleted) baseModules.push(mod);

  const head = parseSources(headModules);
  const base = parseSources(baseModules);
  const view = derivePathView({
    headFns: head.functions,
    baseFns: base.functions,
    headCalls: head.calls,
    baseCalls: base.calls,
    diffText,
    config,
  });
  applyPathSummaries(view, input.headSha || '', {}, summaryStore);
  const headSha = input.headSha || null;
  return {
    ...view,
    baseLabel: input.baseLabel || null,
    headSha,
    headShort: headSha ? String(headSha).slice(0, 8) : null,
    mergeBase: mergeBase || null,
    baseSha: mergeBase || input.baseSha || null,
    cached: false,
    traced: true,
  };
}
