/**
 * Disk cache of a traced flow, keyed by head SHA and merge-base.
 * A hit skips parsing. The caller still reports modelCalls: 0.
 */
import fs from 'node:fs';
import path from 'node:path';

export function flowCachePath(dir, headSha, mergeBase) {
  const head = String(headSha || 'none').replace(/[^a-f0-9]/gi, '').slice(0, 16) || 'none';
  const base = String(mergeBase || 'none').replace(/[^a-f0-9]/gi, '').slice(0, 16) || 'none';
  return path.join(dir, 'flow-cache', `${head}-${base}.json`);
}

export function readFlowCache(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object') return null;
    return body;
  } catch {
    return null;
  }
}

export function writeFlowCache(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const copy = { ...payload, cached: false };
  fs.writeFileSync(file, JSON.stringify(copy));
}
