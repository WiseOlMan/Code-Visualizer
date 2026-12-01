/**
 * Paths from entry points to changed functions.
 * Pure: no git, no model. Forks compare the base call graph to the head one.
 */
import crypto from 'node:crypto';
import { bodyDiffCounts } from '../client/src/diffMark.js';
import { buildEdges, diffFunctions } from './flow.mjs';

const GROUP_LABEL = {
  http: 'HTTP route / webhook',
  queue: 'Queue job',
  cron: 'Cron',
  cli: 'CLI / chore',
  other: 'Other',
  test: 'Tests',
};

const WALK_KINDS = new Set(['call', 'queue', 'event']);

export function matchGlob(file, pattern) {
  const norm = String(file || '').replace(/\\/g, '/');
  const pat = String(pattern || '').replace(/\\/g, '/');
  let body = '';
  for (let i = 0; i < pat.length; i += 1) {
    if (pat[i] === '*' && pat[i + 1] === '*') {
      body += '.*';
      i += 1;
      continue;
    }
    if (pat[i] === '*') {
      body += '[^/]*';
      continue;
    }
    body += /[.+?^${}()|[\]\\]/.test(pat[i]) ? `\\${pat[i]}` : pat[i];
  }
  return new RegExp(`^${body}$`).test(norm);
}

export function parseCodevizYaml(text) {
  const config = { ignore: [], entries: [], topics: {} };
  let section = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const top = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (top && !/^\s/.test(line)) {
      section = top[1];
      const rest = unquote(top[2].trim());
      if (section === 'topics') continue;
      if (rest && (section === 'ignore' || section === 'entries')) config[section].push(rest);
      continue;
    }
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && (section === 'ignore' || section === 'entries')) {
      config[section].push(unquote(item[1].trim()));
      continue;
    }
    const pair = line.match(/^\s+([^:]+):\s*(.+)$/);
    if (pair && section === 'topics') {
      config.topics[unquote(pair[1].trim())] = unquote(pair[2].trim());
    }
  }
  return config;
}

function unquote(value) {
  return String(value || '').replace(/^['"]|['"]$/g, '').trim();
}

export function parseUnifiedDiff(diffText) {
  const files = [];
  let cur = null;
  let hunk = null;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = { path: null, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim().replace(/^b\//, '');
      if (p !== '/dev/null') cur.path = p;
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = line.slice(4).trim().replace(/^a\//, '');
      if (!cur.path && p !== '/dev/null') cur.path = p;
      continue;
    }
    const hm = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hm) {
      hunk = { oldStart: Number(hm[1]), newStart: Number(hm[2]), lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk || line.startsWith('\\')) continue;
    if (line.startsWith('+')) hunk.lines.push({ type: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) hunk.lines.push({ type: 'del', text: line.slice(1) });
    else if (line.startsWith(' ')) hunk.lines.push({ type: 'ctx', text: line.slice(1) });
  }
  return files.filter((file) => file.path);
}

function groupFns(fns) {
  const map = new Map();
  for (const fn of fns || []) {
    const list = map.get(fn.file) || [];
    list.push(fn);
    map.set(fn.file, list);
  }
  return map;
}

function lookupFns(map, diffPath) {
  if (map.has(diffPath)) return map.get(diffPath);
  for (const [key, list] of map) {
    if (key === diffPath || key.endsWith(`/${diffPath}`) || diffPath.endsWith(`/${key}`)) return list;
  }
  return null;
}

function innermost(fns, line) {
  if (!fns?.length) return null;
  let best = null;
  for (const fn of fns) {
    const end = fn.endLine || fn.line || 0;
    if (line < (fn.line || 0) || line > end) continue;
    if (!best || (end - fn.line) < ((best.endLine || best.line) - best.line)) best = fn;
  }
  return best;
}

/** +/- lines from a unified diff, attributed to head functions (adds) and base functions (removes). */
export function attributeUnifiedDiff(diffText, headFns, baseFns) {
  const stats = new Map();
  const head = groupFns(headFns);
  const base = groupFns(baseFns);
  const bump = (id, field, line) => {
    if (!id) return;
    const row = stats.get(id) || { adds: 0, dels: 0, lines: [] };
    if (field) row[field] += 1;
    if (line && row.lines.length < 48) row.lines.push(line);
    stats.set(id, row);
  };
  for (const file of parseUnifiedDiff(diffText)) {
    for (const hunk of file.hunks) {
      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      for (const line of hunk.lines) {
        if (line.type === 'add') {
          bump(innermost(lookupFns(head, file.path), newLine)?.id, 'adds', line);
          newLine += 1;
        } else if (line.type === 'del') {
          bump(innermost(lookupFns(base, file.path), oldLine)?.id, 'dels', line);
          oldLine += 1;
        } else {
          bump(innermost(lookupFns(head, file.path), newLine)?.id, null, line);
          oldLine += 1;
          newLine += 1;
        }
      }
    }
  }
  return stats;
}

function snippetOf(lines) {
  const list = lines || [];
  const changed = list.map((line, index) => (line.type !== 'ctx' ? index : -1)).filter((index) => index >= 0);
  if (!changed.length) return list.filter((line) => line.type !== 'ctx').slice(0, 12);
  const start = Math.max(0, changed[0] - 1);
  const end = Math.min(list.length, changed[changed.length - 1] + 2);
  return list.slice(start, end).slice(0, 14);
}

function applyCounts(merged, stats) {
  for (const fn of merged) {
    const stat = stats.get(fn.id);
    if (fn.status === 'moved') {
      const counts = bodyDiffCounts(fn.baseBody, fn.headBody || fn.body, 'edited');
      fn.adds = counts.adds;
      fn.dels = counts.dels;
      fn.diffLines = snippetOf(diffBodies(fn.baseBody, fn.headBody || fn.body));
    } else if (stat && (stat.adds || stat.dels)) {
      fn.adds = stat.adds;
      fn.dels = stat.dels;
      fn.diffLines = snippetOf(stat.lines);
      if (fn.status === 'unchanged') fn.status = 'edited';
    } else if (fn.status === 'added') {
      const counts = bodyDiffCounts('', fn.headBody || fn.body, 'added');
      fn.adds = counts.adds;
      fn.dels = 0;
      fn.diffLines = snippetOf(String(fn.headBody || fn.body || '').split('\n').filter((line) => line.trim()).slice(0, 12).map((text) => ({ type: 'add', text })));
    } else if (fn.status === 'deleted') {
      const counts = bodyDiffCounts(fn.baseBody || fn.body, '', 'deleted');
      fn.adds = 0;
      fn.dels = counts.dels;
      fn.diffLines = snippetOf(String(fn.baseBody || fn.body || '').split('\n').filter((line) => line.trim()).slice(0, 12).map((text) => ({ type: 'del', text })));
    } else if (fn.status === 'edited') {
      const counts = bodyDiffCounts(fn.baseBody, fn.headBody || fn.body, 'edited');
      fn.adds = counts.adds;
      fn.dels = counts.dels;
      fn.diffLines = snippetOf(diffBodies(fn.baseBody, fn.headBody || fn.body));
    } else {
      fn.adds = 0;
      fn.dels = 0;
      fn.diffLines = [];
    }
  }
  return merged;
}

function diffBodies(baseBody, headBody) {
  const base = String(baseBody || '').split('\n');
  const head = String(headBody || '').split('\n');
  const baseSet = new Set(base.map((line) => line.trim()).filter(Boolean));
  const headSet = new Set(head.map((line) => line.trim()).filter(Boolean));
  const out = [];
  for (const line of base) {
    if (line.trim() && !headSet.has(line.trim())) out.push({ type: 'del', text: line });
  }
  for (const line of head) {
    if (line.trim() && !baseSet.has(line.trim())) out.push({ type: 'add', text: line });
  }
  return out;
}

function applyConfig(functions, config) {
  for (const spec of config?.entries || []) {
    const [pat, method] = String(spec).split('#');
    for (const fn of functions) {
      if (!matchGlob(fn.file, pat)) continue;
      const full = fn.className ? `${fn.className}.${fn.name}` : fn.name;
      if (method && method !== fn.name && method !== full && method !== `${fn.className || ''}.${fn.name}`) continue;
      if (!fn.entryKind) {
        fn.entryKind = 'job';
        fn.entryLabel = fn.queueName || full;
      }
    }
  }
}

function annotate(edges, calls) {
  return edges.map((edge) => {
    const call = (calls || []).find((item) => item.from === edge.from && (
      (edge.kind === 'call' && item.to === edge.to)
      || (edge.kind === 'queue' && item.queueName && item.queueName === edge.queueName)
    ));
    return {
      ...edge,
      guard: call?.guard || edge.guard || null,
      uncertain: !!(call?.uncertain || edge.uncertain),
    };
  });
}

function addTopicEdges(functions, calls, edges, topics) {
  const out = edges.slice();
  for (const [topic, target] of Object.entries(topics || {})) {
    const consumer = functions.find((fn) => fn.id === target)
      || functions.find((fn) => fn.id.endsWith(`#${String(target).split('#').pop()}`));
    if (!consumer) continue;
    for (const call of calls || []) {
      if (call.queueName !== topic) continue;
      if (out.some((edge) => edge.from === call.from && edge.to === consumer.id)) continue;
      out.push({
        from: call.from,
        to: consumer.id,
        kind: 'queue',
        queueName: topic,
        guard: call.guard || null,
        uncertain: false,
        configured: true,
      });
    }
  }
  return out;
}

function outgoing(edges, id) {
  return (edges || []).filter((edge) => edge.from === id && WALK_KINDS.has(edge.kind) && edge.to);
}

function reachable(id, edges, cap = 40) {
  const seen = new Set();
  const stack = [id];
  while (stack.length && seen.size < cap) {
    const cur = stack.pop();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    for (const edge of outgoing(edges, cur)) {
      if (!seen.has(edge.to)) stack.push(edge.to);
    }
  }
  return seen;
}

function shortName(fn) {
  if (!fn) return '';
  if (fn.className) return `${fn.className}.${fn.name}`;
  return fn.name || '';
}

function callLabel(fn) {
  const name = shortName(fn);
  return name ? `${name}()` : '';
}

function groupOf(kind) {
  if (kind === 'route' || kind === 'webhook' || kind === 'handler') return 'http';
  if (kind === 'job') return 'queue';
  if (kind === 'cron') return 'cron';
  if (kind === 'cli') return 'cli';
  if (kind === 'test') return 'test';
  return 'other';
}

function titleFor(fn) {
  const doc = String(fn.doc || '').trim().replace(/\s+/g, ' ');
  const sentence = doc.split(/(?<=[.!?])\s/)[0] || '';
  const clean = sentence.replace(/[.!?]$/, '').trim();
  if (clean.length >= 8 && clean.length <= 72) return clean;
  return fn.entryLabel || callLabel(fn) || fn.name;
}

function badgeFor(status) {
  if (status === 'edited') return 'modified';
  if (status === 'added') return 'new';
  if (status === 'moved') return 'moved';
  if (status === 'deleted') return 'removed';
  return '';
}

function kindTag(fn) {
  const body = String(fn?.body || fn?.headBody || '');
  const kind = body.match(/\b(?:kind|type|mode)\s*:\s*['"]([^'"]+)['"]/);
  if (!kind) return '';
  if (/\breplyTo\b/.test(body)) return `${kind[1]} → replyTo`;
  return kind[1];
}

function writesOf(fn) {
  const lines = (fn?.diffLines || []).filter((line) => line.type === 'add').map((line) => line.text);
  const props = [];
  for (const line of lines) {
    const set = line.match(/\.([A-Za-z_$][\w$]*)\s*=\s*([^\n;]+)/);
    if (!set) continue;
    props.push({ name: set[1], truthy: set[2].trim() === 'true' });
  }
  return props;
}

function readsProp(fn, name) {
  return new RegExp(`\\.${name}\\b`).test(String(fn?.body || fn?.headBody || fn?.baseBody || ''));
}

function returnLiteral(fn) {
  const m = String(fn?.body || fn?.baseBody || '').match(/return\s+['"]([^'"]+)['"]/);
  return m ? m[1] : '';
}

function countItems(list) {
  let n = 0;
  for (const item of list || []) {
    if (item.type === 'chip') n += item.count || 0;
    else if (item.type === 'step') n += 1;
    else if (item.type === 'fork') n += countItems(item.old) + countItems(item.next);
  }
  return n;
}

function signatureOf(entryId, ids, guards) {
  return crypto.createHash('sha1').update([entryId, ...ids, ...guards].join('\n')).digest('hex').slice(0, 16);
}

function collapseSteps(steps) {
  const items = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    if (buf.length === 1) items.push({ type: 'step', id: buf[0].id });
    else {
      items.push({
        type: 'chip',
        count: buf.length,
        names: buf.map((step) => step.short).join(' → '),
        ids: buf.map((step) => step.id),
        uncertain: buf.some((step) => step.uncertain),
      });
    }
    buf = [];
  };
  for (const step of steps) {
    if (!step.collapse) {
      flush();
      items.push({ type: 'step', id: step.id });
    } else buf.push(step);
  }
  flush();
  return items;
}

/**
 * @param {{
 *   headFns: object[],
 *   baseFns: object[],
 *   headCalls: object[],
 *   baseCalls: object[],
 *   diffText?: string,
 *   config?: { ignore?: string[], entries?: string[], topics?: Record<string, string> },
 * }} input
 */
export function derivePathView(input) {
  const config = input.config || {};
  const headFns = (input.headFns || []).map((fn) => ({ ...fn }));
  const baseFns = (input.baseFns || []).map((fn) => ({ ...fn }));
  applyConfig(headFns, config);
  const merged = applyCounts(
    diffFunctions(baseFns, headFns),
    attributeUnifiedDiff(input.diffText || '', headFns, baseFns),
  );
  const byId = new Map(merged.map((fn) => [fn.id, fn]));
  for (const fn of headFns) if (!byId.has(fn.id)) byId.set(fn.id, fn);
  for (const fn of baseFns) if (!byId.has(fn.id)) byId.set(fn.id, { ...fn, status: 'deleted' });

  const baseToHead = new Map();
  for (const fn of merged) {
    baseToHead.set(fn.id, fn.id);
    if (fn.movedFrom) baseToHead.set(fn.movedFrom, fn.id);
  }
  const canon = (id) => baseToHead.get(id) || id;

  let headEdges = annotate(
    buildEdges(headFns, (input.headCalls || []).map((call) => ({ ...call, side: 'both' }))),
    input.headCalls || [],
  );
  let baseEdges = annotate(
    buildEdges(baseFns, (input.baseCalls || []).map((call) => ({ ...call, side: 'both' }))),
    input.baseCalls || [],
  );
  headEdges = addTopicEdges(headFns, input.headCalls || [], headEdges, config.topics);
  baseEdges = addTopicEdges(baseFns, input.baseCalls || [], baseEdges, config.topics);

  const changed = new Set(merged.filter((fn) => fn.status && fn.status !== 'unchanged').map((fn) => fn.id));
  const info = (id) => byId.get(id) || null;

  function edgeMap(edges, id) {
    const map = new Map();
    for (const edge of outgoing(edges, id)) {
      const key = canon(edge.to);
      if (!map.has(key)) map.set(key, edge);
    }
    return map;
  }

  function forkAt(id) {
    const headMap = edgeMap(headEdges, id);
    const baseMap = edgeMap(baseEdges, id);
    const newer = [...headMap.keys()].filter((key) => !baseMap.has(key));
    const older = [...baseMap.keys()].filter((key) => !headMap.has(key));
    if (!newer.length && !older.length) return null;
    return { headMap, baseMap, newer, older };
  }

  function scoreOf(id, seen, edge) {
    const fn = info(id);
    const reach = reachable(id, headEdges);
    let changedCount = 0;
    for (const hit of reach) {
      if (hit !== id && changed.has(hit)) changedCount += 1;
    }
    // A moved helper is setup, not the route the fork is choosing.
    const movedPenalty = fn?.status === 'moved' ? 400 : 0;
    const guardBonus = edge?.guard ? 40 : 0;
    return changedCount * 100 + guardBonus + reach.size - movedPenalty - (seen.has(id) ? 1000 : 0);
  }

  function spineFrom(entryId) {
    const path = [];
    const seen = new Set();
    let cur = entryId;
    while (cur && path.length < 24 && !seen.has(cur)) {
      seen.add(cur);
      path.push(cur);
      const outs = outgoing(headEdges, cur).filter((edge) => !seen.has(edge.to));
      if (!outs.length) break;
      outs.sort((a, b) => scoreOf(b.to, seen, b) - scoreOf(a.to, seen, a) || String(a.to).localeCompare(String(b.to)));
      if (scoreOf(outs[0].to, seen, outs[0]) < 1 && path.some((id) => changed.has(id))) break;
      cur = outs[0].to;
    }
    return path;
  }

  function reachesChanged(entryId) {
    const reach = reachable(entryId, headEdges, 80);
    for (const id of reach) if (changed.has(id)) return true;
    return false;
  }

  function walkBase(startId) {
    const ids = [];
    const seen = new Set();
    let cur = startId;
    while (cur && ids.length < 5 && !seen.has(cur)) {
      seen.add(cur);
      ids.push(cur);
      const next = outgoing(baseEdges, cur).find((edge) => !seen.has(edge.to));
      cur = next?.to || null;
    }
    return ids;
  }

  const entries = headFns.filter((fn) => fn.entryKind);
  const seenEntry = new Set();

  function makeStep(id, extra = {}) {
    const fn = info(id);
    if (!fn) return null;
    const status = fn.status || 'unchanged';
    const badge = badgeFor(status);
    const tags = [];
    if (extra.entry) tags.push({ id: 'entry', label: 'entry', tone: 'acc' });
    if (fn.llm) tags.push({ id: 'llm', label: 'LLM', tone: 'uncertain' });
    if (extra.uncertain && !fn.llm) tags.push({ id: 'guess', label: 'guess', tone: 'uncertain' });
    if (extra.inputChanged) tags.push({ id: 'input', label: 'input changed', tone: 'acc' });
    if (extra.flag) tags.push({ id: 'flag', label: 'flag now true', tone: 'acc' });
    if (extra.kind) tags.push({ id: 'kind', label: extra.kind, tone: 'good' });
    if (extra.movedHere) tags.push({ id: 'moved', label: 'moved here', tone: 'good' });
    if (extra.forkPoint) tags.push({ id: 'fork', label: 'fork point', tone: 'acc' });
    const routeLabel = extra.entry && (fn.entryKind === 'route' || fn.entryKind === 'webhook')
      ? (fn.entryLabel || callLabel(fn))
      : callLabel(fn);
    let detail = '';
    if (extra.movedHere) detail = extra.movedHere;
    else if (fn.llm) detail = 'model call · uncertain';
    else if (status === 'deleted') detail = fn.doc ? String(fn.doc).replace(/\s+/g, ' ').slice(0, 90) : 'removed';
    else if (fn.doc && !extra.entry) detail = String(fn.doc).replace(/\s+/g, ' ').slice(0, 90);
    const collapse = !extra.entry && !extra.forkPoint && !badge && !fn.llm && !extra.uncertain
      && !extra.inputChanged && !extra.flag && !extra.kind && !extra.force;
    return {
      id: fn.id,
      name: fn.name,
      short: shortName(fn),
      label: routeLabel,
      file: fn.file,
      line: fn.line || null,
      endLine: fn.endLine || null,
      status,
      badge,
      adds: fn.adds || 0,
      dels: fn.dels || 0,
      tags,
      detail,
      llm: !!fn.llm,
      uncertain: !!(fn.llm || extra.uncertain),
      dim: !!extra.dim,
      collapse,
      forkPoint: !!extra.forkPoint,
      before: extra.before || '',
      now: extra.now || '',
      diff: fn.diffLines || [],
      calledBy: callers(fn.id),
      calls: callees(fn.id),
    };
  }

  function callers(id) {
    const rows = [];
    const seen = new Set();
    for (const edge of headEdges) {
      if (edge.to !== id || seen.has(edge.from)) continue;
      const fn = info(edge.from);
      if (!fn || fn.entryKind === 'test') continue;
      seen.add(edge.from);
      rows.push({
        id: fn.id,
        name: callLabel(fn),
        status: (fn.status && fn.status !== 'unchanged') ? 'changed' : 'unchanged',
      });
    }
    return rows.slice(0, 8);
  }

  function callees(id) {
    const rows = [];
    for (const edge of outgoing(headEdges, id)) {
      const fn = info(edge.to);
      if (!fn) continue;
      rows.push({ id: fn.id, name: callLabel(fn), uncertain: !!edge.uncertain, guard: edge.guard || '' });
    }
    return rows.slice(0, 8);
  }

  function movedHere(id) {
    const names = [];
    for (const edge of outgoing(headEdges, id)) {
      const fn = info(edge.to);
      if (fn?.status === 'moved') names.push(callLabel(fn));
    }
    return names.join(' → ');
  }

  function tagWrites(steps) {
    const pool = [];
    for (const step of steps) {
      const fn = info(step.id);
      if (!fn || !fn.status || fn.status === 'unchanged') continue;
      for (const prop of writesOf(fn)) {
        if (!pool.some((item) => item.name === prop.name)) pool.push(prop);
      }
    }
    const used = new Set();
    for (const step of steps) {
      const fn = info(step.id);
      if (!fn || (fn.status && fn.status !== 'unchanged')) continue;
      for (const prop of pool) {
        if (used.has(prop.name) || !readsProp(fn, prop.name)) continue;
        used.add(prop.name);
        if (prop.truthy) step.flag = true;
        else step.inputChanged = true;
        step.collapse = false;
        if (prop.truthy) step.tags.push({ id: 'flag', label: 'flag now true', tone: 'acc' });
        else step.tags.push({ id: 'input', label: 'input changed', tone: 'acc' });
      }
    }
  }

  function stepsFor(ids, extraFor) {
    const steps = [];
    for (const id of ids) {
      const extra = extraFor(id) || {};
      const via = outgoing(headEdges, ids[Math.max(0, ids.indexOf(id) - 1)] || '').find((edge) => edge.to === id);
      const step = makeStep(id, { ...extra, uncertain: extra.uncertain || !!via?.uncertain });
      if (step) steps.push(step);
    }
    return steps;
  }

  const paths = [];
  const testEntries = [];

  for (const entry of entries) {
    if (seenEntry.has(entry.id)) continue;
    seenEntry.add(entry.id);
    if (entry.entryKind === 'test') {
      testEntries.push(entry);
      continue;
    }
    if (!reachesChanged(entry.id) && !changed.has(entry.id)) continue;
    const spine = spineFrom(entry.id);
    if (!spine.some((id) => changed.has(id))) continue;
    const forkIndex = spine.findIndex((id) => forkAt(id));
    const prefix = forkIndex === -1 ? spine : spine.slice(0, forkIndex + 1);
    const nextIds = forkIndex === -1 ? [] : spine.slice(forkIndex + 1);
    const fork = forkIndex === -1 ? null : forkAt(spine[forkIndex]);

    let oldIds = [];
    let oldEdge = null;
    let newEdge = null;
    if (fork) {
      const nextCanon = nextIds[0] ? canon(nextIds[0]) : null;
      const newKey = fork.newer.includes(nextCanon) ? nextCanon : fork.newer[0];
      newEdge = newKey ? fork.headMap.get(newKey) : null;
      const oldSorted = fork.older.slice().sort((a, b) => {
        const ea = fork.baseMap.get(a);
        const eb = fork.baseMap.get(b);
        const ga = ea?.guard ? 1 : 0;
        const gb = eb?.guard ? 1 : 0;
        return gb - ga;
      });
      const oldKey = oldSorted[0];
      oldEdge = oldKey ? fork.baseMap.get(oldKey) : null;
      if (oldEdge) oldIds = walkBase(oldEdge.to);
    }

    const prefixSteps = stepsFor(prefix, (id) => ({
      entry: id === entry.id,
      forkPoint: fork && id === spine[forkIndex],
      movedHere: fork && id === spine[forkIndex] ? movedHere(id) : '',
    }));
    if (fork && prefixSteps.length) {
      const point = prefixSteps[prefixSteps.length - 1];
      point.forkPoint = true;
      point.collapse = false;
      point.before = oldEdge?.guard ? `Old branch: ${oldEdge.guard}` : (oldIds[0] ? `Called ${callLabel(info(oldIds[0]))}.` : '');
      point.now = newEdge?.guard ? `New branch: ${newEdge.guard}` : (nextIds[0] ? `New branch calls ${callLabel(info(nextIds[0]))}.` : '');
      if (!point.tags.some((tag) => tag.id === 'fork')) point.tags.push({ id: 'fork', label: 'fork point', tone: 'acc' });
      if (point.movedHere || movedHere(point.id)) {
        point.movedHere = point.movedHere || movedHere(point.id);
        point.detail = point.movedHere;
        if (!point.tags.some((tag) => tag.id === 'moved')) point.tags.push({ id: 'moved', label: 'moved here', tone: 'good' });
      }
    }

    const nextSteps = stepsFor(nextIds, () => ({}));
    for (const step of nextSteps) {
      const fn = info(step.id);
      const tag = kindTag(fn);
      if (tag && fn?.status === 'unchanged') {
        step.kind = tag;
        step.collapse = false;
        step.tags.push({ id: 'kind', label: tag, tone: 'good' });
      }
    }
    tagWrites([...prefixSteps, ...nextSteps]);

    const oldSteps = [];
    for (const id of oldIds) {
      const fn = info(id);
      const step = makeStep(id, {
        dim: true,
        guard: oldEdge?.guard || '',
        force: true,
      });
      if (!step) continue;
      step.collapse = false;
      step.dim = true;
      if (fn?.status === 'deleted') step.detail = oldEdge?.guard ? `removed · ${oldEdge.guard}` : 'removed';
      oldSteps.push(step);
    }

    const items = collapseSteps(prefixSteps);
    let endNote = '';
    if (fork) {
      const last = oldSteps[oldSteps.length - 1];
      const literal = last ? returnLiteral(info(last.id)) : '';
      endNote = literal ? `“${literal}”` : '';
      items.push({
        type: 'fork',
        oldGuard: oldEdge?.guard || '',
        newGuard: newEdge?.guard || '',
        oldUncertain: !!oldEdge?.uncertain,
        newUncertain: !!newEdge?.uncertain,
        newIsNew: !!(newEdge && nextIds[0] && canon(nextIds[0]) === canon(newEdge.to)),
        endNote,
        old: collapseSteps(oldSteps),
        next: collapseSteps(nextSteps),
      });
    }

    const flat = [];
    const pushFlat = (list) => {
      for (const item of list || []) {
        if (item.type === 'step') {
          const step = [...prefixSteps, ...nextSteps, ...oldSteps].find((row) => row.id === item.id);
          if (step) flat.push(step);
        } else if (item.type === 'fork') {
          for (const child of item.old || []) if (child.type === 'step') {
            const step = oldSteps.find((row) => row.id === child.id);
            if (step) flat.push(step);
          }
          for (const child of item.next || []) if (child.type === 'step') {
            const step = nextSteps.find((row) => row.id === child.id);
            if (step) flat.push(step);
          }
        }
      }
    };
    pushFlat(items);

    const changedSteps = flat.filter((step) => step.status && step.status !== 'unchanged').length;
    const stepCount = countItems(items);
    const group = groupOf(entry.entryKind);
    let note = entry.entryNote || '';
    if (entry.entryKind === 'job') {
      const produced = headEdges.some((edge) => edge.to === entry.id && edge.kind === 'queue');
      if (!produced) note = note || 'enqueuers not traced · uncertain';
    }
    const guards = [oldEdge?.guard || '', newEdge?.guard || ''];
    paths.push({
      id: entry.id,
      signature: signatureOf(entry.id, flat.map((step) => step.id), guards),
      title: titleFor(entry),
      subtitle: entry.entryLabel || entry.file,
      group,
      groupLabel: GROUP_LABEL[group] || GROUP_LABEL.other,
      note,
      changedSteps,
      forks: fork ? 1 : 0,
      stepCount,
      items,
      steps: flat,
      covered: [...new Set([...spine, ...oldIds])],
    });
  }

  const order = { http: 0, queue: 1, cron: 2, cli: 3, other: 4 };
  paths.sort((a, b) => (order[a.group] ?? 9) - (order[b.group] ?? 9) || b.changedSteps - a.changedSteps || a.title.localeCompare(b.title));

  const covered = new Set(paths.flatMap((path) => path.covered));
  for (const id of [...covered]) {
    for (const edge of outgoing(headEdges, id)) covered.add(canon(edge.to));
  }
  for (const fn of merged) {
    if (!changed.has(fn.id) || covered.has(fn.id)) continue;
    if (fn.status === 'deleted') continue;
    if (fn.entryKind === 'test') continue;
    const step = makeStep(fn.id, { force: true });
    if (!step) continue;
    step.collapse = false;
    paths.push({
      id: fn.id,
      signature: signatureOf(fn.id, [fn.id], []),
      title: callLabel(fn),
      subtitle: fn.file,
      group: 'other',
      groupLabel: GROUP_LABEL.other,
      note: 'not reached from an entry · uncertain',
      changedSteps: 1,
      forks: 0,
      stepCount: 1,
      items: [{ type: 'step', id: fn.id }],
      steps: [step],
      covered: [fn.id],
    });
  }

  let tests = null;
  const reaching = testEntries.filter((entry) => reachesChanged(entry.id));
  if (reaching.length) {
    const files = new Map();
    const hit = new Set();
    for (const entry of reaching) {
      files.set(entry.file, entry.fileLines || files.get(entry.file) || 0);
      for (const id of reachable(entry.id, headEdges, 80)) if (changed.has(id)) hit.add(id);
    }
    let lines = 0;
    for (const count of files.values()) lines += count;
    tests = {
      files: files.size,
      lines,
      changedSteps: hit.size,
      hidden: true,
      label: 'Unit tests',
      note: `reach ${hit.size} changed step${hit.size === 1 ? '' : 's'} · hidden from paths`,
    };
  }

  const changedOnPaths = new Set();
  for (const path of paths) {
    for (const step of path.steps) {
      if (step.status && step.status !== 'unchanged') changedOnPaths.add(step.id);
    }
  }

  for (const path of paths) {
    delete path.covered;
    for (const step of path.steps) {
      delete step.collapse;
      delete step.movedHere;
      delete step.kind;
      delete step.flag;
      delete step.inputChanged;
    }
  }

  return {
    ok: true,
    modelCalls: 0,
    paths,
    tests,
    entryCount: paths.length,
    changedSteps: changedOnPaths.size,
  };
}
