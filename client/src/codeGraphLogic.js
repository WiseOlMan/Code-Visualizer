import React from 'react';
import {
  computeFocusView,
  createNodeIdIndex,
  decodeFocusQuery,
  defaultHops,
  encodeFocusQuery,
  focusStateJson,
  formatShaPill,
  isTestPath,
  normalizeGraphId,
  resolveChangedNodeId,
  shortDirLabel,
} from './focusView.js';
import { radiusFromLines, sideFromRadius, fillFractions, fallbackSummary } from './diffMark.js';


const asset = (_id, fallback) => fallback;

const INK = { bg: '#161826', text: '#e9e9ed', edge: '#75798c', call: '#9184d9', plate: '#161826' };
/** Branch-diff colors — neon green adds / edit rings; red deletions.
 *  Kept out of the folder palette so group greens never read as "added". */
const GIT = { add: '#2EFF7A', edit: '#2EFF7A', del: '#FF4D5E', delDim: '#FF4D5E99' };
const HOP_COLOR = {
  http: '#9184d9',
  call: '#b5abfc',
  'prisma-write': '#2EFF7A',
  'prisma-read': '#6ec8d4',
  'drizzle-write': '#2EFF7A',
  'drizzle-read': '#6ec8d4',
  job: '#c890d4',
};
const HOP_KIND_LABEL = {
  http: 'HTTP',
  call: 'CALL',
  'prisma-write': 'Prisma write',
  'prisma-read': 'Prisma read',
  'drizzle-write': 'DB write',
  'drizzle-read': 'DB read',
  job: 'JOB',
};

function hopKindOf(l) {
  if (!l) return null;
  if (l.kind === 'call') return 'http';
  if (l.kind === 'hop') return l.hop || 'call';
  return null;
}
/** Edges that belong to the branch diff: hops from a changed file, or
 *  import/call wires between two changed files. */
function linkIsGitChange(l) {
  if (!l?.s || !l?.t) return false;
  if (hopKindOf(l)) return !!l.s.gitChanged;
  return !!(l.s.gitChanged && l.t.gitChanged);
}
function hopColor(l) {
  return HOP_COLOR[hopKindOf(l)] || INK.edge;
}
function hopLabelOf(l) {
  if (l?.kind === 'call') {
    const url = (l.urls && l.urls[0]) || l.label || '/';
    return url.startsWith('HTTP') ? url : `HTTP ${url}`;
  }
  if (l?.label) return l.label;
  return '';
}
function hopKeyOf(l) {
  if (!l) return null;
  return l._key || `${l.kind}|${l.s?.id || ''}=>${l.t?.id || ''}|${hopLabelOf(l)}`;
}
function nodeSide(n) {
  return sideFromRadius(n?.r);
}
function linkCurve(l) {
  const end = l.t.isEndpoint ? socketPort(l.t, l.s.x, l.s.y) : { x: l.t.x, y: l.t.y };
  const start = l.s.isEndpoint ? socketPort(l.s, l.t.x, l.t.y) : { x: l.s.x, y: l.s.y };
  const mx = (start.x + end.x) / 2, my = (start.y + end.y) / 2;
  const dx = end.x - start.x, dy = end.y - start.y;
  const typed = hopKindOf(l);
  const bow = typed ? 0.045 : 0.09;
  return { start, end, cx: mx - dy * bow, cy: my + dx * bow };
}
function bezierAt(start, c, end, t) {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * c.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * c.y + t * t * end.y,
  };
}
function distToCurve(p, start, c, end) {
  let best = 1e9;
  for (let i = 0; i <= 20; i++) {
    const q = bezierAt(start, c, end, i / 20);
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

function normGitStatus(status) {
  const s = String(status || '').toUpperCase().slice(0, 1);
  if (s === 'A' || s === '?' || s === 'C') return 'A';
  if (s === 'D') return 'D';
  if (s === 'M' || s === 'R' || s === 'T' || s === 'U') return 'M';
  return s ? 'M' : null;
}

/** Folder fills when branch colors are on — mute so only git A/M/D pop. */
function muteFolderColor(c) {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/i.exec(String(c || ''));
  if (m) return `oklch(${(+m[1] * 0.52).toFixed(3)} ${(+m[2] * 0.12).toFixed(3)} ${m[3]})`;
  return '#3a3d4c';
}

/* ---------- grouping: derived from the repo's own folder tree ---------- */
// Nothing here is repo-specific — drop any codebase in and the palette
// reorganises around whatever top-level structure it actually has.
const MAX_GROUPS = 11;
// Hues deliberately skip ~120–160 (lime/green) reserved for git adds/edits.
const GROUP_HUES = [220, 255, 290, 325, 15, 40, 55, 195, 245, 340, 75];
function deriveGroups(ids) {
  const count = {};
  const keyOf = id => {
    const parts = id.split('/');
    if (parts.length <= 2) return parts[0] || '(root)';
    return parts.slice(0, 2).join('/');
  };
  for (const id of ids) count[keyOf(id)] = (count[keyOf(id)] || 0) + 1;
  // fold thin second-level folders back into their parent
  const folded = {};
  for (const k in count) {
    const target = count[k] >= 3 ? k : k.split('/')[0];
    folded[target] = (folded[target] || 0) + count[k];
  }
  const ranked = Object.keys(folded).sort((a, b) => folded[b] - folded[a]).slice(0, MAX_GROUPS);
  const prefixes = ranked.sort((a, b) => b.length - a.length);
  const colors = {};
  ranked.forEach((k, i) => {
    const h = GROUP_HUES[i % GROUP_HUES.length];
    colors[k] = `oklch(0.72 0.11 ${h})`;
  });
  const label = k => k.split('/').pop();
  return {
    of(id) {
      for (const p of prefixes) if (id === p || id.startsWith(p + '/')) return { key: p, label: label(p), color: colors[p] };
      return { key: '(other)', label: 'other', color: '#9397ab' };
    },
    keys: ranked.slice().sort((a, b) => folded[b] - folded[a]),
    label, colorOf: k => colors[k] || '#9397ab',
  };
}

/* ---------- endpoint detection (framework-shaped paths) ---------- */
// Mirrors tools/extract-graph.mjs, and only used when endpoints.json is absent
// or does not mention a file — so a repo with no precomputed endpoint pass
// still shows its routes as sockets.
const ENDPOINT_PATH = [
  /(^|\/)app\/.*\/route\.[jt]sx?$/,
  /(^|\/)pages\/api\//,
  // Controllers are implementation, not HTTP sockets.
  /(^|\/)(routes|handlers|endpoints)\/.+\.[jt]sx?$/,
  /(^|\/)api\/.+\.[jt]sx?$/,
];
const looksLikeEndpoint = id =>
  !/\.(test|spec)\./.test(id) &&
  !/(^|\/)(tests?|__tests__|spec)(\/|$)/.test(id) &&
  !/(^|\/)(backend_client|__generated__|generated|\.openapi-generator|__mocks__|http-mocks|cypress)(\/|$)/.test(id) &&
  ENDPOINT_PATH.some(re => re.test(id));
function urlFromPath(id) {
  if (/\/route\.[jt]sx?$/.test(id)) return '/' + id.replace(/^.*?\bapp\//, '').replace(/\/route\.[jt]sx?$/, '').replace(/\/?\([^/]*\)/g, '');
  if (/(^|\/)pages\/api\//.test(id)) return '/' + id.replace(/^.*?\bpages\//, '').replace(/\.[jt]sx?$/, '').replace(/\/index$/, '');
  if (/(^|\/)api\//.test(id)) return '/' + id.replace(/^.*?\bapi\//, 'api/').replace(/\.[jt]sx?$/, '').replace(/\/index$/, '');
  return '/' + id.replace(/^.*?\b(routes|handlers|endpoints)\//, '').replace(/\.[jt]sx?$/, '');
}

/* ---------- generated / codegen noise ---------- */
function isGenerated(id) {
  return (
    /(^|\/)(\.next|dist|build|coverage|out|storybook-static|__generated__|generated|\.openapi-generator)(\/|$)/.test(id) ||
    /(^|\/)(backend_client|__mocks__|http-mocks)(\/|$)/.test(id) ||
    /\.(generated|gen)\.[jt]sx?$/.test(id)
  );
}

/* ---------- labels ---------- */
const AMBIGUOUS = new Set(['route.ts', 'route.tsx', 'route.js', 'page.tsx', 'page.ts', 'page.jsx', 'layout.tsx', 'index.ts', 'index.tsx', 'index.js', 'types.ts', 'utils.ts', 'client.ts', 'handler.ts', 'controller.ts']);
function displayName(id, endpointUrl) {
  if (endpointUrl) return endpointUrl;
  const parts = id.split('/');
  const file = parts[parts.length - 1];
  if (!AMBIGUOUS.has(file)) return file;
  const base = file.replace(/\.(tsx?|jsx?)$/, '');
  let dirs = parts.slice(0, -1);
  if (base === 'route' || base === 'page' || base === 'layout') {
    if (dirs[0] === 'app' || dirs[0] === 'src' || dirs[0] === 'pages') dirs = dirs.slice(1);
    if (dirs[0] === 'api') dirs = dirs.slice(1);
    const tail = dirs.slice(-3).join('/');
    if (!tail) return base === 'page' ? '/ home' : '/' + base;
    if (base === 'layout') return tail + ' layout';
    return '/' + tail;
  }
  const parent = dirs[dirs.length - 1] || '';
  return parent ? parent + '/' + base : file;
}

function tidy(t) {
  return t.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/,? \)/g, ')').replace(/,\)/g, ')').trim();
}
function matchBalanced(src, from, open, close) {
  const start = src.indexOf(open, from);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === open) depth++;
    else if (c === close) { depth--; if (!depth) return src.slice(start, i + 1); }
  }
  return null;
}
function extractSignature(src, sym) {
  const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('export\\s+(?:async\\s+)?(function|const|let|var|interface|type|class)\\s+' + esc + '\\b', 'm');
  const m = re.exec(src);
  if (!m) return null;
  const kind = m[1];
  const after = m.index + m[0].length;

  if (kind === 'function' || kind === 'class') {
    const params = matchBalanced(src, after, '(', ')');
    if (!params) return null;
    const tail = src.slice(src.indexOf(params, after) + params.length);
    const stop = tail.search(/\{|;|\n/);
    const ret = tidy(tail.slice(0, stop < 0 ? 0 : stop));
    return (tidy(params) + (ret ? ' ' + ret : '')).replace(/\) :/g, '):');
  }
  if (kind === 'interface') {
    const body = matchBalanced(src, after, '{', '}');
    const fields = body ? (body.match(/^\s*\w+\??\s*:/gm) || []).length : 0;
    return fields ? 'interface · ' + fields + ' fields' : 'interface';
  }
  const eq = src.indexOf('=', after);
  const nl = src.indexOf('\n', after);
  if (kind === 'type') {
    const val = tidy(src.slice(eq + 1, eq + 220).split(';')[0]);
    return 'type = ' + (val.length > 120 ? val.slice(0, 120) + '…' : val);
  }
  const ann = tidy(src.slice(after, eq > 0 && (nl < 0 || eq < nl) ? eq : nl));
  const rhs = eq > 0 ? src.slice(eq + 1).replace(/^\s+/, '') : '';
  if (/^(async\s*)?\(/.test(rhs) || /^(async\s*)?[\w$]+\s*=>/.test(rhs)) {
    const params = matchBalanced(rhs, 0, '(', ')');
    if (params) return tidy(params) + (ann ? ' ' + ann : '') + ' ⇒';
  }
  if (rhs.startsWith('{')) {
    const body = matchBalanced(rhs, 0, '{', '}');
    const keys = body ? (body.match(/^\s*[\w"'\[\]$]+\s*:/gm) || []).length : 0;
    return (ann || 'object') + (keys ? ' · ' + keys + ' keys' : '');
  }
  if (rhs.startsWith('[')) {
    const body = matchBalanced(rhs, 0, '[', ']');
    const items = body ? body.split(',').length : 0;
    return (ann || 'array') + (items ? ' · ' + items + ' items' : '');
  }
  const val = tidy(rhs.split('\n')[0]).replace(/;$/, '');
  return ann || (val ? '= ' + (val.length > 80 ? val.slice(0, 80) + '…' : val) : 'value');
}

/* ---------- the female-connector glyph ---------- */
// A receptacle: dark cavity behind a coloured shell, with contact slots.
// Drawn in world units so it scales with the view like every other node.
function socketBox(n) {
  const w = Math.max(15, n.r * 2.7), h = Math.max(10, n.r * 1.75);
  return { w, h, x0: n.x - w / 2, y0: n.y - h / 2 };
}
function drawSocket(ctx, n, k, alpha, emphasis, fillOverride, dashed) {
  const shell = fillOverride || n.color;
  const { w, h, x0, y0 } = socketBox(n);
  const r = Math.min(h / 2.4, 4);
  ctx.globalAlpha = alpha * 0.9;
  ctx.fillStyle = shell;
  ctx.beginPath(); ctx.roundRect(x0, y0, w, h, r); ctx.fill();

  const inset = Math.max(1.6, h * 0.17);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = INK.bg;
  ctx.beginPath();
  ctx.roundRect(x0 + inset, y0 + inset, w - inset * 2, h - inset * 2, Math.max(1, r - inset * 0.5));
  ctx.fill();

  // contact slots — three of them reads unmistakably as a socket at any size
  const pins = w > 26 ? 3 : 2;
  const pw = Math.max(1.1, w * 0.075), ph = (h - inset * 2) * 0.55;
  ctx.globalAlpha = alpha * 0.95;
  ctx.fillStyle = shell;
  for (let i = 0; i < pins; i++) {
    const cx = x0 + w * ((i + 1) / (pins + 1));
    ctx.beginPath();
    ctx.roundRect(cx - pw / 2, n.y - ph / 2, pw, ph, pw / 2);
    ctx.fill();
  }
  if (emphasis) {
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 2 / k;
    ctx.strokeStyle = emphasis;
    if (dashed) ctx.setLineDash([3 / k, 2.5 / k]);
    ctx.beginPath(); ctx.roundRect(x0 - 2, y0 - 2, w + 4, h + 4, r + 2); ctx.stroke();
    if (dashed) ctx.setLineDash([]);
  }
}
// Where a wire should meet the shell, coming from (fx, fy)
function socketPort(n, fx, fy) {
  const { w, h } = socketBox(n);
  const dx = fx - n.x, dy = fy - n.y;
  const s = Math.max(Math.abs(dx) / (w / 2 + 3), Math.abs(dy) / (h / 2 + 3)) || 1;
  return { x: n.x + dx / s, y: n.y + dy / s };
}

/* ---------- collision ---------- */
// Every node has a footprint: circles their radius, sockets their shell box.
// Overlap is resolved as a hard positional correction after the force pass,
// so nothing ever ends up sitting on top of anything else.
const NODE_GAP = 4;
function extents(n) {
  if (!n.isEndpoint) return { hw: n.r, hh: n.r, round: true };
  const b = socketBox(n);
  return { hw: b.w / 2, hh: b.h / 2, round: false };
}
function separateNodes(ns, iterations) {
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i], ea = extents(a);
      for (let j = i + 1; j < ns.length; j++) {
        const b = ns[j], eb = extents(b);
        let dx = b.x - a.x, dy = b.y - a.y;
        let px, py;
        if (ea.round && eb.round) {
          const need = ea.hw + eb.hw + NODE_GAP;
          const d2 = dx * dx + dy * dy;
          if (d2 >= need * need) continue;
          const d = Math.sqrt(d2) || 0.01;
          if (d < 0.02) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; }
          const push = (need - d) / 2;
          px = (dx / d) * push; py = (dy / d) * push;
        } else {
          const ox = ea.hw + eb.hw + NODE_GAP - Math.abs(dx);
          const oy = ea.hh + eb.hh + NODE_GAP - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          if (ox < oy) { px = (dx < 0 ? -ox : ox) / 2; py = 0; }
          else { px = 0; py = (dy < 0 ? -oy : oy) / 2; }
        }
        if (!a.fixed) { a.x -= px; a.y -= py; }
        if (!b.fixed) { b.x += px; b.y += py; }
        if (a.fixed && !b.fixed) { b.x += px; b.y += py; }
        if (b.fixed && !a.fixed) { a.x -= px; a.y -= py; }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

const FOLDER_PAD = 18;
function folderRects(ns) {
  const by = {};
  for (const n of ns) {
    const e = extents(n);
    const r = by[n.gkey] || (by[n.gkey] = { key: n.gkey, label: n.g, color: n.gcolor, n: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    r.n++;
    r.x0 = Math.min(r.x0, n.x - e.hw); r.x1 = Math.max(r.x1, n.x + e.hw);
    r.y0 = Math.min(r.y0, n.y - e.hh); r.y1 = Math.max(r.y1, n.y + e.hh);
  }
  return Object.values(by).map(r => ({
    ...r,
    x0: r.x0 - FOLDER_PAD, y0: r.y0 - FOLDER_PAD - 9,
    x1: r.x1 + FOLDER_PAD, y1: r.y1 + FOLDER_PAD,
  }));
}

export class CodeGraphEngine extends React.Component {
  state = {
    query: '', selId: null, selHopKey: null, code: null, codeDiff: null, sigTick: 0, labelTick: 0, panelTab: 'details',
    folderDepth: 2, hideTests: true, hideGenerated: true,
    showCalls: true, showHops: true, highlightGit: true, onlyGit: false, onlyChangedImports: false,
    hoverId: null, zoomPct: 100,
    branchInput: '', compareInput: '',
    stats: '', repoName: '',
    gitSummary: '', gitHeadLabel: '', gitBaseLabel: '', gitPr: null, gitBaseNote: '', gitBaseSource: '',
    focusOn: false, focusSeedMode: 'changed', focusSeeds: [], focusHops: 1, focusDir: 'both',
    focusPins: [], focusHideTests: true, focusBase: '', focusQuery: '', focusPick: null,
    focusHopsTouched: false, focusCopied: '', focusSummary: '',
    gitStale: false, gitMissing: 0, gitSourcesNewer: 0, gitStaleReason: null, gitFileCount: 0,
  };

  constructor(p) {
    super(p);
    this.canvasRef = React.createRef();
    this.legendRef = React.createRef();
    this.hopCardRef = React.createRef();
    this.tipRef = React.createRef();
    this.view = { x: 0, y: 0, k: 1 };
    this.nodes = []; this.links = []; this.byId = {};
    this.hover = null; this.hoverHop = null; this.drag = null; this.dragFolder = null; this.pan = null;
    try {
      const params = new URLSearchParams(location.search);
      this._folderForces = params.get('folderGravity') !== '0';
      this._debugRects = params.get('rects') === '1';
    } catch { this._folderForces = true; }
    this.alpha = 1;
    if (p.active !== false && typeof window !== 'undefined') {
      const fromUrl = decodeFocusQuery(window.location.search);
      if (fromUrl.on) {
        this._viewModePinned = true;
        this.state = {
          ...this.state,
          focusOn: true,
          focusSeedMode: fromUrl.seedMode,
          focusSeeds: fromUrl.seeds,
          focusHops: fromUrl.hops,
          focusDir: fromUrl.direction,
          focusPins: fromUrl.pins,
          focusHideTests: fromUrl.hideTests,
          focusBase: fromUrl.base,
          focusHopsTouched: true,
        };
      }
    }
  }

  componentDidMount() {
    const cv = this.canvasRef.current;
    if (cv && window.ResizeObserver) {
      this._ro = new ResizeObserver(() => {
        if (this._paused || this.props.active === false) return;
        const prevW = this.w, prevH = this.h;
        this.resize();
        // Selecting a node reflows the details panel and nudges the canvas by a
        // few pixels — that must not trigger a full-graph refit (it undoes zoom).
        const dw = Math.abs((this.w || 0) - (prevW || 0));
        const dh = Math.abs((this.h || 0) - (prevH || 0));
        if (!prevW || !prevH || dw > 40 || dh > 40) this.queueFit();
        this.kick(0.02);
      });
      this._ro.observe(cv);
    }
    this.drawLegend();
    if (this.props.liveGraph?.graph) {
      this.applyGraph(this.props.liveGraph.graph, this.props.liveGraph.endpoints, { soft: !!this.props.liveGraph.soft });
    } else if (!this.props.skipInitialLoad) {
      this.loadData();
    }
    if (this.props.active !== false) this.resumeEngine();
    else this.pauseEngine();
    if (this.state.focusOn && this.state.focusBase && this.props.onCompareBase) {
      this.props.onCompareBase(this.state.focusBase);
    }
  }

  pauseEngine() {
    this._paused = true;
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = null; }
    if (window.__codeGraph === this) window.__codeGraph = null;
  }

  resumeEngine() {
    this._paused = false;
    this._dead = false;
    const prev = window.__codeGraph;
    if (prev && prev !== this) prev.pauseEngine();
    window.__codeGraph = this;
    // Inactive tabs used to be display:none (0×0 canvas). Refit once we have real size.
    requestAnimationFrame(() => {
      if (this._paused || this._dead) return;
      this.resize();
      if (this.nodes?.length) this.queueFit({ all: true });
      this.dirty = true;
      this.kick(0.15);
    });
  }

  loadData() {
    this._src = {};
    this._pending = {};
    this._sigs = {};
    Promise.all([
      fetch('/api/graph').then(r => {
        if (!r.ok) throw new Error('graph missing');
        return r.json();
      }),
      fetch('/api/endpoints').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([g, e]) => this.init(g, e)).catch(err => console.error('[cge] graph load failed', err));
  }

  /** Apply a graph snapshot. soft=true keeps existing node positions while links grow in. */
  applyGraph(d, ep, { soft = false } = {}) {
    if (!d) return;
    if (!soft || !this.nodes?.length || this.state.repoName !== (d.repo || this.state.repoName)) {
      this.init(d, ep || { endpoints: [], calls: [], hops: [] });
      return;
    }
    const prevPos = Object.fromEntries(this.nodes.map(n => [n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy }]));
    this.init(d, ep || { endpoints: [], calls: [], hops: [] });
    for (const n of this.nodes) {
      const p = prevPos[n.id];
      if (!p) continue;
      n.x = p.x; n.y = p.y; n.vx = p.vx * 0.3; n.vy = p.vy * 0.3;
    }
    this._needsFit = false;
    this.kick(0.25);
  }

  componentDidUpdate(prev) {
    if (this.props.layoutEpoch !== prev.layoutEpoch) {
      this._reportedEpoch = null;
    }
    if (prev.active !== this.props.active) {
      if (this.props.active === false) this.pauseEngine();
      else {
        this.resumeEngine();
        this.writeFocusUrl();
      }
    }
    if (this.props.query !== undefined && this.props.query !== prev.query && this.props.query !== this.state.query) {
      this.setState({ query: this.props.query }, () => this.kick());
    }
    if (this.props.focusToken && this.props.focusToken !== prev.focusToken && this.props.focusNodeId) {
      this.select(this.props.focusNodeId);
      if (this.props.focusPanel === 'source') this.setState({ panelTab: 'source' });
    }
    this.publishApi();
    if (this.hover || this.state.hoverId) {
      requestAnimationFrame(() => { if (!this._dead) this.positionTooltip(); });
    }
    if (prev.viewActive !== this.props.viewActive) {
      this.syncCaptureReady(!!this._captureReady);
    }
    if (prev.sidebarOpen !== this.props.sidebarOpen) {
      this._legendDrawn = false;
      requestAnimationFrame(() => { this.resize(); this.kick(0.02); });
    }
    if (!prev.initialOnlyGit && this.props.initialOnlyGit && !this._viewModePinned && this.state.gitFileCount > 0 && !this.state.focusOn) {
      this.enterDefaultFocus();
    }
    if (prev.reloadToken !== this.props.reloadToken) {
      this._legendDrawn = false;
      // Live stream updates push graphs via ref; token-only reloads fetch from disk.
      if (!this.props.liveGraph) this.loadData();
    }
    if (this.props.liveGraph && this.props.liveGraph !== prev.liveGraph) {
      const { graph, endpoints, soft } = this.props.liveGraph;
      this.applyGraph(graph, endpoints, { soft: !!soft });
      this.applyGitOverlay(this.props.gitInfo);
    }
    if (this.props.gitInfo !== prev.gitInfo) {
      this.invalidateSourceDiffs();
      this.applyGitOverlay(this.props.gitInfo);
      const sel = this.state.selId && this.byId[this.state.selId];
      if (sel?.gitChanged) {
        this.sourceDiff(sel.id).then((d) => {
          if (this.state.selId === sel.id) this.setState({ codeDiff: d });
        });
      } else if (this.state.codeDiff) {
        this.setState({ codeDiff: null });
      }
    }
    this.drawLegend();
  }

  componentWillUnmount() {
    this.pauseEngine();
    if (this._ro) this._ro.disconnect();
    for (const [ev, fn] of this._winListeners || []) window.removeEventListener(ev, fn);
    this._winListeners = [];
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    this._dead = true;
  }

  drawLegend() {
    const cv = this.legendRef.current;
    if (!cv || this._legendDrawn) return;
    this._legendDrawn = true;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.save(); ctx.scale(2, 2);
    drawSocket(ctx, { x: 13, y: 6.5, r: 5.2, color: INK.call }, 1, 1, null);
    ctx.restore();
  }

  source(id) {
    this._src = this._src || {};
    if (this._src[id] !== undefined) return Promise.resolve(this._src[id]);
    if (this._pending && this._pending[id]) return this._pending[id];
    this._pending = this._pending || {};
    const root = this.props.workspaceRoot;
    let url = '/api/source?path=' + encodeURIComponent(id);
    if (root) url += '&root=' + encodeURIComponent(root);
    this._pending[id] = fetch(url)
      .then(r => (r.ok ? r.text() : null))
      .catch(() => null)
      .then(t => { this._src[id] = t; return t; });
    return this._pending[id];
  }

  sourceDiff(id) {
    this._diffGen = this._diffGen || 0;
    const gen = this._diffGen;
    const base = this.props.gitInfo?.baseLabel || this.props.gitInfo?.base || '';
    const cacheKey = `${base}\n${id}`;
    this._diff = this._diff || {};
    this._diffPending = this._diffPending || {};
    if (this._diff[cacheKey] !== undefined) return Promise.resolve(this._diff[cacheKey]);
    if (this._diffPending[cacheKey]) return this._diffPending[cacheKey];
    const root = this.props.workspaceRoot;
    let url = '/api/source/diff?path=' + encodeURIComponent(id);
    if (root) url += '&root=' + encodeURIComponent(root);
    if (base) url += '&base=' + encodeURIComponent(base);
    const pr = this.props.comparePr || '';
    if (pr) url += '&pr=' + encodeURIComponent(pr);
    this._diffPending[cacheKey] = fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => {
        if (gen !== this._diffGen) return null;
        const payload = d?.lines?.length ? d : null;
        this._diff[cacheKey] = payload;
        delete this._diffPending[cacheKey];
        return payload;
      });
    return this._diffPending[cacheKey];
  }

  /** Drop cached diffs when the change set moves so Source stays honest. */
  invalidateSourceDiffs() {
    this._diffGen = (this._diffGen || 0) + 1;
    this._diff = {};
    this._diffPending = {};
  }

  sig(fileId, sym) {
    this._sigs = this._sigs || {};
    const key = fileId + '#' + sym;
    if (this._sigs[key] !== undefined) return this._sigs[key];
    const src = (this._src || {})[fileId];
    if (src == null) return '';
    const out = extractSignature(src, sym) || '';
    this._sigs[key] = out;
    return out;
  }

  loadSignatures(node) {
    if (!node) return;
    const ids = new Set([node.id]);
    for (const l of this.links) if (!l.off && l.kind === 'import' && l.s === node) ids.add(l.t.id);
    Promise.all([...ids].map(id => this.source(id))).then(() => {
      if (this.state.selId === node.id) this.setState(st => ({ sigTick: st.sigTick + 1 }));
    });
  }

  neighborsOf(node) {
    const out = [node];
    const seen = new Set([node.id]);
    for (const l of this.activeLinks || this.links) {
      if (l.off) continue;
      const other = l.s === node ? l.t : l.t === node ? l.s : null;
      if (!other || other.off || seen.has(other.id)) continue;
      seen.add(other.id);
      out.push(other);
    }
    return out;
  }

  /** Full import/call neighborhood, ignoring onlyGit/hide filters — used to reveal
   *  connected files when hovering a branch-changed node. */
  graphNeighbors(node) {
    if (!node) return [];
    const out = [];
    const seen = new Set([node.id]);
    const showCalls = this.state.showCalls;
    for (const l of this.links || []) {
      if (l.kind === 'call' && !showCalls) continue;
      if (l.kind === 'hop' && this.state.showHops === false) continue;
      const other = l.s === node ? l.t : l.t === node ? l.s : null;
      if (!other || seen.has(other.id)) continue;
      seen.add(other.id);
      out.push(other);
    }
    return out;
  }

  hopLinkByKey(key) {
    if (!key) return null;
    return (this.links || []).find((l) => hopKeyOf(l) === key) || null;
  }

  /** Active edges plus, when a changed file is focused, its filtered-out wires. */
  graphDrawLinks(focus) {
    const linkList = [];
    const seenLink = new Set();
    for (const l of (this.activeLinks || this.links || [])) {
      seenLink.add(l);
      linkList.push(l);
    }
    if (focus?.gitChanged && !this.state.focusOn) {
      for (const l of this.links || []) {
        if (seenLink.has(l)) continue;
        if (l.kind === 'call' && !this.state.showCalls) continue;
        if (l.kind === 'hop' && this.state.showHops === false) continue;
        if (l.s !== focus && l.t !== focus) continue;
        linkList.push(l);
      }
    }
    return linkList;
  }

  fitNodes(ns, { pad = 56, maxK = 2.6, minSpan = 80, padRight = 0, padBottom = 72 } = {}) {
    if (!ns?.length || !this.w || !this.h) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ns) {
      const e = extents(n);
      x0 = Math.min(x0, n.x - e.hw); x1 = Math.max(x1, n.x + e.hw);
      y0 = Math.min(y0, n.y - e.hh); y1 = Math.max(y1, n.y + e.hh);
    }
    // Keep a little air around sparse neighborhoods so a 1–2 node focus doesn't overzoom
    const midX = (x0 + x1) / 2, midY = (y0 + y1) / 2;
    if (x1 - x0 < minSpan) { x0 = midX - minSpan / 2; x1 = midX + minSpan / 2; }
    if (y1 - y0 < minSpan) { y0 = midY - minSpan / 2; y1 = midY + minSpan / 2; }
    const padL = pad, padT = pad + 8, padR = pad + padRight, padB = pad + padBottom;
    const availW = Math.max(80, this.w - padL - padR), availH = Math.max(80, this.h - padT - padB);
    const k = Math.min(maxK, Math.max(0.18, Math.min(availW / (x1 - x0 || 1), availH / (y1 - y0 || 1))));
    this.view.k = k;
    this.view.x = padL + (availW - (x1 - x0) * k) / 2 - x0 * k;
    this.view.y = padT + (availH - (y1 - y0) * k) / 2 - y0 * k;
    this.dirty = true;
    this.noteZoom();
    this.kick();
  }

  // Frame the selected node and every connected neighbor so hub files
  // (e.g. database.js) keep their full star on screen.
  fitSelection(node) {
    if (!node) return;
    const ns = this.neighborsOf(node);
    // Sparse leaves get a comfortable close-up; dense hubs size to their bbox.
    const minSpan = ns.length <= 3 ? 180 : 120;
    this.fitNodes(ns, { pad: 72, maxK: 2.15, minSpan, padRight: 400, padBottom: 88 });
  }

  /** Queue a camera refit. While a node is selected, keep focus on its neighborhood. */
  queueFit({ all = false } = {}) {
    this._forceFitAll = !!all;
    this._needsFit = true;
    this._settle = 0;
    this.kick(0.05);
  }

  applyFit() {
    if (this._forceFitAll) {
      this.fit();
      return;
    }
    const sel = this.state.selId && this.byId[this.state.selId];
    if (sel && !sel.off) this.fitSelection(sel);
    else this.fit();
  }

  select(id) {
    const node = id ? this.byId[id] : null;
    this.resetLabelCycle(node?.id || null);
    // Selecting must win over any in-flight full-graph settle-fit.
    this._forceFitAll = false;
    this._needsFit = false;
    this._settle = 0;
    if (node) this.fitSelection(node);
    const openSource = !!(node && node.gitChanged);
    this.setState({
      selId: id, selHopKey: node ? null : this.state.selHopKey, code: null, codeDiff: null,
      panelTab: openSource ? 'source' : 'details',
    }, () => {
      if (!node || this.state.selId !== node.id) return;
      this._needsFit = false;
      this._forceFitAll = false;
      this.fitSelection(this.byId[node.id] || node);
      // Panel reflow can race a resize; re-assert focus after layout.
      requestAnimationFrame(() => {
        if (this.state.selId !== node.id) return;
        this._needsFit = false;
        this._forceFitAll = false;
        this.fitSelection(this.byId[node.id] || node);
      });
    });
    if (!node) { this.fit(); this.kick(); return; }
    this.source(node.id).then(t => { if (this.state.selId === node.id) this.setState({ code: t }); });
    if (node.gitChanged) {
      this.sourceDiff(node.id).then((d) => {
        if (this.state.selId === node.id) this.setState({ codeDiff: d });
      });
    }
    this.loadSignatures(node);
    this.kick();
  }

  resetLabelCycle(anchorId) {
    this._labelAnchor = anchorId || null;
    this.labelCycleIndex = 0;
  }

  labelRing() {
    const focus = this.hover || (this.state.selId && this.byId[this.state.selId]);
    if (!focus || (focus.off && !focus.gitChanged)) return [];
    // Changed-file focus: cycle through the real graph neighborhood, not just
    // the filtered "changed only" set.
    if (focus.gitChanged) return [focus, ...this.graphNeighbors(focus)];
    return this.neighborsOf(focus);
  }

  labeledNode() {
    const ring = this.labelRing();
    if (!ring.length) return null;
    const focus = ring[0];
    if (this._labelAnchor !== focus.id) this.resetLabelCycle(focus.id);
    const i = ((this.labelCycleIndex || 0) % ring.length + ring.length) % ring.length;
    return ring[i];
  }

  cycleLabel(dir = 1) {
    const ring = this.labelRing();
    if (ring.length < 2) return false;
    this.labelCycleIndex = ((this.labelCycleIndex || 0) + dir + ring.length) % ring.length;
    this.setState((st) => ({ labelTick: (st.labelTick || 0) + 1 }));
    this.kick();
    return true;
  }

  init(d, ep) {
    const cv = this.canvasRef.current; if (!cv) return;
    this.resize();
    const W = this.w || 900, H = this.h || 600;

    const epList = ((ep && ep.endpoints) || []).filter(e => !/(^|\/)controllers\//.test(e.id));
    const calls = (ep && ep.calls) || [];
    const hops = (ep && ep.hops) || [];
    this.endpointById = Object.fromEntries(epList.map(e => [e.id, e]));

    // union of everything referenced anywhere — endpoints and callers the
    // import pass may not have reached still get a node
    const ids = new Set(d.nodes.map(n => n.id));
    for (const e of epList) ids.add(e.id);
    for (const c of calls) { ids.add(c.source); ids.add(c.target); }
    for (const h of hops) { ids.add(h.source); ids.add(h.target); }
    const raw = Object.fromEntries(d.nodes.map(n => [n.id, n]));

    this.groups = deriveGroups([...ids]);
    const callIn = {};
    for (const c of calls) callIn[c.target] = (callIn[c.target] || 0) + 1;

    this.nodes = [...ids].map(id => {
      const base = raw[id] || {
        id, name: id.split('/').pop(), inDeg: 0, outDeg: 0,
        synthetic: /^(prisma|jobs|db)\//.test(id),
      };
      const g = this.groups.of(id);
      const meta = base.synthetic ? null
        : (this.endpointById[id] || (looksLikeEndpoint(id) ? { id, url: urlFromPath(id), methods: [] } : null));
      if (meta && !this.endpointById[id]) this.endpointById[id] = meta;
      const gi = this.groups.keys.indexOf(g.key);
      const a = ((gi < 0 ? this.groups.keys.length : gi) / (this.groups.keys.length + 1)) * Math.PI * 2;
      const weight = (base.inDeg || 0) + (callIn[id] || 0);
      const lines = base.lines || 0;
      return {
        ...base, g: g.label, gkey: g.key, gcolor: g.color, color: meta ? INK.call : g.color,
        isEndpoint: !!meta, url: meta ? meta.url : null,
        label: displayName(id, meta ? meta.url : null),
        lines,
        x: W / 2 + Math.cos(a) * Math.min(W, H) * 0.3 + (Math.random() - 0.5) * 110,
        y: H / 2 + Math.sin(a) * Math.min(W, H) * 0.3 + (Math.random() - 0.5) * 110,
        vx: 0, vy: 0,
        r: 3.5 + Math.sqrt(weight) * 3.2,
      };
    });
    // endpoints keep their folder colour as a tint but read as sockets;
    // give them the accent so the receptacle layer is legible as one system
    this.byId = Object.fromEntries(this.nodes.map(n => [n.id, n]));

    this.links = [
      ...d.links.map(l => ({ ...l, kind: 'import', s: this.byId[l.source], t: this.byId[l.target] })),
      ...calls.map(c => ({
        ...c,
        kind: 'call',
        role: c.role || 'direct',
        via: c.via || null,
        symbols: [],
        s: this.byId[c.source],
        t: this.byId[c.target],
      })),
      ...hops.map(h => ({
        ...h,
        kind: 'hop',
        hop: h.hop,
        label: h.label,
        fields: h.fields || [],
        protected: h.protected || [],
        s: this.byId[h.source],
        t: this.byId[h.target],
        _key: `${h.hop}|${h.source}=>${h.target}|${h.label}`,
      })),
    ].filter(l => l.s && l.t);

    this.applyFilter();
    const gc = {};
    for (const n of this.nodes) gc[n.gkey] = (gc[n.gkey] || 0) + 1;
    this.groupCounts = gc;
    if (!this._bound) { this.bindEvents(cv); this._bound = true; }
    this.queueFit({ all: true });
    const nEp = this.nodes.filter(n => n.isEndpoint).length;
    const nCalls = calls.filter(c => !c.role || c.role === 'direct').length;
    this.setState({
      repoName: (d.repo || 'codebase'),
      selHopKey: null,
      stats: `${this.nodes.length} files · ${d.links.length} imports · ${nEp} endpoints · ${nCalls} calls · ${hops.length} hops`,
    });
    this.applyGitOverlay(this.props.gitInfo);
    this.kick(1);
    this.publishApi();
    requestAnimationFrame(() => { if (!this._dead) this.positionTooltip(); });
  }

  settleOverlay(epoch, patch, after) {
    const generation = (this._overlayGen = (this._overlayGen || 0) + 1);
    this.setState(patch, () => {
      if (this._dead || this._overlayGen !== generation) return;
      if (after) after();
      this._overlaySettled = this.props.layoutEpoch === epoch;
      this.kick();
    });
  }

  gitMarksMissing(byStatus) {
    if (!this.nodes?.length) return false;
    for (const n of this.nodes) {
      const want = byStatus.get(n.id) || null;
      if ((n.gitStatus || null) !== want || !!n.gitChanged !== !!want) return true;
    }
    for (const id of byStatus.keys()) {
      if (!this.byId?.[id]) return true;
    }
    return false;
  }

  applyGitOverlay(gitInfo) {
    const epoch = this.props.layoutEpoch || '';
    this._overlaySettled = false;
    const files = gitInfo?.files || [];
    const byStatus = new Map();
    const byDiff = new Map();
    const rank = { A: 3, M: 2, D: 1 };
    const idIndex = createNodeIdIndex((this.nodes || []).filter((n) => !n.gitGhost).map((n) => n.id));
    for (const f of files) {
      const rawId = f.graphId || f.path || '';
      if (!rawId) continue;
      const st = normGitStatus(f.status);
      if (!st) continue;
      // Prefer the real node id. Unmatched deletions keep a normalized id so a ghost can still appear.
      const nodeId = resolveChangedNodeId(rawId, idIndex) || null;
      const id = nodeId || (st === 'D' ? normalizeGraphId(rawId) : null);
      if (!id) continue;
      const prev = byStatus.get(id);
      if (!prev || (rank[st] || 0) > (rank[prev] || 0)) {
        byStatus.set(id, st);
        byDiff.set(id, {
          additions: Number(f.additions) || 0,
          deletions: Number(f.deletions) || 0,
          summary: f.summary || '',
          lines: Number(f.lines) || 0,
        });
      }
    }

    const overlaySig = [...byStatus.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([id, st]) => `${id}:${st}`).join('|')
      + `|stale:${gitInfo?.stale ? 1 : 0}:${gitInfo?.staleReason || ''}`
      + `|miss:${(gitInfo?.missingFromGraph || []).join(',')}`;
    const branches = [...new Set((gitInfo?.packages || []).map((p) => p.branch).filter(Boolean))];
    const bases = [...new Set((gitInfo?.packages || []).map((p) => p.base).filter(Boolean))];
    const counts = { A: 0, M: 0, D: 0 };
    for (const st of byStatus.values()) counts[st] = (counts[st] || 0) + 1;
    const baseLabel = gitInfo?.baseLabel || bases[0] || '';
    let gitSummary = '';
    if (branches.length || byStatus.size || baseLabel) {
      const br = branches.length ? branches.join(', ') : 'HEAD';
      const base = baseLabel ? ` vs ${baseLabel}` : '';
      const parts = [];
      if (counts.A) parts.push(`${counts.A} added`);
      if (counts.M) parts.push(`${counts.M} edited`);
      if (counts.D) parts.push(`${counts.D} deleted`);
      gitSummary = `${br}${base} · ${parts.join(' · ') || (byStatus.size ? `${byStatus.size} changed` : 'no changes')}`;
      const missingCount = gitInfo?.missingFromGraph?.length || 0;
      if (missingCount) gitSummary += ` · ${missingCount} not in graph`;
    }
    const compareState = {
      gitSummary,
      gitHeadLabel: branches.join(', '),
      gitBaseLabel: baseLabel,
      gitHeadShort: gitInfo?.headShort || '',
      gitBaseShort: gitInfo?.baseShort || '',
      gitPr: gitInfo?.pr || null,
      gitBaseNote: gitInfo?.baseNote || '',
      gitBaseSource: gitInfo?.baseSource || '',
      gitFileCount: byStatus.size,
      gitCounts: counts,
    };
    // A graph rebuild replaces nodes and drops git flags. The change-set signature
    // can match while every node is unmarked — "Changed only" then hides the repo.
    const marksMissing = this.gitMarksMissing(byStatus);
    if (overlaySig === this._gitOverlaySig && this.nodes?.length && !marksMissing) {
      const missing = gitInfo?.missingFromGraph?.length || 0;
      this.settleOverlay(epoch, {
        gitStale: !!gitInfo?.stale,
        gitMissing: missing,
        gitSourcesNewer: gitInfo?.sourcesNewer?.length || 0,
        gitStaleReason: gitInfo?.staleReason || null,
        ...compareState,
      });
      return;
    }
    this._gitOverlaySig = overlaySig;

    // Drop deletion ghosts from a previous overlay before rebuilding.
    if (this._gitGhostIds?.length) {
      const ghosts = new Set(this._gitGhostIds);
      this.nodes = (this.nodes || []).filter((n) => !ghosts.has(n.id));
      this.byId = Object.fromEntries(this.nodes.map((n) => [n.id, n]));
      this._gitGhostIds = [];
    }

    for (const n of this.nodes || []) {
      n.gitStatus = byStatus.get(n.id) || null;
      n.gitChanged = !!n.gitStatus;
      n.gitGhost = false;
      const diff = byDiff.get(n.id);
      n.gitAdds = diff?.additions || (n.gitStatus === 'A' ? (n.lines || 0) : 0);
      n.gitDels = diff?.deletions || 0;
      n.gitSummary = diff?.summary || '';
      if (!n.lines && diff?.lines) n.lines = diff.lines;
      if (n.gitStatus === 'A' && !n.lines && n.gitAdds) n.lines = n.gitAdds;
    }

    // Deletions still show when the file remains in the last graph; if it's
    // already gone from the graph, inject a ghost node so red "removed" is visible.
    this._gitGhostIds = [];
    if (this.groups && this.nodes) {
      const W = this.w || 900, H = this.h || 600;
      for (const [graphId, st] of byStatus) {
        if (st !== 'D' || this.byId[graphId]) continue;
        const g = this.groups.of(graphId);
        const peers = this.nodes.filter((n) => n.gkey === g.key && !n.gitGhost);
        const anchor = peers[0];
        const ghost = {
          id: graphId,
          name: graphId.split('/').pop(),
          label: graphId.split('/').pop(),
          folder: graphId.includes('/') ? graphId.slice(0, graphId.lastIndexOf('/')) : '',
          g: g.label, gkey: g.key, gcolor: g.color,
          color: GIT.del,
          gitStatus: 'D', gitChanged: true, gitGhost: true,
          inDeg: 0, outDeg: 0, isEndpoint: false, url: null,
          gitAdds: byDiff.get(graphId)?.additions || 0,
          gitDels: byDiff.get(graphId)?.deletions || 0,
          gitSummary: byDiff.get(graphId)?.summary || '',
          lines: byDiff.get(graphId)?.deletions || 24,
          x: (anchor?.x ?? W / 2) + (Math.random() - 0.5) * 40,
          y: (anchor?.y ?? H / 2) + (Math.random() - 0.5) * 40,
          vx: 0, vy: 0, r: 5.5,
        };
        this.nodes.push(ghost);
        this.byId[graphId] = ghost;
        this._gitGhostIds.push(graphId);
      }
    }

    const missing = gitInfo?.missingFromGraph?.length || 0;
    const sourcesNewer = gitInfo?.sourcesNewer?.length || 0;
    const gitFileCount = byStatus.size;
    const patch = {
      ...compareState,
      gitStale: !!gitInfo?.stale,
      gitMissing: missing,
      gitSourcesNewer: sourcesNewer,
      gitStaleReason: gitInfo?.staleReason || null,
    };
    // Auto: colors on when there are edits, off when the diff is empty.
    // Manual toggle pins until the change set clears, then auto resumes.
    if (!gitFileCount) {
      patch.highlightGit = false;
      patch.onlyGit = false;
      if (!this._viewModePinned) patch.focusOn = false;
      this._gitHighlightPinned = null;
    } else if (this._viewModePinned) {
      patch.highlightGit = this._gitHighlightPinned == null ? true : this._gitHighlightPinned;
    } else if (this.props.initialOnlyGit) {
      // Default open is Focus: changed files plus one hop. All files is a toggle.
      patch.highlightGit = true;
      patch.onlyGit = false;
      patch.focusOn = true;
      patch.focusSeedMode = 'changed';
      if (!this.state.focusHopsTouched) patch.focusHops = 1;
    } else if (this._gitHighlightPinned == null) {
      patch.highlightGit = true;
    } else {
      patch.highlightGit = this._gitHighlightPinned;
    }
    this.settleOverlay(epoch, patch, () => {
      this.applyFilter();
      this._focusedGitOnce = true;
      if (patch.focusOn) this.writeFocusUrl();
      // Fit after the next simulation step, which seeds files into folder cells.
      // Fitting here would frame the pre-layout cluster and leave the camera zoomed out.
      this.queueFit({ all: true });
    });
  }

  applyFilter() {
    const hideTests = this.state.hideTests;
    const hideGenerated = this.state.hideGenerated;
    const showCalls = this.state.showCalls;
    const showHops = this.state.showHops !== false;
    const onlyGit = this.state.onlyGit;
    const onlyChangedImports = this.state.onlyChangedImports;
    const testOff = (n) => hideTests && isTestPath(n?.id || n?.name || '');
    const genOff = (n) => hideGenerated && isGenerated(n?.id);
    for (const n of this.nodes) {
      // Changed files stay in the "Changed only" view. Hide tests / generated
      // still apply, including *.test.*, *.spec.*, __tests__/, tests/, and test/.
      const noise = testOff(n) || genOff(n);
      if (onlyGit && this._gitOverlaySig != null) n.off = !n.gitChanged || noise;
      else n.off = noise;
    }
    // Typed hops (Prisma, jobs, method calls) should still reach their target
    // when "changed files only" is on — otherwise the write/job disappears.
    if (onlyGit && showHops) {
      for (const l of this.links) {
        if (!hopKindOf(l)) continue;
        if (l.s?.gitChanged && l.t && !testOff(l.t) && !genOff(l.t)) l.t.off = false;
      }
    }
    for (const l of this.links) {
      let off = l.s.off || l.t.off || (l.kind === 'call' && !showCalls) || (l.kind === 'hop' && !showHops);
      // SDK calls: when generated client is visible, show caller→client→endpoint;
      // when hidden, collapse to the direct caller→endpoint edge.
      if (!off && l.kind === 'call') {
        if (hideGenerated) {
          if (l.role && l.role !== 'direct') off = true;
        } else if (l.role === 'direct' && l.via) {
          off = true;
        }
      }
      if (!off && (onlyGit || onlyChangedImports)) {
        if (hopKindOf(l)) off = !l.s.gitChanged;
        else if (!l.s.gitChanged || !l.t.gitChanged) off = true;
      }
      l.off = off;
    }
    this.cells = null; this.frames = null;
    this.active = this.nodes.filter(n => !n.off);
    this.activeLinks = this.links.filter(l => !l.off);
    if (this.state.focusOn) this.applyFocusOverlay();
    else this.clearFocusMarks();
    const shown = (this.active || []).length;
    if (!this._dead && shown !== this.state.shownCount) this.setState({ shownCount: shown });
    this.kick(0.5);
  }

  resize() {
    const cv = this.canvasRef.current; if (!cv) return;
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height;
    cv.width = r.width * dpr; cv.height = r.height * dpr;
    this.ctx = cv.getContext('2d');
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  }

  fit() {
    const ns = this.active || this.nodes;
    if (!ns.length || !this.w) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ns) {
      const e = extents(n);
      x0 = Math.min(x0, n.x - e.hw); x1 = Math.max(x1, n.x + e.hw);
      y0 = Math.min(y0, n.y - e.hh); y1 = Math.max(y1, n.y + e.hh);
    }
    if (this.cells) for (const r of [...(this.frames || []), ...Object.values(this.cells)]) {
      x0 = Math.min(x0, r.x0); x1 = Math.max(x1, r.x1);
      y0 = Math.min(y0, r.y0); y1 = Math.max(y1, r.y1);
    }
    const padL = 48, padT = 36, padR = 48, padB = 72;
    const availW = Math.max(80, this.w - padL - padR), availH = Math.max(80, this.h - padT - padB);
    const k = Math.min(2, Math.max(0.12, Math.min(availW / (x1 - x0 || 1), availH / (y1 - y0 || 1))));
    this.view.k = k;
    this.view.x = padL + (availW - (x1 - x0) * k) / 2 - x0 * k;
    this.view.y = padT + (availH - (y1 - y0) * k) / 2 - y0 * k;
    this.dirty = true;
    this.noteZoom();
  }

  separateFolderGaps() {
    const cells = this.cells;
    if (!cells || this._folderForces === false) {
      this._folderOverlap = 0;
      return 0;
    }
    const leaves = Object.values(cells);
    if (leaves.length < 2) {
      this._folderOverlap = 0;
      return 0;
    }
    const gap = 12 / Math.max(this.view?.k || 1, 0.05);
    const stroke = 0.5 / Math.max(this.view?.k || 1, 0.05);
    const boxOf = (b) => {
      const vis = this.folderVisualRect(b);
      if (!vis) return null;
      return { x0: vis.x0 - stroke, y0: vis.y0 - stroke, x1: vis.x1 + stroke, y1: vis.y1 + stroke };
    };
    let moved = 0;
    for (let it = 0; it < 250; it++) {
      const box = new Map();
      for (const b of leaves) {
        const r = boxOf(b);
        if (r) box.set(b.key, r);
      }
      let any = false;
      for (let i = 0; i < leaves.length; i++) {
        for (let j = i + 1; j < leaves.length; j++) {
          const a = leaves[i];
          const b = leaves[j];
          const A = box.get(a.key);
          const B = box.get(b.key);
          if (!A || !B) continue;
          const ox = Math.min(A.x1, B.x1) + gap - Math.max(A.x0, B.x0);
          const oy = Math.min(A.y1, B.y1) + gap - Math.max(A.y0, B.y0);
          if (ox <= 0 || oy <= 0) continue;
          if (a.fixed && b.fixed) continue;
          const sx = a.cx <= b.cx ? -1 : 1;
          const sy = a.cy <= b.cy ? -1 : 1;
          const px = ox < oy ? sx * ox : 0;
          const py = ox < oy ? 0 : sy * oy;
          const adx = a.fixed ? 0 : px / 2;
          const ady = a.fixed ? 0 : py / 2;
          const bdx = b.fixed ? 0 : -px / 2;
          const bdy = b.fixed ? 0 : -py / 2;
          if (a.fixed && !b.fixed) { this.shiftCell(b, -px, -py); B.x0 -= px; B.x1 -= px; B.y0 -= py; B.y1 -= py; }
          else if (b.fixed && !a.fixed) { this.shiftCell(a, px, py); A.x0 += px; A.x1 += px; A.y0 += py; A.y1 += py; }
          else {
            this.shiftCell(a, adx, ady);
            this.shiftCell(b, bdx, bdy);
            A.x0 += adx; A.x1 += adx; A.y0 += ady; A.y1 += ady;
            B.x0 += bdx; B.x1 += bdx; B.y0 += bdy; B.y1 += bdy;
          }
          moved = Math.max(moved, Math.abs(px), Math.abs(py));
          any = true;
        }
      }
      if (!any) break;
    }
    const left = this.countDrawnOverlaps(this.drawnFolderRects());
    this._folderOverlap = left;
    console.assert(left === 0, 'folder rects overlap', left);
    return left > 0 ? Math.max(moved, left) : moved;
  }

  drawnFolderRects() {
    return Object.values(this.cells || {}).map((cell) => {
      const vis = this.folderVisualRect(cell);
      if (!vis) return null;
      return { ...cell, x0: vis.x0, y0: vis.y0, x1: vis.x1, y1: vis.y1, depth: cell.depth || 0 };
    }).filter(Boolean);
  }

  countDrawnOverlaps(rects) {
    const k = Math.max(this.view?.k || 1, 0.05);
    const stroke = 0.5 / k;
    const gap = 12 / k;
    let n = 0;
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const ax0 = a.x0 - stroke, ay0 = a.y0 - stroke, ax1 = a.x1 + stroke, ay1 = a.y1 + stroke;
        const bx0 = b.x0 - stroke, by0 = b.y0 - stroke, bx1 = b.x1 + stroke, by1 = b.y1 + stroke;
        const ox = Math.min(ax1, bx1) + gap - Math.max(ax0, bx0);
        const oy = Math.min(ay1, by1) + gap - Math.max(ay0, by0);
        if (ox > 0.25 && oy > 0.25) n += 1;
      }
    }
    return n;
  }

  toWorld(px, py) { return { x: (px - this.view.x) / this.view.k, y: (py - this.view.y) / this.view.k }; }

  pick(px, py) {
    const p = this.toWorld(px, py), slop = 9 / this.view.k;
    let candidates = this.active || this.nodes;
    // With a selection, only the selected node and its neighbors are interactive.
    const sel = this.state.selId ? this.byId[this.state.selId] : null;
    if (sel && !sel.off) {
      const allowed = new Set(this.neighborsOf(sel).map((n) => n.id));
      candidates = candidates.filter((n) => allowed.has(n.id));
    }
    let best = null, bd = 1e9;
    for (const n of candidates) {
      if (n.isEndpoint) {
        const b = socketBox(n);
        if (p.x > b.x0 - slop && p.x < b.x0 + b.w + slop && p.y > b.y0 - slop && p.y < b.y0 + b.h + slop) {
          const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
          if (d < bd) { bd = d; best = n; }
        }
        continue;
      }
      if (n.gitChanged || n.gitStatus) {
        const h = nodeSide(n) / 2 + slop;
        if (Math.abs(p.x - n.x) <= h && Math.abs(p.y - n.y) <= h) {
          const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
          if (d < bd) { bd = d; best = n; }
        }
        continue;
      }
      const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
      if (d < bd && d < (n.r + slop) ** 2) { bd = d; best = n; }
    }
    return best;
  }

  pickFolder(px, py) {
    const p = this.toWorld(px, py);
    const rects = this.rects?.length
      ? this.rects
      : [...(this.frames || []), ...Object.values(this.cells || {})];
    let best = null;
    let area = Infinity;
    for (const r of rects) {
      if (p.x < r.x0 || p.x > r.x1 || p.y < r.y0 || p.y > r.y1) continue;
      const a = Math.abs((r.x1 - r.x0) * (r.y1 - r.y0));
      if (a < area) { area = a; best = r; }
    }
    if (!best?.key) return null;
    return this.cells?.[best.key] || (this.frames || []).find((f) => f.key === best.key) || null;
  }

  pickHop(px, py) {
    if (this.state.showHops === false) return null;
    const p = this.toWorld(px, py);
    const slop = 10 / this.view.k;
    let best = null, bd = slop;
    // Match node picking: with a selection, only incident hops are interactive.
    const sel = this.state.selId ? this.byId[this.state.selId] : null;
    const focus = this.hover || sel;
    const branchEdges = this.state.onlyGit;
    for (const l of this.graphDrawLinks(focus)) {
      if (!hopKindOf(l) || !l.s || !l.t) continue;
      if (sel && !sel.off && l.s !== sel && l.t !== sel) continue;
      if (branchEdges && !linkIsGitChange(l) && l.s !== focus && l.t !== focus) continue;
      const c = linkCurve(l);
      const d = distToCurve(p, c.start, { x: c.cx, y: c.cy }, c.end);
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }

  selectHop(link) {
    const key = link ? hopKeyOf(link) : null;
    if (key === this.state.selHopKey) {
      this.kick();
      return;
    }
    this.setState({ selHopKey: key }, () => this.positionHopCard());
    this.kick();
  }

  worldToScreen(wx, wy) {
    return { x: this.view.x + wx * this.view.k, y: this.view.y + wy * this.view.k };
  }

  bindEvents(cv) {
    const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const onWin = (ev, fn) => { window.addEventListener(ev, fn); (this._winListeners || (this._winListeners = [])).push([ev, fn]); };

    cv.addEventListener('mousedown', e => {
      const [x, y] = pos(e), n = this.pick(x, y);
      if (n) { this.drag = n; n.fixed = true; this.kick(0.3); }
      else if (this.pickHop(x, y)) { this._pressHop = true; }
      else this.pan = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
      cv.style.cursor = 'grabbing';
    });
    onWin('keydown', e => {
      if (this._paused || this._dead) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Escape') {
        if (this.state.selHopKey) {
          e.preventDefault();
          this.selectHop(null);
          return;
        }
        if (this.state.selId) {
          e.preventDefault();
          this.select(null);
          return;
        }
      }
      if (e.key !== 'Tab') return;
      if (!this.labelRing().length) return;
      e.preventDefault();
      this.cycleLabel(e.shiftKey ? -1 : 1);
    });
    onWin('mousemove', e => {
      if (this._paused || this._dead) return;
      const [x, y] = pos(e);
      if (this.drag) {
        const p = this.toWorld(x, y);
        this.drag.x = p.x; this.drag.y = p.y; this.drag.vx = 0; this.drag.vy = 0;
        this.kick(0.35);
      } else if (this.pan) {
        this.view.x = this.pan.vx + (e.clientX - this.pan.x);
        this.view.y = this.pan.vy + (e.clientY - this.pan.y);
        this.kick();
      } else {
        const inside = x >= 0 && y >= 0 && x <= this.w && y <= this.h;
        const h = inside ? this.pick(x, y) : null;
        const hop = !h && inside ? this.pickHop(x, y) : null;
        if (h !== this.hover || hop !== this.hoverHop) {
          this.hover = h;
          this.hoverHop = hop;
          this.resetLabelCycle(h?.id || (this.state.selId || null));
          const hoverId = h?.id || null;
          if (hoverId !== this.state.hoverId) this.setState({ hoverId });
          this.kick();
          cv.style.cursor = (h || hop) ? 'pointer' : 'grab';
        }
      }
    });
    onWin('mouseup', () => {
      if (this._paused || this._dead) return;
      const wasDrag = !!this.drag;
      if (this.drag) { this.drag.fixed = false; this.drag = null; }
      this.pan = null;
      cv.style.cursor = (this.hover || this.hoverHop) ? 'pointer' : 'grab';
      this._pressHop = false;
      // Clicks must not reheat the sim — that kept hubs jiggling after every select.
      if (wasDrag) this.kick(0.08);
      else this.kick();
    });
    cv.addEventListener('click', e => {
      const [x, y] = pos(e);
      const n = this.pick(x, y);
      if (n) {
        this.selectHop(null);
        this.select(n.id);
        return;
      }
      const hop = this.pickHop(x, y);
      if (hop) {
        this.selectHop(hop);
        return;
      }
      this.selectHop(null);
      this.select(null);
    });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const [x, y] = pos(e);
      const f = Math.exp(-e.deltaY * 0.0016), k = Math.min(4, Math.max(0.1, this.view.k * f));
      const r = k / this.view.k;
      this.view.x = x - (x - this.view.x) * r;
      this.view.y = y - (y - this.view.y) * r;
      this.view.k = k;
      this.noteZoom();
      this.kick();
    }, { passive: false });
  }

  kick(heat) {
    if (this._paused || this._dead) return;
    if (heat) this.alpha = Math.max(this.alpha, heat);
    this.dirty = true;
    if (!this._raf) this._raf = requestAnimationFrame(this.tick);
  }

  tick = () => {
    this._raf = null;
    if (this._dead || this._paused) return;
    const moving = this.alpha > 0.008 || this.drag;
    if (moving) {
      let move = 0;
      try { move = this.step() || 0; } catch (err) { console.error('STEP THREW', err); this.alpha = 0; }
      this.alpha *= 0.94;
      this.dirty = true;
      // Freeze once motion is only micro-jitter — keeps zoomed hubs from simmering.
      if (!this.drag && move < 0.22) this.alpha = 0;
    }
    const settled = !(this.alpha > 0.008 || this.drag);
    // While a refit is pending the view tracks the layout every frame and the
    // loop stays alive, so it cannot stop half-framed no matter how the
    // layout settles. Three settled frames in a row release it.
    if (this._needsFit) {
      this.applyFit();
      if (settled) {
        if ((this._settle = (this._settle || 0) + 1) > 2) {
          this._needsFit = false;
          this._forceFitAll = false;
          this._settle = 0;
        }
      } else this._settle = 0;
    }
    if (this.dirty) { this.draw(); this.dirty = false; }
    this.syncCaptureReady(settled && !this._needsFit && !!(this.nodes && this.nodes.length));
    if (!settled || this._needsFit) this._raf = requestAnimationFrame(this.tick);
  };

  /** Screenshot hook: ready only after the layout has settled. Flow view sets the same attributes. */
  syncCaptureReady(ready) {
    const owner = this.props.viewActive !== false;
    const same = ready === this._captureReady && this._captureOwner === owner;
    this._captureReady = ready;
    if (ready && owner) this.noteLayoutFrame();
    if (same) return;
    this._captureOwner = owner;
    const cv = this.canvasRef?.current;
    if (cv) cv.dataset.captureReady = ready ? '1' : '0';
    if (this.props.viewActive === false || typeof document === 'undefined') return;
    document.documentElement.dataset.explorerView = 'graph';
    document.documentElement.dataset.explorerReady = ready ? '1' : '0';
  }

  step() {
    const ns = this.active || this.nodes;
    if (!ns.length || !this.w) return;
    // Cool forces with alpha so the graph settles instead of simmering forever.
    const heat = this.drag ? Math.max(this.alpha, 0.35) : this.alpha;

    // Folder cells are always on — forces only run inside the same cell so
    // cross-folder import springs don't mash sibling folders together.
    if (!this.cells) this.buildCells(ns);
    const sameCell = (a, b) => {
      if (a.gkey !== b.gkey) return false;
      if (a.cellKey && b.cellKey) return a.cellKey === b.cellKey;
      return true;
    };

    // Charge, link springs, and folder gravity. Same settings as ba11f31
    // (and 848cd5f, where the cell-center pull was introduced). Charge is
    // not capped by graph size: skipping it left large folders unsprung.
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i];
      for (let j = i + 1; j < ns.length; j++) {
        const b = ns[j];
        if (!sameCell(a, b)) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = (i - j) || 0.5; dy = (j - i) || 0.5; d2 = dx * dx + dy * dy; }
        if (d2 > 90000) continue;
        const pad = (a.isEndpoint ? 10 : 0) + (b.isEndpoint ? 10 : 0);
        const f = ((260 + (a.r + b.r + pad) * 22) / d2) * heat;
        const d = Math.sqrt(d2), ux = dx / d, uy = dy / d;
        a.vx -= ux * f; a.vy -= uy * f;
        b.vx += ux * f; b.vy += uy * f;
      }
    }
    for (const l of (this.activeLinks || this.links)) {
      const a = l.s, b = l.t;
      if (!sameCell(a, b)) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const typed = hopKindOf(l);
      const rest = (typed ? 62 : 46) + a.r + b.r;
      const f = (d - rest) * (typed ? 0.017 : 0.022) * heat;
      const ux = dx / d * f, uy = dy / d * f;
      a.vx += ux; a.vy += uy;
      b.vx -= ux; b.vy -= uy;
    }
    for (const n of ns) {
      const cell = this.cells ? this.cells[n.cellKey] : null;
      if (cell) {
        n.vx += (cell.cx - n.x) * 0.04 * heat;
        n.vy += (cell.cy - n.y) * 0.04 * heat;
      }
      if (n.fixed) { n.vx = 0; n.vy = 0; continue; }
      // Heavier damping = more inertia, less perpetual micro-motion.
      n.vx *= 0.58; n.vy *= 0.58;
      if (Math.abs(n.vx) < 0.02) n.vx = 0;
      if (Math.abs(n.vy) < 0.02) n.vy = 0;
      n.x += Math.max(-18, Math.min(18, n.vx));
      n.y += Math.max(-18, Math.min(18, n.vy));
    }

    // Skip expensive overlap repair once the layout is nearly cool.
    const sepIters = heat > 0.25 ? 6 : heat > 0.08 ? 2 : 0;
    if (!this.cells) this.buildCells(ns);
    this.containCells(ns);
    if (sepIters) {
      separateNodes(ns, sepIters);
      this.containCells(ns);
    }

    let move = 0;
    for (const n of ns) {
      const dx = n.x - (n.px || 0), dy = n.y - (n.py || 0);
      move = Math.max(move, Math.abs(dx), Math.abs(dy));
      n.px = n.x; n.py = n.y;
    }
    return move;
  }

  // Folder boxes. Files keep the forces above and ride along when their box moves.
  // Import attract is per cross-folder import. Center pull is gentle. Rectangles
  // separate with a hard 12px gap and never overlap once the sim cools.
  stepFolders(heat) {
    const cells = this.cells;
    if (!cells) return 0;
    const frames = this.frames || [];
    const bodies = [...frames, ...Object.values(cells)];
    if (bodies.length < 2) return 0;
    if (this._folderForces === false) return 0;
    const FOLDER_IMPORT_ATTRACT = 1.6;
    const FOLDER_CENTER = 0.003;
    const FOLDER_DAMP = 0.62;
    const FOLDER_SPEED = 40;
    const leafWeight = new Map();
    const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    for (const l of (this.activeLinks || this.links)) {
      if (!l?.s || !l?.t || l.s.off || l.t.off) continue;
      const a = l.s.cellKey;
      const b = l.t.cellKey;
      if (!a || !b || a === b) continue;
      const key = pairKey(a, b);
      leafWeight.set(key, (leafWeight.get(key) || 0) + 1);
    }
    const leaves = Object.values(cells);
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i];
        const b = leaves[j];
        const count = leafWeight.get(pairKey(a.key, b.key)) || 0;
        if (!count) continue;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = count * FOLDER_IMPORT_ATTRACT * heat;
        const ux = (dx / d) * f;
        const uy = (dy / d) * f;
        if (!a.fixed) { a.vx += ux; a.vy += uy; }
        if (!b.fixed) { b.vx -= ux; b.vy -= uy; }
      }
    }
    const origin = this._folderOrigin || { x: (this.w || 0) / 2, y: (this.h || 0) / 2 };
    for (const b of leaves) {
      if (b.fixed) { b.vx = 0; b.vy = 0; continue; }
      b.vx += (origin.x - b.cx) * FOLDER_CENTER * heat;
      b.vy += (origin.y - b.cy) * FOLDER_CENTER * heat;
      b.vx *= FOLDER_DAMP;
      b.vy *= FOLDER_DAMP;
      if (Math.abs(b.vx) < 0.02) b.vx = 0;
      if (Math.abs(b.vy) < 0.02) b.vy = 0;
    }
    const before = new Map(leaves.map((b) => [b.key, { cx: b.cx, cy: b.cy }]));
    for (const b of leaves) {
      if (b.fixed) continue;
      this.shiftCell(b, Math.max(-FOLDER_SPEED, Math.min(FOLDER_SPEED, b.vx)), Math.max(-FOLDER_SPEED, Math.min(FOLDER_SPEED, b.vy)));
    }
    const overlap = this.separateFolderGaps();
    let move = overlap;
    for (const b of leaves) {
      const prev = before.get(b.key);
      move = Math.max(move, Math.abs(b.cx - prev.cx), Math.abs(b.cy - prev.cy));
    }
    return move;
  }

  shiftCell(b, dx, dy) {
    if (!b || (!dx && !dy)) return;
    b.x0 += dx; b.x1 += dx; b.y0 += dy; b.y1 += dy;
    b.cx += dx; b.cy += dy;
    for (const n of (this.nodes || [])) {
      if (n.cellKey !== b.key) continue;
      n.x += dx; n.y += dy;
    }
  }

  folderVisualRect(cell) {
    const k = Math.max(this.view?.k || 1, 0.05);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let any = false;
    let changed = 0;
    for (const n of (this.nodes || [])) {
      if (n.cellKey !== cell.key || n.off) continue;
      any = true;
      const square = !n.isEndpoint && (n.gitChanged || n.gitStatus);
      if (square) changed += 1;
      const hw = square ? nodeSide(n) / 2 : extents(n).hw;
      const hh = square ? nodeSide(n) / 2 : extents(n).hh;
      x0 = Math.min(x0, n.x - hw);
      x1 = Math.max(x1, n.x + hw);
      y0 = Math.min(y0, n.y - hh);
      y1 = Math.max(y1, n.y + hh);
      if (!square) continue;
      if (k < 0.6 && changed > 1) continue;
      const raw = String(n.name || n.label || '');
      const name = raw.length > 28 ? raw.slice(0, 26) : raw;
      const textW = Math.max(name.length, 4) * 6.6 + 18;
      const half = (textW / 2) / k;
      x0 = Math.min(x0, n.x - half);
      x1 = Math.max(x1, n.x + half);
      y0 = Math.min(y0, n.y - hh - (4 + 18) / k);
    }
    if (k < 0.6 && changed > 1) {
      y0 -= (4 + 16) / k;
    }
    if (!any || !Number.isFinite(x0)) return null;
    const pad = this.state.focusOn ? 10 : 16;
    const screenPad = 6 / k;
    const header = 22 / k;
    const minW = 48 / k;
    let left = x0 - pad - screenPad;
    let right = x1 + pad + screenPad;
    if (right - left < minW) {
      const mid = (left + right) / 2;
      left = mid - minW / 2;
      right = mid + minW / 2;
    }
    return {
      x0: left,
      y0: y0 - header - screenPad,
      x1: right,
      y1: y1 + pad + screenPad,
      cx: cell.cx,
      cy: cell.cy,
    };
  }

  shiftFolder(box, dx, dy) {
    if (!box || (!dx && !dy)) return;
    const bodies = [...(this.frames || []), ...Object.values(this.cells || {})];
    const shift = (b) => {
      b.x0 += dx; b.x1 += dx; b.y0 += dy; b.y1 += dy;
      b.cx += dx; b.cy += dy;
      if (this.cells?.[b.key]) {
        for (const n of (this.active || this.nodes || [])) {
          if (n.cellKey === b.key) { n.x += dx; n.y += dy; }
        }
      }
      for (const c of bodies) if (c.parentKey === b.key) shift(c);
    };
    shift(box);
  }

  // Folders mode gives every folder a fixed cell, laid out once and then held.
  // Nodes are contained inside their cell, so frames can never overlap and the
  // arrangement cannot drift — the earlier version repacked from live sizes
  // every frame and chased its own tail.
  // folderDepth: 0 = top-level groups only; 1 = one subfolder split (default);
  // 2–3 = keep splitting large cells by the next path segment.
  buildCells(ns) {
    const groups = {};
    for (const n of ns) (groups[n.gkey] = groups[n.gkey] || []).push(n);

    const depthLimit = Math.max(0, Math.min(3, this.state.folderDepth ?? 1));
    const MISC = '\u0000misc';
    const shortLabel = (key) => {
      if (key.endsWith('/\u0000')) return 'top level';
      const parts = key.split('/');
      return parts[parts.length - 1] || key;
    };

    const partition = (prefix, members, depthLeft, isRoot) => {
      const color = members[0].gcolor;
      const label = isRoot ? prefix : shortLabel(prefix);
      const leaf = () => ({ key: prefix, label, nodes: members, color });
      if (depthLeft <= 0 || members.length < 8) return leaf();

      const sub = {};
      for (const n of members) {
        const rest = n.id.startsWith(prefix + '/') ? n.id.slice(prefix.length + 1) : n.id;
        const parts = rest.split('/');
        const key = parts.length > 1 ? parts[0] : MISC;
        (sub[key] = sub[key] || []).push(n);
      }
      const named = Object.keys(sub).filter(k => k !== MISC && sub[k].length >= 2);
      if (named.length < 2) return leaf();

      const kids = [];
      const misc = [];
      for (const k of Object.keys(sub)) {
        if (named.includes(k)) kids.push(partition(prefix + '/' + k, sub[k], depthLeft - 1, false));
        else misc.push(...sub[k]);
      }
      if (misc.length) {
        kids.push({ key: prefix + '/\u0000', label: 'top level', nodes: misc, color: misc[0].gcolor });
      }
      return { key: prefix, label, kids, color };
    };

    const roots = Object.keys(groups).map(gk => partition(gk, groups[gk], depthLimit, true));

    const sizeOf = nodes => {
      let area = 0;
      for (const n of nodes) {
        const e = extents(n);
        area += (e.hw * 2 + NODE_GAP + 6) * (e.hh * 2 + NODE_GAP + 6);
      }
      area *= 2.1;
      const w = Math.max(84, Math.sqrt(area * 1.35));
      return { w, h: Math.max(64, area / w) };
    };

    const shelf = (items, gapX, gapY, aspect) => {
      const total = items.reduce((s2, i) => s2 + (i.w + gapX) * (i.h + gapY), 0);
      const rowW = Math.sqrt(total * aspect) * 1.02;
      let x = 0, y = 0, rowH = 0, maxX = 0;
      for (const i of items) {
        if (x > 0 && x + i.w > rowW) { x = 0; y += rowH + gapY; rowH = 0; }
        i.lx = x; i.ly = y;
        x += i.w + gapX;
        rowH = Math.max(rowH, i.h);
        maxX = Math.max(maxX, x - gapX);
      }
      return { w: maxX, h: y + rowH };
    };

    const PAD = 14, HDR = 15;
    const measure = (node) => {
      if (!node.kids) {
        Object.assign(node, sizeOf(node.nodes));
        return;
      }
      for (const k of node.kids) measure(k);
      node.kids.sort((a, b) => b.h - a.h);
      const ext = shelf(node.kids, 12, 24, 1.5);
      node.w = ext.w + PAD * 2;
      node.h = ext.h + PAD * 2 + HDR;
    };
    for (const r of roots) measure(r);

    roots.sort((a, b) => b.h - a.h);
    const ext = shelf(roots, 22, 44, (this.w || 1200) / (this.h || 800));
    const ox = (this.w || 1200) / 2 - ext.w / 2, oy = (this.h || 800) / 2 - ext.h / 2;

    const cells = {}, frames = [];
    const place = (node, x, y, depth) => {
      if (node.kids) {
        frames.push({
          key: node.key, label: node.label, color: node.color,
          x0: x, y0: y, x1: x + node.w, y1: y + node.h, depth,
        });
        for (const k of node.kids) {
          place(k, x + PAD + k.lx, y + PAD + HDR + k.ly, depth + 1);
        }
        return;
      }
      cells[node.key] = {
        key: node.key, label: node.label, color: node.color, n: node.nodes.length,
        x0: x, y0: y, x1: x + node.w, y1: y + node.h,
        cx: x + node.w / 2, cy: y + node.h / 2, depth,
      };
      for (const n of node.nodes) n.cellKey = node.key;
    };
    for (const r of roots) place(r, ox + r.lx, oy + r.ly, 0);

    this.cells = cells;
    this.frames = frames;
  }

  seedFolderAffinity() {
    if (this._folderForces === false) return;
    const cells = Object.values(this.cells || {});
    if (cells.length < 2) return;
    const weight = new Map();
    const pair = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    for (const l of this.links || []) {
      if (!l?.s || !l?.t) continue;
      const a = l.s.cellKey;
      const b = l.t.cellKey;
      if (!a || !b || a === b) continue;
      const key = pair(a, b);
      weight.set(key, (weight.get(key) || 0) + 1);
    }
    const by = Object.fromEntries(cells.map((c) => [c.key, c]));
    for (let iter = 0; iter < 70; iter++) {
      for (const [key, count] of weight) {
        const [ka, kb] = key.split('|');
        const a = by[ka];
        const b = by[kb];
        if (!a || !b) continue;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const d = Math.hypot(dx, dy) || 1;
        const step = Math.min(48, 10 + count * 4);
        const ux = (dx / d) * step;
        const uy = (dy / d) * step;
        this.shiftCell(a, ux * 0.5, uy * 0.5);
        this.shiftCell(b, -ux * 0.5, -uy * 0.5);
      }
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i];
          const b = cells[j];
          const ox = Math.min(a.x1, b.x1) + 28 - Math.max(a.x0, b.x0);
          const oy = Math.min(a.y1, b.y1) + 28 - Math.max(a.y0, b.y0);
          if (ox <= 0 || oy <= 0) continue;
          const sx = a.cx <= b.cx ? -1 : 1;
          const sy = a.cy <= b.cy ? -1 : 1;
          const px = ox < oy ? sx * ox : 0;
          const py = ox < oy ? 0 : sy * oy;
          this.shiftCell(a, px / 2, py / 2);
          this.shiftCell(b, -px / 2, -py / 2);
        }
      }
    }
  }

  // keep every node inside its folder's cell
  containCells(ns) {
    const cells = this.cells;
    if (!cells) return;
    const pad = 12;
    for (const n of ns) {
      const c = cells[n.cellKey];
      if (!c) continue;
      const e = extents(n);
      const lo = c.x0 + pad + e.hw, hi = c.x1 - pad - e.hw;
      const to = c.y0 + pad + e.hh, bo = c.y1 - pad - e.hh;
      n.x = hi > lo ? Math.min(hi, Math.max(lo, n.x)) : c.cx;
      n.y = bo > to ? Math.min(bo, Math.max(to, n.y)) : c.cy;
    }
  }

  draw() {
    const ctx = this.ctx; if (!ctx || !this.w) return;
    const { x: vx, y: vy, k } = this.view;
    ctx.save();
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.fillStyle = INK.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.translate(vx, vy); ctx.scale(k, k);

    if (!this.cells) this.buildCells(this.active || this.nodes);
    const rects = [...(this.frames || []), ...Object.values(this.cells || {})];
    this.rects = rects;
    const hoverFocus = this.hover || (this.state.selId ? this.byId[this.state.selId] : null);
    const hotCells = new Set();
    if (hoverFocus) {
      const mark = (n) => { if (n?.cellKey) hotCells.add(n.cellKey); };
      mark(hoverFocus);
      for (const n of this.neighborsOf(hoverFocus)) mark(n);
    }
    const boxFade = (r) => {
      if (!hoverFocus) return 1;
      if (hotCells.has(r.key)) return 1;
      for (const key of hotCells) if (key.startsWith(`${r.key}/`)) return 1;
      return 0.22;
    };
    ctx.lineWidth = 1 / k;
    for (const r of rects) {
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      const d = r.depth || 0;
      const nested = d > 0;
      const fade = boxFade(r);
      ctx.globalAlpha = fade * (nested ? Math.max(0.04, 0.07 - d * 0.015) : 0.035);
      ctx.fillStyle = r.color;
      ctx.beginPath(); ctx.roundRect(r.x0, r.y0, w, h, nested ? 8 : 12); ctx.fill();
      ctx.globalAlpha = fade * (nested ? Math.max(0.22, 0.4 - d * 0.06) : 0.5);
      ctx.strokeStyle = r.color;
      ctx.beginPath(); ctx.roundRect(r.x0, r.y0, w, h, nested ? 8 : 12); ctx.stroke();
    }
    this._frameLabels = rects.map(r => ({
      text: r.label || r.key, color: r.color, nested: (r.depth || 0) > 0,
      fade: boxFade(r),
      x: vx + r.x0 * k, y: vy + r.y0 * k, w: (r.x1 - r.x0) * k,
    }));

    const q = this.state.query.trim().toLowerCase();
    const sel = this.state.selId ? this.byId[this.state.selId] : null;
    // Hover or selection dims to the neighborhood; Tab cycles which title is shown.
    const focus = this.hover || sel;
    // Hovering/selecting a changed file reveals its real connections (even when
    // "changed only" has filtered them out) and labels them. Branch-highlights
    // keep those extra wires faint so the diff edges stay readable.
    const revealGit = !!(focus && focus.gitChanged) && !this.state.focusOn;
    const revealed = new Set();
    if (revealGit) {
      revealed.add(focus.id);
      for (const n of this.graphNeighbors(focus)) revealed.add(n.id);
    }
    const near = new Set();
    if (focus) {
      for (const n of this.neighborsOf(focus)) near.add(n.id);
      for (const id of revealed) near.add(id);
    }
    const labeled = this.labeledNode();

    const branchEdges = this.state.onlyGit;
    const linkList = this.graphDrawLinks(focus);
    if (branchEdges) {
      // Context wires under the diff so changed hops/imports stay readable.
      linkList.sort((a, b) => Number(linkIsGitChange(a)) - Number(linkIsGitChange(b)));
    }

    const hopOn = this.state.showHops !== false;
    const selHopKey = this.state.selHopKey;
    const hopLabelLinks = [];
    for (const l of linkList) {
      const typed = hopKindOf(l);
      const isCall = l.kind === 'call';
      const selectedHop = typed && hopKeyOf(l) === selHopKey;
      const hoverHop = typed && l === this.hoverHop;
      const nodeOn = !!(focus && (l.s === focus || l.t === focus));
      const gitChange = linkIsGitChange(l);
      // Branch-highlights: hide non-diff edges unless they touch the focused node.
      const contextEdge = branchEdges && !gitChange;
      if (contextEdge && !nodeOn && !selectedHop && !hoverHop) continue;
      const dim = q && !(l.s.id.toLowerCase().includes(q) || l.t.id.toLowerCase().includes(q));
      const c = linkCurve(l);
      if (typed && hopOn) {
        // Quiet until a connected file or this hop is the focus — idle 0.72
        // made every Drizzle/HTTP edge a wall and hid branch colors.
        if (selectedHop || hoverHop) {
          ctx.globalAlpha = 1;
          ctx.lineWidth = (selectedHop ? 3.1 : 2.4) / k;
        } else if (contextEdge) {
          ctx.globalAlpha = 0.1;
          ctx.lineWidth = 0.65 / k;
        } else if (nodeOn) {
          ctx.globalAlpha = 0.92;
          ctx.lineWidth = 2.05 / k;
        } else if (focus || selHopKey) {
          ctx.globalAlpha = 0.07;
          ctx.lineWidth = 0.7 / k;
        } else {
          ctx.globalAlpha = 0.14;
          ctx.lineWidth = 0.75 / k;
        }
        ctx.strokeStyle = hopColor(l);
        ctx.setLineDash(typed === 'http' ? [5 / k * k, 4] : []);
      } else if (this.state.focusOn) {
        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = INK.call;
        ctx.lineWidth = 1.45;
        ctx.setLineDash([]);
      } else {
        const on = focus ? nodeOn : true;
        if (contextEdge) {
          ctx.globalAlpha = 0.08;
        } else {
          ctx.globalAlpha = on ? (focus ? 0.9 : isCall ? 0.34 : hopOn ? 0.12 : 0.26) : 0.05;
        }
        if (dim && !on) ctx.globalAlpha *= 0.3;
        ctx.strokeStyle = isCall ? INK.call : (on && focus && !contextEdge ? l.t.color : INK.edge);
        ctx.lineWidth = contextEdge
          ? (isCall ? 0.55 : 0.45)
          : isCall ? Math.min(2.6, 0.7 + l.weight * 0.3) : Math.min(3.2, 0.55 + l.weight * 0.28);
        ctx.setLineDash(isCall ? [5 / k * k, 4] : []);
      }

      ctx.beginPath();
      ctx.moveTo(c.start.x, c.start.y);
      ctx.quadraticCurveTo(c.cx, c.cy, c.end.x, c.end.y);
      ctx.stroke();
      ctx.setLineDash([]);

      if (typed && hopOn && (selectedHop || hoverHop || (nodeOn && !contextEdge))) {
        hopLabelLinks.push({ l, c, selectedHop });
      }

      if ((this.state.focusOn && !typed) || (nodeOn && focus && !typed && !contextEdge)) {
        const ang = Math.atan2(c.end.y - c.cy, c.end.x - c.cx);
        ctx.globalAlpha = this.state.focusOn ? 0.95 : ctx.globalAlpha;
        ctx.fillStyle = ctx.strokeStyle;
        if (isCall) {
          // a plug prong meeting the socket, rather than an arrowhead
          const px = c.end.x - Math.cos(ang) * 1.5, py = c.end.y - Math.sin(ang) * 1.5;
          ctx.lineWidth = 3.4;
          ctx.strokeStyle = INK.call;
          ctx.beginPath();
          ctx.moveTo(px - Math.cos(ang) * 5.5, py - Math.sin(ang) * 5.5);
          ctx.lineTo(px, py);
          ctx.stroke();
        } else {
          const dx = c.end.x - c.start.x, dy = c.end.y - c.start.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const ax = c.end.x - dx / d * (l.t.r + 2), ay = c.end.y - dy / d * (l.t.r + 2);
          const head = this.state.focusOn ? Math.max(9, 11 / k) : 7;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax - Math.cos(ang - 0.42) * head, ay - Math.sin(ang - 0.42) * head);
          ctx.lineTo(ax - Math.cos(ang + 0.42) * head, ay - Math.sin(ang + 0.42) * head);
          ctx.closePath(); ctx.fill();
        }
      }
    }

    const hopLabelCap = 14;
    const hopRank = (h) => {
      if (h.selectedHop) return 0;
      if (h.l === this.hoverHop) return 1;
      const kind = hopKindOf(h.l);
      if (kind === 'prisma-write' || kind === 'drizzle-write' || kind === 'job') return 2;
      if (kind === 'http' || kind === 'call') return 3;
      return 4;
    };
    const drawHopLabels = hopLabelLinks.length > hopLabelCap
      ? [...hopLabelLinks].sort((a, b) => hopRank(a) - hopRank(b)).slice(0, hopLabelCap)
      : hopLabelLinks;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const { l, c, selectedHop } of drawHopLabels) {
      const text = hopLabelOf(l).slice(0, 42);
      if (!text) continue;
      const mid = bezierAt(c.start, { x: c.cx, y: c.cy }, c.end, 0.5);
      const size = Math.max(9, Math.min(12, 10 / k));
      ctx.font = `${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const w = ctx.measureText(text).width;
      const padX = 5 / k, padY = 3.5 / k;
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = INK.plate;
      ctx.beginPath();
      ctx.roundRect(mid.x - w / 2 - padX, mid.y - size / 2 - padY, w + padX * 2, size + padY * 2, 3 / k);
      ctx.fill();
      ctx.strokeStyle = selectedHop ? hopColor(l) : hopColor(l);
      ctx.lineWidth = (selectedHop ? 1.6 : 1) / k;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = INK.text;
      ctx.fillText(text, mid.x, mid.y);
      const gitTag = l.s.gitStatus === 'A' ? 'new' : l.s.gitChanged ? 'edited' : '';
      if (gitTag && selectedHop) {
        ctx.font = `${Math.max(8, 9 / k)}px Inter, ui-sans-serif, system-ui, sans-serif`;
        ctx.fillStyle = GIT.add;
        ctx.fillText(gitTag, mid.x, mid.y + size / 2 + 8 / k);
      }
    }
    ctx.textBaseline = 'alphabetic';

    const labels = [];
    const hlGit = this.state.highlightGit;
    const focusMode = this.state.focusOn;
    // In focus, hop distance owns opacity. Changed files stay green fill/ring.
    const showGit = hlGit || focusMode;
    const drawNodes = [];
    const seenNode = new Set();
    for (const n of (this.active || this.nodes)) {
      seenNode.add(n.id);
      drawNodes.push(n);
    }
    if (revealGit) {
      for (const id of revealed) {
        if (seenNode.has(id)) continue;
        const n = this.byId[id];
        if (n) drawNodes.push(n);
      }
    }
    for (const n of drawNodes) {
      const match = !q || n.id.toLowerCase().includes(q);
      const on = !focus || near.has(n.id);
      const peek = revealGit && revealed.has(n.id);
      let alpha = focusMode
        ? (n.focusOpacity ?? 1) * (match ? 1 : 0.25)
        : (on ? 1 : 0.16) * (match ? 1 : 0.2);
      // With branch colors on, mute unchanged so folder greens never look like adds —
      // unless this neighbor was just revealed by hovering a changed file.
      // Focus mode does not use that dimming — opacity is hop distance only.
      const neighborhood = !!(focus && on);
      if (!focusMode && hlGit && !n.gitChanged && !peek && !neighborhood) alpha *= 0.28;
      if (!focusMode && hlGit && n.gitStatus === 'D' && !neighborhood) alpha *= 0.85;
      const folderFill = (!focusMode && hlGit && !n.gitChanged && !peek && !neighborhood) ? muteFolderColor(n.color) : n.color;
      if (focusMode) {
        ctx.globalAlpha = Math.min(0.55, alpha) * 0.7;
        ctx.fillStyle = '#9184d9';
        ctx.beginPath();
        if (n.isEndpoint) {
          const b = socketBox(n);
          ctx.roundRect(b.x0 - 5, b.y0 - 5, b.w + 10, b.h + 10, 6);
        } else {
          ctx.arc(n.x, n.y, n.r + 7, 0, 6.2832);
        }
        ctx.fill();
      }
      if (n.isEndpoint) {
        const gitFill = showGit && n.gitStatus === 'A' ? GIT.add
          : showGit && n.gitStatus === 'D' ? GIT.del
          : (!focusMode && hlGit && !n.gitChanged && !peek ? folderFill : null);
        const emph = (n === sel || n === labeled) ? INK.text
          : (showGit && n.gitStatus === 'M') ? GIT.edit
          : (showGit && n.gitStatus === 'A') ? '#12c45a'
          : (showGit && n.gitStatus === 'D') ? '#ff8a95'
          : (peek && !n.gitChanged ? INK.text : null)
          || (q && match && q.length > 1 ? INK.text : null);
        drawSocket(ctx, n, k, alpha, emph, gitFill, showGit && n.gitStatus === 'D');
      } else if (showGit && n.gitChanged) {
        const side = nodeSide(n);
        const h = side / 2;
        const rx = side * 0.22;
        const x0 = n.x - h, y0 = n.y - h;
        const fr = fillFractions(n.gitAdds, n.gitDels, n.lines, n.gitStatus);
        const ringOn = n === sel || n === labeled;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.roundRect(x0, y0, side, side, rx);
        ctx.clip();
        ctx.fillStyle = INK.bg;
        ctx.fillRect(x0, y0, side, side);
        if (fr) {
          const gH = side * (fr.g || 0);
          const rH = fr.r ? Math.max(side * fr.r, n.gitDels ? 2.5 / k : 0) : 0;
          if (gH) {
            ctx.globalAlpha = alpha * 0.85;
            ctx.fillStyle = GIT.add;
            ctx.fillRect(x0, y0 + side - gH, side, gH);
          }
          if (rH) {
            ctx.globalAlpha = alpha * 0.9;
            ctx.fillStyle = GIT.del;
            ctx.fillRect(x0, y0 + side - gH - rH, side, rH);
          }
        } else {
          ctx.globalAlpha = alpha * 0.55;
          ctx.fillStyle = folderFill;
          ctx.fillRect(x0, y0, side, side);
        }
        ctx.restore();
        ctx.beginPath();
        ctx.roundRect(x0, y0, side, side, rx);
        ctx.lineWidth = (ringOn ? 2.5 : 1.15) / k;
        ctx.strokeStyle = ringOn ? INK.text : 'rgba(255,255,255,0.45)';
        ctx.globalAlpha = ringOn ? 0.95 : Math.max(alpha, 0.85);
        ctx.stroke();
      } else {
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, 6.2832);
        // Added = neon green fill; deleted = red; edited keep (unmuted) folder color + ring.
        if (showGit && n.gitStatus === 'A') ctx.fillStyle = GIT.add;
        else if (showGit && n.gitStatus === 'D') ctx.fillStyle = GIT.del;
        else ctx.fillStyle = folderFill;
        ctx.fill();
        if (n === sel || n === labeled) {
          ctx.lineWidth = 2.5 / k; ctx.strokeStyle = INK.text; ctx.globalAlpha = 0.95; ctx.stroke();
        } else if (peek && !n.gitChanged) {
          ctx.lineWidth = 1.6 / k; ctx.strokeStyle = INK.text; ctx.globalAlpha = 0.85; ctx.stroke();
        } else if (showGit && n.gitStatus === 'M') {
          // Edited = bright green ring. Focus keeps hop opacity; the color is the status.
          ctx.lineWidth = 2.4 / k; ctx.strokeStyle = GIT.edit; ctx.globalAlpha = focusMode ? alpha : 1; ctx.stroke();
        } else if (showGit && n.gitStatus === 'A') {
          ctx.lineWidth = 1.6 / k; ctx.strokeStyle = '#12c45a'; ctx.globalAlpha = focusMode ? alpha : 0.95; ctx.stroke();
        } else if (showGit && n.gitStatus === 'D') {
          ctx.lineWidth = 1.8 / k; ctx.strokeStyle = '#ff8a95'; ctx.globalAlpha = focusMode ? alpha : 0.95;
          ctx.setLineDash([3 / k, 2.5 / k]); ctx.stroke(); ctx.setLineDash([]);
        } else if (q && match && q.length > 1) {
          ctx.lineWidth = 1.5 / k; ctx.strokeStyle = INK.text; ctx.globalAlpha = 0.8; ctx.stroke();
        }
      }
      // One neighborhood title at a time (Tab / Shift+Tab cycles). Search hits still collide-cull.
      // Revealed neighbors of a changed file all get names while hovered.
      const primary = labeled && n === labeled;
      const searchHit = q && q.length > 1 && match;
      const gitHit = !focusMode && hlGit && n.gitChanged && (this.state.onlyGit || !q);
      const revealHit = peek && n !== focus;
      const focusKeep = focusMode && (n.focusRole === 'seed' || n.focusPinned);
      if (focusMode || primary || searchHit || gitHit || revealHit) {
        labels.push({
          n,
          on: focusMode ? true : on,
          primary: primary || focusKeep,
          searchHit: searchHit || gitHit || revealHit,
        });
      }
    }

    // Draw primary label last so it wins overlaps against search hits
    labels.sort((a, b) => (a.primary === b.primary ? b.n.r - a.n.r : a.primary ? 1 : -1));
    const placed = [];
    ctx.textAlign = 'center';
    for (const L of labels) {
      const n = L.n;
      const size = Math.max(9, Math.min(13, 9.5 + n.r * 0.22)) / k;
      ctx.font = `${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
      const text = (this.state.focusOn && n.focusLabel) ? n.focusLabel : n.label;
      const w = ctx.measureText(text).width;
      const top = n.isEndpoint ? socketBox(n).y0 : n.y - n.r;
      const y = top - 5 / k;
      const box = { x0: n.x - w / 2 - 3 / k, x1: n.x + w / 2 + 3 / k, y0: y - size, y1: y + 3 / k };
      if (!L.primary) {
        let hit = false;
        for (const p of placed) {
          if (box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0) { hit = true; break; }
        }
        if (hit) continue;
      }
      placed.push(box);
      ctx.globalAlpha = 0.78;
      ctx.fillStyle = INK.plate;
      ctx.beginPath();
      ctx.roundRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, 3);
      ctx.fill();
      ctx.globalAlpha = L.on ? 0.94 : 0.15;
      ctx.fillStyle = n.isEndpoint && !L.on ? INK.call : INK.text;
      ctx.fillText(text, n.x, y);
    }
    if (this.state.focusOn) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const n of drawNodes) {
        if (!n.focusBadge) continue;
        const text = n.focusBadge === 'touched' ? '⚠️ touched' : '✅ untouched';
        const size = 11 / k;
        ctx.font = `${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
        const w = ctx.measureText(text).width;
        const x = n.x + (n.isEndpoint ? socketBox(n).w / 2 : n.r) + 8 / k;
        const y = n.y;
        const padX = 4 / k;
        const padY = 3 / k;
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = INK.plate;
        ctx.beginPath();
        ctx.roundRect(x - padX, y - size / 2 - padY, w + padX * 2, size + padY * 2, 4 / k);
        ctx.fill();
        ctx.strokeStyle = n.focusBadge === 'touched' ? '#e6c07b' : GIT.add;
        ctx.lineWidth = 1 / k;
        ctx.stroke();
        ctx.fillStyle = n.focusBadge === 'touched' ? '#e6c07b' : '#d7ffe8';
        ctx.fillText(text, x, y);
      }
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();

    // folder names live in screen space so they stay 10px at any zoom
    if (this._frameLabels) {
      ctx.save();
      ctx.textAlign = 'left';
      ctx.font = '10px Inter, ui-sans-serif, system-ui, sans-serif';
      for (const L of this._frameLabels) {
        ctx.font = `${L.nested ? 9 : 10}px Inter, ui-sans-serif, system-ui, sans-serif`;
        // drop the name rather than let it run over the neighbouring frame
        if (ctx.measureText(L.text).width > L.w + 8) continue;
        ctx.globalAlpha = (L.fade == null ? 1 : L.fade) * (L.nested ? 0.72 : 0.95);
        ctx.fillStyle = L.color;
        ctx.fillText(L.text, L.x + 1, L.y - 4);
      }
      ctx.restore();
    }
    this.positionHopCard();
    this.positionTooltip();
  }

  noteLayoutFrame() {
    const epoch = this.props.layoutEpoch;
    // Report only after the sim has cooled. A single frame still has nodes in flight.
    if (!epoch || !this._overlaySettled || !this._captureReady || !this.w || !this.h) return;
    if (this.props.viewActive === false) return;
    if (this._reportedEpoch === epoch) return;
    this._reportedEpoch = epoch;
    this.props.onLayoutFrame?.(epoch);
  }

  paintFolderLabels(folderFade) {
    const ctx = this.ctx;
    const labels = this._frameLabels || [];
    if (!ctx || !labels.length) return [];
    const boxes = [];
    const names = labels.map((L) => L.text || '');
    const partsOf = (text) => String(text || '').split('/').filter(Boolean);
    const uniqueTail = (text) => {
      const parts = partsOf(text);
      if (parts.length < 2) return text;
      for (let n = 1; n <= parts.length; n++) {
        const tail = parts.slice(-n).join('/');
        const same = names.filter((other) => partsOf(other).slice(-n).join('/') === tail).length;
        if (same === 1) return tail;
      }
      return text;
    };
    ctx.save();
    ctx.font = '400 17px Inter, ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const fits = (text, maxW) => ctx.measureText(text).width <= maxW;
    const endClip = (text, maxW) => {
      if (fits(text, maxW)) return text;
      let s = text;
      while (s.length > 1 && !fits(`${s}…`, maxW)) s = s.slice(0, -1);
      return s ? `${s}…` : '…';
    };
    const choose = (full, maxW, used) => {
      const parts = partsOf(full);
      const last = parts[parts.length - 1] || full;
      const parent = parts.length > 1 ? parts[parts.length - 2] : '';
      const lastShared = names.filter((other) => partsOf(other).slice(-1)[0] === last).length > 1;
      const opts = [];
      const push = (s) => { if (s && !opts.includes(s)) opts.push(s); };
      push(full);
      push(uniqueTail(full));
      if (lastShared && parent) {
        push(`${parent[0]}/${last}`);
        push(endClip(`${parent[0]}/${last}`, maxW));
      }
      if (!lastShared) push(last);
      push(endClip(last, maxW));
      push(endClip(full, maxW));
      return opts.find((opt) => fits(opt, maxW) && !used.has(opt))
        || opts.find((opt) => fits(opt, maxW))
        || '…';
    };
    const planned = labels.map((L) => ({
      L,
      maxW: Math.max(8, (L.w || 0) - 10),
    })).filter((item) => item.L.text);
    const used = new Set();
    for (const item of [...planned].sort((a, b) => b.maxW - a.maxW)) {
      item.chosen = choose(item.L.text, item.maxW, used);
      used.add(item.chosen);
    }
    for (const item of planned) {
      const L = item.L;
      const text = item.chosen;
      const x = L.x + 5;
      const y = L.y + 18;
      ctx.globalAlpha = folderFade * 0.95;
      ctx.fillStyle = L.color;
      ctx.fillText(text, x, y);
      const lw = ctx.measureText(text).width;
      boxes.push({ x0: x - 2, y0: y - 18, x1: Math.min(L.x + L.w - 2, x + lw + 4), y1: y + 3 });
    }
    ctx.restore();
    return boxes;
  }

  drawScreenLabels(queue, mono) {
    const ctx = this.ctx;
    if (!ctx || !queue?.length) return;
    const ranked = [...queue].sort((a, b) => {
      const rank = (item) => (item.hoverNode ? 0 : item.changed ? 1 : 2);
      const d = rank(a) - rank(b);
      if (d) return d;
      return (b.n.gitAdds || 0) - (a.n.gitAdds || 0);
    });
    const placed = [...(this._folderLabelBoxes || [])];
    const hits = (b) => placed.some((p) => b.x0 < p.x1 && b.x1 > p.x0 && b.y0 < p.y1 && b.y1 > p.y0);
    const k = this.view?.k || 1;
    const skip = new Set();
    if (k < 0.6) {
      const byCell = new Map();
      for (const item of queue) {
        if (!item.changed || item.hoverNode) continue;
        const key = item.n.cellKey || '';
        const list = byCell.get(key) || [];
        list.push(item);
        byCell.set(key, list);
      }
      ctx.save();
      ctx.font = `600 12px ${mono}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (const list of byCell.values()) {
        if (list.length < 2) continue;
        for (const item of list) skip.add(item);
        let sx = 0, top = Infinity;
        for (const item of list) {
          const p = this.worldToScreen(item.n.x, item.n.y);
          sx += p.x;
          const half = (item.n.isEndpoint ? (item.n.r || 6) : nodeSide(item.n) / 2) * k;
          top = Math.min(top, p.y - half);
        }
        const text = `${list.length} changed`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = INK.bg;
        ctx.strokeText(text, sx / list.length, top - 6);
        ctx.fillStyle = '#e9e9ed';
        ctx.fillText(text, sx / list.length, top - 6);
      }
      ctx.restore();
    }
    const drawOne = (item) => {
      if (skip.has(item) && !item.hoverNode) return;
      const n = item.n;
      const sc = this.worldToScreen(n.x, n.y);
      const square = item.changed && !n.isEndpoint;
      const marker = square ? nodeSide(n) / 2 : (n.r || 6);
      const half = marker * this.view.k;
      const name = item.name.length > 28 ? `${item.name.slice(0, 26)}…` : item.name;
      if (!name) return;
      ctx.font = `600 11px ${mono}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      const nameW = ctx.measureText(name).width;
      const bits = [];
      if (item.changed && n.gitAdds) bits.push({ text: `+${n.gitAdds}`, color: GIT.add });
      if (item.changed && n.gitDels) bits.push({ text: `${bits.length ? ' ' : ''}−${n.gitDels}`, color: GIT.del });
      ctx.font = `11px ${mono}`;
      const countW = bits.reduce((sum, bit) => sum + ctx.measureText(bit.text).width, 0);
      const width = Math.max(nameW, countW);
      const pad = 4;
      const tail = bits.length ? 22 : 6;
      const home = sc.y - half - 4 - tail;
      const slots = [home, home - 4, home - 8];
      let chosen = null;
      let fallback = null;
      for (const nameY of slots) {
        const y0 = nameY - 12;
        const y1 = nameY + tail;
        const box = { x0: sc.x - width / 2 - pad, x1: sc.x + width / 2 + pad, y0, y1 };
        if (!fallback) fallback = { nameY, box };
        if (hits(box)) continue;
        chosen = { nameY, box };
        break;
      }
      if (!chosen) chosen = fallback;
      if (!chosen) return;
      const { nameY, box } = chosen;
      placed.push(box);
      ctx.font = `600 11px ${mono}`;
      ctx.textAlign = 'center';
      ctx.globalAlpha = item.on || item.changed || item.hoverNode ? 1 : 0.35;
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK.bg;
      ctx.strokeText(name, sc.x, nameY);
      ctx.fillStyle = item.changed ? '#e9e9ed' : '#b3b6c8';
      ctx.fillText(name, sc.x, nameY);
      if (!bits.length) return;
      const countY = nameY + 13;
      ctx.font = `11px ${mono}`;
      let cursor = sc.x - countW / 2;
      ctx.textAlign = 'left';
      const joined = bits.map((bit) => bit.text).join('');
      ctx.strokeStyle = INK.bg;
      ctx.strokeText(joined, cursor, countY);
      bits.forEach((bit) => {
        ctx.fillStyle = bit.color;
        ctx.fillText(bit.text, cursor, countY);
        cursor += ctx.measureText(bit.text).width;
      });
    };
    ctx.save();
    for (const item of ranked) drawOne(item);
    ctx.restore();
  }

  positionHopCard() {
    const el = this.hopCardRef?.current;
    if (!el) return;
    const hopLink = this.hopLinkByKey(this.state.selHopKey);
    if (!hopLink || !hopLink.s || !hopLink.t) return;
    const c = linkCurve(hopLink);
    const mid = bezierAt(c.start, { x: c.cx, y: c.cy }, c.end, 0.5);
    const sc = this.worldToScreen(mid.x, mid.y);
    const x = Math.min((this.w || 800) - 312, Math.max(8, sc.x + 14));
    const y = Math.min((this.h || 600) - 80, Math.max(8, sc.y + 16));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }

  positionTooltip() {
    const el = this.tipRef?.current;
    if (!el) return;
    const n = this.hover;
    if (!n) {
      el.style.visibility = 'hidden';
      return;
    }
    const side = nodeSide(n) * this.view.k;
    const sc = this.worldToScreen(n.x, n.y);
    const w = el.offsetWidth || 280;
    const h = el.offsetHeight || 88;
    const obstacles = [];
    const addBox = (node) => {
      const p = this.worldToScreen(node.x, node.y);
      const s = nodeSide(node) * this.view.k / 2 + 22;
      obstacles.push({ x0: p.x - s, y0: p.y - s - 26, x1: p.x + s, y1: p.y + s + 18 });
    };
    addBox(n);
    for (const other of this.neighborsOf(n)) if (other && other !== n) addBox(other);
    for (const r of this.rects || []) {
      const x0 = this.view.x + r.x0 * this.view.k;
      const y0 = this.view.y + r.y0 * this.view.k;
      const x1 = this.view.x + r.x1 * this.view.k;
      obstacles.push({ x0, y0: y0 - 2, x1, y1: y0 + 22 });
    }
    const overlapArea = (x, y) => obstacles.reduce((sum, o) => {
      const wOver = Math.min(x + w, o.x1) - Math.max(x, o.x0);
      const hOver = Math.min(y + h, o.y1) - Math.max(y, o.y0);
      return sum + (wOver > 0 && hOver > 0 ? wOver * hOver : 0);
    }, 0);
    const clamp = (x, y) => [
      Math.max(8, Math.min((this.w || 0) - w - 8, x)),
      Math.max(8, Math.min((this.h || 0) - h - 76, y)),
    ];
    const spots = [
      [sc.x + side / 2 + 20, sc.y - h / 2],
      [sc.x - side / 2 - w - 20, sc.y - h / 2],
      [sc.x + side / 2 + 20, sc.y + side / 2 + 28],
      [sc.x - side / 2 - w - 20, sc.y + side / 2 + 28],
      [sc.x - w / 2, sc.y - side / 2 - h - 36],
    ];
    let best = clamp(spots[0][0], spots[0][1]);
    let bestArea = Infinity;
    for (const [x, y] of spots) {
      const spot = clamp(x, y);
      const area = overlapArea(spot[0], spot[1]);
      if (area < bestArea) { best = spot; bestArea = area; }
      if (area === 0) break;
    }
    const left = best[0];
    const top = best[1];
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = 'visible';
  }

  noteZoom() {
    if (this._dead) return;
    const pct = Math.round((this.view?.k || 1) * 100);
    if (this.state.zoomPct === pct) return;
    this.setState({ zoomPct: pct });
  }

  zoomBy(factor) {
    const cx = (this.w || 1) / 2;
    const cy = (this.h || 1) / 2;
    const k = Math.min(4, Math.max(0.15, this.view.k * factor));
    const r = k / this.view.k;
    this.view.x = cx - (cx - this.view.x) * r;
    this.view.y = cy - (cy - this.view.y) * r;
    this.view.k = k;
    this.noteZoom();
    this.kick(0.45);
  }

  enterDefaultFocus() {
    this.setState({
      focusOn: true,
      onlyGit: false,
      highlightGit: true,
      focusSeedMode: 'changed',
      focusHops: this.state.focusHopsTouched ? this.state.focusHops : 1,
    }, () => {
      this.applyFilter();
      this.writeFocusUrl();
      this.queueFit({ all: true });
    });
  }

  setFilesMode(mode) {
    this._viewModePinned = true;
    if (mode === 'focus') {
      const turnOn = () => { if (!this.state.focusOn) this.toggleFocus(); else this.queueFit({ all: true }); };
      if (this.state.onlyGit) this.setState({ onlyGit: false }, () => { this.applyFilter(); turnOn(); });
      else turnOn();
      return;
    }
    const leaveFocus = (done) => {
      if (!this.state.focusOn) { done(); return; }
      this.restoreFocusPositions();
      this.setState({ focusOn: false }, () => { this.writeFocusUrl(); done(); });
    };
    if (mode === 'changed') {
      leaveFocus(() => this.setState({ onlyGit: true, highlightGit: true }, () => {
        this.applyFilter();
        const ns = (this.nodes || []).filter((n) => n.gitChanged && !n.off);
        if (ns.length) this.fitNodes(ns, { pad: 72, maxK: 2.2 });
        else this.queueFit({ all: true });
      }));
      return;
    }
    leaveFocus(() => this.setState({ onlyGit: false }, () => {
      this.applyFilter();
      this.queueFit({ all: true });
    }));
  }

  toggleOnlyChangedImports() {
    this.setState((st) => ({ onlyChangedImports: !st.onlyChangedImports }), () => this.applyFilter());
  }

  toggleTestsUnified() {
    const hideTests = !this.state.hideTests;
    this.patchFocus({ hideTests, focusHideTests: hideTests });
  }

  toggleApiHops() {
    const on = !(this.state.showCalls && this.state.showHops !== false);
    this.setState({ showCalls: on, showHops: on }, () => {
      if (!on) this.selectHop(null);
      this.applyFilter();
    });
  }

  resetView() {
    if (this.state.focusOn) this.restoreFocusPositions();
    this._viewModePinned = false;
    this._gitHighlightPinned = this.state.gitFileCount > 0 ? true : null;
    const focusOn = !!(this.props.initialOnlyGit && this.state.gitFileCount > 0);
    this.setState({
      folderDepth: 2,
      hideTests: true,
      hideGenerated: true,
      showCalls: true,
      showHops: true,
      highlightGit: this.state.gitFileCount > 0,
      onlyGit: false,
      onlyChangedImports: false,
      focusOn,
      focusSeedMode: 'changed',
      focusSeeds: [],
      focusHops: 1,
      focusDir: 'both',
      focusPins: [],
      focusHideTests: true,
      focusHopsTouched: false,
      focusPick: null,
      focusQuery: '',
      query: '',
    }, () => {
      this.props.onQueryChange?.('');
      this.cells = null;
      this.frames = null;
      this.applyFilter();
      this.writeFocusUrl();
      this.queueFit({ all: true });
    });
  }

  copyViewLink() {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    const done = () => {
      this.setState({ focusCopied: 'Copied' });
      clearTimeout(this._copyTimer);
      this._copyTimer = setTimeout(() => {
        if (!this._dead) this.setState({ focusCopied: '' });
      }, 1400);
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(done).catch(done);
    else done();
  }

  graphSummary() {
    let adds = 0;
    let dels = 0;
    let imports = 0;
    let risky = 0;
    for (const n of this.nodes || []) {
      if (!n.gitChanged) continue;
      adds += n.gitAdds || 0;
      dels += n.gitDels || 0;
    }
    for (const l of this.links || []) {
      if (!l.s || !l.t) continue;
      if ((!l.kind || l.kind === 'import') && (l.s.gitStatus === 'A' || l.t.gitStatus === 'A')) imports += 1;
      const kind = hopKindOf(l);
      if (kind && (kind.endsWith('write') || kind === 'job') && l.s.gitChanged) risky += 1;
    }
    const counts = this.state.gitCounts || {};
    return {
      kind: 'files',
      files: (counts.A || 0) + (counts.M || 0) + (counts.D || 0),
      adds, dels, imports, risky,
    };
  }

  hoverTip() {
    const n = this.state.hoverId ? this.byId?.[this.state.hoverId] : null;
    if (!n) return null;
    let imports = 0;
    let importedBy = 0;
    for (const l of this.links || []) {
      if (l.kind && l.kind !== 'import') continue;
      if (l.s === n) imports += 1;
      if (l.t === n) importedBy += 1;
    }
    const slash = n.id.lastIndexOf('/');
    return {
      name: n.label || n.name,
      adds: n.gitAdds || 0,
      dels: n.gitDels || 0,
      changed: !!n.gitChanged,
      summary: fallbackSummary({
        summary: n.gitSummary || n.summary || '',
        adds: n.gitAdds || 0,
        dels: n.gitDels || 0,
      }),
      path: slash > 0 ? n.id.slice(0, slash) : n.id,
      lines: n.lines || 0,
      imports,
      importedBy,
    };
  }

  statusLine() {
    const total = (this.nodes || []).length;
    const shown = (this.active || this.nodes || []).length;
    const bits = [];
    if (this.state.focusOn) {
      const hops = this.state.focusHops;
      const from = this.state.focusSeedMode === 'picked' ? 'picked files' : 'changed files';
      bits.push('Focus', `${from} + ${hops} hop${hops === 1 ? '' : 's'}`);
    } else if (this.state.onlyGit) bits.push('Changed only');
    else bits.push('All files');
    bits.push(`${shown} of ${total} files`);
    if (this.state.hideTests) bits.push('tests hidden');
    if (!this.state.hideGenerated) bits.push('generated shown');
    bits.push('size = lines');
    return bits.join(' · ');
  }

  publishApi() {
    if (!this.props.onGraphApi || this._dead) return;
    const api = this.renderVals();
    if (api.sig === this._apiSig) return;
    this._apiSig = api.sig;
    this.props.onGraphApi(api);
  }

  focusGraph() {
    return {
      nodes: (this.nodes || []).map((n) => ({ id: n.id })),
      links: (this.links || [])
        .filter((l) => l.s && l.t && (!l.kind || l.kind === 'import'))
        .map((l) => ({ source: l.s.id, target: l.t.id })),
    };
  }

  focusInput() {
    const git = this.props.gitInfo || {};
    const changed = (this.nodes || [])
      .filter((n) => n.gitChanged)
      .map((n) => ({ id: n.id, status: n.gitStatus || 'M' }));
    return {
      on: true,
      seedMode: this.state.focusSeedMode,
      seeds: this.state.focusSeeds,
      hops: this.state.focusHops,
      direction: this.state.focusDir,
      pins: this.state.focusPins,
      hideTests: this.state.focusHideTests,
      base: this.state.gitBaseLabel || this.state.focusBase || '',
      changed,
      head: git.headSha || git.packages?.[0]?.head || '',
      baseSha: git.baseSha || git.packages?.[0]?.baseSha || '',
    };
  }

  clearFocusMarks() {
    for (const n of this.nodes || []) {
      n.focusOff = false;
      n.focusOpacity = null;
      n.focusBadge = null;
      n.focusLabel = null;
      n.focusPinned = false;
      n.focusHop = null;
      n.focusRole = null;
    }
    this._focusView = null;
    if (this.state.focusSummary) this.setState({ focusSummary: '' });
  }

  snapshotFocusPositions() {
    if (this._preFocusPos || !this.nodes?.length) return;
    this._preFocusPos = this.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  }

  restoreFocusPositions() {
    if (!this._preFocusPos) return;
    const by = new Map(this._preFocusPos.map((p) => [p.id, p]));
    for (const n of this.nodes || []) {
      const p = by.get(n.id);
      if (!p) continue;
      n.x = p.x;
      n.y = p.y;
      n.vx = 0;
      n.vy = 0;
    }
    this._preFocusPos = null;
    this._focusSig = null;
  }

  applyFocusOverlay() {
    if (!this.state.focusOn || !this.nodes?.length) return;
    this.snapshotFocusPositions();
    const view = computeFocusView(this.focusGraph(), this.focusInput());
    this._focusView = view;
    const byId = new Map(view.nodes.map((n) => [n.id, n]));
    for (const n of this.nodes) {
      const info = byId.get(n.id);
      if (!info) {
        n.focusOff = true;
        n.focusBadge = null;
        n.focusPinned = false;
        n.focusLabel = null;
        n.focusHop = null;
        n.focusRole = null;
        continue;
      }
      n.focusOff = false;
      n.focusHop = info.hop;
      n.focusOpacity = info.opacity;
      n.focusBadge = info.badge;
      n.focusLabel = info.label;
      n.focusRole = info.role;
      n.focusPinned = !!info.pinned;
    }
    const visible = new Set(view.nodes.map((n) => n.id));
    const edgeSet = new Set(view.edges.map((e) => `${e.source}\0${e.target}`));
    this.active = this.nodes.filter((n) => visible.has(n.id));
    this.activeLinks = (this.links || []).filter((l) => {
      if (!l.s || !l.t) return false;
      if (l.kind && l.kind !== 'import') return false;
      return edgeSet.has(`${l.s.id}\0${l.t.id}`);
    });
    this.cells = null;
    this.frames = null;
    const sig = `${view.summary}|${view.direction}|${view.nodes.map((n) => n.id).join('|')}`;
    if (sig !== this._focusSig) {
      this._focusSig = sig;
      this.queueFit({ all: true });
    }
    const patch = {};
    if (view.summary !== this.state.focusSummary) patch.focusSummary = view.summary;
    if (this.state.selId && !visible.has(this.state.selId)) {
      patch.selId = null;
      patch.selHopKey = null;
      patch.code = null;
      patch.codeDiff = null;
    }
    if (Object.keys(patch).length) this.setState(patch);
  }

  writeFocusUrl() {
    if (this.props.active === false || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    for (const key of ['focus', 'seedMode', 'seeds', 'hops', 'dir', 'pins', 'hideTests', 'base']) {
      params.delete(key);
    }
    if (this.state.focusOn) {
      const extra = new URLSearchParams(encodeFocusQuery({
        on: true,
        seedMode: this.state.focusSeedMode,
        seeds: this.state.focusSeeds,
        hops: this.state.focusHops,
        direction: this.state.focusDir,
        pins: this.state.focusPins,
        hideTests: this.state.focusHideTests,
        base: this.state.gitBaseLabel || this.state.focusBase || '',
      }));
      for (const [key, value] of extra) params.set(key, value);
    }
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(null, '', next);
  }

  patchFocus(partial, { heat = 0.55 } = {}) {
    this.setState(partial, () => {
      this.applyFilter();
      this.writeFocusUrl();
      this.queueFit({ all: true });
      this.kick(this.state.focusOn ? heat : 0.02);
    });
  }

  toggleFocus() {
    const next = !this.state.focusOn;
    if (!next) this.restoreFocusPositions();
    const patch = { focusOn: next, focusPick: null, focusQuery: '' };
    if (next && !this.state.focusHopsTouched) patch.focusHops = defaultHops(this.state.focusSeedMode);
    this.patchFocus(patch, { heat: next ? 0.7 : 0.02 });
  }

  useChangedSeeds() {
    const patch = { focusSeedMode: 'changed', focusPick: null };
    if (!this.state.focusHopsTouched) patch.focusHops = defaultHops('changed');
    this.patchFocus(patch);
  }

  usePickedSeeds() {
    if (this.state.focusSeeds.length < 2) return;
    const patch = { focusSeedMode: 'picked' };
    if (!this.state.focusHopsTouched) patch.focusHops = defaultHops('picked');
    this.patchFocus(patch);
  }

  addFocusSeed(id) {
    if (!id || this.state.focusSeeds.includes(id) || this.state.focusSeeds.length >= 4) return;
    const seeds = [...this.state.focusSeeds, id];
    const patch = { focusSeeds: seeds, focusQuery: '' };
    if (seeds.length >= 2) {
      patch.focusSeedMode = 'picked';
      patch.focusPick = null;
      if (!this.state.focusHopsTouched && this.state.focusSeedMode !== 'picked') patch.focusHops = defaultHops('picked');
    } else {
      patch.focusPick = 'seed';
    }
    this.patchFocus(patch);
  }

  removeFocusSeed(id) {
    const seeds = this.state.focusSeeds.filter((seed) => seed !== id);
    const patch = { focusSeeds: seeds };
    if (seeds.length < 2) {
      patch.focusSeedMode = 'changed';
      if (!this.state.focusHopsTouched) patch.focusHops = defaultHops('changed');
    }
    this.patchFocus(patch);
  }

  addFocusPin(id) {
    if (!id || this.state.focusPins.includes(id) || this.state.focusPins.length >= 8) return;
    this.patchFocus({ focusPins: [...this.state.focusPins, id], focusQuery: '', focusPick: null });
  }

  removeFocusPin(id) {
    this.patchFocus({ focusPins: this.state.focusPins.filter((pin) => pin !== id) });
  }

  setFocusHops(hops) {
    this.patchFocus({ focusHops: hops, focusHopsTouched: true });
  }

  setFocusDir(direction) {
    this.patchFocus({ focusDir: direction });
  }

  focusMatches() {
    const q = (this.state.focusQuery || '').trim().toLowerCase();
    if (!q || !this.state.focusPick) return [];
    const chosen = new Set(this.state.focusPick === 'pin' ? this.state.focusPins : this.state.focusSeeds);
    const out = [];
    for (const n of this.nodes || []) {
      if (chosen.has(n.id)) continue;
      if (this.state.focusPick === 'seed' && this.state.focusSeeds.length >= 4) break;
      const label = `${n.label || ''} ${n.name || ''} ${n.id}`.toLowerCase();
      if (!label.includes(q)) continue;
      out.push(n);
      if (out.length >= 8) break;
    }
    return out;
  }

  copyFocusJson() {
    const payload = this._focusView
      ? JSON.stringify(this._focusView.state, null, 2)
      : focusStateJson(this.focusInput());
    const done = () => {
      this.setState({ focusCopied: 'Copied' });
      clearTimeout(this._copyTimer);
      this._copyTimer = setTimeout(() => {
        if (!this._dead) this.setState({ focusCopied: '' });
      }, 1400);
    };
    const fallback = () => {
      const el = document.createElement('textarea');
      el.value = payload;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.left = '-9999px';
      document.body.appendChild(el);
      el.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      el.remove();
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(payload).then(done).catch(() => { fallback(); done(); });
    else { fallback(); done(); }
  }

  renderVals() {
    const sel = this.state.selId && this.byId[this.state.selId];
    let selVal = null;
    if (sel) {
      const mk = other => ({ path: other.label, onClick: () => this.select(other.id) });
      // Named imports only — bare/side-effect loads get a quiet note, not a fake symbol.
      const symList = (fileId, l) => (l.symbols || [])
        .map(name => ({ name, sig: this.sig(fileId, name) }));
      const imports = this.links.filter(l => l.kind === 'import' && !l.off);
      const incoming = imports.filter(l => l.t === sel).map(l => ({
        ...mk(l.s), syms: symList(sel.id, l), loadsModule: !!(l.sideEffect && !(l.symbols || []).length),
      }));
      const outgoing = imports.filter(l => l.s === sel).map(l => ({
        ...mk(l.t), syms: symList(l.t.id, l), loadsModule: !!(l.sideEffect && !(l.symbols || []).length),
      }));

      const callLinks = this.links.filter(l => l.kind === 'call' && !l.off);
      const callers = callLinks.filter(l => l.t === sel).map(l => ({
        path: l.s.id, onClick: () => this.select(l.s.id),
        urls: (l.urls || []).map(text => ({ text })),
      }));
      const callsOut = callLinks.filter(l => l.s === sel).map(l => {
        const meta = (this.endpointById || {})[l.t.id] || {};
        return {
          path: l.t.id, url: (l.urls && l.urls[0]) || meta.url || l.t.label,
          methods: (meta.methods || []).join(' '), onClick: () => this.select(l.t.id),
        };
      });

      const bySym = {};
      for (const l of imports) {
        if (l.t !== sel) continue;
        for (const sym of (l.symbols || [])) (bySym[sym] = bySym[sym] || []).push(l.s.label);
      }
      const symbolRows = Object.entries(bySym).sort((a, b) => b[1].length - a[1].length)
        .map(([sym, users]) => ({ sym, sig: this.sig(sel.id, sym), label: users.length === 1 ? users[0] : users.length + ' files' }));

      const meta = (this.endpointById || {})[sel.id];
      const code = this.state.code;
      const codeDiff = this.state.codeDiff;
      const diffLines = codeDiff?.lines || null;
      const addN = diffLines ? diffLines.filter((l) => l.type === 'add').length : 0;
      const delN = diffLines ? diffLines.filter((l) => l.type === 'del').length : 0;
      let codeMeta = '';
      if (diffLines?.length) {
        const bits = [];
        if (addN) bits.push(`+${addN}`);
        if (delN) bits.push(`−${delN}`);
        codeMeta = bits.length ? bits.join(' ') : 'diff';
      } else if (code) {
        codeMeta = code.split('\n').length + ' lines';
      }
      selVal = {
        label: sel.label, path: sel.id, inDeg: incoming.length, outDeg: outgoing.length,
        endpoint: meta ? { url: meta.url, methods: (meta.methods || []).map(name => ({ name })) } : null,
        callers, hasCallers: callers.length > 0, callerCount: callers.length,
        callsOut, hasCallsOut: callsOut.length > 0, callsOutCount: callsOut.length,
        incoming, outgoing, noIncoming: incoming.length === 0, noOutgoing: outgoing.length === 0,
        symbolRows, hasSymbols: symbolRows.length > 0,
        code, codeDiff, diffLines, codeMeta,
        hasCode: !!(diffLines?.length || code),
        gitChanged: !!sel.gitChanged,
        gitStatus: sel.gitStatus || null,
      };
    }
    const counts = this.groupCounts || {};
    const gs = this.groups;
    const ring = this.labelRing();
    const labeled = this.labeledNode();
    const setQuery = (query) => {
      this.setState({ query }, () => this.kick());
      this.props.onQueryChange?.(query);
    };
    let hopCard = null;
    const hopLink = this.hopLinkByKey(this.state.selHopKey);
    if (hopLink && hopLink.s && hopLink.t) {
      const c = linkCurve(hopLink);
      const mid = bezierAt(c.start, { x: c.cx, y: c.cy }, c.end, 0.5);
      const sc = this.worldToScreen(mid.x, mid.y);
      const kind = hopKindOf(hopLink);
      hopCard = {
        x: Math.min((this.w || 800) - 312, Math.max(8, sc.x + 14)),
        y: Math.min((this.h || 600) - 80, Math.max(8, sc.y + 16)),
        kind,
        kindLabel: HOP_KIND_LABEL[kind] || kind,
        color: hopColor(hopLink),
        label: hopLabelOf(hopLink),
        change: hopLink.s.gitStatus === 'A' ? 'new' : hopLink.s.gitChanged ? 'edited' : null,
        fields: hopLink.fields || [],
        protected: hopLink.protected || [],
        urls: kind === 'http' ? [] : (hopLink.urls || []),
        from: hopLink.s.label,
        to: hopLink.t.label,
      };
    }
    return {
      canvasRef: this.canvasRef,
      legendRef: this.legendRef,
      repoName: this.state.repoName || 'codebase',
      statLine: this.state.stats || 'loading…',
      captureBanner: this.props.captureBanner || '',
      query: this.state.query,
      sidebarOpen: this.props.sidebarOpen !== false,
      panelTab: this.state.panelTab || 'details',
      setPanelTab: (tab) => this.setState({ panelTab: tab }),
      labelCycleHint: ring.length > 1
        ? `Tab ${((this.labelCycleIndex || 0) % ring.length) + 1}/${ring.length}${labeled ? ` · ${labeled.label}` : ''}`
        : '',
      folderDepth: this.state.folderDepth,
      folderDepthLabel: String(this.state.folderDepth),
      onFolderDepth: e => {
        const folderDepth = Math.max(0, Math.min(3, +e.target.value));
        this.setState({ folderDepth }, () => {
          this.cells = null; this.frames = null;
          this.queueFit({ all: true }); this.kick(1);
        });
      },
      testsLabel: this.state.hideTests ? 'Show tests' : 'Hide tests',
      toggleTests: () => this.setState({ hideTests: !this.state.hideTests }, () => { this.applyFilter(); this.queueFit({ all: true }); }),
      generatedLabel: this.state.hideGenerated ? 'Show generated' : 'Hide generated',
      generatedBorder: this.state.hideGenerated ? 'var(--color-accent-700)' : 'var(--color-neutral-800)',
      generatedColor: this.state.hideGenerated ? 'var(--color-accent-300)' : 'var(--color-neutral-500)',
      toggleGenerated: () => this.setState({ hideGenerated: !this.state.hideGenerated }, () => { this.applyFilter(); this.queueFit({ all: true }); }),
      callsLabel: this.state.showCalls ? 'API calls on' : 'API calls off',
      callsBorder: this.state.showCalls ? 'var(--color-accent-700)' : 'var(--color-neutral-800)',
      callsColor: this.state.showCalls ? 'var(--color-accent-300)' : 'var(--color-neutral-500)',
      toggleCalls: () => this.setState({ showCalls: !this.state.showCalls }, () => this.applyFilter()),
      hopsOn: this.state.showHops !== false,
      hopsLabel: this.state.showHops !== false ? 'Typed hops on' : 'Typed hops off',
      hopsBorder: this.state.showHops !== false ? 'var(--color-accent-700)' : 'var(--color-neutral-800)',
      hopsColor: this.state.showHops !== false ? 'var(--color-accent-300)' : 'var(--color-neutral-500)',
      toggleHops: () => this.setState((st) => ({ showHops: st.showHops === false }), () => {
        if (this.state.showHops === false) this.selectHop(null);
        this.applyFilter();
      }),
      hopCard,
      hopCardRef: this.hopCardRef,
      clearHop: () => this.selectHop(null),
      highlightGit: this.state.highlightGit,
      onlyGit: this.state.onlyGit,
      gitSummary: this.state.gitSummary,
      gitHeadLabel: this.state.gitHeadLabel || '',
      gitBaseLabel: this.state.gitBaseLabel || '',
      gitPr: this.state.gitPr || null,
      gitBaseNote: this.state.gitBaseNote || '',
      gitBaseSource: this.state.gitBaseSource || '',
      comparePr: this.props.comparePr || '',
      compareInput: this.state.compareInput || '',
      onCompareInput: (e) => this.setState({ compareInput: e.target.value }),
      submitCompare: () => {
        if (!this.props.onComparePr) return;
        this.props.onComparePr((this.state.compareInput || '').trim());
      },
      clearCompare: () => {
        this.setState({ compareInput: '' });
        if (this.props.onComparePr) this.props.onComparePr('');
      },
      gitStale: this.state.gitStale,
      gitMissing: this.state.gitMissing,
      gitSourcesNewer: this.state.gitSourcesNewer,
      gitStaleReason: this.state.gitStaleReason,
      gitFileCount: this.state.gitFileCount,
      gitCounts: this.state.gitCounts || { A: 0, M: 0, D: 0 },
      toggleHighlightGit: () => {
        const highlightGit = !this.state.highlightGit;
        this._gitHighlightPinned = highlightGit;
        this.setState({ highlightGit }, () => this.kick());
      },
      toggleOnlyGit: () => this.setState({ onlyGit: !this.state.onlyGit }, () => {
        this.applyFilter();
        this.queueFit({ all: true });
      }),
      focusGit: () => {
        // Hide everything else, keep foldering, then frame the diff.
        this.setState({ onlyGit: true, highlightGit: true }, () => {
          this.applyFilter();
          const ns = (this.nodes || []).filter((n) => n.gitChanged && !n.off);
          if (ns.length) this.fitNodes(ns, { pad: 64, maxK: 2.8 });
          else this.queueFit({ all: true });
          this.kick();
        });
      },
      onReanalyze: this.props.onReanalyze,
      branchInput: this.state.branchInput || '',
      branchBusy: !!this.props.branchBusy,
      branchError: this.props.branchError || '',
      onBranchInput: (e) => this.setState({ branchInput: e.target.value }),
      submitBranch: () => {
        const value = (this.state.branchInput || '').trim();
        if (!value || !this.props.onSwitchBranch) return;
        Promise.resolve(this.props.onSwitchBranch(value)).then((ok) => {
          if (ok) this.setState({ branchInput: '' });
        });
      },
      refit: () => this.queueFit({ all: true }),
      focusOn: this.state.focusOn,
      focusSeedMode: this.state.focusSeedMode,
      focusSeeds: this.state.focusSeeds,
      focusHops: this.state.focusHops,
      focusDir: this.state.focusDir,
      focusPins: this.state.focusPins,
      focusHideTests: this.state.focusHideTests,
      focusQuery: this.state.focusQuery || '',
      focusPick: this.state.focusPick,
      focusCopied: this.state.focusCopied || '',
      focusSummary: this.state.focusSummary || this._focusView?.summary || '',
      focusShaPill: formatShaPill(this.props.gitInfo?.baseSha, this.props.gitInfo?.headSha),
      focusSeedChips: (() => {
        const ids = (this.state.focusSeedMode === 'picked'
          ? this.state.focusSeeds
          : (this.nodes || []).filter((n) => n.gitChanged && !(this.state.focusHideTests && isTestPath(n.id))).map((n) => n.id))
          .filter((id) => shortDirLabel(id).trim());
        return ids.slice(0, 4).map((id) => ({
          id,
          label: shortDirLabel(id),
          removable: this.state.focusSeedMode === 'picked',
        }));
      })(),
      focusSeedMore: Math.max(0, ((this.state.focusSeedMode === 'picked'
        ? this.state.focusSeeds
        : (this.nodes || []).filter((n) => n.gitChanged && !(this.state.focusHideTests && isTestPath(n.id))).map((n) => n.id))
        .filter((id) => shortDirLabel(id).trim()).length) - 4),
      emptyGraph: (this.nodes?.length || 0) > 0 && (this.active?.length || 0) === 0,
      focusPinChips: this.state.focusPins.map((id) => ({
        id,
        label: shortDirLabel(id),
        badge: this.byId?.[id]?.gitChanged ? 'touched' : 'untouched',
      })),
      focusMatches: this.focusMatches().map((n) => ({
        id: n.id,
        label: shortDirLabel(n.id),
      })),
      toggleFocus: () => this.toggleFocus(),
      clearFocus: () => { if (this.state.focusOn) this.toggleFocus(); },
      useChangedSeeds: () => this.useChangedSeeds(),
      usePickedSeeds: () => this.usePickedSeeds(),
      addFocusSeed: (id) => this.addFocusSeed(id),
      removeFocusSeed: (id) => this.removeFocusSeed(id),
      addFocusPin: (id) => this.addFocusPin(id),
      removeFocusPin: (id) => this.removeFocusPin(id),
      setFocusHops: (hops) => this.setFocusHops(hops),
      setFocusDir: (dir) => this.setFocusDir(dir),
      toggleFocusTests: () => this.patchFocus({ focusHideTests: !this.state.focusHideTests }),
      openFocusPick: (which) => this.setState({
        focusPick: this.state.focusPick === which ? null : which,
        focusQuery: '',
      }),
      onFocusQuery: (e) => this.setState({ focusQuery: e.target.value }),
      pickFocusMatch: (id) => {
        if (this.state.focusPick === 'pin') this.addFocusPin(id);
        else this.addFocusSeed(id);
      },
      copyFocusJson: () => this.copyFocusJson(),
      hideTests: this.state.hideTests,
      hideGenerated: this.state.hideGenerated,
      onlyChangedImports: !!this.state.onlyChangedImports,
      zoomLabel: `${this.state.zoomPct || Math.round((this.view?.k || 1) * 100)}%`,
      statusLine: this.statusLine(),
      graphSummary: this.graphSummary(),
      hoverTip: this.hoverTip(),
      setFilesMode: (mode) => this.setFilesMode(mode),
      toggleOnlyChangedImports: () => this.toggleOnlyChangedImports(),
      toggleTestsUnified: () => this.toggleTestsUnified(),
      toggleApiHops: () => this.toggleApiHops(),
      resetView: () => this.resetView(),
      copyViewLink: () => this.copyViewLink(),
      zoomBy: (factor) => this.zoomBy(factor),
      tipRef: this.tipRef,
      sig: [
        this.state.focusOn, this.state.onlyGit, this.state.onlyChangedImports, this.state.focusHops,
        this.state.focusDir, this.state.folderDepth, this.state.highlightGit, this.state.hideTests,
        this.state.hideGenerated, this.state.showCalls, this.state.showHops, this.state.focusSeedMode,
        (this.state.focusSeeds || []).join(','), (this.state.focusPins || []).join(','),
        this.state.focusPick, this.state.focusQuery, this.state.focusCopied, this.state.zoomPct,
        this.state.gitFileCount, this.state.gitSummary, this.state.repoName, this.state.hoverId,
        this.state.branchInput, this.state.compareInput, this.state.query, this.state.stats,
        this.props.branchError, this.props.comparePr,
      ].join('|'),
      groups: gs ? gs.keys.map(k => ({
        id: k, label: gs.label(k), color: gs.colorOf(k), count: counts[k] || 0,
        bg: this.state.query === k ? 'var(--color-accent-800)' : 'transparent',
        onClick: () => setQuery(this.state.query === k ? '' : k),
      })).filter(g => g.count > 0) : [],
      sel: selVal,
      clearSel: () => this.select(null),
    };
  }
}
