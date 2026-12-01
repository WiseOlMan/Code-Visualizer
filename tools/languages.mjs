/**
 * Call-graph language plugins.
 * JS/TS uses the in-repo parser (tools/functions.mjs): functions, imports,
 * routes, jobs. Another language plugs in by pushing `{ id, extensions, parse }`
 * onto `languages`. Path walking does not care which plugin produced the edges.
 */
import path from 'node:path';
import { analyzeModules } from './functions.mjs';

export const languages = [
  {
    id: 'javascript',
    extensions: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'],
    parse(modules, options) {
      return analyzeModules(modules, options);
    },
  },
];

function extensionOf(file) {
  return path.posix.extname(String(file || '').replace(/\\/g, '/')).toLowerCase();
}

export function languageFor(file) {
  const ext = extensionOf(file);
  return languages.find((lang) => lang.extensions.includes(ext)) || null;
}

/** Parse a mixed file list. Unknown extensions are skipped. */
export function parseSources(modules, options = {}) {
  const functions = [];
  const calls = [];
  const byLang = new Map();
  for (const mod of modules || []) {
    if (!mod?.file) continue;
    const lang = languageFor(mod.file);
    if (!lang) continue;
    const list = byLang.get(lang) || [];
    list.push(mod);
    byLang.set(lang, list);
  }
  for (const [lang, list] of byLang) {
    const parsed = lang.parse(list, options) || { functions: [], calls: [] };
    functions.push(...(parsed.functions || []));
    calls.push(...(parsed.calls || []));
  }
  return { functions, calls };
}
