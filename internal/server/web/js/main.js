import { T, loadTheme, applyTheme, cycleTheme, currentTheme, grad } from './theme.js';
import { areaGraph, redrawAll } from './spark.js';
import { humanBytes, humanCPU, pct } from './format.js';
import { TopologyGraph } from './graph.js';
import { Treemap } from './treemap.js';
import { renderNamespaces, renderTimeline } from './strip.js';
import { Detail } from './detail.js';
import { renderTree, renderPressure, renderNodes, renderNetwork, renderEvents } from './views.js';

const VIEWS = [
  { key: '1', id: 'topology', label: 'topology' },
  { key: '2', id: 'workloads', label: 'workloads' },
  { key: '3', id: 'map', label: 'map' },
  { key: '4', id: 'pressure', label: 'pressure' },
  { key: '5', id: 'network', label: 'network' },
  { key: '6', id: 'events', label: 'events' },
  { key: '7', id: 'nodes', label: 'nodes' },
];

const SORTS = ['name', 'cpu', 'mem', 'restarts', 'age', 'status', 'health'];

const state = {
  frame: null,
  meta: null,
  view: 'topology',
  filter: '',
  sort: 'cpu',
  warnOnly: false,
  folded: new Set(),
  // The selection is a stable ns/name key, never a row index — pods appear and
  // vanish between refreshes, and an index would silently point at a different
  // pod two seconds later.
  selected: null,
  connected: false,
  band: true,
  select(key) { state.selected = key; render(); },
  rerender() { render(); },
  setFilter(f) {
    state.filter = f;
    const box = document.getElementById('filter');
    if (box) box.value = f;
    render();
  },
};

let graph, treemap, detail;

const $ = id => document.getElementById(id);

// ---- boot -----------------------------------------------------------------

// A thrown exception mid-render leaves a half-drawn pane and no explanation,
// which reads as "the cluster is fine and empty" — the most dangerous thing a
// monitoring tool can imply. Say it broke, loudly.
function reportError(msg) {
  let b = document.getElementById('err');
  if (!b) {
    b = document.createElement('div');
    b.id = 'err';
    document.body.appendChild(b);
  }
  b.textContent = 'tankerweb hit a bug rendering this page — the data below may be stale or incomplete: ' + msg;
  b.hidden = false;
}
window.addEventListener('error', e => reportError(e.message));
window.addEventListener('unhandledrejection', e => reportError(String(e.reason)));

function boot() {
  loadTheme();
  state.view = viewFromHash();
  window.addEventListener('hashchange', () => { state.view = viewFromHash(); render(); });

  // The whole view is addressable:
  //   ?pod=ns/name&tab=logs   a link straight to one pod's logs — the link you
  //                           actually want to paste into an incident channel
  //   ?expand=services,admin  the topology graph with those namespaces opened
  //   ?filter=airflow         everything filtered
  //   ?theme=light
  const params = new URLSearchParams(location.search);
  const wantPod = params.get('pod');
  const wantTab = params.get('tab');
  if (wantPod) state.selected = wantPod;
  if (wantTab) state.pendingTab = wantTab;

  const wantTheme = params.get('theme');
  if (wantTheme) applyTheme(wantTheme);

  const wantFilter = params.get('filter');
  if (wantFilter) {
    state.filter = wantFilter;
    $('filter').value = wantFilter;
  }
  state.pendingExpand = (params.get('expand') || '').split(',').filter(Boolean);
  if (params.get('band') === '0') state.band = false;

  detail = new Detail($('detail'), state);

  treemap = new Treemap($('map'), { onSelect: key => state.select(key) });
  for (const b of document.querySelectorAll('.mbtn')) {
    b.onclick = () => {
      const group = b.dataset.size ? 'size' : 'colour';
      for (const o of document.querySelectorAll(`.mbtn[data-${group}]`)) o.classList.remove('on');
      b.classList.add('on');
      treemap.setOptions({ [group]: b.dataset[group] });
    };
  }

  graph = new TopologyGraph($('graph'), {
    onExpandChange: () => renderChips(),
    onSelect: n => {
      if (!n) { state.selected = null; render(); return; }
      // Clicking a workload in the graph drills into the unhealthiest pod behind
      // it — which is the one you opened the graph to find.
      if (n.kind === 'workload' && n.podKeys?.length) {
        const pods = state.frame.pods.filter(p => n.podKeys.includes(p.namespace + '/' + p.name));
        pods.sort((a, b) => a.health - b.health);
        state.selected = pods.length ? pods[0].namespace + '/' + pods[0].name : null;
      } else if (n.kind === 'service') {
        const svc = state.frame.services.find(s => s.namespace === n.namespace && s.name === n.name);
        const ep = svc?.endpoints?.[0];
        state.selected = ep?.podName ? n.namespace + '/' + ep.podName : null;
      }
      render();
    },
  });

  buildNav();
  bindKeys();

  fetch('/api/meta').then(r => r.json()).then(m => {
    state.meta = m;
    $('ctx').textContent = m.context;
    if (m.demo) $('demo').hidden = false;
    if (m.docker) $('docker').hidden = false;
  });

  $('theme-btn').textContent = currentTheme();

  connect();
  window.addEventListener('resize', () => { redrawAll(); render(); });
}

// ---- live stream ----------------------------------------------------------

function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = ev => {
    state.frame = JSON.parse(ev.data);
    if (!state.connected) { state.connected = true; setStatus(true); }
    render();
  };
  es.onerror = () => {
    // EventSource reconnects on its own; just say so rather than pretending the
    // numbers on screen are current.
    state.connected = false;
    setStatus(false);
  };
}

// Switching theme has to repaint every canvas, not just restyle the DOM — the
// graph, the meters, the sparklines and the treemap all draw their own colours
// from the palette.
function retheme() {
  const name = cycleTheme();
  $('theme-btn').textContent = name;
  redrawAll();
  treemap.render();
  render();
}

function setStatus(ok) {
  const d = $('live');
  d.classList.toggle('off', !ok);
  d.textContent = ok ? 'live' : 'reconnecting…';
}

// ---- header ---------------------------------------------------------------

function renderHeader(f) {
  const t = f.totals;

  const cpuPct = t.cpuAllocMilli ? t.cpuUsedMilli / t.cpuAllocMilli * 100 : 0;
  const memPct = t.memAllocBytes ? t.memUsedBytes / t.memAllocBytes * 100 : 0;

  drawHeaderGraph('g-cpu', f.cluster.cpuPct);
  drawHeaderGraph('g-mem', f.cluster.memPct);

  $('cpu-pct').textContent = pct(cpuPct);
  $('cpu-pct').style.color = grad(cpuPct / 100);
  $('cpu-abs').textContent = `${humanCPU(t.cpuUsedMilli)} / ${humanCPU(t.cpuAllocMilli)}`;

  $('mem-pct').textContent = pct(memPct);
  $('mem-pct').style.color = grad(memPct / 100);
  $('mem-abs').textContent = `${humanBytes(t.memUsedBytes)} / ${humanBytes(t.memAllocBytes)}`;

  if (!f.metricsOK) $('nometrics').hidden = false;

  // The stat strip. Each counter is a filter: click "5 unbounded" and the pod
  // list becomes those five. A number you cannot act on is just decoration.
  const stats = $('stats');
  stats.innerHTML = '';
  const stat = (label, value, color, onclick, title) => {
    const s = document.createElement('button');
    s.className = 'stat' + (onclick ? ' click' : '');
    if (title) s.title = title;
    const v = document.createElement('span');
    v.className = 'stat-v';
    v.textContent = value;
    if (color) v.style.color = color;
    const l = document.createElement('span');
    l.className = 'stat-l';
    l.textContent = label;
    s.append(v, l);
    if (onclick) s.onclick = onclick;
    stats.appendChild(s);
  };

  stat('nodes', `${t.nodesReady}/${t.nodes}`, t.nodesReady < t.nodes ? T.red : null,
    () => go('nodes'));
  // Ready is counted against the pods that are supposed to be running. Finished
  // Jobs are reported separately, because a cluster full of Completed CronJob
  // pods is not a cluster with hundreds of unready pods.
  stat('pods ready', `${t.podsReady}/${t.podsLive}`, t.podsReady < t.podsLive ? T.yellow : null,
    () => go('workloads'));
  if (t.podsCompleted) {
    stat('completed', t.podsCompleted, null, () => go('workloads'),
      'pods that ran to completion — finished work, not failures');
  }
  stat('restarts', t.restarts, t.restarts ? T.yellow : null);
  stat('warnings', t.warnings, t.warnings ? T.red : null, () => {
    state.warnOnly = true; go('events');
  }, 'Warning events from the control plane');

  // These four are the "transparency" counters — the things a cluster will never
  // volunteer, and that no green status column will ever show you.
  if (t.nearOOM) stat('near OOM', t.nearOOM, T.red, () => go('pressure'),
    'within 10% of the memory limit — the kernel kills these if they cross it');
  if (t.unbounded) stat('unbounded', t.unbounded, T.yellow, () => go('pressure'),
    'no memory limit — any one of these can consume its whole node');
  if (t.underRequested) stat('over request', t.underRequested, T.yellow, () => go('pressure'),
    'using far more than they reserved — first to be evicted under pressure');
  if (t.orphanServices) stat('black holes', t.orphanServices, T.red, () => go('network'),
    'services with nothing ready behind them — traffic sent here is dropped');
}

function drawHeaderGraph(id, series) {
  const cv = $(id);
  const r = cv.getBoundingClientRect();
  cv._draw = () => areaGraph(cv, series, { w: r.width, h: r.height });
  cv._draw();
}

// ---- nav / views ----------------------------------------------------------

function buildNav() {
  const nav = $('nav');
  for (const v of VIEWS) {
    const b = document.createElement('button');
    b.className = 'nav';
    b.dataset.view = v.id;
    b.innerHTML = `<span class="nav-key">${v.key}</span>${v.label}`;
    b.onclick = () => go(v.id);
    nav.appendChild(b);
  }
}

function go(id) {
  state.view = id;
  if (id !== 'events') state.warnOnly = false;
  // The view lives in the URL, so a link to "the pressure view of this cluster"
  // is a link someone can paste to a colleague.
  if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id);
  render();
}

function viewFromHash() {
  const h = location.hash.slice(1);
  return VIEWS.some(v => v.id === h) ? h : 'topology';
}

function render() {
  const f = state.frame;
  if (!f) return;

  renderHeader(f);

  for (const b of document.querySelectorAll('.nav')) {
    b.classList.toggle('on', b.dataset.view === state.view);
  }
  $('sort-btn').textContent = 'sort: ' + state.sort;
  $('sort-btn').hidden = !(state.view === 'workloads');

  // The context band.
  $('band').hidden = !state.band;
  if (state.band) {
    renderNamespaces($('nsbar'), f, state);
    renderTimeline($('timeline'), f);
  }

  // The graph and the map are persistent canvas objects, so they are shown and
  // hidden rather than rebuilt — recreating them every 2s would throw away pan,
  // zoom and which namespaces you had opened.
  const isGraph = state.view === 'topology';
  const isMap = state.view === 'map';
  $('graph-wrap').hidden = !isGraph;
  $('map-wrap').hidden = !isMap;
  $('list').hidden = isGraph || isMap;

  if (isGraph) {
    graph.setData(f.topology);
    graph.setFilter(state.filter);
    // ?expand= can only be honoured once a frame has told us the namespaces exist.
    if (state.pendingExpand?.length) {
      for (const ns of state.pendingExpand) graph.expanded.add(ns);
      state.pendingExpand = null;
      graph.layout();
      graph.fit();
    }
    graph.select(selectedGraphID());
    renderChips();
  } else if (isMap) {
    treemap.setData(f, state.filter, state.selected);
  } else {
    const root = $('list');
    switch (state.view) {
      case 'workloads': renderTree(root, f, state); break;
      case 'pressure': renderPressure(root, f, state); break;
      case 'network': renderNetwork(root, f, state); break;
      case 'events': renderEvents(root, f, state); break;
      case 'nodes': renderNodes(root, f); break;
    }
  }

  const pod = state.selected
    ? f.pods.find(p => p.namespace + '/' + p.name === state.selected) || null
    : null;
  if (!pod && state.selected) {
    // The selected pod is gone — say so rather than silently clearing, because a
    // pod vanishing IS the event you were watching for.
    state.selected = null;
  }
  detail.update(pod);

  // A ?tab= from the URL can only be honoured once the pod it refers to has
  // actually arrived in a frame.
  if (pod && state.pendingTab) {
    detail.setTab(state.pendingTab);
    state.pendingTab = null;
  }
}

// The namespace chips above the graph: which namespaces are open, and the way to
// close one again — a namespace that has been expanded no longer has a box of its
// own to click.
function renderChips() {
  const root = $('ns-chips');
  if (!root) return;
  root.innerHTML = '';

  const all = graph.namespaces();
  if (!all.length) return;

  const mk = (label, cls, fn, title) => {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.onclick = fn;
    if (title) b.title = title;
    return b;
  };

  root.appendChild(mk('collapse all', 'chip ctl-chip', () => graph.collapseAll(),
    'fold every namespace back into one box (c)'));
  root.appendChild(mk('expand all', 'chip ctl-chip', () => graph.expandAll(),
    'draw every object — crowded, but complete'));

  for (const ns of all) {
    const on = graph.isExpanded(ns);
    root.appendChild(mk(ns, 'chip' + (on ? ' on' : ''), () => graph.toggleNS(ns)));
  }
}

function selectedGraphID() {
  if (!state.selected || !state.frame) return null;
  const pod = state.frame.pods.find(p => p.namespace + '/' + p.name === state.selected);
  return pod ? 'wl/' + pod.namespace + '/' + pod.controller : null;
}

// ---- keys -----------------------------------------------------------------

function bindKeys() {
  const filterInput = $('filter');
  filterInput.oninput = () => { state.filter = filterInput.value; render(); };

  $('theme-btn').onclick = () => { retheme(); };
  $('band-btn').onclick = () => { state.band = !state.band; render(); };
  $('sort-btn').onclick = () => {
    state.sort = SORTS[(SORTS.indexOf(state.sort) + 1) % SORTS.length];
    render();
  };
  $('help-btn').onclick = () => { $('help').hidden = !$('help').hidden; };
  $('help-close').onclick = () => { $('help').hidden = true; };

  window.addEventListener('keydown', e => {
    // Never steal a key from a text field.
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
      if (e.key === 'Escape') { e.target.blur(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const v = VIEWS.find(x => x.key === e.key);
    if (v) { go(v.id); return; }

    switch (e.key) {
      case '/':
        e.preventDefault();
        filterInput.focus();
        break;
      case 'T':
        retheme();
        break;
      case 'b':
        state.band = !state.band;
        render();
        break;
      case 'c':
        if (state.view === 'topology') graph.collapseAll();
        break;
      case 'o':
        if (state.view === 'workloads') {
          state.sort = SORTS[(SORTS.indexOf(state.sort) + 1) % SORTS.length];
          render();
        }
        break;
      case 'N':
        // Fold or unfold every namespace: the whole cluster on one screen.
        if (state.view === 'workloads' && state.frame) {
          const all = [...new Set(state.frame.pods.map(p => p.namespace))];
          const anyOpen = all.some(ns => !state.folded.has('ns:' + ns));
          for (const ns of all) {
            anyOpen ? state.folded.add('ns:' + ns) : state.folded.delete('ns:' + ns);
          }
          render();
        }
        break;
      case 'e':
        detail.setTab(detail.tab === 'logs' ? 'env' : 'logs');
        break;
      case 'f':
        if (state.view === 'topology') graph.fit();
        break;
      case 'm':
        go('map');
        break;
      case '?':
        $('help').hidden = !$('help').hidden;
        break;
      case 'Escape':
        if (!$('help').hidden) { $('help').hidden = true; break; }
        if (state.filter) { state.filter = ''; filterInput.value = ''; render(); }
        break;
    }
  });
}

boot();
