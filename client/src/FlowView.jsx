import React, { useEffect, useMemo, useState } from 'react';
import { readFlowParams, writeExplorerParams } from './explorerView.js';
import { ExplorerChrome } from './ExplorerChrome.jsx';
import './explorer.css';

const STACK = (
  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 4.5 L6 2 L10 4.5 M2 7.5 L6 10 L10 7.5 M2 4.5 V7.5 M10 4.5 V7.5" />
  </svg>
);
const CHECK = (
  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 6.3 L5 8.6 L9.5 3.6" />
  </svg>
);

function fileLabel(file, line) {
  const parts = String(file || '').split('/');
  const tail = parts.slice(-2).join('/');
  return line ? `${tail}:${line}` : tail;
}

function defaultStep(path) {
  if (!path?.steps?.length) return '';
  const fork = path.steps.find((step) => step.forkPoint);
  if (fork) return fork.id;
  const changed = path.steps.find((step) => step.status && step.status !== 'unchanged');
  return (changed || path.steps[0]).id;
}

export function FlowView({
  root, gitInfo, focusFile, focusToken, onShowInGraph, onOpenSource,
  onView, menu, graphApi, repo, layoutEpoch, onLayoutSettled, captureBanner,
}) {
  const initial = readFlowParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pathId, setPathId] = useState(initial.fn || '');
  const [stepId, setStepId] = useState('');

  useEffect(() => {
    writeExplorerParams({ view: 'flow', fn: stepId || '', flow: '' });
  }, [stepId]);

  useEffect(() => {
    if (!root) return undefined;
    let cancel = false;
    setLoading(true);
    setError('');
    const qs = new URLSearchParams({ root });
    if (gitInfo?.pr?.number) qs.set('pr', String(gitInfo.pr.number));
    else if (gitInfo?.baseLabel || gitInfo?.base) qs.set('base', gitInfo.baseLabel || gitInfo.base);
    document.documentElement.dataset.explorerView = 'flow';
    document.documentElement.dataset.explorerReady = '0';
    fetch(`/api/flow?${qs}`)
      .then((res) => res.json().then((body) => ({ ok: res.ok, body })))
      .then(({ ok, body }) => {
        if (cancel) return;
        if (!ok) throw new Error(body?.error || 'Could not build the flow');
        setData(body);
        const paths = body.paths || [];
        const current = paths.find((path) => path.id === pathId) || paths[0] || null;
        if (current) {
          setPathId(current.id);
          setStepId((prev) => (current.steps || []).some((step) => step.id === prev) ? prev : defaultStep(current));
        }
      })
      .catch((err) => {
        if (!cancel) setError(err.message || String(err));
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => { cancel = true; };
  }, [root, gitInfo?.pr?.number, gitInfo?.baseLabel, gitInfo?.base, gitInfo?.headSha]);

  const paths = data?.paths || [];
  const path = paths.find((item) => item.id === pathId) || paths[0] || null;

  useEffect(() => {
    if (!focusToken || !focusFile || !data?.paths?.length) return undefined;
    for (const item of data.paths) {
      const hit = item.steps.find((step) => step.file === focusFile);
      if (hit) {
        setPathId(item.id);
        setStepId(hit.id);
        return undefined;
      }
    }
    return undefined;
  }, [focusToken, focusFile, data]);

  function pickStep(id) {
    if (path?.steps?.some((step) => step.id === id)) {
      setStepId(id);
      return;
    }
    const owner = paths.find((item) => item.steps.some((step) => step.id === id));
    if (!owner) return;
    setPathId(owner.id);
    setStepId(id);
  }
  const step = path?.steps?.find((item) => item.id === stepId) || null;
  const stepIndex = path?.steps?.findIndex((item) => item.id === step?.id) ?? -1;

  useEffect(() => {
    if (loading || error) return undefined;
    const epoch = layoutEpoch;
    document.documentElement.dataset.explorerView = 'flow';
    const id = requestAnimationFrame(() => {
      document.documentElement.dataset.explorerReady = '1';
      if (epoch) onLayoutSettled?.(epoch);
    });
    return () => cancelAnimationFrame(id);
  }, [loading, error, data, pathId, stepId, layoutEpoch, onLayoutSettled]);

  const groups = useMemo(() => {
    const out = [];
    for (const item of paths) {
      let group = out.find((row) => row.id === item.group);
      if (!group) {
        group = { id: item.group, label: item.groupLabel || item.group, paths: [] };
        out.push(group);
      }
      group.paths.push(item);
    }
    return out;
  }, [paths]);

  const stepsById = useMemo(() => {
    const map = new Map();
    for (const item of path?.steps || []) map.set(item.id, item);
    return map;
  }, [path]);

  function choosePath(next) {
    setPathId(next.id);
    setStepId(defaultStep(next));
  }

  const trace = data ? `Traced from code at ${data.headShort || 'working tree'}${data.cached ? ' · cached' : ''} · ${data.modelCalls ?? 0} model calls` : '';

  return (
    <div className={`ex-root flow-root${step ? ' sheet-open' : ''}`}>
      <ExplorerChrome
        view="flow"
        onView={onView}
        git={gitInfo}
        repo={repo || data?.repo}
        status=""
        summary={null}
        api={graphApi}
        menu={menu}
        sheetOpen={!!step}
      />
      <div className="flow2">
        <aside className="flow2-rail">
          <div className="flow2-rail-title">Paths this PR touches</div>
          <div className="flow2-rail-sub">
            {loading ? 'Tracing call paths…' : `${data?.entryCount || paths.length} entry points found · ${data?.changedSteps || 0} changed steps`}
          </div>
          {groups.map((group) => (
            <div key={group.id}>
              <div className="flow2-grp">{group.label}</div>
              {group.paths.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`flow2-pi${item.id === path?.id ? ' on' : ''}`}
                  onClick={() => choosePath(item)}
                >
                  <div className="flow2-pi-name">
                    <span>{item.title}</span>
                    {item.changedSteps > 0 && <span className="flow2-count">{item.changedSteps} changed</span>}
                  </div>
                  <div className="flow2-pi-sub mono">{item.subtitle}</div>
                  {item.note && <div className="flow2-pi-note">{item.note}</div>}
                </button>
              ))}
            </div>
          ))}
          {data?.tests && (
            <div>
              <div className="flow2-grp">
                Tests
                <span className="k">{data.tests.files} files · {data.tests.lines} lines</span>
              </div>
              <div className="flow2-pi mut">
                <div className="flow2-pi-name"><span>{data.tests.label}</span></div>
                <div className="flow2-pi-sub mono">{data.tests.note}</div>
              </div>
            </div>
          )}
          <div className="flow2-rail-foot">
            Entry points come from route, webhook, queue, cron, and chore patterns. A dashed step is a guess.
          </div>
        </aside>
        <div className="flow2-main">
          {captureBanner && <div role="status" data-capture-banner className="ex-capture-banner">{captureBanner}</div>}
          {loading && <div className="flow-empty">Tracing functions…</div>}
          {!loading && error && <div className="flow-empty">{error}</div>}
          {!loading && !error && data && !path && (
            <div className="flow-empty">No entry point reaches a changed function against {data.baseLabel || 'the compare base'}.</div>
          )}
          {!loading && !error && path && (
            <div className="flow2-chain">
              <div className="flow2-hd">
                <span className="a">{path.title}</span>
                <span className="b mono">{path.stepCount} steps · {path.changedSteps} changed{path.forks ? ` · ${path.forks} fork` : ''}</span>
              </div>
              <ItemList
                items={path.items}
                stepsById={stepsById}
                selectedId={step?.id || ''}
                onPick={pickStep}
              />
              <div className="flow2-legend mono">
                <span className="bar mod" /> modified
                <span className="bar new" /> new/moved
                <span className="bar rem" /> removed
                <span className="swatch new" /> new route
                <span className="swatch old" /> old route
                <span className="flow2-tag uncertain">LLM</span> model step · uncertain
              </div>
            </div>
          )}
        </div>
        {step && path && (
          <StepSheet
            step={step}
            index={stepIndex}
            total={path.steps.length}
            trace={trace}
            cached={!!data?.cached}
            onPrev={() => stepIndex > 0 && setStepId(path.steps[stepIndex - 1].id)}
            onNext={() => stepIndex >= 0 && stepIndex < path.steps.length - 1 && setStepId(path.steps[stepIndex + 1].id)}
            onClose={() => setStepId('')}
            onPick={pickStep}
            onOpenSource={onOpenSource}
            onShowInGraph={onShowInGraph}
          />
        )}
      </div>
    </div>
  );
}

function ItemList({ items, stepsById, selectedId, onPick, link }) {
  return (items || []).map((item, index) => (
    <React.Fragment key={`${item.type}:${item.id || item.names || index}`}>
      {index > 0 && <div className={`flow2-link${link || ''}`} />}
      {item.type === 'chip' && (
        <div className={`flow2-chip${item.uncertain ? ' uncertain' : ''}`}>{STACK} {item.count} unchanged · {item.names}</div>
      )}
      {item.type === 'step' && (
        <StepCard step={stepsById.get(item.id)} selected={item.id === selectedId} onPick={onPick} />
      )}
      {item.type === 'fork' && (
        <ForkBlock item={item} stepsById={stepsById} selectedId={selectedId} onPick={onPick} />
      )}
    </React.Fragment>
  ));
}

function StepCard({ step, selected, onPick }) {
  if (!step) return null;
  const tone = step.badge === 'modified' ? 'mod' : (step.badge === 'new' || step.badge === 'moved') ? 'new' : step.badge === 'removed' ? 'rem' : 'quiet';
  return (
    <button
      type="button"
      className={`flow2-step ${tone}${selected ? ' sel' : ''}${step.dim ? ' dim' : ''}${step.uncertain ? ' uncertain' : ''}${step.detail ? ' tall' : ''}`}
      onClick={() => onPick(step.id)}
    >
      <span className="flow2-step-main">
        <span className="flow2-name-row">
          <span className="flow2-name">{step.label}</span>
          {step.tags?.filter((tag) => tag.id === 'entry' || tag.id === 'llm').map((tag) => (
            <span key={tag.id} className={`flow2-tag ${tag.tone}`}>{tag.label}</span>
          ))}
          <span className="flow2-counts mono">
            {step.adds > 0 && <span className="flow-plus">+{step.adds}</span>}
            {step.adds > 0 && step.dels > 0 && ' '}
            {step.dels > 0 && <span className="flow-minus">−{step.dels}</span>}
          </span>
          <span className="flow2-file">{fileLabel(step.file, step.line)}</span>
        </span>
        {step.detail && (
          <span className="flow2-detail mono">
            {step.movedDetail ? <span className="dim">↳ </span> : null}
            {step.detail}
            {step.tags?.filter((tag) => tag.id !== 'entry' && tag.id !== 'llm' && tag.id !== 'fork').map((tag) => (
              <span key={tag.id} className={`flow2-tag ${tag.tone}`}>{tag.label}</span>
            ))}
          </span>
        )}
        {!step.detail && step.tags?.some((tag) => tag.id !== 'entry' && tag.id !== 'llm') && (
          <span className="flow2-detail mono">
            {step.tags.filter((tag) => tag.id !== 'entry' && tag.id !== 'llm').map((tag) => (
              <span key={tag.id} className={`flow2-tag ${tag.tone}`}>{tag.label}</span>
            ))}
          </span>
        )}
      </span>
    </button>
  );
}

function ForkBlock({ item, stepsById, selectedId, onPick }) {
  return (
    <div className="flow2-fork" data-flow-fork>
      <div className="flow2-conds">
        <span className="flow2-cond old mono" title={item.oldGuard}>{item.oldGuard ? `old · ${item.oldGuard}` : 'old route'}</span>
        <span className="flow2-cond new mono" title={item.newGuard}>{item.newGuard ? `new · ${item.newGuard}` : 'new route'}</span>
      </div>
      <div className="flow2-fork-cols">
        <div className="flow2-fork-col old">
          <ItemList items={item.old} stepsById={stepsById} selectedId={selectedId} onPick={onPick} link=" old" />
          {item.endNote && <div className="flow2-end mono">old route · {item.endNote}</div>}
        </div>
        <div className="flow2-fork-col new">
          <ItemList items={item.next} stepsById={stepsById} selectedId={selectedId} onPick={onPick} link={item.newIsNew ? ' new' : ''} />
        </div>
      </div>
    </div>
  );
}

function StepSheet({
  step, index, total, trace, cached, onPrev, onNext, onClose, onPick, onOpenSource, onShowInGraph,
}) {
  return (
    <aside className="flow2-sheet">
      <div className="body">
        <div className="kick">
          <span className="mono">{index >= 0 ? `Step ${index + 1} of ${total}` : 'Selected'} · on this path</span>
          <span className="sp">
            <button type="button" className="ex-ib" aria-label="Previous step" onClick={onPrev} disabled={index <= 0}>‹</button>
            <button type="button" className="ex-ib" aria-label="Next step" onClick={onNext} disabled={index < 0 || index >= total - 1}>›</button>
            <button type="button" className="ex-ib" aria-label="Close" onClick={onClose}>×</button>
          </span>
        </div>
        <h2>{step.label}</h2>
        <div className="path">{fileLabel(step.file, step.line)}</div>
        <div className="chips">
          {step.badge === 'modified' && <span className="chip mod">modified</span>}
          {step.badge === 'new' && <span className="chip g">new</span>}
          {step.badge === 'moved' && <span className="chip g">moved</span>}
          {step.badge === 'removed' && <span className="chip rem">removed</span>}
          {(step.adds > 0 || step.dels > 0) && (
            <span className="chip mono">
              {step.adds > 0 && <span className="flow-plus">+{step.adds}</span>}
              {step.dels > 0 && <span className="flow-minus"> −{step.dels}</span>}
            </span>
          )}
          {step.tags?.map((tag) => (
            <span key={tag.id} className={`chip${tag.tone === 'good' ? ' g' : ''}${tag.tone === 'uncertain' ? ' dash' : ''}`}>{tag.label}</span>
          ))}
        </div>
        {(step.before || step.now) && (
          <>
            <div className="sec">What changed on this path</div>
            {step.before && <div className="flow2-fact"><b>Before</b> {step.before}</div>}
            {step.now && <div className="flow2-fact"><b>Now</b> {step.now}</div>}
          </>
        )}
        {!!step.diff?.length && (
          <div className="code">
            {step.diff.map((line, i) => (
              <div key={i} className={line.type === 'add' ? 'a' : line.type === 'del' ? 'r' : ''}>
                {line.type === 'add' ? '+ ' : line.type === 'del' ? '− ' : '  '}{line.text}
              </div>
            ))}
          </div>
        )}
        {!!step.calledBy?.length && (
          <>
            <div className="sec">Called by</div>
            {step.calledBy.map((row) => (
              <button key={row.id} type="button" className="rel" onClick={() => onPick(row.id)}>
                <span className="mono">{row.name}</span>
                <span className="s">{row.status}</span>
              </button>
            ))}
          </>
        )}
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={() => (onOpenSource || onShowInGraph)?.(step.file)}>Open source</button>
        <button type="button" className="btn pri" onClick={() => onShowInGraph?.(step.file)}>Show in graph</button>
      </div>
      <div className="flow2-trace" data-flow-trace data-cached={cached ? '1' : '0'}>
        <span className="ok">{CHECK}</span>
        <span>{trace}</span>
      </div>
    </aside>
  );
}
