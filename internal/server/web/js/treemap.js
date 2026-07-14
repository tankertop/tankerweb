import { T, grad, severityColor } from './theme.js';
import { humanBytes, humanCPU } from './format.js';

// The map: every pod in the cluster as one cell, in one screen.
//
// A table can show 40 rows. A graph can show 40 boxes. A treemap shows all 257
// pods at once and stays legible, because it spends its pixels in proportion to
// what they represent: cell AREA is the resource, so the pod eating the node is
// physically the biggest thing on your screen and needs no ranking, no sorting
// and no scrolling to find. That is the highest information-per-pixel view of a
// cluster there is.
//
// Two independent channels:
//   AREA   = memory (or CPU) — how much of the cluster this pod is consuming.
//   COLOUR = health (or utilisation) — whether it is in trouble.
// So "big and red" is the thing to look at, and it is the thing your eye goes to
// without being told. A pod using nothing and healthy is a small dark cell that
// correctly costs you no attention.

export class Treemap {
  constructor(canvas, { onSelect } = {}) {
    this.cv = canvas;
    this.onSelect = onSelect || (() => {});
    this.cells = [];
    this.groups = [];
    this.frame = null;
    this.hover = null;
    this.selected = null;
    this.size = 'mem';    // mem | cpu
    this.colour = 'health'; // health | cpu | mem
    this._bind();
  }

  setOptions({ size, colour }) {
    if (size) this.size = size;
    if (colour) this.colour = colour;
    this.render();
  }

  setData(frame, filter, selected) {
    this.frame = frame;
    this.filter = (filter || '').toLowerCase();
    this.selected = selected;
    this.render();
  }

  value(p) {
    return this.size === 'cpu' ? p.cpuMilli : p.memBytes;
  }

  cellColour(p) {
    switch (this.colour) {
      case 'cpu':
        // Against the busiest pod, so the ramp spans what is actually there.
        return grad(this._maxCPU ? p.cpuMilli / this._maxCPU : 0);
      case 'mem':
        // Against its own limit — this is the OOM-kill ramp. An unbounded pod
        // has no limit to be judged against, so it is drawn neutral rather than
        // reassuringly green: we genuinely do not know how close it is to trouble.
        return p.memLimBytes > 0 ? grad(p.memLimitPct / 100) : T.dim;
      default:
        return severityColor(p.severity);
    }
  }

  render() {
    const cv = this.cv;
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height || !this.frame) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(r.width * dpr);
    cv.height = Math.round(r.height * dpr);
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, r.width, r.height);

    // Completed pods hold no memory and burn no CPU, so on a map whose whole
    // language is "area = what you consume" they are 200 one-pixel slivers of
    // noise fringing every namespace. They are fully present in the workloads
    // view; here they would only crowd out the pods that are actually running.
    let pods = this.frame.pods.filter(p => p.status !== 'Completed' && p.status !== 'Succeeded');
    if (this.filter) {
      const q = this.filter;
      pods = pods.filter(p => (p.name + p.namespace + p.controller + p.status).toLowerCase().includes(q));
    }
    // A running pod using no memory still exists and can still be broken, so it
    // gets a floor rather than vanishing from the map entirely.
    const val = p => Math.max(1, this.value(p));
    this._maxCPU = Math.max(1, ...pods.map(p => p.cpuMilli));

    // Group by namespace, biggest namespace first.
    const byNS = new Map();
    for (const p of pods) {
      if (!byNS.has(p.namespace)) byNS.set(p.namespace, []);
      byNS.get(p.namespace).push(p);
    }
    const groups = [...byNS.entries()]
      .map(([ns, ps]) => ({
        ns, pods: ps,
        value: ps.reduce((a, p) => a + val(p), 0),
        mem: ps.reduce((a, p) => a + p.memBytes, 0),
      }))
      .sort((a, b) => b.value - a.value);

    if (!groups.length) {
      c.fillStyle = T.dim;
      c.font = '13px ui-monospace, monospace';
      c.textAlign = 'center';
      c.fillText(this.filter ? `no pod matches "${this.filter}"` : 'no pods', r.width / 2, r.height / 2);
      c.textAlign = 'left';
      this.cells = [];
      return;
    }

    // Lay the namespaces out as a treemap, then each namespace's pods as a
    // treemap inside its own rectangle.
    const HEAD = 15;
    const nsRects = squarify(groups.map(g => g.value), { x: 0, y: 0, w: r.width, h: r.height });

    this.cells = [];
    this.groups = [];

    groups.forEach((g, i) => {
      const rect = nsRects[i];
      if (!rect || rect.w < 2 || rect.h < 2) return;
      this.groups.push({ ...rect, ns: g.ns, pods: g.pods.length });

      // Namespace frame + header.
      c.fillStyle = T.panel;
      c.fillRect(rect.x, rect.y, rect.w, rect.h);
      c.strokeStyle = T.frame;
      c.lineWidth = 1;
      c.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);

      if (rect.h > HEAD + 8 && rect.w > 40) {
        c.fillStyle = T.title;
        c.font = 'bold 11px ui-monospace, monospace';
        c.fillText(clip(c, g.ns, rect.w - 60), rect.x + 5, rect.y + 11);
        c.fillStyle = T.dim;
        c.font = '10px ui-monospace, monospace';
        const meta = `${g.pods.length} pods · ${humanBytes(g.mem)}`;
        const mw = c.measureText(meta).width;
        if (mw < rect.w - 60) c.fillText(meta, rect.x + rect.w - mw - 5, rect.y + 11);
      }

      const inner = {
        x: rect.x + 1,
        y: rect.y + (rect.h > HEAD + 8 ? HEAD : 1),
        w: rect.w - 2,
        h: rect.h - (rect.h > HEAD + 8 ? HEAD + 1 : 2),
      };
      if (inner.w < 2 || inner.h < 2) return;

      const ps = [...g.pods].sort((a, b) => val(b) - val(a));
      const cells = squarify(ps.map(val), inner);

      ps.forEach((p, j) => {
        const cell = cells[j];
        if (!cell || cell.w < 1 || cell.h < 1) return;
        this.cells.push({ ...cell, pod: p });
        this.drawCell(c, cell, p);
      });
    });

    // Draw the hovered/selected cell's outline last so it is never overpainted.
    const key = this.hover || this.selected;
    const hit = this.cells.find(x => x.pod.namespace + '/' + x.pod.name === key);
    if (hit) {
      c.strokeStyle = T.title;
      c.lineWidth = 2;
      c.strokeRect(hit.x + 1, hit.y + 1, hit.w - 2, hit.h - 2);
    }
  }

  drawCell(c, cell, p) {
    const col = this.cellColour(p);

    // A treemap at full saturation is a wall of floodlights: 250 cells of solid
    // green and orange, and the labels — the thing you actually came to read —
    // have to fight the fill for contrast. So the fill is a dark TINT of the
    // colour and the border carries it at full strength. The hue still reads at a
    // glance, but the surface stays dark and the text stays crisp.
    //
    // Intensity rises with severity, so the eye is drawn by how bad a thing is
    // rather than by how much area it happens to occupy.
    const alpha = p.severity === 'crit' ? 0.55 : p.severity === 'warn' ? 0.3 : 0.2;
    c.fillStyle = withAlpha(col, alpha);
    c.fillRect(cell.x, cell.y, cell.w - 1, cell.h - 1);

    if (cell.w > 3 && cell.h > 3) {
      c.strokeStyle = withAlpha(col, 0.85);
      c.lineWidth = 1;
      c.strokeRect(cell.x + 0.5, cell.y + 0.5, cell.w - 2, cell.h - 2);
    }

    // Label only where it fits. A truncated name is worse than no name — it makes
    // the cell look identified when it is not.
    if (cell.w > 54 && cell.h > 15) {
      c.fillStyle = T.text;
      c.font = '10px ui-monospace, monospace';
      c.fillText(clip(c, shortName(p), cell.w - 8), cell.x + 4, cell.y + 11);

      if (cell.h > 28) {
        c.font = '9px ui-monospace, monospace';
        c.fillStyle = T.dim;
        const v = this.size === 'cpu' ? humanCPU(p.cpuMilli) : humanBytes(p.memBytes);
        c.fillText(clip(c, v, cell.w - 8), cell.x + 4, cell.y + 22);
        if (p.restarts) {
          c.fillStyle = T.red;
          const rt = `${p.restarts}↺`;
          const vw = c.measureText(v + '  ').width;
          if (vw + c.measureText(rt).width < cell.w - 8) {
            c.fillText(rt, cell.x + 4 + vw, cell.y + 22);
          }
        }
      }
    }
    // A restarting pod gets a corner mark even when the cell is too small to
    // label — small and broken must never look the same as small and fine.
    if (p.restarts > 0 && cell.w > 8 && cell.h > 8) {
      c.fillStyle = T.red;
      c.beginPath();
      c.moveTo(cell.x + cell.w - 1, cell.y);
      c.lineTo(cell.x + cell.w - 1, cell.y + 6);
      c.lineTo(cell.x + cell.w - 7, cell.y);
      c.closePath();
      c.fill();
    }
  }

  _bind() {
    const cv = this.cv;
    cv.addEventListener('mousemove', e => {
      const cell = this.hitTest(e);
      const key = cell ? cell.pod.namespace + '/' + cell.pod.name : null;
      cv.style.cursor = cell ? 'pointer' : 'default';
      if (key !== this.hover) { this.hover = key; this.render(); }
      this.tip(cell, e);
    });
    cv.addEventListener('mouseleave', () => {
      if (this.hover) { this.hover = null; this.render(); }
      this.tip(null);
    });
    cv.addEventListener('click', e => {
      const cell = this.hitTest(e);
      if (cell) this.onSelect(cell.pod.namespace + '/' + cell.pod.name);
    });
    window.addEventListener('resize', () => this.render());
  }

  hitTest(e) {
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return this.cells.find(c => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) || null;
  }

  tip(cell, e) {
    const el = document.getElementById('map-tip');
    if (!el) return;
    if (!cell) { el.hidden = true; return; }
    const p = cell.pod;
    el.hidden = false;
    el.innerHTML = '';

    const h = document.createElement('div');
    h.className = 'tip-head';
    h.style.color = severityColor(p.severity);
    h.textContent = p.namespace + '/' + p.name;
    el.appendChild(h);

    const k = document.createElement('div');
    k.className = 'tip-kind';
    k.textContent = `${p.status} · ${p.controller} · ${p.ready}/${p.total} ready`;
    el.appendChild(k);

    const m = document.createElement('div');
    m.className = 'tip-kind';
    m.textContent = `cpu ${humanCPU(p.cpuMilli)} · mem ${humanBytes(p.memBytes)}` +
      (p.memLimBytes > 0 ? ` (${p.memLimitPct.toFixed(0)}% of limit)` : ' (no limit)');
    el.appendChild(m);

    for (const is of (p.issues || [])) {
      const d = document.createElement('div');
      d.className = 'tip-issue';
      d.textContent = '! ' + is;
      el.appendChild(d);
    }

    const r = this.cv.getBoundingClientRect();
    el.style.left = Math.min(e.clientX - r.left + 14, r.width - 340) + 'px';
    el.style.top = Math.min(e.clientY - r.top + 14, r.height - 130) + 'px';
  }
}

/**
 * squarify — Bruls/Huizing/van Wijk. Lays values out as rectangles filling the
 * container, keeping each rectangle as close to square as it can. Squareness is
 * not cosmetic: long thin slivers are impossible to compare by area and cannot
 * hold a label, which would defeat the entire point of the view.
 */
function squarify(values, rect) {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return values.map(() => null);

  const items = values.map((v, i) => ({ v, i }));
  const out = new Array(values.length);
  let { x, y, w, h } = rect;
  let scale = (w * h) / total;
  let queue = items.slice();

  while (queue.length) {
    const vertical = w < h;      // lay the next row along the shorter side
    const side = vertical ? w : h;
    const row = [];
    let best = Infinity;

    while (queue.length) {
      const next = [...row, queue[0]];
      const ratio = worstRatio(next, side, scale);
      if (row.length && ratio > best) break;
      best = ratio;
      row.push(queue.shift());
    }

    const rowSum = row.reduce((a, it) => a + it.v, 0);
    const thick = (rowSum * scale) / side;   // depth of this row

    let off = vertical ? x : y;
    for (const it of row) {
      const len = (it.v * scale) / thick;
      out[it.i] = vertical
        ? { x: off, y, w: len, h: thick }
        : { x, y: off, w: thick, h: len };
      off += len;
    }
    if (vertical) { y += thick; h -= thick; } else { x += thick; w -= thick; }
    if (w < 0.5 || h < 0.5) break;
  }
  return out;
}

function worstRatio(row, side, scale) {
  const sum = row.reduce((a, it) => a + it.v, 0) * scale;
  if (sum <= 0) return Infinity;
  const thick = sum / side;
  let worst = 0;
  for (const it of row) {
    const len = (it.v * scale) / thick;
    worst = Math.max(worst, Math.max(thick / len, len / thick));
  }
  return worst;
}

/** Add an alpha channel to an rgb() or #hex colour from the palette. */
function withAlpha(col, a) {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(col);
  if (m) return `rgba(${m[1]},${m[2]},${m[3]},${a})`;
  const h = /^#([0-9a-f]{6})$/i.exec(col);
  if (h) {
    const n = parseInt(h[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  return col;
}

/** Strip the ReplicaSet hash from a pod name — "web-7d9f8c6b5-abcde" is really
 *  just "web" plus noise, and the noise is what pushes the name out of the cell. */
function shortName(p) {
  return p.name
    .replace(/-[a-z0-9]{9,10}-[a-z0-9]{5}$/, '')
    .replace(/-[a-z0-9]{5}$/, '');
}

function clip(c, s, max) {
  s = String(s ?? '');
  if (c.measureText(s).width <= max) return s;
  while (s.length > 1 && c.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}
