import { T, grad, statusColor, severityColor } from './theme.js';
import { sparkline, meter } from './spark.js';
import { humanBytes, humanCPU, humanAge, pct, triple } from './format.js';

// The tabular views. Everything here obeys three rules carried over from the TUI,
// because together they are what makes a dense table readable rather than a wall
// of digits:
//
//   1. A zero is dimmed. Real numbers must pop out of a field of zeros.
//   2. Colour encodes severity on an absolute scale, never a relative one.
//   3. Every aggregate row carries its own totals, so folding loses no information.

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

/** A numeric cell, greyed when zero. */
function num(v, fmt, cls = '') {
  const c = el('span', 'cell ' + cls, fmt(v));
  if (!v) c.classList.add('zero');
  return c;
}

/** A restart cell: 0 dim, 1–4 yellow, 5+ red. A restart count is a story. */
function restarts(n) {
  const c = el('span', 'cell num', String(n));
  if (!n) c.classList.add('zero');
  else if (n < 5) c.style.color = T.yellow;
  else c.style.color = T.red;
  return c;
}

function sparkCell(series, globalMax) {
  const cv = document.createElement('canvas');
  cv.className = 'spark';
  cv.style.width = '68px';
  cv.style.height = '16px';
  cv._draw = () => sparkline(cv, series, { w: 68, h: 16, globalMax });
  requestAnimationFrame(cv._draw);
  return cv;
}

function meterCell(frac, w = 90, req = null) {
  const cv = document.createElement('canvas');
  cv.className = 'meter';
  cv.style.width = w + 'px';
  cv.style.height = '9px';
  cv._draw = () => meter(cv, frac, { w, h: 9, req });
  requestAnimationFrame(cv._draw);
  return cv;
}

// ---------------------------------------------------------------------------
// Workloads — the tree. namespace ▸ workload ▸ pod, with running totals on every
// header. Fold everything and a 250-pod cluster becomes a dozen lines that STILL
// show the full cpu/mem/ready breakdown. That is the whole trick: folding hides
// detail, never information.
// ---------------------------------------------------------------------------

export function renderTree(root, frame, state) {
  root.innerHTML = '';
  const pods = filterPods(frame.pods, state.filter);

  // The colour scale for every sparkline in this table is the busiest pod on
  // screen, so a row's colour is comparable with every other row's. CPU and
  // memory get their own scale — a pod can be the biggest memory consumer while
  // using no CPU at all, and one scale would hide that.
  const globalMax = Math.max(1, ...pods.map(p => Math.max(0, ...(p.sparkCpu || []))));
  const memMax = Math.max(1, ...pods.map(p => Math.max(0, ...(p.sparkMem || []))));

  const byNS = new Map();
  for (const p of pods) {
    if (!byNS.has(p.namespace)) byNS.set(p.namespace, new Map());
    const g = byNS.get(p.namespace);
    if (!g.has(p.controller)) g.set(p.controller, []);
    g.get(p.controller).push(p);
  }

  const head = el('div', 'row row-head');
  for (const [txt, cls] of [['NAMESPACE ▸ WORKLOAD ▸ POD', 'grow'], ['READY', 'w-ready'],
    ['STATUS', 'w-status'], ['RST', 'w-rst'],
    ['CPU', 'w-cpu'], ['CPU~', 'w-spark'],
    ['MEM', 'w-mem'], ['MEM~', 'w-spark'], ['MEM/LIMIT', 'w-lim'],
    ['NODE', 'w-node'], ['AGE', 'w-age']]) {
    head.appendChild(el('span', 'cell ' + cls, txt));
  }
  root.appendChild(head);

  const body = document.createDocumentFragment();

  // Sort namespaces by the active sort key, applied at every level — so sorting
  // by cpu floats the busiest namespace, then its busiest workload inside it.
  const nsList = [...byNS.entries()].map(([ns, groups]) => {
    const all = [...groups.values()].flat();
    return { ns, groups, agg: aggregate(all) };
  });
  sortAgg(nsList, state.sort);

  for (const { ns, groups, agg } of nsList) {
    const nsFolded = state.folded.has('ns:' + ns);
    const nsRow = el('div', 'row row-ns' + (nsFolded ? ' folded' : ''));
    nsRow.onclick = () => { toggle(state.folded, 'ns:' + ns); state.rerender(); };

    const gCount = groups.size;
    const label = el('span', 'cell grow');
    label.appendChild(el('span', 'caret', nsFolded ? '▸' : '▾'));
    label.appendChild(el('span', 'ns-name', ns));
    let note = `${gCount} workload${gCount === 1 ? '' : 's'}, ${agg.live} pod${agg.live === 1 ? '' : 's'}`;
    if (agg.done) note += ` (+${agg.done} completed)`;
    label.appendChild(el('span', 'agg-note', note));
    nsRow.appendChild(label);

    nsRow.appendChild(el('span', 'cell w-ready', `${agg.ready}/${agg.live}`));
    nsRow.appendChild(el('span', 'cell w-status', ''));
    nsRow.appendChild(restarts(agg.restarts));
    nsRow.appendChild(num(agg.cpu, humanCPU, 'w-cpu num'));
    nsRow.appendChild(el('span', 'cell w-spark', ''));
    nsRow.appendChild(num(agg.mem, humanBytes, 'w-mem num'));
    nsRow.appendChild(el('span', 'cell w-spark', ''));
    nsRow.appendChild(el('span', 'cell w-lim', ''));
    nsRow.appendChild(el('span', 'cell w-node', ''));
    nsRow.appendChild(el('span', 'cell w-age', ''));
    body.appendChild(nsRow);
    if (nsFolded) continue;

    const gList = [...groups.entries()].map(([ctrl, ps]) => ({ ctrl, ps, agg: aggregate(ps) }));
    sortAgg(gList, state.sort);

    for (const { ctrl, ps, agg: gagg } of gList) {
      const gkey = 'g:' + ns + '/' + ctrl;
      const gFolded = state.folded.has(gkey);
      const gRow = el('div', 'row row-group' + (gFolded ? ' folded' : ''));
      gRow.onclick = () => { toggle(state.folded, gkey); state.rerender(); };

      const glabel = el('span', 'cell grow indent-1');
      glabel.appendChild(el('span', 'caret', gFolded ? '▸' : '▾'));
      glabel.appendChild(el('span', 'wl-name', ctrl));
      let gnote = `${gagg.live} pod${gagg.live === 1 ? '' : 's'}`;
      if (gagg.done) gnote += ` (+${gagg.done} completed)`;
      glabel.appendChild(el('span', 'agg-note', gnote));
      gRow.appendChild(glabel);

      gRow.appendChild(el('span', 'cell w-ready', `${gagg.ready}/${gagg.live}`));
      gRow.appendChild(el('span', 'cell w-status', ''));
      gRow.appendChild(restarts(gagg.restarts));
      gRow.appendChild(num(gagg.cpu, humanCPU, 'w-cpu num'));
      gRow.appendChild(el('span', 'cell w-spark', ''));
      gRow.appendChild(num(gagg.mem, humanBytes, 'w-mem num'));
      gRow.appendChild(el('span', 'cell w-spark', ''));
      gRow.appendChild(el('span', 'cell w-lim', ''));
      gRow.appendChild(el('span', 'cell w-node', ''));
      gRow.appendChild(el('span', 'cell w-age', ''));
      body.appendChild(gRow);
      if (gFolded) continue;

      const sorted = [...ps];
      sortPods(sorted, state.sort);
      for (const p of sorted) {
        body.appendChild(podRow(p, globalMax, memMax, state));
      }
    }
  }
  root.appendChild(body);

  if (!pods.length) {
    root.appendChild(el('div', 'empty', state.filter
      ? `no pod matches "${state.filter}"`
      : 'no pods'));
  }
}

function podRow(p, globalMax, memMax, state) {
  const key = p.namespace + '/' + p.name;
  const row = el('div', 'row row-pod' + (state.selected === key ? ' sel' : ''));
  row.onclick = () => state.select(key);

  const label = el('span', 'cell grow indent-2');
  const dot = el('span', 'dot');
  dot.style.background = severityColor(p.severity);
  // A finished pod recedes rather than reading as healthy-green: completed work
  // is not the same as working.
  if (p.status === 'Completed' || p.status === 'Succeeded') {
    dot.style.background = T.dim;
    row.classList.add('done');
  }
  label.appendChild(dot);
  label.appendChild(el('span', 'pod-name', p.name));
  row.appendChild(label);

  row.appendChild(el('span', 'cell w-ready', `${p.ready}/${p.total}`));

  const st = el('span', 'cell w-status', p.status);
  st.style.color = statusColor(p.status);
  row.appendChild(st);

  row.appendChild(restarts(p.restarts));

  row.appendChild(num(p.cpuMilli, humanCPU, 'w-cpu num'));
  const spc = el('span', 'cell w-spark');
  spc.appendChild(sparkCell(p.sparkCpu, globalMax));
  row.appendChild(spc);

  row.appendChild(num(p.memBytes, humanBytes, 'w-mem num'));
  const spm = el('span', 'cell w-spark');
  spm.appendChild(sparkCell(p.sparkMem, memMax));
  row.appendChild(spm);

  // Memory against its own limit — the OOM-kill ramp, per row. An unbounded pod
  // has no limit to be judged against, so it shows "∞" rather than an empty bar
  // that would read as "plenty of headroom".
  const lim = el('span', 'cell w-lim');
  if (p.memLimBytes > 0) {
    lim.appendChild(meterCell(p.memLimitPct / 100, 52,
      p.memReqBytes > 0 ? p.memReqBytes / p.memLimBytes : null));
    const pv = el('span', 'lim-pct', Math.round(p.memLimitPct) + '%');
    pv.style.color = grad(p.memLimitPct / 100);
    lim.appendChild(pv);
  } else {
    lim.appendChild(el('span', 'lim-inf', '∞'));
  }
  row.appendChild(lim);

  row.appendChild(el('span', 'cell w-node dim', p.node || '—'));
  row.appendChild(el('span', 'cell w-age dim', humanAge(p.ageSec)));
  return row;
}

// Ready is counted against the pods that are meant to be running. A namespace
// with 200 finished Airflow tasks is not a namespace with 200 unready pods, and
// a rollup that says "36/205" is a false alarm dressed up as a fact.
function aggregate(pods) {
  const a = { pods: 0, live: 0, done: 0, ready: 0, cpu: 0, mem: 0, restarts: 0 };
  for (const p of pods) {
    a.pods++;
    a.cpu += p.cpuMilli;
    a.mem += p.memBytes;
    a.restarts += p.restarts;
    if (p.status === 'Completed' || p.status === 'Succeeded') {
      a.done++;
    } else {
      a.live++;
      if (p.ready === p.total && p.total > 0) a.ready++;
    }
  }
  return a;
}

function sortAgg(list, key) {
  const cmp = {
    cpu: (a, b) => b.agg.cpu - a.agg.cpu,
    mem: (a, b) => b.agg.mem - a.agg.mem,
    restarts: (a, b) => b.agg.restarts - a.agg.restarts,
  }[key];
  list.sort(cmp || ((a, b) => (a.ns || a.ctrl).localeCompare(b.ns || b.ctrl)));
}

function sortPods(pods, key) {
  const cmp = {
    cpu: (a, b) => b.cpuMilli - a.cpuMilli,
    mem: (a, b) => b.memBytes - a.memBytes,
    restarts: (a, b) => b.restarts - a.restarts,
    age: (a, b) => b.ageSec - a.ageSec,
    status: (a, b) => a.status.localeCompare(b.status) || a.name.localeCompare(b.name),
    health: (a, b) => a.health - b.health,
  }[key];
  pods.sort(cmp || ((a, b) => a.name.localeCompare(b.name)));
}

function toggle(set, k) { set.has(k) ? set.delete(k) : set.add(k); }

export function filterPods(pods, f) {
  if (!f) return pods;
  const q = f.toLowerCase();
  return pods.filter(p =>
    p.name.toLowerCase().includes(q) ||
    p.namespace.toLowerCase().includes(q) ||
    p.controller.toLowerCase().includes(q) ||
    p.status.toLowerCase().includes(q) ||
    p.node.toLowerCase().includes(q));
}

// ---------------------------------------------------------------------------
// Pressure — ranked by how close each pod is to being killed. This is the view
// that answers "what breaks next", which no amount of green in a status column
// will ever tell you.
// ---------------------------------------------------------------------------

export function renderPressure(root, frame, state) {
  root.innerHTML = '';
  root.appendChild(el('div', 'explain',
    'Ranked by memory headroom. A pod at 100% of its limit is OOM-killed by the kernel; ' +
    'a pod with no limit can take the node down with it; a pod using far more than it ' +
    'requested only fits by luck, and is the first evicted when the node fills up.'));

  const pods = filterPods(frame.pods, state.filter)
    .filter(p => p.status !== 'Completed' && p.status !== 'Succeeded')
    .sort((a, b) => risk(b) - risk(a));

  const head = el('div', 'row row-head');
  for (const [txt, cls] of [['NAMESPACE / POD', 'grow'], ['MEM used / req / limit', 'w-triple'],
    ['', 'w-bar'], ['CPU used / req / limit', 'w-triple'], ['FLAGS', 'w-flags']]) {
    head.appendChild(el('span', 'cell ' + cls, txt));
  }
  root.appendChild(head);

  const body = document.createDocumentFragment();
  for (const p of pods) {
    const key = p.namespace + '/' + p.name;
    const row = el('div', 'row' + (state.selected === key ? ' sel' : ''));
    row.onclick = () => state.select(key);

    const label = el('span', 'cell grow');
    label.appendChild(el('span', 'dim', p.namespace + '/'));
    label.appendChild(el('span', '', p.name));
    row.appendChild(label);

    // The memory triple is itself a heatmap cell: its colour is used/limit, so
    // the column reads as a gradient and the hot rows find your eye.
    const mt = el('span', 'cell w-triple num', triple(p.memBytes, p.memReqBytes, p.memLimBytes, humanBytes));
    mt.style.color = p.memLimBytes > 0 ? grad(p.memLimitPct / 100) : T.dim;
    row.appendChild(mt);

    const bar = el('span', 'cell w-bar');
    // The tick marks where its request sits: the gap to the fill is the overcommit.
    const reqFrac = p.memLimBytes > 0 && p.memReqBytes > 0 ? p.memReqBytes / p.memLimBytes : null;
    bar.appendChild(meterCell(p.memLimBytes > 0 ? p.memLimitPct / 100 : 0, 90, reqFrac));
    row.appendChild(bar);

    row.appendChild(el('span', 'cell w-triple num dim',
      triple(p.cpuMilli, p.cpuReqMilli, p.cpuLimMilli, humanCPU)));

    const flags = el('span', 'cell w-flags');
    if (p.nearOOM) flags.appendChild(flag('near-OOM', T.red));
    if (p.unbounded) flags.appendChild(flag('no-mem-limit', T.yellow));
    if (p.noRequests) flags.appendChild(flag('no-requests', T.yellow));
    if (p.underRequested) flags.appendChild(flag('mem≫req', T.yellow));
    if (!flags.children.length) flags.appendChild(el('span', 'dim', '—'));
    row.appendChild(flags);

    body.appendChild(row);
  }
  root.appendChild(body);
  if (!pods.length) root.appendChild(el('div', 'empty', 'nothing under pressure'));
}

function risk(p) {
  // Rank by how close to death: a limit you are about to hit outranks having no
  // limit at all, which outranks merely being over your request.
  if (p.memLimBytes > 0) return p.memLimitPct;
  if (p.underRequested) return 60;
  if (p.unbounded) return 50;
  return 0;
}

function flag(text, color) {
  const f = el('span', 'flag', text);
  f.style.color = color;
  f.style.borderColor = color;
  return f;
}

// ---------------------------------------------------------------------------
// Nodes — capacity, and the gap between what was promised and what is used.
// ---------------------------------------------------------------------------

export function renderNodes(root, frame) {
  root.innerHTML = '';
  root.appendChild(el('div', 'explain',
    'used / requested / allocatable. The tick on each bar is what the scheduler has ' +
    'already promised: when it sits past the fill, the node is overcommitted and only ' +
    'fits its pods because they are not all using what they reserved.'));

  for (const n of frame.nodes) {
    const card = el('div', 'node-card');

    const h = el('div', 'node-head');
    const dot = el('span', 'dot');
    dot.style.background = n.ready ? T.green : T.red;
    h.appendChild(dot);
    h.appendChild(el('span', 'node-name', n.name));
    h.appendChild(el('span', 'node-state', n.ready ? 'Ready' : 'NotReady'));
    if (n.conditions.length) {
      const c = el('span', 'flag', n.conditions.join(' · '));
      c.style.color = T.red; c.style.borderColor = T.red;
      h.appendChild(c);
    } else {
      h.appendChild(el('span', 'dim', 'no pressure'));
    }
    if (n.overcommitted) {
      const c = el('span', 'flag', 'overcommitted');
      c.style.color = T.yellow; c.style.borderColor = T.yellow;
      h.appendChild(c);
    }
    card.appendChild(h);

    card.appendChild(nodeMeter('CPU', n.cpuPct, n.cpuReqPct,
      `${humanCPU(n.cpuUsedMilli)} / ${humanCPU(n.cpuReqMilli)} / ${humanCPU(n.cpuAllocMilli)}`,
      n.sparkCpu));
    card.appendChild(nodeMeter('MEM', n.memPct, n.memReqPct,
      `${humanBytes(n.memUsedBytes)} / ${humanBytes(n.memReqBytes)} / ${humanBytes(n.memAllocBytes)}`,
      n.sparkMem));
    card.appendChild(nodeMeter('PODS', n.podPct, null,
      `${n.podCount} / ${n.podsCapacity}`, null));

    if (n.swapTotalBytes > 0) {
      card.appendChild(nodeMeter('SWAP', n.swapUsedBytes / n.swapTotalBytes * 100, null,
        `${humanBytes(n.swapUsedBytes)} / ${humanBytes(n.swapTotalBytes)}`, null));
    }
    if (n.load1 > 0) {
      card.appendChild(el('div', 'node-load',
        `load ${n.load1.toFixed(2)} ${n.load5.toFixed(2)} ${n.load15.toFixed(2)}  (1/5/15 min)`));
    }
    root.appendChild(card);
  }
  if (!frame.nodes.length) root.appendChild(el('div', 'empty', 'no nodes'));
}

function nodeMeter(label, usedPct, reqPct, detail, spark) {
  const r = el('div', 'nm');
  r.appendChild(el('span', 'nm-label', label));

  const cv = document.createElement('canvas');
  cv.className = 'nm-bar';
  cv.style.width = '100%';
  cv.style.height = '11px';
  const draw = () => {
    const w = cv.getBoundingClientRect().width || 240;
    meter(cv, usedPct / 100, { w, h: 11, req: reqPct != null ? reqPct / 100 : null });
  };
  cv._draw = draw;
  requestAnimationFrame(draw);
  const bw = el('span', 'nm-barwrap');
  bw.appendChild(cv);
  r.appendChild(bw);

  const p = el('span', 'nm-pct', pct(usedPct));
  p.style.color = grad(usedPct / 100);
  r.appendChild(p);
  r.appendChild(el('span', 'nm-detail', detail));

  if (spark && spark.length) {
    const sp = document.createElement('canvas');
    sp.className = 'spark';
    sp.style.width = '80px';
    sp.style.height = '14px';
    sp._draw = () => sparkline(sp, spark, { w: 80, h: 14, globalMax: 100 });
    requestAnimationFrame(sp._draw);
    r.appendChild(sp);
  } else {
    r.appendChild(el('span', 'spark-pad'));
  }
  // Overcommit spelled out, not just implied by a tick past the fill.
  if (reqPct != null && reqPct > 100) {
    r.appendChild(el('span', 'nm-warn', `req ${pct(reqPct)}`));
  }
  return r;
}

// ---------------------------------------------------------------------------
// Network — services, ingresses, policies. The empty states here teach rather
// than just saying "none", because in networking an absence IS the finding.
// ---------------------------------------------------------------------------

export function renderNetwork(root, frame, state) {
  root.innerHTML = '';
  const q = (state.filter || '').toLowerCase();
  const m = s => !q || JSON.stringify(s).toLowerCase().includes(q);

  root.appendChild(el('h3', 'sec', 'SERVICES'));
  root.appendChild(el('div', 'explain',
    'A stable virtual IP in front of a changing set of pods. The endpoints are the pods ' +
    'actually behind it right now — which is not always what the selector intended.'));

  const svcs = frame.services.filter(m);
  for (const s of svcs) {
    const card = el('div', 'net-card' + (s.orphan ? ' bad' : ''));
    const h = el('div', 'net-head');
    h.appendChild(el('span', 'dim', s.namespace + '/'));
    h.appendChild(el('span', 'net-name', s.name));
    const ty = el('span', 'flag', s.type);
    ty.style.color = T.magenta; ty.style.borderColor = T.magenta;
    h.appendChild(ty);
    h.appendChild(el('span', 'dim', s.clusterIP));
    h.appendChild(el('span', 'ports', s.ports.join(', ')));
    card.appendChild(h);
    card.appendChild(el('div', 'net-sel', 'selector: ' + s.selector));

    if (!s.endpoints.length) {
      const w = el('div', 'net-warn',
        'nothing is backing this service — traffic sent here is black-holed. ' +
        'Either no pod matches the selector, or none has passed its readiness probe.');
      card.appendChild(w);
    } else {
      for (const ep of s.endpoints) {
        const e = el('div', 'net-ep');
        const d = el('span', 'dot');
        d.style.background = ep.ready ? T.green : T.red;
        e.appendChild(d);
        e.appendChild(el('span', 'mono', ep.ip));
        const pn = el('span', 'ep-pod', ep.podName || '—');
        if (ep.podName) {
          pn.classList.add('link');
          pn.onclick = () => state.select(s.namespace + '/' + ep.podName);
        }
        e.appendChild(pn);
        e.appendChild(el('span', ep.ready ? 'ok' : 'bad', ep.ready ? 'ready' : 'not ready'));
        card.appendChild(e);
      }
    }
    root.appendChild(card);
  }
  if (!svcs.length) root.appendChild(el('div', 'empty', 'no services'));

  root.appendChild(el('h3', 'sec', 'INGRESS'));
  root.appendChild(el('div', 'explain', 'External HTTP routes into the cluster.'));
  const ings = frame.ingresses.filter(m);
  for (const i of ings) {
    const card = el('div', 'net-card');
    const h = el('div', 'net-head');
    h.appendChild(el('span', 'dim', i.namespace + '/'));
    h.appendChild(el('span', 'net-name', i.name));
    if (i.class) h.appendChild(el('span', 'dim', 'class:' + i.class));
    h.appendChild(el('span', i.address ? 'mono' : 'bad', i.address || 'no address assigned'));
    card.appendChild(h);
    for (const r of i.rules) card.appendChild(el('div', 'net-rule', r));
    root.appendChild(card);
  }
  if (!ings.length) {
    root.appendChild(el('div', 'empty',
      'no ingresses — nothing in this cluster is reachable over HTTP from outside, ' +
      'except through a NodePort or LoadBalancer service.'));
  }

  root.appendChild(el('h3', 'sec', 'NETWORK POLICIES'));
  const nps = frame.netpols.filter(m);
  for (const n of nps) {
    const card = el('div', 'net-card');
    const h = el('div', 'net-head');
    h.appendChild(el('span', 'dim', n.namespace + '/'));
    h.appendChild(el('span', 'net-name', n.name));
    h.appendChild(el('span', 'dim', `selector: ${n.podSelector}`));
    h.appendChild(el('span', 'dim', `${n.ingress} ingress · ${n.egress} egress`));
    card.appendChild(h);
    root.appendChild(card);
  }
  if (!nps.length) {
    root.appendChild(el('div', 'empty',
      'none — which means all pod-to-pod traffic is allowed, in every direction. ' +
      'Kubernetes has no default-deny; if nothing here says otherwise, every pod can ' +
      'reach every other pod.'));
  }
}

// ---------------------------------------------------------------------------
// Events — newest first, warnings loud.
// ---------------------------------------------------------------------------

export function renderEvents(root, frame, state) {
  root.innerHTML = '';
  const q = (state.filter || '').toLowerCase();
  let evs = frame.events;
  if (q) {
    evs = evs.filter(e => (e.object + e.reason + e.message + e.namespace).toLowerCase().includes(q));
  }
  if (state.warnOnly) evs = evs.filter(e => e.type === 'Warning');

  const head = el('div', 'row row-head');
  for (const [t, c] of [['TYPE', 'w-etype'], ['REASON', 'w-ereason'], ['OBJECT', 'w-eobj'],
    ['AGE', 'w-age'], ['MESSAGE', 'grow']]) head.appendChild(el('span', 'cell ' + c, t));
  root.appendChild(head);

  const body = document.createDocumentFragment();
  for (const e of evs) {
    const row = el('div', 'row');
    const ty = el('span', 'cell w-etype', e.type);
    ty.style.color = e.type === 'Warning' ? T.red : T.green;
    row.appendChild(ty);

    const rs = el('span', 'cell w-ereason', e.reason + (e.count > 1 ? ` ×${e.count}` : ''));
    row.appendChild(rs);

    const ob = el('span', 'cell w-eobj', e.namespace ? `${e.namespace}/${e.object}` : e.object);
    row.appendChild(ob);
    row.appendChild(el('span', 'cell w-age dim', humanAge(e.ageSec)));
    row.appendChild(el('span', 'cell grow msg', e.message));
    body.appendChild(row);
  }
  root.appendChild(body);
  if (!evs.length) {
    root.appendChild(el('div', 'empty', state.warnOnly
      ? 'no warnings — the control plane is not complaining about anything'
      : 'no events'));
  }
}
