import { T, statusColor, severityColor, grad } from './theme.js';
import { sparkline } from './spark.js';
import { humanBytes, humanCPU, humanAge, triple, looksSecret, mask, logSeverity } from './format.js';

// The detail pane. Everything a pod will tell you about itself, one tab away.

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const TABS = ['info', 'logs', 'env', 'yaml', 'events', 'files'];

export class Detail {
  constructor(root, state) {
    this.root = root;
    this.state = state;
    this.tab = 'info';
    this.container = 0;
    this.previous = false;
    this.follow = true;
    this.wrap = false;
    this.masked = true;
    this.logSearch = '';
    this.logText = '';
    this.runtimeEnv = null;
    this.runtimeErr = null;
    this.yamlText = '';
    this.eventLines = null;
    this.fsPath = '/';
    this.fsEntries = null;
    this.fsErr = null;
    this.fileText = null;
    this.pod = null;
    this._reqSeq = 0;
  }

  /** Called on every frame; `pod` may be null (nothing selected). */
  update(pod) {
    const changed = !this.pod || !pod ||
      this.pod.namespace !== pod.namespace || this.pod.name !== pod.name;
    this.pod = pod;
    if (changed) {
      this.container = 0;
      this.previous = false;
      this.logText = '';
      this.runtimeEnv = null;
      this.runtimeErr = null;
      this.yamlText = '';
      this.eventLines = null;
      this.fsPath = '/';
      this.fsEntries = null;
      this.fileText = null;
      this.fetchTab();
    } else if (this.tab === 'logs' && this.follow) {
      this.fetchLogs();
    }
    this.render();
  }

  setTab(t) {
    if (!TABS.includes(t)) return;
    this.tab = t;
    this.fileText = null;
    this.fetchTab();
    this.render();
  }

  cname() {
    const cs = this.pod?.containers || [];
    return cs[this.container]?.name || '';
  }

  q(extra = {}) {
    const p = new URLSearchParams({
      ns: this.pod.namespace, pod: this.pod.name, container: this.cname(), ...extra,
    });
    return p.toString();
  }

  async fetchTab() {
    if (!this.pod) return;
    switch (this.tab) {
      case 'logs': return this.fetchLogs();
      case 'env': return this.fetchEnv();
      case 'yaml': return this.fetchYAML();
      case 'events': return this.fetchEvents();
      case 'files': return this.fetchFS(this.fsPath);
    }
  }

  // Every fetch carries a sequence number: a slow response for a pod you have
  // already clicked away from must never overwrite the pane you are now looking at.
  async get(url) {
    const seq = ++this._reqSeq;
    const r = await fetch(url);
    const j = await r.json();
    return seq === this._reqSeq ? j : null;
  }

  async fetchLogs() {
    const j = await this.get('/api/logs?' + this.q({ previous: this.previous ? '1' : '0' }));
    if (!j) return;
    this.logText = j.text || '';
    this.logErr = j.err || null;
    if (this.tab === 'logs') this.render();
  }

  async fetchEnv() {
    const j = await this.get('/api/env?' + this.q());
    if (!j) return;
    this.runtimeEnv = j.vars || [];
    this.runtimeErr = j.err || null;
    if (this.tab === 'env') this.render();
  }

  async fetchYAML() {
    const j = await this.get('/api/yaml?' + this.q());
    if (!j) return;
    this.yamlText = j.text || j.err || '';
    if (this.tab === 'yaml') this.render();
  }

  async fetchEvents() {
    const j = await this.get('/api/events?' + this.q());
    if (!j) return;
    this.eventLines = j.lines || [];
    if (this.tab === 'events') this.render();
  }

  async fetchFS(path) {
    const j = await this.get('/api/fs?' + this.q({ path }));
    if (!j) return;
    this.fsPath = j.path || path;
    this.fsEntries = j.entries || [];
    this.fsErr = j.err || null;
    this.fileText = null;
    if (this.tab === 'files') this.render();
  }

  async openFile(name) {
    const path = (this.fsPath === '/' ? '' : this.fsPath) + '/' + name;
    const j = await this.get('/api/file?' + this.q({ path }));
    if (!j) return;
    this.fileText = j.err ? j.err : (j.text || '(empty file)');
    this.fileName = path;
    this.fileTruncated = !!j.truncated;
    if (this.tab === 'files') this.render();
  }

  // ---- render ------------------------------------------------------------

  render() {
    const r = this.root;
    r.innerHTML = '';
    if (!this.pod) {
      r.appendChild(el('div', 'empty',
        'Select a pod — from the tree, the graph, or a service endpoint — to see its ' +
        'status, logs, environment, manifest and filesystem.'));
      return;
    }
    const p = this.pod;

    // Header.
    const h = el('div', 'd-head');
    const dot = el('span', 'dot');
    dot.style.background = severityColor(p.severity);
    h.appendChild(dot);
    h.appendChild(el('span', 'dim', p.namespace + '/'));
    h.appendChild(el('span', 'd-name', p.name));
    const st = el('span', 'flag', p.status);
    st.style.color = statusColor(p.status);
    st.style.borderColor = statusColor(p.status);
    h.appendChild(st);
    r.appendChild(h);

    // Container switcher — a multi-container pod is where most confusion lives,
    // so which one you are looking at is never implicit.
    if ((p.containers || []).length > 1) {
      const cs = el('div', 'd-containers');
      p.containers.forEach((c, i) => {
        const b = el('button', 'cbtn' + (i === this.container ? ' on' : ''), c.name);
        b.onclick = () => {
          this.container = i;
          this.logText = ''; this.runtimeEnv = null; this.fsPath = '/'; this.fsEntries = null;
          this.fetchTab(); this.render();
        };
        if (!c.ready) b.style.color = T.red;
        cs.appendChild(b);
      });
      r.appendChild(cs);
    }

    const tabs = el('div', 'd-tabs');
    for (const t of TABS) {
      const b = el('button', 'tab' + (t === this.tab ? ' on' : ''), t);
      b.onclick = () => this.setTab(t);
      tabs.appendChild(b);
    }
    r.appendChild(tabs);

    const body = el('div', 'd-body');
    r.appendChild(body);

    switch (this.tab) {
      case 'info': this.renderInfo(body); break;
      case 'logs': this.renderLogs(body); break;
      case 'env': this.renderEnv(body); break;
      case 'yaml': this.renderText(body, this.yamlText || 'loading…'); break;
      case 'events': this.renderEvents(body); break;
      case 'files': this.renderFiles(body); break;
    }
  }

  renderInfo(b) {
    const p = this.pod;
    const issues = p.issues || [];

    // What is wrong, in words, first. A score is only useful if it can be
    // accounted for.
    if (issues.length) {
      const box = el('div', 'issues');
      const hd = el('div', 'issues-head', `health ${p.health}/100`);
      hd.style.color = severityColor(p.severity);
      box.appendChild(hd);
      for (const i of issues) box.appendChild(el('div', 'issue', '• ' + i));
      b.appendChild(box);
    } else {
      const ok = el('div', 'issues');
      const hd = el('div', 'issues-head', `health ${p.health}/100 — nothing wrong`);
      hd.style.color = T.green;
      ok.appendChild(hd);
      b.appendChild(ok);
    }

    const kv = el('div', 'kv');
    const add = (k, v, color) => {
      kv.appendChild(el('span', 'k', k));
      const e = el('span', 'v', v);
      if (color) e.style.color = color;
      kv.appendChild(e);
    };
    add('status', p.status, statusColor(p.status));
    add('ready', `${p.ready}/${p.total}`);
    add('restarts', String(p.restarts), p.restarts >= 5 ? T.red : p.restarts ? T.yellow : T.dim);
    add('age', humanAge(p.ageSec));
    add('node', p.node || '—');
    add('workload', p.controller);
    add('pod IP', p.podIP || '—');
    add('host IP', p.hostIP || '—');
    add('ports', (p.containerPorts || []).join(', ') || '—');
    add('cpu', triple(p.cpuMilli, p.cpuReqMilli, p.cpuLimMilli, humanCPU) + '  (used/req/limit)');
    const memv = triple(p.memBytes, p.memReqBytes, p.memLimBytes, humanBytes) + '  (used/req/limit)';
    add('mem', memv, p.memLimBytes > 0 ? grad(p.memLimitPct / 100) : null);
    if (p.netRxBytes || p.netTxBytes) {
      add('net', `↓${humanBytes(p.netRxBytes)} ↑${humanBytes(p.netTxBytes)}`);
      add('pids', String(p.pids));
    }
    b.appendChild(kv);

    // Live graphs, each self-scaled to its own peak so a small pod's trend is
    // still legible.
    const graphs = el('div', 'd-graphs');
    graphs.appendChild(this.graph('cpu', p.sparkCpu, humanCPU(p.cpuMilli)));
    graphs.appendChild(this.graph('mem', p.sparkMem, humanBytes(p.memBytes)));
    b.appendChild(graphs);

    b.appendChild(el('h4', 'sec', 'CONTAINERS'));
    for (const c of (p.containers || [])) {
      const card = el('div', 'c-card');
      const hd = el('div', 'c-head');
      const d = el('span', 'dot');
      d.style.background = c.ready ? T.green : T.red;
      hd.appendChild(d);
      hd.appendChild(el('span', 'c-name', c.name));
      hd.appendChild(el('span', 'dim', c.state + (c.reason ? ': ' + c.reason : '')));
      if (c.restarts) {
        const rr = el('span', 'flag', `${c.restarts} restart${c.restarts === 1 ? '' : 's'}`);
        rr.style.color = T.yellow; rr.style.borderColor = T.yellow;
        hd.appendChild(rr);
      }
      card.appendChild(hd);
      card.appendChild(el('div', 'c-image', c.image));
      card.appendChild(el('div', 'c-res',
        `cpu ${humanCPU(c.cpuMilli)} · mem ${humanBytes(c.memBytes)}`));
      b.appendChild(card);
    }
  }

  graph(label, series, value) {
    const w = el('div', 'g');
    w.appendChild(el('div', 'g-label', label));
    const cv = document.createElement('canvas');
    cv.style.width = '100%';
    cv.style.height = '40px';
    const draw = () => {
      const width = cv.getBoundingClientRect().width || 200;
      const localMax = Math.max(1, ...(series.length ? series : [1]));
      sparkline(cv, series, { w: width, h: 40, globalMax: localMax });
    };
    cv._draw = draw;
    requestAnimationFrame(draw);
    w.appendChild(cv);
    w.appendChild(el('div', 'g-value', value));
    return w;
  }

  renderLogs(b) {
    const bar = el('div', 'l-bar');
    const btn = (label, on, fn, title) => {
      const x = el('button', 'lbtn' + (on ? ' on' : ''), label);
      x.onclick = fn;
      if (title) x.title = title;
      return x;
    };
    bar.appendChild(btn('follow', this.follow, () => {
      this.follow = !this.follow; this.render();
    }));
    bar.appendChild(btn('wrap', this.wrap, () => { this.wrap = !this.wrap; this.render(); }));
    // Previous-container logs answer the only question that matters about a
    // CrashLoopBackOff: what did it say on the way down?
    bar.appendChild(btn('previous', this.previous, () => {
      this.previous = !this.previous; this.logText = ''; this.fetchLogs(); this.render();
    }, 'logs from the container that died — why a CrashLoopBackOff crashed'));

    const s = el('input', 'l-search');
    s.placeholder = 'search…';
    s.value = this.logSearch;
    s.oninput = () => { this.logSearch = s.value; this.renderLogLines(); };
    bar.appendChild(s);
    b.appendChild(bar);

    this.logBox = el('pre', 'logs' + (this.wrap ? ' wrap' : ''));
    b.appendChild(this.logBox);
    this.renderLogLines();
  }

  renderLogLines() {
    const box = this.logBox;
    if (!box) return;
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    box.innerHTML = '';
    box.className = 'logs' + (this.wrap ? ' wrap' : '');

    if (this.logErr) {
      box.appendChild(el('div', 'log-note', this.logErr));
      return;
    }
    let lines = this.logText.split('\n');
    if (this.logSearch) {
      const q = this.logSearch.toLowerCase();
      lines = lines.filter(l => l.toLowerCase().includes(q));
    }
    if (lines.length === 1 && lines[0] === '') {
      box.appendChild(el('div', 'log-note', 'no output'));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const l of lines) {
      // textContent, never innerHTML — these bytes come from a container.
      const d = el('div', 'log ' + logSeverity(l), l);
      frag.appendChild(d);
    }
    box.appendChild(frag);
    if (this.follow || atBottom) box.scrollTop = box.scrollHeight;
  }

  renderEnv(b) {
    const p = this.pod;
    const c = p.containers[this.container];

    const bar = el('div', 'l-bar');
    const m = el('button', 'lbtn' + (this.masked ? ' on' : ''), this.masked ? 'masked' : 'revealed');
    m.onclick = () => { this.masked = !this.masked; this.render(); };
    m.title = 'Masking is shoulder-surfing protection, not access control — anyone who can open this page can already read these values.';
    bar.appendChild(m);
    const rr = el('button', 'lbtn', 're-read');
    rr.onclick = () => { this.runtimeEnv = null; this.fetchEnv(); this.render(); };
    bar.appendChild(rr);
    b.appendChild(bar);

    // The whole point of this pane: the same environment, twice. What the spec
    // SAYS, and what the process actually GOT. They differ more often than
    // anyone expects, and the difference is where the bug usually is.
    b.appendChild(el('h4', 'sec', 'DECLARED IN THE POD SPEC'));
    b.appendChild(el('div', 'explain',
      'What the manifest asks for. An indirect value names its source rather than ' +
      'resolving it, so you can see WHERE a variable comes from.'));

    const dec = el('div', 'envlist');
    if (!c.env?.length && !c.envFrom?.length) {
      dec.appendChild(el('div', 'empty',
        'none — every variable the process sees is injected by the kubelet or baked into the image.'));
    }
    for (const v of (c.env || [])) {
      const row = el('div', 'env');
      row.appendChild(el('span', 'env-k', v.name));
      if (v.from) {
        // "DATABASE_URL ← secret db-creds/url" — the value is not in the spec,
        // and pretending otherwise would be a lie.
        const f = el('span', 'env-from', '← ' + v.from);
        f.style.color = T.magenta;
        row.appendChild(f);
      } else {
        row.appendChild(this.envValue(v.name, v.value));
      }
      dec.appendChild(row);
    }
    for (const f of (c.envFrom || [])) {
      const row = el('div', 'env');
      const s = el('span', 'env-from',
        `envFrom ${f.kind} ${f.name} — all keys${f.prefix ? `, prefixed ${f.prefix}` : ''}`);
      s.style.color = T.magenta;
      row.appendChild(s);
      dec.appendChild(row);
    }
    b.appendChild(dec);

    b.appendChild(el('h4', 'sec', 'RUNTIME — what the process actually sees'));
    b.appendChild(el('div', 'explain',
      'Read with `env` inside the container, so it also shows what the kubelet injected ' +
      '(the KUBERNETES_* and *_SERVICE_HOST links) and whatever the image\'s own Dockerfile set.'));

    if (this.runtimeErr) {
      b.appendChild(el('div', 'note', this.runtimeErr));
    } else if (this.runtimeEnv == null) {
      b.appendChild(el('div', 'note', 'reading…'));
    } else {
      const rt = el('div', 'envlist');
      for (const v of this.runtimeEnv) {
        const row = el('div', 'env');
        row.appendChild(el('span', 'env-k', v.name));
        row.appendChild(this.envValue(v.name, v.value));
        rt.appendChild(row);
      }
      b.appendChild(rt);
    }
  }

  envValue(name, value) {
    const secret = looksSecret(name, value);
    const s = el('span', 'env-v', secret && this.masked ? mask(value) : value);
    if (secret) s.classList.add('secret');
    return s;
  }

  renderEvents(b) {
    if (this.eventLines == null) { b.appendChild(el('div', 'note', 'loading…')); return; }
    if (!this.eventLines.length) {
      b.appendChild(el('div', 'empty',
        'no events for this pod — the control plane has had nothing to say about it, ' +
        'which is usually good news.'));
      return;
    }
    const box = el('div', 'evlist');
    for (const l of this.eventLines) {
      const d = el('div', 'ev', l);
      if (l.startsWith('Warning')) d.style.color = T.red;
      box.appendChild(d);
    }
    b.appendChild(box);
  }

  renderFiles(b) {
    if (this.fileText != null) {
      const bar = el('div', 'l-bar');
      const back = el('button', 'lbtn', '← back');
      back.onclick = () => { this.fileText = null; this.render(); };
      bar.appendChild(back);
      bar.appendChild(el('span', 'path', this.fileName));
      if (this.fileTruncated) bar.appendChild(el('span', 'note-inline', 'truncated'));
      b.appendChild(bar);
      this.renderText(b, this.fileText);
      return;
    }

    const bar = el('div', 'l-bar');
    const up = el('button', 'lbtn', '↑ up');
    up.disabled = this.fsPath === '/';
    up.onclick = () => {
      const parent = this.fsPath.replace(/\/[^/]+\/?$/, '') || '/';
      this.fetchFS(parent);
    };
    bar.appendChild(up);
    bar.appendChild(el('span', 'path', this.fsPath));
    b.appendChild(bar);

    if (this.fsErr) { b.appendChild(el('div', 'note', this.fsErr)); return; }
    if (this.fsEntries == null) { b.appendChild(el('div', 'note', 'listing…')); return; }
    if (!this.fsEntries.length) { b.appendChild(el('div', 'empty', 'empty directory')); return; }

    const list = el('div', 'fslist');
    for (const e of this.fsEntries) {
      const row = el('div', 'fs' + (e.dir ? ' dir' : ''));
      row.appendChild(el('span', 'fs-icon', e.dir ? '▸' : ' '));
      row.appendChild(el('span', 'fs-name', e.name + (e.dir ? '/' : '')));
      row.onclick = () => {
        if (e.dir) {
          this.fetchFS((this.fsPath === '/' ? '' : this.fsPath) + '/' + e.name);
        } else {
          this.openFile(e.name);
        }
      };
      list.appendChild(row);
    }
    b.appendChild(list);
  }

  renderText(b, text) {
    const pre = el('pre', 'code');
    pre.textContent = text;   // container-controlled bytes: textContent only
    b.appendChild(pre);
  }
}
