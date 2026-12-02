import React from 'react';
import { CodeGraphEngine } from './codeGraphLogic.js';
import { normalizeChanged } from '../adapters/graphProps.js';

/**
 * Canvas graph. Data in, callbacks out. Drawing, packing, forces, edges,
 * colors, hover labels, and node size are the ba11f31 engine.
 *
 * Props:
 * - graph: `{ nodes, links }` from the analyzer
 * - endpoints: endpoint payload, optional
 * - changed: git overlay (`files[].graphId`, `status`, `additions`, `deletions`) or a list of `{ id, status }`
 * - focusSet: `{ seeds, hops, direction, pins, hideTests } | null` optional
 * - onHover(node | null), onSelect(node | null)
 * - hideTests, hideGenerated, showCalls, showHops, highlightGit, onlyChanged, folderDepth
 *   default to the ba11f31 values when omitted
 */
export class Graph extends CodeGraphEngine {
  componentDidMount() {
    super.componentDidMount();
    this.publishApi();
  }

  componentDidUpdate(prev) {
    super.componentDidUpdate(prev);
    if (prev.focusSet !== this.props.focusSet) this.applyFocusProp();
    this.publishApi();
  }

  applyFocusProp() {
    const next = this.props.focusSet;
    if (next == null) {
      if (this.state.focusOn) {
        this.restoreFocusPositions();
        this.patchFocus({ focusOn: false, focusPick: null, focusQuery: '' }, { heat: 0.02 });
      }
      return;
    }
    const seeds = next.seeds || [];
    this.patchFocus({
      focusOn: true,
      focusSeedMode: seeds.length >= 2 ? 'picked' : 'changed',
      focusSeeds: seeds,
      focusHops: next.hops ?? this.state.focusHops,
      focusDir: next.direction || next.dir || 'both',
      focusPins: next.pins || [],
      focusHideTests: next.hideTests !== false,
    });
  }

  zoomBy(factor) {
    const k0 = this.view?.k || 1;
    const k = Math.min(4, Math.max(0.08, k0 * factor));
    const cx = (this.w || 0) / 2;
    const cy = (this.h || 0) / 2;
    const r = k / k0;
    this.view.x = cx - (cx - this.view.x) * r;
    this.view.y = cy - (cy - this.view.y) * r;
    this.view.k = k;
    this.dirty = true;
    this.kick();
    this.publishApi();
  }

  setFilesMode(mode) {
    if (mode === 'focus') {
      if (!this.state.focusOn) this.toggleFocus();
      else this.queueFit({ all: true });
      return;
    }
    const show = () => {
      if (mode === 'changed') {
        this.setState({ onlyGit: true, highlightGit: true }, () => {
          this.applyFilter();
          const ns = (this.nodes || []).filter((n) => n.gitChanged && !n.off);
          if (ns.length) this.fitNodes(ns, { pad: 64, maxK: 2.8 });
          else this.queueFit({ all: true });
        });
      } else {
        this.setState({ onlyGit: false }, () => {
          this.applyFilter();
          this.queueFit({ all: true });
        });
      }
    };
    if (this.state.focusOn) {
      this.restoreFocusPositions();
      this.patchFocus({ focusOn: false, focusPick: null, focusQuery: '' }, { heat: 0.02 });
    }
    show();
  }

  resetView() {
    if (this.state.focusOn) this.restoreFocusPositions();
    this.setState({
      focusOn: false,
      onlyGit: false,
      query: '',
      hideTests: true,
      hideGenerated: true,
      showCalls: true,
      showHops: true,
      highlightGit: true,
      folderDepth: 2,
    }, () => {
      this.cells = null;
      this.frames = null;
      this.applyFilter();
      this.queueFit({ all: true });
      this.kick(1);
    });
  }

  summary() {
    const info = this.props.gitInfo;
    const files = info?.files || [];
    let adds = 0;
    let dels = 0;
    for (const f of files) {
      adds += Number(f.additions || 0);
      dels += Number(f.deletions || 0);
    }
    return {
      files: this.state.gitFileCount || files.length || 0,
      adds,
      dels,
      imports: 0,
      risky: 0,
    };
  }

  viewApi() {
    const v = this.renderVals();
    return {
      ...v,
      hideTests: this.state.hideTests,
      hideGenerated: this.state.hideGenerated,
      showCalls: this.state.showCalls,
      onlyChangedImports: false,
      toggleOnlyChangedImports: () => {},
      toggleTestsUnified: v.toggleTests,
      toggleApiHops: () => {
        const on = !(this.state.showCalls && this.state.showHops !== false);
        this.setState({ showCalls: on, showHops: on }, () => {
          if (!on) this.selectHop(null);
          this.applyFilter();
        });
      },
      setFilesMode: (mode) => this.setFilesMode(mode),
      resetView: () => this.resetView(),
      copyViewLink: () => {
        const url = window.location.href;
        navigator.clipboard?.writeText(url).then(() => this.setState({ focusCopied: 'Copied' }));
      },
      statusLine: v.statLine,
      graphSummary: this.summary(),
      zoomLabel: `${Math.round((this.view?.k || 1) * 100)}%`,
      hoverTip: null,
      emptyGraph: false,
      captureBanner: this.props.captureBanner || '',
    };
  }

  publishApi() {
    if (!this.props.onApi) return;
    const sig = [
      this.state.focusOn, this.state.onlyGit, this.state.hideTests, this.state.hideGenerated,
      this.state.showCalls, this.state.showHops, this.state.highlightGit, this.state.folderDepth,
      this.state.selId, this.state.selHopKey, this.state.panelTab, this.state.query,
      this.state.focusSeedMode, this.state.focusHops, this.state.focusDir, this.state.focusPick,
      this.state.focusCopied, (this.state.focusSeeds || []).join(','),
      (this.state.focusPins || []).join(','), this.state.gitSummary, this.state.gitFileCount,
      this.state.stats, this.state.code ? 1 : 0, this.state.codeDiff ? 1 : 0,
      Math.round((this.view?.k || 1) * 100),
    ].join('|');
    if (sig === this._apiSig) return;
    this._apiSig = sig;
    this.props.onApi(this.viewApi());
  }

  syncCaptureReady(ready) {
    super.syncCaptureReady(ready);
    const epoch = this.props.layoutEpoch;
    if (!ready || !epoch || !this.props.onLayoutFrame) return;
    if (this._reportedEpoch === epoch) return;
    this._reportedEpoch = epoch;
    this.props.onLayoutFrame(epoch);
  }

  render() {
    return <canvas ref={this.canvasRef} />;
  }
}

/** Map the public props onto the engine's existing liveGraph / gitInfo inputs. */
export function graphEngineProps(props) {
  const changed = props.changed === undefined ? props.gitInfo : normalizeChanged(props.changed);
  const liveGraph = props.liveGraph || (props.graph
    ? { graph: props.graph, endpoints: props.endpoints, soft: !!props.soft }
    : null);
  return { ...props, liveGraph, gitInfo: changed || null };
}
