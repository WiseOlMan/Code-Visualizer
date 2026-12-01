/**
 * Optional one-line path summaries.
 * The graph, the counts, and the fork conditions never call a model.
 * A later host can pass `hooks.summarize(path)` and the text is cached by
 * (path signature, head SHA). v1 does not pass a hook, so modelCalls stays 0.
 */

export function summaryKey(headSha, signature) {
  return `${headSha || 'none'}:${signature || ''}`;
}

/**
 * @param {object} view
 * @param {string} headSha
 * @param {{ summarize?: (path: object) => { title?: string, before?: string, now?: string } }} [hooks]
 * @param {Map<string, object>} [store]
 */
export function applyPathSummaries(view, headSha, hooks = {}, store = new Map()) {
  let modelCalls = 0;
  const summarize = hooks && hooks.summarize;
  for (const row of view?.paths || []) {
    const key = summaryKey(headSha, row.signature);
    if (store.has(key)) {
      const hit = store.get(key);
      if (hit?.title) row.title = hit.title;
      if (hit?.before) row.summaryBefore = hit.before;
      if (hit?.now) row.summaryNow = hit.now;
      row.summaryFromCache = true;
      continue;
    }
    if (typeof summarize !== 'function') continue;
    const text = summarize(row);
    modelCalls += 1;
    if (!text || typeof text !== 'object') continue;
    store.set(key, text);
    if (text.title) row.title = text.title;
    if (text.before) row.summaryBefore = text.before;
    if (text.now) row.summaryNow = text.now;
  }
  view.modelCalls = modelCalls;
  return view;
}
