// Palettes.
//
// The dark themes sit on true black. On an OLED or a good panel that maximises
// the contrast ratio against every foreground colour, and it is what makes a
// dense grid of small text legible from across a room rather than merely
// present. The original tankertop palettes were tuned for a terminal with a
// slightly-lifted background; carried onto a web page at 11px they read as grey
// on grey, so every foreground here is pushed brighter and every `dim` is lifted
// well clear of the background — "dim" must still be *readable*, it is not
// decoration.
//
// The light scheme is not a dark scheme inverted. The green→red ramp has to be
// re-picked from scratch: a #9ece6a green that reads as "healthy" on black is
// nearly invisible on white, so light mode uses darker, more saturated ramp
// stops with enough contrast against a near-white background.

export const THEMES = {
  // Default: maximum contrast, true black.
  black: {
    light: false,
    bg: '#000000', panel: '#0b0d12', frame: '#2c3444', title: '#7fb0ff',
    dim: '#8b96a8', text: '#e8edf7', green: '#5ff08a', yellow: '#ffc94d',
    red: '#ff5f7a', cyan: '#3fe0f0', magenta: '#d0a6ff', sel: '#16203a',
    gradLo: [0x4f, 0xe0, 0x7a], gradMid: [0xff, 0xc9, 0x4d], gradHi: [0xff, 0x4f, 0x6b],
  },
  tokyonight: {
    light: false,
    bg: '#000000', panel: '#0f1017', frame: '#2f3b5c', title: '#8fb3ff',
    dim: '#8892ab', text: '#dbe3ff', green: '#a8e86f', yellow: '#f0bb6b',
    red: '#ff7f95', cyan: '#4fd6ee', magenta: '#c9aaff', sel: '#1b2440',
    gradLo: [0x76, 0xe0, 0x5c], gradMid: [0xf0, 0xcf, 0x55], gradHi: [0xff, 0x54, 0x6b],
  },
  gruvbox: {
    light: false,
    bg: '#000000', panel: '#141210', frame: '#5c534b', title: '#8ec07c',
    dim: '#a89984', text: '#f2e5bc', green: '#c8d02a', yellow: '#ffc939',
    red: '#ff5c46', cyan: '#9ed08a', magenta: '#e094ac', sel: '#2b2724',
    gradLo: [0xc8, 0xd0, 0x2a], gradMid: [0xff, 0xc9, 0x39], gradHi: [0xff, 0x50, 0x3c],
  },
  nord: {
    light: false,
    bg: '#000000', panel: '#10141c', frame: '#4a5568', title: '#9ad4e4',
    dim: '#8b98b4', text: '#e2e8f2', green: '#b3d19a', yellow: '#f2d79a',
    red: '#e0737d', cyan: '#9fd0cf', magenta: '#c79cc0', sel: '#1d2430',
    gradLo: [0xa3, 0xd1, 0x8c], gradMid: [0xf0, 0xd0, 0x8b], gradHi: [0xe0, 0x6b, 0x76],
  },
  dracula: {
    light: false,
    bg: '#000000', panel: '#14151f', frame: '#4d5170', title: '#c9a5ff',
    dim: '#8b96c4', text: '#f8f8f2', green: '#5cfa87', yellow: '#f4fa9a',
    red: '#ff6363', cyan: '#93ecff', magenta: '#ff8ad0', sel: '#242640',
    gradLo: [0x50, 0xfa, 0x7b], gradMid: [0xf1, 0xfa, 0x8c], gradHi: [0xff, 0x55, 0x55],
  },
  // Light. Every ramp stop is dark enough to read as text on near-white.
  light: {
    light: true,
    bg: '#ffffff', panel: '#f4f6fa', frame: '#c8d0dc', title: '#0b5ed7',
    dim: '#5a6472', text: '#0d1117', green: '#127a2e', yellow: '#8a5a00',
    red: '#c3223a', cyan: '#0a6a86', magenta: '#7a3fc0', sel: '#dce8fb',
    gradLo: [0x18, 0x7d, 0x33], gradMid: [0xb8, 0x7a, 0x00], gradHi: [0xc3, 0x1f, 0x37],
  },
  mono: {
    light: false,
    bg: '#000000', panel: '#0d0d0d', frame: '#4a4a4a', title: '#ffffff',
    dim: '#9a9a9a', text: '#eaeaea', green: '#8f8f8f', yellow: '#c4c4c4',
    red: '#ffffff', cyan: '#cfcfcf', magenta: '#dcdcdc', sel: '#2a2a2a',
    gradLo: [0x5a, 0x5a, 0x5a], gradMid: [0xaa, 0xaa, 0xaa], gradHi: [0xff, 0xff, 0xff],
  },
};

export const THEME_NAMES = Object.keys(THEMES);

let current = 'black';
export let T = THEMES[current];

/** Apply a theme: set the CSS custom properties and the module-level palette. */
export function applyTheme(name) {
  if (!THEMES[name]) name = 'black';
  current = name;
  T = THEMES[name];
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(T)) {
    if (typeof v === 'string') s.setProperty('--' + k, v);
  }
  document.documentElement.dataset.theme = name;
  document.documentElement.dataset.scheme = T.light ? 'light' : 'dark';
  try { localStorage.setItem('tankerweb.theme', name); } catch { /* private mode */ }
  return name;
}

export function currentTheme() { return current; }

/**
 * Default to black, regardless of the OS setting. This is a monitoring surface —
 * it is meant to sit on a second screen for hours, and dense small text on true
 * black is what it was designed against. The light scheme is one press of T away
 * and is remembered, so a light-mode preference costs exactly one keystroke, once.
 */
export function loadTheme() {
  let saved = null;
  try { saved = localStorage.getItem('tankerweb.theme'); } catch { /* ignore */ }
  return applyTheme(saved && THEMES[saved] ? saved : 'black');
}

export function cycleTheme() {
  const i = THEME_NAMES.indexOf(current);
  return applyTheme(THEME_NAMES[(i + 1) % THEME_NAMES.length]);
}

export function isLight() { return !!T.light; }

/**
 * grad interpolates the theme's green→yellow→red ramp across 0..1. This is the
 * single source of "how bad is this" colour in the whole app.
 */
export function grad(frac) {
  const f = Math.max(0, Math.min(1, frac || 0));
  const { gradLo, gradMid, gradHi } = T;
  let a, b, t;
  if (f < 0.5) { a = gradLo; b = gradMid; t = f * 2; }
  else { a = gradMid; b = gradHi; t = (f - 0.5) * 2; }
  const c = i => Math.round(a[i] + (b[i] - a[i]) * t);
  return `rgb(${c(0)},${c(1)},${c(2)})`;
}

/** grada is grad with an alpha channel, for graph and meter fills. */
export function grada(frac, alpha) {
  return grad(frac).replace('rgb(', 'rgba(').replace(')', `,${alpha})`);
}

/**
 * statusColor mirrors tankertop's deliberately fail-loud policy: known-good is
 * green, known-transitional is yellow, and *everything else is red* — including
 * a status we have never heard of. An unrecognised state is never quietly green.
 */
export function statusColor(status) {
  switch (status) {
    case 'Running': case 'Completed': case 'Succeeded':
      return T.green;
    case 'Pending': case 'ContainerCreating': case 'PodInitializing': case 'Terminating':
      return T.yellow;
    default:
      return T.red;
  }
}

export function severityColor(sev) {
  return sev === 'crit' ? T.red : sev === 'warn' ? T.yellow : T.green;
}
