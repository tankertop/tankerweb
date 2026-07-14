import { T, grad, grada } from './theme.js';

// Canvas drawing. Three primitives carry nearly all of this app's information
// density, and each one is a direct translation of a braille trick from the TUI.

/** Size a canvas for the device pixel ratio and return a ready 2D context. */
function ctx2d(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return c;
}

/**
 * sparkline — the single cleverest idea in tankertop, and the reason a pod table
 * here tells you more than one anywhere else.
 *
 * It encodes two independent facts in one 60px glyph:
 *
 *   SHAPE is scaled to the row's OWN min/max, so a pod idling at 3m CPU still
 *   shows its trend — you can see it climbing before it becomes a problem.
 *
 *   COLOUR is scaled to the GLOBAL max across every visible row, so a busy pod
 *   is red and a quiet one is green regardless of its own shape.
 *
 * So one glance down the column answers both "who is busy" (colour) and "who is
 * changing" (shape) — questions that a plain bar chart conflates and a plain
 * line chart cannot answer at all.
 *
 * An idle series draws a faint baseline rather than nothing, so every row has a
 * visible line and the eye can scan the column without holes.
 */
export function sparkline(cv, series, { w = 64, h = 16, globalMax = 0 } = {}) {
  const c = ctx2d(cv, w, h);
  if (!series || series.length === 0) return;

  const localMax = Math.max(...series);
  const localMin = Math.min(...series);

  if (localMax <= 0) {
    // Genuinely idle: a dim baseline, so the row is not a gap in the column.
    c.strokeStyle = T.dim;
    c.globalAlpha = 0.35;
    c.beginPath();
    c.moveTo(0, h - 1.5);
    c.lineTo(w, h - 1.5);
    c.stroke();
    c.globalAlpha = 1;
    return;
  }

  // Colour: where this row sits on the cluster-wide ramp.
  const frac = globalMax > 0 ? localMax / globalMax : 0;
  const col = grad(frac);

  // Shape: normalised to this row's own range, with a floor so a dead-flat
  // series draws as a flat line at mid-height rather than collapsing to zero.
  const span = localMax - localMin;
  const norm = v => span > 0 ? (v - localMin) / span : 0.5;

  const n = series.length;
  const dx = n > 1 ? w / (n - 1) : w;
  const y = v => h - 1 - norm(v) * (h - 3);

  // Filled area under the line, faint, so density reads even at 16px tall.
  c.beginPath();
  c.moveTo(0, h);
  for (let i = 0; i < n; i++) c.lineTo(i * dx, y(series[i]));
  c.lineTo((n - 1) * dx, h);
  c.closePath();
  c.fillStyle = grada(frac, 0.18);
  c.fill();

  c.beginPath();
  for (let i = 0; i < n; i++) {
    const px = i * dx, py = y(series[i]);
    i === 0 ? c.moveTo(px, py) : c.lineTo(px, py);
  }
  c.strokeStyle = col;
  c.lineWidth = 1.25;
  c.lineJoin = 'round';
  c.stroke();
}

/**
 * areaGraph — the big header graph. The fill is a VERTICAL gradient: green at
 * the bottom, red at the top. That is btop's trick, and it means a spike reads
 * as dangerous because it is *high*, not because it crossed some threshold we
 * picked. The axis does the judging, so there is nothing to configure.
 *
 * The series is a percentage (0..100), so the vertical scale is absolute — this
 * graph is deliberately NOT self-scaling, unlike the row sparklines. A cluster
 * at 4% CPU should look empty.
 */
export function areaGraph(cv, series, { w, h, label = '', value = '' } = {}) {
  const c = ctx2d(cv, w, h);

  // Baseline grid at 25/50/75% — enough to read a level off, faint enough to ignore.
  c.strokeStyle = T.frame;
  c.globalAlpha = 0.5;
  c.lineWidth = 1;
  for (const p of [0.25, 0.5, 0.75]) {
    const y = h - p * h;
    c.beginPath(); c.moveTo(0, y + 0.5); c.lineTo(w, y + 0.5); c.stroke();
  }
  c.globalAlpha = 1;

  if (!series || series.length === 0) return;

  const n = series.length;
  const dx = n > 1 ? w / (n - 1) : w;
  const y = v => h - (Math.max(0, Math.min(100, v)) / 100) * h;

  const fill = c.createLinearGradient(0, h, 0, 0);
  fill.addColorStop(0, grada(0, 0.55));
  fill.addColorStop(0.5, grada(0.5, 0.5));
  fill.addColorStop(1, grada(1, 0.5));

  c.beginPath();
  c.moveTo(0, h);
  for (let i = 0; i < n; i++) c.lineTo(i * dx, y(series[i]));
  c.lineTo((n - 1) * dx, h);
  c.closePath();
  c.fillStyle = fill;
  c.fill();

  // The stroke uses the same vertical ramp, so the crest of a spike is red.
  const line = c.createLinearGradient(0, h, 0, 0);
  line.addColorStop(0, grad(0));
  line.addColorStop(0.5, grad(0.5));
  line.addColorStop(1, grad(1));
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const px = i * dx, py = y(series[i]);
    i === 0 ? c.moveTo(px, py) : c.lineTo(px, py);
  }
  c.strokeStyle = line;
  c.lineWidth = 1.5;
  c.stroke();
}

/**
 * meter — a horizontal bar whose ENTIRE green→red ramp is always visible. The
 * filled part is the live gradient; the empty part is the same gradient dimmed
 * to 22%. So the colour at the fill edge tells you where you are on the danger
 * ramp, and the ghost ahead of it shows exactly how much road is left.
 *
 * `req` optionally overlays a tick where the pod's *requests* sit — the gap
 * between the tick and the fill is the overcommit, made visible.
 */
export function meter(cv, frac, { w, h = 10, req = null } = {}) {
  const c = ctx2d(cv, w, h);
  const f = Math.max(0, Math.min(1, frac || 0));

  const ramp = a => {
    const g = c.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, grada(0, a));
    g.addColorStop(0.5, grada(0.5, a));
    g.addColorStop(1, grada(1, a));
    return g;
  };

  const r = Math.min(3, h / 2);
  // Ghost: the whole ramp, dimmed.
  round(c, 0, 0, w, h, r);
  c.fillStyle = ramp(0.22);
  c.fill();

  // Fill: the ramp, clipped to the current value.
  if (f > 0) {
    c.save();
    round(c, 0, 0, w, h, r);
    c.clip();
    c.fillStyle = ramp(1);
    c.fillRect(0, 0, w * f, h);
    c.restore();
  }

  // Requests tick: what the scheduler was promised, versus what is happening.
  if (req != null && req > 0) {
    const x = Math.min(w - 1, w * Math.max(0, Math.min(1, req)));
    c.strokeStyle = T.text;
    c.globalAlpha = 0.75;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x + 0.5, -1);
    c.lineTo(x + 0.5, h + 1);
    c.stroke();
    c.globalAlpha = 1;
  }
}

function round(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** Redraw every canvas that carries a draw() closure. Used on theme change. */
export function redrawAll(root = document) {
  root.querySelectorAll('canvas').forEach(cv => cv._draw && cv._draw());
}
