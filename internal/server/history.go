package server

import "sync"

// histLen is how many samples we keep per series. At the default 2s interval
// that is ~8 minutes of history. The TUI kept 240 samples in the client; here it
// lives server-side, so a browser reload does not wipe the graphs — a page that
// forgets everything on refresh is the one thing a wall-mounted dashboard must
// not do.
const histLen = 240

// sparkLen is how many of those samples we ship per row. A 240-point series
// behind every pod in a 2000-pod cluster would dominate the payload, and a
// 60px-wide inline sparkline cannot resolve more than this anyway.
const sparkLen = 48

// history holds the rolling series behind every graph. One instance is shared by
// all browser connections, so ten open tabs cost one set of buffers.
type history struct {
	mu      sync.Mutex
	pods    map[string]*pair
	nodes   map[string]*pair
	cluster pair
	seen    map[string]bool // keys observed this tick, for GC
}

// pair is the CPU and memory series for one object.
type pair struct {
	cpu []float64
	mem []float64
}

func newHistory() *history {
	return &history{
		pods:  map[string]*pair{},
		nodes: map[string]*pair{},
		seen:  map[string]bool{},
	}
}

// push appends to a ring, dropping the oldest sample once it is full.
func push(s []float64, v float64) []float64 {
	if len(s) < histLen {
		return append(s, v)
	}
	copy(s, s[1:])
	s[len(s)-1] = v
	return s
}

func (h *history) observePod(key string, cpuMilli, memBytes int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pods[key]
	if p == nil {
		p = &pair{}
		h.pods[key] = p
	}
	p.cpu = push(p.cpu, float64(cpuMilli))
	p.mem = push(p.mem, float64(memBytes))
	h.seen["pod:"+key] = true
}

func (h *history) observeNode(name string, cpuPct, memPct float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := h.nodes[name]
	if n == nil {
		n = &pair{}
		h.nodes[name] = n
	}
	n.cpu = push(n.cpu, cpuPct)
	n.mem = push(n.mem, memPct)
	h.seen["node:"+name] = true
}

func (h *history) observeCluster(cpuPct, memPct float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cluster.cpu = push(h.cluster.cpu, cpuPct)
	h.cluster.mem = push(h.cluster.mem, memPct)
}

func (h *history) podSeries(key string) (cpu, mem []float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pods[key]
	if p == nil {
		return []float64{}, []float64{}
	}
	return tail(p.cpu, sparkLen), tail(p.mem, sparkLen)
}

func (h *history) nodeSeries(name string) (cpu, mem []float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := h.nodes[name]
	if n == nil {
		return []float64{}, []float64{}
	}
	return tail(n.cpu, sparkLen), tail(n.mem, sparkLen)
}

// clusterSeries returns the full history — the header graph is wide enough to
// resolve it, unlike the per-row sparklines.
func (h *history) clusterSeries() (cpu, mem []float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return tail(h.cluster.cpu, histLen), tail(h.cluster.mem, histLen)
}

// gc drops series for objects that no longer exist. Without it a cluster that
// churns pods (CronJobs, CI runners) would grow the maps without bound.
func (h *history) gc() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for k := range h.pods {
		if !h.seen["pod:"+k] {
			delete(h.pods, k)
		}
	}
	for k := range h.nodes {
		if !h.seen["node:"+k] {
			delete(h.nodes, k)
		}
	}
	h.seen = map[string]bool{}
}

func tail(s []float64, n int) []float64 {
	if len(s) == 0 {
		return []float64{}
	}
	if len(s) <= n {
		out := make([]float64, len(s))
		copy(out, s)
		return out
	}
	out := make([]float64, n)
	copy(out, s[len(s)-n:])
	return out
}
