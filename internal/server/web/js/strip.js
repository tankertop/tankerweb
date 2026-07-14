import { T, grad } from './theme.js';
import { meter } from './spark.js';
import { humanBytes, humanCPU, humanAge } from './format.js';

// The context band: two always-visible strips that answer "where is the cluster's
// weight" and "when did things go wrong" without leaving whatever view you are in.

/**
 * The namespace strip. tankertop's namespace panel, kept on screen: every
 * namespace with its pods, CPU and memory as gradient bars, sorted by CPU so the
 * heaviest tenant is always first. Clicking one filters the whole app to it.
 */
export function renderNamespaces(root, frame, state) {
  root.innerHTML = '';

  const agg = new Map();
  for (const p of frame.pods) {
    let a = agg.get(p.namespace);
    if (!a) { a = { ns: p.namespace, pods: 0, live: 0, ready: 0, cpu: 0, mem: 0, bad: 0 }; agg.set(p.namespace, a); }
    a.pods++;
    a.cpu += p.cpuMilli;
    a.mem += p.memBytes;
    const done = p.status === 'Completed' || p.status === 'Succeeded';
    if (!done) {
      a.live++;
      if (p.ready === p.total && p.total > 0) a.ready++;
      if (p.severity === 'crit') a.bad++;
    }
  }
  const list = [...agg.values()].sort((a, b) => b.cpu - a.cpu);
  const maxCPU = Math.max(1, ...list.map(a => a.cpu));
  const maxMem = Math.max(1, ...list.map(a => a.mem));

  for (const a of list) {
    const on = state.filter === a.ns;
    const card = document.createElement('button');
    card.className = 'nsc' + (on ? ' on' : '');
    // Clicking a namespace filters everything — the graph, the tree, the map —
    // to it. Clicking it again clears, so it is a toggle, not a trap.
    card.onclick = () => state.setFilter(on ? '' : a.ns);

    const head = document.createElement('div');
    head.className = 'nsc-head';
    const nm = document.createElement('span');
    nm.className = 'nsc-name';
    nm.textContent = a.ns;
    head.appendChild(nm);

    const cnt = document.createElement('span');
    cnt.className = 'nsc-pods';
    cnt.textContent = `${a.ready}/${a.live}`;
    if (a.bad) cnt.style.color = T.red;
    else if (a.ready < a.live) cnt.style.color = T.yellow;
    head.appendChild(cnt);
    card.appendChild(head);

    card.appendChild(bar('cpu', a.cpu / maxCPU, humanCPU(a.cpu)));
    card.appendChild(bar('mem', a.mem / maxMem, humanBytes(a.mem)));
    root.appendChild(card);
  }

  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'dim';
    e.textContent = 'no namespaces';
    root.appendChild(e);
  }
}

function bar(label, frac, value) {
  const row = document.createElement('div');
  row.className = 'nsc-bar';

  const l = document.createElement('span');
  l.className = 'nsc-l';
  l.textContent = label;
  row.appendChild(l);

  const cv = document.createElement('canvas');
  cv.style.width = '58px';
  cv.style.height = '7px';
  cv._draw = () => meter(cv, frac, { w: 58, h: 7 });
  requestAnimationFrame(cv._draw);
  row.appendChild(cv);

  const v = document.createElement('span');
  v.className = 'nsc-v';
  v.textContent = value;
  row.appendChild(v);
  return row;
}

/**
 * The event timeline. Every view in this app answers "what is wrong *now*" —
 * this one answers "*when* did it go wrong", which is the question you actually
 * ask during an incident. A cluster's events carry their age, so they can be
 * placed on a time axis without storing any history: each mark is an event, its
 * height is how many times it repeated, and red is a Warning.
 *
 * Line it up against the CPU graph above it and a spike acquires a cause.
 */
export function renderTimeline(cv, frame) {
  const r = cv.getBoundingClientRect();
  const w = r.width, h = r.height;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);

  const SPAN = 3600; // one hour
  const base = h - 11;

  // Axis.
  c.strokeStyle = T.frame;
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(0, base + 0.5);
  c.lineTo(w, base + 0.5);
  c.stroke();

  c.font = '9px ui-monospace, monospace';
  c.fillStyle = T.dim;
  for (const min of [60, 45, 30, 15, 0]) {
    const x = w - (min / 60) * w;
    c.beginPath();
    c.moveTo(x + (min === 0 ? -0.5 : 0.5), base);
    c.lineTo(x + (min === 0 ? -0.5 : 0.5), base + 3);
    c.stroke();
    const label = min === 0 ? 'now' : `-${min}m`;
    const tw = c.measureText(label).width;
    const tx = min === 0 ? w - tw : (min === 60 ? 0 : x - tw / 2);
    c.fillText(label, tx, h - 1);
  }

  const events = (frame.events || []).filter(e => e.ageSec <= SPAN);
  if (!events.length) {
    c.fillStyle = T.dim;
    c.fillText('no events in the last hour', 6, base - 6);
    return;
  }

  const maxCount = Math.max(1, ...events.map(e => e.count || 1));
  for (const e of events) {
    const x = w - (e.ageSec / SPAN) * w;
    // Repeated events are taller: 40 pull failures matter more than one.
    const mag = Math.log1p(e.count || 1) / Math.log1p(maxCount);
    const barH = 4 + mag * (base - 8);
    const warn = e.type === 'Warning';
    c.strokeStyle = warn ? T.red : T.dim;
    c.globalAlpha = warn ? 0.95 : 0.5;
    c.lineWidth = warn ? 2 : 1;
    c.beginPath();
    c.moveTo(Math.round(x) + 0.5, base);
    c.lineTo(Math.round(x) + 0.5, base - barH);
    c.stroke();
    c.globalAlpha = 1;
  }

  const warns = events.filter(e => e.type === 'Warning').length;
  const label = `${events.length} event${events.length === 1 ? '' : 's'}` +
    (warns ? ` · ${warns} warning${warns === 1 ? '' : 's'}` : '');
  c.fillStyle = warns ? T.red : T.dim;
  c.font = '9px ui-monospace, monospace';
  c.fillText(label, 6, 9);

  // The newest event, named. "Something happened 4 minutes ago" is only useful
  // if it also says what.
  const newest = events[0];
  if (newest && w > 380) {
    const txt = `${humanAge(newest.ageSec)} ago · ${newest.reason} · ${newest.object}`;
    c.fillStyle = T.dim;
    const tw = c.measureText(txt).width;
    c.fillText(txt, Math.max(120, w - tw - 6), 9);
  }
}
