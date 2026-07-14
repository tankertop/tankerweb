// Formatters. These are ports of tankertop's render.go helpers — same units,
// same rounding — so a number reads identically in the terminal and the browser.

export function humanBytes(b) {
  b = Number(b) || 0;
  if (b < 1024) return b + 'B';
  const units = ['K', 'M', 'G', 'T', 'P'];
  let v = b / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + units[i];
}

export function humanCPU(milli) {
  milli = Number(milli) || 0;
  if (milli < 1000) return milli + 'm';
  return (milli / 1000).toFixed(milli < 10000 ? 2 : 1);
}

export function humanAge(sec) {
  sec = Number(sec) || 0;
  if (sec < 60) return Math.floor(sec) + 's';
  if (sec < 3600) return Math.floor(sec / 60) + 'm';
  if (sec < 86400) return Math.floor(sec / 3600) + 'h';
  return Math.floor(sec / 86400) + 'd';
}

export function pct(v, digits = 0) {
  return (Number(v) || 0).toFixed(digits) + '%';
}

/**
 * A resource triple, the honest way Kubernetes numbers have to be shown:
 * what it uses / what it reserved / what it is capped at. Reading only one of
 * the three is how people end up surprised by an eviction or an OOM kill.
 * A missing limit is "∞" rather than 0 — the difference matters enormously.
 */
export function triple(used, req, lim, fmt) {
  const u = fmt(used);
  const r = req > 0 ? fmt(req) : '—';
  const l = lim > 0 ? fmt(lim) : '∞';
  return `${u} / ${r} / ${l}`;
}

/** Escape text for safe insertion. We use textContent almost everywhere; this is
 *  for the few places a template literal builds markup. */
export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * looksSecret is tankertop's shoulder-surfing guard, ported. It is masking, not
 * access control — anyone who can reach this page can already read the values.
 * benign() is the important half: without it, Kubernetes' own injected
 * FOO_SERVICE_PORT_5000_TCP_ADDR flood gets masked and the pane becomes useless.
 */
const SECRET_HINTS = ['PASS', 'SECRET', 'TOKEN', 'CRED', 'DSN', 'SALT', 'PRIVATE'];

export function looksSecret(name, value) {
  if (benign(value)) return false;
  const n = String(name).toUpperCase();
  if (SECRET_HINTS.some(h => n.includes(h))) return true;
  if (n.endsWith('_KEY') || n.includes('API_KEY') || n.includes('APIKEY')) return true;
  // A URL carrying userinfo — postgres://user:hunter2@host/db
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s]*:[^/\s]*@/i.test(String(value))) return true;
  return false;
}

function benign(value) {
  const v = String(value ?? '').trim();
  if (v === '') return true;
  if (/^-?\d+$/.test(v)) return true;                       // a port, a count
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) return true;          // an IP
  if (/^(tcp|udp):\/\//i.test(v)) return true;              // a service link
  return false;
}

export function mask(v) {
  const s = String(v ?? '');
  if (s.length <= 4) return '••••';
  return s.slice(0, 2) + '•'.repeat(Math.min(s.length - 2, 16));
}

/**
 * logSeverity tints a log line. Computed from the whole line, so panning or
 * wrapping never changes a line's colour.
 */
export function logSeverity(line) {
  const l = line.toLowerCase();
  if (l.includes('error') || l.includes('fatal') || l.includes('panic') ||
      l.includes('exception') || l.includes('failed') || l.includes('level=error')) return 'err';
  if (l.includes('warn') || l.includes('deprecat') || l.includes('level=warn')) return 'warn';
  return '';
}

/** Split "Deployment/web" into its kind and name. */
export function splitController(c) {
  const i = String(c).indexOf('/');
  if (i < 0) return { kind: '', name: c };
  return { kind: c.slice(0, i), name: c.slice(i + 1) };
}
